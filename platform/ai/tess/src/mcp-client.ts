// DAT-206 T4.5a: Tess'S ONLY MCP client. Only this file speaks MCP (JSON-RPC on HTTP "streamable"); an architecture test
// (test/unit/mcp-architecture.test.ts) fails if any other platform/ quote protocol methods. Nothing runs inside the installation:
// the server is remote, the output passes through the egress policy of the router (host listed, https, public address, connection to the admitted
// address, no redirection, no environment proxy) and the secret only exists here, in memory, during the call. No header, body or secret gets into error message.
import { createHash } from 'node:crypto';
import { postJson, publicHttpsEgress, RouteRefusal, streamed, TransportError } from '@datacube/ai-router';
import type { EgressPolicy, Lookup } from '@datacube/ai-router';

export type McpFailure = 'destination_denied' | 'unreachable' | 'timeout' | 'cancelled' | 'auth' | 'protocol' | 'server_error' | 'rejected' | 'too_large';
/** `sent`: the request for the operation may have reached the server (the connection opened and the order went out). `sent=false` failed to ensure that nothing was applied. */
export class McpError extends Error {
  readonly code: McpFailure;
  readonly sent: boolean;
  constructor(code: McpFailure, sent: boolean) { super(code); this.name = 'McpError'; this.code = code; this.sent = sent; }
}

export interface McpTarget {
  url: string;
  /** Allowed outbound domains for this server. */
  domains: readonly string[];
}
export interface McpAuth { bearer?: string }
export interface McpToolInfo { name: string; description: string; inputSchema: Record<string, unknown> }
export interface McpCallResult { isError: boolean; content: unknown[]; structured: unknown }

export interface McpClientOptions {
  /** Output policy from a server. Default: https, port 443, listed host, public address. Only tests exchange for loopback. */
  egress?: (target: McpTarget) => EgressPolicy;
  lookup?: Lookup;
  /** Explicit installation doorman (CONNECT by it, no direct output). */
  proxy?: string;
  tls?: import('node:tls').ConnectionOptions;
  /** Timeframe of each HTTP protocol request. Standard 20 s. */
  timeoutMs?: number;
  /** Response limit, bytes. 1 MiB Standard. */
  maxResponseBytes?: number;
}

const protocolVersion = '2025-06-18';
const maxTools = 200;
const maxPages = 5;

export interface McpClient {
  listTools(target: McpTarget, auth: McpAuth, signal: AbortSignal): Promise<McpToolInfo[]>;
  callTool(target: McpTarget, auth: McpAuth, name: string, args: Record<string, unknown>, options: { idempotencyKey: string; signal: AbortSignal; timeoutMs?: number }): Promise<McpCallResult>;
}

const defaultEgress = (target: McpTarget): EgressPolicy => publicHttpsEgress({ hosts: target.domains });

