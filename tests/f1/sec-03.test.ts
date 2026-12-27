// F1-SEC-03 · cursor, cache and page reading attached to subject, policy, filter and order; revocation during reading cuts the next page.
// Accepts: the same subject, the same consultation and the same policy continue from where they left off.
// Refusal: cursor of another subject, other filtro/ordem, adulterated or changed policy; it revoked in the middle and repeated the cursor issued
// before: no new line (in API) and no new access to object storage (in reader per page, with track readings counted).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { lastCharVariants } from '../../platform/identity/src/testing.ts';
import { Denied } from '../../platform/catalog/src/index.ts';
import type { LogicalSchema, TypedValue } from '../../platform/contracts-ts/src/generated/types.ts';
import { resultFormat, resultKey } from '../../platform/storage/src/index.ts';
import type { ResultHeader } from '../../platform/storage/src/index.ts';
import { skipReason } from './support/config.ts';
import { assertProblem, shape } from './support/http.ts';
import { Tools, WS1, identityOf, principalOf, salesRows, salesSchema, typedRow } from './support/world.ts';

let t: Tools;
before(() => { t = Tools.open(); });
after(async () => { await t.close(); });

const rowsOf = (body: { rows: Array<Array<{ value: string }>> }) => body.rows.map(row => row.map(cell => cell.value).join('/'));

test('F1-SEC-03 accepts: the same subject, the same consultation and the same policy continue by the cursor, without repeating or skipping lines', async () => {
  const mine = await t.mini('sec03-cursor');
  const token = mine.token(mine.reader);
  const path = (query: string) => `/v1/results/${mine.dataset.resultId}?${query}`;
  // The reader of the small world sees the 8 lines (without line filter): two pages of 4.
  const first = await t.api.get(path('limit=4'), { token });
  assert.equal(first.status, 200, first.raw);
  assert.equal(first.body.rows.length, 4);
  const cursor = first.body.page.nextCursor as string;
  assert.ok(cursor);
  const second = await t.api.get(path(`limit=4&cursor=${encodeURIComponent(cursor)}`), { token });
  assert.equal(second.status, 200, second.raw);
  assert.equal(second.body.rows.length, 4);
  assert.equal([...new Set([...rowsOf(first.body), ...rowsOf(second.body)])].length, 8, 'no repeated or skipped line');
  assert.equal(second.body.page.nextCursor, null);
  // The cursor can be repeated: the same page returns.
  assert.deepEqual(rowsOf((await t.api.get(path(`limit=4&cursor=${encodeURIComponent(cursor)}`), { token })).body), rowsOf(second.body));
});

test('F1-SEC-03 refusal: cursor of another subject, other filter or order, or tampered with is 400 equal, without any line', async () => {
  const mine = await t.mini('sec03-recusas');
  // A second person with the same permission: the first cursor does not serve it.
  await t.grant(mine.tenant, WS1, 'ruth', 'human', ['readers']);
  const token = mine.token(mine.reader);
  const base = `/v1/results/${mine.dataset.resultId}`;
  const issued = await t.api.get(`${base}?limit=1`, { token });
  const cursor = issued.body.page.nextCursor as string;
  assert.ok(cursor);
  const attempts: Array<[string, Awaited<ReturnType<typeof t.api.get>>]> = [
    ['outro sujeito', await t.api.get(`${base}?limit=1&cursor=${encodeURIComponent(cursor)}`, { token: mine.token('ruth') })],
    ['outro filtro', await t.api.get(`${base}?limit=1&filter=${encodeURIComponent('regiao~eq~sul')}&cursor=${encodeURIComponent(cursor)}`, { token })],
    ['outra ordem', await t.api.get(`${base}?limit=1&order=valor:desc&cursor=${encodeURIComponent(cursor)}`, { token })],
    ['sem ponto', await t.api.get(`${base}?limit=1&cursor=${encodeURIComponent(cursor.replace('.', ''))}`, { token })],
    ['lixo', await t.api.get(`${base}?limit=1&cursor=AAAA.BBBB`, { token })],
  ];
  // Content and signature adaptations: the last character of each segment exchanged.
  for (const variant of [...lastCharVariants(cursor, 0).slice(0, 3), ...lastCharVariants(cursor, 1).slice(0, 3)]) attempts.push(['adulterado', await t.api.get(`${base}?limit=1&cursor=${encodeURIComponent(variant)}`, { token })]);
  const shapes = new Set<string>();
  for (const [what, reply] of attempts) {
    const problem = assertProblem(reply, 400, 'invalid_schema');
    assert.ok(!('rows' in reply.body) && !reply.raw.includes('regiao'), `${what}: no lines in refusal`);
    // Only the cursor's motive can vary (invalid x expired); the format is one.
    shapes.add(JSON.stringify(Object.keys(problem).sort()));
  }
  assert.equal(shapes.size, 1);
});

