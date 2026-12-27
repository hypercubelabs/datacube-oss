// Automate screen on the real API: list, detail with execution history, pause and resume, and the creation wizard (Condition, Effects, Review).
import {S} from '../core/store.js';
import {openResourceMenu} from './resource-lifecycle-menu.js';
import {openConfirm} from './dx-dialog.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
import {AUTO} from '../core/automate-strings.js';
import {automateApi, allPages} from '../services/automate-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {actionsApi, allActionPages} from '../services/actions-api.js';
import {functionApi} from '../services/ontology-functions.js';
import {notificationsApi} from '../services/notifications-api.js';
import {loadPeople} from '../services/people.js';
import {automationBody, stepError, actionParams, functionParams, defaultMap} from '../services/automate-bodies.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';

let controller, timer, lifecycleIntent=0;
const route = () => S.ui.route === 'automate';
export const autoState = () => (S.ui.auto ||= {list: {status: 'idle', items: []}, q: '', stateFilter: '', refs: {status: 'idle', types: [], actions: [], functions: [], versions: {}, dests: [], failed: false}, detail: null, wiz: null, busy: null, note: null});
export function cancelAutomate() { controller?.abort(); clearTimeout(timer); }
// The server's own sentence when it wrote one; otherwise ours.
export const friendly = (error, fallback = AUTO.createFail) => error?.serverMessage || (error?.status ? error.message : error?.message) || fallback;

export const freshWizard = typeId => ({
  step: 0, kind: 'objects', typeId: typeId || '', filters: [], trigger: 'entered', every: 60,
  mode: 'interval', amount: '1', unit: 'hours', startAt: '', cron: '0 9 * * *',
  effects: [], name: '', description: '', maxPerDay: '100', error: '', saving: false,
});
export const wizardContext = () => { const r = autoState().refs; return {types: r.types, actions: r.actions, versions: r.versions, now: new Date()}; };

async function loadRefs(signal) {
  const u = autoState(), r = u.refs;
  if (r.status === 'ready') return;
  r.status = 'loading'; r.failed = false; render();
  const take = async (read, fallback) => { try { return await read(); } catch { r.failed = true; return fallback; } };
  const [types, actions, functions, dests] = await Promise.all([
    take(() => allActionPages(args => ontologyApi.types({...args, limit: 100, signal}), signal), []),
    take(() => allActionPages(args => actionsApi.definitions({...args, signal}), signal), []),
    take(async () => (await functionApi.list(signal)).items.filter(f => f.status !== 'deleted' && f.status !== 'deprecated' && f.latestVersion), []),
    take(() => notificationsApi.usable(signal), []),
  ]);
  if (signal?.aborted) return;
  Object.assign(r, {types, actions, functions, dests, status: 'ready'});
}
async function loadList(signal) {
  const u = autoState(); u.list = {status: 'loading', items: u.list.items || []}; render();
  try { const items = await allPages(args => automateApi.list({...args, signal,archived:u.archived}), signal); if (signal.aborted || !route()) return; u.list = {status: 'ready', items}; loadPeople(signal).then(() => route() && render()).catch(() => {}); }
  catch (error) { if (signal.aborted || !route()) return; u.list = {status: 'error', items: [], error: friendly(error, AUTO.loadFail)}; }
  render();
}
async function loadDetail(id, signal, quiet) {
  const u = autoState();
  if (!quiet) { u.detail = {status: 'loading', id, tab: u.detail?.id === id ? u.detail.tab : 'history'}; render(); }
  try {
    const [item, runs] = await Promise.all([automateApi.get(id, signal), allPages(args => automateApi.runs(id, {...args, signal}), signal)]);
    if (signal.aborted || !route() || S.ui.params?.id !== id) return;
    u.detail = {status: 'ready', id, item, runs, sel: Math.min(u.detail?.sel ?? 0, Math.max(runs.length - 1, 0))};
    loadPeople(signal).then(() => route() && render()).catch(() => {});
    clearTimeout(timer); timer = setTimeout(() => { if (route() && S.ui.params?.id === id && !u.busy) loadDetail(id, controller.signal, true); }, 15000);
  } catch (error) { if (signal.aborted || !route()) return; if (quiet) return; u.detail = {status: 'error', id, error: error.status === 404 ? AUTO.notFoundText : friendly(error, AUTO.loadFail)}; }
  render();
}
export async function loadAutomatePage() {
  controller?.abort(); clearTimeout(timer); lifecycleIntent++; controller = new AbortController();
  const signal = controller.signal, p = S.ui.params || {}, u = autoState(); u.note = null;u.archived=p.archived==='true';
  if (p.new) {
    // Other type wizard (e.g. open before another screen) is not valid for the type requested at the address.
    if (!u.wiz || (p.t && u.wiz.typeId !== p.t)) u.wiz = freshWizard(p.t);
    render(); await loadRefs(signal); if (signal.aborted || !route()) return; render(); return;
  }
  u.wiz = null;
  const refs = loadRefs(signal).then(() => !signal.aborted && route() && render());
  if (p.id) { await loadDetail(p.id, signal); return refs; }
  u.detail=null; await loadList(signal); return refs;
}

