import test from 'node:test';
import assert from 'node:assert/strict';
import type { Database, TenantSession } from '../../../../platform/db/src/index.ts';
import { SYNC_INPUT_MAX_BYTES, SYNC_INPUT_MAX_ROWS } from '../../../../platform/runs/src/index.ts';
import { createByteBudget, createPageInputReader, createScanMaterializer, createTableMaterializer, InputRefused, INPUT_MAX_BYTES, INPUT_MAX_ROWS, ScanTooLarge, TABLE_MAX_BYTES, TABLE_MAX_ROWS } from '../../src/inputs.ts';
import type { ScanFn, ScanStreamFn } from '../../src/inputs.ts';

// Input limits for a run. Python and Clean Room engines: 20,000 lines and 2 MiB, with lines inside the job. SQL query (DAT-334): 500 000 lines and 64 MiB, in flow.
// DAT-248 (CAT-16): the run whose registered query is `sample-synced-*` has the sync limit.
const dataset = { tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'd1', version: '1' };
const materialize = async (rows: number, bytes: number, limits?: { maxRows: number; maxBytes: number }) => {
  const scan: ScanFn = async request => {
    if (rows > request.maxRows || bytes > request.maxBytes) throw new ScanTooLarge();
    return new Uint8Array(bytes);
  };
  const catalog = { async getDatasetVersion() { return { ref: dataset, schema: { schemaVersion: 'v1', columns: [] }, snapshot: { snapshotId: 's', digest: 'x' } }; } };
  const gateway = { async putResult() { return undefined; } };
  const fn = createScanMaterializer({ catalog: catalog as never, gateway: gateway as never, scan });
  const done = await fn({} as never, { scope: { tenantId: 't', workspaceId: 'w', runId: 'r', attemptId: 'a' }, identity: {} as never, ...(limits ? { limits } : {}) }, { resource: dataset, snapshotId: 's', digest: 'x' } as never, 0);
  return typeof done === 'function' ? done() : done;
};

test('the standard entrance limit continues 20,000 lines and 2 MiB', async () => {
  assert.equal(INPUT_MAX_ROWS, 20_000); assert.equal(INPUT_MAX_BYTES, 2 * 1024 ** 2);
  await assert.rejects(materialize(12_003, 4 * 1024 ** 2), (error: unknown) => error instanceof InputRefused && error.reason === 'too_large');
});

test('with the sync limit the table of 12 003 lines and 4 MiB of the proof passes, and above it the refusal continues', async () => {
  const sync = { maxRows: SYNC_INPUT_MAX_ROWS, maxBytes: SYNC_INPUT_MAX_BYTES };
  assert.deepEqual(await materialize(12_003, 4 * 1024 ** 2, sync), { resultId: 'input-a-0' });
  await assert.rejects(materialize(12_003, SYNC_INPUT_MAX_BYTES + 1, sync), (error: unknown) => error instanceof InputRefused && error.reason === 'too_large');
  await assert.rejects(materialize(SYNC_INPUT_MAX_ROWS + 1, 1024, sync), (error: unknown) => error instanceof InputRefused && error.reason === 'too_large');
});

