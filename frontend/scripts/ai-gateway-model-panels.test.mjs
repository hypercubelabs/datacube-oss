// Body check (AIM-09, DAT-248): the Metrics and Lineage tabs of a model render for every state of the activity
// read (loading, error, no calls, calls) with the response shaped precisely as GET /v1/ai-gateway/models/{id}/activity returns it.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/ai-gateway'});
const {metricsPanel, lineagePanel, governancePanel, governanceRequest, setupTasks, MODEL_PANELS} = await import('../src/components/ai-gateway-model.js');
const {gatewayDraft, gatewayOf} = await import('../src/services/serving-api.js');

const model = {ref: {kind: 'model', id: 'm1'}, provider: {kind: 'provider', id: 'p1'}, providerModelId: 'gpt-x'};
const point = (start, over = {}) => ({start, calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, latencyMillisAvg: null, latencyMillisP95: null, ...over});
const base = {status: 'ready', period: '24h', since: '2026-11-11T12:00:00.000Z', through: '2026-11-12T12:00:00.000Z', bucketSeconds: 3600, partial: false, unmeasuredCalls: 0};
const empty = {...base, points: [point('2026-11-11T12:00:00.000Z'), point('2026-11-11T13:00:00.000Z')], calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, costUsd: '0', callers: []};
const used = {...base, points: [point('2026-11-11T12:00:00.000Z', {calls: 3, errors: 1, inputTokens: 40, outputTokens: 20, latencyMillisAvg: 120, latencyMillisP95: 200}), point('2026-11-11T13:00:00.000Z')],
  calls: 3, errors: 1, inputTokens: 40, outputTokens: 20, costUsd: '0.12', callers: [{agent: {kind: 'agent', id: 'support'}, calls: 3, lastCalledAt: '2026-11-11T12:30:00.000Z'}]};
const unmeasured = {...used, inputTokens: null, outputTokens: null, costUsd: null, unmeasuredCalls: 3, points: [point('2026-11-11T12:00:00.000Z', {calls: 3, latencyMillisP95: null})]};
const view = (activity, extra = {}) => ({activity, period: '24h', docAgents: {status: 'ready', items: []}, ...extra});

test('Metrics renders loading, error, a model with no calls, a model with calls and unmeasured usage', () => {
  assert.match(metricsPanel(view({status: 'loading'}), model), /role="status"/);
  assert.match(metricsPanel(view({status: 'error', error: 'boom'}), model), /boom/);
  assert.match(metricsPanel(view(undefined), model), /role="status"/);
  for (const a of [empty, used, unmeasured]) assert.match(metricsPanel(view(a), model), /<svg/);
  assert.match(metricsPanel(view(used), model), /<title>[^<]*: 3 /);
});

test('Lineage renders while the activity is loading, after an error, with no callers and with callers', () => {
  for (const a of [undefined, {status: 'loading'}, {status: 'error', error: 'boom'}]) assert.doesNotThrow(() => lineagePanel(view(a), model, []));
  assert.match(lineagePanel(view(empty), model, []), /agd-layout/);
  const html = lineagePanel(view(used), model, []);
  assert.match(html, /href="#\/agents\?id=support"/);
});

// Governance tab (moved from Serving > endpoint): the form is on the model page and saves the serving policy with If-Match.
const serving = {ref: {kind: 'routing_policy', id: 'serving', version: 3}, mode: 'balanced', allowedModels: [{kind: 'model', id: 'm1', version: 1}, {kind: 'model', id: 'm2', version: 1}], regions: ['us'], retention: 'none', externalContextAllowed: false, budgetUsd: null, rules: {pinnedByMode: {}}, id: 'serving', etag: '"v3"'};
const gov = (policy, draft) => ({status: 'ready', policy, draft: draft ?? gatewayDraft(gatewayOf(policy, 'm1')), error: null, busy: false});

test('Governance tab renders loading, error, not-served and the full form', () => {
  assert.ok(MODEL_PANELS.includes('governance'));
  assert.match(governancePanel({gov: {status: 'loading'}}, model), /role="status"/);
  assert.match(governancePanel({gov: {status: 'error', error: 'boom'}}, model), /boom/);
  assert.match(governancePanel({gov: {status: 'unserved'}}, model), /gwk-empty/);
  const html = governancePanel({gov: gov(serving)}, {...model, ref: {kind: 'model', id: 'm1'}});
  for (const key of ['usageTracking', 'inferenceTable', 'epCalls', 'epTokens', 'userCalls', 'userTokens', 'inputPii', 'outputPii', 'safetyModel', 'inputSafety', 'outputSafety', 'fallbackEnabled']) assert.match(html, new RegExp(`data-in="gwGov" data-key="${key}"`));
  assert.match(html, /data-a="gwGovSave"/);
  assert.doesNotMatch(html, /svGw/);
  assert.doesNotMatch(html, /<option value="m1"/, 'the model cannot be its own safety model');
});

test('Saving governance from the model page sends the serving policy with this model entry and the etag', () => {
  const draft = {...gatewayDraft(gatewayOf(serving, 'm1')), epCalls: '100', userTokens: '20000', inferenceTable: true, usageTracking: false, inputPii: 'mask', inputSafety: true, safetyModel: 'm2'};
  const {body, etag} = governanceRequest(gov(serving, draft), 'm1');
  assert.equal(etag, '"v3"');
  assert.equal(body.id, 'serving');
  assert.deepEqual(body.allowedModels, serving.allowedModels);
  assert.deepEqual(body.rules.gateway.m1.rateLimits, [{key: 'endpoint', calls: 100}, {key: 'user', tokens: 20000}]);
  assert.equal(body.rules.gateway.m1.inferenceTable, true);
  assert.equal(body.rules.gateway.m1.usageTracking, false);
  assert.deepEqual(body.rules.gateway.m1.guardrails, {inputPii: 'mask', outputPii: 'none', inputSafety: true, outputSafety: false, safetyModel: 'm2'});
  assert.equal('m2' in body.rules.gateway, false, 'other models keep their own entry');
  assert.throws(() => governanceRequest(gov(serving, {...draft, epCalls: '0'}), 'm1'));
  assert.throws(() => governanceRequest(gov(serving, draft), 'ghost'));
});

test('Governance setup tasks point to the Governance tab of the same page, not to Serving', () => {
  const tasks = setupTasks({ref: {kind: 'model', id: 'm1'}}, [serving]);
  const links = tasks.filter(task => task.link).map(task => task.link);
  assert.ok(links.length >= 2);
  for (const link of links) { assert.match(link, /^#\/ai-gateway\?tab=models&amp;id=m1&amp;panel=governance$/); }
  assert.equal(tasks.find(task => task.key === 'policies').link, '');
});
