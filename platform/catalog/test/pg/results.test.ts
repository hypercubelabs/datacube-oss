// Result paged: the policy (columns and lines) is valid in SQL, nothing prohibited appears in filter, order, pagination or
// "there are more pages", and the signed cursor is stuck to subject, policy, filter, order, snapshot, result and validity.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { ResultPage, SnapshotRef, TypedValue } from '@datacube/contracts-ts';
import { signCursor } from '@datacube/search';
import { Denied, registerRowFilter, rowFilterDigest, unwrap } from '../../src/index.ts';
import type { ReadResultQuery } from '../../src/index.ts';
import { A, B, WS, buildWorld, col, ctx, dec, digestOf, human, int, nul, principal, refusalOf, salesSchema, schemaOf, service, str } from './world.ts';
import type { World } from './world.ts';

let w: World;
let datasetId: string;
let snapshot: SnapshotRef;
let resultId: string;
const installer = principal('system-installer', A, 'service');

// BR: 1, 3, 5, 7, 9 (values 10..90). Extremely purpose hidden lines: 9999.00 (id 4) and 0.01 (id 6).
const table: Array<[number, string, string, string | null]> = [
  [1, 'BR', '10.00', 's-1'], [2, 'AR', '20.00', null], [3, 'BR', '30.00', 's-3'], [4, 'CL', '9999.00', 's-4'], [5, 'BR', '50.00', null],
  [6, 'AR', '0.01', 's-6'], [7, 'BR', '70.00', 's-7'], [8, 'CL', '80.00', null], [9, 'BR', '90.00', 's-9'], [10, 'AR', '100.00', 's-10'],
];
const cells = (row: (typeof table)[number]): TypedValue[] => [int(row[0]), str(row[1]), dec(row[2]), row[3] === null ? nul : str(row[3])];

before(async () => {
  w = await buildWorld();
  datasetId = (await w.asset(A, 'dataset', 'Vendas')).ref.id;
  snapshot = (await w.commit(A, datasetId, { expected: null, next: 'sales-1', key: 'k-sales' })).outputs[0]!;
  const brOnly = (await w.run(A, s => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'region', operator: 'in', values: [str('BR')] }))).digest;
  const notBr = (await w.run(A, s => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'region', operator: 'not_in', values: [str('BR')] }))).digest;
  const noColumn = (await w.run(A, s => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'inexistente', operator: 'in', values: [str('x')] }))).digest;
  const rule = (subject: string, columns: string[], digest: string | null = null) => w.rule(A, { policyId: `r-${subject}`, subject: { kind: 'human', id: subject }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: columns, rowFilterDigest: digest });
  await rule('ana', ['id', 'region', 'amount'], brOnly);
  await rule('bia', ['id', 'amount'], brOnly);
  await rule('dan', ['id', 'region', 'amount', 'secret']);
  await rule('eva', ['id'], digestOf('9'));
  await rule('zoe', ['id'], noColumn);
  await rule('nin', ['id', 'region'], notBr);
  await rule('sem', []);
  await rule('tim', ['id', 'd', 'at']);
  // Only after the rules: publishing the rule changes the version of the policy and invalidates the results already recorded.
  resultId = await store();
});
after(async () => { await w.close(); });

