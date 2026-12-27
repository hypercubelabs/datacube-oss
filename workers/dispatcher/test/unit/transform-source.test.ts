// DAT-102b regression: the dispatcher lia `source` of the expandFunctionCalls result (which returns `sql`); the job left without `source` and the worker left with EXIT_JOB (infra) in every query.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expandFunctionCalls } from '../../../../platform/queries/src/index.ts';
import { transformedJobFields } from '../../src/dispatcher.ts';

test('result of expandFunctionCalls turns source and job udfs', async () => {
  const sql = 'SELECT * FROM "tabela_1" WHERE x > 1';
  const fields = transformedJobFields(await expandFunctionCalls(sql, async () => null, { subject: 's', groups: [] }));
  assert.equal(fields.source, sql);
  assert.deepEqual(fields.udfs, []);
  assert.equal(JSON.parse(JSON.stringify({ v: 1, ...fields })).source, sql);
});

test('result without SQL text is refused instead of generating job without source', () => {
  assert.throws(() => transformedJobFields({ source: 'SELECT 1', udfs: [] } as never), /inválido/);
});
