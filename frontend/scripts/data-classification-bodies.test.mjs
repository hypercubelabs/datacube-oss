import test from 'node:test';
import assert from 'node:assert/strict';
import {configBody, canSaveConfig, classifierBody, policyPrefill} from '../src/data/data-classification.js';

test('config: all schemas sends the unchecked ones as excluded', () => {
  assert.deepEqual(configBody({enabled: true, scope: 'all', schemas: ['a', 'b', 'c'], checked: new Set(['a', 'c'])}), {enabled: true, scope: 'all', schemas: [], excludedSchemas: ['b']});
});
test('config: only selected sends the ticked ones and blocks Save when none', () => {
  const draft = {enabled: true, scope: 'selected', schemas: ['a', 'b'], checked: new Set()};
  assert.equal(canSaveConfig(draft), false);
  assert.deepEqual(configBody({...draft, checked: new Set(['b'])}), {enabled: true, scope: 'selected', schemas: ['b']});
});
test('config: off deletes', () => {
  assert.deepEqual(configBody({enabled: false, scope: 'all', schemas: [], checked: new Set()}), {enabled: false});
});
test('classifier body keeps 10 columns at most', () => {
  const columns = Array.from({length: 12}, (_, i) => ({catalog: 'c', schema: 's', table: 't', column: 'x' + i}));
  assert.equal(classifierBody({tagKey: 'k', columns}).columns.length, 10);
});
test('policy prefill masks the class tag', () => {
  const p = policyPrefill('class.email_address', 'lake');
  assert.equal(p.name, 'mask_email_address');
  assert.equal(p.matchColumns[0].condition, "has_tag('class.email_address')");
});
