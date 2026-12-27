// Minimum and closed HTTP client of model adapters. Adapted from F0 laboratory transport pattern
// (spikes/routing/transport.mjs), but production: destination conferred by the exit policy, connection to the admitted address (not to name),
// authorization re-conference with open connection and before the first byte, no redirection, no environment proxy, no implicit repetition,
// response with size limit. Nothing that passes here (head, body, key) enters error message.
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import type { EgressPolicy, EgressTarget } from './egress.ts';
import { TransportError } from './transport.ts';
import { connectTunnel } from './tunnel.ts';

export type Lookup = (hostname: string) => Promise<string[]>;

export const defaultLookup: Lookup = async hostname => (await dns.promises.lookup(hostname, { all: true, verbatim: true })).map(entry => entry.address);

export interface PostOptions {
  /** Provider base URL (already registered). */
  endpoint: string;
  /** Path added to base e.g. /chat/completions. */
  path: string;
  egress: EgressPolicy;
  body: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  beforeSend(): Promise<void>;
  lookup?: Lookup;
  /** Explicit installation porter. Failure in it never allows direct exit. */
  proxy?: string;
  /** Response limit, bytes. 1 MiB Standard. */
  maxResponseBytes?: number;
  /** Time to open connection (DNS and TLS included). Default 10 s. */
  connectTimeoutMs?: number;
  /** Extra TLS options (e.g. `ca` from a test server). */
  tls?: tls.ConnectionOptions;
  /** Accepted status in addition to 200 (MCP responds 202 bodyless to notifications). Accepted response without body solves `null`. */
  acceptStatuses?: readonly number[];
  /** Receives the headers of the accepted reply (MCP: Mcp-Session-Id). Never register content. */
  onHeaders?(headers: http.IncomingHttpHeaders): void;
  /** Stream mode: accepts text/event-stream and delivers each `data:` to the destination. An provider that ignores the stream and responds JSON remains accepted. */
  sse?: SseSink;
  /** Work connectors (DAT-207): method (POST standard), body type (JSON standard), reading as text and accepted empty body. Empty body in GET does not take content-length. */
  method?: 'GET' | 'POST' | 'DELETE';
  contentType?: string;
  text?: boolean;
  allowEmpty?: boolean;
  /** Status of refusal whose body is read (up to 64 KiB) and delivered to `onRejected`. Without this the body of error is never read. */
  rejectedStatuses?: readonly number[];
  /** It transforms the body of refusal into the text accompanying the TransportError (already written); null = without text. */
  onRejected?(body: string): string | null;
}

const maxRejectedBytes = 65_536;

/** `postJson` result when the answer was read as stream SSE (the content has already been delivered to `SseSink`). */
export const streamed = Symbol('datacube.router.streamed');

export interface SseSink {
  /** A full SSE event (`data:` lines joined by LF). You can launch TransportError('response') to bring down the connection. */
  event(data: string): void;
  /** The body ended clean. Launch TransportError('response') if the answer was incomplete. */
  end(): void;
  /** Maximum silence between two body pieces. Standard 60 seconds. */
  idleTimeoutMs?: number;
  /** Limit of an event in characters. Pattern 256 KiB. */
  maxEventChars?: number;
  /** Full-body limit, bytes. 16 MiB pattern. */
  maxTotalBytes?: number;
}

