import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {activityApi} from '../services/activity-api.js';
import {servingApi as api, vendorOf, hostOf, providerBody, modelBody, policyBody, decisionBody, decisionText, servingError, unavailable, stateOf, servedOf, servedBody, servedFoot} from '../services/serving-api.js';

let epoch = 0;
const active = () => S.ui.route === 'ai-gateway' && S.ui.params?.tab === 'endpoints';
export const servingState = () => S.ui.sv ||= {mode: 'list', status: 'loading', items: [], policy: null, query: '', panel: 'overview'};
const paint = () => { if (active()) render(); };
export const rowOf = (policy, {id, model, provider, failed}) => ({
  id, model, provider, failed, state: stateOf(provider, model),
  createdBy: model?.createdBy ?? '', owner: model?.createdByName || model?.createdBy || '',
  served: servedOf(policy, id),
  vendor: provider ? vendorOf(provider) : 'custom', host: provider ? hostOf(provider.endpoint) : '', modelName: model?.providerModelId ?? '',
});
const fail = (u, error, host) => { u.error = servingError(error, host); u.busy = false; paint(); };

export async function loadServing() {
  if (!active()) return;
  const version = ++epoch, u = servingState(), p = S.ui.params;
  Object.assign(u, {mode: p.id ? 'detail' : 'list', id: p.id || '', panel: ['overview', 'configuration', 'permissions', 'usage'].includes(p.panel) ? p.panel : 'overview', status: 'loading', error: null, notice: null, busy: false, dialog: null, test: null, editing: false, item: null, edit: null, ents: null});
  paint();
  try {
    if (u.mode === 'detail') {
      const {policy, item} = await api.get(u.id);
      if (version !== epoch) return;
      void activityApi.record('serving_endpoint', u.id);
      u.policy = policy; u.item = rowOf(policy, item); u.edit = {model: item.model.providerModelId, apiKey: ''}; u.ents = null;
    } else {
      const {policy, items} = await api.list();
      if (version !== epoch) return;
      u.policy = policy; u.items = items.map(item => rowOf(policy, item));
    }
    u.status = 'ready';
  } catch (error) {
    if (version !== epoch) return;
    if (unavailable(error)) u.status = 'unavailable';
    else Object.assign(u, {status: 'error', error: servingError(error)});
  }
  paint();
}
export const cancelServing = () => { epoch++; delete S.ui.sv; };

const guard = fn => (...args) => {
  const u = servingState();
  try { const value = fn(u, ...args); value?.catch?.(error => { u.error = error instanceof Error && !error.status ? error.message : servingError(error); u.busy = false; paint(); }); return value; }
  catch (error) { u.error = error.message; u.busy = false; paint(); }
};

// Adds (or refreshes) a model in the "serving" policy, the list of this screen.
async function joinPolicy(modelRef, provider) {
  const existing = await api.policy();
  return api.savePolicy(policyBody({existing, model: modelRef, regions: provider.regions, retention: provider.retention, pin: false}), existing?.etag);
}

