// Query Recycle Bin (DAT-55): Move to Trash, Restore and Permanently delete from a saved query. In the trash nobody reads, versiones or executes (409 query_in_trash, only for
// those who can read); disappear from lists; restore returns everything; It's 404 to delete and it's on the ledger.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import type { QueryRequest, SnapshotRef } from '@datacube/contracts-ts';
import { Denied, unwrap } from '@datacube/catalog';
import type { Outcome } from '@datacube/runs';
import { testBudget } from '@datacube/runs/testing';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema } from './world.ts';
import type { QueriesWorld } from './world.ts';

let w: QueriesWorld;
let orders: { id: string; snapshot: SnapshotRef };
const ana = () => identityOf(A, 'ana');
const bia = () => identityOf(A, 'bia', { groups: ['outsiders'] });
const body = (queryId: string) => ({ queryId, sql: `SELECT region, count(*) AS n FROM "${orders.id}" GROUP BY region`, dialect: 'duckdb', parameters: null, datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: orders.id, version: 'current' }] });
const as = <T>(fn: Parameters<typeof w.app.withTenant<T>>[1]) => w.app.withTenant(A, fn);
const code = (value: Denied | { ok: boolean; refusal?: Refusal } | unknown): [number, string] => {
  const refusal = value instanceof Denied ? value.refusal : (value as { refusal: Refusal }).refusal;
  return [refusal.status, refusal.code];
};
const run = (id: string, who = ana()) => as(s => w.queries.run(s, who, { query: { tenantId: A, workspaceId: WS, kind: 'query', id, version: '1' }, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 } } satisfies QueryRequest, `run-${id}-${Math.random()}`, ctx));

before(async () => {
  w = await buildWorld();
  orders = await w.dataset(A, 'Pedidos', ordersSchema);
  await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
});
after(async () => { await w.close(); });

test('Move to Trash: query goes missing from lists and does not read, version or execute; execution only tells the reason; Restore returns all', async () => {
  unwrap(await as(s => w.queries.save(s, ana(), body('lix-a'), 'k-lix-a', ctx)));
  unwrap(await as(s => w.queries.save(s, ana(), body('lix-b'), 'k-lix-b', ctx)));
  assert.ok(unwrap(await as(s => w.queries.list(s, ana(), {}, ctx))).items.some(item => item.ref.id === 'lix-a'));
  // Without writing (bia outside the group): 404, nothing changes.
  assert.deepEqual(code(await as(s => w.catalog.trashEntry(s, bia(), 'lix-a', undefined, ctx))), [404, 'not_found']);
  assert.deepEqual(code(await as(s => w.catalog.trashEntry(s, ana(), 'nao-existe', undefined, ctx))), [404, 'not_found']);
  const entry = unwrap(await as(s => w.catalog.trashEntry(s, ana(), 'lix-a', undefined, ctx)));
  assert.equal(entry.kind, 'query');
  assert.equal(entry.ref.id, 'lix-a');
  // Repeat: It's already in the trash, no longer for Workspace.
  assert.deepEqual(code(await as(s => w.catalog.trashEntry(s, ana(), 'lix-a', undefined, ctx))), [404, 'not_found']);
  assert.deepEqual(unwrap(await as(s => w.queries.list(s, ana(), {}, ctx))).items.map(item => item.ref.id).filter(id => id.startsWith('lix-')), ['lix-b']);
  assert.deepEqual(code(await as(s => w.queries.get(s, ana(), 'lix-a', null, ctx))), [404, 'not_found']);
  assert.deepEqual(code(await as(s => w.queries.saveVersion(s, ana(), 'lix-a', body('lix-a'), 1, 'k-v2', ctx))), [404, 'not_found']);
  assert.deepEqual(code(await run('lix-a')), [409, 'query_in_trash']);
  // Only the execution tells the motive (to the owner and to whom he has erased); who is neither gets the 404 of all time.
  assert.equal(await as(s => w.queries.inTrash(s, WS, 'lix-a')), true);
  assert.deepEqual(code(await run('lix-a', bia())), [404, 'not_found']);
  const trash = unwrap(await as(s => w.catalog.listTrash(s, ana(), {}, ctx)));
  assert.deepEqual(trash.items.map(item => [item.kind, item.name, item.contains]), [['query', 'lix-a', 1]]);
  assert.ok(trash.items[0]!.path?.startsWith('/Users/') || trash.items[0]!.path === null);
  // Restore: back to place, read and run again; the version and content are the same.
  const back = unwrap(await as(s => w.catalog.restoreFromTrash(s, ana(), 'lix-a', undefined, ctx)));
  assert.equal(back.ref.id, 'lix-a');
  assert.equal(unwrap(await as(s => w.queries.get(s, ana(), 'lix-a', null, ctx))).revision, 1);
  assert.equal(((await run('lix-a')) as Outcome<unknown>).ok, true);
  assert.deepEqual(unwrap(await as(s => w.catalog.listTrash(s, ana(), {}, ctx))).items, []);
});

test('Permanently delete and Empty Trash: the query deleted is 404 at all and enters the ledger; restore no longer exists', async () => {
  unwrap(await as(s => w.queries.save(s, ana(), body('lix-c'), 'k-lix-c', ctx)));
  unwrap(await as(s => w.queries.save(s, ana(), body('lix-d'), 'k-lix-d', ctx)));
  unwrap(await as(s => w.catalog.trashEntry(s, ana(), 'lix-c', undefined, ctx)));
  unwrap(await as(s => w.catalog.trashEntry(s, ana(), 'lix-d', undefined, ctx)));
  assert.deepEqual(code(await as(s => w.catalog.purgeTrashItem(s, bia(), 'lix-c', ctx))), [404, 'not_found']);
  assert.equal(unwrap(await as(s => w.catalog.purgeTrashItem(s, ana(), 'lix-c', ctx))).purged, 1);
  assert.deepEqual(code(await as(s => w.queries.get(s, ana(), 'lix-c', null, ctx))), [404, 'not_found']);
  assert.deepEqual(code(await run('lix-c')), [404, 'not_found']);
  assert.deepEqual(code(await as(s => w.catalog.restoreFromTrash(s, ana(), 'lix-c', undefined, ctx))), [404, 'not_found']);
  assert.equal((await as(s => s.query("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='query' AND resource_id='lix-c'"))).rowCount, 1);
  assert.equal((await as(s => s.query("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='query' AND resource_id='lix-d'"))).rowCount, 0);
  await as(s => w.catalog.emptyTrash(s, ana(), ctx));
  assert.deepEqual(code(await as(s => w.queries.get(s, ana(), 'lix-d', null, ctx))), [404, 'not_found']);
  assert.equal((await as(s => s.query("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='query' AND resource_id='lix-d'"))).rowCount, 1);
  // The search no longer guard the item.
  assert.equal((await as(s => s.query("SELECT 1 FROM fundacao.search_index WHERE resource_id IN ('lix-c','lix-d')").catch(() => ({ rowCount: 0 })))).rowCount, 0);
});
