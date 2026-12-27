// API channel -> dispatcher of hosted Apps (DAT-279, CMP-06). The API never talks to Docker or the app container: it opens an TCP
// connection to the dispatcher (internal network), sends a signed preamble line and, after `OK`, the connection turns into a byte tube until the
// app port inside the container (by the bridge frames at the default input and output). Same protocol for HTTP and WebSocket.
//
// Preamble: base64url(JSON) "." base64url(HMAC-SHA256(channel key, base64url(JSON))) and "\n". JSON says operation (info or connect),
// tenant, workspace, app and deployment, deadline (30 s) and a nonce of single use. The channel key is derived from the policy key of the
// installation (DATACUBE_POLICY_KEY, same in API and dispatcher), with own label: is not for any other signature.
// Only the API (authorizations' owner) issues preambles; the dispatcher confers the signature, the term, the nonce and the deployment request is what runs.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import net from 'node:net';

export const CHANNEL_PROTOCOL = 1;
const MAX_LINE = 4096;
const TTL_MS = 30_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export type ChannelRequest =
  | { v: 1; op: 'info'; exp: number; nonce: string }
  | { v: 1; op: 'connect'; tenant: string; workspace: string; app: string; deployment: string; exp: number; nonce: string; transport?:'websocket'|'http-stream' };
type ChannelCommand={op:'info'}|Omit<Extract<ChannelRequest,{op:'connect'}>,'v'|'exp'|'nonce'>;

/** Package that runtime has installed, and the limits of each app container, as the dispatcher knows them. */
export interface ChannelInfo {
  runtimes: Array<{ id: string; runtime: 'python' | 'node'; packages: Record<string, string> }>;
  memoryBytes: number; nanoCpus: number; maxRunning: number; running: number;
  /** Absent in old dispatchers: do not advertise SSE frameworks on these peer. */
  eventStream?: boolean;
  resources?: boolean;
  secretResources?: boolean;
  volumeResources?: boolean;
  volumeWriteResources?: boolean;
  volumeEntryResources?: boolean;
}

export const channelKeyFrom = (policyKey: Uint8Array): Buffer => createHmac('sha256', policyKey).update('datacube/apps-channel/v1').digest();
const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url');
const mac = (key: Uint8Array, body: string) => createHmac('sha256', key).update(body).digest();

export function signChannel(key: Uint8Array, request: ChannelCommand, now = Date.now()): string {
  const body = b64(JSON.stringify({ ...request, v: CHANNEL_PROTOCOL, exp: now + TTL_MS, nonce: randomBytes(16).toString('hex') }));
  return `${body}.${b64(mac(key, body))}\n`;
}

/** It confers signature, format and time. Repeated Nonce is the responsibility of those who call (dispatcher saves visas until the deadline). */
export function verifyChannel(key: Uint8Array, line: string, now = Date.now()): ChannelRequest | null {
  const match = /^([A-Za-z0-9_-]{1,3000})\.([A-Za-z0-9_-]{43})$/.exec(line);
  if (!match) return null;
  const expected = mac(key, match[1]!), received = Buffer.from(match[2]!, 'base64url');
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  let value: any;
  try { value = JSON.parse(Buffer.from(match[1]!, 'base64url').toString('utf8')); } catch { return null; }
  if (value?.v !== CHANNEL_PROTOCOL || typeof value.exp !== 'number' || value.exp < now || value.exp > now + TTL_MS + 5_000 || typeof value.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(value.nonce)) return null;
  if (value.op === 'info' && Object.keys(value).length === 4) return value;
  const fields=Object.keys(value).length,transport=fields===8&&!Object.hasOwn(value,'transport')||fields===9&&(value.transport==='websocket'||value.transport==='http-stream');
  if (value.op === 'connect' && transport && identifier.test(value.tenant) && identifier.test(value.workspace) && uuid.test(value.app) && uuid.test(value.deployment)) return value;
  return null;
}

