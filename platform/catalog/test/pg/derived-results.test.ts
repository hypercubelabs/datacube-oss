// Result derived from an SQL query over multiple entries (DAT-39): the access of each entry is recorded in the commit; only those who requested the run read; policy revoked
// or narrowed after = 403 policy_revoked; calculated column exits whole (the server has already filtered the entries before the engine); another tenant does not see.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { currentPolicyVersion } from '@datacube/policy';
import { isValid } from '@datacube/contracts-ts';
import type { ResultPage, SnapshotRef, TypedValue } from '@datacube/contracts-ts';
import { signCursor } from '@datacube/search';
import { registerRowFilter, unwrap } from '../../src/index.ts';
import type { ReadResultQuery } from '../../src/index.ts';
import { A, B, WS, buildWorld, col, ctx, dec, digestOf, human, int, principal, refusalOf, schemaOf, str } from './world.ts';
import type { World } from './world.ts';

let w: World;
let orders: SnapshotRef;
let customers: SnapshotRef;
const installer = principal('system-installer', A, 'service');
const resultSchema = schemaOf([col('region', 'string'), col('n', 'integer'), col('total', 'decimal', true, { precision: 38, scale: 2 })]);
const customerSchema = schemaOf([col('id', 'integer'), col('region', 'string')]);
const rows = (count: number): TypedValue[][] => Array.from({ length: count }, (_, i) => [str(`r${String(i).padStart(2, '0')}`), int(i), dec(`${i}.50`)]);
const policyNow = (tenant = A) => w.run(tenant, s => currentPolicyVersion(s, WS, w.policyKey));
const run = (id = 'run-q1') => ({ tenantId: A, workspaceId: WS, kind: 'run', id, version: '1' });

async function store(who: string, resultId: string, extra: { sources?: SnapshotRef[]; policyVersion?: string; rows?: TypedValue[][] } = {}) {
  return w.run(A, s => w.catalog.storeDerivedResult(s, human(who), { resultId, run: run(resultId), sources: extra.sources ?? [orders, customers], schema: resultSchema, rows: extra.rows ?? rows(5), policyVersion: extra.policyVersion ?? 'x' }, ctx));
}
const read = async (who: string, id: string, query: ReadResultQuery = {}, tenant = A): Promise<ResultPage> => {
  const page = unwrap(await w.run(tenant, s => w.catalog.readResult(s, human(who, tenant), id, query, ctx))) as ResultPage;
  assert.ok(isValid('ResultPage', page));
  return page;
};
const refused = (who: string, id: string, query: ReadResultQuery = {}, tenant = A) => refusalOf(w.run(tenant, s => w.catalog.readResult(s, human(who, tenant), id, query, ctx)));

before(async () => {
  w = await buildWorld();
  const ordersId = (await w.asset(A, 'dataset', 'Pedidos')).ref.id;
  const customersId = (await w.asset(A, 'dataset', 'Clientes')).ref.id;
  orders = (await w.commit(A, ordersId, { expected: null, next: 'ord-1', key: 'k-ord' })).outputs[0]!;
  customers = (await w.commit(A, customersId, { expected: null, next: 'cli-1', key: 'k-cli', schema: customerSchema, run: 'run-2' })).outputs[0]!;
  const brOnly = (await w.run(A, s => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'region', operator: 'in', values: [str('BR')] }))).digest;
  const allow = (subject: string, dataset: string, columns: string[], digest: string | null = null) =>
    w.rule(A, { policyId: `r-${subject}-${dataset}`, subject: { kind: 'human', id: subject }, resource: { kind: 'dataset', id: dataset }, operations: ['read'], allowedColumns: columns, rowFilterDigest: digest });
  await allow('ana', ordersId, ['id', 'region', 'amount'], brOnly);
  await allow('ana', customersId, ['id', 'region']);
  await allow('bia', ordersId, ['id', 'region', 'amount'], brOnly);
  await allow('bia', customersId, ['id', 'region']);
  await allow('carl', ordersId, ['id', 'region', 'amount'], brOnly);
  await allow('dora', ordersId, ['id', 'region', 'amount'], brOnly);
  await allow('dora', customersId, ['id', 'region']);
  // Service that can read the two datasets, but without the "region" column of requests: the intersection with Ana (delegation) is less than the access recorded in the commit.
  const narrow = (dataset: string, columns: string[]) => w.rule(A, { policyId: `svc-estreito-${dataset}`, subject: { kind: 'service', id: 'svc-estreito' }, resource: { kind: 'dataset', id: dataset }, operations: ['read'], allowedColumns: columns, rowFilterDigest: null });
  await narrow(ordersId, ['id', 'amount']);
  await narrow(customersId, ['id', 'region']);
});
after(async () => { await w.close(); });

