// Docker's restricted socket proxy. Dispatcher never gets the whole socket: Talk to this proxy, which only forwards
// the closed list of docker-policy.ts calls, only creates container whose body is exactly that of the runtime profile
// (read only network, rootfs, no capabilities, non root, a read only assembly of the worker) and only acts on containers
// that he himself saw create (datacube.managed label). All the rest responds 403 without touching the Docker.
import http from 'node:http';
import net from 'node:net';
import { unlinkSync, chmodSync, existsSync,writeFileSync,statSync } from 'node:fs';
import { APP_LABEL, MANAGED_LABEL, WORKER_LABEL, appsWorkerOf, sandboxWorkersOf, matchRoute, validateAppCreateBody, validateCreateBody } from './docker-policy.ts';
import type { AppLimits, Route } from './docker-policy.ts';
import type { AppProfile } from './app-profiles.ts';
import type { RuntimeProfile } from './profiles.ts';

/** Where someone listens: Socket Unix (Docker and this proxy standard) or TCP in loopback (tests). */
export type Endpoint = { socketPath: string } | { host: string; port: number };

/** `unix:/caminho.sock` or `tcp:host:porta`. */
export function parseEndpoint(text: string): Endpoint {
  if (text.startsWith('unix:')) return { socketPath: text.slice(5) };
  const match = /^tcp:([A-Za-z0-9.-]+):([0-9]{1,5})$/.exec(text);
  if (!match) throw new Error('endpoint: use unix:/caminho.sock or tcp:host:porta');
  return { host: match[1]!, port: Number(match[2]) };
}

export type ProxyEvent = { type: 'allowed'; route: string } | { type: 'denied'; reason: string };

export interface ProxyOptions {
  uncertainFile?:string;
  /** After this time without outcome, the latch is solved by the actual Docker inventory (standard 60 s). */
  uncertainGraceMs?:number;
  /**
   * * Dispatcher owner of this proxy (DAT-340). With it, the capacity only counts on containers of the installation itself and nothing else is created,
   * listed or played: a copy restored on the same machine does not take the turn of the main one. Without it, it is worth the whole machine.
   */
  worker?: string;
  maxMemoryBytes?: number;
  maxContainers?: number;
  upstream: Endpoint;
  profiles: readonly RuntimeProfile[];
  apps?: { profiles: readonly AppProfile[]; limits: AppLimits; maxRunning: number };
  onEvent?: (event: ProxyEvent) => void;
  /** Create body limit (standard 16 KiB). */
  maxBodyBytes?: number;
}

export interface DockerProxy {
  server: http.Server;
  stats: { allowed: number; denied: number };
  listen(endpoint: Endpoint): Promise<Endpoint>;
  close(): Promise<void>;
}

const describe = (route: Route): string => (route.kind === 'container' ? `container.${route.action}` : route.kind);

