import test from 'node:test';
import assert from 'node:assert/strict';
import { hiveQuotedIdentifiers, withoutLeadingComments } from '../../src/sql-gateway/hive-sql.ts';

// DAT-279 (CMP-02 and CMP-03): names between the HiveServer2 client crash (Hive JDBC, PyHive, dbt-hive) have seen names in double quotes.
test('backtick identifiers become double-quoted identifiers', () => {
  assert.equal(hiveQuotedIdentifiers('SELECT `regiao`, SUM(`valor`) FROM `default`.`vendas`'), 'SELECT "regiao", SUM("valor") FROM "default"."vendas"');
  assert.equal(hiveQuotedIdentifiers('USE `default`'), 'USE "default"');
  assert.equal(hiveQuotedIdentifiers('select `a``b`, `c"d`'), 'select "a`b", "c""d"');
});

test('text, double-quoted names and comments keep their backticks', () => {
  const sql = "select 'it''s `x`', \"`y`\" -- `z`\n/* `w` */ `q`";
  assert.equal(hiveQuotedIdentifiers(sql), "select 'it''s `x`', \"`y`\" -- `z`\n/* `w` */ \"q\"");
  assert.equal(hiveQuotedIdentifiers('select 1'), 'select 1');
});

test('an unclosed backtick is left as sent, for the engine to refuse', () => {
  assert.equal(hiveQuotedIdentifiers('select `a` from `vendas'), 'select "a" from `vendas');
  assert.equal(hiveQuotedIdentifiers("select 'open"), "select 'open");
});

// dbt opens each query with /*{"app": "dbt", ...} */: the instruction is recognized after the comments from the beginning.
test('leading comments and spaces are skipped to find the statement', () => {
  assert.equal(withoutLeadingComments('/* {"app": "dbt", "node_id": "x"} */\n\n  select regiao from vendas'), 'select regiao from vendas');
  assert.equal(withoutLeadingComments('-- one\n  -- two\nWITH t AS (select 1) select * from t'), 'WITH t AS (select 1) select * from t');
  assert.equal(withoutLeadingComments('select 1 /* tail */'), 'select 1 /* tail */');
  assert.equal(withoutLeadingComments('/* never closed select 1'), '');
  assert.equal(withoutLeadingComments('-- only a comment'), '');
  assert.equal(withoutLeadingComments('-'.repeat(50000) + 'x'), '');
});
