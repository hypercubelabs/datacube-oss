// File Intake Routes (DAT-38) by the actual API, with the actual IdP test and PostgreSQL: identity and policy on all routes, the body of the file
// (application/octet-stream) only after authentication, size and type rejected before recording, Problem Details without leaking anything, tenant B isolated.
// Python and publication function are proven in workers/dispatcher/test/pg/ingestao.test.ts.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import { createCatalogService, registerRowFilter } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { isValid } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createIngestionService } from '@datacube/ingestion';
import type { IngestionService } from '@datacube/ingestion';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createRunsService, createSnapshotCommitPublisher } from '@datacube/runs';
import { adminContext, seedPythonEngine } from '@datacube/runs/testing';
import { PolarisClient, S3Client, StorageGateway, commitPortsOf } from '@datacube/storage';
import { FakeAws } from '../../../storage/test/support/fake-aws.ts';
import { FakePolaris } from '../../../storage/test/support/fake-polaris.ts';
import { buildApp } from '../../src/index.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws-1';

interface Reply { status: number; body: any; raw: string; headers: Record<string, any> }

let testDb: TestDb;
let idp: TestIdp;
let fastify: FastifyInstance;
let aws: FakeAws;
let polaris: FakePolaris;
let ingestion: IngestionService;
let db: ReturnType<TestDb['openApp']>;
const unexpected: unknown[] = [];

/** Database that, armed, undoes the transaction of the shipment after the file goes to the staging (simulates the COMMIT failure after the service responds). */
const fault = { armed: false, baseline: 0 };
function faultyDb(real: typeof db): typeof db {
  return new Proxy(real, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop !== 'withTenant') return typeof value === 'function' ? value.bind(target) : value;
      return (tenant: string, work: (session: never) => Promise<unknown>, ...rest: unknown[]) => (target.withTenant as (...args: unknown[]) => Promise<unknown>)(tenant, async (session: never) => {
        const result = await work(session);
        if (fault.armed && aws.keys('staging/').length > fault.baseline) {
          fault.armed = false;
          throw new Error('COMMIT falhou');
        }
        return result;
      }, ...rest);
    },
  });
}

before(async () => {
  testDb = await createTestDb();
  db = testDb.openApp(8);
  idp = await TestIdp.start();
  aws = new FakeAws();
  aws.addStatic('GATEWAYKEY', 'gateway-secret');
  polaris = new FakePolaris();
  await Promise.all([aws.start(), polaris.start()]);
  const s3 = new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, retryDelayMs: 1 });
  const polarisClient = new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => polaris.credential });
  const gateway = new StorageGateway({ s3, polaris: polarisClient });
  const versionKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const catalog = createCatalogService({ cursorKey, policy: { versionKey }, publisher: new FakeSnapshotPublisher() });
  const ports = commitPortsOf({ gateway, polaris: polarisClient }, catalog);
  const runs = createRunsService({ policy: { versionKey }, config: { tenantMaxPendingRuns: 200, tenantMaxActiveRuns: 40 }, publisher: createSnapshotCommitPublisher(ports.publication), outputs: ports.outputs });
  ingestion = createIngestionService({ catalog, runs, gateway, policy: { versionKey }, limits: { maxFileBytes: 3000 } });
  const identity = createIdentityService({ config: idp.config() });
  fastify = buildApp({
    context: { readiness: [], db: faultyDb(db), security: { identity, search: createSearchService({ cursorKey, policyVersionKey: versionKey }), policy: { versionKey }, catalog }, runs, ingestion },
    onError: error => unexpected.push(error),
  });
  for (const tenant of [A, B]) {
    await db.withTenant(tenant, async s => {
      const ctx = adminContext(tenant, WS);
      const grant = (subjectId: string, groups: string[]) => grantMembership(s, ctx, { workspaceId: WS, subjectId, subjectKind: 'human', groups });
      await grant('ana', ['ingestors']);
      await grant('bia', ['readers']);
      await grant('cris', []);
      await seedPythonEngine(s, ctx, WS);
      // Validations of tests never end (no worker): the pool queue has to fit all.
      await s.query('UPDATE fundacao.compute_pools SET max_concurrent_runs = 10, max_queued_runs = 50');
      const rule = (policyId: string, group: string, kind: string, operations: string[], columns?: string[], rowFilterDigest?: string) =>
        publishPolicy(s, ctx, { policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations, ...(columns ? { allowedColumns: columns } : {}), ...(rowFilterDigest ? { rowFilterDigest } : {}) });
      const hide = await registerRowFilter(s, ctx, { column: 'cliente_id', operator: 'not_in', values: [{ type: 'string', value: 'C009' }] });
      await rule('ingestors-connector', 'ingestors', 'connector', ['create', 'read', 'ingest']);
      await rule('ingestors-dataset', 'ingestors', 'dataset', ['create', 'read', 'write'], ['pedido_id', 'cliente_id', 'valor', 'margem']);
      await rule('ingestors-pipeline', 'ingestors', 'pipeline', ['execute']);
      await rule('readers-connector', 'readers', 'connector', ['read']);
      await rule('readers-dataset', 'readers', 'dataset', ['read'], ['pedido_id', 'cliente_id', 'valor'], hide.digest);
    });
  }
});
after(async () => {
  await fastify.close();
  await idp.stop();
  await Promise.all([aws.stop(), polaris.stop()]);
  await testDb.drop();
});

