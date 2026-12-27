// Reading per page with the policy revalidated on each page, against actual PostgreSQL and fake storage:
// full pages and in order; only the columns and lines allowed; revocation in the middle of reading = no new page (and no byte
// of the read object); cursor attached to whom you asked.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Denied } from '@datacube/catalog';
import type { ResultPage } from '@datacube/contracts-ts';
import { A, WS, buildWorld, cells, ctx, human, refusalOf, salesSchema, table } from './world.ts';
import type { World } from './world.ts';

let w: World;

const read = async (who: string, cursor?: string, limit = 3): Promise<ResultPage | Denied> =>
  w.run(session => w.reader.readPage(session, human(who), { datasetId: w.datasetId, resultId: w.resultId }, { ...(cursor ? { cursor } : {}), limit }, ctx));
const page = async (who: string, cursor?: string, limit = 3): Promise<ResultPage> => {
  const result = await read(who, cursor, limit);
  assert.ok(!(result instanceof Denied), 'I was expecting a page');
  return result;
};
const ids = (result: ResultPage): string[] => result.rows.map(row => String(row[0]!.value));

before(async () => {
  w = await buildWorld();
  const rule = (subject: string, columns: string[], digest: string | null = null) => w.rule({ policyId: `r-${subject}`, subject: { kind: 'human', id: subject }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: columns, rowFilterDigest: digest });
  await rule('dan', ['id', 'region', 'amount', 'secret']);
  await rule('ana', ['id', 'region', 'amount'], w.filters.brOnly);
  await rule('bia', ['id', 'amount']);
  await rule('sem', []);
});
after(async () => { await w.close(); });

test('it runs through the entire result, page by page, in order, without repeating or missing line', async () => {
  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const result = await page('dan', cursor, 4);
    seen.push(...ids(result));
    cursor = result.page.nextCursor ?? undefined;
    pages += 1;
  } while (cursor);
  assert.deepEqual(seen, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  assert.equal(pages, 3);
});

test('only the columns and lines allowed come out, and "there are more pages" only counts authorized lines', async () => {
  const first = await page('ana', undefined, 2);
  assert.deepEqual(first.schema.columns.map(column => column.name), ['id', 'region', 'amount']);
  assert.deepEqual(ids(first), ['1', '3']);
  const second = await page('ana', first.page.nextCursor!, 2);
  const third = await page('ana', second.page.nextCursor!, 2);
  assert.deepEqual([ids(second), ids(third), third.page.nextCursor], [['5', '7'], ['9'], null]);
  for (const result of [first, second, third]) assert.ok(!JSON.stringify(result).includes('"s-') && !JSON.stringify(result).includes('"AR"') && !JSON.stringify(result).includes('9999'));
  assert.deepEqual((await page('bia', undefined, 1)).schema.columns.map(column => column.name), ['id', 'amount']);
});

test('compact object (only values): the same column and row policy, the same cells; value of another type is corrupted object', async () => {
  const header = { format: 'datacube.result.v1' as const, run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-q', version: 'v1' }, snapshot: w.snapshot, schema: salesSchema, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), cells: 'compact' as const };
  const put = (id: string, rows: unknown[][]) => w.gateway.putResult(A, WS, id, header, Buffer.from(rows.map(row => `${JSON.stringify(row)}\n`).join('')));
  const readObject = (resultId: string) => w.run(session => w.reader.readPage(session, human('ana'), { datasetId: w.datasetId, resultId }, {}, ctx));
  await put('compacto', table.map(row => cells(row).map(cell => cell.value)));
  const compact = await readObject('compacto');
  assert.ok(!(compact instanceof Denied));
  const typed = await page('ana', undefined, 100);
  assert.deepEqual([compact.schema, compact.rows], [typed.schema, typed.rows]);
  await put('torto', [[1, 'BR', '1.00', null]]);
  assert.equal((await refusalOf(readObject('torto'))).status, 503);
});

test('revocation in the middle of reading: the next page is denied and no byte of the object is read', async () => {
  const first = await page('dan', undefined, 3);
  assert.ok(first.page.nextCursor);
  await w.rule({ policyId: 'r-dan', subject: { kind: 'human', id: 'dan' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id'], expiresAt: new Date(Date.now() - 60_000) });
  const requestsBefore = w.aws.requests.length;
  const denied = await refusalOf(read('dan', first.page.nextCursor!, 3));
  assert.equal(denied.status, 404);
  assert.equal(w.aws.requests.length, requestsBefore, 'policy denies before any access to storage');
  // Granted again, politics is another version: the former cursor wins (reading starts again), does not continue where it left off.
  await w.rule({ policyId: 'r-dan', subject: { kind: 'human', id: 'dan' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'region', 'amount', 'secret'] });
  const stale = await refusalOf(read('dan', first.page.nextCursor!, 3));
  assert.equal(stale.status, 400);
  assert.deepEqual(ids(await page('dan', undefined, 3)), ['1', '2', '3']);
});

test('result with unreadable or expired validity counts as expired (404), never as live forever', async () => {
  const snapshot = (await w.run(session => w.catalog.datasetAccess(session, human('dan'), w.datasetId, ctx)));
  assert.ok(!(snapshot instanceof Denied));
  const rows = Buffer.from(`${JSON.stringify(cells(table[0]!))}
`);
  for (const [id, expiresAt] of [['ilegivel', 'ontem'], ['vencido', new Date(w.clock.current.getTime() - 1000).toISOString()]] as const) {
    await w.gateway.putResult(A, WS, id, { format: 'datacube.result.v1', run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-q', version: 'v1' }, snapshot: snapshot.snapshot, schema: salesSchema, expiresAt }, rows);
    const refusal = await refusalOf(w.run(session => w.reader.readPage(session, human('dan'), { datasetId: w.datasetId, resultId: id }, {}, ctx)));
    assert.equal(refusal.status, 404, id);
  }
});

test('cursor of another subject or adulterated is refused; without rule is 404 and without column is 403, without touching storage', async () => {
  const first = await page('ana', undefined, 2);
  assert.equal((await refusalOf(read('bia', first.page.nextCursor!, 2))).status, 400);
  assert.equal((await refusalOf(read('ana', first.page.nextCursor!.replace(/.(.)/, (_, ch: string) => `.${ch === 'A' ? 'B' : 'A'}`), 2))).status, 400);
  const before = w.aws.requests.length;
  assert.equal((await refusalOf(read('estranho'))).status, 404);
  assert.equal((await refusalOf(read('sem'))).status, 403);
  assert.equal(w.aws.requests.length, before);
  const other = await refusalOf(w.run(session => w.reader.readPage(session, human('dan'), { datasetId: w.datasetId, resultId: 'outro' }, {}, ctx)));
  assert.equal(other.status, 404);
});
