import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../../src/sql-gateway/gateway.ts';

const ports = { execute: async () => ({ id: 'r', state: 'running' }), status: async () => ({ state: 'running' }), result: async () => ({ schema: { columns: [] }, rows: [], page: { nextCursor: null } }), cancel: async () => {}, metadata: async () => ({ columns: [], rows: [] }), checkSchema: async () => {} };
const context = (binding: string) => ({ tenantId: 'tenant', subject: 'person', binding, poolId: 'pool', ports });

test('a handle is binding-scoped and a rejected call releases its local lease', async () => {
  const gateway = createGateway();
  const open = await gateway.handle({ method: 'OpenSession', sequenceId: 1, request: { client_protocol: 5 } }, context('a'));
  open.commit(); const sessionHandle = open.response.sessionHandle;
  const stolen = await gateway.handle({ method: 'GetInfo', sequenceId: 2, request: { sessionHandle, infoType: 17 } }, context('b'));
  assert.equal(stolen.response.status.statusCode, 3);
  const rejected = await gateway.handle({ method: 'GetInfo', sequenceId: 3, request: { sessionHandle, infoType: 999 } }, context('a'));
  assert.equal(rejected.response.status.statusCode, 3);
  const usable = await gateway.handle({ method: 'GetInfo', sequenceId: 4, request: { sessionHandle, infoType: 17 } }, context('a'));
  assert.equal(usable.response.status.statusCode, 0); usable.abort();
});

test('OpenSession rejects legacy/proxy configuration and reserves quota before commit', async () => {
  const gateway = createGateway({ limits: { sessions: 1 } }); const c = context('a');
  const legacy = await gateway.handle({ method: 'OpenSession', sequenceId: 1, request: { client_protocol: 4 } }, c);
  const proxy = await gateway.handle({ method: 'OpenSession', sequenceId: 2, request: { client_protocol: 5, configuration: { proxy: 'x' } } }, c);
  assert.equal(legacy.response.status.statusCode, 3); assert.equal(proxy.response.status.statusCode, 3);
  const first = await gateway.handle({ method: 'OpenSession', sequenceId: 3, request: { client_protocol: 5 } }, c);
  const second = await gateway.handle({ method: 'OpenSession', sequenceId: 4, request: { client_protocol: 5 } }, context('other-credential'));
  assert.equal(first.response.status.statusCode, 0); assert.equal(second.response.status.statusCode, 3);
  first.abort();
  const afterAbort = await gateway.handle({ method: 'OpenSession', sequenceId: 5, request: { client_protocol: 5 } }, c);
  assert.equal(afterAbort.response.status.statusCode, 0); afterAbort.abort();
});

test('DAT-323: session and operation quotas isolate tenants and count the authenticated subject', async () => {
  let clock = 0;
  const gateway = createGateway({
    now: () => clock,
    limits: { sessions: 2, tenantSessions: 2, tenantOperations: 2, subjectOperations: 1, ttlMs: 100, operationTtlMs: 10 },
  });
  const a = context('a');
  const secondCredential = { ...a, binding: 'a-other', poolId: 'other-pool' };
  const sameTenant = { ...a, subject: 'other', binding: 'other' };
  const otherTenant = { ...a, tenantId: 'other-tenant' };
  const open = async (c: typeof a) => {
    const staged = await gateway.handle({ method: 'OpenSession', sequenceId: 1, request: { client_protocol: 5 } }, c);
    staged.commit();
    return staged.response;
  };
  const query = async (c: typeof a, sessionHandle: unknown) => {
    const staged = await gateway.handle({ method: 'ExecuteStatement', sequenceId: 2, request: { sessionHandle, runAsync: true, statement: 'select 1' } }, c);
    staged.commit();
    return staged.response;
  };
  const first = await open(a);
  const second = await open(secondCredential);
  assert.equal((await open(sameTenant)).status.sqlState, 'HY001');
  const independent = await open(otherTenant);
  assert.equal(independent.status.statusCode, 0);

  assert.equal((await query(a, first.sessionHandle)).status.statusCode, 0);
  assert.equal((await query(secondCredential, second.sessionHandle)).status.sqlState, 'HY001');
  assert.equal((await query(otherTenant, independent.sessionHandle)).status.statusCode, 0);

  clock = 10;
  assert.equal((await query(secondCredential, second.sessionHandle)).status.statusCode, 0);
  assert.deepEqual(gateway.stats(), { sessions: 3, operations: 2 });
  gateway.sweep();
  assert.deepEqual(gateway.stats(), { sessions: 3, operations: 1 });
});