const call = async (promise: Promise<LightMyRequestResponse>): Promise<Reply> => {
  const response = await promise;
  let body: any;
  try { body = JSON.parse(response.body); } catch { body = undefined; }
  return { status: response.statusCode, body, raw: response.body, headers: response.headers as Record<string, any> };
};
const token = (sub: string, tenant = A): Promise<string> => idp.token({ sub, tenant, scope: 'datacube.read' });
let keys = 0;
const key = (): string => `k-${++keys}-${randomBytes(3).toString('hex')}`;
const json = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, bearer: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> =>
  call(fastify.inject({ method, url, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { payload: JSON.stringify(body) } : {}) }));
const bytes = (method: 'POST', url: string, bearer: string | null, payload: Buffer, headers: Record<string, string> = {}): Promise<Reply> =>
  call(fastify.inject({ method, url, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), 'content-type': 'application/octet-stream', ...headers }, payload }));

const request = (overrides: Record<string, unknown> = {}) => ({
  name: 'Pedidos', adapter: 'file', classification: 'internal', dedupeKeys: ['pedido_id'], schemaDrift: 'new_version',
  file: {
    format: 'csv', separator: ';', decimalSeparator: ',', thousandsSeparator: '.', dateFormat: 'dd/mm/yyyy',
    columns: [
      { column: { name: 'pedido_id', type: 'string', nullable: false } },
      { column: { name: 'cliente_id', type: 'string', nullable: false } },
      { column: { name: 'valor', type: 'decimal', nullable: false, precision: 12, scale: 2 } },
      { column: { name: 'margem', type: 'decimal', nullable: false, precision: 5, scale: 2 }, sensitive: true },
    ],
  },
  ...overrides,
});
const csv = (...lines: string[]): Buffer => Buffer.from(['pedido_id;cliente_id;valor;margem', ...lines].join('\n') + '\n');
const row = (n: number, client = 'C001'): string => `P-${n};${client};10,5;1,5`;
const upload = (bearer: string | null, connector: string, content: Buffer, name = 'pedidos.csv', headers: Record<string, string> = {}): Promise<Reply> =>
  bytes('POST', `/v1/ingestions?connector=${encodeURIComponent(connector)}&name=${encodeURIComponent(name)}`, bearer, content, { 'idempotency-key': key(), ...headers });
const problem = (reply: Reply, status: number, code?: string): void => {
  assert.equal(reply.status, status, reply.raw);
  assert.ok(isValid('Problem', reply.body), reply.raw);
  if (code) assert.equal(reply.body.code, code);
  assert.match(String(reply.headers['content-type']), /application\/problem\+json/);
};

async function newConnector(who = 'ana', tenant = A): Promise<string> {
  const reply = await json('POST', '/v1/connectors', await token(who, tenant), request(), { 'idempotency-key': key() });
  assert.equal(reply.status, 201, reply.raw);
  return reply.body.ref.id;
}

