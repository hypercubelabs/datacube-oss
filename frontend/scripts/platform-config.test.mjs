// DAT-179 T7: Platform configuration linked to the actual API: bodies match with schema v1, errors saw the right warning, secret never appears on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {setBody, revokeBody, rollbackBody, validateValue, errorCode, markRevoked} from '../src/services/platform-config-bodies.js';
import {renderPlatformConfig, newPlatformState, pending} from '../src/components/platform-config.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));

const field = (key, over = {}) => ({key, group: 'tess_model', label: 'Model', kind: 'text', apply: 'reload', envName: 'DATACUBE_PLATFORM_X', value: 'm1', secretConfigured: false, origin: 'admin', locked: false, version: 1, updatedBy: 'u1', updatedAt: '2026-11-02T10:00:00.000Z', pendingApply: false, pendingAction: null, ...over});

test('the bodies follow schema v1 and the version seen goes together', () => {
  ok('PlatformConfigSetRequest', setBody({kind: 'text'}, ' novo ', 3));
  assert.equal(setBody({kind: 'text'}, ' novo ', 3).value, 'novo');
  assert.equal(setBody({kind: 'secret'}, 'abc', 0).value, 'abc');
  ok('PlatformConfigRevokeRequest', revokeBody(2));
  ok('PlatformConfigRollbackRequest', rollbackBody(1, 2));
});

test('Wrong format is refused before call', () => {
  assert.equal(validateValue('number', '99999'), 'number');
  assert.equal(validateValue('url', 'http://x.example.com'), 'url');
  assert.equal(validateValue('email', 'sem-arroba'), 'email');
  assert.equal(validateValue('secret', 'com espaço'), 'secret');
  assert.equal(validateValue('text', '  '), 'required');
  assert.throws(() => setBody({kind: 'number'}, '0', 1), /number/);
});

test('server errors saw the right warning', () => {
  assert.equal(errorCode({status: 403}, 'set', field('a')), 'forbidden');
  assert.equal(errorCode({status: 409, code: 'revision_conflict'}, 'set', field('a')), 'conflict');
  assert.equal(errorCode({status: 409, code: 'invalid_transition'}, 'set', field('a', {locked: true})), 'locked');
  assert.equal(errorCode({status: 409, code: 'invalid_transition'}, 'revoke', field('a', {kind: 'secret'})), 'nosecret');
  assert.equal(errorCode({status: 409, code: 'invalid_transition'}, 'revoke', field('a')), 'nothing');
  assert.equal(errorCode({status: 409, code: 'invalid_transition'}, 'rollback', field('a')), 'revoked');
  assert.equal(errorCode({status: 422}, 'set', field('a', {kind: 'secret'})), 'credential');
  assert.equal(errorCode({status: 503}, 'set', field('a')), 'unavailable');
});

test('rotation: only the newest revision of the secret remains valid', () => {
  const items = [{version: 3, secretConfigured: true}, {version: 2, secretConfigured: false}, {version: 1, secretConfigured: true}];
  assert.deepEqual(markRevoked(items, true).map(i => i.revoked), [false, false, true]);
  assert.deepEqual(markRevoked(items, false).map(i => i.revoked), [true, false, true]);
});

test('the screen shows .env\'s origin locked, secret only as Configured and the to-do track', () => {
  const s = newPlatformState();
  s.loading = false;
  s.fields = [
    field('tess.model.name', {value: 'modelo-x', pendingApply: true, pendingAction: 'reload'}),
    field('tess.model.api_key', {kind: 'secret', value: null, secretConfigured: true, origin: 'env', locked: true, envName: 'DATACUBE_PLATFORM_TESS_MODEL_API_KEY'}),
    field('email.smtp_host', {group: 'email', apply: 'restart', pendingApply: true, pendingAction: 'restart'}),
  ];
  const html = renderPlatformConfig(s);
  assert.match(html, /DATACUBE_PLATFORM_TESS_MODEL_API_KEY/);
  assert.match(html, /Configured/);
  assert.match(html, /Changes waiting to apply/);
  assert.deepEqual([pending(s).reload.length, pending(s).restart.length], [1, 1]);
  assert.ok(!/Demonstration|Demo controls/.test(html));
  assert.match(html, /disabled title="Set by DATACUBE_PLATFORM_TESS_MODEL_API_KEY/);
});

test('workspace admin receives refusal with clear message', () => {
  const s = newPlatformState();
  s.loading = false; s.forbidden = true;
  assert.match(renderPlatformConfig(s), /Installation administrator only/);
});