export const SVA = {
  svRetry: () => loadServing(),
  svRefresh: () => loadServing(),
  svEditToggle: guard(u => { u.editing = !u.editing; if (!u.editing && u.item) u.edit = {model: u.item.model.providerModelId, apiKey: ''}; paint(); }),
  svSort: guard((u, el) => { const key = el.dataset.key; if (u.sort === key || (!u.sort && key === 'modified')) u.dir = -(u.dir || -1); else { u.sort = key; u.dir = 1; } paint(); }),
  svMine: guard(u => { u.mine = !u.mine; paint(); }),
  svClear: () => { servingState().query = ''; paint(); },
  svErrClose: guard(u => { u.error = null; paint(); }),
  svDialogClose: guard(u => { u.dialog = null; paint(); }),
  svToggle: guard(async u => {
    if (u.busy) return; const {provider} = u.item; u.busy = true; u.error = null; paint();
    try {
      await api.reviseProvider(provider.ref.id, providerBody({name: provider.ref.id, vendor: vendorOf(provider), endpoint: provider.endpoint, region: provider.regions[0], allowed: !provider.allowed}), provider.etag);
    } catch (error) { return fail(u, error); }
    toast(provider.allowed ? phrase('Endpoint disabled') : phrase('Endpoint enabled')); await loadServing();
  }),
  svSave: guard(async u => {
    if (u.busy) return; const {provider, model} = u.item, e = u.edit, host = hostOf(provider.endpoint);
    const changedModel = e.model.trim() !== model.providerModelId, changedKey = e.apiKey !== '';
    if (!changedModel && !changedKey) return;
    u.busy = true; u.error = null; paint();
    try {
      if (changedKey) await api.reviseProvider(provider.ref.id, providerBody({name: provider.ref.id, vendor: vendorOf(provider), endpoint: provider.endpoint, region: provider.regions[0], allowed: provider.allowed, apiKey: e.apiKey}), provider.etag);
      if (changedModel) {
        const fresh = await api.model(model.ref.id), revised = await api.reviseModel(model.ref.id, modelBody({name: model.ref.id, provider: fresh.provider, providerModelId: e.model, contextTokens: fresh.contextTokens, inputPerMillion: fresh.price.inputPerMillion, outputPerMillion: fresh.price.outputPerMillion, allowed: fresh.allowed}), fresh.etag);
        await joinPolicy(revised.ref, provider);
      }
    } catch (error) { return fail(u, error, host); }
    e.apiKey = ''; u.editing = false; toast(phrase('Endpoint saved')); await loadServing();
  }),
  // Served entities: edit the traffic split, add an entity (another model of the policy). Saving makes a new version of the endpoint.
  svEntToggle: guard(u => { u.ents = u.ents ? null : u.item.served.entities.map(entity => ({...entity})); paint(); }),
  svEntAdd: guard(u => {
    if (!u.ents) u.ents = u.item.served.entities.map(entity => ({...entity}));
    const used = new Set(u.ents.map(entity => entity.model)), free = u.policy.allowedModels.find(ref => !used.has(ref.id));
    if (!free) return;
    u.ents.push({name: free.id, model: free.id, trafficPercentage: 0}); paint();
  }),
  svEntRemove: guard((u, el) => { u.ents.splice(Number(el.dataset.i), 1); paint(); }),
  svEntSave: guard(async u => {
    if (u.busy || !u.ents) return;
    const body = servedBody({existing: u.policy, endpoint: u.item.id, entities: u.ents});
    u.busy = true; u.error = null; paint();
    try { await api.savePolicy(body, u.policy.etag); } catch (error) { return fail(u, error); }
    u.ents = null; toast(phrase('Served entities saved')); await loadServing();
  }),
  svTest: guard(async u => {
    u.dialog = {kind: 'test', status: 'loading'}; paint();
    try { u.dialog = {kind: 'test', status: 'ready', result: decisionText(await api.decide(decisionBody(undefined, u.mode === 'detail' ? u.item?.id : undefined)))}; }
    catch (error) { u.dialog = {kind: 'test', status: 'error', error: servingError(error)}; }
    paint();
  }),
};
export const SVI = {
  svQuery(el) { servingState().query = el.value; paint(); focus('[data-focus="sv-search"]'); },
  svEnt(el) {
    const u = servingState(), entity = u.ents?.[Number(el.dataset.i)]; if (!entity || u.busy) return;
    const key = el.dataset.key, old = entity.model;
    entity[key] = key === 'trafficPercentage' ? (el.value === '' ? NaN : Number(el.value)) : el.value;
    if (key === 'model') { if (entity.name === old) entity.name = el.value; paint(); }
    if (key === 'trafficPercentage') {
      // Typing does not repaint (the field would lose its caret): the total and Save follow every change in place.
      const {sum, problem} = servedFoot(u.ents), total = document.querySelector('[data-served-total]'), save = document.querySelector('[data-served-save]');
      if (total) total.textContent = phrase`Total: ${sum}%${problem ? ` · ${problem}` : ''}`;
      if (save) save.disabled = !!problem;
    }
  },
  svEdit(el) { const u = servingState(); if (u.edit && !u.busy) u.edit[el.dataset.key] = el.value; },
};
