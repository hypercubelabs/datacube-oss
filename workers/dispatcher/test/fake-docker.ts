// Lie Docker for Docker-free tests: Speaks the minimum of Engine API (create, attach with upgrade, start, wait,
// kill, inspect, delete, list) in TCP loopback and runs a script instead of the worker. Log every incoming call,
// so the tests can prove what the proxy let (or not) get to "Docker".
import http from 'node:http';
import type net from 'node:net';

export interface Behavior {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  oomKilled?: boolean;
  /** Keep running until you receive kill (simula timeout, cancellation and loss of lease). */
  hang?: boolean;
}

export interface FakeContainer {
  id: string;
  body: any;
  name: string;
  stdin: Buffer;
  /** Bytes of the input files that came after JSON from the job (DAT-38), in alphabetical order of the names. */
  files?: Buffer;
  state: { Running: boolean; OOMKilled: boolean; ExitCode: number; Error: string };
  removed: boolean;
}

export interface FakeDocker {
  endpoint: { host: string; port: number };
  requests: Array<{ method: string; url: string }>;
  /** Raw text of each body received in containers/create (to prove what the proxy forwards). */
  rawCreateBodies: string[];
  containers: Map<string, FakeContainer>;
  close(): Promise<void>;
}

const frame = (type: 1 | 2, text: string): Buffer => {
  const payload = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = type;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
};

export async function startFakeDocker(script: (job: any, container: FakeContainer) => Behavior | Promise<Behavior>): Promise<FakeDocker> {
  const containers = new Map<string, FakeContainer>();
  const requests: FakeDocker['requests'] = [];
  const rawCreateBodies: string[] = [];
  const waiters = new Map<string, Array<(code: number) => void>>();
  const sockets = new Map<string, net.Socket>();
  const started = new Set<string>();
  const stdinDone = new Set<string>();
  const attached = new Set<net.Socket>();
  let counter = 0;

  const finish = (container: FakeContainer, behavior: Behavior, killed = false) => {
    if (!container.state.Running) return;
    container.state.Running = false;
    container.state.OOMKilled = Boolean(behavior.oomKilled) && !killed;
    container.state.ExitCode = killed ? 137 : (behavior.exitCode ?? 0);
    const socket = sockets.get(container.id);
    if (socket && !socket.destroyed) {
      if (!killed && behavior.stdout) socket.write(frame(1, behavior.stdout));
      if (!killed && behavior.stderr) socket.write(frame(2, behavior.stderr));
      socket.end();
    }
    for (const resolve of waiters.get(container.id) ?? []) resolve(container.state.ExitCode);
    waiters.set(container.id, []);
  };

  const maybeRun = async (container: FakeContainer) => {
    if (!started.has(container.id) || !stdinDone.has(container.id)) return;
    let job: any;
    try { job = JSON.parse(container.stdin.toString('utf8')); } catch { job = undefined; }
    const behavior = await script(job, container);
    if (!behavior.hang) finish(container, behavior);
  };

  const json = (res: http.ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    requests.push({ method: req.method!, url: req.url! });
    const url = req.url!.replace(/^\/v1\.[0-9]+/, '');
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
      if (url.startsWith('/containers/create')) rawCreateBodies.push(Buffer.concat(chunks).toString('utf8'));
      if (url === '/_ping') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('OK'); }
      if (req.method === 'GET' && url.startsWith('/containers/json')) {
        // Like the real Docker: only comes back who has all the labels ordered.
        const wanted = (JSON.parse(new URL(url, 'http://x').searchParams.get('filters') ?? '{}').label ?? []) as string[];
        const matches = (labels: Record<string, string>) => wanted.every(label => { const [key, ...value] = label.split('='); return labels[key!] === value.join('='); });
        return json(res, 200, [...containers.values()].filter(item => !item.removed && matches(item.body?.Labels ?? {})).map(item => ({ Id: item.id, Labels: item.body?.Labels ?? {} })));
      }
      if (url.startsWith('/containers/create')) {
        const id = (++counter).toString(16).padStart(64, 'a');
        containers.set(id, { id, body, name: new URL(url, 'http://x').searchParams.get('name') ?? '', stdin: Buffer.alloc(0), files: Buffer.alloc(0), state: { Running: false, OOMKilled: false, ExitCode: 0, Error: '' }, removed: false });
        return json(res, 201, { Id: id, Warnings: [] });
      }
      const match = /^\/containers\/([a-f0-9]+)(?:\/(\w+))?/.exec(url);
      const container = match ? containers.get(match[1]!) : undefined;
      if (!match || !container || container.removed) return json(res, 404, { message: 'No such container' });
      const verb = match[2];
      if (req.method === 'DELETE') { container.removed = true; finish(container, {}, true); return json(res, 204); }
      if (verb === 'json') return json(res, 200, { Id: container.id, Config: { Labels: container.body.Labels }, HostConfig:container.body.HostConfig, State: container.state });
      if (verb === 'start') { container.state.Running = true; started.add(container.id); void maybeRun(container); return json(res, 204); }
      if (verb === 'kill') { if (!container.state.Running) return json(res, 409, { message: 'not running' }); finish(container, {}, true); return json(res, 204); }
      if (verb === 'wait') {
        if (!container.state.Running && started.has(container.id)) return json(res, 200, { StatusCode: container.state.ExitCode });
        waiters.set(container.id, [...(waiters.get(container.id) ?? []), code => json(res, 200, { StatusCode: code })]);
        return;
      }
      json(res, 404, { message: 'rota desconhecida' });
    });
  });
  server.on('upgrade', (req, socket: net.Socket) => {
    requests.push({ method: req.method!, url: req.url! });
    const match = /^\/containers\/([a-f0-9]+)\/attach/.exec(req.url!.replace(/^\/v1\.[0-9]+/, ''));
    const container = match ? containers.get(match[1]!) : undefined;
    if (!container) { socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n'); return; }
    socket.write('HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.multiplexed-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
    sockets.set(container.id, socket);
    attached.add(socket);
    socket.on('close', () => attached.delete(socket));
    socket.on('data', (chunk: Buffer) => {
      container.stdin = Buffer.concat([container.stdin, chunk]);
      // Entrance framed (size, line breaker, N bytes). Job only "comes" when the whole body was received.
      const newline = container.stdin.indexOf(10);
      if (newline < 0 || stdinDone.has(container.id)) return;
      const size = Number(container.stdin.subarray(0, newline).toString());
      if (container.stdin.length < newline + 1 + size) return;
      // Input files (DAT-38): JSON declares `files: {nome: tamanho}` and `tables: [{size}]` (DAT-334) and bytes come after it; the job only "comes" with everything.
      const json = container.stdin.subarray(newline + 1, newline + 1 + size);
      let declared = 0;
      try {
        const job = JSON.parse(json.toString('utf8')) as { files?: Record<string, number>; tables?: Array<{ size: number }> };
        declared = [...Object.values(job.files ?? {}), ...(job.tables ?? []).map(table => table.size)].reduce((sum, length) => sum + Number(length), 0);
      } catch { /* crooked job: the script decides */ }
      if (container.stdin.length >= newline + 1 + size + declared) {
        container.files = container.stdin.subarray(newline + 1 + size, newline + 1 + size + declared);
        container.stdin = json;
        stdinDone.add(container.id);
        void maybeRun(container);
      }
    });
    socket.on('error', () => {});
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    endpoint: { host: '127.0.0.1', port }, requests, rawCreateBodies, containers,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); for (const socket of attached) socket.destroy(); }),
  };
}
