// DAT-285: provider form of the AI Gateway. Anthropic and the local model are real choices, and typing the address keeps the key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/ai-gateway'});
const {GATEWAY_VENDORS, gatewayVendorOf} = await import('../src/services/serving-api.js');
const {renderGatewayLive} = await import('../src/components/ai-gateway-live.js');
const {tokensTable} = await import('../src/components/developer.js');

const actions = readFileSync(new URL('../src/actions/ai-gateway-live.js', import.meta.url), 'utf8');
const state = (extra = {}, form = {}) => ({live: true, tab: 'providers', id: '', panel: 'overview', create: 'provider', query: '', status: 'ready', registry: {providers: [], models: [], policies: [], sources: [], canCreateProvider: true, canCreateModel: true}, agents: [], skills: [], mcps: [], connectors: [], externalForm: {name: '', provider: '', model: '', contextTokens: '', inputPrice: '0', outputPrice: '0'}, createForm: {name: '', query: '', model: ''}, providerForm: {name: 'p', vendor: 'Custom', endpoint: '', region: 'us', apiKey: '', retention: 'provider_policy', ...form}, busy: false, pending: null, ...extra});
const buttonOf = (html, value) => html.match(new RegExp(`<button[^>]*data-value="${value}"[^>]*>`))?.[0];

test('OpenAI, Anthropic, Custom and Local can be chosen; the others stay disabled', () => {
  const html = renderGatewayLive(state());
  for (const value of Object.keys(GATEWAY_VENDORS)) assert.ok(buttonOf(html, value), value);
  assert.match(html, /disabled[^>]*>Amazon Bedrock</);
  assert.match(html, /aria-label="API key"/);
});
test('a local model asks for no key and shows a local address', () => {
  const html = renderGatewayLive(state({}, {vendor: 'Local'}));
  assert.doesNotMatch(html, /aria-label="API key"/);
  assert.match(html, /placeholder="http:\/\/llama-local:8080\/v1"/);
  assert.match(html, /aria-label="Retention"[^>]*disabled/);
});
test('a saved provider shows which one it is', () => {
  assert.equal(gatewayVendorOf({kind: 'hosted', endpoint: 'https://api.anthropic.com/v1'}), 'Anthropic');
  assert.equal(gatewayVendorOf({kind: 'hosted', endpoint: 'https://models.example.com/v1'}), 'Custom');
  assert.equal(gatewayVendorOf({kind: 'local', endpoint: 'http://llama-local:8080/v1'}), 'Local');
});
test('typing the address never clears the key, and a refused address names the host', () => {
  const input = actions.slice(actions.indexOf("if(key==='agProvider')"), actions.indexOf("if(key==='gwGov')"));
  assert.doesNotMatch(input, /apiKey=''/);
  assert.match(actions, /providerRefusal\(error,cmd\)\|\|friendly\(error\)/);
});
test('the tokens table shows the last use', () => {
  const token = {id: '11111111-1111-4111-8111-111111111111', name: 'ci', scopes: [], createdAt: '2026-12-01T12:00:00Z', expiresAt: '2027-01-01T12:00:00Z'};
  assert.match(tokensTable([{...token, lastUsedAt: '2026-12-24T12:00:00Z'}]), /Dec 24, 2026/);
  assert.doesNotMatch(tokensTable([{...token, lastUsedAt: null}]), /Dec 24, 2026/);
});
test('Region is marked as required, and after a refusal the page says the typed key is kept', () => {
  const kept = /The API key you typed is kept/, form = state();
  const html = renderGatewayLive(form);
  assert.match(html, /Region \*</);
  assert.match(html, /aria-label="Region"[^>]*aria-required="true"/);
  assert.doesNotMatch(html, kept);
  const refused = renderGatewayLive({...form, error: 'x', providerForm: {...form.providerForm, apiKey: 'sk-example'}});
  assert.match(refused, kept);
  assert.doesNotMatch(refused, /sk-example/, 'the key itself never goes to the page');
});
