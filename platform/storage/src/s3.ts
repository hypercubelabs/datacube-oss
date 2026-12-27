// Minimum S3 client (address by path) to SeaweedFS: PUT/GET/HEAD/DELETE object and prefix listing.
// Each request is signed with SigV4 (sigv4.ts), has a time limit of its own and repeats only network failures and 5xx
// (all operations here are idempotent: the body is in memory and the same PUT rewrote the same object). Error messages never
// carry keys, tokens, headers or the response body: only operation, status and S3 code.
import { createHash } from 'node:crypto';
import { encodeRfc3986, sha256Hex, signRequest } from './sigv4.ts';
import type { AwsCredentials } from './sigv4.ts';

export type CredentialSource = AwsCredentials | (() => AwsCredentials | Promise<AwsCredentials>);

export interface S3ClientOptions {
  /** Origin of service, for example http://seaweedfs:8333 (without path). */
  endpoint: string;
  bucket: string;
  region?: string;
  credentials: CredentialSource;
  /** Limit of each attempt, in ms. Standard 15 000. */
  timeoutMs?: number;
  /** Extra attempts for network failure and 5xx. Standard 2. */
  retries?: number;
  /** Wait between attempts, bending each one. Standard 100 ms. */
  retryDelayMs?: number;
  now?: () => Date;
}

/** S3 failure. `status` is null when there was no response (network, time out). */
export class S3Error extends Error {
  readonly status: number | null;
  readonly code: string;
  readonly retryable: boolean;
  constructor(operation: string, status: number | null, code: string) {
    super(`S3 ${operation}: ${status === null ? code : `${status} ${code}`}`);
    this.name = 'S3Error';
    this.status = status;
    this.code = code;
    this.retryable = status === null || status >= 500;
  }
}

/** Absolute time (Date.now(), in ms) of a call: the time left becomes the limit of the attempt and, expired, nothing else is sent. */
export interface CallOptions {
  /** Hard limit during streaming, before allocating the entire object. */
  maxBytes?: number;
  deadline?: number;
}

export interface ObjectHead {
  size: number;
  etag: string | null;
  /** `x-amz-meta-*` metadata, with names in lowercase and no prefix. */
  metadata: Record<string, string>;
}

export interface PutOptions {
  contentType?: string;
  deadline?: number;
  /** User metadata names must be lowercase and match [a-z0-9-]. Always store dc-sha256. */
  metadata?: Record<string, string>;
}

export interface PutResult {
  etag: string | null;
  sha256: string;
  size: number;
}

export interface ListedObject {
  key: string;
  size: number;
}

const xmlEntities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (text: string): string => text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, entity: string) => {
  if (entity.startsWith('#x')) return String.fromCodePoint(parseInt(entity.slice(2), 16));
  if (entity.startsWith('#')) return String.fromCodePoint(parseInt(entity.slice(1), 10));
  return xmlEntities[entity]!;
});

