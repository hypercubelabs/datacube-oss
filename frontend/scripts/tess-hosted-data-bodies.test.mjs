// Focus check: the "date sent to the cloud model" list of Tess (Settings > Workspace admin > Advanced) reads and writes the
// bodies of GET/PUT /v1/tess/hosted-data-policy: memory has no id, the other needs one, no duplicates, at most 200 items.
import test from 'node:test';
import assert from 'node:assert/strict';
import {policyOf, hostedBody, hostedEtag, addBlock, checkBlocked, hostedError, hostedLabel, HOSTED_MAX} from '../src/services/tess-hosted-data-api.js';

test('an empty policy reads as everything allowed', () => {
  const p = policyOf({version: 0, blocked: [], updatedBy: null, updatedAt: null});
  assert.deepEqual(p, {version: 0, allowHostedData: true, blocked: [], updatedBy: null, updatedAt: null});
  assert.throws(() => policyOf({blocked: []}));
  assert.throws(() => policyOf(null));
});
test('the body keeps kind and id, and memory carries no id', () => {
  const p = policyOf({version: 3, blocked: [{kind: 'object-type', id: 'Order'}, {kind: 'dataset', id: 'd1'}, {kind: 'memory', id: 'x'}, {kind: 'other', id: 'y'}], updatedBy: 'ana', updatedAt: '2026-11-01T10:00:00Z'});
  assert.equal(p.blocked.length, 3); assert.deepEqual(p.blocked[2], {kind: 'memory'});
  assert.deepEqual(hostedBody(p), {allowHostedData: true, blocked: [{kind: 'object-type', id: 'Order'}, {kind: 'dataset', id: 'd1'}, {kind: 'memory'}]});
  assert.equal(hostedEtag(3), '"3"'); assert.equal(hostedEtag(0), '"0"');
});
test('adding refuses what the server would refuse', () => {
  let list = addBlock([], 'object-type', '  Order ');
  assert.deepEqual(list, [{kind: 'object-type', id: 'Order'}]);
  assert.throws(() => addBlock(list, 'object-type', 'Order'), /already/);
  assert.throws(() => addBlock(list, 'dataset', ' '), /identifier/);
  assert.throws(() => addBlock(list, 'dataset', 'x'.repeat(257)), /256/);
  assert.throws(() => addBlock(list, 'bogus', 'a'));
  list = addBlock(list, 'memory', 'ignored'); assert.deepEqual(list[1], {kind: 'memory'});
  assert.throws(() => addBlock(list, 'memory'), /already/);
  const full = Array.from({length: HOSTED_MAX}, (_, i) => ({kind: 'dataset', id: 'd' + i}));
  assert.throws(() => addBlock(full, 'dataset', 'more'), /200/);
  assert.equal(checkBlocked(full), full);
});
test('errors and labels read plainly', () => {
  assert.match(hostedError({status: 409}), /reloaded/); assert.match(hostedError({status: 403}), /admin/);
  assert.match(hostedError({status: 400}), /not accepted/); assert.equal(hostedError(new Error('boom')), 'boom');
  assert.equal(hostedLabel({kind: 'memory'}), 'All Tess memory'); assert.equal(hostedLabel({kind: 'dataset', id: 'd1'}), 'd1');
});
test('the master switch is read and written', () => {
  assert.equal(policyOf({version: 1, allowHostedData: false, blocked: []}).allowHostedData, false);
  assert.equal(policyOf({version: 1, blocked: []}).allowHostedData, true);
  assert.deepEqual(hostedBody({allowHostedData: false, blocked: [{kind: 'memory'}]}), {allowHostedData: false, blocked: [{kind: 'memory'}]});
});
