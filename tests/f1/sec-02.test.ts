// F1-SEC-02 · query and search authorized, in the actual installation, by gateway.
// Accept: the reader sees the allowed rows and columns and the "there is more" only tells what he can see.
// Refusal: no line, column, snippet, id or private count; filter or order on forbidden field does not reveal information bit; late index (item
// already deleted yet indexed) does not leak. Runs in the query and in the actual search of API, not in drive test.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem, shape } from './support/http.ts';
import { Tools, WS2, loadFixture } from './support/world.ts';
import type { Fixture } from './support/world.ts';

let t: Tools;
let f: Fixture;
before(() => { t = Tools.open(); f = loadFixture(); });
after(async () => { await t.close(); });

const ana = () => t.token('ana', f.tenantA);
const rowsOf = (body: { rows: Array<Array<{ value: string }>> }) => body.rows.map(row => row.map(cell => cell.value).join('/'));

test('F1-SEC-02 accepts: the reader sees only the columns (regio, value) and the lines (south, north) that the policy allows', async () => {
  const reply = await t.api.get(`/v1/results/${f.sales.resultId}`, { token: ana() });
  assert.equal(reply.status, 200, reply.raw);
  assert.deepEqual(reply.body.schema.columns.map((column: { name: string }) => column.name), ['regiao', 'valor']);
  assert.deepEqual(rowsOf(reply.body).sort(), ['norte/20', 'norte/21', 'sul/10', 'sul/11']);
  // Nothing from the `margem` column or the leste/oeste lines anywhere in the answer.
  for (const private_ of ['margem', 'leste', 'oeste']) assert.ok(!reply.raw.includes(private_), `the answer does not quote ${private_}`);
  assert.equal(reply.body.page.nextCursor, null, 'the 4 authorized lines fit on the page; the 4 hidden lines do not generate "there is more"');
});

test('F1-SEC-02 refusal: filter and order on forbidden column are indistinguishable column that does not exist (400), and filter on prohibited line reveals nothing', async () => {
  const path = (query: string) => `/v1/results/${f.sales.resultId}?${query}`;
  const forbiddenFilter = assertProblem(await t.api.get(path('filter=margem~gt~0'), { token: ana() }), 400, 'invalid_schema');
  const missingFilter = assertProblem(await t.api.get(path('filter=naoexiste~gt~0'), { token: ana() }), 400, 'invalid_schema');
  assert.deepEqual(shape(forbiddenFilter), shape(missingFilter));
  const forbiddenOrder = assertProblem(await t.api.get(path('order=margem:asc'), { token: ana() }), 400, 'invalid_schema');
  const missingOrder = assertProblem(await t.api.get(path('order=naoexiste:asc'), { token: ana() }), 400, 'invalid_schema');
  assert.deepEqual(shape(forbiddenOrder), shape(missingOrder));
  // Line that the line filter hides: the order filter does not find it, and the answer is equal to a value that never existed.
  const hidden = await t.api.get(path('filter=regiao~eq~leste'), { token: ana() });
  const never = await t.api.get(path('filter=regiao~eq~naoexiste'), { token: ana() });
  assert.equal(hidden.status, 200, hidden.raw);
  assert.deepEqual([hidden.body.rows, hidden.body.page.nextCursor], [[], null]);
  assert.deepEqual([never.body.rows, never.body.page.nextCursor], [[], null]);
  // Sorting by a visible column works and only touches the authorized lines.
  const ordered = await t.api.get(path('order=valor:desc'), { token: ana() });
  assert.deepEqual(rowsOf(ordered.body), ['norte/21', 'norte/20', 'sul/11', 'sul/10']);
});

test('F1-SEC-02 refuses: "there are more pages" only counts lines authorized (never the gross total of 8)', async () => {
  const two = await t.api.get(`/v1/results/${f.sales.resultId}?limit=2`, { token: ana() });
  assert.equal(two.body.rows.length, 2);
  assert.ok(two.body.page.nextCursor, 'There are 2 more lines allowed');
  const four = await t.api.get(`/v1/results/${f.sales.resultId}?limit=4`, { token: ana() });
  assert.equal(four.body.rows.length, 4);
  assert.equal(four.body.page.nextCursor, null, 'the 4 hidden lines do not make the pagination continue');
  for (const reply of [two, four]) assert.ok(!('total' in reply.body) && !('count' in reply.body) && !('totalRows' in reply.body.page), 'no total');
});