test('connector: 201 with Location and ETag, valid in contract, read, list and repeat by same key; 401, 403, 404 and 400 as Problem', async () => {
  const ana = await token('ana');
  const idem = key();
  const created = await json('POST', '/v1/connectors', ana, request(), { 'idempotency-key': idem });
  assert.equal(created.status, 201, created.raw);
  assert.ok(isValid('ConnectorSpec', created.body), created.raw);
  assert.deepEqual([created.headers.location, created.headers.etag, created.body.secret, created.body.file.format], [`/v1/connectors/${created.body.ref.id}`, '"1"', null, 'csv']);
  const replay = await json('POST', '/v1/connectors', ana, request(), { 'idempotency-key': idem });
  assert.equal(replay.body.ref.id, created.body.ref.id);
  problem(await json('POST', '/v1/connectors', ana, request({ name: 'Outro' }), { 'idempotency-key': idem }), 409, 'idempotency_conflict');
  problem(await json('POST', '/v1/connectors', ana, request()), 400, 'invalid_schema');
  problem(await json('POST', '/v1/connectors', ana, { ...request(), privilegios: ['admin'] }, { 'idempotency-key': key() }), 400, 'invalid_schema');
  problem(await json('POST', '/v1/connectors', null, request(), { 'idempotency-key': key() }), 401, 'unauthenticated');
  problem(await json('POST', '/v1/connectors', await token('cris'), request(), { 'idempotency-key': key() }), 403, 'forbidden');
  const read = await json('GET', `/v1/connectors/${created.body.ref.id}`, await token('bia'));
  assert.equal(read.status, 200);
  assert.equal(read.headers.etag, '"1"');
  problem(await json('GET', `/v1/connectors/${created.body.ref.id}`, await token('cris')), 404, 'not_found');
  problem(await json('GET', `/v1/connectors/${created.body.ref.id}`, await token('ana', B)), 404, 'not_found');
  const list = await json('GET', '/v1/connectors?limit=5', ana);
  assert.ok(isValid('ConnectorPage', list.body) && list.body.items.some((item: { ref: { id: string } }) => item.ref.id === created.body.ref.id), list.raw);
  problem(await json('GET', '/v1/connectors?limit=abc', ana), 400);
  problem(await json('GET', '/v1/connectors?cursor=torto!', ana), 400);
});

test('Shipping: 202 with Location and ETag, contract receipt, body only after token; same file twice is duplicated', async () => {
  const connector = await newConnector();
  const ana = await token('ana');
  const content = csv(row(1), row(2));
  const first = await upload(ana, connector, content);
  assert.equal(first.status, 202, first.raw);
  assert.ok(isValid('IngestionReceipt', first.body), first.raw);
  assert.deepEqual([first.body.state, first.body.digest, first.body.size, first.headers.location, first.headers.etag], ['validating', `sha256:${createHash('sha256').update(content).digest('hex')}`, content.length, `/v1/ingestions/${first.body.ref.id}`, `"${first.body.revision}"`]);
  const again = await upload(ana, connector, content, 'outro-nome.csv');
  assert.deepEqual([again.status, again.body.state, again.body.duplicateOf.id], [202, 'duplicate', first.body.ref.id]);
  const read = await json('GET', `/v1/ingestions/${first.body.ref.id}`, ana);
  assert.ok(read.status === 200 && isValid('IngestionReceipt', read.body), read.raw);
  assert.equal(read.headers.etag, `"${read.body.revision}"`);
  const list = await json('GET', `/v1/ingestions?connector=${connector}`, ana);
  assert.ok(isValid('IngestionPage', list.body), list.raw);
  assert.deepEqual(list.body.items.map((item: { ref: { id: string } }) => item.ref.id).sort(), [first.body.ref.id, again.body.ref.id].sort());
  problem(await upload(null, connector, content), 401, 'unauthenticated');
});

