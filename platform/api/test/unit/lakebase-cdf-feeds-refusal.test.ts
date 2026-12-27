// DAT-248: The size 429 drops the feed; the full-row 429 only postpones the attempt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { isPermanentRefusal, shortReason } from '../../src/lakebase/cdf-feeds.ts';

test('Datacube Database CDF: short motif preserves text and only collapses spaces', () => {
  assert.equal(shortReason('The function raised KeyError.'), 'The function raised KeyError.');
  assert.equal(shortReason('  a\n\tb   c  '), 'a b c');
  assert.equal(shortReason('x'.repeat(400)).length, 300);
});

test('Datacube Database CDF: classification of refusals to admit', () => {
  assert.equal(isPermanentRefusal(new Refusal(429, 'quota_exceeded', [{ field: 'body.parameters', reason: 'denied' }])), true, 'tamanho: definitivo');
  assert.equal(isPermanentRefusal(new Refusal(429, 'quota_exceeded', [{ field: 'body', reason: 'denied' }])), false, 'fila cheia: passageiro');
  assert.equal(isPermanentRefusal(new Refusal(429, 'quota_exceeded')), false);
  assert.equal(isPermanentRefusal(new Refusal(429, 'quota_exceeded', [{ field: 'body.budget.inputBytes', reason: 'denied' }])), true, 'budget above ceiling: definitive');
  assert.equal(isPermanentRefusal(new Refusal(422, 'invalid_schema', [])), true);
  assert.equal(isPermanentRefusal(new Refusal(503, 'dependency_unavailable', [])), false);
});
