// Focal check: the Security tab of an object type reads and writes the real permissions (ItemPermissions, PermissionsRequest)
// with the Foundry roles Viewer, Editor and Owner; the access policy is the role of the group "users".
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {permissionsRequest, levelsFor} from '../src/services/permissions-api.js';
import {policyOf, rowsOf, canManage, candidatesOf, policyChange, roleChange, POLICY_LEVEL} from '../src/services/ontology-security.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const ok = (name, body) => assert.ok(check(name)(body), JSON.stringify(check(name).errors));
const etag = '"' + 'a'.repeat(64) + '"';
const grant = (kind, id, level, extra = {}) => ({policyId:`share-${id}`, principal:{kind, id, displayName:id}, level, operations:['read'], allowedColumns:['deliveryId'], rowFilterDigest:null, purpose:null, inheritedFrom:null, editable:true, owner:false, ...extra});
const owner = grant('human', 'modeler', 'manage', {policyId:'owner-read-type-delivery', owner:true, editable:false});
const page = grants => ({kind:'object-type', id:'delivery', ownerSubjectId:'modeler', etag, grants});
const me = (subjectId, groups = ['users']) => ({subjectId, groups});

test('the tab reads ItemPermissions of kind object-type with the Viewer, Editor and Owner levels', () => {
  assert.deepEqual(levelsFor('object-type'), ['view', 'edit', 'manage']);
  ok('ItemPermissions', page([owner, grant('human', 'uma', 'edit'), grant('group', 'users', 'view')]));
});
test('the access policy is the role of the group users and is not a row of the table', () => {
  assert.equal(policyOf(page([owner])), 'Restricted');
  assert.equal(policyOf(page([owner, grant('group', 'users', 'view')])), 'Organization');
  assert.equal(policyOf(page([owner, grant('group', 'users', 'edit')])), 'Open');
  const rows = rowsOf(page([grant('human', 'uma', 'edit'), owner, grant('group', 'users', 'view'), grant('group', 'curadores', 'view', {inheritedFrom:{kind:'folder', id:'x'}})]));
  assert.deepEqual(rows.map(g => g.principal.id), ['modeler', 'uma']);
});
test('who may change access: the owner, a workspace admin or an Owner (also through a group)', () => {
  const data = page([owner, grant('group', 'curadores', 'manage'), grant('human', 'vera', 'view')]);
  assert.equal(canManage(data, me('modeler'), false), true);
  assert.equal(canManage(data, me('carol', ['admin', 'users']), true), true);
  assert.equal(canManage(data, me('beto', ['curadores', 'users']), false), true);
  assert.equal(canManage(data, me('vera'), false), false);
  assert.equal(canManage(null, me('modeler'), true), false);
});
test('the add list leaves out the owner, people already listed, services and the group users', () => {
  const principals = [{kind:'human', id:'modeler'}, {kind:'human', id:'uma'}, {kind:'human', id:'beto'}, {kind:'group', id:'users'}, {kind:'group', id:'curadores'}, {kind:'service', id:'svc'}];
  assert.deepEqual(candidatesOf(page([owner, grant('human', 'uma', 'view')]), principals).map(p => p.id), ['beto', 'curadores']);
});
test('every change is a valid PermissionsRequest: the policy, a new role, a role change and a removal', () => {
  const data = page([owner, grant('human', 'uma', 'view'), grant('group', 'users', 'view')]);
  const changes = [
    policyChange(page([owner]), 'Organization'),
    policyChange(data, 'Open'),
    policyChange(data, 'Restricted'),
    roleChange(data, {kind:'group', id:'curadores'}, 'edit'),
    roleChange(data, {kind:'human', id:'uma'}, 'manage'),
    roleChange(data, {kind:'human', id:'uma'}, null),
  ];
  assert.deepEqual(changes[0], {principal:{kind:'group', id:'users'}, level:'view'});
  assert.deepEqual(changes[1], {principal:{kind:'group', id:'users'}, level:'edit', policyId:'share-users'});
  assert.deepEqual(changes[2], {principal:{kind:'group', id:'users'}, level:null, policyId:'share-users'});
  assert.deepEqual(changes[3], {principal:{kind:'group', id:'curadores'}, level:'edit'});
  assert.deepEqual(changes[4], {principal:{kind:'human', id:'uma'}, level:'manage', policyId:'share-uma'});
  assert.deepEqual(changes[5], {principal:{kind:'human', id:'uma'}, level:null, policyId:'share-uma'});
  for (const change of changes) ok('PermissionsRequest', permissionsRequest('object-type', [change]));
});
test('nothing is sent when nothing changes, and unknown values are refused before sending', () => {
  assert.equal(policyChange(page([owner]), 'Restricted'), null);
  assert.equal(policyChange(page([owner, grant('group', 'users', 'view')]), 'Organization'), null);
  assert.equal(roleChange(page([owner]), {kind:'human', id:'nina'}, null), null);
  assert.throws(() => policyChange(page([owner]), 'Everyone'));
  assert.throws(() => roleChange(page([owner]), {kind:'human', id:'nina'}, 'Viewer'));
  assert.deepEqual(Object.keys(POLICY_LEVEL), ['Restricted', 'Organization', 'Open']);
});
test('Add gives the role chosen next to the person (Viewer by default) and the trash removes the row with its policyId', () => {
  const data = page([owner, grant('human', 'uma', 'view')]);
  const add = roleChange(data, {kind:'human', id:'vera'}, 'edit'), remove = roleChange(data, {kind:'human', id:'uma'}, null);
  assert.deepEqual(add, {principal:{kind:'human', id:'vera'}, level:'edit'});
  assert.deepEqual(remove, {principal:{kind:'human', id:'uma'}, level:null, policyId:'share-uma'});
  for (const change of [add, remove]) ok('PermissionsRequest', permissionsRequest('object-type', [change]));
  // The controls are no longer on the list of controls disabled as "Not available in this installation yet".
  const routes = readFileSync(new URL('../src/pages/dx-routes.js', import.meta.url), 'utf8');
  const blocked = [...routes.match(/const BLOCKED_ACTIONS=Object\.freeze\(\[([\s\S]*?)\]\)/)[1].matchAll(/'(\w+)'/g)].map(m => m[1]);
  assert.ok(blocked.includes('ActSecDel'));
  assert.ok(!blocked.includes('SecAdd') && !blocked.includes('SecDel'));
});