/** Read the first line of a socket (up to `maxBytes`, standard 4 KiB) and return the rest that has already arrived together. */
export function readLine(socket: net.Socket, timeoutMs: number, maxBytes = MAX_LINE): Promise<{ line: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => finish(new Error('channel_timeout')), timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(0x0a);
      if(end>maxBytes)return finish(new Error('channel_line_too_long'));
      if (end >= 0) return finish(null, buffer.subarray(0, end).toString('utf8'), buffer.subarray(end + 1));
      if (buffer.length > maxBytes) finish(new Error('channel_line_too_long'));
    };
    const onEnd = () => finish(new Error('channel_closed'));
    function finish(error: Error | null, line = '', rest = Buffer.alloc(0)) {
      clearTimeout(timer);
      socket.off('data', onData); socket.off('end', onEnd); socket.off('error', onEnd); socket.off('close', onEnd);
      if (error) reject(error); else { socket.pause(); resolve({ line, rest }); }
    }
    socket.on('data', onData); socket.on('end', onEnd); socket.on('error', onEnd); socket.on('close', onEnd);
  });
}

export type ChannelEndpoint = { host: string; port: number } | { path: string };
/** `tcp:host:porta` or `unix:/caminho.sock`. */
export function parseChannelEndpoint(text: string | undefined): ChannelEndpoint | null {
  if (!text) return null;
  if (text.startsWith('unix:')) return { path: text.slice(5) };
  const match = /^tcp:([A-Za-z0-9.-]+):([0-9]{1,5})$/.exec(text);
  if (!match) throw new Error('Apps channel: use tcp:host:porta or unix:/caminho.sock');
  return { host: match[1]!, port: Number(match[2]) };
}

/** Channel client, API. */
export function channelClient(endpoint: ChannelEndpoint, key: Uint8Array) {
  const open = (request: ChannelCommand, maxBytes?: number): Promise<{ socket: net.Socket; line: string; rest: Buffer }> => new Promise((resolve, reject) => {
    const socket = net.connect(endpoint as net.NetConnectOpts);
    socket.setNoDelay(true);
    const fail = (error: Error) => { socket.destroy(); reject(error); };
    socket.once('error', fail);
    socket.setTimeout(5_000, () => fail(new Error('channel_timeout')));
    socket.once('connect', () => {
      socket.write(signChannel(key, request));
      readLine(socket, 10_000, maxBytes).then(({ line, rest }) => { socket.off('error', fail); socket.setTimeout(0); resolve({ socket, line, rest }); }, fail);
    });
  });
  return {
    async info(): Promise<ChannelInfo> {
      const { socket, line } = await open({ op: 'info' }, 262_144);
      socket.destroy();
      const value = JSON.parse(line) as ChannelInfo;
      if (!Array.isArray(value?.runtimes) || !Number.isSafeInteger(value.memoryBytes) || !Number.isSafeInteger(value.nanoCpus) || !Number.isSafeInteger(value.maxRunning)) throw new Error('channel_info_invalid');
      if(value.eventStream!==undefined&&typeof value.eventStream!=='boolean')throw new Error('channel_info_invalid');
      if(value.resources!==undefined&&typeof value.resources!=='boolean')throw new Error('channel_info_invalid');
      if(value.secretResources!==undefined&&typeof value.secretResources!=='boolean')throw new Error('channel_info_invalid');
      if(value.volumeResources!==undefined&&typeof value.volumeResources!=='boolean')throw new Error('channel_info_invalid');
      return value;
    },
    /** Tube up to the deployment app port requested. `null` = the dispatcher does not have this deployment ready now. */
    async connect(target: { tenant: string; workspace: string; app: string; deployment: string },transport?:'websocket'|'http-stream'): Promise<net.Socket | null> {
      const { socket, line, rest } = await open({ op: 'connect', ...target,...(transport?{transport}:{}) });
      if (line !== 'OK') { socket.destroy(); return null; }
      if (rest.length) socket.unshift(rest);
      socket.resume();
      return socket;
    },
  };
}
export type ChannelClient = ReturnType<typeof channelClient>;
