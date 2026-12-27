// Focal check: the model of Tess (Settings > Workspace admin > Advanced) writes provider, model and the policy "default" with bodies
// that match the v1 schemas; the key is only the write-only `apiKey`; a fixed policy pins every mode to the model.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tessBodies, tessPolicy, checkForm, statusOf, testResult, TEST_REASONS, TESS_ID} from '../src/services/tess-model-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };
const ref = (kind, id, version = 'v1') => ({tenantId:'t', workspaceId:'w', kind, id, version});

test('provider, model and policy bodies match the contract for both providers', () => {
  for (const [vendor, model] of [['anthropic', 'claude-sonnet-4-5'], ['openai', 'gpt-4.1']]) {
    const bodies = tessBodies({vendor, model, apiKey:'sk-test-not-real'}, ref('provider', TESS_ID));
    ok('ProviderRequest', bodies.provider); ok('ModelRequest', bodies.model);
    assert.equal(bodies.provider.id, TESS_ID); assert.equal(bodies.provider.apiKey, 'sk-test-not-real');
    assert.ok(!('apiKey' in tessBodies({vendor, model, apiKey:''}, ref('provider', TESS_ID)).provider));
    const policy = tessPolicy(null, ref('model', TESS_ID));
    ok('RoutingPolicyRequest', policy);
    assert.equal(policy.id, 'default'); assert.deepEqual(policy.rules.pinnedByMode, {ask:TESS_ID, explain:TESS_ID, act:TESS_ID});
    const again = tessPolicy({...policy, allowedModels:[ref('model', 'old')], mode:'automatic'}, ref('model', TESS_ID, 'v2'));
    ok('RoutingPolicyRequest', again); assert.equal(again.mode, 'automatic'); assert.equal(again.allowedModels.length, 2);
  }
});
test('the form refuses what the server would refuse and keeps the saved key', () => {
  assert.throws(() => checkForm({vendor:'custom', model:'m', apiKey:'k'}, null));
  assert.throws(() => checkForm({vendor:'anthropic', model:'', apiKey:'k'}, null));
  assert.throws(() => checkForm({vendor:'anthropic', model:'m', apiKey:''}, null));
  const saved = {provider:{endpoint:'https://api.anthropic.com/v1', kind:'hosted'}};
  assert.doesNotThrow(() => checkForm({vendor:'anthropic', model:'claude-opus-4-5', apiKey:''}, saved));
  assert.throws(() => checkForm({vendor:'openai', model:'gpt-4o', apiKey:''}, saved));
});
test('the status reads what the server answers', () => {
  const model = {ref:ref('model', TESS_ID), allowed:true};
  const provider = {kind:'hosted', endpoint:'https://api.openai.com/v1', credential:{provider:'local', id:'k', revision:'1'}, allowed:true};
  assert.equal(statusOf({model, provider, pinned:TESS_ID}), 'ready');
  assert.equal(statusOf({model, provider:{...provider, allowed:false}, pinned:TESS_ID}), 'off');
  assert.equal(statusOf({model, provider:{...provider, credential:null}, pinned:TESS_ID}), 'nokey');
  assert.equal(statusOf({model:null, provider:null, pinned:null}), 'none');
  assert.equal(statusOf({model:null, provider:null, pinned:'x'}), 'other');
});

test('test connection words: connected with latency, or one fixed sentence per reason', () => {
  assert.deepEqual(testResult({ok: true, latencyMillis: 412, reason: null}), {ok: true, text: 'Connected · 412 ms'});
  for (const reason of Object.keys(TEST_REASONS)) assert.equal(testResult({ok: false, reason}).text, TEST_REASONS[reason]);
  assert.equal(testResult({ok: false, reason: 'novo'}).ok, false);
  assert.throws(() => testResult({}));
});