/** First value of the tag (text already without XML escapes), or null. */
export function xmlTag(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`).exec(xml);
  return match ? unescapeXml(match[1]!) : null;
}

const md5Base64 = (data: Uint8Array): string => createHash('md5').update(data).digest('base64');
const md5Hex = (data: Uint8Array): string => createHash('md5').update(data).digest('hex');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export class S3Client {
  readonly bucket: string;
  readonly endpoint: string;
  private readonly region: string;
  private readonly credentials: CredentialSource;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;
  private readonly now: () => Date;

  constructor(options: S3ClientOptions) {
    const endpoint = new URL(options.endpoint);
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new RangeError('endpoint needs to be http or https');
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket)) throw new RangeError('invalid bucket name');
    this.endpoint = endpoint.origin;
    this.bucket = options.bucket;
    this.region = options.region ?? 'us-east-1';
    this.credentials = options.credentials;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.retries = options.retries ?? 2;
    this.retryDelayMs = options.retryDelayMs ?? 100;
    this.now = options.now ?? (() => new Date());
  }

  private async resolveCredentials(): Promise<AwsCredentials> {
    return typeof this.credentials === 'function' ? this.credentials() : this.credentials;
  }

  private urlFor(key: string, query: Array<[string, string]> = []): URL {
    // The URL parser would normalize `.` and `..` and the order would go to OUTRA key that assinada/pretendida: never accepts.
    if (key.startsWith('/') || key.includes(String.fromCharCode(0)) || key.split('/').some(part => part === '.' || part === '..')) throw new RangeError('invalid object key');
    const url = new URL(`${this.endpoint}/${this.bucket}${key === '' ? '' : `/${encodeRfc3986(key, true)}`}`);
    for (const [name, value] of query) url.searchParams.append(name, value);
    return url;
  }

  private async send(operation: string, method: string, url: URL, body: Uint8Array, headers: Record<string, string>, deadline?: number): Promise<Response> {
    let last: S3Error | null = null;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      if (attempt > 0) await sleep(this.retryDelayMs * 2 ** (attempt - 1));
      const remaining = deadline === undefined ? Infinity : deadline - Date.now();
      if (remaining <= 0) throw new S3Error(operation, null, 'Timeout');
      try {
        const signed = signRequest({ method, url, headers, body, service: 's3', region: this.region, credentials: await this.resolveCredentials(), now: this.now() });
        // No compression: Range and size need to talk about the content recorded. This header does not enter the signature.
        const response = await fetch(url, { method, headers: { ...signed, 'accept-encoding': 'identity' }, ...(method === 'PUT' ? { body: body as unknown as BodyInit } : {}), signal: AbortSignal.timeout(Math.max(1, Math.min(this.timeoutMs, remaining))), redirect: 'error' });
        if (response.status >= 500) {
          last = new S3Error(operation, response.status, xmlTag(await response.text(), 'Code') ?? 'ServerError');
          continue;
        }
        return response;
      } catch (error) {
        if (error instanceof S3Error) throw error;
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        last = new S3Error(operation, null, timedOut ? 'Timeout' : 'Network');
      }
    }
    throw last ?? new S3Error(operation, null, 'Network');
  }

  private async fail(operation: string, response: Response): Promise<never> {
    const text = await response.text().catch(() => '');
    throw new S3Error(operation, response.status, xmlTag(text, 'Code') ?? (response.status === 404 ? 'NoSuchKey' : response.status === 403 ? 'AccessDenied' : 'Error'));
  }

  /** Saves the object with Content-MD5 and hash SHA-256 signed; checks ETag when it is the simple MD5. */
  async putObject(key: string, body: Uint8Array, options: PutOptions = {}): Promise<PutResult> {
    const sha256 = sha256Hex(body);
    const headers: Record<string, string> = { 'content-type': options.contentType ?? 'application/octet-stream', 'content-md5': md5Base64(body), 'x-amz-meta-dc-sha256': sha256 };
    for (const [name, value] of Object.entries(options.metadata ?? {})) {
      if (!/^[a-z0-9-]{1,64}$/.test(name) || /[^\x20-\x7e]/.test(value)) throw new RangeError('invalid metadata');
      headers[`x-amz-meta-${name}`] = value;
    }
    const response = await this.send('PutObject', 'PUT', this.urlFor(key), body, headers, options.deadline);
    if (!response.ok) return this.fail('PutObject', response);
    await response.arrayBuffer();
    const etag = response.headers.get('etag')?.replaceAll('"', '') ?? null;
    if (etag !== null && /^[0-9a-f]{32}$/.test(etag) && etag !== md5Hex(body)) throw new S3Error('PutObject', response.status, 'ChecksumMismatch');
    return { etag, sha256, size: body.byteLength };
  }

  /** Entire object. 404 turns S3Error with code NoSuchKey. */
  async getObject(key: string, options: CallOptions = {}): Promise<Uint8Array> {
    const response = await this.send('GetObject', 'GET', this.urlFor(key), new Uint8Array(0), {}, options.deadline);
    if (!response.ok) return this.fail('GetObject', response);
    if (options.maxBytes === undefined) return new Uint8Array(await response.arrayBuffer());
    const limit = options.maxBytes;
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('invalid limit');
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      throw new S3Error('GetObject', response.status, 'ObjectTooLarge');
    }
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) { await reader.cancel(); throw new S3Error('GetObject', response.status, 'ObjectTooLarge'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    return Buffer.concat(chunks, total);
  }

  /** Bytes [start, end] (including). Also returns the total size of the object. Start beyond the end of the object: empty. */
  async getRange(key: string, start: number, end: number): Promise<{ bytes: Uint8Array; total: number }> {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) throw new RangeError('invalid interval');
    const response = await this.send('GetObject', 'GET', this.urlFor(key), new Uint8Array(0), { range: `bytes=${start}-${end}` });
    if (response.status === 416) {
      await response.arrayBuffer();
      return { bytes: new Uint8Array(0), total: Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? 0) };
    }
    if (!response.ok) return this.fail('GetObject', response);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const total = Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? bytes.byteLength);
    // Server that ignored the Range returns 200 with the whole object: cut here.
    return response.status === 206 ? { bytes, total } : { bytes: bytes.subarray(start, end + 1), total: bytes.byteLength };
  }

  /** Size, ETag and metadata; null if the object does not exist. */
  async headObject(key: string, options: CallOptions = {}): Promise<ObjectHead | null> {
    const response = await this.send('HeadObject', 'HEAD', this.urlFor(key), new Uint8Array(0), {}, options.deadline);
    if (response.status === 404) return null;
    if (!response.ok) return this.fail('HeadObject', response);
    const metadata: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      if (name.startsWith('x-amz-meta-')) metadata[name.slice('x-amz-meta-'.length)] = value;
    });
    return { size: Number(response.headers.get('content-length') ?? 0), etag: response.headers.get('etag')?.replaceAll('"', '') ?? null, metadata };
  }

  /** Deletes the object; nonexistent is also successful (S3 answers 204). */
  async deleteObject(key: string, options: CallOptions = {}): Promise<void> {
    const response = await this.send('DeleteObject', 'DELETE', this.urlFor(key), new Uint8Array(0), {}, options.deadline);
    if (!response.ok && response.status !== 404) return this.fail('DeleteObject', response);
    await response.arrayBuffer();
  }

  /** List keys with prefix (ListObjectsV2, pages up to 1000), in the order of the server. */
  async *listObjects(prefix: string): AsyncGenerator<ListedObject> {
    let token: string | null = null;
    do {
      const query: Array<[string, string]> = [['list-type', '2'], ['prefix', prefix]];
      if (token !== null) query.push(['continuation-token', token]);
      const response = await this.send('ListObjectsV2', 'GET', this.urlFor('', query), new Uint8Array(0), {});
      if (!response.ok) return this.fail('ListObjectsV2', response);
      const xml = await response.text();
      for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = xmlTag(match[1]!, 'Key');
        if (key !== null) yield { key, size: Number(xmlTag(match[1]!, 'Size') ?? 0) };
      }
      token = xmlTag(xml, 'IsTruncated') === 'true' ? xmlTag(xml, 'NextContinuationToken') : null;
    } while (token !== null);
  }

  /** Delete all keys with the prefix and return how many were. The prefix needs to end in `/` (never deletes by partial prefix). */
  async deletePrefix(prefix: string): Promise<number> {
    if (!prefix.endsWith('/') || prefix.length < 2) throw new RangeError('the prefix to delete needs to end in /');
    let count = 0;
    for await (const object of this.listObjects(prefix)) {
      await this.deleteObject(object.key);
      count += 1;
    }
    return count;
  }
}