export function createMcpClient(options: McpClientOptions = {}): McpClient {
  const egressOf = options.egress ?? defaultEgress;

  /** An JSON-RPC request. `sent` becomes true when the connection opened and the body will come out. */
  async function rpc(target: McpTarget, auth: McpAuth, session: { id: string | null }, body: Record<string, unknown>, signal: AbortSignal, timeoutMs: number, state: { sent: boolean }, expectReply: boolean): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    const events: string[] = [];
    let tooLarge = false;
    const headers: Record<string, string> = { 'mcp-protocol-version': protocolVersion };
    if (auth.bearer !== undefined) headers.authorization = `Bearer ${auth.bearer}`;
    if (session.id !== null) headers['mcp-session-id'] = session.id;
    if (typeof body.method === 'string' && body.method === 'tools/call') {
      const key = (body.params as { _meta?: { idempotencyKey?: string } })._meta?.idempotencyKey;
      if (key) headers['idempotency-key'] = key;
    }
    let reply: unknown;
    try {
      reply = await postJson({
        endpoint: target.url, path: '', egress: egressOf(target), body: JSON.stringify(body), headers, signal: combined,
        beforeSend: async () => { state.sent = true; },
        acceptStatuses: [202],
        onHeaders: h => { const id = h['mcp-session-id']; if (typeof id === 'string' && /^[\x21-\x7e]{1,256}$/.test(id)) session.id = id; },
        sse: {
          event: data => { if (events.length >= 64) { tooLarge = true; throw new TransportError('response'); } events.push(data); },
          end: () => {},
          idleTimeoutMs: timeoutMs, maxTotalBytes: options.maxResponseBytes ?? 1_048_576,
        },
        maxResponseBytes: options.maxResponseBytes ?? 1_048_576,
        ...(options.lookup ? { lookup: options.lookup } : {}),
        ...(options.proxy ? { proxy: options.proxy } : {}),
        ...(options.tls ? { tls: options.tls } : {}),
      });
    } catch (error) {
      if (error instanceof RouteRefusal) throw new McpError('destination_denied', false);
      if (error instanceof TransportError) {
        if (signal.aborted) throw new McpError('cancelled', state.sent);
        if (timeout.aborted || error.kind === 'timeout') throw new McpError('timeout', state.sent);
        if (error.kind === 'destination') throw new McpError('destination_denied', false);
        if (error.kind === 'status') throw new McpError(error.status === 401 || error.status === 403 ? 'auth' : error.status !== null && error.status >= 500 ? 'server_error' : 'protocol', state.sent);
        if (tooLarge) throw new McpError('too_large', state.sent);
        if (error.kind === 'response') throw new McpError('protocol', state.sent);
        throw new McpError('unreachable', state.sent);
      }
      throw error;
    }
    if (!expectReply) return null;
    const messages: unknown[] = [];
    if (reply === streamed) for (const data of events) { try { messages.push(JSON.parse(data)); } catch { /* event that is not JSON is ignored */ } }
    else if (Array.isArray(reply)) messages.push(...reply);
    else if (reply !== null) messages.push(reply);
    const found = messages.find(m => typeof m === 'object' && m !== null && (m as { id?: unknown }).id === body.id) as { result?: unknown; error?: unknown } | undefined;
    if (!found) throw new McpError('protocol', state.sent);
    if (found.error !== undefined) throw new McpError('rejected', true);
    return found.result;
  }

  async function open(target: McpTarget, auth: McpAuth, signal: AbortSignal, timeoutMs: number, state: { sent: boolean }): Promise<{ id: string | null }> {
    const session: { id: string | null } = { id: null };
    await rpc(target, auth, session, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'datacube-tess', version: '1' } } }, signal, timeoutMs, state, true);
    await rpc(target, auth, session, { jsonrpc: '2.0', method: 'notifications/initialized' }, signal, timeoutMs, state, false);
    return session;
  }

  return {
    async listTools(target, auth, signal) {
      const timeoutMs = options.timeoutMs ?? 20_000, state = { sent: false };
      const session = await open(target, auth, signal, timeoutMs, state);
      const tools: McpToolInfo[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const result = await rpc(target, auth, session, { jsonrpc: '2.0', id: 2 + page, method: 'tools/list', params: cursor ? { cursor } : {} }, signal, timeoutMs, state, true) as { tools?: unknown[]; nextCursor?: unknown } | null;
        if (!result || !Array.isArray(result.tools)) throw new McpError('protocol', true);
        for (const raw of result.tools) {
          const t = raw as { name?: unknown; description?: unknown; inputSchema?: unknown };
          if (typeof t?.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(t.name)) continue;
          const schema = typeof t.inputSchema === 'object' && t.inputSchema !== null && !Array.isArray(t.inputSchema) ? t.inputSchema as Record<string, unknown> : { type: 'object' };
          tools.push({ name: t.name, description: typeof t.description === 'string' ? t.description.slice(0, 4000) : '', inputSchema: schema });
          if (tools.length >= maxTools) return tools;
        }
        if (typeof result.nextCursor !== 'string' || result.nextCursor === '') break;
        cursor = result.nextCursor;
      }
      return tools;
    },
    async callTool(target, auth, name, args, call) {
      const timeoutMs = call.timeoutMs ?? options.timeoutMs ?? 20_000, state = { sent: false };
      const session = await open(target, auth, call.signal, timeoutMs, state);
      // The stable key goes in the header and _meta: server that deduplicates uses; which does not deduplicate is not repeated by us (effect_uncertain).
      const id = 100;
      try {
        const result = await rpc(target, auth, session, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, _meta: { idempotencyKey: call.idempotencyKey } } }, call.signal, timeoutMs, state, true) as { content?: unknown; isError?: unknown; structuredContent?: unknown } | null;
        if (!result || typeof result !== 'object') throw new McpError('protocol', true);
        return { isError: result.isError === true, content: Array.isArray(result.content) ? result.content.slice(0, 64) : [], structured: result.structuredContent ?? null };
      } catch (error) {
        // Cancelamento/prazo: warns the server (best effort, without expecting anything back) to stop the work.
        if (error instanceof McpError && (error.code === 'cancelled' || error.code === 'timeout') && state.sent) {
          void rpc(target, auth, session, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'datacube' } }, new AbortController().signal, 3000, { sent: false }, false).catch(() => {});
        }
        throw error;
      }
    },
  };
}

/** Steady digest of what the server announces: name, description and schema. Any change invalidates the revision. */
export function toolDigest(tool: McpToolInfo): string {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value as object).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])])) : value;
  return `sha256:${createHash('sha256').update(JSON.stringify(canonical({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }))).digest('hex')}`;
}
