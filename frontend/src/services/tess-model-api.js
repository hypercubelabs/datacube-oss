// The model Tess uses, set by the workspace admin in Settings > Workspace admin > Advanced (like "Partner-powered AI features" in the reference product).
// The admin chooses only the provider, the model and the provider key. Everything else is ours and stays out of the screen: the routing
// policy "default" (fixed, every mode pinned to this model), the context size, the prices, the region label and the retention.
// Underneath it is the model registry: provider (apiKey is write-only), model, routing policy. Serving keeps its own policy ("serving")
// and never touches this one.
import {phrase} from '../core/i18n.js';
import {change, segment} from '../real/api.js';
import {servingApi as api, VENDORS, vendorOf, hostOf, providerBody, modelBody, policyBody, servingError, stateOf, pinnedModel, TESS_POLICY_ID} from './serving-api.js';

export const TESS_ID = 'tess-llm';
// Only providers that host their own models are offered (the admin brings the key); a local or custom API stays in Serving.
export const TESS_VENDORS = Object.freeze(['anthropic', 'openai']);
const REGION = 'us';
// Fixed prices (USD per million tokens) so the cost limit of the policy works; the admin does not see or edit them.
const PRICES = Object.freeze({
  'claude-sonnet-4-5': ['3', '15'], 'claude-opus-4-5': ['5', '25'], 'claude-haiku-4-5': ['1', '5'],
  'gpt-4.1': ['2', '8'], 'gpt-4.1-mini': ['0.4', '1.6'], 'gpt-4o': ['2.5', '10'], 'gpt-4o-mini': ['0.15', '0.6'],
});
export const modelsOf = vendor => VENDORS[vendor]?.models ?? [];
export const vendorLabel = vendor => VENDORS[vendor]?.label ?? '';

// What the screen checks before it writes anything. `current` is what read() returned.
export function checkForm({vendor, model, apiKey}, current) {
  if (!TESS_VENDORS.includes(vendor)) throw new Error(phrase('Choose a provider.'));
  if (!String(model ?? '').trim()) throw new Error(phrase('Choose a model.'));
  const changesProvider = !current?.provider || vendorOf(current.provider) !== vendor;
  if (changesProvider && !String(apiKey ?? '')) throw new Error(phrase('Paste the API key of the provider.'));
}
// The three bodies of one save. `providerRef` is the reference the model points at.
export function tessBodies({vendor, model, apiKey}, providerRef) {
  const [input, output] = PRICES[model.trim()] ?? ['0', '0'];
  return {
    provider: providerBody({name: TESS_ID, vendor, endpoint: '', region: REGION, apiKey: apiKey ? apiKey : undefined, allowed: true}),
    model: modelBody({name: TESS_ID, provider: providerRef, providerModelId: model.trim(), contextTokens: VENDORS[vendor].contextTokens, inputPerMillion: input, outputPerMillion: output}),
  };
}
// With the policy in Auto (ADR-27) saving the provider only adds the model to the allowed list; the routing choices stay as the admin set them.
export const tessPolicy = (existing, modelRef) => policyBody({existing, model: modelRef, regions: [REGION], retention: 'provider_policy', pin: existing?.mode !== 'automatic', id: TESS_POLICY_ID});

// Where Tess stands: 'none' (nothing set), 'off' (set, turned off), 'nokey', 'ready', or 'other' (the policy pins a model that was not set here).
export function statusOf(current) {
  if (!current?.model || !current.provider) return current?.pinned && current.pinned !== TESS_ID ? 'other' : 'none';
  if (current.pinned !== TESS_ID) return 'none';
  const state = stateOf(current.provider, current.model);
  return state === 'Ready' ? 'ready' : state === 'Not ready' ? 'nokey' : 'off';
}
export const STATUS_TEXT = {ready: phrase('Ready'), off: phrase('Turned off'), nokey: phrase('No API key'), none: phrase('Not configured'), other: phrase('Set elsewhere')};

export const tessModelApi = {
  // The model and provider this screen manages, and which model the policy "default" pins now. A missing model reads as null.
  async read(signal) {
    const policy = await api.policy(signal, TESS_POLICY_ID);
    const pinned = policy?.mode === 'automatic' ? TESS_ID : pinnedModel(policy);
    let model = null, provider = null;
    try { model = await api.model(TESS_ID, signal); provider = await api.provider(model.provider.id, signal); }
    catch (error) { if (error?.status !== 404) throw error; model = null; provider = null; }
    return {policy, pinned, model, provider};
  },
  // Creates or revises provider and model, then pins the policy. Safe to repeat after a failure: it reads what exists first.
  async save(form, signal) {
    const current = await this.read(signal);
    checkForm(form, current);
    const first = tessBodies(form, current.model?.provider ?? {tenantId: 't', workspaceId: 'w', kind: 'provider', id: TESS_ID, version: 'v1'});
    const provider = current.provider ? await api.reviseProvider(TESS_ID, first.provider, current.provider.etag) : await api.createProvider(first.provider);
    const body = tessBodies(form, provider.ref).model;
    const model = current.model ? await api.reviseModel(TESS_ID, body, current.model.etag) : await api.createModel(body);
    const existing = await api.policy(signal, TESS_POLICY_ID);
    await api.savePolicy(tessPolicy(existing, model.ref), existing?.etag);
  },
  async setEnabled(on, current) {
    const {provider} = current;
    if (!provider) throw new Error(phrase('Set a provider, a model and a key first.'));
    await api.reviseProvider(TESS_ID, providerBody({name: TESS_ID, vendor: vendorOf(provider), endpoint: provider.endpoint, region: provider.regions[0], allowed: on}), provider.etag);
  },
};
// Test connection: one minimal call through the router (POST /v1/providers/{id}/test). The answer never carries the key or the model text.
export const TEST_REASONS = Object.freeze({
  disabled: phrase('Tess is turned off. Turn it on, then test again.'),
  no_key: phrase('No API key is saved for this provider.'),
  not_in_use: phrase('Tess does not use this model yet. Save the settings and test again.'),
  blocked: phrase('This installation does not allow the provider address.'),
  denied: phrase('You do not have access to call this model.'),
  provider_error: phrase('The provider did not accept the call. Check the key and the model name.'),
});
export function testResult(body) {
  if (!body || typeof body.ok !== 'boolean') throw new Error(phrase('The server returned an incompatible answer.'));
  if (body.ok) return {ok: true, text: phrase`Connected · ${Number.isFinite(body.latencyMillis) ? body.latencyMillis : '?'} ms`};
  return {ok: false, text: TEST_REASONS[body.reason] || phrase('The test did not pass.')};
}
export async function testConnection(signal) {
  try { return testResult((await change(`/v1/providers/${segment(TESS_ID)}/test`, {body: {policy: TESS_POLICY_ID}, signal})).body); }
  catch (error) {
    if (!error?.status) return {ok: false, text: error?.message || phrase('The test did not run.')};
    return {ok: false, text: error.status === 404 ? phrase('Save a provider, a model and a key first.') : error.status === 403 ? phrase('Only a workspace admin can test the connection.') : error.status === 429 ? phrase('The usage limit was reached. Try again in a moment.') : phrase('The test did not run. Try again.')};
  }
}
export const tessError = (error, vendor) => servingError(error, VENDORS[vendor]?.host || hostOf(''));
