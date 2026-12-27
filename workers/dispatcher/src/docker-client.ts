// Minimal Docker Engine API client: only closed proxy list calls (docker-policy.ts). Talk to PROXY, never with
// Docker socket. Container input and output pass through the attach (multiplexed flow), which is where the job
// with parameters and secrets enters (default entry) without playing argv, environment or disk.
import http from 'node:http';
import type net from 'node:net';
import type { Endpoint } from './docker-proxy.ts';

export class DockerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'DockerError';
    this.status = status;
  }
}

export interface ContainerState {
  OOMKilled: boolean;
  ExitCode: number;
  Running: boolean;
  Error: string;
}

export interface Attached {
  /** Write in the standard container entry. Do not close the script: job is framed by size (see sandbox.frameJob). */
  send(data: Buffer): void;
  /** It concludes when socket no longer uses private bootstrap buffer. */
  sendPrivate?(data:Buffer):Promise<void>;
  onData(handler: (stream: 'stdout' | 'stderr', chunk: Buffer) => void): void;
  /** Solves when the container closes the stream (or the connection falls). */
  closed: Promise<void>;
  destroy(): void;
  /** Bytes written that Docker hasn't read yet (app container: brake the sender too fast). */
  backlog?(): number;
  /** Solves when the writing queue accepts more (or the connection falls). */
  drained?(): Promise<void>;
}

export interface DockerClient {
  ping(): Promise<void>;
  create(body: unknown, name: string): Promise<string>;
  attach(id: string): Promise<Attached>;
  start(id: string): Promise<void>;
  wait(id: string,timeoutMs?:number): Promise<number>;
  /** SIGKILL. Container that's already gone is no mistake. */
  kill(id: string): Promise<void>;
  inspect(id: string): Promise<ContainerState>;
  remove(id: string): Promise<void>;
  /** Container Ids (living or not) of this dispatcher, to clean up what's left of a fall. */
  listManaged(worker: string): Promise<string[]>;
  /** This dispatcher container id with the process label, or null if Docker does not have it (create without outcome). */
  findManaged?(worker: string, processId: string): Promise<string | null>;
}

const maxJson = 1_048_576;

function call(endpoint: Endpoint, method: string, path: string, body?: unknown,timeoutMs=10000): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const request = http.request({ ...endpoint, method, path, headers: { host: 'docker', ...(payload !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) } }, response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxJson) request.destroy(new DockerError('resposta grande demais', 502));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any;
        try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
        resolve({ status: response.statusCode ?? 502, json });
      });
    });
    request.on('error', reject);
    request.setTimeout(timeoutMs,()=>request.destroy(new DockerError('docker_timeout',504)));
    request.end(payload);
  });
}

function expect(result: { status: number; json: any }, ok: number[], what: string): any {
  if (!ok.includes(result.status)) throw new DockerError(`${what}: HTTP ${result.status}${typeof result.json?.message === 'string' ? ` (${result.json.message})` : ''}`, result.status);
  return result.json;
}

/** Separates Docker multiplexed flow: 8 bytes frames (type, 0, 0, 0, BE size) + load. */
export function createDemuxer(handler: (stream: 'stdout' | 'stderr', chunk: Buffer) => void): (data: Buffer) => void {
  let pending: Buffer = Buffer.alloc(0);
  return data => {
    pending = pending.length === 0 ? data : Buffer.concat([pending, data]);
    while (pending.length >= 8) {
      const size = pending.readUInt32BE(4);
      if (pending.length < 8 + size) return;
      const type = pending[0];
      if (type === 1 || type === 2) handler(type === 1 ? 'stdout' : 'stderr', pending.subarray(8, 8 + size));
      pending = pending.subarray(8 + size);
    }
  };
}