test('sent refused before recording: declared size, fake type, hash announced, body that is not bytes, missing parameters', async () => {
  const connector = await newConnector();
  const ana = await token('ana');
  const staged = aws.keys('staging/').length;
  // The declared size above the limit is refused without reading the body (Content-Length).
  problem(await upload(ana, connector, Buffer.alloc(3001, 0x61)), 422, 'quota_exceeded');
  problem(await upload(ana, connector, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2, 3, 4, 5]), 'pedidos.csv'), 422, 'invalid_schema');
  const content = csv(row(1));
  problem(await upload(ana, connector, content, 'pedidos.csv', { 'x-content-sha256': 'a'.repeat(64) }), 400, 'invalid_schema');
  problem(await upload(ana, connector, content, 'pedidos.csv', { 'x-content-sha256': 'curto' }), 400, 'invalid_schema');
  problem(await upload(ana, connector, Buffer.alloc(0)), 400);
  problem(await upload(ana, connector, content, '../segredo.csv'), 400);
  problem(await call(fastify.inject({ method: 'POST', url: `/v1/ingestions?connector=${connector}&name=a.csv`, headers: { authorization: `Bearer ${ana}`, 'content-type': 'text/csv', 'idempotency-key': key() }, payload: content })), 400);
  problem(await call(fastify.inject({ method: 'POST', url: `/v1/ingestions?name=a.csv`, headers: { authorization: `Bearer ${ana}`, 'content-type': 'application/octet-stream', 'idempotency-key': key() }, payload: content })), 400);
  problem(await call(fastify.inject({ method: 'POST', url: `/v1/ingestions?connector=${connector}&name=a.csv`, headers: { authorization: `Bearer ${ana}`, 'content-type': 'application/octet-stream' }, payload: content })), 400);
  assert.equal(aws.keys('staging/').length, staged, 'no byte has reached the staging');
  // The right hash announced (with or without the sha256: prefix) is accepted.
  const digest = createHash('sha256').update(content).digest('hex');
  assert.equal((await upload(ana, connector, content, 'ok.csv', { 'x-content-sha256': `sha256:${digest.toUpperCase()}` })).status, 202);
});

test('anyone who cannot ingest receives 404 and nothing is recorded; tenant B does not see connector or receipt of A', async () => {
  const connector = await newConnector();
  const ana = await token('ana');
  const sent = await upload(ana, connector, csv(row(1)));
  assert.equal(sent.status, 202);
  const staged = aws.keys('staging/').length;
  for (const who of [await token('cris'), await token('bia'), await token('ana', B)]) problem(await upload(who, connector, csv(row(9))), 404, 'not_found');
  assert.equal(aws.keys('staging/').length, staged);
  const asB = await token('ana', B);
  problem(await json('GET', `/v1/ingestions/${sent.body.ref.id}`, asB), 404, 'not_found');
  problem(await json('GET', `/v1/ingestions/${sent.body.ref.id}`, await token('cris')), 404, 'not_found');
  assert.deepEqual((await json('GET', '/v1/ingestions', asB)).body.items, []);
  // B creates the connector itself and sends the same file: it is a new upload, not a duplicate of A.
  const own = await newConnector('ana', B);
  const mine = await upload(asB, own, csv(row(1)));
  assert.deepEqual([mine.status, mine.body.state], [202, 'validating']);
  assert.ok((await json('GET', '/v1/ingestions', ana)).body.items.every((item: { ref: { tenantId: string } }) => item.ref.tenantId === A));
});

test('decision on schema change: strict body, only in pending shipment, with Idempotency-Key, If-Match conferred and connector policy', async () => {
  const connector = await newConnector();
  const ana = await token('ana');
  const sent = await upload(ana, connector, csv(row(1), row(2)));
  const id = sent.body.ref.id;
  const decide = (bearer: string, body: unknown, headers: Record<string, string> = { 'idempotency-key': key() }) => json('POST', `/v1/ingestions/${id}/drift-decision`, bearer, body, headers);
  problem(await decide(ana, { decision: 'evolve' }), 409, 'invalid_transition');
  problem(await decide(ana, { decision: 'apagar' }), 400);
  problem(await decide(ana, { decision: 'evolve', extra: 1 }), 400);
  problem(await decide(ana, { decision: 'evolve' }, {}), 400);
  problem(await decide(ana, { decision: 'evolve' }, { 'idempotency-key': key(), 'if-match': 'torto' }), 400);
  problem(await decide(await token('cris'), { decision: 'reject' }), 404, 'not_found');
  problem(await json('POST', `/v1/ingestions/${id}/drift-decision`, null, { decision: 'reject' }, { 'idempotency-key': key() }), 401);
  // With the report of a change of schema in place, the decision is now in order.
  const connectorSpec = (await json('GET', `/v1/connectors/${connector}`, ana)).body;
  const columns = connectorSpec.file.columns.map((rule: { column: unknown }) => rule.column);
  const report = {
    v: 1, fatal: null, rows: { total: 2, accepted: 2, quarantined: 0 }, columns: [...columns, { name: 'obs', type: 'string', nullable: true }],
    sources: Object.fromEntries([...columns.map((column: { name: string }) => [column.name, column.name]), ['obs', 'obs']]),
    drift: { changes: [{ column: 'obs', kind: 'coluna_nova', before: null, after: 'string', compatible: true }] }, quarantine: [], acceptedDigest: `sha256:${'a'.repeat(64)}`,
  };
  await ingestion.hooks({ db, subject: 'svc-dispatcher' }).acceptResult({ tenantId: A, workspaceId: WS, runId: sent.body.validationRun.id, attemptId: 'a1' }, { principal: {}, runtime: { id: 'ingestion-python' } } as never, report);
  const pending = await json('GET', `/v1/ingestions/${id}`, ana);
  assert.deepEqual([pending.body.state, pending.body.drift.options], ['drift_pending', { evolve: true, newVersion: true, reject: true }]);
  problem(await decide(ana, { decision: 'evolve' }, { 'idempotency-key': key(), 'if-match': `"${pending.body.revision + 3}"` }), 409, 'revision_conflict');
  const evolveKey = key();
  const decided = await decide(ana, { decision: 'evolve' }, { 'idempotency-key': evolveKey, 'if-match': `"${pending.body.revision}"` });
  assert.equal(decided.status, 202, decided.raw);
  assert.ok(isValid('IngestionReceipt', decided.body), decided.raw);
  assert.deepEqual([decided.body.state, decided.body.decision, decided.headers.location], ['publishing', 'evolve', `/v1/ingestions/${id}`]);
  const replay = await decide(ana, { decision: 'evolve' }, { 'idempotency-key': evolveKey });
  assert.equal(replay.body.publishRun.id, decided.body.publishRun.id);
});

