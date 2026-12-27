// Focal check: the bodies of the Serving screen (provider with apiKey, model, "serving" routing policy, routing test) match the v1 schemas,
// and what the server answers is read as the screen expects. The key only ever appears as the write-only `apiKey` of a provider body.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {providerBody, requireKey, modelBody, policyBody, decisionBody, decisionText, stateOf, vendorOf, servingError, unavailable, gatewayOf, gatewayDraft, gatewayBody, gatewayCheck} from '../src/services/serving-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };
const ref = (kind, id, version = 'v1') => ({tenantId:'t', workspaceId:'w', kind, id, version});
const base = {name:'tess-claude', vendor:'anthropic', endpoint:'', region:'us', apiKey:'sk-test-not-real'};

test('a provider body matches ProviderRequest and carries the key only as apiKey', () => {
  const body = providerBody(base);
  ok('ProviderRequest', body);
  assert.equal(body.endpoint, 'https://api.anthropic.com/v1');
  assert.equal(body.retention, 'provider_policy');
  ok('ProviderRequest', providerBody({...base, vendor:'openai', name:'tess-gpt'}));
  ok('ProviderRequest', providerBody({...base, vendor:'custom', endpoint:'https://api.example.com/v1'}));
  const local = providerBody({name:'local-llama', vendor:'local', endpoint:'http://llama:8080/v1', region:'local', apiKey:'ignored'});
  ok('ProviderRequest', local); assert.equal(local.kind, 'local'); assert.ok(!('apiKey' in local));
  assert.ok(!('apiKey' in providerBody({...base, apiKey:undefined})));
});
test('the form refuses what the server would refuse', () => {
  assert.throws(() => providerBody({...base, name:'bad name'}));
  assert.throws(() => providerBody({...base, name:'-x'}));
  assert.throws(() => providerBody({...base, vendor:'custom', endpoint:'http://api.example.com/v1'}));
  assert.throws(() => providerBody({...base, vendor:'custom', endpoint:'https://u:p@api.example.com/v1'}));
  assert.throws(() => providerBody({...base, vendor:'custom', endpoint:'https://api.example.com/v1?x=1'}));
  assert.throws(() => providerBody({...base, vendor:'custom', endpoint:'not a url'}));
  assert.throws(() => providerBody({...base, apiKey:'two words'}));
  assert.throws(() => providerBody({...base, region:''}));
  assert.throws(() => requireKey('anthropic', ''));
  assert.doesNotThrow(() => requireKey('local', ''));
});
test('a model body matches ModelRequest', () => {
  const body = modelBody({name:'tess-claude', provider:ref('provider', 'tess-claude'), providerModelId:'claude-sonnet-4-5', contextTokens:'200000', inputPerMillion:'3', outputPerMillion:'15'});
  ok('ModelRequest', body);
  assert.equal(body.providerRevision, null);
  assert.throws(() => modelBody({name:'x', provider:ref('provider', 'x'), providerModelId:'bad model', contextTokens:1}));
  assert.throws(() => modelBody({name:'x', provider:ref('provider', 'x'), providerModelId:'m', contextTokens:0}));
  assert.throws(() => modelBody({name:'x', provider:ref('provider', 'x'), providerModelId:'m', contextTokens:1, inputPerMillion:'-1'}));
});
test('the serving policy body matches RoutingPolicyRequest, for a first endpoint and for later ones', () => {
  const a = ref('model', 'a'), b = ref('model', 'b');
  const first = policyBody({existing:null, model:a, regions:['us'], retention:'provider_policy', pin:false});
  ok('RoutingPolicyRequest', first);
  assert.equal(first.id, 'serving'); assert.equal(first.rules.pinnedByMode.ask, 'a');
  const existing = {...first, allowedModels:[a], etag:'"1"'};
  const added = policyBody({existing, model:b, regions:['eu'], retention:'provider_policy', pin:false});
  ok('RoutingPolicyRequest', added);
  assert.deepEqual(added.allowedModels.map(r => r.id), ['a', 'b']);
  assert.equal(added.rules.pinnedByMode.ask, 'a'); assert.deepEqual(added.regions, ['us', 'eu']);
  const pinned = policyBody({existing:added, model:b, regions:['eu'], retention:'provider_policy', pin:true});
  ok('RoutingPolicyRequest', pinned);
  assert.deepEqual(pinned.rules.pinnedByMode, {ask:'b', explain:'b', act:'b'});
  const bumped = policyBody({existing:added, model:ref('model', 'b', 'v2'), regions:['eu'], retention:'none', pin:false});
  assert.equal(bumped.allowedModels.length, 2); assert.equal(bumped.allowedModels[1].version, 'v2');
});
test('the routing test body matches RoutingRequest and the answer is read', () => {
  ok('RoutingRequest', decisionBody());
  const decision = {selected:ref('model', 'a'), candidates:[{model:ref('model', 'a'), score:1, confidence:1}], decider:ref('decider', 'rules'), reason:'fixed', policyVersion:'v1', costUsd:'0', latencyMillis:1};
  ok('RoutingDecision', decision);
  assert.deepEqual(decisionText(decision).candidates, ['a']);
});
test('state and vendor come from what the server answers', () => {
  const provider = {ref:ref('provider', 'a'), kind:'hosted', endpoint:'https://api.openai.com/v1', credential:{provider:'local', id:'k', revision:'1'}, regions:['us'], retention:'provider_policy', allowed:true, revision:1};
  const model = {ref:ref('model', 'a'), allowed:true, providerModelId:'gpt-4o'};
  assert.equal(stateOf(provider, model), 'Ready');
  assert.equal(stateOf({...provider, credential:null}, model), 'Not ready');
  assert.equal(stateOf({...provider, allowed:false}, model), 'Disabled');
  assert.equal(stateOf(null, null), 'Unavailable');
  assert.equal(vendorOf(provider), 'openai');
});
test('a refusal is explained, with the host to allow', () => {
  assert.match(servingError({status:400, details:[{field:'body.endpoint', reason:'denied'}]}, 'api.anthropic.com'), /api\.anthropic\.com.*DATACUBE_MODEL_CLOUD_HOSTS/);
  assert.match(servingError({status:503, details:[{field:'body.apiKey', reason:'unsupported'}]}), /vault/);
  assert.match(servingError({status:409}), /already exists/);
  assert.ok(unavailable({status:503}) && !unavailable({status:403}));
});

