// S3 + STS false, in process, for gateway tests. They speak the real protocol (SigV4 rechecked on server,
// Content-MD5, Range, ListObjectsV2 paged, AssumeRole with session policy) and impose what SeaweedFS imposes on points
// that the tests exercise: session credentials only reads, only within the prefix of politics, and ceases to be valid when winning.
// The actual SeaweedFS behavior is proven in the CI (armazenamento.yml); this proves the gateway code.
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { signRequest } from '../../src/sigv4.ts';

export interface FakeIdentity {
  secret: string;
  sessionToken?: string;
  /** Instante (ms) where the session pass is no longer valid. */
  expiresAt?: number;
  /** Session credentials: only read these prefixes. Absent = static identity (read and write anywhere in the bucket). */
  readPrefixes?: string[];
}

interface StoredObject {
  bytes: Buffer;
  metadata: Record<string, string>;
}

export interface SeenRequest {
  method: string;
  key: string;
  accessKeyId: string | null;
  status: number;
}

const md5 = (bytes: Uint8Array): string => createHash('md5').update(bytes).digest('hex');
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const xml = (status: number, code: string): string => `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`;
const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class FakeAws {
  readonly bucket: string;
  readonly objects = new Map<string, StoredObject>();
  readonly identities = new Map<string, FakeIdentity>();
  readonly requests: SeenRequest[] = [];
  readonly stsCalls: Array<{ roleArn: string; sessionName: string; durationSeconds: number; policy: { Statement: Array<{ Action: string[]; Resource: string[] }> }; caller: string }> = [];
  /** Life-proteto of STS sessions in seconds (`sts.tokenDuration` SeaweedFS). */
  stsMaxSeconds = 900;
  /** If set, the session lives exactly this (seconds), even above the request: simulates a STS that ignores the life requested. */
  stsForceSeconds: number | null = null;
  /** How many keys does the listing return per page (to exercise the continuation). */
  listPageSize = 1000;
  /** Wait, in ms, before meeting each request (slow server). */
  delayMs = 0;
  /** Next status (5xx) to return before actually answering. */
  failNext: number[] = [];
  now: () => number = () => Date.now();
  private server: Server | null = null;
  url = '';

  constructor(bucket = 'datacube') {
    this.bucket = bucket;
  }

  addStatic(accessKeyId: string, secret: string): void {
    this.identities.set(accessKeyId, { secret });
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()));
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>(resolve => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** Change a byte of the stored object (corruption at rest). */
  corrupt(key: string): void {
    const stored = this.objects.get(key);
    if (stored) stored.bytes[0] = (stored.bytes[0]! + 1) % 256;
  }

  put(key: string, bytes: Uint8Array | string, metadata: Record<string, string> = {}): void {
    const buffer = Buffer.from(bytes);
    this.objects.set(key, { bytes: buffer, metadata: { 'dc-sha256': sha256(buffer), ...metadata } });
  }

  keys(prefix = ''): string[] {
    return [...this.objects.keys()].filter(key => key.startsWith(prefix)).sort();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    if (this.delayMs > 0) await new Promise(resolve => setTimeout(resolve, this.delayMs));
    const url = new URL(`http://${req.headers.host}${req.url}`);
    const method = req.method ?? 'GET';
    const reply = (status: number, payload: string | Buffer = '', headers: Record<string, string> = {}, access: string | null = null): void => {
      this.requests.push({ method, key: decodeURIComponent(url.pathname).replace(/^\/[^/]+\/?/, ''), accessKeyId: access, status });
      res.writeHead(status, headers);
      res.end(method === 'HEAD' ? undefined : payload);
    };

    const auth = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(String(req.headers.authorization ?? ''));
    if (!auth) return reply(403, xml(403, 'AccessDenied'));
    const accessKeyId = auth[1]!;
    const identity = this.identities.get(accessKeyId);
    if (!identity) return reply(403, xml(403, 'InvalidAccessKeyId'), {}, accessKeyId);
    const amzDate = String(req.headers['x-amz-date'] ?? '');
    const signed: Record<string, string> = {};
    for (const name of auth[5]!.split(';')) if (!['host', 'x-amz-date', 'x-amz-content-sha256', 'x-amz-security-token'].includes(name)) signed[name] = String(req.headers[name] ?? '');
    const again = signRequest({
      method,
      url,
      headers: signed,
      body,
      service: auth[4] as 's3' | 'sts',
      region: auth[3]!,
      credentials: { accessKeyId, secretAccessKey: identity.secret, ...(identity.sessionToken ? { sessionToken: String(req.headers['x-amz-security-token'] ?? '') } : {}) },
      now: new Date(Date.UTC(+amzDate.slice(0, 4), +amzDate.slice(4, 6) - 1, +amzDate.slice(6, 8), +amzDate.slice(9, 11), +amzDate.slice(11, 13), +amzDate.slice(13, 15))),
    });
    if (again.Authorization !== req.headers.authorization) return reply(403, xml(403, 'SignatureDoesNotMatch'), {}, accessKeyId);
    if (identity.sessionToken !== undefined && req.headers['x-amz-security-token'] !== identity.sessionToken) return reply(403, xml(403, 'InvalidToken'), {}, accessKeyId);
    if (identity.expiresAt !== undefined && this.now() >= identity.expiresAt) return reply(403, xml(403, 'ExpiredToken'), {}, accessKeyId);

    if (auth[4] === 'sts') return this.assume(identity, accessKeyId, body, reply);
    const failure = this.failNext.shift();
    if (failure !== undefined) return reply(failure, xml(failure, 'InternalError'), {}, accessKeyId);

    const path = decodeURIComponent(url.pathname);
    const prefix = `/${this.bucket}`;
    if (path !== prefix && !path.startsWith(`${prefix}/`)) return reply(404, xml(404, 'NoSuchBucket'), {}, accessKeyId);
    const key = path.slice(prefix.length + 1);
    if (identity.readPrefixes) {
      // Session policy only grants GetObject in prefix: listing the empty (key) bucket is always denied.
      const allowed = key !== '' && ['GET', 'HEAD'].includes(method) && identity.readPrefixes.some(allow => key.startsWith(`${allow}/`) || key === allow);
      if (!allowed) return reply(403, xml(403, 'AccessDenied'), {}, accessKeyId);
    }

    if (key === '' && method === 'GET') return this.list(url, reply, accessKeyId);
    if (method === 'PUT') {
      const declared = req.headers['content-md5'];
      if (declared !== undefined && declared !== createHash('md5').update(body).digest('base64')) return reply(400, xml(400, 'BadDigest'), {}, accessKeyId);
      if (req.headers['x-amz-content-sha256'] !== sha256(body)) return reply(400, xml(400, 'XAmzContentSHA256Mismatch'), {}, accessKeyId);
      const metadata: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) if (name.startsWith('x-amz-meta-')) metadata[name.slice(11)] = String(value);
      this.objects.set(key, { bytes: body, metadata });
      return reply(200, '', { etag: `"${md5(body)}"` }, accessKeyId);
    }
    const stored = this.objects.get(key);
    if (method === 'DELETE') {
      this.objects.delete(key);
      return reply(204, '', {}, accessKeyId);
    }
    if (!stored) return reply(404, xml(404, 'NoSuchKey'), {}, accessKeyId);
    const headers: Record<string, string> = { etag: `"${md5(stored.bytes)}"`, 'accept-ranges': 'bytes' };
    for (const [name, value] of Object.entries(stored.metadata)) headers[`x-amz-meta-${name}`] = value;
    const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ''));
    if (method === 'GET' && range) {
      const start = Number(range[1]);
      if (start >= stored.bytes.length) return reply(416, xml(416, 'InvalidRange'), { 'content-range': `bytes */${stored.bytes.length}` }, accessKeyId);
      const end = Math.min(Number(range[2]), stored.bytes.length - 1);
      return reply(206, stored.bytes.subarray(start, end + 1), { ...headers, 'content-range': `bytes ${start}-${end}/${stored.bytes.length}` }, accessKeyId);
    }
    return reply(200, stored.bytes, { ...headers, 'content-length': String(stored.bytes.length) }, accessKeyId);
  }

  private list(url: URL, reply: (status: number, payload?: string, headers?: Record<string, string>, access?: string | null) => void, access: string): void {
    const prefix = url.searchParams.get('prefix') ?? '';
    const after = url.searchParams.get('continuation-token');
    const keys = this.keys(prefix).filter(key => after === null || key > after);
    const page = keys.slice(0, this.listPageSize);
    const more = keys.length > page.length;
    const contents = page.map(key => `<Contents><Key>${escapeXml(key)}</Key><Size>${this.objects.get(key)!.bytes.length}</Size></Contents>`).join('');
    reply(200, `<?xml version="1.0"?><ListBucketResult><Name>${this.bucket}</Name><Prefix>${escapeXml(prefix)}</Prefix><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${escapeXml(page[page.length - 1]!)}</NextContinuationToken>` : ''}${contents}</ListBucketResult>`, {}, access);
  }

  private assume(caller: FakeIdentity, callerId: string, body: Buffer, reply: (status: number, payload?: string, headers?: Record<string, string>, access?: string | null) => void): void {
    const form = new URLSearchParams(body.toString('utf8'));
    if (caller.readPrefixes || form.get('Action') !== 'AssumeRole') return reply(403, xml(403, 'AccessDenied'), {}, callerId);
    const policy = JSON.parse(form.get('Policy') ?? '{"Statement":[]}') as { Statement: Array<{ Action: string[]; Resource: string[] }> };
    const durationSeconds = Number(form.get('DurationSeconds'));
    this.stsCalls.push({ roleArn: form.get('RoleArn') ?? '', sessionName: form.get('RoleSessionName') ?? '', durationSeconds, policy, caller: callerId });
    // Session policy turns readable prefixes: the GetObject `arn:aws:s3:::bucket/prefix/*` feature.
    const readPrefixes = policy.Statement.filter(statement => statement.Action.includes('s3:GetObject')).flatMap(statement => statement.Resource).map(resource => resource.replace(`arn:aws:s3:::${this.bucket}/`, '').replace(/\/\*$/, ''));
    const accessKeyId = `ASIA${randomBytes(8).toString('hex').toUpperCase()}`;
    const identity: FakeIdentity = { secret: randomBytes(20).toString('hex'), sessionToken: randomBytes(24).toString('base64'), expiresAt: this.now() + (this.stsForceSeconds ?? Math.min(durationSeconds, this.stsMaxSeconds)) * 1000, readPrefixes };
    this.identities.set(accessKeyId, identity);
    reply(200, `<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleResult><Credentials><AccessKeyId>${accessKeyId}</AccessKeyId><SecretAccessKey>${identity.secret}</SecretAccessKey><SessionToken>${escapeXml(identity.sessionToken!)}</SessionToken><Expiration>${new Date(identity.expiresAt!).toISOString()}</Expiration></Credentials></AssumeRoleResult></AssumeRoleResponse>`, {}, callerId);
  }
}
