import {sdkText} from './strings.ts';
// HTTP SDK client: native fetish, typed errors, 429/503, Idempotency-Key and If-Match repetition.
import { randomUUID } from 'node:crypto';
import type { Config } from './config.ts';
import { errorFromResponse } from './errors.ts';
import { redact, redactHeaders } from './mask.ts';
import { SDK_USER_AGENT } from './version.ts';
import { readSse, readSseEvents } from './sse.ts';
import type { SseEvent } from './sse.ts';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type QueryScalar=string|number|boolean;
export type QueryParameters=Record<string,QueryScalar|ReadonlyArray<QueryScalar>|undefined>;

export interface RetryOptions {
  /** Repeats beyond the first attempt (default 4). */
  maxRetries?: number;
  /** Expects the first repetition base without Retry-After (standard 500 ms; folds at each attempt). */
  baseDelayMs?: number;
  /** Limit of any waiting, including that requested by Retry-After (standard 30 s). */
  maxDelayMs?: number;
}

export interface LogEntry {
  level: 'debug' | 'info' | 'warn';
  message: string;
}

export interface ClientOptions {
  /** Added to User-Agent after SDK, e.g. `datacube-cli/0.1.0`. */
  userAgentSuffix?: string | undefined;
  /** alternative fetch (tests). */
  fetch?: typeof fetch | undefined;
  retry?: RetryOptions | undefined;
  /** You get lines without a secret. */
  log?: ((entry: LogEntry) => void) | undefined;
  /** Expect alternative (tests). */
  sleep?: ((ms: number) => Promise<void>) | undefined;
  /** Maximum time of each attempt (standard 30 s). */
  requestTimeoutMs?: number | undefined;
}

export interface RequestSpec {
  method: HttpMethod;
  /** Path with already encoded segments (use `seg`). */
  path: string;
  query?: QueryParameters | undefined;
  body?: unknown;
  /** Binary body (e.g. part upload); goes instead of `body`. */
  rawBody?: Uint8Array | undefined;
  /** `rawBody` Content-Type (standard application/octet-stream). */
  contentType?: string | undefined;
  /** Reads the success response as bytes (date turns Uint8Array). */
  binary?: boolean | undefined;
  headers?: Record<string, string> | undefined;
  /** If-Match explicit (already with quotation marks, as it came in ETag). */
  etag?: string | undefined;
  /** Key of idempotence; by default a new one by call, reused in repetitions. */
  idempotencyKey?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface ApiResponse<T> {
  data: T;
  status: number;
  etag: string | undefined;
  headers: Headers;
}

/** Encodes a path segment. */
export const seg = (value: string): string => encodeURIComponent(value);

const WRITE = new Set<HttpMethod>(['POST', 'PUT', 'PATCH', 'DELETE']);
const RETRYABLE = new Set([429, 503]);

export class ConnectionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ConnectionError';
  }
}

export class HttpClient {
  readonly #config: Config;
  readonly #host: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #retry: Required<RetryOptions>;
  readonly #log: (entry: LogEntry) => void;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #userAgent: string;
  readonly #timeoutMs: number;

  constructor(config: Config, options: ClientOptions = {}) {
    const { host, token } = config.assertComplete();
    this.#config = config;
    this.#host = host;
    this.#token = token;
    this.#fetch = options.fetch ?? fetch;
    this.#retry = { maxRetries: 4, baseDelayMs: 500, maxDelayMs: 30_000, ...options.retry };
    this.#log = options.log ?? (() => {});
    this.#sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.#userAgent = options.userAgentSuffix ? `${SDK_USER_AGENT} ${options.userAgentSuffix}` : SDK_USER_AGENT;
    this.#timeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  get config(): Config {
    return this.#config;
  }