test('Model, Provider and RoutingPolicy carry who created them (Owned by me / Created by)', () => {
  const model = {ref:ref('model', 'm1'), provider:ref('provider', 'p1'), providerModelId:'gpt-4o', providerRevision:null, reproducibility:'provider_unversioned', capabilities:['text'], contextTokens:1000, price:{currency:'USD', inputPerMillion:'1', outputPerMillion:'2', observedAt:'2026-11-01T00:00:00Z'}, allowed:true};
  ok('Model', model);
  ok('Model', {...model, createdBy:'ana', createdByName:'ana@example.com'});
  ok('Model', {...model, createdBy:'svc-1', createdByName:null});
  const provider = {ref:ref('provider', 'p1'), kind:'hosted', endpoint:'https://api.example.com/v1', credential:null, regions:['us'], retention:'none', allowed:true, revision:1};
  ok('Provider', provider); ok('Provider', {...provider, createdBy:'ana', createdByName:null});
  const check = ajv.getSchema('datacube#/$defs/Model');
  assert.ok(!check({...model, createdBy:'ana', owner:'x'}), 'no unknown owner field');
});

test('served entities: the body matches RoutingPolicyRequest, traffic must add up to 100 and a plain endpoint has one entity at 100%', async () => {
  const {servedOf, servedBody, servedCheck, trafficText} = await import('../src/services/serving-api.js');
  const existing = {ref: ref('routing-policy', 'serving'), mode: 'fixed', allowedModels: [ref('model', 'a'), ref('model', 'b')], regions: ['us'], retention: 'provider_policy', externalContextAllowed: true, budgetUsd: '100', rules: {pinnedByMode: {ask: 'a', explain: 'a', act: 'a'}}};
  assert.deepEqual(servedOf(existing, 'a'), {version: 1, entities: [{name: 'a', model: 'a', trafficPercentage: 100}]});
  const entities = [{name: 'main', model: 'a', trafficPercentage: 80}, {name: 'canary', model: 'b', trafficPercentage: 20}];
  const body = servedBody({existing, endpoint: 'a', entities});
  ok('RoutingPolicyRequest', body);
  assert.deepEqual(body.rules.pinnedByMode, existing.rules.pinnedByMode);
  assert.equal(trafficText(entities), 'main: 80%, canary: 20%');
  assert.deepEqual(servedOf({...existing, rules: body.rules}, 'a').entities, entities);
  assert.match(servedCheck([{name: 'x', model: 'a', trafficPercentage: 60}, {name: 'y', model: 'b', trafficPercentage: 30}]), /add up to 100/);
  assert.match(servedCheck([{name: 'x', model: 'a', trafficPercentage: 50}, {name: 'x', model: 'b', trafficPercentage: 50}]), /own name/);
  assert.match(servedCheck([{name: 'x', model: 'a', trafficPercentage: 50}, {name: 'y', model: 'a', trafficPercentage: 50}]), /different model/);
  assert.match(servedCheck([{name: 'x', model: 'a', trafficPercentage: NaN}]), /whole number/);
  assert.throws(() => servedBody({existing, endpoint: 'a', entities: [{name: 'x', model: 'zzz', trafficPercentage: 100}]}));
  assert.equal(decisionBody('serving', 'a').endpoint, 'a'); ok('RoutingRequest', decisionBody('serving', 'a'));
});

