// CAT-15: AI Search index built from a Catalog table (Delta Sync, Triggered). Real catalog and policy; the snapshot reader and the embedder are fakes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSemanticSource, createSemanticTables, processSemanticWork, SEMANTIC_MODEL_DIGEST } from '@datacube/ai-tess';
import { ensureDefaultNamespaces, unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import type { LogicalSchema, TypedValue } from '@datacube/contracts-ts';
import { identityOf } from '../../../runs/test/pg/world.ts';
import { dat100World, A, B, WS } from './dat100-world.ts';

const prior = process.env.DATACUBE_DEFAULT_WORKSPACE; process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (prior === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = prior; });

const schema: LogicalSchema = { schemaVersion: 'v1', columns: [
  { name: 'id', type: 'integer', nullable: true }, { name: 'title', type: 'string', nullable: true }, { name: 'body', type: 'string', nullable: true }, { name: 'qty', type: 'integer', nullable: true },
] };
const int = (n: number | null): TypedValue => n === null ? { type: 'null', value: null } : { type: 'integer', value: String(n) };
const str = (s: string): TypedValue => ({ type: 'string', value: s });
const words = ['apple', 'banana', 'cherry'];
const vector = (text: string) => { const v = new Array(384).fill(0); v[Math.max(0, words.findIndex(w => text.toLowerCase().includes(w))) + (words.some(w => text.toLowerCase().includes(w)) ? 0 : 10)] = 1; return v; };

