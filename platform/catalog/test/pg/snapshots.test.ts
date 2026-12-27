// Snapshot commit with compare-and-swap, receipt idempotence, evolutionary schema, publisher failures, competition and
// isolation among tenants.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { CommitReceipt, DatasetVersion } from '@datacube/contracts-ts';
import { Denied, PublishConflict, PublisherUnavailable, createCatalogService, unwrap } from '../../src/index.ts';
import { A, B, WS, buildWorld, col, ctx, digestOf, human, refusalOf, salesSchema, schemaOf, service } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const tenant of [A, B]) await w.rule(tenant, { policyId: 'ana-read-sales', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'amount'] });
});
after(async () => { await w.close(); });

const rows = async (sql: string, values: unknown[] = []) => (await w.testDb.admin.query(sql, values)).rows;
const versions = async (datasetId: string) => (await rows('SELECT version_no, snapshot_id, expected_snapshot_id FROM dados.datasets WHERE tenant_id = $1 AND dataset_id = $2 ORDER BY version_no', [A, datasetId])).map(row => `${row.version_no}:${row.expected_snapshot_id ?? '-'}>${row.snapshot_id}`);
const newDataset = async (name: string, tenant = A) => (await w.asset(tenant, 'dataset', name)).ref.id;
const dsRef = (id: string, tenant = A) => ({ tenantId: tenant, workspaceId: WS, kind: 'dataset', id, version: 'r1' });

test('first commit (base zero) saves v1 version, returns a valid receipt and ups the revision of the asset and index', async () => {
  const id = await newDataset('Primeiro commit');
  const receipt = await w.commit(A, id, { expected: null, next: 's1', key: 'k-first' });
  assert.ok(isValid('CommitReceipt', receipt));
  assert.deepEqual([receipt.runId, receipt.attemptId, receipt.fencingToken, receipt.idempotencyKey, receipt.outputChecksums], ['run-1', 'attempt-1', 1, 'k-first', [digestOf('2')]]);
  assert.deepEqual([receipt.outputs[0]!.resource.version, receipt.outputs[0]!.snapshotId, receipt.outputs[0]!.digest], ['v1', 's1', digestOf('1')]);
  assert.deepEqual(await versions(id), ['1:->s1']);
  assert.equal(w.publisher.current(dsRef(id)), 's1');
  assert.deepEqual(await rows('SELECT revision FROM fundacao.assets WHERE asset_id = $1', [id]), [{ revision: 2 }]);
  assert.deepEqual(await rows('SELECT resource_version FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = $2', [A, id]), [{ resource_version: 'r2' }]);
  assert.deepEqual(await rows('SELECT owner_subject_id, classification, quality FROM dados.datasets WHERE dataset_id = $1', [id]), [{ owner_subject_id: 'admin', classification: 'internal', quality: 'passed' }]);
});

test('BASE ANTIGA = 409 snapshot_conflict: nothing is recorded and the publisher is not even called', async () => {
  const id = await newDataset('Base antiga');
  await w.commit(A, id, { expected: null, next: 's1', key: 'k-1' });
  await w.commit(A, id, { expected: 's1', next: 's2', key: 'k-2' });
  const calls = w.publisher.calls.length;
  // A late writer still thinks the current is s1 (or that there is nothing).
  for (const [expected, next] of [['s1', 's3'], [null, 's3'], ['s9', 's3']] as const) {
    const refusal = await refusalOf(w.commit(A, id, { expected, next, key: `k-late-${expected}` }));
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [409, 'snapshot_conflict', [{ field: 'expectedSnapshotId', reason: 'conflict' }]]);
  }
  assert.deepEqual(await versions(id), ['1:->s1', '2:s1>s2']);
  assert.equal(w.publisher.calls.length, calls);
  assert.equal(w.publisher.current(dsRef(id)), 's2');
  // The identifier of a snapshot already used does not return, nor does it return on the right basis.
  const reused = await refusalOf(w.commit(A, id, { expected: 's2', next: 's1', key: 'k-reuse' }));
  assert.deepEqual([reused.status, reused.code, reused.details[0]?.field], [409, 'snapshot_conflict', 'newSnapshotId']);
  assert.deepEqual(await versions(id), ['1:->s1', '2:s1>s2']);
});