test('final cursor is not replayed and metadata is revalidated', async () => {
  let reads = 0, metadataReads = 0;
  const local = { ...ports, execute: async () => ({ id: 'run', state: 'running' }), result: async (_id:string, cursor?:string) => { reads++; return cursor ? { schema: { columns: [{ name: 'x', type: 'integer' }] }, rows: [], page: { nextCursor: null } } : { schema: { columns: [{ name: 'x', type: 'integer' }] }, rows: [[{ type: 'integer', value: '7' }]], page: { nextCursor: null } }; } };
  const gateway = createGateway(); const c = { ...context('a'), ports: local };
  const open = await gateway.handle({ method: 'OpenSession', sequenceId: 1, request: { client_protocol: 5 } }, c); open.commit();
  const run = await gateway.handle({ method: 'ExecuteStatement', sequenceId: 2, request: { sessionHandle: open.response.sessionHandle, runAsync: true, statement: 'select x' } }, c); run.commit(); const operationHandle = run.response.operationHandle;
  const first = await gateway.handle({ method: 'FetchResults', sequenceId: 3, request: { operationHandle, orientation: 0, maxRows: 10 } }, c); first.commit();
  const final = await gateway.handle({ method: 'FetchResults', sequenceId: 4, request: { operationHandle, orientation: 0, maxRows: 10 } }, c); final.commit();
  assert.equal(first.response.results.columns[0].i64Val.values[0].toString(), '7'); assert.equal(final.response.results.columns[0].i64Val.values.length, 0); assert.equal(reads, 2);
});

// DAT-279 (CMP-02): the operation log (FetchResults with fetchType 1), which the impyla asks after GetLog refused and gohive asks for direct.
test('the operation log is one line with the run state, sent again only when it changes or on FETCH_FIRST', async () => {
  let state = 'running';
  const local = { ...ports, execute: async () => ({ id: 'run-1', state: 'running' }), status: async () => ({ state, ...(state === 'failed' ? { errorCode: 'engine_failed' } : {}) }) };
  const gateway = createGateway(); const c = { ...context('a'), ports: local };
  const open = await gateway.handle({ method: 'OpenSession', sequenceId: 1, request: { client_protocol: 5 } }, c); open.commit();
  const run = await gateway.handle({ method: 'ExecuteStatement', sequenceId: 2, request: { sessionHandle: open.response.sessionHandle, runAsync: true, statement: 'select 1' } }, c); run.commit();
  const operationHandle = run.response.operationHandle;
  const log = async (orientation: number, sequenceId: number) => { const out = await gateway.handle({ method: 'FetchResults', sequenceId, request: { operationHandle, orientation, maxRows: 100, fetchType: 1 } }, c); out.commit(); assert.equal(out.response.status.statusCode, 0); return out.response.results.columns[0].stringVal.values as string[]; };
  assert.deepEqual(await log(0, 3), ['Run run-1: running']);
  assert.deepEqual(await log(0, 4), []);
  assert.deepEqual(await log(4, 5), ['Run run-1: running']);
  state = 'failed';
  assert.deepEqual(await log(0, 6), ['Run run-1: failed (engine_failed)']);
  const other = await gateway.handle({ method: 'FetchResults', sequenceId: 7, request: { operationHandle, orientation: 0, maxRows: 100, fetchType: 2 } }, c);
  assert.equal(other.response.status.statusCode, 3); other.abort();
  const backwards = await gateway.handle({ method: 'FetchResults', sequenceId: 8, request: { operationHandle, orientation: 1, maxRows: 100, fetchType: 1 } }, c);
  assert.equal(backwards.response.status.statusCode, 3); backwards.abort();
});