test('the derivative result keeps access to each entry and is only read by those who requested the run', async () => {
  const stored = unwrap(await store('ana', 'run-ok', { policyVersion: await policyNow() })) as { resultId: string };
  assert.equal(stored.resultId, 'run-ok');
  const page = await read('ana', 'run-ok');
  // Calculated column has no policy of its own: all exits. The line filter and input columns have already been valid before the engine.
  assert.deepEqual(page.schema.columns.map(column => column.name), ['region', 'n', 'total']);
  assert.equal(page.rows.length, 5);
  assert.equal(page.run.id, 'run-ok');
  assert.equal(page.snapshot.snapshotId, 'ord-1');
  // Another subject with the same permission in the entries does NOT read the result of others (responsive as nonexistent).
  assert.equal((await refused('bia', 'run-ok')).status, 404);
  // Anyone who doesn't read one of the entries can't even record a result with it.
  assert.equal((await refusalOf(store('carl', 'run-carl', { policyVersion: await policyNow() }))).status, 404);
});

test('filter, order and pagination are valid on the calculated columns, and the cursor is attached to the result', async () => {
  unwrap(await store('ana', 'run-page', { policyVersion: await policyNow(), rows: rows(7) }));
  const first = await read('ana', 'run-page', { limit: 3, order: 'n:desc' });
  assert.deepEqual(first.rows.map(row => row[1]!.value), ['6', '5', '4']);
  assert.ok(first.page.nextCursor);
  const second = await read('ana', 'run-page', { limit: 3, order: 'n:desc', cursor: first.page.nextCursor! });
  assert.deepEqual(second.rows.map(row => row[1]!.value), ['3', '2', '1']);
  const filtered = await read('ana', 'run-page', { filter: ['n~gte~5'] });
  assert.deepEqual(filtered.rows.map(row => row[1]!.value), ['5', '6']);
  // Column that the result has not responded equal to prohibited.
  assert.equal((await refused('ana', 'run-page', { filter: ['segredo~eq~x'] })).status, 400);
  // The cursor emitted for one result is not good for another.
  unwrap(await store('ana', 'run-page-2', { policyVersion: await policyNow(), rows: rows(7) }));
  assert.equal((await refused('ana', 'run-page-2', { limit: 3, order: 'n:desc', cursor: first.page.nextCursor! })).status, 400);
  // Cursor forged with another key as well.
  assert.equal((await refused('ana', 'run-page', { cursor: signCursor(Buffer.alloc(32, 1), 'result-cursor', { u: 'result', t: A, w: WS, s: 'ana', d: null, p: 'x', f: 'x', o: 'x', k: 'x', r: 'run-page' }, 0, Date.now() + 60_000) })).status, 400);
});

test('post commit policy: result turns 403 policy_revoked (turn again)', async () => {
  unwrap(await store('ana', 'run-late', { policyVersion: await policyNow() }));
  assert.equal((await read('ana', 'run-late')).rows.length, 5);
  await w.rule(A, { policyId: 'r-qualquer', subject: { kind: 'human', id: 'zed' }, resource: { kind: 'folder' }, operations: ['read'], allowedColumns: [] });
  const denied = await refused('ana', 'run-late');
  assert.deepEqual([denied.status, denied.code], [403, 'policy_revoked']);
});

