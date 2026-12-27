import test from 'node:test';
import assert from 'node:assert/strict';
import { expandFunctionCalls, findFunctionCalls, pythonUdfRuntime, revalidateDependencies, validateFunctionCalls } from '../../src/sqlfunctions.ts';
import type { CallableFunction } from '@datacube/catalog';

const fns: Record<string, CallableFunction> = {
  'c.s.mask': { name: 'c.s.mask', language: 'sql', parameters: [{ name: 'v', type: 'string' }], returnType: 'string', expression: "CASE WHEN is_account_group_member('admins') THEN v ELSE '***' END", digest: 'd1' },
  'c.s.up': { name: 'c.s.up', language: 'sql', parameters: [{ name: 'a', type: 'string' }, { name: 'b', type: 'string' }], returnType: 'string', expression: 'concat(upper(a), b)', digest: 'd2' },
  'c.s.py': { name: 'c.s.py', language: 'python', parameters: [{ name: 'a', type: 'string' }], returnType: 'string', expression: 'return a', digest: 'd3' },
  'c.s.batch': { name: 'c.s.batch', language: 'python', parameters: [{ name: 'x', type: 'double' }], returnType: 'double', expression: 'def f(it):\n    for s in it:\n        yield s * 2\n', digest: 'd4', runtime: 'python-3.12-data@1', parameterStyle: 'pandas', handler: 'f' },
  'c.s.row': { name: 'c.s.row', language: 'python', parameters: [{ name: 'x', type: 'integer' }], returnType: 'integer', expression: 'return x + 1', digest: 'd5', runtime: 'python-3.12-data@1', parameterStyle: 'row' },
  'c.s.other': { name: 'c.s.other', language: 'python', parameters: [{ name: 'x', type: 'integer' }], returnType: 'integer', expression: 'return x', digest: 'd6', runtime: 'python-3.12-data@2', parameterStyle: 'row' },
};
fns['c.s.typed'] = { name: 'c.s.typed', language: 'python', parameters: [{ name: 'a', type: 'integer', sqlType: 'INTEGER' }, { name: 'b', type: 'integer', sqlType: 'BIGINT' }, { name: 'd', type: 'decimal', sqlType: 'DECIMAL(10,2)' }, { name: 'e', type: 'decimal' }], returnType: 'integer', returnSqlType: 'INTEGER', expression: 'return a', digest: 'd7', runtime: 'python-3.12-data@1', parameterStyle: 'row' };
const lookup = async (n: string) => fns[n] ?? null;
const caller = { subject: 'ana', groups: ['admins'] };

test('Save CREATE FUNCTION does not call the declared target; body calls retain validation', async () => {
  for (const prefix of ['CREATE FUNCTION', 'CREATE OR REPLACE /* definição */ FUNCTION']) {
    const sql = `${prefix} c.s.nova(v STRING) RETURNS STRING RETURN c.s.mask(v)`;
    assert.deepEqual(findFunctionCalls(sql).map(call => call.parts.join('.')), ['c.s.mask']);
    assert.equal(await validateFunctionCalls(sql, lookup, {catalog: 'c'}), sql);
  }
  await assert.rejects(validateFunctionCalls('CREATE FUNCTION c.s.nova(v STRING) RETURNS STRING RETURN c.s.nada(v)', lookup, {catalog: 'c'}), (e: {status: number; extras?: {message?: string}}) => e.status === 404 && /`nada`/.test(e.extras?.message ?? ''));
});