test('the same repeated commit returns the same receipt without new snapshot or new publication', async () => {
  const id = await newDataset('Repetição');
  const first = await w.commit(A, id, { expected: null, next: 's1', key: 'k-same' });
  const calls = w.publisher.calls.length;
  const again = await w.commit(A, id, { expected: null, next: 's1', key: 'k-same' });
  assert.deepEqual(again, first);
  // Also after the tip walk: repetition is not a new commit nor a conflict.
  await w.commit(A, id, { expected: 's1', next: 's2', key: 'k-next' });
  const late = await w.commit(A, id, { expected: null, next: 's1', key: 'k-same' });
  assert.deepEqual(late, first);
  assert.deepEqual(await versions(id), ['1:->s1', '2:s1>s2']);
  assert.equal(w.publisher.calls.length, calls + 1);
  // Reusing a key for a different commit causes an idempotency conflict. A new key for the same snapshot causes a snapshot conflict.
  const other = await refusalOf(w.commit(A, id, { expected: 's2', next: 's3', key: 'k-same' }));
  assert.deepEqual([other.status, other.code], [409, 'idempotency_conflict']);
  const sameSnapshot = await refusalOf(w.commit(A, id, { expected: null, next: 's1', key: 'k-novo' }));
  assert.deepEqual([sameSnapshot.status, sameSnapshot.code], [409, 'snapshot_conflict']);
  assert.deepEqual(await versions(id), ['1:->s1', '2:s1>s2']);
});

test('two simultaneous attempts with the same base: exactly one wins, the other is 409', async () => {
  const id = await newDataset('Corrida');
  await w.commit(A, id, { expected: null, next: 's1', key: 'k-r0' });
  const outcomes = await Promise.allSettled([w.commit(A, id, { expected: 's1', next: 's2a', key: 'k-ra' }), w.commit(A, id, { expected: 's1', next: 's2b', key: 'k-rb' })]);
  assert.deepEqual(outcomes.map(o => o.status).sort(), ['fulfilled', 'rejected']);
  const lost = outcomes.find(o => o.status === 'rejected') as PromiseRejectedResult;
  assert.ok(lost.reason instanceof Refusal && lost.reason.code === 'snapshot_conflict');
  assert.equal((await versions(id)).length, 2);
  // The same key in parallel: one effect, and the two answers are the same receipt.
  const head = (await rows('SELECT snapshot_id FROM dados.datasets WHERE dataset_id = $1 ORDER BY version_no DESC LIMIT 1', [id]))[0].snapshot_id as string;
  const sameKey = await Promise.all([0, 1].map(() => w.commit(A, id, { expected: head, next: 's4', key: 'k-par-2' })));
  assert.deepEqual(sameKey[0], sameKey[1]);
  assert.equal((await versions(id)).length, 3);
});

test('schema: new anulable column passes; remove, rename and change type = 422 and nothing is recorded or published', async () => {
  const id = await newDataset('Schema evolutivo');
  await w.commit(A, id, { expected: null, next: 's1', key: 'k-s1' });
  const calls = w.publisher.calls.length;
  const withNote = schemaOf([...salesSchema.columns, col('note', 'string', true)], 'v2');
  await w.commit(A, id, { expected: 's1', next: 's2', key: 'k-s2', schema: withNote });
  const incompatible = [
    ['remover coluna', schemaOf(withNote.columns.filter(c => c.name !== 'amount'), 'v3')],
    ['renomear coluna', schemaOf(withNote.columns.map(c => (c.name === 'region' ? { ...c, name: 'regiao' } : c)), 'v3')],
    ['mudar tipo', schemaOf(withNote.columns.map(c => (c.name === 'id' ? { ...c, type: 'string' as const } : c)), 'v3')],
    ['coluna nova obrigatória', schemaOf([...withNote.columns, col('flag', 'boolean')], 'v3')],
  ] as const;
  for (const [label, schema] of incompatible) {
    const refusal = await refusalOf(w.commit(A, id, { expected: 's2', next: 's3', key: `k-bad-${label}`, schema }));
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [422, 'capability_unsupported', [{ field: 'schema', reason: 'unsupported' }]], label);
  }
  assert.deepEqual(await versions(id), ['1:->s1', '2:s1>s2']);
  assert.equal(w.publisher.calls.length, calls + 1);
  assert.equal(w.publisher.current(dsRef(id)), 's2');
});