test('AI Guardrails: the body carries PII actions and the safety model, stays out when everything is off, and refuses safety without a model', () => {
  const a = ref('model', 'a'), b = ref('model', 'b');
  const existing = {ref:ref('routing-policy', 'serving'), mode:'rules', allowedModels:[a, b], regions:['us'], retention:'none', externalContextAllowed:false, budgetUsd:'1', rules:{pinnedByMode:{}}, etag:'"3"'};
  const base = gatewayDraft(gatewayOf(existing, 'a'));
  assert.equal('guardrails' in gatewayBody({existing, endpoint:'a', draft:base}).rules.gateway.a, false);
  const draft = {...base, inputPii:'mask', outputPii:'block', inputSafety:true, safetyModel:'b'};
  const body = gatewayBody({existing, endpoint:'a', draft});
  ok('RoutingPolicyRequest', body);
  assert.deepEqual(body.rules.gateway.a.guardrails, {inputPii:'mask', outputPii:'block', inputSafety:true, outputSafety:false, safetyModel:'b'});
  assert.deepEqual(gatewayOf({...existing, rules:body.rules}, 'a').guardrails, {inputPii:'mask', outputPii:'block', inputSafety:true, outputSafety:false, safetyModel:'b'});
  assert.ok(gatewayCheck({...draft, safetyModel:''}));
  assert.throws(() => gatewayBody({existing, endpoint:'a', draft:{...draft, safetyModel:''}}));
  assert.equal(gatewayCheck({...base, inputPii:'block'}), '');
});

test('the AI Gateway body (Edit AI Gateway) matches RoutingPolicyRequest, keeps the served entities and refuses bad limits', () => {
  const a = ref('model', 'a'), b = ref('model', 'b');
  const existing = {ref:ref('routing-policy', 'serving'), mode:'rules', allowedModels:[a, b], regions:['us'], retention:'none', externalContextAllowed:false, budgetUsd:'1',
    rules:{pinnedByMode:{}, servedEndpoints:{a:{version:2, entities:[{name:'main', model:'a', trafficPercentage:100}, {name:'alt', model:'b', trafficPercentage:0}]}}}, etag:'"3"'};
  const defaults = gatewayOf(existing, 'a');
  assert.deepEqual(defaults, {fallbackEnabled:true, usageTracking:true, inferenceTable:false, endpoint:{calls:null, tokens:null}, user:{calls:null, tokens:null}, guardrails:{inputPii:'none', outputPii:'none', inputSafety:false, outputSafety:false, safetyModel:''}});
  const draft = {...gatewayDraft(defaults), epCalls:'100', userCalls:'5', userTokens:'20000', fallbackEnabled:false, inferenceTable:true, usageTracking:false};
  const body = gatewayBody({existing, endpoint:'a', draft});
  ok('RoutingPolicyRequest', body);
  assert.deepEqual(body.rules.gateway.a, {rateLimits:[{key:'endpoint', calls:100}, {key:'user', calls:5, tokens:20000}], fallbackEnabled:false, usageTracking:false, inferenceTable:true});
  assert.equal(body.rules.servedEndpoints.a.version, 2);
  assert.deepEqual(gatewayOf({...existing, rules:body.rules}, 'a').user, {calls:5, tokens:20000});
  assert.equal(gatewayBody({existing, endpoint:'a', draft:gatewayDraft(defaults)}).rules.gateway.a.rateLimits.length, 0);
  for (const bad of ['0', '-1', '1.5', 'abc']) { assert.ok(gatewayCheck({...draft, epCalls:bad})); assert.throws(() => gatewayBody({existing, endpoint:'a', draft:{...draft, epCalls:bad}})); }
  assert.throws(() => gatewayBody({existing, endpoint:'ghost', draft}));
});