test('F1-SEC-02 search: returns only what ana can read (without the secret, the deleted, the other workspace or the tenant B), without total and no line value', async () => {
  const reply = await t.api.get(`/v1/search?q=F1%20${f.round}`, { token: ana() });
  assert.equal(reply.status, 200, reply.raw);
  assert.deepEqual(reply.body.items.map((item: { title: string }) => item.title).sort(), [f.alfa.title, f.sales.title].sort());
  assert.deepEqual(Object.keys(reply.body).sort(), ['items', 'page', 'policyVersion']);
  assert.ok(!('total' in reply.body) && !('count' in reply.body.page));
  for (const hiddenTitle of [f.secret.title, f.excluded.title, f.ws2.title]) assert.ok(!reply.raw.includes(hiddenTitle), `The search does not quote "${hiddenTitle}"`);
  for (const id of [f.secret.id, f.excluded.id, f.ws2.id, f.tenantBSales.id]) assert.ok(!reply.raw.includes(id), `search does not cite id ${id}`);
  for (const item of reply.body.items) assert.equal(item.resource.tenantId, f.tenantA);
  // Tenant B has a dataset with the same title: only it appears for zed.
  const zed = await t.api.get(`/v1/search?q=F1%20${f.round}`, { token: t.token('zed', f.tenantB) });
  assert.deepEqual(zed.body.items.map((item: { resource: { id: string } }) => item.resource.id), [f.tenantBSales.id]);
  // Without any rules, the search is empty (and does not say that there are hidden items).
  const bob = await t.api.get(`/v1/search?q=F1%20${f.round}`, { token: t.token('bob', f.tenantA) });
  assert.deepEqual([bob.body.items, bob.body.page.nextCursor], [[], null]);
  // Workspace 2 sees only the dataset itself (carol has administrator rule there, but does not see the workspace 1).
  const carol = await t.api.get(`/v1/search?q=F1%20${f.round}`, { token: t.token('carol', f.tenantA, WS2) });
  for (const item of carol.body.items) assert.equal(item.resource.workspaceId, WS2);
});

test('F1-SEC-02 search: pagination does not reveal hidden items (cursor only continues if there are more AUTORIZADOS items)', async () => {
  const first = await t.api.get(`/v1/search?q=F1%20${f.round}&limit=1`, { token: ana() });
  assert.equal(first.body.items.length, 1);
  assert.ok(first.body.page.nextCursor, 'there is a second authorized item');
  const second = await t.api.get(`/v1/search?q=F1%20${f.round}&limit=1&cursor=${encodeURIComponent(first.body.page.nextCursor)}`, { token: ana() });
  assert.equal(second.body.items.length, 1);
  assert.equal(second.body.page.nextCursor, null, 'after the second there is nothing authorized, although the index has other items');
  assert.notEqual(first.body.items[0].resource.id, second.body.items[0].resource.id);
});

test('F1-SEC-02 index delayed: item already deleted in the ledger and still indexed does not appear in the search, catalog or result', async () => {
  // Positive control: the DERIVADO index still has the item (the delay is real) and there is a reading rule for ana.
  const indexed = await t.db.admin.query("SELECT count(*)::int AS n FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = $2", [f.tenantA, f.excluded.id]);
  assert.equal(indexed.rows[0]!.n, 1, 'the late index still keeps the deleted item');
  const ledger = await t.db.admin.query("SELECT count(*)::int AS n FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2", [f.tenantA, f.excluded.id]);
  assert.equal(ledger.rows[0]!.n, 1);
  const search = await t.api.get(`/v1/search?q=Excluido`, { token: ana() });
  assert.deepEqual(search.body.items, []);
  assertProblem(await t.api.get(`/v1/results/${f.excluded.resultId}`, { token: ana() }), 404, 'not_found');
  assertProblem(await t.api.get(`/v1/assets/${f.excluded.id}`, { token: ana() }), 404, 'not_found');
});
