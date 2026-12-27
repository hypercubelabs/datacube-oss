// Focal check: the bodies of the Share dialog and Permissions tab match the v1 schemas (PermissionsRequest, ItemPermissions).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {permissionsRequest, changeFor, levelsFor, levelLabel} from '../src/services/permissions-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const admin = {kind:'group', id:'admin', displayName:'admin'};
test('sharing sends a body that matches PermissionsRequest', () => {
  const body = permissionsRequest('query', [{principal:admin, level:'view'}]);
  assert.deepEqual(body, {changes:[{principal:{kind:'group', id:'admin'}, level:'view'}]});
  assert.ok(check('PermissionsRequest')(body), JSON.stringify(check('PermissionsRequest').errors));
});
test('changing and revoking a row carry its policyId', () => {
  const edit = permissionsRequest('app', [{principal:admin, level:'edit', policyId:'share-abc'}]);
  const revoke = permissionsRequest('app', [{principal:admin, level:null, policyId:'share-abc'}]);
  assert.equal(edit.changes[0].policyId, 'share-abc');
  assert.equal(revoke.changes[0].level, null);
  for (const body of [edit, revoke]) assert.ok(check('PermissionsRequest')(body), JSON.stringify(check('PermissionsRequest').errors));
});
test('levels follow the item kind and bad bodies are refused before sending', () => {
  assert.deepEqual(levelsFor('alert'), ['view', 'run', 'edit', 'manage']);
  assert.deepEqual(levelsFor('dataset'), ['SELECT', 'MODIFY', 'ALL PRIVILEGES', 'APPLY TAG']);
  assert.throws(() => changeFor('query', {principal:admin, level:'SELECT'}));
  assert.throws(() => changeFor('schema', {principal:admin, level:'view'}));
  assert.throws(() => changeFor('query', {principal:{kind:'service', id:'s'}, level:'view'}));
  assert.throws(() => permissionsRequest('query', []));
  assert.throws(() => permissionsRequest('query', Array.from({length:101}, () => ({principal:admin, level:'view'}))));
  assert.equal(levelLabel('view'), 'Can view');
  assert.equal(levelLabel('SELECT'), 'SELECT');
});
test('the item permissions answer and the principal page match their schemas', () => {
  const grant = (over = {}) => ({policyId:'owner', principal:{kind:'human', id:'sub-1', displayName:'developer@example.invalid'}, level:'manage', operations:['read'], allowedColumns:[], rowFilterDigest:null, purpose:null, inheritedFrom:null, owner:true, editable:false, ...over});
  const perms = {kind:'query', id:'query-20261023-095346', ownerSubjectId:'sub-1', etag:'"abc"', grants:[grant(), grant({policyId:'share-1', principal:admin, level:'view', owner:false, editable:true})]};
  assert.ok(check('ItemPermissions')(perms), JSON.stringify(check('ItemPermissions').errors));
  assert.ok(check('PrincipalPage')({items:[admin], truncated:false}), JSON.stringify(check('PrincipalPage').errors));
});
test('USE CATALOG and USE SCHEMA can be granted where Datacube Catalog grants them, and only there', async () => {
  const {isSupported, presetPrivileges} = await import('../src/services/privileges.js');
  assert.deepEqual(levelsFor('catalog'), ['SELECT', 'MODIFY', 'ALL PRIVILEGES', 'APPLY TAG', 'CREATE VOLUME', 'USE CATALOG', 'USE SCHEMA']);
  assert.deepEqual(levelsFor('schema'), ['SELECT', 'MODIFY', 'ALL PRIVILEGES', 'APPLY TAG', 'CREATE VOLUME', 'CREATE FUNCTION', 'CREATE TABLE', 'USE SCHEMA']);
  // The first level is still the one offered when adding people.
  assert.equal(levelsFor('catalog')[0], 'SELECT');
  assert.deepEqual([isSupported('catalog', 'USE CATALOG'), isSupported('catalog', 'USE SCHEMA'), isSupported('schema', 'USE SCHEMA')], [true, true, true]);
  assert.deepEqual([isSupported('schema', 'USE CATALOG'), isSupported('dataset', 'USE CATALOG'), isSupported('dataset', 'USE SCHEMA')], [false, false, false]);
  assert.deepEqual(presetPrivileges('catalog', 'Data Reader').filter(p => p.startsWith('USE')), ['USE CATALOG', 'USE SCHEMA']);
  for (const [kind, level] of [['catalog', 'USE CATALOG'], ['catalog', 'USE SCHEMA'], ['schema', 'USE SCHEMA']]) {
    const body = permissionsRequest(kind, [{principal:admin, level}]);
    assert.ok(check('PermissionsRequest')(body), JSON.stringify(check('PermissionsRequest').errors));
  }
  assert.throws(() => changeFor('schema', {principal:admin, level:'USE CATALOG'}));
  assert.throws(() => changeFor('dataset', {principal:admin, level:'USE SCHEMA'}));
});
test('CREATE TABLE is a schema privilege, as the workspace catalog defaults grant it', async () => {
  const {isSupported} = await import('../src/services/privileges.js');
  assert.deepEqual([isSupported('schema', 'CREATE TABLE'), isSupported('schema', 'CREATE FUNCTION')], [true, true]);
  assert.deepEqual([isSupported('catalog', 'CREATE TABLE'), isSupported('dataset', 'CREATE TABLE')], [false, false]);
  const body = permissionsRequest('schema', [{principal:{kind:'group', id:'users'}, level:'CREATE TABLE'}]);
  assert.ok(check('PermissionsRequest')(body), JSON.stringify(check('PermissionsRequest').errors));
  assert.throws(() => changeFor('catalog', {principal:admin, level:'CREATE TABLE'}));
});
test('DAT-248 (CAT-31): the grant dialog offers the right set by type and leaves disabled what the server does not guard', async () => {
  const {isSupported, privilegeGroups} = await import('../src/services/privileges.js');
  const offered = kind => privilegeGroups(kind).flatMap(([, list]) => list).filter(privilege => isSupported(kind, privilege)).sort();
  assert.deepEqual(offered('catalog'), ['ALL PRIVILEGES', 'APPLY TAG', 'CREATE FUNCTION', 'CREATE VOLUME', 'MODIFY', 'SELECT', 'USE CATALOG', 'USE SCHEMA'].filter(p => levelsFor('catalog').includes(p)).sort());
  assert.deepEqual(offered('schema'), ['ALL PRIVILEGES', 'APPLY TAG', 'CREATE FUNCTION', 'CREATE TABLE', 'CREATE VOLUME', 'MODIFY', 'SELECT', 'USE SCHEMA']);
  assert.deepEqual(offered('dataset'), ['ALL PRIVILEGES', 'APPLY TAG', 'MODIFY', 'SELECT']);
  assert.deepEqual(offered('volume'), ['APPLY TAG', 'MANAGE', 'READ VOLUME', 'WRITE VOLUME']);
  assert.deepEqual(offered('function'), ['APPLY TAG', 'EXECUTE', 'MANAGE']);
  // What the server does not guard remains visible, but disabled.
  for (const [kind, privilege] of [['catalog', 'BROWSE'], ['schema', 'CREATE SCHEMA'], ['schema', 'CREATE MODEL'], ['dataset', 'REFRESH'], ['catalog', 'READ METADATA']]) {
    if (privilegeGroups(kind).flatMap(([, list]) => list).includes(privilege)) assert.equal(isSupported(kind, privilege), false, `${kind} ${privilege}`);
  }
  for (const [kind, privilege] of [['catalog', 'BROWSE'], ['schema', 'BROWSE'], ['dataset', 'BROWSE'], ['volume', 'BROWSE']]) assert.ok(privilegeGroups(kind).flatMap(([, list]) => list).includes(privilege) && !isSupported(kind, privilege), `${kind} ${privilege} visible and disabled`);
  for (const kind of ['catalog', 'schema', 'dataset', 'volume', 'function']) {
    const body = permissionsRequest(kind, [{principal: admin, level: 'APPLY TAG'}]);
    assert.ok(check('PermissionsRequest')(body), JSON.stringify(check('PermissionsRequest').errors));
  }
  assert.throws(() => changeFor('schema', {principal: admin, level: 'BROWSE'}));
});
