// DAT-353: The sample refused for lack of vacancy cannot become "without reading permission".
import test from 'node:test';
import assert from 'node:assert/strict';
import { refusedSample } from '../../src/data-classification-runtime.ts';

test('sample refusal: only 403 and 404 talk about access', () => {
  for (const status of [403, 404]) assert.deepEqual(refusedSample({ status, code: 'not_found' }), { status: 'denied' });
  for (const status of [429, 503]) assert.deepEqual(refusedSample({ status, code: 'quota_exceeded' }), { status: 'busy' });
  assert.deepEqual(refusedSample({ status: 422, code: 'capability_unsupported' }), { status: 'failed', message: 'capability_unsupported' });
});
