// Agent Integrations (AIM-06): the page renders every state, and the texts it gives are files Claude Code and Codex read.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/ai-gateway?tab=coding-agents'});
const {codingAgentsView, agentChoice, TOKENS_HREF} = await import('../src/components/ai-gateway-coding-agents.js');
const {renderGatewayLive} = await import('../src/components/ai-gateway-live.js');
const {agentConfig, agentRun, TOKEN_PLACEHOLDER} = await import('../src/services/coding-agents.js');

const origin = 'https://data.example.com';
const items = [{id: 'claude-code', models: [{id: 'coder', name: 'claude-x', contextTokens: 200000}, {id: 'claude-y', name: 'claude-y', contextTokens: 100000}]}, {id: 'codex', models: [{id: 'gpt', name: 'gpt-x', contextTokens: 400000}]}];
const view = (over = {}) => ({tab: 'coding-agents', status: 'ready', codingAgents: items, codingAgent: 'claude-code', codingModels: {}, ...over});
const empty = {models: [], providers: [], policies: [], sources: [], canCreateProvider: false, canCreateModel: false};

test('Claude Code: valid JSON with the gateway address, the model everywhere and its window', () => {
  const file = JSON.parse(agentConfig('claude-code', items[0].models[0], origin));
  assert.equal(file.env.ANTHROPIC_BASE_URL, origin + '/v1/ai-gateway/anthropic');
  assert.equal(file.env.ANTHROPIC_AUTH_TOKEN, TOKEN_PLACEHOLDER);
  for (const key of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL']) assert.equal(file.env[key], 'coder');
  assert.equal(file.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '200000');
  assert.deepEqual(file.modelOverrides, {'claude-x': 'coder'});
  assert.equal(JSON.parse(agentConfig('claude-code', items[0].models[1], origin)).modelOverrides, undefined);
});

test('Codex: the model lines come before any section and the token stays out of the file', () => {
  const file = agentConfig('codex', items[1].models[0], origin);
  assert.ok(file.indexOf('model_context_window = 400000') < file.indexOf('[model_providers.datacube]'));
  assert.match(file, /^model = "gpt"$/m);
  assert.match(file, /^base_url = "https:\/\/data\.example\.com\/v1\/ai-gateway\/codex\/v1"$/m);
  assert.doesNotMatch(file, new RegExp(TOKEN_PLACEHOLDER));
  assert.match(agentRun('codex'), /DATACUBE_TOKEN/);
});

test('The page renders loading, error, no model and the steps', () => {
  assert.match(codingAgentsView(view({codingAgents: null, status: 'loading'})), /role="status"/);
  const failed = codingAgentsView(view({codingAgents: null, status: 'error', error: 'boom <b>'}));
  assert.match(failed, /boom &lt;b&gt;/); assert.match(failed, /data-a="gwRetry"/);
  const none = codingAgentsView(view({codingAgents: [{id: 'claude-code', models: []}, items[1]]}));
  assert.match(none, /gwk-empty/); assert.doesNotMatch(none, /<pre/);
  const page = codingAgentsView(view());
  assert.equal(page.match(/agd-step/g).length, 4);
  assert.match(page, /<option value="coder" selected>/);
});

test('The model choice is kept for each program and falls back to the first one', () => {
  assert.equal(agentChoice(view({codingModels: {'claude-code': 'claude-y'}})).model.id, 'claude-y');
  assert.equal(agentChoice(view({codingAgent: 'codex', codingModels: {'claude-code': 'claude-y'}})).model.id, 'gpt');
  assert.equal(agentChoice(view({codingModels: {'claude-code': 'gone'}})).model.id, 'coder');
});

test('On the live page every control of Agent Integrations works, and the card opens it from Models only', () => {
  const html = renderGatewayLive({...view(), registry: empty, id: '', create: ''});
  assert.doesNotMatch(html, /disabled/);
  assert.ok(html.includes(`href="${TOKENS_HREF}"`));
  const card = tab => renderGatewayLive({...view(), tab, registry: empty, id: '', create: '', query: '', skills: [], mcps: [], connectors: []}).match(/<button[^>]*data-gateway-a="gwAgentInt"[^>]*>/)?.[0];
  assert.doesNotMatch(card('models'), /disabled/);
  for (const tab of ['mcps', 'skills']) assert.match(card(tab), /disabled/);
});