test('publisher failure undoes everything; the retry with the same key resets the commit (including if the physical pointer has already advanced)', async () => {
  const id = await newDataset('Falha física');
  await w.commit(A, id, { expected: null, next: 's1', key: 'k-p1' });
  w.publisher.failNext(new PublisherUnavailable());
  const down = await refusalOf(w.commit(A, id, { expected: 's1', next: 's2', key: 'k-p2' }));
  assert.deepEqual([down.status, down.code], [503, 'dependency_unavailable']);
  assert.deepEqual(await versions(id), ['1:->s1']);
  assert.deepEqual(await rows("SELECT count(*)::int AS n FROM dados.lineage WHERE dataset_id = $1", [id]), [{ n: 1 }]);
  // Unexpected publisher error also turns 503 without leaking the message.
  w.publisher.failNext(new Error('secret: password=hunter2'));
  const odd = await refusalOf(w.commit(A, id, { expected: 's1', next: 's2', key: 'k-p2' }));
  assert.deepEqual([odd.status, JSON.stringify(odd.details)], [503, '[]']);
  // Lost answer: the physical catalog advanced and the database did not. The retry confirms the pointer (dempotent) and records.
  w.publisher.seed(dsRef(id), 's2', digestOf('1'));
  const retry = await w.commit(A, id, { expected: 's1', next: 's2', key: 'k-p2' });
  assert.equal(retry.outputs[0]!.snapshotId, 's2');
  assert.deepEqual(await versions(id), ['1:->s1', '2:s1>s2']);
  // Real divergence (another writer in physics): the publisher's conflict turns 409 and the database does not change.
  w.publisher.seed(dsRef(id), 'externo', digestOf('e'));
  const diverged = await refusalOf(w.commit(A, id, { expected: 's2', next: 's3', key: 'k-p3' }));
  assert.deepEqual([diverged.status, diverged.code], [409, 'snapshot_conflict']);
  assert.deepEqual(await versions(id), ['1:->s1', '2:s1>s2']);
  assert.ok(new PublishConflict('x') instanceof Error);
});

test('publisher who responds to another snapshot or digest is refused (503) and nothing is recorded', async () => {
  const id = await newDataset('Resposta estranha');
  const lying = { publish: async () => ({ snapshotId: 'outro', metadataDigest: digestOf('1'), alreadyPublished: false }) };
    const catalog = createCatalogService({ cursorKey: w.cursorKey, policy: { versionKey: w.policyKey }, publisher: lying });
  const refusal = await refusalOf(w.run(A, s => catalog.commitSnapshot(s, service('svc-writer'), {
    commit: { dataset: dsRef(id), expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestOf('1'), runId: 'run-1', attemptId: 'a-1', fencingToken: 1, idempotencyKey: 'k-lie', validatedOutputDigest: digestOf('2') },
    schema: salesSchema, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'b', version: 'v1' },
  }, ctx)));
  assert.equal(refusal.status, 503);
  assert.deepEqual(await versions(id), []);
  // Without a publisher configured the commit is also 503 (and the rest of the catalog continues to work).
  const bare = createCatalogService({ cursorKey: w.cursorKey, policy: { versionKey: w.policyKey } });
  const missing = await refusalOf(w.run(A, s => bare.commitSnapshot(s, service('svc-writer'), { commit: {}, schema: {}, format: 'iceberg', physicalBinding: {} }, ctx)));
  assert.ok([400, 503].includes(missing.status));
});