// The reader decides what the SERVIDOR recorded on the run (definition_ref), not by the request.
const readerFor = (definitionId: string, seen: Array<unknown>, pageRows: number, pages: number, width = 310, state = { discarded: 0 }, tableBudgetBytes?: number, revokedAt = Infinity) => {
  const session = { tenantId: 't', subject: 's', async query() { return { rows: [{ id: definitionId, tenant_id: 't', workspace_id: 'w', subject_id: 'u', subject_kind: 'human', groups: [], state: 'active', revision: 1 }], rowCount: 1 }; } } as unknown as TenantSession;
  const db = { async withTenant(_t: string, fn: (s: TenantSession) => Promise<unknown>) { return fn(session); } } as unknown as Database;
  let page = 0;
  const reader = { async readPage() {
    if (++page >= revokedAt) return { refusal: { status: 403 } };
    const rows = Array.from({ length: pageRows }, (_, n) => [{ type: 'integer', value: String(page * pageRows + n) }, { type: 'string', value: 'x'.repeat(width) }]);
    return { schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer' }, { name: 'nome', type: 'string' }] }, rows, page: { nextCursor: page < pages ? `c${page}` : null } };
  } };
  return createPageInputReader({ db, reader: reader as never, subject: 's', pageLimit: pageRows, materialize: async () => ({ resultId: 'r1' }), ...(tableBudgetBytes ? { tableBudgetBytes } : {}),
    materializeTable: async (_s, who) => { seen.push(who.limits); return async () => ({ resultIds: ['r1'], bytes: 100, async discard() { state.discarded++; } }); } });
};
const principal = { tenantId: 't', workspaceId: 'w', subjectId: 'u', subjectKind: 'human', groups: [], purpose: 'p', sessionExpiresAt: '2099-01-01T00:00:00Z' };
const spec = { principal, inputs: [{ resource: dataset, snapshotId: 's', digest: 'x' }] };
const scope = { tenantId: 't', workspaceId: 'w', runId: 'r', attemptId: 'a' };

test('only the run whose registered consultation is from Synced table receives the limit of sync; the other queries receive the limit of tables', async () => {
  const seen: unknown[] = [];
  const tables = { maxRows: TABLE_MAX_ROWS, maxBytes: TABLE_MAX_BYTES };
  for (const id of ['sample-synced-abc', 'sample-gateway-abc', 'minha-consulta']) (await readerFor(id, seen, 10, 1).readTables!(scope, spec as never)).release();
  assert.deepEqual(seen, [{ maxRows: SYNC_INPUT_MAX_ROWS, maxBytes: SYNC_INPUT_MAX_BYTES }, tables, tables]);
});

// Dispatcher's heap is 96 MiB (distribution/compose/services/dispatcher.yaml): the table is in Buffers, outside of it.
test('300 thousand lines do not stay in the heap: only compact bytes, with the size announced', async () => {
  const { tables, release } = await readerFor('minha-consulta', [], 1000, 300, 100).readTables!(scope, spec as never);
  const table = tables[0]!;
  assert.equal(table.size, table.chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  assert.ok(table.size > 30 * 1024 ** 2, String(table.size));
  assert.equal(table.chunks.reduce((sum, chunk) => sum + chunk.toString().split('\n').length - 1, 0), 300_000);
  if (global.gc) { global.gc(); assert.ok(process.memoryUsage().heapUsed < 60 * 1024 ** 2, `heap ${process.memoryUsage().heapUsed}`); }
  release();
});

test('table that passes from the limit after politics, or revoked access in the middle, delivers nothing, returns the reservation and erases the parts', async () => {
  const state = { discarded: 0 };
  const small = readerFor('minha-consulta', [], 1000, 20, 100, state, 1024 ** 2);
  await assert.rejects(small.readTables!(scope, spec as never), (error: unknown) => error instanceof InputRefused && error.reason === 'too_large');
  const revoked = readerFor('minha-consulta', [], 10, 5, 10, state, 1024 ** 2, 3);
  await assert.rejects(revoked.readTables!(scope, spec as never), (error: unknown) => error instanceof InputRefused && error.reason === 'denied');
  assert.equal(state.discarded, 2);
  // The entire reserve is back: another reading of the same size does not wait.
  await assert.rejects(revoked.readTables!(scope, spec as never), InputRefused);
});

test('memory budget meets in the order of arrival and returns only once', async () => {
  const reserve = createByteBudget(100);
  const order: string[] = [];
  const first = await reserve(80);
  const big = reserve(90).then(release => { order.push('grande'); return release; });
  const small = reserve(10).then(release => { order.push('pequena'); return release; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, [], 'The little one doesn\'t pass in front of the big one');
  first(); first();
  (await big)(); (await small)();
  assert.deepEqual(order, ['grande', 'pequena']);
  (await reserve(1000))();
});

test('the table is recorded in parts that end at the end of a line; empty saves a part; mid failure erases what recorded', async () => {
  const stored = new Map<string, Buffer>();
  const gateway = { async putResult(_t: string, _w: string, id: string, header: { cells?: string }, body: Uint8Array) { assert.equal(header.cells, 'compact'); stored.set(id, Buffer.from(body)); }, async discardResult(_t: string, _w: string, id: string) { stored.delete(id); } };
  const catalog = { async getDatasetVersion() { return { ref: dataset, schema: { schemaVersion: 'v1', columns: [] }, snapshot: { snapshotId: 's', digest: 'x' } }; } };
  const run = async (chunks: string[], failure?: Error) => {
    const scan: ScanStreamFn = async function* () { for (const chunk of chunks) yield Buffer.from(chunk); if (failure) throw failure; };
    const fn = createTableMaterializer({ catalog: catalog as never, gateway: gateway as never, scan, partBytes: 10 });
    return (await fn({} as never, { scope, identity: {} as never, limits: { maxRows: 9, maxBytes: 99 } }, spec.inputs[0] as never, 0))();
  };
  const table = await run(['["a"]\n["b', 'b"]\n["c"]\n["d', '"]\n']);
  assert.ok(table.resultIds.length > 1);
  for (const id of table.resultIds) assert.equal(stored.get(id)!.at(-1), 0x0a);
  assert.equal(table.resultIds.map(id => stored.get(id)!.toString()).join(''), '["a"]\n["bb"]\n["c"]\n["d"]\n');
  await table.discard();
  assert.equal(stored.size, 0);
  assert.equal((await run([])).resultIds.length, 1);
  stored.clear();
  await assert.rejects(run(['["aaaaaaaaaa"]\n', '["b"]\n'], new ScanTooLarge()), (error: unknown) => error instanceof InputRefused && error.reason === 'too_large');
  assert.equal(stored.size, 0);
});