test('narrowed entry after (less columns) or with other line filter: 403 policy_revoked', async () => {
  const before = await policyNow();
  unwrap(await store('dora', 'run-narrow', { policyVersion: before }));
  // New version of Dora's rule without the region column that was valid in the commit: the policy changed its version and access decreased.
  const ordersId = orders.resource.id;
  await w.rule(A, { policyId: 'r-dora-' + ordersId, subject: { kind: 'human', id: 'dora' }, resource: { kind: 'dataset', id: ordersId }, operations: ['read'], allowedColumns: ['id', 'amount'], rowFilterDigest: null });
  const denied = await refused('dora', 'run-narrow');
  assert.deepEqual([denied.status, denied.code], [403, 'policy_revoked']);
});

test('if the policy has changed between admission and commit, the result is not even recorded', async () => {
  const stale = await policyNow();
  await w.rule(A, { policyId: 'r-zed-2', subject: { kind: 'human', id: 'zed' }, resource: { kind: 'folder' }, operations: ['read'], allowedColumns: [] });
  const denied = await refusalOf(store('bia', 'run-stale', { policyVersion: stale }));
  assert.deepEqual([denied.status, denied.code], [403, 'policy_revoked']);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.readResult(s, human('bia'), 'run-stale', {}, ctx)))).status, 404);
});

test('other tenant, result expired and entry out of scope', async () => {
  const policy = await policyNow();
  unwrap(await store('bia', 'run-scope', { policyVersion: policy }));
  assert.equal((await refused('bia', 'run-scope', {}, B)).status, 404);
  const foreign: SnapshotRef = { ...orders, resource: { ...orders.resource, tenantId: B } };
  await assert.rejects(store('bia', 'run-foreign', { sources: [foreign], policyVersion: policy }), /invalid|entrada|sources/i);
  const unknown: SnapshotRef = { ...orders, snapshotId: 'inexistente', digest: digestOf('9') };
  assert.equal((await refusalOf(store('bia', 'run-unknown', { sources: [unknown], policyVersion: policy }))).status, 404);
  w.clock.current = new Date(w.clock.current.getTime() + 3 * 3600_000);
  assert.equal((await refused('bia', 'run-scope')).status, 404);
});

test('delegate service with less access than the original Main does not read the result, even without changing the policy version', async () => {
  const policy = await policyNow();
  unwrap(await store('ana', 'run-delegate', { policyVersion: policy }));
  assert.equal((await read('ana', 'run-delegate')).rows.length, 5);
  const delegated = { ...human('ana'), delegate: { subjectId: 'svc-estreito', groups: [] } };
  const denied = await refusalOf(w.run(A, s => w.catalog.readResult(s, delegated, 'run-delegate', {}, ctx)));
  assert.deepEqual([denied.status, denied.code], [403, 'policy_revoked']);
  assert.equal(await policyNow(), policy);
});

test('NUL text is refused with clean error (400) before database, and nothing is saved', async () => {
  const nul = String.fromCharCode(0);
  const policy = await policyNow();
  for (const text of [`a${nul}b`, nul]) {
    const rowsWithNul = [[str(text), int(1), dec('1.50')]];
    assert.equal((await refusalOf(store('ana', 'run-nul', { policyVersion: policy, rows: rowsWithNul }))).status, 400);
  }
  assert.equal((await w.run(A, s => s.query("SELECT count(*)::int AS n FROM dados.results WHERE result_id = 'run-nul'"))).rows[0]!.n, 0);
  // Text without NUL (including accentuated) continues to be valid.
  unwrap(await store('ana', 'run-sem-nul', { policyVersion: policy, rows: [[str('ação'), int(1), dec('1.50')]] }));
  assert.equal((await read('ana', 'run-sem-nul')).rows[0]![0]!.value, 'ação');
});
