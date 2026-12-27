// B5 (DAT-248): the top of Tess uses real data. Suggestions come from Catalog tables; without table, it is worth the default text.
import test from 'node:test';
import assert from 'node:assert/strict';
import {promptsFor, genieOneTopo, COMPOSER_HINT} from '../src/services/genie-one-topo.js';

test('suggestions are built only from real table names, up to three tables', () => {
  const tables = [{catalog:'main', schema:'sales', name:'orders'}, {catalog:'system', schema:'x', name:'hidden'}, {catalog:'main', schema:'sales', name:'orders'}, {catalog:'main', schema:'ops', name:'runs'}, {catalog:'a', schema:'b', name:'c'}, {catalog:'a', schema:'b', name:'d'}];
  const prompts = promptsFor(tables);
  assert.equal(prompts.length, 6);
  assert.ok(prompts.every(text => /main\.sales\.orders|main\.ops\.runs|a\.b\.c/.test(text)));
  assert.ok(!prompts.some(text => text.includes('hidden') || text.includes('a.b.d')));
});

test('no tables means no invented suggestion: the default hint stays', () => {
  assert.deepEqual(promptsFor([]), []);
  assert.deepEqual(promptsFor(undefined), []);
  assert.equal(genieOneTopo.hint(3), COMPOSER_HINT);
  assert.equal(genieOneTopo.prompts().length, 0);
});