/** Separate the body SSE at events (`data:` of each event joined by LF; comments, id, event and retry are ignored). */
export class SseParser {
  #buffer = '';
  #data: string[] = [];
  readonly #decoder = new TextDecoder('utf-8');
  readonly #maxEventChars: number;
  readonly #emit: (data: string) => void;
  constructor(emit: (data: string) => void, maxEventChars: number) {
    this.#emit = emit;
    this.#maxEventChars = maxEventChars;
  }
  push(chunk: Buffer): void {
    this.#buffer += this.#decoder.decode(chunk, { stream: true });
    let index: number;
    while ((index = this.#buffer.search(/\r\n|\n|\r/)) !== -1) {
      const match = /^(\r\n|\n|\r)/.exec(this.#buffer.slice(index))![0];
      // A CR at the end of the piece could be the beginning of a CRLF: wait for the next piece.
      if (match === '\r' && index + 1 === this.#buffer.length) return;
      const line = this.#buffer.slice(0, index);
      this.#buffer = this.#buffer.slice(index + match.length);
      this.#line(line);
    }
    if (this.#buffer.length > this.#maxEventChars) throw new TransportError('response');
  }
  /** End of body: an event without final blank line is still delivered. */
  finish(): void {
    this.#buffer += this.#decoder.decode();
    if (this.#buffer.length > 0) this.#line(this.#buffer);
    this.#buffer = '';
    this.#dispatch();
  }
  #line(line: string): void {
    if (line === '') return this.#dispatch();
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    if (field !== 'data') return;
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    this.#data.push(value);
    if (this.#data.reduce((sum, item) => sum + item.length + 1, 0) > this.#maxEventChars) throw new TransportError('response');
  }
  #dispatch(): void {
    if (this.#data.length === 0) return;
    const data = this.#data.join(String.fromCharCode(10));
    this.#data = [];
    this.#emit(data);
  }
}

const userAgent = 'datacube-model-router/1';

class SingleSocketAgent extends http.Agent {
  readonly #socket: net.Socket;
  constructor(socket: net.Socket) {
    super({ keepAlive: false, maxSockets: 1 });
    this.#socket = socket;
  }
  override createConnection(): net.Socket {
    return this.#socket;
  }
}

function connectOne(target: EgressTarget, address: string, signal: AbortSignal, timeoutMs: number, extra: tls.ConnectionOptions | undefined): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new TransportError('aborted'));
      return;
    }
    const socket: net.Socket = target.secure
      ? tls.connect({ host: address, port: target.port, ...(target.literal ? {} : { servername: target.hostname }), ALPNProtocols: ['http/1.1'], minVersion: 'TLSv1.2', ...extra })
      : net.connect({ host: address, port: target.port });
    const ready = target.secure ? 'secureConnect' : 'connect';
    let settled = false;
    const done = (error: TransportError | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      socket.removeListener('error', onError);
      socket.removeListener(ready, onReady);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        // Error after connecting (server that drops the connection while the last conference runs) cannot become untreated exception.
        socket.on('error', () => {});
        resolve(socket);
      }
    };
    const onReady = (): void => done(null);
    const onError = (): void => done(new TransportError('network'));
    const onAbort = (): void => done(new TransportError('aborted'));
    const timer = setTimeout(() => done(new TransportError('timeout')), timeoutMs);
    socket.once(ready, onReady);
    socket.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Maximum addresses attempted by destination. */
const maxAddresses = 4;

/**
 * * Try the addresses already checked by the policy, in order, until one connects (a name with multiple addresses does not fail just because the first is out). Each
 * address has a slice of the connection deadline. Abortion interrupts everything; exhausting the addresses is network failure.
 */
async function connect(target: EgressTarget, addresses: readonly string[], signal: AbortSignal, timeoutMs: number, extra: tls.ConnectionOptions | undefined): Promise<net.Socket> {
  const list = addresses.slice(0, maxAddresses);
  const slice = Math.max(1000, Math.floor(timeoutMs / Math.max(1, list.length)));
  const deadline = Date.now() + timeoutMs;
  let last = new TransportError('network');
  for (const address of list) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      return await connectOne(target, address, signal, Math.min(slice, remaining), extra);
    } catch (error) {
      if (!(error instanceof TransportError)) throw error;
      if (error.kind === 'aborted') throw error;
      last = error;
    }
  }
  throw last;
}

