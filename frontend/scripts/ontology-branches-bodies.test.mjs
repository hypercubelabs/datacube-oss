// DAT-131: pure helpers of ontology branches (paths, bodies, preview cells) against the contract schemas.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import {listPath, branchPath, resourcePath, createBody, reviewBody, rebaseBody, previewRows, cellText, cleanName, isLive, showValue, groupFields, isStale} from '../src/services/ontology-branches-bodies.js';

const schema = JSON.parse(fs.readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true}); addFormats(ajv); ajv.addSchema(schema);
const valid = name => { const v = ajv.getSchema(`${schema.$id}#/$defs/${name}`); assert(v, name); return v; };

test('paths are built from checked identifiers only', () => {
  assert.equal(listPath({state: 'in_review'}), '/v1/ontology-branches?limit=50&state=in_review');
  assert.throws(() => listPath({state: 'bogus'}));
  assert.equal(branchPath('br-1', '/diff'), '/v1/ontology-branches/br-1/diff');
  assert.equal(resourcePath('br-1', 'object-type', 'order'), '/v1/ontology-branches/br-1/resources/object-type/order');
  assert.throws(() => resourcePath('br-1', 'dataset', 'x'));
  assert.throws(() => branchPath('../etc'));
});
test('bodies match the contract', () => {
  assert(valid('OntologyBranchRequest')(createBody('  Add field ', 'try it')));
  assert.throws(() => createBody('Main'));
  assert.equal(cleanName('x'.repeat(81)), '');
  assert(valid('OntologyBranchReviewRequest')(reviewBody('approve', 'ok')));
  assert(valid('OntologyBranchReviewRequest')(reviewBody('request-changes')));
  assert.throws(() => reviewBody('maybe'));
  const diff = {resources: [{resourceKind: 'object-type', resourceId: 'order', conflict: true}, {resourceKind: 'interface', resourceId: 'acervo', conflict: false}]};
  const rebase = rebaseBody(diff, {'object-type/order': 'take-main'});
  assert.deepEqual(rebase, {resolutions: [{resourceKind: 'object-type', resourceId: 'order', choice: 'take-main'}]});
  assert(valid('OntologyBranchRebaseRequest')(rebase));
});
test('state rules and display helpers', () => {
  assert(isLive('approved')); assert(!isLive('merged')); assert(!isLive('discarded'));
  assert(isStale({conflictCount: 1})); assert(!isStale({conflictCount: 0}));
  assert.equal(showValue('"Order"'), 'Order'); assert.equal(showValue('3'), '3'); assert.equal(showValue(null), '—');
  assert.deepEqual(groupFields([1, 2, 3], 2), {shown: [1, 2], hidden: 1});
  assert.equal(cellText({type: 'null', value: null}), ''); assert.equal(cellText({type: 'integer', value: '5'}), '5');
  const rows = previewRows({columns: [{name: 'a'}, {name: 'b'}], rows: [{key: 'k', properties: {a: {type: 'string', value: 'x'}}}]});
  assert.deepEqual(rows, [{key: 'k', cells: ['x', '']}]);
});
