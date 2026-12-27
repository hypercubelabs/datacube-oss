// Logical catalog by API, with actual PostgreSQL and the IdP test in process: assets, versions, snapshot commit
// (409 old base), dataset, line and paging result (cursor refused), always with server identity and policy
// in transaction. Tenant B doesn't see anything of Tenant A by id, search or cursor.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { CommitReceipt, DatasetVersion, Lineage, Principal, ResultPage, SnapshotRef, TypedValue, WorkspaceAsset } from '@datacube/contracts-ts';
import { registerRowFilter, unwrap } from '@datacube/catalog';
import type { CommitInput } from '@datacube/catalog';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { signCursor } from '@datacube/search';
import { authenticate, internalRequirement, withIdentity } from '../../src/auth.ts';
import type { ApiModule } from '../../src/index.ts';
import { A, B, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

// Only test route: the snapshot commit is called in process by the run service (which does not yet exist). Here
// it does the same role, with the API service identity path (internalRequirement), to prove 409 by the API.
const harness: ApiModule = {
  name: 'commit-harness',
  register(app, context) {
    app.post('/test/commit', { onRequest: authenticate(context) }, async request =>
      unwrap(await withIdentity(context, request, internalRequirement, ({ security, session, identity }) =>
        security.catalog!.commitSnapshot(session, identity, request.body as CommitInput, { requestId: request.id }))));
  },
};

let w: World;
before(async () => {
  w = await buildWorld({ extraModules: [harness] });
  await w.app.withTenant(A, async s => {
    const actor = installer(A);
    const seed = { actor, requestId: 'seed-catalog' };
    const br = await registerRowFilter(s, seed, { column: 'region', operator: 'in', values: [{ type: 'string', value: 'BR' }] });
    const all = ['id', 'region', 'amount', 'secret'];
    await publishPolicy(s, seed, { policyId: 'admins-folders', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'folder' }, operations: ['create', 'read', 'write', 'delete'] });
    await publishPolicy(s, seed, { policyId: 'admins-datasets', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete'], allowedColumns: all });
    await publishPolicy(s, seed, { policyId: 'worker-datasets', workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: all });
    await publishPolicy(s, seed, { policyId: 'ana-datasets', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'amount'], rowFilterDigest: br.digest });
  });
});
after(async () => { await w.close(); });

interface Reply { status: number; body: any; raw: string; headers: Record<string, any> }
async function call(method: 'GET' | 'POST', url: string, options: { token?: string | null; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const response = await w.fastify.inject({
    method,
    url,
    headers: { ...(options.token ? { authorization: `Bearer ${options.token}` } : {}), ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...options.headers },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
  let body: any;
  try { body = JSON.parse(response.body); } catch { body = undefined; }
  return { status: response.statusCode, body, raw: response.body, headers: response.headers as Record<string, any> };
}
const carol = () => w.token({ sub: 'carol', workspace: WS1 });
const ana = () => w.token({ sub: 'ana' });
const zed = () => w.token({ sub: 'zed', tenant: B });
const worker = () => w.token({ sub: 'svc-worker', scope: 'datacube.internal' });
const idem = (key: string) => ({ 'idempotency-key': key });
const problem = (reply: Reply, status: number, code: string) => {
  assert.equal(reply.status, status, reply.raw);
  assert.ok(isValid('Problem', reply.body), reply.raw);
  assert.equal(reply.body.code, code);
  return reply.body;
};
const assetBody = (name: string, extra: Record<string, unknown> = {}) => ({ parent: null, kind: 'dataset', name, classification: 'internal', ...extra });
const newDataset = async (name: string): Promise<WorkspaceAsset> => {
  const created = await call('POST', '/v1/assets', { token: await carol(), body: assetBody(name), headers: idem(`k-${name}`) });
  assert.equal(created.status, 201, created.raw);
  return created.body;
};
const digestOf = digestRow;
const schema = { columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }, { name: 'amount', type: 'decimal', nullable: false, precision: 12, scale: 2 }, { name: 'secret', type: 'string', nullable: true }], schemaVersion: 'v1' };
const commitBody = (datasetId: string, spec: { expected: string | null; next: string; key: string; schema?: unknown; lineage?: unknown; operation?: 'append' | 'replace_snapshot' }) => ({
  commit: { dataset: { tenantId: A, workspaceId: WS1, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: spec.expected, newSnapshotId: spec.next, metadataDigest: digestOf('1'), runId: 'run-api', attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: spec.key, validatedOutputDigest: digestOf('2') },
  schema: spec.schema ?? schema,
  format: 'iceberg',
  physicalBinding: { tenantId: A, workspaceId: WS1, kind: 'iceberg-binding', id: `binding-${datasetId}`, version: 'v1' },
  ...(spec.operation === undefined ? {} : { operation: spec.operation }),
  ...(spec.lineage === undefined ? {} : { lineage: spec.lineage }),
});
const commit = async (datasetId: string, spec: Parameters<typeof commitBody>[1]): Promise<Reply> => call('POST', '/test/commit', { token: await worker(), body: commitBody(datasetId, spec) });

test('POST /v1/assets: 201 with ETag and Location, owner coming from the token, and the asset appears in the same person\'s search', async () => {
  const created = await call('POST', '/v1/assets', { token: await carol(), body: assetBody('Vendas pela API'), headers: idem('k-criar') });
  assert.equal(created.status, 201, created.raw);
  const asset: WorkspaceAsset = created.body;
  assert.ok(isValid('WorkspaceAsset', asset));
  assert.deepEqual([asset.ownerSubjectId, asset.revision, asset.ref.tenantId, asset.ref.workspaceId, asset.kind], ['carol', 1, A, WS1, 'dataset']);
  assert.equal(created.headers.etag, '"1"');
  assert.equal(created.headers.location, `/v1/assets/${asset.ref.id}`);
  const read = await call('GET', `/v1/assets/${asset.ref.id}`, { token: await carol() });
  assert.equal(read.status, 200);
  // GET started returning WorkspaceEntry to DAT-100; the original fields of the
  // asset remain the same, with additive tree metadata in the reading contract.
  assert.ok(isValid('WorkspaceEntry',read.body));
  for(const [field,value] of Object.entries(asset))assert.deepEqual(read.body[field],value);
  assert.equal(read.headers.etag, '"1"');
  // ana has read all datasets (rule by type): read by id and find the active in search.
  assert.equal((await call('GET', `/v1/assets/${asset.ref.id}`, { token: await ana() })).status, 200);
  const found = await call('GET', '/v1/search?q=pela%20API', { token: await ana() });
  assert.deepEqual(found.body.items.map((item: { resource: { id: string } }) => item.resource.id), [asset.ref.id]);
});

test('POST /v1/assets: token, Idempotency-Key, politics and body — each flaw is the right problem', async () => {
  const noToken = await call('POST', '/v1/assets', { body: assetBody('Sem token'), headers: idem('k-x') });
  problem(noToken, 401, 'unauthenticated');
  const noKey = problem(await call('POST', '/v1/assets', { token: await carol(), body: assetBody('Sem chave') }), 400, 'invalid_schema');
  assert.deepEqual(noKey.details, [{ field: 'idempotency-key', reason: 'required' }]);
  problem(await call('POST', '/v1/assets', { token: await carol(), body: assetBody('Chave ruim'), headers: idem('x'.repeat(129)) }), 400, 'invalid_schema');
  // Ana only reads: creating is 403 (the resource to create does not exist, nothing to hide).
  problem(await call('POST', '/v1/assets', { token: await ana(), body: assetBody('Sem permissão'), headers: idem('k-ana') }), 403, 'forbidden');
  // The body doesn't choose owner, tenant or review.
  for (const extra of [{ ownerSubjectId: 'ana' }, { tenantId: B }, { revision: 7 }, { principal: { subjectId: 'ana' } }]) {
    problem(await call('POST', '/v1/assets', { token: await carol(), body: assetBody('Forjado', extra), headers: idem(`k-${Object.keys(extra)[0]}`) }), 400, 'invalid_schema');
  }
  problem(await call('POST', '/v1/assets', { token: await carol(), headers: idem('k-sem-corpo') }), 400, 'invalid_schema');
  // Idepotence: repeat returns the same asset; another body with the same key is 409.
  const first = await call('POST', '/v1/assets', { token: await carol(), body: assetBody('Idempotente API'), headers: idem('k-idem-api') });
  const again = await call('POST', '/v1/assets', { token: await carol(), body: assetBody('Idempotente API'), headers: idem('k-idem-api') });
  assert.deepEqual([first.status, again.status, again.body], [201, 201, first.body]);
  problem(await call('POST', '/v1/assets', { token: await carol(), body: assetBody('Idempotente API 2'), headers: idem('k-idem-api') }), 409, 'idempotency_conflict');
  const count = await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.assets WHERE name LIKE 'Idempotente API%'");
  assert.equal(count.rows[0].n, 1);
});

test('Active versions: If-Match and old parent are 409; the published version is read by id and label', async () => {
  const asset = await newDataset('Com versões API');
  const body = { branch: 'main', parent: null, manifestDigest: digestOf('a'), publish: true };
  const token = await carol();
  problem(await call('POST', `/v1/assets/${asset.ref.id}/versions`, { token, body, headers: idem('k-v-sem-ifmatch') }), 400, 'invalid_schema');
  problem(await call('POST', `/v1/assets/${asset.ref.id}/versions`, { token, body, headers: { ...idem('k-v-ifmatch-ruim'), 'if-match': '1' } }), 400, 'invalid_schema');
  const created = await call('POST', `/v1/assets/${asset.ref.id}/versions`, { token, body, headers: { ...idem('k-v1'), 'if-match': '"1"' } });
  assert.equal(created.status, 201, created.raw);
  assert.ok(isValid('Version', created.body));
  assert.deepEqual([created.body.ref.version, created.body.state, created.body.digest, created.body.parent], ['v1', 'published', digestOf('a'), null]);
  assert.equal((await call('GET', `/v1/assets/${asset.ref.id}`, { token })).headers.etag, '"2"');
  // The old ETag is now 409; the wrong parent too.
  problem(await call('POST', `/v1/assets/${asset.ref.id}/versions`, { token, body: { ...body, parent: created.body.ref }, headers: { ...idem('k-v2-velho'), 'if-match': '"1"' } }), 409, 'revision_conflict');
  problem(await call('POST', `/v1/assets/${asset.ref.id}/versions`, { token, body, headers: { ...idem('k-v2-sem-pai'), 'if-match': '"2"' } }), 409, 'revision_conflict');
  const read = await call('GET', `/v1/assets/${asset.ref.id}/versions/v1`, { token });
  assert.deepEqual(read.body, created.body);
  problem(await call('GET', `/v1/assets/${asset.ref.id}/versions/v7`, { token }), 404, 'not_found');
  // Ana reads, but does not write: the asset "does not exist" for those who cannot write in it.
  problem(await call('POST', `/v1/assets/${asset.ref.id}/versions`, { token: await ana(), body, headers: { ...idem('k-ana-v'), 'if-match': '"2"' } }), 404, 'not_found');
});

test('snapshot commit by API: old base = 409, same commit returns the same receipt, incompatible schema = 422', async () => {
  const dataset = await newDataset('Snapshots API');
  const first = await commit(dataset.ref.id, { expected: null, next: 'api-1', key: 'k-api-1' });
  assert.equal(first.status, 200, first.raw);
  const receipt: CommitReceipt = first.body;
  assert.ok(isValid('CommitReceipt', receipt));
  assert.deepEqual([receipt.runId, receipt.idempotencyKey, receipt.outputs[0]!.snapshotId, receipt.outputs[0]!.resource.version], ['run-api', 'k-api-1', 'api-1', 'v1']);
  const second = await commit(dataset.ref.id, { expected: 'api-1', next: 'api-2', key: 'k-api-2' });
  assert.equal(second.status, 200, second.raw);
  // Ancient base: 409 snapshot_conflict, and the physical publisher was not touched.
  const calls = w.publisher.calls.length;
  const stale = problem(await commit(dataset.ref.id, { expected: 'api-1', next: 'api-3', key: 'k-api-3' }), 409, 'snapshot_conflict');
  assert.deepEqual(stale.details, [{ field: 'expectedSnapshotId', reason: 'conflict' }]);
  problem(await commit(dataset.ref.id, { expected: null, next: 'api-3', key: 'k-api-3b' }), 409, 'snapshot_conflict');
  assert.equal(w.publisher.calls.length, calls);
  // Same commit repeated: same receipt, no new snapshot.
  const replay = await commit(dataset.ref.id, { expected: null, next: 'api-1', key: 'k-api-1' });
  assert.deepEqual([replay.status, replay.body], [200, receipt]);
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM dados.datasets WHERE dataset_id = $1', [dataset.ref.id])).rows[0].n, 2);
  // The same key with another commit: 409 of idempotence.
  problem(await commit(dataset.ref.id, { expected: 'api-2', next: 'api-9', key: 'k-api-1' }), 409, 'idempotency_conflict');
  // Schema: new column anulable passes; removing column is 422.
  const widened = { ...schema, columns: [...schema.columns, { name: 'note', type: 'string', nullable: true }], schemaVersion: 'v2' };
  assert.equal((await commit(dataset.ref.id, { expected: 'api-2', next: 'api-3', key: 'k-api-4', schema: widened })).status, 200);
  const removed = { ...widened, columns: widened.columns.filter(column => column.name !== 'amount'), schemaVersion: 'v3' };
  const incompatible = problem(await commit(dataset.ref.id, { expected: 'api-3', next: 'api-4', key: 'k-api-5', schema: removed }), 422, 'capability_unsupported');
  assert.deepEqual(incompatible.details, [{ field: 'schema', reason: 'unsupported' }]);
  // Only commita service account (common user is 403) and the body does not choose tenant.
  problem(await call('POST', '/test/commit', { token: await carol(), body: commitBody(dataset.ref.id, { expected: 'api-3', next: 'api-5', key: 'k-humano' }) }), 403, 'forbidden');
  const foreign = commitBody(dataset.ref.id, { expected: 'api-3', next: 'api-5', key: 'k-estrangeiro' });
  foreign.commit.dataset.tenantId = B;
  problem(await call('POST', '/test/commit', { token: await worker(), body: foreign }), 403, 'forbidden');
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM dados.datasets WHERE dataset_id = $1', [dataset.ref.id])).rows[0].n, 3);
});

test('GET /v1/datasets/{id}/versions/{version}: only allowed columns; tenant B does not see', async () => {
  const dataset = await newDataset('Versão lida API');
  await commit(dataset.ref.id, { expected: null, next: 'rd-1', key: 'k-rd-1' });
  const url = `/v1/datasets/${dataset.ref.id}/versions/v1`;
  const mine = await call('GET', url, { token: await ana() });
  assert.equal(mine.status, 200, mine.raw);
  assert.ok(isValid('DatasetVersion', mine.body));
  assert.deepEqual((mine.body as DatasetVersion).schema.columns.map(column => column.name), ['id', 'amount']);
  assert.equal((await call('GET', url, { token: await carol() })).body.schema.columns.length, 4);
  problem(await call('GET', url, { token: await zed() }), 404, 'not_found');
  problem(await call('GET', `/v1/datasets/${dataset.ref.id}/versions/v2`, { token: await ana() }), 404, 'not_found');
  problem(await call('GET', url), 401, 'unauthenticated');
});

test('GET /v1/datasets/{id}/history: paginated snapshots preserve observable operation and absence of metrics', async () => {
  const dataset = await newDataset('Histórico API');
  assert.equal((await commit(dataset.ref.id, { expected: null, next: 'history-1', key: 'k-history-1' })).status, 200);
  // replace_snapshot requires grant directed to dataset; generic write only authorizes append.
  await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'seed-history' }, {
    policyId: `history-replace-${dataset.ref.id}`, workspaceId: WS1, subject: { kind: 'service', id: 'svc-worker' }, resource: { kind: 'dataset', id: dataset.ref.id }, operations: ['write'], allowedColumns: ['id', 'region', 'amount', 'secret'],
  }));
  assert.equal((await commit(dataset.ref.id, { expected: 'history-1', next: 'history-2', key: 'k-history-2', operation: 'replace_snapshot' })).status, 200);
  const schemaV2 = { ...schema, columns: [...schema.columns, { name: 'note', type: 'string', nullable: true }], schemaVersion: 'v2' };
  assert.equal((await commit(dataset.ref.id, { expected: 'history-2', next: 'history-3', key: 'k-history-3', schema: schemaV2 })).status, 200);
  const first = await call('GET', `/v1/datasets/${dataset.ref.id}/history?limit=2`, { token: await carol() });
  assert.equal(first.status, 200, first.raw);
  assert.ok(isValid('DatasetHistoryPage', first.body));
  assert.deepEqual(first.body.items.map((item: any) => [item.version, item.operation, item.snapshot.snapshotId, item.rowCount, item.byteCount]), [[3, 'schema_change', 'history-3', null, null], [2, 'overwrite', 'history-2', null, null]]);
  assert.ok(first.body.nextCursor);
  const second = await call('GET', `/v1/datasets/${dataset.ref.id}/history?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`, { token: await carol() });
  assert.deepEqual(second.body.items.map((item: any) => [item.version, item.operation]), [[1, 'create']]);
  assert.equal(second.body.nextCursor, null);
  problem(await call('GET', `/v1/datasets/${dataset.ref.id}/history`, { token: await zed() }), 404, 'not_found');
  problem(await call('GET', `/v1/datasets/${dataset.ref.id}/history?cursor=%%%`, { token: await carol() }), 400, 'invalid_schema');
});