async function store(rows: TypedValue[][] = table.map(cells), extra: Record<string, unknown> = {}): Promise<string> {
  const stored = unwrap(await w.run(A, s => w.catalog.storeResult(s, human('dan'), { run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-q', version: 'v1' }, snapshot, schema: salesSchema, rows, ...extra }, ctx)));
  return stored.resultId;
}
const read = async (who: string, query: ReadResultQuery = {}, id = resultId, tenant = A): Promise<ResultPage> => {
  const page = unwrap(await w.run(tenant, s => w.catalog.readResult(s, human(who, tenant), id, query, ctx))) as ResultPage;
  assert.ok(isValid('ResultPage', page));
  return page;
};
const refused = (who: string, query: ReadResultQuery = {}, id = resultId, tenant = A) => refusalOf(w.run(tenant, s => w.catalog.readResult(s, human(who, tenant), id, query, ctx)));
const ids = (page: ResultPage) => page.rows.map(row => Number(row[0]!.value));
const names = (page: ResultPage) => page.schema.columns.map(column => column.name);
const detail = (field: string, reason = 'invalid') => [{ field, reason }];

test('forbidden column does not appear in schema or lines; prohibited line (policy filter) does not appear', async () => {
  const ana = await read('ana');
  assert.deepEqual(names(ana), ['id', 'region', 'amount']);
  assert.deepEqual(ids(ana), [1, 3, 5, 7, 9]);
  assert.ok(ana.rows.every(row => row.length === 3));
  const shown = JSON.stringify(ana.rows);
  assert.ok(!shown.includes('"s-') && !shown.includes('9999') && !shown.includes('CL') && !shown.includes('AR'));
  // The column of the line filter can be invisible: bia does not see the region and yet only receives the BR lines.
  const bia = await read('bia');
  assert.deepEqual(names(bia), ['id', 'amount']);
  assert.deepEqual(ids(bia), [1, 3, 5, 7, 9]);
  // No line filter, all lines and columns allowed.
  const dan = await read('dan');
  assert.deepEqual(names(dan), ['id', 'region', 'amount', 'secret']);
  assert.deepEqual(ids(dan), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(dan.rows[1]![3], nul);
  // not_in: the exact complement.
  assert.deepEqual(ids(await read('nin')), [2, 4, 6, 8, 10]);
  assert.deepEqual(dan.page, { ...dan.page, nextCursor: null, partial: false, limit: 100, order: '$natural:asc' });
  assert.equal(dan.snapshot.snapshotId, 'sales-1');
});

test('"there are more pages" only counts lines authorized: prohibited lines have not turned page or cursor', async () => {
  const sizes: number[] = [];
  const seen: number[] = [];
  let cursor: string | null | undefined;
  let pages = 0;
  do {
    const page = await read('ana', { limit: 2, ...(cursor ? { cursor } : {}) });
    sizes.push(page.rows.length);
    seen.push(...ids(page));
    cursor = page.page.nextCursor;
    pages++;
  } while (cursor && pages < 10);
  // 5 lines authorized on 2 pages: 2, 2, 1 (the prohibited 5 never take place or generate an extra page).
  assert.deepEqual(sizes, [2, 2, 1]);
  assert.deepEqual(seen, [1, 3, 5, 7, 9]);
  // Exact limit: with 5 lines and limit 5 there is no continuation; the count never comes to light.
  const exact = await read('ana', { limit: 5 });
  assert.equal(exact.page.nextCursor, null);
  assert.ok(!('total' in exact) && !('total' in exact.page) && !('count' in exact.page));
  assert.equal((await read('ana', { limit: 4 })).page.nextCursor === null, false);
});

test('filter and order in forbidden column (or nonexistent) are 400 identical; nothing leaks through them', async () => {
  const forbidden = await refused('ana', { filter: ['secret~eq~s-1'] });
  const missing = await refused('ana', { filter: ['nada~eq~s-1'] });
  assert.deepEqual([forbidden.status, forbidden.code, forbidden.details], [400, 'invalid_schema', detail('filter')]);
  assert.deepEqual([missing.status, missing.code, missing.details], [forbidden.status, forbidden.code, forbidden.details]);
  const orderForbidden = await refused('ana', { order: 'secret:asc' });
  const orderMissing = await refused('ana', { order: 'nada:asc' });
  assert.deepEqual([orderForbidden.status, orderForbidden.details], [400, detail('order')]);
  assert.deepEqual([orderMissing.status, orderMissing.details], [400, detail('order')]);
  // bia does not see `region`: filtering or sorting by it is also refused, although the policy line filter uses it.
  assert.equal((await refused('bia', { filter: ['region~eq~BR'] })).status, 400);
  assert.equal((await refused('bia', { order: 'region:desc' })).status, 400);
  // Visible column, but of a type that does not filter (no here) and invalid syntax.
  for (const filter of ['amount~toString~1', 'amount~constructor~1', 'amount', 'amount~eq', '~eq~1', 'amount~like~1', 'amount~eq~abc', 'id~eq~1.5', 'id~eq~']) assert.equal((await refused('ana', { filter: [filter] })).status, 400, filter);
  for (const order of ['amount', 'amount:up', ':asc', 'amount:asc:desc']) assert.equal((await refused('ana', { order })).status, 400, order);
  assert.equal((await refused('ana', { filter: Array.from({ length: 5 }, () => 'id~gt~0') })).status, 400);
  for (const limit of [0, 1001, 1.5, Number.NaN]) assert.equal((await refused('ana', { limit })).status, 400, String(limit));
});

test('prohibited lines do not influence filter, order or count: 9999.00 and 0.01 do not exist for those who cannot see them', async () => {
  // Numerical order (non-textual) only between authorised lines.
  assert.deepEqual(ids(await read('ana', { order: 'amount:desc' })), [9, 7, 5, 3, 1]);
  assert.deepEqual(ids(await read('ana', { order: 'amount:asc' })), [1, 3, 5, 7, 9]);
  assert.deepEqual(ids(await read('ana', { filter: ['amount~gte~50'] })), [5, 7, 9]);
  assert.deepEqual(ids(await read('ana', { filter: ['amount~lt~100', 'id~ne~9'] })), [1, 3, 5, 7]);
  // Filtering by id of a prohibited line is indistinguishable to filter by an id that does not exist.
  const hiddenRow = await read('ana', { filter: ['id~eq~4'] });
  const noRow = await read('ana', { filter: ['id~eq~999'] });
  assert.deepEqual([hiddenRow.rows, hiddenRow.page.nextCursor], [noRow.rows, noRow.page.nextCursor]);
  assert.deepEqual(hiddenRow.rows, []);
  // The same result, for those who can see everything, shows the extremes.
  assert.equal(ids(await read('dan', { order: 'amount:desc' }))[0], 4);
  assert.equal(ids(await read('dan', { order: 'amount:asc' }))[0], 6);
  assert.deepEqual(ids(await read('dan', { filter: ['region~eq~CL'] })), [4, 8]);
  assert.deepEqual(ids(await read('dan', { filter: ['secret~eq~s-7'] })), [7]);
  // Order by text (collation C) and tie by natural order; null last in both directions.
  assert.deepEqual(ids(await read('dan', { order: 'region:asc' })), [2, 6, 10, 1, 3, 5, 7, 9, 4, 8]);
  assert.deepEqual(ids(await read('dan', { order: 'secret:desc' })).slice(-3), [2, 5, 8]);
  assert.deepEqual(ids(await read('dan', { order: 'secret:asc' })).slice(-3), [2, 5, 8]);
  // Order and filter enter the digest and in the order of the page.
  const sorted = await read('dan', { order: 'amount:desc', filter: ['id~gt~5'] });
  assert.equal(sorted.page.order, 'amount:desc');
  assert.notEqual(sorted.page.filterDigest, (await read('dan')).page.filterDigest);
  // Page with order and filter runs exactly through the authorized and filtered set.
  const walked: number[] = [];
  let cursor: string | null = null;
  do {
    const page: ResultPage = await read('ana', { order: 'amount:desc', filter: ['amount~gte~30'], limit: 2, ...(cursor ? { cursor } : {}) });
    walked.push(...ids(page));
    cursor = page.page.nextCursor;
  } while (cursor);
  assert.deepEqual(walked, [9, 7, 5, 3]);
});

test('line filter that cannot be applied NEGA (closed failure): undefined digest, missing column and permission without columns', async () => {
  for (const who of ['eva', 'zoe', 'sem']) {
    const refusal = await refused(who);
    assert.deepEqual([refusal.status, refusal.code], [403, 'forbidden'], who);
  }
  // Those with no rule get 404, as if the result did not exist.
  const none = await refused('carol');
  assert.deepEqual([none.status, none.code, none.details], [404, 'not_found', []]);
  const missing = await refused('carol', {}, 'nao-existe');
  assert.deepEqual([missing.status, missing.code, missing.details], [404, 'not_found', []]);
  assert.equal(rowFilterDigest({ column: 'region', operator: 'in', values: [str('BR')] }).length, 71);
});

test('cursor: adulterated, malformed, of another sujeito/filtro/ordem/resultado and other policy are refused; the legitimate continues', async () => {
  const first = await read('ana', { limit: 2 });
  const cursor = first.page.nextCursor!;
  assert.ok(cursor);
  const expectInvalid = async (query: ReadResultQuery, who = 'ana', id = resultId, reason = 'invalid') => {
    const refusal = await refused(who, query, id);
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [400, 'invalid_schema', detail('cursor', reason)]);
  };
  const [payload, signature] = cursor.split('.') as [string, string];
  const forgedBody = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  const forged = `${Buffer.from(JSON.stringify({ ...forgedBody, n: 0 })).toString('base64url')}.${signature}`;
  await expectInvalid({ limit: 2, cursor: forged });
  await expectInvalid({ limit: 2, cursor: `${payload}.${signature.replace(/^./, ch => (ch === 'A' ? 'B' : 'A'))}` });
  for (const bad of ['lixo', 'a.b.c', `${payload}.`, '.', 'x'.repeat(40)]) await expectInvalid({ limit: 2, cursor: bad });
  // From another subject (same line rights and columns, another person), from another filter, from another order and from another result.
  await expectInvalid({ limit: 2, cursor }, 'bia');
  await expectInvalid({ limit: 2, cursor, filter: ['id~gt~0'] });
  await expectInvalid({ limit: 2, cursor, order: 'amount:desc' });
  const other = await store();
  await expectInvalid({ limit: 2, cursor }, 'ana', other);
  // The legitimate one goes on and on.
  const second = await read('ana', { limit: 2, cursor });
  assert.deepEqual(ids(second), [5, 7]);
  // Cursor with valid signature but exchanged links (who has the server key is the only one who signs): each link counts.
  const binding = { u: 'result', t: A, w: WS, s: 'ana', d: null, p: first.policyVersion, f: first.page.filterDigest, o: first.page.order, k: `${first.snapshot.snapshotId}@${first.snapshot.digest}`, r: resultId };
  const future = w.clock.current.getTime() + 60_000;
  const signed = (override: Record<string, unknown>, offset = 2) => signCursor(w.cursorKey, 'result-cursor', { ...binding, ...override }, offset, future);
  assert.deepEqual(ids(await read('ana', { limit: 2, cursor: signed({}) })), [5, 7]);
  await expectInvalid({ limit: 2, cursor: signed({ s: 'bia' }) });
  await expectInvalid({ limit: 2, cursor: signed({ t: B }) });
  await expectInvalid({ limit: 2, cursor: signed({ w: 'outro' }) });
  await expectInvalid({ limit: 2, cursor: signed({ d: 'svc-x' }) });
  await expectInvalid({ limit: 2, cursor: signed({ f: digestOf('4') }) });
  await expectInvalid({ limit: 2, cursor: signed({ o: 'id:desc' }) });
  await expectInvalid({ limit: 2, cursor: signed({ k: 'sales-1@sha256:' + '0'.repeat(64) }) });
  await expectInvalid({ limit: 2, cursor: signed({ k: 'sales-2@' + first.snapshot.digest }) });
  await expectInvalid({ limit: 2, cursor: signed({ r: other }) });
  await expectInvalid({ limit: 2, cursor: signed({ u: 'search' }) });
  // Same calls, but signed with the search subkey: not in the catalog.
  await expectInvalid({ limit: 2, cursor: signCursor(w.cursorKey, 'search-cursor', binding, 2, future) });
  // Another version of the policy: the cursor wins (expired) and the pagination starts again.
  await expectInvalid({ limit: 2, cursor: signed({ p: 'pv0000000000000000' }) }, 'ana', resultId, 'expired');
  // Cursor with another set of links (the search, without snapshot or result) never fits.
  const searchLike = signCursor(w.cursorKey, 'result-cursor', { t: A, w: WS, s: 'ana', d: null, p: first.policyVersion, f: first.page.filterDigest, o: first.page.order }, 2, future);
  await expectInvalid({ limit: 2, cursor: searchLike });
  // Overcome by the clock: more than the validity of the cursor (600 s), less than that of the result (900 s).
  const realNow = w.clock.current;
  try {
    w.clock.current = new Date(realNow.getTime() + 601_000);
    await expectInvalid({ limit: 2, cursor }, 'ana', resultId, 'expired');
    assert.deepEqual(ids(await read('ana', { limit: 2 })), [1, 3]);
  } finally {
    w.clock.current = realNow;
  }
});

test('Tenant B does not see the result of Tenant A: neither by id, nor with A cursor, nor by search', async () => {
  const first = await read('ana', { limit: 2 });
  const byId = await refused('ana', {}, resultId, B);
  assert.deepEqual([byId.status, byId.code, byId.details], [404, 'not_found', []]);
  const withCursor = await refused('ana', { limit: 2, cursor: first.page.nextCursor! }, resultId, B);
  assert.equal(withCursor.status, 404);
  // Nor write snapshot result of the Tenant A from the Tenant B.
  const stored = await w.run(B, s => w.catalog.storeResult(s, human('dan', B), { run: { tenantId: B, workspaceId: WS, kind: 'run', id: 'run-q', version: 'v1' }, snapshot: { ...snapshot, resource: { ...snapshot.resource, tenantId: B } }, schema: salesSchema, rows: [] }, ctx));
  assert.ok(stored instanceof Denied);
  const crossRef = await refusalOf(w.run(B, s => w.catalog.storeResult(s, human('dan', B), { run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-q', version: 'v1' }, snapshot, schema: salesSchema, rows: [] }, ctx)));
  assert.equal(crossRef.status, 400);
  assert.deepEqual((await w.testDb.admin.query('SELECT count(*)::int AS n FROM dados.results WHERE tenant_id = $1', [B])).rows, [{ n: 0 }]);
});

test('recording: width, type, nullibility, limits and unknown snapshot are refused and nothing is recorded', async () => {
  const before = (await w.testDb.admin.query('SELECT count(*)::int AS n FROM dados.results')).rows[0].n;
  const good = table.map(cells);
  const attempt = (rows: unknown, extra: Record<string, unknown> = {}, snap: SnapshotRef = snapshot, who = 'dan') => w.run(A, s => w.catalog.storeResult(s, human(who), { run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-q', version: 'v1' }, snapshot: snap, schema: salesSchema, rows: rows as TypedValue[][], ...extra }, ctx));
  for (const [label, rows] of [
    ['linha curta', [[int(1)]]],
    ['linha larga', [[...good[0]!, str('extra')]]],
    ['tipo diferente da coluna', [[str('1'), str('BR'), dec('1.00'), nul]]],
    ['nulo em coluna obrigatória', [[nul, str('BR'), dec('1.00'), nul]]],
    ['célula fora do contrato', [[{ type: 'integer', value: 1 }, str('BR'), dec('1.00'), nul]]],
    ['decimal como número', [[int(1), str('BR'), { type: 'decimal', value: 1.5 }, nul]]],
    ['não é matriz', 'texto'],
  ] as const) {
    assert.equal((await refusalOf(attempt(rows))).status, 400, label);
  }
  for (const extra of [{ byteLimit: 10 }, { byteLimit: 0 }, { byteLimit: 104_857_601 }, { ttlSeconds: 29 }, { ttlSeconds: 86_401 }]) assert.equal((await refusalOf(attempt(good, extra))).status, 400, JSON.stringify(extra));
  // Snapshot that the catalog does not know: 404; anyone who does not read the dataset: 404 (negade).
  assert.equal((await refusalOf(attempt(good, {}, { ...snapshot, snapshotId: 'sales-9' }))).status, 404);
  assert.equal((await refusalOf(attempt(good, {}, { ...snapshot, digest: digestOf('8') }))).status, 404);
  assert.equal((await refusalOf(attempt(good, {}, snapshot, 'carol'))).status, 404);
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM dados.results')).rows[0].n, before);
  // And the opposite: a valid line enters, with null in an annulable column.
  assert.ok(!((await attempt([good[1]])) instanceof Denied));
});

test('the read track guard only digest and counts, never values', async () => {
  await read('ana', { filter: ['id~eq~3'] });
  const { rows } = await w.testDb.admin.query("SELECT operation, payload_digest FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = 'ana' AND operation = 'catalog.result.read' ORDER BY occurred_at DESC LIMIT 1", [A]);
  assert.equal(rows.length, 1);
  assert.match(rows[0].payload_digest, /^sha256:[a-f0-9]{64}$/);
});

test('invalid date and instant in filter are 400 (never 503) and recorded data are refused in recording', async () => {
  const schema = schemaOf([col('id', 'integer'), col('d', 'date'), col('at', 'timestamp', false, { timezone: 'UTC' }), col('n', 'integer', true)]);
  const dataset = (await w.asset(A, 'dataset', 'Datas')).ref.id;
  const snap = (await w.commit(A, dataset, { expected: null, next: 'datas-1', key: 'k-datas', schema })).outputs[0]!;
  const row = (id: number, d: string, at: string, n: TypedValue = nul): TypedValue[] => [int(id), { type: 'date', value: d }, { type: 'timestamp', value: at, timezone: 'UTC' }, n];
  const put = (rows: unknown) => w.run(A, s => w.catalog.storeResult(s, human('dan'), { run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-d', version: 'v1' }, snapshot: snap, schema, rows: rows as TypedValue[][] }, ctx));
  const good = [row(1, '2026-03-01', '2026-03-01T10:00:00Z'), row(2, '2028-02-29', '2028-02-29T23:59:59.5Z'), row(3, '0001-01-01', '9999-12-31T23:59:59Z')];
  const hugeInteger: TypedValue = { type: 'integer', value: '9'.repeat(41) };
  // Recording: year 0000, day that does not exist, month 13, instant with hour 24 or second 60 and huge whole are refused.
  for (const bad of [
    row(9, '0000-01-01', '2026-03-01T10:00:00Z'), row(9, '2026-02-30', '2026-03-01T10:00:00Z'), row(9, '2026-13-01', '2026-03-01T10:00:00Z'), row(9, '2026-03-01', '0000-01-01T00:00:00Z'),
    row(9, '2026-03-01', '2026-03-01T24:00:00Z'), row(9, '2026-03-01', '2026-03-01T23:59:60Z'), row(9, '2026-03-01', '2026-00-01T10:00:00Z'), row(9, '2026-03-01', '2026-03-01T10:00:00Z', hugeInteger),
  ]) {
    assert.equal((await refusalOf(put([bad]))).status, 400, JSON.stringify(bad));
  }
  assert.ok(!((await put([row(9, '2026-03-01', '2026-03-01T10:00:00Z', { type: 'integer', value: '9'.repeat(40) })])) instanceof Denied));
  const stored = unwrap(await put(good));
  const read = async (query: ReadResultQuery) => ids(unwrap(await w.run(A, s => w.catalog.readResult(s, human('tim'), stored.resultId, query, ctx))) as ResultPage);
  assert.deepEqual(await read({ filter: ['d~eq~2026-03-01'] }), [1]);
  assert.deepEqual(await read({ order: 'd:desc' }), [2, 1, 3]);
  assert.deepEqual(await read({ filter: ['at~gt~2028-01-01T00:00:00Z'], order: 'at:asc' }), [2, 3]);
  assert.deepEqual(await read({ filter: ['d~eq~2028-02-29'] }), [2]);
  assert.deepEqual(await read({ filter: ['d~eq~2027-02-28'] }), []);
  for (const filter of [
    'd~eq~2026-13-01', 'd~eq~2026-00-10', 'd~eq~0000-01-01', 'd~eq~2026-02-30', 'd~eq~2027-02-29', 'd~eq~1900-02-29', 'd~eq~10000-01-01', 'd~eq~2026-1-1', 'd~eq~2026-01-32',
    'at~eq~0000-01-01T00:00:00Z', 'at~eq~2026-13-01T00:00:00Z', 'at~eq~2026-01-01T24:00:00Z', 'at~eq~2026-01-01T00:60:00Z', 'at~eq~2026-01-01T00:00:60Z', 'at~eq~2026-02-30T00:00:00Z', 'at~eq~2026-01-01T00:00:00+01:00',
  ]) {
    const refusal = await refused('tim', { filter: [filter] }, stored.resultId);
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [400, 'invalid_schema', detail('filter')], filter);
  }
});

test('deleted asset no longer serves data: result, line, version and recording of new result respond 404, and dataset results are deleted', async () => {
  const raw = (await w.asset(A, 'dataset', 'Bruto a excluir')).ref.id;
  const rawSnap = (await w.commit(A, raw, { expected: null, next: 'del-raw-1', key: 'k-del-raw' })).outputs[0]!;
  const derived = (await w.asset(A, 'dataset', 'Derivado a excluir')).ref.id;
  const receipt = await w.commit(A, derived, { expected: null, next: 'del-der-1', key: 'k-del-der', lineage: { transformationDigest: digestOf('7'), inputs: [rawSnap], columns: [{ input: 'id', output: 'id' }] } });
  const derivedSnap = receipt.outputs[0]!;
  const mk = async (snap: SnapshotRef) => unwrap(await w.run(A, s => w.catalog.storeResult(s, human('dan'), { run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-del', version: 'v1' }, snapshot: snap, schema: salesSchema, rows: table.map(cells) }, ctx))).resultId;
  const resultOfDerived = await mk(derivedSnap);
  const resultOfRaw = await mk(rawSnap);
  const lineageRead = async () => unwrap(await w.run(A, s => w.catalog.getLineage(s, service('svc-writer'), receipt.lineageEventId, ctx)));
  const count = async (dataset: string) => (await w.testDb.admin.query('SELECT count(*)::int AS n FROM dados.results WHERE dataset_id = $1', [dataset])).rows[0].n as number;
  const admin = human('admin', A, ['admins']);
  assert.equal(ids(await read('dan', {}, resultOfDerived)).length, 10);
  assert.equal((await lineageRead()).inputs.length, 1);

  // Exclude the raw: his results disappear and the lineage entry of the derivative also (partial).
  unwrap(await w.run(A, s => w.catalog.tombstoneAsset(s, admin, raw, 'user_request', ctx)));
  assert.equal(await count(raw), 0);
  assert.equal((await refused('dan', {}, resultOfRaw)).status, 404);
  const afterRaw = await lineageRead();
  assert.deepEqual([afterRaw.inputs, afterRaw.completeness], [[], 'partial']);
  assert.equal(ids(await read('dan', {}, resultOfDerived)).length, 10);

  // It excludes the derivative: nothing of it serves, nor what was already recorded, nor the new.
  unwrap(await w.run(A, s => w.catalog.tombstoneAsset(s, admin, derived, 'user_request', ctx)));
  assert.equal(await count(derived), 0);
  const gone = [
    await refused('dan', {}, resultOfDerived),
    await refusalOf(w.run(A, s => w.catalog.getLineage(s, service('svc-writer'), receipt.lineageEventId, ctx))),
    await refusalOf(w.run(A, s => w.catalog.getDatasetVersion(s, service('svc-writer'), derived, 'v1', ctx))),
    await refusalOf(w.run(A, s => w.catalog.recordLineage(s, service('svc-writer'), { receiptId: receipt.id, lineage: { transformationDigest: digestOf('7'), inputs: [], columns: [] } }, ctx))),
    await refusalOf(w.run(A, s => w.catalog.storeResult(s, human('dan'), { run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-del', version: 'v1' }, snapshot: derivedSnap, schema: salesSchema, rows: [] }, ctx))),
  ];
  for (const refusal of gone) assert.deepEqual([refusal.status, refusal.code, refusal.details], [404, 'not_found', []]);
  assert.equal(await count(derived), 0);
});

test('exclusion registered only in ledger (without tombstone on line) also hides the dataset reading and recording results', async () => {
  const id = (await w.asset(A, 'dataset', 'Só no ledger')).ref.id;
  const snap = (await w.commit(A, id, { expected: null, next: 'led-1', key: 'k-led' })).outputs[0]!;
  const put = () => w.run(A, s => w.catalog.storeResult(s, human('dan'), { run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-led', version: 'v1' }, snapshot: snap, schema: salesSchema, rows: table.map(cells) }, ctx));
  const stored = unwrap(await put());
  assert.equal(ids(await read('dan', {}, stored.resultId)).length, 10);
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'dataset', $3, 'administrative')", [A, WS, id]);
  assert.equal((await refused('dan', {}, stored.resultId)).status, 404);
  assert.equal((await refusalOf(put())).status, 404);
  assert.equal((await refusalOf(w.run(A, s => w.catalog.getDatasetVersion(s, service('svc-writer'), id, 'v1', ctx)))).status, 404);
});

test('result is 404 and purge erases it; result of old policy is 403 policy_revoked', async () => {
  const volatile = await store(undefined, { ttlSeconds: 30 });
  assert.ok(ids(await read('dan', {}, volatile)).length === 10);
  const realNow = w.clock.current;
  try {
    w.clock.current = new Date(realNow.getTime() + 31_000);
    const gone = await refused('dan', {}, volatile);
    assert.deepEqual([gone.status, gone.code, gone.details], [404, 'not_found', []]);
    assert.equal(await w.run(A, s => w.catalog.purgeExpiredResults(s)), 1);
    assert.deepEqual((await w.testDb.admin.query('SELECT count(*)::int AS n FROM dados.results WHERE result_id = $1', [volatile])).rows, [{ n: 0 }]);
  } finally {
    w.clock.current = realNow;
  }
  // Publishing any rule in workspace changes the version of the policy: the result of before is no longer served.
  const old = await store();
  await w.rule(A, { policyId: 'qualquer-outra', subject: { kind: 'human', id: 'ninguem' }, resource: { kind: 'nota' }, operations: ['read'] });
  const revoked = await refused('dan', {}, old);
  assert.deepEqual([revoked.status, revoked.code], [403, 'policy_revoked']);
  // Denial was on the trail (the refusal does not undo the transaction that recorded it).
  assert.ok((await w.testDb.admin.query("SELECT 1 FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = 'dan' AND resource_id = $2", [A, datasetId])).rows.length >= 1);
  // A new result, under current policy, is served.
  assert.equal(ids(await read('dan', {}, await store())).length, 10);
});

test('line filter with date or instant that PostgreSQL does not convert is refused in the record (reading would deny with 503)', async () => {
  const register = (values: TypedValue[]) => w.run(A, s => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'd', operator: 'in', values }));
  for (const value of ['0000-01-01', '2026-13-01', '2026-02-30']) {
    assert.equal((await refusalOf(register([{ type: 'date', value }]))).status, 400, value);
  }
  for (const value of ['0000-01-01T00:00:00Z', '2026-01-01T24:00:00Z']) {
    assert.equal((await refusalOf(register([{ type: 'timestamp', value, timezone: 'UTC' } as TypedValue]))).status, 400, value);
  }
  assert.match((await register([{ type: 'date', value: '2028-02-29' }])).digest, /^sha256:/);
});
