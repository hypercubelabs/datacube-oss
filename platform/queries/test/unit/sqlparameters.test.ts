import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { parameterizeSql } from '../../src/sqlparameters.ts';

test('parameterizeSql only rewrites declared placeholders outside literal, identifiers and comments', () => {
  const sql = "SELECT {{region}}, :limit, $active, ' :fake {{fake}} $fake ', \"$name\" -- :comment\n/* outer :ignore /* {{nested}} */ */ WHERE value::text = $$:body {{body}}$$";
  const result = parameterizeSql(sql, ['region', 'limit', 'active']);
  assert.equal(result.sql, "SELECT $region, $limit, $active, ' :fake {{fake}} $fake ', \"$name\" -- :comment\n/* outer :ignore /* {{nested}} */ */ WHERE value::text = $$:body {{body}}$$");
  assert.deepEqual(result.names.sort(), ['active', 'limit', 'region']);
});

test('parameterizeSql refuses unknown parameters and incomplete syntax before sending SQL to the worker', () => {
  const long = `:${'a'.repeat(65)}`;
  for (const sql of ['SELECT :other', 'SELECT {{bad', 'SELECT $1', "SELECT 'unclosed", "SELECT E':fake'", long]) {
    assert.throws(() => parameterizeSql(sql, ['known']), (error: unknown) => error instanceof Refusal && error.status === 400);
  }
});

test('parameterizeSql preserves duplicate quotes and dollar quotes with tag', () => {
  const sql = "SELECT 'it''s :not', $tag$ {{not}} :not $tag$, :ok";
  assert.equal(parameterizeSql(sql, ['ok']).sql, "SELECT 'it''s :not', $tag$ {{not}} :not $tag$, $ok");
});