test('GET /v1/lineage/{id}: unknown reference does not turn edge; tenant B does not read', async () => {
  const raw = await newDataset('Bruto API');
  const rawRef: SnapshotRef = (await commit(raw.ref.id, { expected: null, next: 'raw-api-1', key: 'k-raw' })).body.outputs[0];
  const derived = await newDataset('Derivado API');
  const ghost: SnapshotRef = { ...rawRef, resource: { ...rawRef.resource, id: 'fantasma' } };
  const crossTenant: SnapshotRef = { ...rawRef, resource: { ...rawRef.resource, tenantId: B } };
  const lineage = { transformationDigest: digestOf('7'), inputs: [rawRef, ghost, crossTenant], columns: [{ input: 'id', output: 'id' }, { input: 'nada', output: 'id' }] };
  const receipt: CommitReceipt = (await commit(derived.ref.id, { expected: null, next: 'der-api-1', key: 'k-der', lineage })).body;
  const read = await call('GET', `/v1/lineage/${receipt.lineageEventId}`, { token: await carol() });
  assert.equal(read.status, 200, read.raw);
  const body: Lineage = read.body;
  assert.ok(isValid('Lineage', body));
  assert.deepEqual([body.inputs, body.columns, body.completeness], [[rawRef], [{ input: 'id', output: 'id' }], 'partial']);
  // Ana reads the derivative but the raw also (rule by type): sees the entry, with its columns.
  const asAna = await call('GET', `/v1/lineage/${receipt.lineageEventId}`, { token: await ana() });
  assert.deepEqual([asAna.status, asAna.body.inputs.length], [200, 1]);
  problem(await call('GET', `/v1/lineage/${receipt.lineageEventId}`, { token: await zed() }), 404, 'not_found');
  problem(await call('GET', '/v1/lineage/nao-existe', { token: await carol() }), 404, 'not_found');
});

