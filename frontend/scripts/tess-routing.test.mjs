// Tess Auto on the screens (ADR-27): the Answered by line, the Models form and the body of the new policy version, checked against the v1 schema.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import './loader/register.mjs';
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/settings'});
const {modelLabel, routingNote, deriveTiers, formOf, routingPolicyBody, routingError} = await import('../src/services/tess-routing.js');
const {tessModels} = await import('../src/components/settings-tess.js');
const {routeNote} = await import('../src/components/tess-route.js');
const {invocationBody, EFFORTS} = await import('../src/services/tess-chat-bodies.js');
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8')), 'datacube');
const ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: 'v1'});
const model = (id, providerModel, input, output) => ({id, ref: ref('model', id), name: modelLabel(providerModel), providerModel, price: {currency: 'USD', inputPerMillion: input, outputPerMillion: output}, regions: ['us']});
const models = [model('haiku', 'claude-haiku-4-5', '1', '5'), model('sonnet', 'claude-sonnet-4-5', '3', '15')];
const policy = {ref: ref('routing-policy', 'default'), mode: 'fixed', allowedModels: models.map(m => m.ref), regions: ['us'], retention: 'provider_policy', externalContextAllowed: true, budgetUsd: '100', rules: {pinnedByMode: {ask: 'sonnet', explain: 'sonnet', act: 'sonnet'}}};
const trace = (taskType, extra = {}) => ({routing: 'auto', taskType, tier: 'fast', costTier: 'balanced', fallbackFrom: '', escalated: false, ...extra});

test('model names and the Answered by line', () => {
  assert.equal(modelLabel('claude-haiku-4-5'), 'Claude Haiku 4.5');
  assert.equal(modelLabel('gpt-4.1-mini'), 'GPT-4.1 mini');
  assert.equal(routingNote(undefined), null);
  const one = routingNote({steps: [{index: 1, stage: 'typed', model: 'haiku', providerModel: 'claude-haiku-4-5', invocation: 'i', trace: trace('explain'), costUsd: '0.004'}], summary: {steps: 1, costUsd: '0.004', models: [{model: 'haiku', providerModel: 'claude-haiku-4-5', steps: 1, costUsd: '0.004'}]}});
  assert.equal(one.line, 'Answered by Claude Haiku 4.5 · Auto · explain');
  assert.equal(one.summary, '');
  const steps = [1, 2, 3].map(index => ({index, stage: index === 3 ? 'final' : 'sql', model: 'm', providerModel: index === 1 ? 'claude-sonnet-4-5' : 'claude-haiku-4-5', invocation: 'i', trace: trace('sql_simple'), costUsd: '0.02'}));
  const many = routingNote({steps, summary: {steps: 3, costUsd: '0.06', models: [{model: 'a', providerModel: 'claude-sonnet-4-5', steps: 1, costUsd: '0.02'}, {model: 'b', providerModel: 'claude-haiku-4-5', steps: 2, costUsd: '0.04'}]}});
  assert.equal(many.summary, '3 steps · 1 on Sonnet, 2 on Haiku · US$ 0.06');
  assert.equal(many.detail.length, 3);
  const fixed = routingNote({steps: [{index: 1, stage: 'final', model: 'm', providerModel: 'claude-sonnet-4-5', invocation: 'i', trace: {routing: 'fixed', taskType: null, tier: null, costTier: 'balanced', fallbackFrom: '', escalated: false}, costUsd: null}], summary: {steps: 1, costUsd: '0', models: []}});
  assert.equal(fixed.line, 'Answered by Claude Sonnet 4.5 · Fixed');
  const html = routeNote({steps, summary: {steps: 3, costUsd: '0.06', models: []}}, {open: true, attrs: 'data-scope="chat" data-id="m1"'});
  assert.match(html, /data-a="tessRouteToggle"/);
  assert.match(html, /<ol class="tess-route-steps"/);
  assert.equal(routeNote(null), '');
});

test('the Models form: levels by price, the Auto body fits the schema and fixed pins every mode', () => {
  assert.deepEqual(deriveTiers(models), {haiku: 'fast', sonnet: 'strong'});
  assert.deepEqual(deriveTiers(models, {haiku: 'strong'}), {haiku: 'strong', sonnet: 'strong'});
  const form = formOf(policy, models);
  assert.equal(form.mode, 'fixed');
  assert.equal(form.fixed, 'sonnet');
  const auto = routingPolicyBody({existing: policy, models, form: {...form, mode: 'auto', costTier: 'low', personChoice: true, fallback: ['sonnet', 'haiku']}});
  const check = ajv.getSchema('datacube#/$defs/RoutingPolicyRequest');
  assert.ok(check(auto), JSON.stringify(check.errors));
  assert.equal(auto.mode, 'automatic');
  assert.equal(auto.rules.costTier, 'low');
  assert.equal(auto.rules.allowPersonModelChoice, true);
  assert.deepEqual(auto.rules.fallbackOrder, ['sonnet', 'haiku']);
  assert.deepEqual(auto.rules.modelTiers, {haiku: 'fast', sonnet: 'strong'});
  assert.deepEqual(auto.rules.pinnedByMode, {ask: 'sonnet', explain: 'sonnet', act: 'sonnet'});
  assert.equal(auto.budgetUsd, '100');
  assert.equal(auto.retention, 'provider_policy');
  const fixed = routingPolicyBody({existing: policy, models, form: {...form, mode: 'fixed', fixed: 'haiku'}});
  assert.ok(check(fixed), JSON.stringify(check.errors));
  assert.equal(fixed.mode, 'fixed');
  assert.deepEqual(fixed.rules.pinnedByMode, {ask: 'haiku', explain: 'haiku', act: 'haiku'});
  assert.ok(!fixed.rules.fallbackOrder.includes('haiku'));
  assert.throws(() => routingPolicyBody({existing: policy, models, form: {...form, allowed: []}}), /at least one/);
  assert.throws(() => routingPolicyBody({existing: policy, models, form: {...form, mode: 'fixed', fixed: 'x'}}), /not in the allowed/);
  assert.match(routingError({status: 412}), /changed in the meantime/);
  assert.match(routingError({status: 422, details: [{field: 'body.rules'}], serverMessage: ''}), /body\.rules/);
});

test('the Models page draws the controls for an admin', () => {
  const r = {policy, models, form: formOf(policy, models), saved: '', error: null, saving: false};
  const html = tessModels({tessRouting: r});
  for (const part of ['data-in="srTessModelPick"', 'data-a="srTessAllow"', 'data-a="srTessTier"', 'data-a="srTessCost"', 'data-a="srTessMove"', 'data-a="srTessPerson"', 'Auto (recommended)', 'Manage providers', 'href="#/ai-gateway"']) assert.ok(html.includes(part), part);
  assert.match(tessModels({tessRouting: {...r, error: 'Boom'}}), /role="alert">Boom</);
});

test('the chat sends the cost tier and the model only when valid', () => {
  assert.deepEqual(EFFORTS.map(e => e.label), ['Low', 'Balanced', 'High']);
  const body = invocationBody({conversation: ref('conversation', 'c'), prompt: 'oi', effort: 'high', model: 'haiku'});
  assert.equal(body.effort, 'high');
  assert.equal(body.model, 'haiku');
  assert.ok(!('model' in invocationBody({conversation: ref('conversation', 'c'), prompt: 'oi'})));
  assert.throws(() => invocationBody({conversation: ref('conversation', 'c'), prompt: 'oi', model: 'a b'}));
});