function exchange(socket: net.Socket, target: EgressTarget, options: PostOptions): Promise<unknown> {
  const limit = options.maxResponseBytes ?? 1_048_576;
  return new Promise((resolve, reject) => {
    // The deadline may have burst while the last conference was running: no byte of the request leaves after the abortion.
    if (options.signal.aborted) {
      reject(new TransportError('aborted'));
      return;
    }
    const agent = new SingleSocketAgent(socket);
    const defaultPort = target.secure ? 443 : 80;
    const request = http.request({
      agent,
      method: options.method ?? 'POST',
      host: target.hostname,
      port: target.port,
      path: `${target.basePath}${options.path}`,
      headers: {
        ...options.headers,
        host: target.port === defaultPort ? (target.literal && target.hostname.includes(':') ? `[${target.hostname}]` : target.hostname) : `${target.hostname}:${target.port}`,
        ...options.body === '' && options.method === 'GET' ? {} : { 'content-type': options.contentType ?? 'application/json', 'content-length': String(Buffer.byteLength(options.body)) },
        accept: options.headers.accept ?? (options.sse ? 'text/event-stream, application/json' : 'application/json'),
        connection: 'close',
        'user-agent': userAgent,
      },
    });
    let settled = false;
    const finish = (error: TransportError | null, value?: unknown): void => {
      if (settled) return;
      settled = true;
      options.signal.removeEventListener('abort', onAbort);
      if (error) {
        request.destroy();
        socket.destroy();
        reject(error);
      } else resolve(value);
    };
    const onAbort = (): void => finish(new TransportError('aborted'));
    options.signal.addEventListener('abort', onAbort, { once: true });
    if (options.signal.aborted) {
      onAbort();
      return;
    }
    request.on('error', () => finish(new TransportError(options.signal.aborted ? 'aborted' : 'network')));
    request.on('response', response => {
      // Any status other than 200 (including redirection) is flawed: nothing is followed and the body of error is not even read.
      const extra = options.acceptStatuses?.includes(response.statusCode ?? 0) === true && response.statusCode !== 200;
      if (response.statusCode !== 200 && !extra) {
        if (options.onRejected && options.rejectedStatuses?.includes(response.statusCode ?? 0)) {
          const status = response.statusCode ?? null;
          const parts: Buffer[] = [];
          let size = 0;
          const close = (): void => {
            if (settled) return;
            clearTimeout(timer);
            let message: string | null = null;
            try { message = options.onRejected!(Buffer.concat(parts).toString('utf8')); } catch { /* unreadable body: status only */ }
            response.destroy();
            finish(new TransportError('status', status, message));
          };
          const timer = setTimeout(close, 5_000);
          response.on('data', (chunk: Buffer) => { size += chunk.length; if (size > maxRejectedBytes) close(); else parts.push(chunk); });
          response.on('end', close);
          response.on('error', close);
          response.on('aborted', close);
          return;
        }
        response.destroy();
        finish(new TransportError('status', response.statusCode ?? null));
        return;
      }
      options.onHeaders?.(response.headers);
      if (extra) {
        response.resume();
        response.on('end', () => finish(null, null));
        response.on('error', () => finish(new TransportError('network')));
        return;
      }
      const sink = options.sse;
      if (sink && String(response.headers['content-type'] ?? '').toLowerCase().startsWith('text/event-stream')) {
        // Stream: Each event is delivered on arrival. Long silence, large event or large total body knock out the connection.
        const idleMs = sink.idleTimeoutMs ?? 60_000;
        const totalLimit = sink.maxTotalBytes ?? 16_777_216;
        let total = 0;
        let idle: NodeJS.Timeout | undefined;
        const clear = (): void => { if (idle) clearTimeout(idle); };
        const rearm = (): void => { clear(); idle = setTimeout(() => finish(new TransportError('timeout')), idleMs); };
        const fail = (error: unknown): void => { clear(); finish(error instanceof TransportError ? error : new TransportError('response')); };
        const parser = new SseParser(data => { sink.event(data); }, sink.maxEventChars ?? 262_144);
        rearm();
        response.on('data', (chunk: Buffer) => {
          if (settled) return;
          total += chunk.length;
          if (total > totalLimit) return fail(new TransportError('response'));
          rearm();
          try { parser.push(chunk); } catch (error) { fail(error); }
        });
        response.on('error', () => { clear(); finish(new TransportError(options.signal.aborted ? 'aborted' : 'network')); });
        response.on('aborted', () => { clear(); finish(new TransportError(options.signal.aborted ? 'aborted' : 'network')); });
        response.on('end', () => {
          clear();
          if (settled) return;
          try { parser.finish(); sink.end(); finish(null, streamed); } catch (error) { fail(error); }
        });
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > limit) {
          response.destroy();
          finish(new TransportError('response'));
        } else chunks.push(chunk);
      });
      response.on('error', () => finish(new TransportError('network')));
      response.on('end', () => {
        try {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (options.text) finish(null, raw);
          else if (options.allowEmpty && raw.trim() === '') finish(null, null);
          else finish(null, JSON.parse(raw));
        } catch {
          finish(new TransportError('response'));
        }
      });
    });
    request.end(options.body);
  });
}

/** POST JSON. Returns the JSON from the 200 answer or launches TransportError (destiny denied launches RouteRefusal before any connection). */
export async function postJson(options: PostOptions): Promise<unknown> {
  const target = options.egress.check(options.endpoint);
  if (options.signal.aborted) throw new TransportError('aborted');
  if (options.proxy !== undefined) {
    if (!target.secure || target.port !== 443 || target.literal) throw new TransportError('destination');
    // The isolated API does not solve public DNS: the gateway repeats check/admit and fixes IP.
    const socket = await connectTunnel(options.proxy, target.hostname, options.signal, options.connectTimeoutMs ?? 10_000, options.tls);
    try {
      await options.beforeSend();
      if (options.signal.aborted) throw new TransportError('aborted');
      return await exchange(socket, target, options);
    } finally { socket.destroy(); }
  }
  let addresses: string[];
  if (target.literal) addresses = [target.hostname];
  else {
    try {
      addresses = await Promise.race([
        (options.lookup ?? defaultLookup)(target.hostname),
        new Promise<never>((_, reject) => { options.signal.addEventListener('abort', () => reject(new TransportError('aborted')), { once: true }); }),
      ]);
    } catch (error) {
      throw error instanceof TransportError ? error : new TransportError('network');
    }
  }
  const admitted = options.egress.admit(target, addresses);
  const socket = await connect(target, admitted, options.signal, options.connectTimeoutMs ?? 10_000, options.tls);
  try {
    // Open connection, no byte of the request sent: the last conference of authorization takes place here.
    await options.beforeSend();
    // Abortion (time of trial) may have arrived during the conference: the exchange listener did not yet exist. No byte and no promise hung.
    if (options.signal.aborted) throw new TransportError('aborted');
    return await exchange(socket, target, options);
  } finally {
    socket.destroy();
  }
}