// --- results ---

const identityOf = (subject: string, groups: string[] = []): ResolvedIdentity => ({
  principal: { tenantId: A, workspaceId: WS1, subjectId: subject, subjectKind: 'human', groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() } satisfies Principal,
  delegate: null,
  token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
});
const cells = (id: number, region: string, amount: string): TypedValue[] => [{ type: 'integer', value: String(id) }, { type: 'string', value: region }, { type: 'decimal', value: amount }, { type: 'null', value: null }];
async function storedResult(): Promise<{ resultId: string; datasetId: string }> {
  const dataset = await newDataset(`Resultado API ${Math.random().toString(36).slice(2, 8)}`);
  const snapshot: SnapshotRef = (await commit(dataset.ref.id, { expected: null, next: `res-${Math.random().toString(36).slice(2, 8)}`, key: `k-res-${Math.random()}` })).body.outputs[0];
  const rows = [cells(1, 'BR', '10.00'), cells(2, 'AR', '20.00'), cells(3, 'BR', '30.00'), cells(4, 'CL', '9999.00'), cells(5, 'BR', '50.00'), cells(6, 'AR', '0.01'), cells(7, 'BR', '70.00')];
  const stored = await w.app.withTenant(A, async s => unwrap(await w.catalog.storeResult(s, identityOf('carol', ['admins']), { run: { tenantId: A, workspaceId: WS1, kind: 'run', id: 'run-api', version: 'v1' }, snapshot, schema, rows }, { requestId: 'seed-result' })));
  return { resultId: stored.resultId, datasetId: dataset.ref.id };
}

