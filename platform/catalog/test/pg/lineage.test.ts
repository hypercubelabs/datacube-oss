// Lineage: It is only born from a known commit receipt, unknown reference does not turn edge and reading only shows what the
// reader could read by the datasets themselves.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { CommitReceipt, Lineage, SnapshotRef } from '@datacube/contracts-ts';
import { Denied, unwrap } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, digestOf, human, refusalOf, service } from './world.ts';
import type { World } from './world.ts';

let w: World;
let rawId: string;
let raw: SnapshotRef;
before(async () => {
  w = await buildWorld();
  rawId = (await w.asset(A, 'dataset', 'Bruto')).ref.id;
  raw = (await w.commit(A, rawId, { expected: null, next: 'raw-1', key: 'k-raw' })).outputs[0]!;
});
after(async () => { await w.close(); });

const rows = async (sql: string, values: unknown[] = []) => (await w.testDb.admin.query(sql, values)).rows;
const pairs = [{ input: 'id', output: 'id' }, { input: 'amount', output: 'amount' }];
const lineageOf = (inputs: SnapshotRef[], columns = pairs) => ({ transformationDigest: digestOf('7'), inputs, columns });
const read = async (id: string, who = service('svc-writer'), tenant = A) => unwrap(await w.run(tenant, s => w.catalog.getLineage(s, who, id, ctx))) as Lineage;
const derived = async (name: string, lineage: unknown, key = `k-${name}`) => {
  const id = (await w.asset(A, 'dataset', name)).ref.id;
  const receipt = await w.commit(A, id, { expected: null, next: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-1`, key, lineage });
  return { id, receipt };
};

test('unknown reference NOT turn edge: missing dataset, wrong digest, wrong version, other tenant and the output itself', async () => {
  const unknown: SnapshotRef = { resource: { ...raw.resource, id: 'dataset-fantasma' }, snapshotId: 'raw-1', digest: raw.digest };
  const wrongDigest: SnapshotRef = { ...raw, digest: digestOf('9') };
  const wrongVersion: SnapshotRef = { ...raw, resource: { ...raw.resource, version: 'v9' } };
  const otherSnapshot: SnapshotRef = { ...raw, snapshotId: 'raw-inexistente' };
  const otherTenant: SnapshotRef = { ...raw, resource: { ...raw.resource, tenantId: B } };
  const { receipt } = await derived('Derivado parcial', lineageOf([raw, unknown, wrongDigest, wrongVersion, otherSnapshot, otherTenant, raw], [...pairs, { input: 'fantasma', output: 'id' }, { input: 'id', output: 'fantasma' }]));
  const lineage = await read(receipt.lineageEventId);
  assert.ok(isValid('Lineage', lineage));
  assert.deepEqual(lineage.inputs, [raw]);
  assert.deepEqual(lineage.columns, pairs);
  assert.equal(lineage.completeness, 'partial');
  assert.deepEqual(lineage.outputs, receipt.outputs);
  assert.deepEqual([lineage.run.id, lineage.attemptId, lineage.ref.kind, lineage.transformationDigest], ['run-1', 'attempt-1', 'lineage', digestOf('7')]);
  // The database only has the known edge.
  const stored = await rows('SELECT inputs, completeness FROM dados.lineage WHERE lineage_id = $1', [receipt.lineageEventId]);
  assert.equal(stored[0].inputs.length, 1);
});

test('the output itself is never input; all known entries = complete; no entries = unknown', async () => {
  const id = (await w.asset(A, 'dataset', 'Auto-referência')).ref.id;
  const selfRef: SnapshotRef = { resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'v1' }, snapshotId: 'self-1', digest: digestOf('1') };
  const self = await w.commit(A, id, { expected: null, next: 'self-1', key: 'k-self', lineage: lineageOf([selfRef, raw]) });
  assert.deepEqual((await read(self.lineageEventId)).inputs, [raw]);
  const complete = await derived('Derivado completo', lineageOf([raw]));
  assert.equal((await read(complete.receipt.lineageEventId)).completeness, 'complete');
  const none = await derived('Derivado sem linhagem', undefined);
  const noLineage = await read(none.receipt.lineageEventId);
  assert.deepEqual([noLineage.completeness, noLineage.inputs, noLineage.columns], ['unknown', [], []]);
  const empty = await derived('Derivado vazio', lineageOf([], []));
  assert.equal((await read(empty.receipt.lineageEventId)).completeness, 'unknown');
});

test('Malformed lineage entry is 400 and commit does not happen', async () => {
  const id = (await w.asset(A, 'dataset', 'Linhagem ruim')).ref.id;
  const before = (await rows('SELECT count(*)::int AS n FROM dados.datasets'))[0].n;
  const bad: unknown[] = [
    { ...lineageOf([raw]), transformationDigest: 'x' },
    { ...lineageOf([raw]), inputs: 'raw' },
    { ...lineageOf([raw]), inputs: [{ snapshotId: 'x' }] },
    { ...lineageOf([raw]), columns: [{ input: 'id' }] },
    { ...lineageOf([raw]), columns: [{ input: 'id', output: 'id', extra: 1 }] },
    { ...lineageOf([raw]), inputs: Array.from({ length: 201 }, () => raw) },
    'texto',
  ];
  for (const lineage of bad) assert.equal((await refusalOf(w.commit(A, id, { expected: null, next: 'x-1', key: `k-bad-${Math.random()}`, lineage }))).status, 400, JSON.stringify(lineage).slice(0, 60));
  assert.equal((await rows('SELECT count(*)::int AS n FROM dados.datasets'))[0].n, before);
});

test('recordLineage only accepts known commit receipt; unknown responds 404 and nothing is created', async () => {
  const { receipt } = await derived('Observado depois', undefined);
  const before = (await rows('SELECT count(*)::int AS n FROM dados.lineage'))[0].n;
  for (const receiptId of ['recibo-inventado', raw.snapshotId, receipt.lineageEventId]) {
    const refusal = await refusalOf(w.run(A, s => w.catalog.recordLineage(s, service('svc-writer'), { receiptId, lineage: lineageOf([raw]) }, ctx)));
    assert.deepEqual([refusal.status, refusal.code], [404, 'not_found'], receiptId);
  }
  assert.equal((await rows('SELECT count(*)::int AS n FROM dados.lineage'))[0].n, before);
  // The receipt from another tenant is also unknown.
  const foreign = await refusalOf(w.run(B, s => w.catalog.recordLineage(s, service('svc-writer', B), { receiptId: receipt.id, lineage: lineageOf([raw]) }, ctx)));
  assert.equal(foreign.status, 404);
  // With the known receipt, a new observation is born, with known edges.
  const recorded = unwrap(await w.run(A, s => w.catalog.recordLineage(s, service('svc-writer'), { receiptId: receipt.id, lineage: lineageOf([raw, { ...raw, snapshotId: 'sumiu' }]) }, ctx))) as Lineage;
  assert.ok(isValid('Lineage', recorded));
  assert.deepEqual([recorded.inputs, recorded.completeness, recorded.outputs], [[raw], 'partial', receipt.outputs]);
  assert.notEqual(recorded.ref.id, receipt.lineageEventId);
  assert.equal((await rows('SELECT count(*)::int AS n FROM dados.lineage'))[0].n, before + 1);
  // No written permission in the dataset of the receipt: 404, as if it did not exist.
  const denied = await w.run(A, s => w.catalog.recordLineage(s, human('ana'), { receiptId: receipt.id, lineage: lineageOf([raw]) }, ctx));
  assert.ok(denied instanceof Denied && denied.refusal.status === 404);
});

test('reading: the reader only sees entries and columns that his policy allows; the rest disappears and the lineage ceases to be complete', async () => {
  const { receipt } = await derived('Derivado lido', lineageOf([raw]));
  const id = receipt.outputs[0]!.resource.id;
  // ana reads the derivative (columns id, mount) but not the raw: the input disappears, the columns also.
  await w.rule(A, { policyId: 'ana-derivados', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id }, operations: ['read'], allowedColumns: ['id', 'amount'] });
  const redacted = await read(receipt.lineageEventId, human('ana'));
  assert.deepEqual([redacted.inputs, redacted.columns, redacted.completeness], [[], [], 'partial']);
  assert.deepEqual(redacted.outputs, receipt.outputs);
  // With gross reading (only id) appears the input and only the pair of columns allowed on both sides.
  await w.rule(A, { policyId: 'ana-bruto', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id: rawId }, operations: ['read'], allowedColumns: ['id'] });
  const partial = await read(receipt.lineageEventId, human('ana'));
  assert.deepEqual([partial.inputs, partial.columns, partial.completeness], [[raw], [{ input: 'id', output: 'id' }], 'partial']);
  // Those who read everything see everything and the lineage continues to complete.
  const full = await read(receipt.lineageEventId);
  assert.deepEqual([full.inputs, full.columns, full.completeness], [[raw], pairs, 'complete']);
  // Permission to resort without any column does not count as reading; without permission in derivative, 404.
  await w.rule(A, { policyId: 'carol-sem-colunas', subject: { kind: 'human', id: 'carol' }, resource: { kind: 'dataset', id }, operations: ['read'] });
  assert.equal((await refusalOf(w.run(A, s => w.catalog.getLineage(s, human('carol'), receipt.lineageEventId, ctx)))).status, 404);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.getLineage(s, human('bob'), receipt.lineageEventId, ctx)))).status, 404);
});

test('tenant B does not read the strain of tenant A by id; nonexistent id responds equal', async () => {
  const { receipt } = await derived('Linhagem do A', lineageOf([raw]));
  const byId = await refusalOf(w.run(B, s => w.catalog.getLineage(s, service('svc-writer', B), receipt.lineageEventId, ctx)));
  const missing = await refusalOf(w.run(B, s => w.catalog.getLineage(s, service('svc-writer', B), 'nao-existe', ctx)));
  assert.deepEqual([byId.status, byId.code, byId.details], [missing.status, missing.code, missing.details]);
  assert.equal(byId.status, 404);
});

test('the repeat commit receipt always points to the same lineage (no duplicate observation)', async () => {
  const { id, receipt } = await derived('Repetido', lineageOf([raw]), 'k-rep');
  const again: CommitReceipt = await w.commit(A, id, { expected: null, next: 'repetido-1', key: 'k-rep', lineage: lineageOf([raw]) });
  assert.deepEqual(again, receipt);
  assert.deepEqual(await rows('SELECT count(*)::int AS n FROM dados.lineage WHERE dataset_id = $1', [id]), [{ n: 1 }]);
});
