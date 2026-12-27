import test from 'node:test';
import assert from 'node:assert/strict';
import { KeySet } from '../../src/key-set.ts';

test('KeySet finds what came in, refuses the repeated and does not confuse what did not enter, even after growing', () => {
  const set = new KeySet();
  for (let i = 0; i < 20_000; i += 1) assert.equal(set.add(`order:${i}`), true);
  assert.equal(set.add('order:19999'), false);
  assert.equal(set.size, 20_000);
  for (let i = 0; i < 20_000; i += 1) assert.ok(set.has(`order:${i}`) && !set.has(`order:x${i}`));
});