test('GET /v1/results/{id}: prohibited column and line do not appear; pagination only counts the authorized', async () => {
  const { resultId } = await storedResult();
  // ana: columns id and mount, and only the lines BR (ids 1, 3, 5, 7).
  const first = await call('GET', `/v1/results/${resultId}?limit=3`, { token: await ana() });
  assert.equal(first.status, 200, first.raw);
  const page: ResultPage = first.body;
  assert.ok(isValid('ResultPage', page));
  assert.deepEqual(page.schema.columns.map(column => column.name), ['id', 'amount']);
  assert.deepEqual(page.rows.map(row => row[0]!.value), ['1', '3', '5']);
  assert.ok(page.page.nextCursor);
  assert.ok(!first.raw.includes('9999') && !first.raw.includes('"CL"') && !first.raw.includes('"AR"') && !('total' in page));
  const second = await call('GET', `/v1/results/${resultId}?limit=3&cursor=${encodeURIComponent(page.page.nextCursor!)}`, { token: await ana() });
  assert.equal(second.status, 200, second.raw);
  assert.deepEqual(second.body.rows.map((row: TypedValue[]) => row[0]!.value), ['7']);
  assert.equal(second.body.page.nextCursor, null);
  // Filter and order only in column allowed; nonexistent and prohibited column answer the same 400.
  const sorted = await call('GET', `/v1/results/${resultId}?order=amount:desc&filter=amount~gte~30`, { token: await ana() });
  assert.deepEqual(sorted.body.rows.map((row: TypedValue[]) => row[0]!.value), ['7', '5', '3']);
  const forbidden = problem(await call('GET', `/v1/results/${resultId}?filter=secret~eq~x`, { token: await ana() }), 400, 'invalid_schema');
  const missing = problem(await call('GET', `/v1/results/${resultId}?filter=nada~eq~x`, { token: await ana() }), 400, 'invalid_schema');
  assert.deepEqual(forbidden.details, missing.details);
  problem(await call('GET', `/v1/results/${resultId}?order=region:asc`, { token: await ana() }), 400, 'invalid_schema');
  // Those who read everything see everything.
  const all = await call('GET', `/v1/results/${resultId}?order=amount:desc&limit=1`, { token: await carol() });
  assert.deepEqual(all.body.rows[0].map((cell: TypedValue) => cell.value), ['4', 'CL', '9999.00', null]);
});

