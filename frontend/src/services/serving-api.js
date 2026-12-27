// Serving endpoints (external models) through the real API of the model registry (contract: ProviderRequest, Provider, ModelRequest, Model,
// RoutingPolicyRequest, RoutingPolicy, RoutingRequest, RoutingDecision). An endpoint is a provider plus a model with the same name; the
// provider key goes in the body as `apiKey` and the server never returns it (Provider.credential is only a reference).
// The server has no collection route for providers or models, so the list of endpoints is the `allowedModels` of the routing policy
// "serving": every endpoint created here joins it. Tess does not use this policy (its model is set in Settings, policy "default").
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';

// ML registry endpoints have an unchanging version and their own authorization.
export const registeredEndpoint=(id,signal)=>request('/v1/model-endpoints/'+segment(id),{signal});
export const predictRegisteredEndpoint=(id,options)=>request('/v1/model-endpoints/'+segment(id)+'/invocations',options);

export const POLICY_ID = 'serving';
export const TESS_POLICY_ID = 'default';
export const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,255}$/;
const KEY = /^[\x21-\x7e]{1,4096}$/;
const MONEY = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;

// Hosted providers go through the egress gate (only the hosts of DATACUBE_MODEL_CLOUD_HOSTS); local ones through DATACUBE_MODEL_LOCAL_HOSTS.
export const VENDORS = Object.freeze({
  anthropic: {label: 'Anthropic', kind: 'hosted', endpoint: 'https://api.anthropic.com/v1', host: 'api.anthropic.com', contextTokens: 200000, models: ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5']},
  openai: {label: 'OpenAI', kind: 'hosted', endpoint: 'https://api.openai.com/v1', host: 'api.openai.com', contextTokens: 128000, models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini']},
  custom: {label: phrase('Other (OpenAI-compatible API)'), kind: 'hosted', endpoint: '', host: '', contextTokens: 32000, models: []},
  local: {label: phrase('Local model (llama.cpp)'), kind: 'local', endpoint: '', host: '', contextTokens: 8192, models: []},
});
// The provider buttons of the AI Gateway form that work today; the others need an adapter that does not exist yet.
export const GATEWAY_VENDORS = Object.freeze({OpenAI: VENDORS.openai, Anthropic: VENDORS.anthropic, Custom: VENDORS.custom, Local: VENDORS.local});
export const gatewayVendorOf = provider => Object.keys(GATEWAY_VENDORS).find(key => GATEWAY_VENDORS[key] === VENDORS[vendorOf(provider)]);
export const vendorOf = provider => {
  const host = hostOf(provider?.endpoint);
  if (provider?.kind === 'local') return 'local';
  return Object.keys(VENDORS).find(key => VENDORS[key].host && VENDORS[key].host === host) ?? 'custom';
};
export const hostOf = endpoint => { try { return new URL(endpoint).hostname; } catch { return ''; } };
export const stateOf = (provider, model) => {
  if (!provider || !model) return phrase('Unavailable');
  if (!provider.allowed || !model.allowed) return phrase('Disabled');
  if (provider.kind === 'hosted' && !provider.credential) return 'Not ready';
  return 'Ready';
};
export const pinnedModel = policy => policy?.rules?.pinnedByMode?.ask ?? null;

export function providerBody({name, vendor, endpoint, region, apiKey, allowed = true}) {
  const info = VENDORS[vendor];
  if (!info) throw new Error(phrase('Choose a provider.'));
  if (!NAME.test(String(name ?? ''))) throw new Error(phrase('Use 1 to 63 letters, numbers, hyphens or underscores for the endpoint name, starting with a letter or number.'));
  const address = String(endpoint || info.endpoint || '').trim();
  let url;
  try { url = new URL(address); } catch { throw new Error('Enter the API address, for example https://api.example.com/v1.'); }
  if (info.kind === 'hosted' && url.protocol !== 'https:') throw new Error('The API address of a cloud provider must start with https://.');
  if (info.kind === 'local' && !['http:', 'https:'].includes(url.protocol)) throw new Error('The address of a local model must start with http:// or https://.');
  if (url.username || url.password || url.search || url.hash) throw new Error(phrase('The API address cannot have a user, password, query or fragment.'));
  const zone = String(region ?? '').trim();
  if (!ID.test(zone)) throw new Error(phrase('Enter the region label (letters, numbers, dots, hyphens), for example us.'));
  const body = {id: name, kind: info.kind, endpoint: address, regions: [zone], retention: info.kind === 'local' ? 'none' : 'provider_policy', allowed: allowed !== false};
  if (info.kind === 'hosted' && apiKey !== undefined && apiKey !== null) {
    if (!KEY.test(apiKey)) throw new Error(phrase('Paste the API key as one line without spaces.'));
    body.apiKey = apiKey;
  }
  return body;
}
// A key is mandatory for a new hosted endpoint; a revision without `apiKey` keeps the current one.
export function requireKey(vendor, apiKey) {
  if (VENDORS[vendor]?.kind === 'hosted' && !String(apiKey ?? '')) throw new Error(phrase('Paste the API key of the provider.'));
}
export function modelBody({name, provider, providerModelId, contextTokens, inputPerMillion = '0', outputPerMillion = '0', now = new Date(), allowed = true}) {
  const model = String(providerModelId ?? '').trim();
  if (!MODEL.test(model)) throw new Error(phrase('Enter the model name at the provider, for example claude-sonnet-4-5.'));
  const tokens = Number(contextTokens);
  if (!Number.isInteger(tokens) || tokens < 1 || tokens > 10000000) throw new Error(phrase('Enter the context size in tokens (1 to 10,000,000).'));
  for (const value of [inputPerMillion, outputPerMillion]) if (!MONEY.test(String(value).trim())) throw new Error(phrase('Enter prices in US dollars as plain numbers, for example 3 or 0.15.'));
  return {id: name, provider, providerModelId: model, providerRevision: null, reproducibility: 'provider_unversioned', capabilities: ['text'], contextTokens: tokens,
    price: {currency: 'USD', inputPerMillion: String(inputPerMillion).trim(), outputPerMillion: String(outputPerMillion).trim(), observedAt: now.toISOString()}, allowed: allowed !== false};
}
// A routing policy after a model joined it. Without a policy, the model is the first one (a fixed policy needs a pinned one).
// With one, the model is added to the allowed models; `pin` also pins it for every mode.
export function policyBody({existing, model, regions, retention, pin, id = POLICY_ID}) {
  const pinned = {ask: model.id, explain: model.id, act: model.id};
  if (!existing) return {id, mode: 'fixed', allowedModels: [model], regions: [...new Set(regions)], retention, externalContextAllowed: true, budgetUsd: '100', rules: {pinnedByMode: pinned}};
  const refs = existing.allowedModels.some(ref => ref.id === model.id) ? existing.allowedModels.map(ref => ref.id === model.id ? model : ref) : [...existing.allowedModels, model];
  if (refs.length > 200) throw new Error(phrase('The policy holds up to 200 endpoints.'));
  const body = {id, mode: pin ? 'fixed' : existing.mode, allowedModels: refs, regions: [...new Set([...existing.regions, ...regions])],
    retention: retention === 'provider_policy' ? 'provider_policy' : existing.retention, externalContextAllowed: pin ? true : existing.externalContextAllowed, budgetUsd: existing.budgetUsd};
  const rules = pin ? {pinnedByMode: pinned} : existing.rules;
  if (rules) body.rules = rules;
  return body;
}
export const decisionBody = (policy = POLICY_ID, endpoint) => ({policy, mode: 'ask', classification: 'internal', inputTokens: 100, outputTokens: 100, hasContext: true, ...(endpoint ? {endpoint} : {})});

// Served entities of an endpoint (SRV-02, SRV-03): the policy keeps them in rules.servedEndpoints[endpoint]; an endpoint without an entry has one
// entity (its own model) with 100% of the traffic, at version 1. The server owns `version` (it rises when the entities change).
export function servedOf(policy, id) {
  const found = policy?.rules?.servedEndpoints?.[id];
  return found ? {version: found.version, entities: found.entities.map(entity => ({...entity}))} : {version: 1, entities: [{name: id, model: id, trafficPercentage: 100}]};
}
export const trafficText = entities => entities.length === 1 ? `${entities[0].trafficPercentage}%` : entities.map(entity => `${entity.name}: ${entity.trafficPercentage}%`).join(', ');
// What the server would refuse, in words: at least one entity, names and models used once, whole percentages that add up to 100.
export function servedCheck(entities) {
  if (!entities.length) return phrase('Keep at least one served entity.');
  const names = entities.map(entity => String(entity.name ?? '').trim());
  if (!names.every(name => ID.test(name))) return phrase('Name every served entity with letters, numbers, dots, hyphens or underscores, starting with a letter or number.');
  if (new Set(names).size !== names.length) return phrase('Each served entity needs its own name.');
  if (new Set(entities.map(entity => entity.model)).size !== entities.length) return phrase('Each served entity needs a different model.');
  const pct = entities.map(entity => entity.trafficPercentage);
  if (!pct.every(value => Number.isInteger(value) && value >= 0 && value <= 100)) return phrase('Traffic must be a whole number from 0 to 100.');
  const sum = pct.reduce((total, value) => total + value, 0);
  return sum === 100 ? '' : phrase`Traffic must add up to 100% (now ${sum}%).`;
}
// What the foot of "Edit traffic" shows for the typed entities: the running total and what still blocks Save (empty = can save).
export function servedFoot(entities) {
  const sum = entities.reduce((total, row) => total + (Number.isFinite(row.trafficPercentage) ? row.trafficPercentage : 0), 0);
  return {sum, problem: servedCheck(entities)};
}
// The "serving" policy after the entities of one endpoint changed; everything else stays as it is.
export function servedBody({existing, endpoint, entities}) {
  const problem = servedCheck(entities);
  if (problem) throw new Error(problem);
  if (!existing.allowedModels.some(ref => ref.id === endpoint) || !entities.every(entity => existing.allowedModels.some(ref => ref.id === entity.model))) throw new Error(phrase('Every served entity must use a model of the serving policy.'));
  const rules = existing.rules ?? {pinnedByMode: {}};
  const current = servedOf(existing, endpoint);
  const body = {id: existing.ref.id, mode: existing.mode, allowedModels: existing.allowedModels, regions: existing.regions, retention: existing.retention, externalContextAllowed: existing.externalContextAllowed, budgetUsd: existing.budgetUsd,
    rules: {...rules, servedEndpoints: {...(rules.servedEndpoints ?? {}), [endpoint]: {version: current.version, entities: entities.map(entity => ({name: String(entity.name).trim(), model: entity.model, trafficPercentage: entity.trafficPercentage}))}}}};
  return body;
}

// AI Gateway of an endpoint (SRV-05/06/07/09): the policy keeps it in rules.gateway[endpoint]. No entry = fallbacks on, use tracking on, no rate limits,
// no inference table. Route optimization is not stored: this installation has a single in-process route (see the form).
export function gatewayOf(policy, id) {
  const found = policy?.rules?.gateway?.[id] ?? {}, limit = key => (found.rateLimits ?? []).find(item => item.key === key) ?? {};
  const pair = key => ({calls: limit(key).calls ?? null, tokens: limit(key).tokens ?? null});
  const guard = found.guardrails ?? {}, action = value => ['block', 'mask'].includes(value) ? value : 'none';
  return {fallbackEnabled: found.fallbackEnabled !== false, usageTracking: found.usageTracking !== false, inferenceTable: found.inferenceTable === true, endpoint: pair('endpoint'), user: pair('user'),
    guardrails: {inputPii: action(guard.inputPii), outputPii: action(guard.outputPii), inputSafety: guard.inputSafety === true, outputSafety: guard.outputSafety === true, safetyModel: guard.safetyModel ?? ''}};
}
// The forms works on text so a blank box means "no limit".
export function gatewayDraft(gateway) {
  const text = value => value === null ? '' : String(value);
  return {fallbackEnabled: gateway.fallbackEnabled, usageTracking: gateway.usageTracking, inferenceTable: gateway.inferenceTable,
    epCalls: text(gateway.endpoint.calls), epTokens: text(gateway.endpoint.tokens), userCalls: text(gateway.user.calls), userTokens: text(gateway.user.tokens),
    inputPii: gateway.guardrails.inputPii, outputPii: gateway.guardrails.outputPii, inputSafety: gateway.guardrails.inputSafety, outputSafety: gateway.guardrails.outputSafety, safetyModel: gateway.guardrails.safetyModel};
}
const limitValue = value => { const text = String(value ?? '').trim(); return text === '' ? null : /^[0-9]{1,12}$/.test(text) ? Number(text) : NaN; };
export function gatewayCheck(draft) {
  for (const key of ['epCalls', 'epTokens', 'userCalls', 'userTokens']) { const value = limitValue(draft[key]); if (Number.isNaN(value) || value === 0) return phrase('Rate limits are whole numbers of at least 1, or empty for no limit.'); }
  if ((draft.inputSafety || draft.outputSafety) && !draft.safetyModel) return phrase('Pick the safety model that classifies the text, or turn safety filtering off.');
  return '';
}
// AI Guardrails: sent only when something is on, so an endpoint without guardrails keeps the same stored shape as before.
const guardrailsBody = draft => {
  const safety = !!draft.inputSafety || !!draft.outputSafety, inputPii = draft.inputPii ?? 'none', outputPii = draft.outputPii ?? 'none';
  if (!safety && inputPii === 'none' && outputPii === 'none') return {};
  return {guardrails: {inputPii, outputPii, inputSafety: !!draft.inputSafety, outputSafety: !!draft.outputSafety, ...(draft.safetyModel ? {safetyModel: draft.safetyModel} : {})}};
};
export const piiText = action => action === 'block' ? phrase('Block') : action === 'mask' ? phrase('Mask') : phrase('None');
// The "serving" policy after the AI Gateway of one endpoint changed; everything else (served entities included) stays as it is.
export function gatewayBody({existing, endpoint, draft}) {
  const problem = gatewayCheck(draft);
  if (problem) throw new Error(problem);
  if (!existing.allowedModels.some(ref => ref.id === endpoint)) throw new Error(phrase('This endpoint is not part of the serving policy.'));
  const rateLimits = [['endpoint', 'epCalls', 'epTokens'], ['user', 'userCalls', 'userTokens']].flatMap(([key, calls, tokens]) => {
    const c = limitValue(draft[calls]), t = limitValue(draft[tokens]);
    return c === null && t === null ? [] : [{key, ...(c === null ? {} : {calls: c}), ...(t === null ? {} : {tokens: t})}];
  });
  const rules = existing.rules ?? {pinnedByMode: {}};
  return {id: existing.ref.id, mode: existing.mode, allowedModels: existing.allowedModels, regions: existing.regions, retention: existing.retention, externalContextAllowed: existing.externalContextAllowed, budgetUsd: existing.budgetUsd,
    rules: {...rules, gateway: {...(rules.gateway ?? {}), [endpoint]: {rateLimits, fallbackEnabled: !!draft.fallbackEnabled, usageTracking: !!draft.usageTracking, inferenceTable: !!draft.inferenceTable, ...guardrailsBody(draft)}}}};
}

// What the server says when the call cannot be made, in words the screen can show.
export function unavailable(error) { return [501, 503].includes(error?.status); }
export function servingError(error, host = '') {
  const fields = Array.isArray(error?.details) ? error.details : [];
  const has = (field, reason) => fields.some(item => item.field === field && (!reason || item.reason === reason));
  if (error?.status === 400 && has('body.endpoint', 'denied')) return phrase`The host ${host || 'of this API'} is not allowed in this installation. An administrator must add it to DATACUBE_MODEL_CLOUD_HOSTS (a local model goes in DATACUBE_MODEL_LOCAL_HOSTS) and restart the API and the egress gate.`;
  if (error?.status === 422 && has('body.kind')) return phrase('This installation has no adapter for this kind of provider, so the endpoint cannot be used.');
  if (error?.status === 503 && has('body.apiKey')) return phrase('The secrets vault is closed, so the key could not be stored. Nothing was saved.');
  if (error?.status === 400 && has('body.apiKey')) return phrase('The server did not accept this key. Paste it as one line without spaces.');
  if (error?.status === 400 && fields.some(item => String(item.field).includes('servedEndpoints'))) return phrase('The server did not accept these served entities. Check that traffic adds up to 100% and that every model is part of the serving policy.');
  if (error?.status === 400 && fields.some(item => String(item.field).includes('rules.gateway'))) return phrase('The server did not accept these AI Gateway settings. Rate limits are whole numbers of at least 1.');
  if (error?.status === 400 && has('body.allowedModels')) return phrase('The routing policy changed. Reload and try again.');
  if (error?.status === 403) return phrase('You do not have permission to manage serving endpoints.');
  if (error?.status === 409 && error.code === 'revision_conflict') return phrase('This endpoint changed. Reload and try again.');
  if (error?.status === 409) return phrase('An endpoint, provider or model with this name already exists (an earlier attempt may have stopped halfway). Choose another name.');
  if (error?.status === 412) return phrase('This endpoint changed in the meantime. Reload and try again.');
  if (error?.status === 429) return phrase('The server is limiting requests. Try again shortly.');
  const where = fields.length ? ' (' + fields.map(item => `${item.field}: ${item.reason}`).join('; ') + ')' : '';
  return ([error?.status, error?.code, error?.message].filter(Boolean).join(' · ') + where) || phrase('The server did not confirm the action.');
}
export function decisionText(decision) {
  const reasons = {fixed: phrase('the policy pins this model'), rules: phrase('the routing rules chose it'), automatic: phrase('the automatic router chose it'), timeout_fallback: phrase('fallback after a timeout'), low_confidence_fallback: phrase('fallback for low confidence'), error_fallback: phrase('fallback after an error')};
  return {selected: decision.selected.id, reason: reasons[decision.reason] ?? decision.reason, candidates: decision.candidates.map(item => item.model.id), cost: decision.costUsd, latency: decision.latencyMillis, entity: decision.trace?.servedEntity ?? ''};
}

const path = (kind, id) => `/v1/${kind}/${segment(id)}`;
const ok = (value, label) => { if (!value || typeof value !== 'object' || !value.ref) throw new Error(phrase`The server returned an incompatible ${label}.`); return value; };
const missing = error => error?.status === 404;
export const servingApi = {
  // A routing policy ("serving" unless asked for another), or null when it does not exist yet (the server answers 404 for missing and for hidden alike).
  async policy(signal, id = POLICY_ID) {
    try { const found = await request(path('routing-policies', id), {signal}); return {...ok(found.body, 'policy'), etag: found.etag}; }
    catch (error) { if (missing(error)) return null; throw error; }
  },
  async model(id, signal) { const found = await request(path('models', id), {signal}); return {...ok(found.body, 'model'), etag: found.etag}; },
  async provider(id, signal) { const found = await request(path('providers', id), {signal}); return {...ok(found.body, 'provider'), etag: found.etag}; },
  // Every endpoint of the default policy with its model and provider. A model that cannot be read is listed as Unavailable.
  async list(signal) {
    const policy = await this.policy(signal);
    if (!policy) return {policy: null, items: []};
    const items = await Promise.all(policy.allowedModels.map(async ref => {
      try { const model = await this.model(ref.id, signal); const provider = await this.provider(model.provider.id, signal); return {id: ref.id, model, provider}; }
      catch (error) { if (signal?.aborted) throw error; return {id: ref.id, model: null, provider: null, failed: error?.status ?? 0}; }
    }));
    return {policy, items};
  },
  async get(id, signal) {
    const policy = await this.policy(signal);
    if (!policy?.allowedModels.some(model => model.id === id)) throw Object.assign(new Error(phrase('Serving endpoint not found.')), {status: 404});
    const model = await this.model(id, signal);
    return {policy, item: {id, model, provider: await this.provider(model.provider.id, signal)}};
  },
  createProvider: body => change('/v1/providers', {body}).then(done => ({...done.body, etag: done.etag})),
  createModel: body => change('/v1/models', {body}).then(done => ({...done.body, etag: done.etag})),
  reviseProvider: (id, body, etag) => change(`${path('providers', id)}/revisions`, {body, etag}).then(done => ({...done.body, etag: done.etag})),
  reviseModel: (id, body, etag) => change(`${path('models', id)}/versions`, {body, etag}).then(done => ({...done.body, etag: done.etag})),
  savePolicy: (body, etag) => etag ? change(`${path('routing-policies', body.id)}/versions`, {body, etag}).then(done => done.body) : change('/v1/routing-policies', {body}).then(done => done.body),
  decide: body => change('/v1/routing-decisions', {body}).then(done => done.body),
};