test('backtick identifiers reach the engine double-quoted and USE accepts a backtick schema', async () => {
  const sent: string[] = [], schemas: string[] = [];
  const local = { ...ports, execute: async (sql: string) => { sent.push(sql); return { id: 'r', state: 'running' }; }, checkSchema: async (_catalog: string, schema: string) => { schemas.push(schema); } };
  const gateway = createGateway(); const c = { ...context('a'), ports: local };
  const open = await gateway.handle({ method: 'OpenSession', sequenceId: 1, request: { client_protocol: 5 } }, c); open.commit();
  const sessionHandle = open.response.sessionHandle;
  const use = await gateway.handle({ method: 'ExecuteStatement', sequenceId: 2, request: { sessionHandle, runAsync: true, statement: 'USE `sales_2026`' } }, c);
  assert.equal(use.response.status.statusCode, 0); use.commit();
  const query = await gateway.handle({ method: 'ExecuteStatement', sequenceId: 3, request: { sessionHandle, runAsync: true, statement: "SELECT `regiao` FROM `default`.`vendas` WHERE `regiao` <> '`x`'" } }, c);
  assert.equal(query.response.status.statusCode, 0); query.commit();
  assert.equal(schemas.at(-1), 'sales_2026', 'USE checks the schema named between backticks');
  assert.deepEqual(sent, ['SELECT "regiao" FROM "default"."vendas" WHERE "regiao" <> \'`x`\'']);
});

test('DAT-319: USE has no quadratic cost and continues to accept today\'s forms', async () => {
  const sent: string[] = [], schemas: string[] = [];
  const local = { ...ports, execute: async (sql: string) => { sent.push(sql); return { id: 'r', state: 'running' }; }, checkSchema: async (catalog: string, schema: string) => { schemas.push(`${catalog}.${schema}`); } };
  const gateway = createGateway(); const c = { ...context('a'), ports: local };
  const open = await gateway.handle({ method: 'OpenSession', sequenceId: 1, request: { client_protocol: 5 } }, c); open.commit();
  const sessionHandle = open.response.sessionHandle; let sequenceId = 2;
  const statement = async (text: string) => { const r = await gateway.handle({ method: 'ExecuteStatement', sequenceId: sequenceId++, request: { sessionHandle, runAsync: true, statement: text } }, c); r.commit(); return r; };
  // The forms accepted today: with ';', with spaces before and after, with catalogue, with quotation marks, in any box.
  for (const text of ['USE a.b;', '  use sales_2026  ;  ', 'USE "cat"."sch"', 'use cat.sch ;', 'USE x']) assert.equal((await statement(text)).response.status.statusCode, 0, text);
  // schemas[0] is the standard schema of the session opening itself.
  assert.deepEqual(schemas.slice(1).map(s => s.split('.').at(-1)), ['b', 'sales_2026', 'sch', 'sch', 'x']);
  assert.equal(sent.length, 0, 'no valid USE has been for the engine');
  // The sentence of the report (50 thousand spaces and one x): goes to the engine as SQL, in linear time (the old regex took 6,7 s and locked the process).
  const started = performance.now();
  await statement('use a' + ' '.repeat(50_000) + 'x');
  await statement('use a' + ' ;'.repeat(20_000) + 'x');
  await statement('use a.' + ' '.repeat(90_000) + '"');
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 100, `the 3 pathological phrases took ${Math.round(elapsed)} ms (limit 100 ms)`);
  assert.equal(sent.length, 3, 'the three were to the engine as SQL, not as USE');
  // Too long USE text is not USE (go to the engine, which refuses by syntax).
  await statement('USE ' + 'a'.repeat(400));
  assert.equal(sent.length, 4);
});
