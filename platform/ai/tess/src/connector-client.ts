// DAT-207 T4.5b: The single HTTP client of the work connectors (Google, GitHub). Same client discipline MCP: exit passes through the router's egress
// policy (https, port 443, host listed for O CONECTOR, public address, connection to admitted address, no redirection), token only exists here
// in memory during the call and no header, body or token enters error message. An architecture test prevents another file from carrying.
import { postJson, publicHttpsEgress, RouteRefusal, TransportError } from '@datacube/ai-router';
import type { EgressPolicy, Lookup } from '@datacube/ai-router';

export type ConnectorFailure = 'destination_denied' | 'unreachable' | 'timeout' | 'cancelled' | 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited' | 'protocol' | 'server_error' | 'too_large';
export class ConnectorError extends Error {
  readonly code: ConnectorFailure;
  readonly status: number | null;
  constructor(code: ConnectorFailure, status: number | null = null) { super(code); this.name = 'ConnectorError'; this.code = code; this.status = status; }
}

const safePath = /^(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%-]*)*$/;

export interface ConnectorRequest {
  url: string;
  /** Allowed outbound domains for this connector. */
  domains: readonly string[];
  method?: 'GET' | 'POST' | 'DELETE';
  query?: Record<string, string | number | undefined>;
  bearer?: string;
  basic?: { user: string; password: string };
  form?: Record<string, string>;
  json?: unknown;
  headers?: Record<string, string>;
  /** Read the body as text (file export) instead of JSON. */
  text?: boolean;
  /** Do not follow redirection: return only the Location address. No body byte is read. Who uses decides where (and with which domains) the next call goes. */
  redirect?: 'capture';
  /** Empty body is accepted (repeal answers 200 without body). */
  allowEmpty?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
}
export interface ConnectorClientOptions {
  /** Default: https, port 443, host listed, public address. Only tests exchange for loopback. */
  egress?: (domains: readonly string[]) => EgressPolicy;
  lookup?: Lookup;
  proxy?: string;
  tls?: import('node:tls').ConnectionOptions;
  timeoutMs?: number;
  maxBytes?: number;
}
export interface ConnectorClient { request(options: ConnectorRequest): Promise<unknown> }

export function createConnectorClient(options: ConnectorClientOptions = {}): ConnectorClient {
  const egressOf = options.egress ?? ((domains: readonly string[]) => publicHttpsEgress({ hosts: domains }));
  return {
    async request(req) {
      const url = new URL(req.url);
      for (const [key, value] of Object.entries(req.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
      // The egress checks the base address (scheme, host, port, public address): only goes to the source. The path and query follow in the request, after checked here (Graph
      // ids take '=' and the search for OneDrive takes parentheses and quotation marks; never bar, counter, %2f, %5c, null byte or coded '..').
      if (!safePath.test(url.pathname) || /%2f|%5c|%00|%2e%2e/i.test(url.pathname)) throw new ConnectorError('destination_denied');
      const endpoint = `${url.protocol}//${url.host}`;
      const headers: Record<string, string> = { ...req.headers };
      if (req.bearer !== undefined) headers.authorization = `Bearer ${req.bearer}`;
      else if (req.basic) headers.authorization = `Basic ${Buffer.from(`${req.basic.user}:${req.basic.password}`).toString('base64')}`;
      const method = req.method ?? 'GET';
      const body = req.form ? new URLSearchParams(req.form).toString() : req.json !== undefined ? JSON.stringify(req.json) : '';
      let location = '';
      const timeout = AbortSignal.timeout(req.timeoutMs ?? options.timeoutMs ?? 20_000);
      const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
      try {
        const answer = await postJson({
          endpoint, path: `${url.pathname}${url.search}`, egress: egressOf(req.domains), body, headers, signal, method,
          ...(req.form ? { contentType: 'application/x-www-form-urlencoded' } : {}),
          beforeSend: async () => {},
          maxResponseBytes: req.redirect ? 4096 : req.maxBytes ?? options.maxBytes ?? 1_048_576,
          ...(req.text ? { text: true } : {}), ...(req.allowEmpty || req.redirect ? { allowEmpty: true } : {}),
          ...(req.redirect ? { acceptStatuses: [301, 302, 303, 307, 308], onHeaders: (h: { location?: string | string[] }) => { location = typeof h.location === 'string' ? h.location : ''; } } : {}),
          ...(options.lookup ? { lookup: options.lookup } : {}), ...(options.proxy ? { proxy: options.proxy } : {}), ...(options.tls ? { tls: options.tls } : {}),
        });
        if (!req.redirect) return answer;
        // 200 without Location (or Absurd Location) is not a redirection: the body, if it has come, is discarded.
        if (!location || location.length > 4096) throw new ConnectorError('protocol');
        return location;
      } catch (error) {
        if (error instanceof RouteRefusal) throw new ConnectorError('destination_denied');
        if (error instanceof TransportError) {
          if (req.signal?.aborted) throw new ConnectorError('cancelled');
          if (timeout.aborted || error.kind === 'timeout') throw new ConnectorError('timeout');
          if (error.kind === 'destination') throw new ConnectorError('destination_denied');
          if (error.kind === 'status') {
            const status = error.status;
            throw new ConnectorError(status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 404 ? 'not_found' : status === 429 ? 'rate_limited' : status !== null && status >= 500 ? 'server_error' : 'protocol', status);
          }
          if (error.kind === 'response') throw new ConnectorError('too_large');
          throw new ConnectorError('unreachable');
        }
        throw error;
      }
    },
  };
}
