import test from 'node:test';
import assert from 'node:assert/strict';
import { deterministicSql } from '../../src/cache.ts';

test('cache only accepts SELECT deterministic; text and comments do not pretend volatility', () => {
  assert.equal(deterministicSql("SELECT 'now()' AS texto /* random() */ FROM pedidos"), true);
  assert.equal(deterministicSql('WITH x AS (SELECT * FROM pedidos) SELECT * FROM x'), true);
  assert.equal(deterministicSql('SELECT now() FROM pedidos'), false);
  assert.equal(deterministicSql('SELECT "random"() FROM pedidos'), false);
  assert.equal(deterministicSql("SELECT E'it\\'s' AS note, random() FROM pedidos"), false);
  assert.equal(deterministicSql("SELECT $$now() /* random() */$$ AS note FROM pedidos"), true);
  assert.equal(deterministicSql('SELECT /* nested /* inner */ comment */ random() FROM pedidos'), false);
  assert.equal(deterministicSql('SELECT mystery_udf(valor) FROM pedidos'), false);
  assert.equal(deterministicSql('SELECT catalogo.sum(valor) FROM pedidos'), false);
  assert.equal(deterministicSql('SELECT * FROM pedidos USING SAMPLE 5'), false);
  assert.equal(deterministicSql('SELECT * FROM pedidos TABLESAMPLE BERNOULLI (10 PERCENT)'), false);
  assert.equal(deterministicSql('SELECT * FROM read_csv(\'https://fora\')'), false);
  assert.equal(deterministicSql('DELETE FROM pedidos'), false);
  assert.equal(deterministicSql('SELECT /* sem fechar'), false);
});