test('finds three- and two-part calls and ignores table function', () => {
  const calls = findFunctionCalls("SELECT c.s.up(a, 'x,y') FROM read_csv('f') JOIN c.s.tab ON 1=1 WHERE s.f(1)");
  assert.deepEqual(calls.map(c => c.parts.join('.')), ['c.s.up', 's.f']);
  assert.equal(calls[0]!.args.length, 2);
});
test('in the execution, add the expression with the groups and the user of QUEM EXECUTA (the same query, another result)', async () => {
  const sql = "SELECT c.s.mask(c.s.up(name, 'z')) FROM t";
  const out = await expandFunctionCalls(sql, lookup, caller);
  assert.ok(out.sql.includes("CASE WHEN TRUE THEN CAST((CAST(concat(upper(CAST((name) AS VARCHAR)), CAST(('z') AS VARCHAR)) AS VARCHAR)) AS VARCHAR) ELSE '***' END"));
  assert.deepEqual(out.udfs, []);
  const other = await expandFunctionCalls(sql, lookup, { subject: 'bia', groups: [] });
  assert.match(other.sql, /WHEN FALSE THEN/);
});
test('Python function turns registered UDF (dc_udf_N name) and the call gets arguments', async () => {
  await assert.rejects(expandFunctionCalls('SELECT c.s.py(a) FROM t', lookup, caller), (e: { status: number }) => e.status === 422);
  const out = await expandFunctionCalls('SELECT c.s.py(a), c.s.py(b) FROM t', lookup, caller, { pythonUdfs: true });
  assert.equal(out.sql, 'SELECT dc_udf_1(a), dc_udf_1(b) FROM t');
  assert.deepEqual(out.udfs, [{ name: 'dc_udf_1', argNames: ['a'], params: ['VARCHAR'], returns: 'VARCHAR', source: 'return a', fullName: 'c.s.py' }]);
  await assert.rejects(expandFunctionCalls('SELECT c.s.py(a, b) FROM t', lookup, caller, { pythonUdfs: true }), (e: { status: number }) => e.status === 400);
});
test('UDF Python batch (PARAMETER STYLE PANDAS) takes HANDLER; only runs on the runtime engine in which it was recorded', async () => {
  const out = await expandFunctionCalls('SELECT c.s.batch(v), c.s.row(n) FROM t', lookup, caller, { pythonUdfs: true, pythonRuntime: 'python-3.12-data@1' });
  assert.equal(out.sql, 'SELECT dc_udf_2(v), dc_udf_1(n) FROM t');
  assert.deepEqual(out.udfs, [
    { name: 'dc_udf_1', argNames: ['x'], params: ['BIGINT'], returns: 'BIGINT', source: 'return x + 1', fullName: 'c.s.row' },
    { name: 'dc_udf_2', argNames: ['x'], params: ['DOUBLE'], returns: 'DOUBLE', source: 'def f(it):\n    for s in it:\n        yield s * 2\n', style: 'pandas', handler: 'f', fullName: 'c.s.batch' },
  ]);
  await assert.rejects(expandFunctionCalls('SELECT c.s.other(n) FROM t', lookup, caller, { pythonUdfs: true, pythonRuntime: 'python-3.12-data@1' }), (e: { status: number }) => e.status === 422);
  // Before submitting: the UDF runtime of the query decides the engine; without UDF Python, none; two runtimes in the same query, refuses.
  assert.equal(await pythonUdfRuntime('SELECT c.s.batch(v), c.s.row(n), c.s.mask(s) FROM t', lookup), 'python-3.12-data@1');
  assert.equal(await pythonUdfRuntime('SELECT c.s.mask(s) FROM t', lookup), null);
  await assert.rejects(pythonUdfRuntime('SELECT c.s.row(n), c.s.other(n) FROM t', lookup), (e: { status: number }) => e.status === 422);
});
test('save: nonexistent (or without EXECUTE) = ROUTINE_NOT_FOUND; two parts have become full name; the text guard the call', async () => {
  await assert.rejects(validateFunctionCalls('SELECT c.s.nada(1) FROM t', lookup, { catalog: 'c' }), (e: { status: number; extras?: { message?: string } }) => e.status === 404 && /ROUTINE_NOT_FOUND/.test(e.extras?.message ?? ''));
  assert.equal(await validateFunctionCalls('SELECT s.up(a, b), x.y(1) FROM t', lookup, { catalog: 'c' }), 'SELECT c.s.up(a, b), x.y(1) FROM t');
});
test('on execution: deleted or without EXECUTE = UC_DEPENDENCY_DOES_NOT_EXIST', async () => {
  assert.equal(await revalidateDependencies('SELECT c.s.mask(x) FROM t', lookup), null);
  assert.match((await revalidateDependencies('SELECT c.s.mask(x) FROM t', async () => null))!.extras?.message ?? '', /^UC_DEPENDENCY_DOES_NOT_EXIST/);
  await assert.rejects(expandFunctionCalls('SELECT c.s.nada(1) FROM t', lookup, caller), (e: { status: number; extras?: { message?: string } }) => /^UC_DEPENDENCY_DOES_NOT_EXIST/.test(e.extras?.message ?? ''));
});
test('DAT-156: UDF Python takes the declared SQL type (INT, DECIMAL(p,s)) and the full name; function without sqlType follows with BIGINT and DECIMAL(38,10)', async () => {
  const out = await expandFunctionCalls('SELECT c.s.typed(a, b, d, e) FROM t', lookup, caller, { pythonUdfs: true, pythonRuntime: 'python-3.12-data@1' });
  assert.deepEqual(out.udfs[0]!.params, ['INTEGER', 'BIGINT', 'DECIMAL(10,2)', 'DECIMAL(38,10)']);
  assert.equal(out.udfs[0]!.returns, 'INTEGER');
  assert.equal(out.udfs[0]!.fullName, 'c.s.typed');
});
