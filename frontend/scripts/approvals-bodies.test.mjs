// DAT-136: the Approvals inbox sends each decision to the owner of the origin with bodies that match the v1 contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {inboxPath, decisionRequest, changeLines, requesterText} from '../src/services/approvals-bodies.js';
import {APR} from '../src/core/approvals-strings.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const valid = JSON.parse(readFileSync(new URL('../../contracts/fixtures/valid.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const accepts = (name, value) => assert.ok(check(name)(value), JSON.stringify(check(name).errors));
const action = valid.ApprovalInboxItem;
const memory = {...action, origin: 'memory', ref: {...action.ref, kind: 'memory', id: 'mem-1'}, previewDigest: null, inputDigest: null, changes: [{typeId: null, objectId: null, property: null, proposed: null, text: 'Always confirm the carrier'}]};

test('the inbox query is built from the filters and refuses unknown ones', () => {
  assert.equal(inboxPath(), '/v1/approval-inbox?state=pending&limit=20');
  assert.equal(inboxPath({origin: 'memory', state: 'rejected', cursor: 'abc', limit: 5}), '/v1/approval-inbox?state=rejected&limit=5&origin=memory&cursor=abc');
  assert.throws(() => inboxPath({origin: 'invoice'}));
  assert.throws(() => inboxPath({state: 'all'}));
});

test('the fixtures of the page and the item are valid for the contract', () => {
  accepts('ApprovalInboxItem', action);
  accepts('ApprovalInboxItem', memory);
  accepts('ApprovalInboxPage', valid.ApprovalInboxPage);
});

test('an Action proposal is decided at Actions with the preview, the input and the reason', () => {
  const r = decisionRequest(action, 'approve', '  Checked with the carrier ');
  assert.equal(r.path, '/v1/action-proposals/proposal-1/approval');
  assert.equal(r.etag, '"1"');
  assert.deepEqual(r.body, {previewDigest: action.previewDigest, inputDigest: action.inputDigest, decision: 'approve', apply: true, reason: 'Checked with the carrier'});
  accepts('ApprovalRequest', r.body);
  const bare = decisionRequest(action, 'reject');
  assert.equal('reason' in bare.body, false);
  accepts('ApprovalRequest', bare.body);
});

test('a memory is decided at Tess; the body is only the optional reason', () => {
  const a = decisionRequest(memory, 'approve', 'Useful rule');
  assert.equal(a.path, '/v1/memories/mem-1/approve');
  assert.deepEqual(a.body, {reason: 'Useful rule'});
  accepts('MemoryDecisionRequest', a.body);
  const r = decisionRequest(memory, 'reject');
  assert.equal(r.path, '/v1/memories/mem-1/reject');
  assert.deepEqual(r.body, {});
  accepts('MemoryDecisionRequest', r.body);
});

test('only pending items that the server marked as decidable can be decided', () => {
  assert.throws(() => decisionRequest({...action, state: 'approved'}, 'approve'));
  assert.throws(() => decisionRequest({...action, canDecide: false}, 'approve'));
  assert.throws(() => decisionRequest({...action, previewDigest: null}, 'approve'));
  assert.throws(() => decisionRequest(action, 'revoke'));
  assert.throws(() => decisionRequest({...action, ref: {...action.ref, id: '../x'}}, 'approve'));
  assert.equal(decisionRequest(action, 'approve', 'x'.repeat(900)).body.reason.length, 500);
});

test('change lines and the requester read well, including the automation that proposed', () => {
  assert.deepEqual(changeLines(action), [{kind: 'property', typeId: 'climate_reading', objectId: 'climate_reading:R-8', property: 'status', value: 'Needs inspection'}]);
  assert.deepEqual(changeLines(memory), [{kind: 'text', text: 'Always confirm the carrier'}]);
  const who = id => id === 'ana' ? 'Ana' : id;
  assert.equal(requesterText(action, who, APR), 'Automation "High humidity: propose inspection" · Ana');
  assert.equal(requesterText({requestedBy: {kind: 'tess', subjectId: 'ana', automation: null}}, who, APR), 'Tess · Ana');
  assert.equal(requesterText({requestedBy: {kind: 'person', subjectId: 'ana', automation: null}}, who, APR), 'Ana');
});