export function createDockerClient(endpoint: Endpoint): DockerClient {
  return {
    async ping() {
      expect(await call(endpoint, 'GET', '/_ping'), [200], 'ping');
    },
    async create(body, name) {
      // More than the create of the proxy (30 s), which still counts inventory before.
      const json = expect(await call(endpoint, 'POST', `/containers/create?name=${name}&platform=linux/amd64`, body,45000), [201], 'create');
      if (typeof json?.Id !== 'string') throw new DockerError('create sem Id', 502);
      return json.Id;
    },
    attach(id) {
      return new Promise((resolve, reject) => {
        const request = http.request({ ...endpoint, method: 'POST', path: `/containers/${id}/attach?stream=1&stdin=1&stdout=1&stderr=1`, headers: { host: 'docker', connection: 'Upgrade', upgrade: 'tcp' } });
        request.on('upgrade', (_response, socket: net.Socket, head: Buffer) => {
          socket.setTimeout(0);
          let handler: (stream: 'stdout' | 'stderr', chunk: Buffer) => void = () => {};
          const demux = createDemuxer((stream, chunk) => handler(stream, chunk));
          const closed = new Promise<void>(done => { socket.on('close', () => done()); socket.on('error', () => done()); });
          socket.on('data', demux);
          // The rest that came with the 101 is already flow; delivery after the caller registers the handler.
          setImmediate(() => { if (head.length) demux(head); });
          resolve({
            send: data => { socket.write(data); },
            sendPrivate: data => new Promise<void>((done,fail)=>{
              const timeout=setTimeout(()=>socket.destroy(new Error('attach_private_write_timeout')),10000);
              timeout.unref();
              socket.write(data,error=>{clearTimeout(timeout);if(error)fail(error);else done();});
            }),
            onData: next => { handler = next; },
            closed,
            destroy: () => { socket.destroy(); },
            backlog: () => socket.writableLength,
            drained: () => new Promise<void>(done => {
              // There is only a drain after a write() that has crossed the line; waiting for it with a smaller piece pending never comes back.
              if (!socket.writableNeedDrain || socket.destroyed) return done();
              const finish = (): void => { socket.off('drain', finish).off('close', finish); done(); };
              socket.once('drain', finish).once('close', finish);
            }),
          });
        });
        request.on('response', response => {
          response.resume();
          reject(new DockerError(`attach: HTTP ${response.statusCode}`, response.statusCode ?? 502));
        });
        request.on('error', reject);
        request.setTimeout(10000,()=>request.destroy(new DockerError('attach_timeout',504)));
        request.end();
      });
    },
    async start(id) {
      expect(await call(endpoint, 'POST', `/containers/${id}/start`), [204, 304], 'start');
    },
    async wait(id,timeoutMs=300000) {
      const json = expect(await call(endpoint, 'POST', `/containers/${id}/wait?condition=not-running`,undefined,timeoutMs), [200], 'wait');
      if (!Number.isInteger(json?.StatusCode)) throw new DockerError('wait sem StatusCode', 502);
      return json.StatusCode;
    },
    async kill(id) {
      const result = await call(endpoint, 'POST', `/containers/${id}/kill?signal=KILL`);
      // 409: the container is no longer running; 404: it has been removed. The two are the desired result.
      expect(result, [204, 404, 409], 'kill');
    },
    async inspect(id) {
      const json = expect(await call(endpoint, 'GET', `/containers/${id}/json`), [200], 'inspect');
      const state = json?.State;
      if (!state || typeof state.OOMKilled !== 'boolean' || !Number.isInteger(state.ExitCode)) throw new DockerError('inspect sem State', 502);
      return { OOMKilled: state.OOMKilled, ExitCode: state.ExitCode, Running: Boolean(state.Running), Error: typeof state.Error === 'string' ? state.Error : '' };
    },
    async listManaged(worker) {
      const filters = encodeURIComponent(JSON.stringify({ label: [`datacube.managed=1`, `datacube.worker=${worker}`] }));
      const json = expect(await call(endpoint, 'GET', `/containers/json?all=1&filters=${filters}`), [200], 'list');
      if(!Array.isArray(json))throw new DockerError('list sem itens',502);
      return json.map((item: { Id?: unknown }) => String(item.Id)).filter(id => /^[a-f0-9]{12,64}$/.test(id));
    },
    async findManaged(worker, processId) {
      const filters = encodeURIComponent(JSON.stringify({ label: [`datacube.managed=1`, `datacube.worker=${worker}`] }));
      const json = expect(await call(endpoint, 'GET', `/containers/json?all=1&filters=${filters}`), [200], 'list');
      if (!Array.isArray(json)) throw new DockerError('list sem itens', 502);
      const item = json.find((c: { Labels?: Record<string, string> }) => c?.Labels?.['datacube.process'] === processId);
      return item && /^[a-f0-9]{12,64}$/.test(String(item.Id)) ? String(item.Id) : null;
    },
    async remove(id) {
      expect(await call(endpoint, 'DELETE', `/containers/${id}?force=1&v=1`), [204, 404], 'remove');
    },
  };
}