test('AI Search index from a table: sync, query, duplicate key, lost access, tenants and permissions', async t => {
  let rows: TypedValue[][] = [];
  const w = await dat100World({ sharingReader: { async *read() { yield rows; } } });
  t.after(() => w.close());
  const ctx = adminContext(A, WS), ana = identityOf(A, 'ana', { workspaceId: WS });
  await w.app.withTenant(A, s => publishPolicy(s, ctx, { policyId: 'ai-table-index-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'semantic-index' }, operations: ['create'] }));
  for (const kind of ['ai-search-endpoint', 'knowledge-chunk']) await w.app.withTenant(A, s => publishPolicy(s, ctx, { policyId: 'ai-table-ana-' + kind, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind }, operations: ['create', 'read', 'write'] }));
  const dataset = await w.app.withTenant(A, async s => {
    await ensureDefaultNamespaces(s, WS, { principal: ana.principal, requestId: 'ai-table' });
    const asset = unwrap(await w.catalog.createAsset(s, ana, { parent: null, kind: 'dataset', name: 'recipes', classification: 'internal' }, 'ai-table-asset', { requestId: 'ai-table' }));
    unwrap(await w.catalog.commitSnapshot(s, ana, { commit: { dataset: asset.ref, expectedSnapshotId: null, newSnapshotId: 'snapshot-recipes', metadataDigest: 'sha256:' + '1'.repeat(64), runId: 'run-recipes', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'commit-recipes', validatedOutputDigest: 'sha256:' + '2'.repeat(64) }, schema, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'binding-recipes', version: 'v1' } }, { requestId: 'ai-table' }));
    await w.catalog.registerTable(s, WS, { catalog: 'workspace', schema: 'default', table: 'recipes', datasetId: asset.ref.id, createdBy: 'ana', now: new Date(), ownershipActor: ana.principal });
    return asset.ref.id;
  });
  const grant = (policyId: string, subject: string, allowed: boolean) => w.app.withTenant(A, s => publishPolicy(s, ctx, { policyId, workspaceId: WS, subject: { kind: 'human', id: subject }, resource: { kind: 'dataset', id: dataset }, operations: allowed ? ['read', 'write'] : ['write'], allowedColumns: ['id', 'title', 'body', 'qty'] }));
  await grant('ai-table-ana', 'ana', true);
  const data = [[int(1), str('Bread'), str('banana bread with walnuts'), int(3)], [int(2), str('Pie'), str('apple pie recipe'), int(5)], [int(3), str('Jam'), str('cherry jam for toast'), int(7)]];
  rows = data;

  const source = createSemanticSource({ policy: w.policy, cursorKey: w.policy.versionKey, tables: createSemanticTables({ catalog: w.catalog, reader: { read: () => (async function* () { yield rows; })() } }) });
  const identities: Record<string, ReturnType<typeof identityOf>> = { ana, bob: identityOf(A, 'bob', { workspaceId: WS }) };
  const worker = { db: w.app, tenantId: A, subject: 'test-worker', identityFor: async (_s: unknown, p: { subjectId: string }) => identities[p.subjectId]!, source, policy: w.policy, cursorKey: w.policy.versionKey, modelDigest: SEMANTIC_MODEL_DIGEST,
    embedder: { async embed(input: { texts: string[]; modelDigest: string }) { return { vectors: input.texts.map(vector), modelDigest: input.modelDigest, truncated: input.texts.map(() => false) }; } } };
  const drain = async () => { while (await processSemanticWork(worker as never)); };
  const table = { kind: 'table', table: 'workspace.default.recipes', primaryKey: 'id', textColumn: 'body', columns: ['title', 'qty'] };
  const create = (body: object, who = 'ana') => w.call('POST', '/v1/semantic-indexes', body, who);

  // Creation validations access and columns without reading rows; Can use / no permission.
  assert.equal((await create({ name: 'nope', sources: [table] }, 'bob')).statusCode >= 400, true);
  assert.equal((await create({ name: 'bad-col', sources: [{ ...table, textColumn: 'missing' }] })).statusCode, 400);
  assert.equal((await create({ name: 'bad-type', sources: [{ ...table, textColumn: 'qty' }] })).statusCode, 400);
  assert.equal((await create({ name: 'no-table', sources: [{ ...table, table: 'workspace.default.ghost' }] })).statusCode, 404);
  // One transaction with the endpoint: a refused endpoint leaves in the orphan index.
  const listed = async () => (await w.call('GET', '/v1/semantic-indexes')).json().items.length;
  const before = await listed();
  assert.equal((await create({ name: 'orphan', endpointId: 'missing-endpoint', sources: [table] })).statusCode, 404);
  assert.equal(await listed(), before, 'no orphan index');
  const endpoint = await w.call('POST', '/v1/ai-search/endpoints', { name: 'recipes-endpoint', endpointType: 'STANDARD' });
  assert.equal(endpoint.statusCode, 201, endpoint.body);
  const made = await create({ name: 'recipes-index', endpointId: endpoint.json().ref.id, sources: [table] });
  assert.equal(made.statusCode, 202, made.body);
  const idx = made.json().ref.id;
  assert.deepEqual((await w.call('GET', `/v1/ai-search/endpoints/${endpoint.json().ref.id}`)).json().indexes.map((x: { ref: { id: string } }) => x.ref.id), [idx]);
  assert.equal(made.json().state, 'queued'); assert.equal(made.json().syncMode, 'triggered'); assert.equal(made.json().lastSyncedAt, null);

  // Triggered sync on creation indexes N rows.
  await drain();
  const synced = (await w.call('GET', `/v1/semantic-indexes/${idx}`)).json();
  assert.equal(synced.state, 'ready'); assert.equal(synced.rowCount, 3); assert.equal(synced.chunkCount, 3); assert.ok(synced.lastSyncedAt);

  // Query returns the right row with key, text, extra columns and score.
  const search = async (query: string, who = 'ana', indexIds = [idx]) => { const r = await w.call('POST', '/v1/semantic-searches', { query, indexIds, limit: 5 }, who); assert.equal(r.statusCode, 202, r.body); await drain(); return (await w.call('GET', `/v1/semantic-searches/${r.json().id}`, undefined, who)).json(); };
  const hit = await search('apple');
  assert.equal(hit.state, 'succeeded');
  assert.equal(hit.results[0]?.table?.key, '2', JSON.stringify(hit)); assert.equal(hit.results[0].text, 'apple pie recipe'); assert.deepEqual(hit.results[0].table.columns, { title: str('Pie'), qty: int(5) }); assert.ok(hit.results[0].score > 0.9);

  // Can use on the index is not access to the table: bob sees nothing until the table is granted.
  await w.app.withTenant(A, s => publishPolicy(s, ctx, { policyId: 'ai-table-bob-index', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'semantic-index', id: idx }, operations: ['read'] }));
  assert.equal((await search('apple', 'bob')).results.length, 0);
  for (const kind of ['catalog', 'schema']) await w.app.withTenant(A, s => publishPolicy(s, ctx, { policyId: 'ai-table-bob-' + kind, workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind }, operations: ['read'] }));
  await grant('ai-table-bob', 'bob', true);
  assert.equal((await search('apple', 'bob')).results[0]?.table.key, '2');
  await grant('ai-table-bob', 'bob', false);
  assert.equal((await search('apple', 'bob')).results.length, 0, 'revoked table access hides rows at once');

  // Another tenant does not see the index.
  assert.equal((await w.call('GET', `/v1/semantic-indexes/${idx}`, undefined, 'ana', {}, B)).statusCode, 404);

  // A table that outgrows the limit after the sync drops its rows from searches without breaking the other indexes.
  const docId = 'banana-notes';
  assert.equal((await w.call('POST', '/v1/tess-documents', { id: docId, title: 'Notes', text: 'banana notes from the pantry', classification: 'internal' })).statusCode, 201);
  const docIndex = await create({ name: 'notes-index', sources: [{ kind: 'document', documentId: docId }] });
  assert.equal(docIndex.statusCode, 202, docIndex.body); await drain();
  rows = Array.from({ length: 1500 }, (_, n) => [int(n), str('T' + n), str('banana ' + n), int(n)]);
  const mixed = await search('banana', 'ana', [idx, docIndex.json().ref.id]);
  assert.equal(mixed.state, 'succeeded'); assert.ok(mixed.results.length >= 1); assert.ok(mixed.results.every((r: { table?: unknown }) => r.table === undefined), 'only the document answers');
  rows = data;

  // Sync now: duplicate and null keys fail with a clear message.
  const syncNow = async () => { const cur = (await w.call('GET', `/v1/semantic-indexes/${idx}`)).json(); const r = await w.call('POST', `/v1/semantic-indexes/${idx}/rebuild`, {}, 'ana', { 'if-match': `"${cur.revision}"` }); assert.equal(r.statusCode, 202, r.body); await drain(); return (await w.call('GET', `/v1/semantic-indexes/${idx}`)).json(); };
  rows = [...data, [int(2), str('Dup'), str('banana split'), int(1)]];
  let failed = await syncNow();
  assert.equal(failed.state, 'failed'); assert.equal(failed.error, 'invalid_key'); assert.match(failed.errorMessage, /not unique: rows 2 and 4/); assert.ok(!failed.errorMessage.includes('Dup'));
  rows = [...data, [int(null), str('Nil'), str('banana split'), int(1)]];
  failed = await syncNow();
  assert.equal(failed.error, 'invalid_key'); assert.match(failed.errorMessage, /null primary key/);
  assert.equal((await w.call('POST', '/v1/semantic-searches', { query: 'apple', indexIds: [idx], limit: 5 })).statusCode, 409, 'a failed index is not read');

  // Limits: more chunks than the worker accepts.
  rows = Array.from({ length: 300 }, (_, n) => [int(n), str('T' + n), str('banana ' + n), int(n)]);
  failed = await syncNow();
  assert.equal(failed.error, 'limit'); assert.match(failed.errorMessage, /at most 256/);

  // Recovery, then lost access: the next sync is FAILED/source_access_denied and the index is not read again.
  rows = data;
  assert.equal((await syncNow()).state, 'ready');
  await grant('ai-table-ana', 'ana', false);
  assert.equal((await search('apple')).results.length, 0, 'queries respect the current access');
  const denied = await syncNow();
  assert.equal(denied.state, 'failed'); assert.equal(denied.error, 'source_access_denied');
  assert.equal((await w.app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM tess.semantic_chunks WHERE tenant_id=$1 AND index_id=$2', [A, idx]))).rows[0]!.n, 0, 'old generation is dropped');
  assert.equal((await w.call('POST', '/v1/semantic-searches', { query: 'apple', indexIds: [idx], limit: 5 })).statusCode, 409);
});
