// Focal check: access token and service principal bodies match AccessTokenCreate and ServicePrincipalCreate of the v1 contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tokenBody, principalBody} from '../src/services/console-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
test('token body matches AccessTokenCreate and stays within 366 days', () => {
  const now = Date.parse('2026-10-24T12:00:00Z'), body = tokenBody({name: 'teste-token', lifetimeDays: 366, scopes: [{family: 'ontologia', access: 'read'}, {family: 'aplicacoes', access: 'write'}, {family: 'ontologia', access: 'write'}]}, now);
  assert.ok(check('AccessTokenCreate')(body), JSON.stringify(check('AccessTokenCreate').errors));
  assert.equal(body.scopes.length, 2);
  assert.ok(Date.parse(body.expiresAt) - now <= 366 * 86400000);
});
test('token body refuses bad input', () => {
  const ok = {name: 'x', lifetimeDays: 10, scopes: [{family: 'dados', access: 'read'}]};
  assert.throws(() => tokenBody({...ok, lifetimeDays: 367}));
  assert.throws(() => tokenBody({...ok, lifetimeDays: 0}));
  assert.throws(() => tokenBody({...ok, name: ' '}));
  assert.throws(() => tokenBody({...ok, scopes: []}));
  assert.throws(() => tokenBody({...ok, scopes: [{family: 'nope', access: 'read'}]}));
});
test('service principal body matches ServicePrincipalCreate', () => {
  assert.ok(check('ServicePrincipalCreate')(principalBody(' teste-sp ')), JSON.stringify(check('ServicePrincipalCreate').errors));
  assert.throws(() => principalBody(''));
});

test('Auto-scope tokens (SET-33): over 30 days and starting from every API; the table says observing or narrowed', async () => {
  const now = Date.parse('2026-11-02T00:00:00.000Z');
  const body = tokenBody({name: 'Pipeline', lifetimeDays: 90, scopes: [{family: 'dados', access: 'read'}], autoscope: true}, now);
  assert.ok(check('AccessTokenCreate')(body), JSON.stringify(check('AccessTokenCreate').errors));
  assert.equal(body.autoscope, true);
  assert.deepEqual(body.scopes.map(scope => scope.access), Array(8).fill('write'));
  assert.equal(tokenBody({name: 'Pipeline', lifetimeDays: 90, scopes: [{family: 'dados', access: 'read'}]}, now).autoscope, undefined);
  assert.throws(() => tokenBody({name: 'Curto', lifetimeDays: 30, scopes: [], autoscope: true}, now), /longer than 30 days/);
  const {autoscopeText} = await import('../src/services/console-bodies.js');
  const when = iso => iso.slice(0, 10);
  assert.equal(autoscopeText({autoscope: null}, when), '');
  assert.equal(autoscopeText({autoscope: {observationEndsAt: '2026-12-02T00:00:00.000Z', appliedAt: null}}, when), 'Auto-scope: observing until 2026-12-02');
  assert.equal(autoscopeText({autoscope: {observationEndsAt: '2026-12-02T00:00:00.000Z', appliedAt: '2026-12-03T00:00:00.000Z'}}, when), 'Auto-scoped on 2026-12-03');
  const {developerDialog, tokensTable} = await import('../src/components/developer.js');
  const off = developerDialog({kind: 'token'});
  assert.match(off, /role="switch" aria-checked="false" aria-label="Auto-scope tokens" data-a="developerAutoscope"/);
  assert.doesNotMatch(off, /Not available in this installation yet/);
  assert.match(off, /name="scope-dados"/);
  const on = developerDialog({kind: 'token', autoscope: true, name: 'Pipeline', days: 90});
  assert.match(on, /aria-checked="true"/); assert.doesNotMatch(on, /name="scope-dados"/); assert.match(on, /min="31"/); assert.match(on, /value="Pipeline"/);
  const table = tokensTable([{id: 'credential-a', name: 'Pipeline', scopes: [], autoscope: {observationEndsAt: '2026-12-02T00:00:00.000Z', appliedAt: '2026-12-03T00:00:00.000Z'}, createdAt: '2026-11-02T00:00:00.000Z', expiresAt: '2027-01-31T00:00:00.000Z'}]);
  assert.match(table, /Auto-scoped on/);
});