test('connector: column pattern outside the common subset of JavaScript and Python is 400 with field; the common is accepted', async () => {
  const ana = await token('ana');
  const withPattern = (pattern: string) => {
    const value = request();
    (value.file.columns[0] as Record<string, unknown>).pattern = pattern;
    return value;
  };
  for (const pattern of ['(?<=P)-', '(a+)+$', '(?i)abc', '\\p{L}+', '(']) {
    const reply = await json('POST', '/v1/connectors', ana, withPattern(pattern), { 'idempotency-key': key() });
    problem(reply, 400, 'invalid_schema');
    assert.ok(JSON.stringify(reply.body.details).includes('pattern'), reply.raw);
  }
  const created = await json('POST', '/v1/connectors', ana, withPattern('^P-[0-9]+$'), { 'idempotency-key': key() });
  assert.equal(created.status, 201, created.raw);
});

test('COMMIT failure after file goes to staging: route deletes orphan object; confirmed upload keeps file', async () => {
  const connector = await newConnector();
  const ana = await token('ana');
  const before = aws.keys('staging/').length;
  fault.baseline = before;
  fault.armed = true;
  const failed = await upload(ana, connector, csv(row(90)));
  fault.armed = false;
  assert.equal(failed.status, 503, failed.raw);
  assert.equal(failed.body.code, 'dependency_unavailable');
  assert.equal(aws.keys('staging/').length, before, 'orphan object was deleted by route');
  assert.equal(unexpected.length, 1, 'the unexpected error of this test was the only one');
  unexpected.length = 0;
  const ok = await upload(ana, connector, csv(row(91)));
  assert.equal(ok.status, 202, ok.raw);
  assert.equal(aws.keys('staging/').length, before + 1, 'file of a confirmed upload continues in the staging');
});