export function createDockerProxy(options: ProxyOptions): DockerProxy {
  for(const n of [options.maxMemoryBytes,options.maxContainers,options.apps?.maxRunning])if(n!==undefined&&(!Number.isSafeInteger(n)||n<1))throw new RangeError('physical_capacity_invalid');
  const { upstream, profiles } = options;
  const maxBody = options.maxBodyBytes ?? 16_384;
  const owned = new Set<string>();
  const sandboxWorkers = options.worker === undefined ? null : new Set(sandboxWorkersOf(options.worker));
  const appsWorker = options.worker === undefined ? null : appsWorkerOf(options.worker);
  const workers = sandboxWorkers && appsWorker ? new Set([...sandboxWorkers, appsWorker]) : null;
  const ours = (labels: Record<string, string> | undefined): boolean =>
    labels?.[MANAGED_LABEL] === '1' && (!workers || workers.has(labels[WORKER_LABEL] ?? ''));
  // Serialize inventory + create among all customers, including different tenants/dispatchers.
  let creating: Promise<void> = Promise.resolve();
  let uncertain = options.uncertainFile?existsSync(options.uncertainFile):false;
  let uncertainSince = uncertain?statSync(options.uncertainFile!).mtimeMs:0;
  const uncertainGrace = options.uncertainGraceMs ?? 60_000;
  // Upgrade-promoted connections are out of HTTP server control: the proxy follows them to close them.
  const tunnels = new Set<net.Socket>();
  const stats = { allowed: 0, denied: 0 };
  const note = (event: ProxyEvent) => {
    if (event.type === 'allowed') stats.allowed++;
    else stats.denied++;
    options.onEvent?.(event);
  };

  function denyResponse(res: http.ServerResponse, status: number, reason: string): void {
    note({ type: 'denied', reason });
    // Only the code of refusal: nothing of the body received returns or goes to log.
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify({ message: reason }));
  }

  /** Ask Docker (upstream) and return JSON status and body. */
  function ask(method: string, path: string, body?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
    return new Promise((resolve, reject) => {
      const request = http.request({ ...upstream, method, path, headers: { host: 'docker', ...(body !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}) } }, response => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1_048_576) request.destroy(new Error('resposta grande demais'));
          else chunks.push(chunk);
        });
        response.on('end', () => resolve({ status: response.statusCode ?? 502, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
      });
      request.on('error', reject);
      // Create expects more: Docker Desktop under load passes 10 seconds, and a create cut turns latch.
      if(!path.includes('/wait?'))request.setTimeout(method==='POST'&&path.includes('/containers/create?')?30000:10000,()=>request.destroy(new Error('docker_timeout')));
      request.end(body);
    });
  }

  /** Is the container from the dispatcher? Checks the label on Docker itself (the proxy may have restarted). */
  async function isManaged(id: string): Promise<boolean> {
    if (owned.has(id)) return true;
    const response = await ask('GET', `/containers/${id}/json`);
    if (response.status !== 200) return false;
    const info = JSON.parse(response.text) as { Config?: { Labels?: Record<string, string> } };
    if (!ours(info.Config?.Labels)) return false;
    owned.add(id);
    return true;
  }

  function readBody(req: http.IncomingMessage): Promise<string | null> {
    return new Promise(resolve => {
      const chunks: Buffer[] = [];
      let size = 0;
      let tooBig = false;
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBody) tooBig = true;
        else chunks.push(chunk);
      });
      req.on('end', () => resolve(tooBig ? null : Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => resolve(null));
    });
  }

  function relay(res: http.ServerResponse, response: { status: number; headers: http.IncomingHttpHeaders; text: string }): void {
    const headers: Record<string, string> = {};
    for (const name of ['content-type', 'api-version', 'docker-experimental', 'ostype', 'server']) if (typeof response.headers[name] === 'string') headers[name] = response.headers[name] as string;
    res.writeHead(response.status, headers);
    res.end(response.text);
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const route = matchRoute(req.method ?? '', req.url ?? '');
    if (!route) return denyResponse(res, 403, 'call_not_allowed');
    if (route.kind === 'ping') {
      note({ type: 'allowed', route: 'ping' });
      return relay(res, await ask(req.method!, req.url!));
    }
    if (route.kind === 'create') {
      const text = await readBody(req);
      if (text === null) return denyResponse(res, 413, 'body_too_large');
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return denyResponse(res, 400, 'body_not_json');
      }
      const candidate = body as Record<string, any> | null;
      const app = candidate?.Labels && Object.hasOwn(candidate.Labels, APP_LABEL);
      const verdict = app ? validateAppCreateBody(candidate!, options.apps?.profiles ?? [], options.apps?.limits) : validateCreateBody(body, profiles);
      if (!verdict.ok) return denyResponse(res, 403, verdict.reason);
      // Label from another instance would escape the capacity account. App and executable have different labels.
      if (sandboxWorkers && !(app ? candidate!.Labels[WORKER_LABEL] === appsWorker : sandboxWorkers.has(candidate!.Labels[WORKER_LABEL]))) return denyResponse(res, 403, 'worker_not_allowed');
      note({ type: 'allowed', route: 'create' });
      // Reserialize the validated body before forwarding it. This prevents differences between the proxy and Docker
      // parsers from changing how duplicate keys, key order or trailing garbage are interpreted.
      let release!: () => void;
      const previous=creating; creating=new Promise<void>(resolve=>{release=resolve;});
      await previous;
      let response: Awaited<ReturnType<typeof ask>>;
      try {
        // Create without an outcome: a slow Docker can still materialize it. After the deficiency, the container, if any, already
        // appears in the labelled inventory that the capacity account below reads; then the latch resolves without intervention.
        if(uncertain){
          if(Date.now()-uncertainSince<uncertainGrace) return denyResponse(res,503,'inventory_uncertain');
          const filters=encodeURIComponent(JSON.stringify({label:[`${MANAGED_LABEL}=1`]}));
          if((await ask('GET',`/containers/json?all=1&filters=${filters}`)).status!==200) return denyResponse(res,503,'inventory_uncertain');
          if(options.uncertainFile&&existsSync(options.uncertainFile))unlinkSync(options.uncertainFile);
          uncertain=false;note({type:'allowed',route:'uncertain_resolved'});
        }
        if(options.maxMemoryBytes!==undefined || options.maxContainers!==undefined || options.apps){
          const filters=encodeURIComponent(JSON.stringify({label:[`${MANAGED_LABEL}=1`]}));
          const inventory=await ask('GET',`/containers/json?all=1&filters=${filters}`);
          if(inventory.status!==200) return denyResponse(res,503,'inventory_unavailable');
          const found=JSON.parse(inventory.text) as Array<{Id:string;Labels?:Record<string,string>}>;
          if(!Array.isArray(found))return denyResponse(res,503,'inventory_unavailable');
          const items=found.filter(item=>ours(item.Labels));
          const appItems=items.filter(item=>Boolean(item.Labels?.[APP_LABEL]));
          if(app&&appItems.length>=(options.apps?.maxRunning??0))return denyResponse(res,409,'app_capacity');
          const runItems=items.filter(item=>!item.Labels?.[APP_LABEL]);
          let memory=0;
          for(const item of app?[]:runItems){
            const info=await ask('GET',`/containers/${item.Id}/json`);
            if(info.status!==200)return denyResponse(res,503,'inventory_unavailable');
            const bytes=JSON.parse(info.text)?.HostConfig?.Memory;
            if(!Number.isSafeInteger(bytes)||bytes<=0)return denyResponse(res,503,'inventory_unavailable');
            memory+=bytes;
          }
          const bytes=(body as {HostConfig:{Memory:number}}).HostConfig.Memory;
          if(!app&&(runItems.length+1>(options.maxContainers??Number.MAX_SAFE_INTEGER)||memory+bytes>(options.maxMemoryBytes??Number.MAX_SAFE_INTEGER)))return denyResponse(res,409,'physical_capacity');
        }
        // Write-ahead: Drop between shipping and response also makes latch durable. Only definitive outcome removes it.
        uncertain=true;uncertainSince=Date.now();
        if(options.uncertainFile)writeFileSync(options.uncertainFile,'create_pending\n',{mode:0o600,flush:true});
        response=await ask('POST',req.url!,JSON.stringify(body));
        const definitive=response.status>=400&&response.status<500 || response.status===201&&/^[a-f0-9]{12,64}$/.test(String(JSON.parse(response.text)?.Id));
        if(definitive){if(options.uncertainFile)unlinkSync(options.uncertainFile);uncertain=false;}
      } finally {release();}
      if (response.status === 201) {
        const id = (JSON.parse(response.text) as { Id?: unknown }).Id;
        if (typeof id === 'string') owned.add(id);
      }
      return relay(res, response);
    }
    if (route.kind === 'list') {
      if (workers && !workers.has(route.worker)) return denyResponse(res, 403, 'worker_not_allowed');
      note({ type: 'allowed', route: 'list' });
      return relay(res, await ask('GET', req.url!));
    }
    // attach only passes by upgrade (gross flow of entrada/saida); common request to this route is not accepted.
    if (route.action === 'attach') return denyResponse(res, 400, 'attach_requires_upgrade');
    if (!(await isManaged(route.id))) return denyResponse(res, 403, 'container_not_managed');
    note({ type: 'allowed', route: describe(route) });
    relay(res, await ask(req.method!, req.url!));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) denyResponse(res, 502, 'upstream_error');
      else res.destroy();
    });
  });

  async function handleUpgrade(req: http.IncomingMessage, client: net.Socket, head: Buffer): Promise<void> {
    const refuse = (status: number, reason: string) => {
      note({ type: 'denied', reason });
      client.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const route = matchRoute(req.method ?? '', req.url ?? '');
    if (!route || route.kind !== 'container' || route.action !== 'attach') return refuse(403, 'call_not_allowed');
    if (!(await isManaged(route.id))) return refuse(403, 'container_not_managed');
    if (client.destroyed) return;
    note({ type: 'allowed', route: 'container.attach' });
    const up = http.request({ ...upstream, method: 'POST', path: req.url!, headers: { host: 'docker', connection: 'Upgrade', upgrade: 'tcp' } });
    up.on('upgrade', (_response, remote: net.Socket, remoteHead: Buffer) => {
      // The client quit while Docker was answering, nothing to call.
      if (client.destroyed) return void remote.destroy();
      client.write('HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.multiplexed-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
      if (remoteHead.length) client.write(remoteHead);
      if (head.length) remote.write(head);
      client.pipe(remote);
      remote.pipe(client);
      tunnels.add(client).add(remote);
      const closeBoth = () => { client.destroy(); remote.destroy(); };
      client.on('close', () => tunnels.delete(client));
      remote.on('close', () => tunnels.delete(remote));
      client.on('error', closeBoth);
      remote.on('error', closeBoth);
      client.on('close', () => remote.destroy());
      remote.on('close', () => client.destroy());
    });
    up.on('response', response => {
      response.resume();
      refuse(response.statusCode === 404 ? 404 : 502, 'upstream_refused');
    });
    up.on('error', () => client.destroy());
    up.end();
  }
  server.on('upgrade', (req, socket: net.Socket, head) => {
    handleUpgrade(req, socket, head).catch(() => socket.destroy());
  });

  return {
    server,
    stats,
    listen(endpoint) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        if ('socketPath' in endpoint) {
          if (existsSync(endpoint.socketPath)) unlinkSync(endpoint.socketPath);
          server.listen(endpoint.socketPath, () => {
            // Only the process owner talks to the proxy.
            try { chmodSync(endpoint.socketPath, 0o600); } catch { /* chmod-free socket systems */ }
            resolve(endpoint);
          });
        } else {
          server.listen(endpoint.port, endpoint.host, () => resolve({ host: endpoint.host, port: (server.address() as net.AddressInfo).port }));
        }
      });
    },
    close() {
      return new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
        for (const socket of tunnels) socket.destroy();
      });
    },
  };
}
