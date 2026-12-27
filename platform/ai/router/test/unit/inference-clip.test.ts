import test from 'node:test';
import assert from 'node:assert/strict';
import { clip, inferenceTextLimit } from '../../src/inference.ts';

// SRV-06 (PR revision "Serving: Edit AI Gateway..."): the writing comes before the cut, for a secret on the limit not escape broken, and the
// text recorded never exceeds the limit (CHECK of the table accepts up to 8100; the writing can stretch the text).
test('inference table: secret within the limit of 8000 characters is written in whole', () => {
  const key = 'sk-proj-AbCdEf0123456789AbCdEf0123456789AbCd';
  const out = clip('x'.repeat(inferenceTextLimit - 15) + ' ' + key + ' ' + 'y'.repeat(100));
  assert.equal(out.truncated, true);
  assert.ok(out.text.length <= inferenceTextLimit);
  assert.ok(!out.text.includes('sk-proj'), 'no piece of the key');
});

test('inference table: many short secrets do not break the limit after writing', () => {
  const out = clip('password=x '.repeat(1500));
  assert.ok(out.text.length <= inferenceTextLimit);
  assert.ok(!/password=x\b/.test(out.text));
  assert.equal(out.truncated, true);
});

test('inference table: short text passes whole, only written', () => {
  assert.deepEqual(clip('olá password=abc123'), { text: 'olá password=[REDACTED]', truncated: false });
});