test('sending in parts by API: session 201, part PUT with If-Match, conclusion 202 with receipt; large part, old revision, no key and other person are refused', async () => {
  const connector = await newConnector();
  const ana = await token('ana');
  const content = csv(row(70), row(71), row(72));
  const sha = createHash('sha256').update(content).digest('hex');
  const opened = await json('POST', '/v1/ingestion-uploads', ana, { connector, name: 'pedidos.csv', size: content.length, sha256: sha }, { 'idempotency-key': key() });
  assert.equal(opened.status, 201, opened.raw);
  assert.ok(isValid('IngestionUpload', opened.body), opened.raw);
  assert.deepEqual([opened.headers.location, opened.headers.etag, opened.body.state, opened.body.receivedBytes, opened.body.maxBytes], [`/v1/ingestion-uploads/${opened.body.ref.id}`, '"1"', 'open', 0, 3000]);
  const id = opened.body.ref.id;
  const put = (offset: number, payload: Buffer, headers: Record<string, string>, bearer: string | null = ana) =>
    call(fastify.inject({ method: 'PUT', url: `/v1/ingestion-uploads/${id}/chunks/${offset}`, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), 'content-type': 'application/octet-stream', ...headers }, payload }));
  // Above the installation limit (here 3000 bytes) the session does not open; part above 512 KiB is refused by the declared size, before the body.
  problem(await json('POST', '/v1/ingestion-uploads', ana, { connector, name: 'grande.csv', size: 4000 }, { 'idempotency-key': key() }), 422, 'quota_exceeded');
  problem(await put(0, Buffer.alloc(16), { 'if-match': '"1"', 'content-length': String(512 * 1024 + 1) }), 400, 'invalid_schema');
  problem(await put(0, content, { 'if-match': '"7"' }), 409, 'revision_conflict');
  problem(await put(0, content, { 'if-match': '"1"' }, await token('bia')), 404, 'not_found');
  problem(await put(0, content, { 'if-match': '"1"' }, await token('ana', B)), 404, 'not_found');
  problem(await put(0, content, { 'if-match': '"1"' }, null), 401, 'unauthenticated');
  const sent = await put(0, content, { 'if-match': '"1"' });
  assert.equal(sent.status, 200, sent.raw);
  assert.deepEqual([sent.body.receivedBytes, sent.headers.etag], [content.length, `"${sent.body.revision}"`]);
  problem(await json('POST', `/v1/ingestion-uploads/${id}/complete`, ana), 400);
  const done = await json('POST', `/v1/ingestion-uploads/${id}/complete`, ana, undefined, { 'idempotency-key': key(), 'if-match': sent.headers.etag });
  assert.equal(done.status, 202, done.raw);
  assert.ok(isValid('IngestionReceipt', done.body), done.raw);
  assert.deepEqual([done.headers.location, done.body.state, done.body.digest, done.body.fileName], [`/v1/ingestions/${done.body.ref.id}`, 'validating', `sha256:${sha}`, 'pedidos.csv']);
  const read = await json('GET', `/v1/ingestion-uploads/${id}`, ana);
  assert.deepEqual([read.status, read.body.state, read.body.ingestion.id], [200, 'completed', done.body.ref.id]);
  // Quit an open session: 204, and the session is `aborted`.
  const other = await json('POST', '/v1/ingestion-uploads', ana, { connector, name: 'desisto.csv', size: content.length }, { 'idempotency-key': key() });
  const aborted = await call(fastify.inject({ method: 'DELETE', url: `/v1/ingestion-uploads/${other.body.ref.id}`, headers: { authorization: `Bearer ${ana}` } }));
  assert.equal(aborted.status, 204, aborted.raw);
  assert.equal((await json('GET', `/v1/ingestion-uploads/${other.body.ref.id}`, ana)).body.state, 'aborted');
});

test('Problem Details never leaks: no unexpected error and no error response with stack trail, path or SQL', async () => {
  assert.deepEqual(unexpected, []);
  const reply = await json('GET', '/v1/ingestions/id-que-nao-existe', await token('ana'));
  problem(reply, 404, 'not_found');
  assert.ok(!/stack|node_modules|SELECT|dados\./i.test(reply.raw));
});

test('connector favorite uses current reading and does not appear for another subject or tenant', async () => {
  const id=await newConnector(), ana=await token('ana'), bia=await token('bia'), other=await token('ana',B);
  const path='/v1/favorites/connector/'+id;
  const fav=await json('PUT',path,ana);
  assert.equal(fav.status,200,fav.raw);
  assert.ok(isValid('ActivityItem',fav.body));
  assert.equal(fav.body.kind,'connector');
  assert.equal((await json('GET','/v1/favorites?kind=connector',ana)).body.items[0].resource.id,id);
  assert.deepEqual((await json('GET','/v1/favorites?kind=connector',bia)).body.items,[]);
  assert.deepEqual((await json('GET','/v1/favorites?kind=connector',other)).body.items,[]);
  assert.equal((await json('PUT',path,await token('cris'))).status,404);
  assert.equal((await json('PUT',path,bia)).status,200);
  await db.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{
    policyId:'readers-connector',workspaceId:WS,subject:{kind:'group',id:'readers'},
    resource:{kind:'connector',id:'connector-not-this-one'},operations:['read'],
  }));
  assert.deepEqual((await json('GET','/v1/favorites?kind=connector',bia)).body.items,[]);
  assert.equal((await json('PUT',path,bia)).status,404);
  assert.equal((await json('DELETE',path,ana)).status,204);
  assert.deepEqual((await json('GET','/v1/favorites?kind=connector',ana)).body.items,[]);
});