test('result cursor: adulterated, of another subject, of other filter, forged with switched and expired connection are 400', async () => {
  const { resultId } = await storedResult();
  const url = (query: string) => `/v1/results/${resultId}?${query}`;
  const first = await call('GET', url('limit=2'), { token: await ana() });
  const cursor: string = first.body.page.nextCursor;
  assert.ok(cursor);
  const expectCursorRefused = async (reply: Reply, reason = 'invalid') => {
    const body = problem(reply, 400, 'invalid_schema');
    assert.deepEqual(body.details, [{ field: 'cursor', reason }]);
    assert.ok(!reply.raw.includes(cursor));
  };
  const [payload, signature] = cursor.split('.') as [string, string];
  const forgedBody = { ...JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')), n: 0 };
  await expectCursorRefused(await call('GET', url(`limit=2&cursor=${Buffer.from(JSON.stringify(forgedBody)).toString('base64url')}.${signature}`), { token: await ana() }));
  await expectCursorRefused(await call('GET', url(`limit=2&cursor=${payload}.${signature.replace(/^./, ch => (ch === 'A' ? 'B' : 'A'))}`), { token: await ana() }));
  for (const bad of ['lixo', 'a.b.c', `${payload}.`]) await expectCursorRefused(await call('GET', url(`limit=2&cursor=${encodeURIComponent(bad)}`), { token: await ana() }));
  // Another subject (carol, which can also read), another filter and other order.
  await expectCursorRefused(await call('GET', url(`limit=2&cursor=${encodeURIComponent(cursor)}`), { token: await carol() }));
  await expectCursorRefused(await call('GET', url(`limit=2&filter=id~gt~0&cursor=${encodeURIComponent(cursor)}`), { token: await ana() }));
  await expectCursorRefused(await call('GET', url(`limit=2&order=amount:desc&cursor=${encodeURIComponent(cursor)}`), { token: await ana() }));
  // The legitimate one continues.
  assert.equal((await call('GET', url(`limit=2&cursor=${encodeURIComponent(cursor)}`), { token: await ana() })).status, 200);
  // Signed with the server key but with the connection of another policy: wins (expired), is never accepted.
  const binding = { u: 'result', t: A, w: WS1, s: 'ana', d: null, p: first.body.policyVersion, f: first.body.page.filterDigest, o: first.body.page.order, k: `${first.body.snapshot.snapshotId}@${first.body.snapshot.digest}`, r: resultId };
  const future = w.clock.current.getTime() + 60_000;
  const signed = (override: Record<string, unknown>) => encodeURIComponent(signCursor(w.cursorKey, 'result-cursor', { ...binding, ...override }, 2, future));
  assert.equal((await call('GET', url(`limit=2&cursor=${signed({})}`), { token: await ana() })).status, 200);
  await expectCursorRefused(await call('GET', url(`limit=2&cursor=${signed({ p: 'pv0000000000000000' })}`), { token: await ana() }), 'expired');
  await expectCursorRefused(await call('GET', url(`limit=2&cursor=${signed({ s: 'carol' })}`), { token: await ana() }));
  await expectCursorRefused(await call('GET', url(`limit=2&cursor=${signed({ r: 'outro-resultado' })}`), { token: await ana() }));
  await expectCursorRefused(await call('GET', url(`limit=2&cursor=${signed({ k: 'outro@sha256:' + '0'.repeat(64) })}`), { token: await ana() }));
  // Winned by the clock: after the 600 s of the cursor, before the 900 s of the result.
  const realNow = w.clock.current;
  try {
    w.clock.current = new Date(realNow.getTime() + 601_000);
    await expectCursorRefused(await call('GET', url(`limit=2&cursor=${encodeURIComponent(cursor)}`), { token: await ana() }), 'expired');
    assert.equal((await call('GET', url('limit=2'), { token: await ana() })).status, 200);
  } finally {
    w.clock.current = realNow;
  }
});

test('Tenant B sees nothing of the tenant A: active, dataset version, lineage and result by id, nor with the cursor of A; the search for B does not list those of A', async () => {
  const dataset = await newDataset('Exclusivo do tenant A');
  const snapshot: SnapshotRef = (await commit(dataset.ref.id, { expected: null, next: 'excl-1', key: 'k-excl' })).body.outputs[0];
  const { resultId } = await storedResult();
  const page = await call('GET', `/v1/results/${resultId}?limit=2`, { token: await ana() });
  const cursor: string = page.body.page.nextCursor;
  const token = await zed();
  for (const url of [`/v1/assets/${dataset.ref.id}`, `/v1/assets/${dataset.ref.id}/versions/v1`, `/v1/datasets/${dataset.ref.id}/versions/v1`, `/v1/results/${resultId}`, `/v1/results/${resultId}?limit=2&cursor=${encodeURIComponent(cursor)}`, '/v1/lineage/qualquer']) {
    const reply = await call('GET', url, { token });
    problem(reply, 404, 'not_found');
    assert.deepEqual(reply.body.details, []);
  }
  // Writing in A's asset from B also reaches nothing.
  problem(await call('POST', `/v1/assets/${dataset.ref.id}/versions`, { token, body: { branch: 'main', parent: null, manifestDigest: digestOf('a'), publish: false }, headers: { ...idem('k-b-v'), 'if-match': '"2"' } }), 404, 'not_found');
  problem(await call('POST', '/v1/assets', { token, body: assetBody('Filho cruzado', { parent: { ...dataset.ref, kind: 'folder', tenantId: A } }), headers: idem('k-b-asset') }), 403, 'forbidden');
  const search = await call('GET', '/v1/search?q=Exclusivo', { token });
  assert.deepEqual(search.body.items, []);
  assert.equal(snapshot.resource.tenantId, A);
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM dados.datasets WHERE tenant_id = $1", [B])).rows[0].n, 0);
});

test('deleted dataset: result, version, active and lineage begin to respond 404 by API', async () => {
  const { resultId, datasetId } = await storedResult();
  const receiptLineage = (await w.testDb.admin.query('SELECT lineage_id FROM dados.datasets WHERE dataset_id = $1', [datasetId])).rows[0].lineage_id as string;
  const urls = [`/v1/results/${resultId}`, `/v1/datasets/${datasetId}/versions/v1`, `/v1/assets/${datasetId}`, `/v1/lineage/${receiptLineage}`];
  for (const url of urls) assert.equal((await call('GET', url, { token: await carol() })).status, 200, url);
  unwrap(await w.app.withTenant(A, s => w.catalog.tombstoneAsset(s, identityOf('carol', ['admins']), datasetId, 'user_request', { requestId: 'seed-delete' })));
  for (const url of urls) {
    const reply = await call('GET', url, { token: await carol() });
    problem(reply, 404, 'not_found');
    assert.deepEqual(reply.body.details, []);
  }
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM dados.results WHERE dataset_id = $1', [datasetId])).rows[0].n, 0);
});

test('invalid parameters and identifiers are 400 before any query; no unexpected error (5xx) on battery', async () => {
  const token = await carol();
  const { resultId } = await storedResult();
  for (const url of [
    `/v1/results/${resultId}?tenant=${B}`, `/v1/results/${resultId}?limit=0`, `/v1/results/${resultId}?limit=1001`, `/v1/results/${resultId}?limit=abc`, `/v1/results/${resultId}?cursor=`,
    `/v1/results/${resultId}?order=x`, `/v1/results/${resultId}?filter=curto`, `/v1/results/${resultId}?filter=a~eq~1&filter=a~eq~2&filter=a~eq~3&filter=a~eq~4&filter=a~eq~5`,
    `/v1/results/${resultId}?filter=id~eq~%00`, `/v1/results/${resultId}?order=id:asc%00`,
    '/v1/results/%00', '/v1/results/-x', '/v1/assets/%00', '/v1/lineage/' + 'a'.repeat(129), '/v1/datasets/ds%20x/versions/v1',
  ]) {
    const reply = await call('GET', url, { token });
    assert.ok(reply.status === 400 || reply.status === 404, `${url}: ${reply.status}`);
    assert.ok(isValid('Problem', reply.body), url);
  }
  assert.deepEqual(w.unexpected, []);
});