  #clean(text: string): string {
    return redact(text, [this.#token]);
  }

  async request<T = unknown>(spec: RequestSpec): Promise<ApiResponse<T>> {
    const url = new URL(this.#host + spec.path);
    // The installation can be behind a gateway with prefix on the way.
    let route = url.pathname.replace(/\/$/, '').split('/').slice(-5).join('/');
    try { route = decodeURI(route); } catch { /* The server refuses the malformed path. */ }
    const secretWrite = spec.method === 'PUT' && /^v1\/secret-scopes\/[^/]+\/keys\/[^/]+$/.test(route);
    for (const [k,v] of Object.entries(spec.query??{})) if(v!==undefined){
      const values=Array.isArray(v)?Array.from(v):[v];
      if(!values.length||values.some(value=>!['string','number','boolean'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value)))throw new TypeError(sdkText.invalidQueryValues);
      url.searchParams.delete(k);
      for(const value of values)url.searchParams.append(k,String(value));
    }

    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${this.#token}`,
      'user-agent': this.#userAgent,
      'x-request-id': randomUUID(),
      ...spec.headers,
    };
    if (WRITE.has(spec.method)) headers['idempotency-key'] = spec.idempotencyKey ?? randomUUID();
    if (spec.etag) headers['if-match'] = spec.etag;
    let payload: string | Uint8Array | undefined;
    if (spec.rawBody !== undefined) {
      headers['content-type'] = spec.contentType ?? 'application/octet-stream';
      payload = spec.rawBody;
    } else if (spec.body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(spec.body);
    }

    for (let attempt = 0; ; attempt++) {
      spec.signal?.throwIfAborted();
      this.#log({ level: 'debug', message: this.#clean(`> ${spec.method} ${url.pathname}${url.search}${sdkText.attempt}${attempt + 1})`) });
      this.#log({ level: 'debug', message: this.#clean(`${sdkText.headers}${JSON.stringify(redactHeaders(headers))}`) });
      if (!secretWrite && typeof payload === 'string') this.#log({ level: 'debug', message: this.#clean(`${sdkText.body}${payload.length > 2000 ? `${payload.slice(0, 2000)}…` : payload}`) });
      else if (!secretWrite && payload) this.#log({ level: 'debug', message: `${sdkText.binaryBody}${payload.length} bytes` });

      let response: Response;
      try {
        response = await this.#fetch(url, {
          method: spec.method,
          headers,
          ...(payload !== undefined ? { body: payload as never } : {}),
          ...(secretWrite ? { redirect: 'error' } : {}),
          signal: spec.signal ? AbortSignal.any([spec.signal,AbortSignal.timeout(this.#timeoutMs)]) : AbortSignal.timeout(this.#timeoutMs),
        });
      } catch (cause) {
        spec.signal?.throwIfAborted();
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new ConnectionError(this.#clean(`${sdkText.connectionFailedTo}${this.#host}: ${reason}`));
      }

      if (spec.binary && response.ok) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        this.#log({ level: 'debug', message: `< ${response.status}${sdkText.binary}${bytes.length} bytes` });
        return { data: bytes as T, status: response.status, etag: response.headers.get('etag') ?? undefined, headers: response.headers };
      }
      const text = await response.text();
      this.#log({ level: 'debug', message: secretWrite ? `< ${response.status}` : this.#clean(`< ${response.status} ${text.length > 2000 ? `${text.slice(0, 2000)}…` : text}`) });
      let parsed: unknown;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }

      if (response.ok) {
        return { data: parsed as T, status: response.status, etag: response.headers.get('etag') ?? undefined, headers: response.headers };
      }

      const error = errorFromResponse(response.status, parsed, {
        method: spec.method,
        path: url.pathname,
        retryAfter: response.headers.get('retry-after'),
        requestIdHeader: response.headers.get('x-request-id'),
        secrets: [this.#token],
      });
      if (RETRYABLE.has(response.status) && attempt < this.#retry.maxRetries) {
        const wait = this.#delay(attempt, response.headers.get('retry-after'));
        this.#log({ level: 'warn', message: this.#clean(`${response.status}${sdkText.on}${spec.method} ${url.pathname}${sdkText.retryingIn}${wait} ms`) });
        if(spec.signal){
          const signal=spec.signal;signal.throwIfAborted();
          let abort:()=>void=()=>{};
          try{await Promise.race([this.#sleep(wait),new Promise<never>((_resolve,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});})]);}
          finally{signal.removeEventListener('abort',abort);}
        }else await this.#sleep(wait);
        continue;
      }
      throw error;
    }
  }

  /** A single script: neither 429/503 nor interruption repeats POST. Ancient JSON uses the same answer. */
  async *stream(spec:RequestSpec):AsyncGenerator<unknown>{
    const signal=spec.signal?AbortSignal.any([spec.signal,AbortSignal.timeout(this.#timeoutMs)]):AbortSignal.timeout(this.#timeoutMs);
    signal.throwIfAborted();
    const url=new URL(this.#host+spec.path);
    const headers={accept:'text/event-stream',authorization:`Bearer ${this.#token}`,'user-agent':this.#userAgent,'x-request-id':randomUUID(),'content-type':'application/json','idempotency-key':spec.idempotencyKey??randomUUID(),...(spec.etag?{'if-match':spec.etag}:{}),...spec.headers};
    const response=await this.#fetch(url,{method:spec.method,headers,body:JSON.stringify(spec.body),signal,redirect:'error'});
    const contentType=response.headers.get('content-type')??'';
    if(!response.ok){
      const body=await response.json().catch(()=>undefined);
      throw errorFromResponse(response.status,body,{method:spec.method,path:url.pathname,requestIdHeader:response.headers.get('x-request-id'),secrets:[this.#token]});
    }
    if(!response.body)throw new ConnectionError('Missing response stream');
    if(contentType.startsWith('text/event-stream')){yield* readSse(response.body,signal);return;}
    if(!contentType.startsWith('application/json')){await response.body.cancel();throw new ConnectionError('Unsupported stream response');}
    // Compatibility without retry: also limits the JSON response of a previous server.
    const reader=response.body.getReader();let text='';const decoder=new TextDecoder();let size=0;
    try{while(true){const {value,done}=await reader.read();signal.throwIfAborted();if(done)break;size+=value.length;if(size>1024*1024)throw new ConnectionError('Response exceeds limit');text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}
    finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    let message:unknown;try{message=JSON.parse(text);}catch{throw new ConnectionError('Invalid JSON response');}
    yield {type:'message',message};yield {type:'done'};
  }

  /**
   * * GET of a stream SSE (DAT-174). No body, no Idempotency-Key and no repetition here: who consumes reconnects with `lastEventId`. There
   * is no total term (the stream is long); only the `signal` of whom calls it closes.
   */
  async *events(spec: { path: string; lastEventId?: string | undefined; signal?: AbortSignal | undefined }): AsyncGenerator<SseEvent> {
    const signal = spec.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const url = new URL(this.#host + spec.path);
    const headers: Record<string, string> = { accept: 'text/event-stream', authorization: `Bearer ${this.#token}`, 'user-agent': this.#userAgent, 'x-request-id': randomUUID(), ...(spec.lastEventId === undefined ? {} : { 'last-event-id': spec.lastEventId }) };
    const response = await this.#fetch(url, { method: 'GET', headers, signal, redirect: 'error' });
    if (!response.ok) {
      const body = await response.json().catch(() => undefined);
      throw errorFromResponse(response.status, body, { method: 'GET', path: url.pathname, requestIdHeader: response.headers.get('x-request-id'), secrets: [this.#token] });
    }
    if (!response.body) throw new ConnectionError('Missing response stream');
    if (!(response.headers.get('content-type') ?? '').startsWith('text/event-stream')) { await response.body.cancel(); throw new ConnectionError('Unsupported stream response'); }
    yield* readSseEvents(response.body, signal);
  }

  #delay(attempt: number, retryAfter: string | null): number {
    const { baseDelayMs, maxDelayMs } = this.#retry;
    if (retryAfter) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds)) return Math.min(Math.max(0, seconds * 1000), maxDelayMs);
      const date = Date.parse(retryAfter);
      if (!Number.isNaN(date)) return Math.min(Math.max(0, date - Date.now()), maxDelayMs);
    }
    const jitter = 0.8 + Math.random() * 0.4;
    return Math.min(Math.round(baseDelayMs * 2 ** attempt * jitter), maxDelayMs);
  }

  /** Read the current ETag from a feature (GET) to use in If-Match. */
  async readEtag(path: string): Promise<string> {
    const r = await this.request<{ etag?: unknown }>({ method: 'GET', path });
    // Several modules return the body revision (`etag`) in addition to the header.
    const etag = r.etag ?? (typeof r.data?.etag === 'string' ? r.data.etag : undefined);
    if (!etag) throw new Error(`${sdkText.theServerDidNotReturnAnEtag}${path}`);
    return etag;
  }
}