test('invalid entry is 400 and the body does not choose scope: dataset of another tenant/workspace is 403, extra fields refused', async () => {
  const id = await newDataset('Entrada');
  const base = {
    commit: { dataset: dsRef(id), expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestOf('1'), runId: 'run-1', attemptId: 'a-1', fencingToken: 1, idempotencyKey: 'k-in', validatedOutputDigest: digestOf('2') },
    schema: salesSchema, format: 'iceberg' as const, physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'b', version: 'v1' },
  };
  const call = (input: unknown, who = service('svc-writer')) => refusalOf(w.run(A, s => w.catalog.commitSnapshot(s, who, input as typeof base, ctx)));
  assert.equal((await call({ ...base, commit: { ...base.commit, fencingToken: 0 } })).status, 400);
  assert.equal((await call({ ...base, commit: { ...base.commit, principal: 'admin' } })).status, 400);
  assert.equal((await call({ ...base, commit: { ...base.commit, newSnapshotId: '' } })).status, 400);
  assert.equal((await call({ ...base, format: 'excel' })).status, 400);
  assert.equal((await call({ ...base, schema: { columns: [], schemaVersion: 'v1' } })).status, 400);
  assert.equal((await call({ ...base, lineage: { transformationDigest: 'x', inputs: [], columns: [] } })).status, 400);
  assert.equal((await call({ ...base, commit: { ...base.commit, dataset: { ...base.commit.dataset, tenantId: B } } })).status, 403);
  assert.equal((await call({ ...base, commit: { ...base.commit, dataset: { ...base.commit.dataset, workspaceId: 'outro' } } })).status, 403);
  assert.equal((await call({ ...base, physicalBinding: { ...base.physicalBinding, tenantId: B } })).status, 403);
  assert.equal((await call({ ...base, commit: { ...base.commit, dataset: { ...base.commit.dataset, kind: 'folder' } } })).status, 400);
  assert.deepEqual(await versions(id), []);
});

test('who cannot write in the dataset receives 404 (as if it did not exist) and denial is on the track', async () => {
  const id = await newDataset('Sem permissão');
  const denied = await w.run(A, s => w.catalog.commitSnapshot(s, service('svc-intruso'), {
    commit: { dataset: dsRef(id), expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestOf('1'), runId: 'run-1', attemptId: 'a-1', fencingToken: 1, idempotencyKey: 'k-x', validatedOutputDigest: digestOf('2') },
    schema: salesSchema, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'b', version: 'v1' },
  }, ctx));
  assert.ok(denied instanceof Denied && denied.refusal.status === 404);
  assert.deepEqual(await versions(id), []);
  assert.equal(w.publisher.current(dsRef(id)), null);
  assert.ok((await rows("SELECT 1 FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = 'svc-intruso' AND decision = 'denied'", [A])).length >= 1);
});

test('Tenant B does not see or commit to the dataset of the tenant A: unknown id in B, invisible version and receipt', async () => {
  const id = await newDataset('Dataset do A');
  await w.commit(A, id, { expected: null, next: 's1', key: 'k-iso' });
  // In B the same id does not exist: 404; and reading the version as well.
  const commit = await refusalOf(w.commit(B, id, { expected: null, next: 's1', key: 'k-iso' }));
  assert.equal(commit.status, 404);
  const read = await refusalOf(w.run(B, s => w.catalog.getDatasetVersion(s, human('ana', B), id, 'v1', ctx)));
  assert.equal(read.status, 404);
  assert.deepEqual(await rows('SELECT count(*)::int AS n FROM dados.datasets WHERE tenant_id = $1', [B]), [{ n: 0 }]);
  assert.equal(w.publisher.current(dsRef(id, B)), null);
});

test('dataset version read: only columns that policy allows; without column allowed is 403', async () => {
  const id = await newDataset('Leitura de colunas');
  await w.commit(A, id, { expected: null, next: 's1', key: 'k-cols' });
  const version = unwrap(await w.run(A, s => w.catalog.getDatasetVersion(s, human('ana'), id, 'v1', ctx))) as DatasetVersion;
  assert.ok(isValid('DatasetVersion', version));
  assert.deepEqual(version.schema.columns.map(c => c.name), ['id', 'amount']);
  assert.deepEqual([version.ref.kind, version.ref.version, version.snapshot.snapshotId, version.snapshot.resource.version, version.producerRun.id, version.format], ['dataset', 'v1', 's1', 'v1', 'run-1', 'iceberg']);
  // The service with the complete list sees everything; those with the resource without columns receive 403; those without rule, 404.
  const full = unwrap(await w.run(A, s => w.catalog.getDatasetVersion(s, service('svc-writer'), id, 'v1', ctx))) as DatasetVersion;
  assert.equal(full.schema.columns.length, 4);
  await w.rule(A, { policyId: 'carol-sem-colunas', subject: { kind: 'human', id: 'carol' }, resource: { kind: 'dataset' }, operations: ['read'] });
  assert.equal((await refusalOf(w.run(A, s => w.catalog.getDatasetVersion(s, human('carol'), id, 'v1', ctx)))).status, 403);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.getDatasetVersion(s, human('bob'), id, 'v1', ctx)))).status, 404);
  for (const label of ['v2', 'v0', 'x']) assert.equal((await refusalOf(w.run(A, s => w.catalog.getDatasetVersion(s, human('ana'), id, label, ctx)))).status, 404, label);
});