test('F1-SEC-03 refuses: changed policy, the cursor issued before ceases to hold (and the result recorded under the old policy as well)', async () => {
  const mine = await t.mini('sec03-politica');
  const token = mine.token(mine.reader);
  const base = `/v1/results/${mine.dataset.resultId}`;
  const issued = await t.api.get(`${base}?limit=2`, { token });
  const cursor = issued.body.page.nextCursor as string;
  assert.ok(cursor);
  // Some rule of workspace (from another dataset) changes the version of the policy.
  await t.rule(mine.tenant, WS1, { policyId: 'outra-regra', subject: { kind: 'human', id: 'rob' }, resource: { kind: 'dataset', id: mine.dataset.id }, operations: ['read'], allowedColumns: ['regiao'] });
  const next = await t.api.get(`${base}?limit=2&cursor=${encodeURIComponent(cursor)}`, { token });
  assert.notEqual(next.status, 200, next.raw);
  assert.ok(!('rows' in (next.body ?? {})), 'no line after change');
  assert.ok([400, 403].includes(next.status), next.raw);
});

test('F1-SEC-03 revocation during reading: the next page and URL issued before are denied without any line', async () => {
  const mine = await t.mini('sec03-revoga');
  const token = mine.token(mine.reader);
  const base = `/v1/results/${mine.dataset.resultId}`;
  const first = await t.api.get(`${base}?limit=2`, { token });
  assert.equal(first.status, 200, first.raw);
  const cursor = first.body.page.nextCursor as string;
  await mine.revokeRead();
  // The cursor issued before and a new reading without cursor: the two denied, and the refusal does not distinguish "repealed" from "never existed".
  const nothing = shape(assertProblem(await t.api.get(`/v1/results/00000000-0000-4000-8000-000000000000`, { token }), 404, 'not_found'));
  for (const url of [`${base}?limit=2&cursor=${encodeURIComponent(cursor)}`, `${base}?limit=2&cursor=${encodeURIComponent(cursor)}`, base]) {
    const reply = await t.api.get(url, { token });
    assert.deepEqual(shape(assertProblem(reply, 404, 'not_found')), nothing);
    assert.ok(!reply.raw.includes('sul') && !reply.raw.includes('norte'));
  }
  // No new readings were registered as allowed after the revocation.
  const reads = await t.db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = $2 AND operation = 'catalog.result.read' AND decision = 'allowed'", [mine.tenant, mine.reader]);
  assert.equal(reads.rows[0]!.n, 1, 'only the front page was delivered');
});

test('F1-SEC-03 storage: revoked in the middle, the next page of the reader per page is denied and no new track is read in SeaweedFS', { skip: skipReason('storage') }, async () => {
  const storage = t.storage!;
  const mine = await t.mini('sec03-objeto');
  const resultId = `f1-obj-${mine.tenant.slice(-6)}`;
  // Result materialized in object storage: header + one cell line per dataset line.
  const header: ResultHeader = { format: resultFormat, run: { tenantId: mine.tenant, workspaceId: WS1, kind: 'run', id: 'f1-run-objeto', version: '1' }, snapshot: mine.dataset.snapshot, schema: salesSchema as LogicalSchema, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  const lines = salesRows.map(row => JSON.stringify(typedRow(row) as TypedValue[]));
  await storage.gateway.putResult(mine.tenant, WS1, resultId, header, Buffer.from(`${lines.join('\n')}\n`));
  assert.equal(resultKey(mine.tenant, WS1, resultId).startsWith('results/'), true);
  let ranges = 0;
  const original = storage.s3.getRange.bind(storage.s3);
  storage.s3.getRange = async (...args: Parameters<typeof original>) => { ranges += 1; return original(...args); };
  try {
    const bound = storage.bind(t.catalog, t.cursorKey);
    const reader = identityOf(principalOf(mine.tenant, WS1, mine.reader, 'human', ['readers']));
    const read = (cursor?: string) => t.db.app.withTenant(mine.tenant, session => bound.reader.readPage(session, reader, { datasetId: mine.dataset.id, resultId }, { ...(cursor ? { cursor } : {}), limit: 3 }, { requestId: 'f1-sec03' }));
    const first = await read();
    assert.ok(!(first instanceof Denied), 'first page delivered');
    assert.equal(first.rows.length, 3);
    assert.ok(first.page.nextCursor);
    assert.ok(ranges > 0);
    assert.deepEqual(first.schema.columns.map(column => column.name), ['regiao', 'valor']);
    await mine.revokeRead();
    const before = ranges;
    const second = await read(first.page.nextCursor!);
    assert.ok(second instanceof Denied && second.refusal.status === 404, 'the next page is denied');
    assert.equal(ranges, before, 'no track reading after revocation');
    // The same applies to temporary credentials: without a rule of reading, the issuer does not deliver.
    const issued = await t.db.app.withTenant(mine.tenant, session => bound.issuer.issueRead(session, reader, mine.dataset.id, { requestId: 'f1-sec03' }));
    assert.ok(issued instanceof Denied, 'without reading in effect there is no temporary credentials');
  } finally {
    // The test object is not left in SeaweedFS: the gate wipes out results/<tenant>/ at the end.
    storage.s3.getRange = original;
  }
});