// ---- wizard helpers ----
const wz = () => autoState().wiz;
const pathSet = (root, path, value) => {
  const keys = path.split('.'); let at = root;
  for (const k of keys.slice(0, -1)) at = at[k] ??= {};
  at[keys.at(-1)] = value;
};
const typeOf = () => autoState().refs.types.find(t => t.id === wz().typeId);
async function ensureVersions(functionId) {
  const r = autoState().refs;
  if (r.versions[functionId]) return;
  try { r.versions[functionId] = (await functionApi.versions(functionId)).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)); }
  catch { r.versions[functionId] = []; }
}
const effectParams = e => {
  const r = autoState().refs;
  if (e.kind === 'action') return actionParams(r.actions.find(a => a.id === e.actionId));
  if (e.kind === 'function') return functionParams((r.versions[e.functionId] || []).find(v => v.version === e.version));
  return [];
};
const remap = e => { e.map = defaultMap(effectParams(e), wz().typeId, wz().kind === 'time'); };

const itemFor = el => {
  const u=autoState(),id=el.dataset.id||S.ui.params?.id;
  return S.ui.params?.id ? (u.detail?.item?.id===id?u.detail.item:null) : u.list.items.find(x=>x.id===id);
};
export const AUTOA = {
  auArchived(){location.hash=autoState().archived?'#/automate':'#/automate?archived=true';},
  auMenu(el){const u=autoState(),item=itemFor(el);if(item)openResourceMenu(el,()=>AUTOA.auLifecycle(el),item.archived?lt.restore:lt.delete);},
  async auLifecycle(el){const u=autoState(),view=location.hash,generation=controller,intent=++lifecycleIntent;let item=itemFor(el);if(!item||u.busy)return;const archive=!item.archived;
    const errorText=e=>e?.status===403?AUTO.archivePermission:e?.details?.some(d=>d.field==='runs')?AUTO.archiveRunning:friendly(e,AUTO.stateFail);
    if(archive){try{item=await automateApi.get(item.id);}catch(e){toast(errorText(e),true);return;}}
    if(!route()||location.hash!==view||controller!==generation||intent!==lifecycleIntent)return;
    openConfirm({title:archive?AUTO.archiveTitle:AUTO.restoreTitle,text:archive?AUTO.archiveConfirm(item.name):AUTO.restoreConfirm(item.name),label:archive?lt.delete:lt.restore,danger:archive,async run(){if(!route()||location.hash!==view||controller!==generation||intent!==lifecycleIntent)return;u.busy=item.id;render();try{await automateApi.setArchived(item,archive);toast(archive?AUTO.archived:AUTO.restored);if(route()&&location.hash===view){if(S.ui.params?.id)location.hash='#/automate';else await loadAutomatePage();}}catch(e){return errorText(e);}finally{u.busy=null;if(route())render();}}});
  },
  auRetry() { return loadAutomatePage(); },
  auRefresh() { return loadAutomatePage(); },
  auNew() { autoState().wiz = null; location.hash = '#/automate?new=1'; },
  auTab(el) { const d = autoState().detail; if (d) { d.tab = el.dataset.value; render(); } },
  auRun(el) { const d = autoState().detail; if (d) { d.sel = Number(el.dataset.value) || 0; render(); } },
  async auToggle(el) {
    const u = autoState(), d = u.detail, item = itemFor(el);
    if (!item || u.busy) return;
    const next = item.state === 'paused' ? 'enabled' : 'paused';
    u.busy = item.id; u.note = null; render();
    try {
      const updated = await automateApi.setState(item, next);
      u.list.items = u.list.items.map(x => x.id === updated.id ? updated : x);
      if (d?.item?.id === updated.id) d.item = updated;
      u.note = {ok: true, text: next === 'paused' ? AUTO.paused : AUTO.resumed}; toast(u.note.text);
    } catch (error) { u.note = {ok: false, text: error.status === 409 || error.status === 412 ? AUTO.stateFail : friendly(error, AUTO.stateFail)}; }
    u.busy = null; render();
    if (u.note.ok === false && S.ui.params?.id) loadDetail(S.ui.params.id, controller.signal, true);
  },
  // wizard
  auKind(el) { const w = wz(); w.kind = el.dataset.value; w.error = ''; w.effects.forEach(remap); render(); },
  auFilterAdd() { const w = wz(); if (w.filters.length < 8) w.filters.push({property: '', operator: 'eq', value: ''}); render(); },
  auFilterDel(el) { wz().filters.splice(Number(el.dataset.index), 1); render(); },
  async auEffectAdd(el) {
    const w = wz(); if (w.effects.length >= 3) return;
    const kind = el.dataset.value, e = {kind, actionId: '', functionId: '', version: '', destinationId: '', label: '', map: {}};
    w.effects.push(e); render();
  },
  auEffectDel(el) { wz().effects.splice(Number(el.dataset.index), 1); render(); },
  auPrev() { const w = wz(); w.step = Math.max(0, w.step - 1); w.error = ''; render(); },
  auNext() {
    const w = wz(), message = stepError(w, w.step, wizardContext());
    if (message) { w.error = message; render(); return; }
    w.error = ''; w.step = Math.min(2, w.step + 1); render();
  },
  async auCreate() {
    const w = wz(); if (!w || w.saving) return;
    let body;
    try { body = automationBody(w, wizardContext()); } catch (error) { w.error = error.message; render(); return; }
    w.saving = true; w.error = ''; render();
    try {
      const created = await automateApi.create(body);
      const u = autoState(); u.wiz = null; u.detail = null; toast(AUTO.created);
      location.hash = '#/automate?id=' + encodeURIComponent(created.id);
    } catch (error) { w.saving = false; w.error = friendly(error); render(); }
  },
};
export const AUTOI = {
  auQuery(el) { autoState().q = el.value; render(); },
  auStateFilter(el) { autoState().stateFilter = el.value; render(); },
  // data-path: where the value goes in the wizard. data-render: redraw after the change (selects and radios).
  async auSet(el, event) {
    const w = wz(); if (!w) return;
    const path = el.dataset.path, value = el.type === 'checkbox' ? el.checked : el.value;
    pathSet(w, path, value); w.error = '';
    const m = /^(filters|effects)\.(\d+)\.(\w+)$/.exec(path);
    if (m && m[1] === 'filters' && m[3] === 'property') { Object.assign(w.filters[m[2]], {operator: 'eq', value: ''}); }
    if (path === 'typeId') { w.filters = []; w.effects.forEach(remap); }
    if (m && m[1] === 'effects') {
      const e = w.effects[m[2]];
      if (m[3] === 'actionId') remap(e);
      if (m[3] === 'functionId') { e.version = ''; e.map = {}; render(); await ensureVersions(value); e.version = autoState().refs.versions[value]?.[0]?.version || ''; remap(e); render(); return; }
      if (m[3] === 'version') remap(e);
    }
    const sm = /^effects\.(\d+)\.map\.(\w+)\.src$/.exec(path);
    if (sm) w.effects[sm[1]].map[sm[2]].value = '';
    if (el.dataset.render && event?.type === 'change') render();
  },
};