test('the repetition only applies if everything that defines the commit is equal: another schema, format, bond, quality or lineage with the same key is 409 idempotency_conflict', async () => {
  const id = await newDataset('Idempotência ampla');
  const base = {
    commit: { dataset: dsRef(id), expectedSnapshotId: null, newSnapshotId: 'wide-1', metadataDigest: digestOf('1'), runId: 'run-1', attemptId: 'a-1', fencingToken: 1, idempotencyKey: 'k-wide', validatedOutputDigest: digestOf('2') },
    schema: salesSchema,
    format: 'iceberg' as const,
    physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'b', version: 'v1' },
  };
  const call = (override: Record<string, unknown> = {}) => w.run(A, s => w.catalog.commitSnapshot(s, service('svc-writer'), { ...base, ...override }, ctx));
  const first = unwrap(await call()) as CommitReceipt;
  const calls = w.publisher.calls.length;
  assert.deepEqual(unwrap(await call()), first);
  const variants: Array<[string, Record<string, unknown>]> = [
    ['schema', { schema: schemaOf([...salesSchema.columns, col('note', 'string', true)], 'v2') }],
    ['formato', { format: 'parquet' }],
    ['vínculo físico', { physicalBinding: { ...base.physicalBinding, id: 'outro' } }],
    ['qualidade', { quality: 'quarantined' }],
    ['linhagem', { lineage: { transformationDigest: digestOf('7'), inputs: [], columns: [] } }],
  ];
  for (const [label, override] of variants) {
    const refusal = await refusalOf(call(override));
    assert.deepEqual([refusal.status, refusal.code], [409, 'idempotency_conflict'], label);
  }
  assert.deepEqual(unwrap(await call()), first);
  assert.deepEqual(await versions(id), ['1:->wide-1']);
  assert.equal(w.publisher.calls.length, calls);
});

test('datasetHeadDetail (confiding consumer): version, SnapshotRef, schema and current snapshot commit instant; no commit, other tenant or excluded = null', async () => {
  const id = await newDataset('Detalhe do head');
  assert.equal(await w.run(A, s => w.catalog.datasetHeadDetail(s, WS, id)), null, 'no commit');
  await w.commit(A, id, { expected: null, next: 's1', key: 'k-h1' });
  await w.commit(A, id, { expected: 's1', next: 's2', key: 'k-h2', digestChar: '3' });
  const head = await w.run(A, s => w.catalog.datasetHeadDetail(s, WS, id));
  assert.ok(head);
  assert.deepEqual([head.versionNo, head.snapshot.snapshotId, head.snapshot.digest, head.snapshot.resource.version], [2, 's2', digestOf('3'), 'v2']);
  assert.deepEqual(head.schema.columns.map(column => column.name), ['id', 'region', 'amount', 'secret']);
  assert.ok(head.committedAt instanceof Date);
  // Another tenant does not see the dataset; folder is not dataset; deleted (tombstone and ledger) some.
  assert.equal(await w.run(B, s => w.catalog.datasetHeadDetail(s, WS, id)), null);
  const folder = (await w.asset(A, 'folder', 'Pasta do head')).ref.id;
  assert.equal(await w.run(A, s => w.catalog.datasetHeadDetail(s, WS, folder)), null);
  unwrap(await w.run(A, s => w.catalog.tombstoneAsset(s, human('admin', A, ['admins']), id, 'user_request', ctx)));
  assert.equal(await w.run(A, s => w.catalog.datasetHeadDetail(s, WS, id)), null);
});
