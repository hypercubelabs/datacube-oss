import {phrase} from '../core/i18n.js';
import {openResourceMenu} from './resource-lifecycle-menu.js';
// Workshop on the real API: applications of widgets over ontology objects. The editor keeps a draft on the server (POST /v1/apps,
// POST /v1/apps/{id}/draft with If-Match), publishes it, and the viewer reads each widget with an ephemeral state (variables).
// The action button only proposes: the proposal goes to the approval queue of Actions, nothing is applied from here.
import {S} from '../core/store.js';
import {activityApi} from '../services/activity-api.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {appsApi} from '../services/apps-api.js';
import {widgetReadBody, proposalBody} from '../services/apps-bodies.js';
import {actionsApi,allActionPages} from '../services/actions-api.js';
import * as M from '../services/workshop-model.js';
import {realState} from '../services/dx-real.js';
import {parameterTypes} from '../services/action-rules.js';
import {ensureTypes} from './ontology.js';
import {openForm,openConfirm} from './dx-dialog.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
import {openItemShare} from './permissions.js';
import {openRulesAction} from './action-rules-propose.js';
import {describe, typeOf, cellText, isNumeric} from '../pages/live-kit.js';
import {widgetActions, cancelWidgets} from './workshop-widgets.js';
import {NEW_KINDS} from '../services/workshop-widgets.js';
import {remember, undo} from '../services/analysis-model.js';
import {computeCards} from './quiver-real.js';
import {functionApi} from '../services/ontology-functions.js';

let controller,trashIntent=0;
const active = () => S.ui.route === 'workshop';
export const workshopState = () => S.ui.workshopReal ||= {q: '', list: {status: 'idle', items: [], error: ''}, cur: null, defs: []};
export function cancelWorkshop() { trashIntent++;controller?.abort(); cancelWidgets(); }
const types = () => realState.types;
const typeOpts = () => types().map(t => [t.id, t.displayName || t.id]);
const versionOf = cur => cur.mode === 'edit' || cur.preview ? 'draft' : cur.app.ref.version;

async function readWidget(cur, w, signal) {
  cur.data[w.id] = {status: 'loading', page: cur.data[w.id]?.page};
  try {
    // DAT-266 (ONT-18): the Function widget reads the last execution of the viewer (resultId), if any.
    const resultId = w.kind === 'function' ? cur.fnRuns?.[w.id]?.executionId ?? null : null;
    const page = await appsApi.readWidget(cur.id, w.id, widgetReadBody(versionOf(cur), {state: M.stateOf(cur.doc.variables, cur.values), limit: 100, resultId}), {signal});
    if (signal.aborted) return;
    cur.data[w.id] = {status: 'ready', page};
    if (page.kind === 'quiver_dashboard') void computeCards(cur.data[w.id].results = {}, page.cards, signal, () => { if (active()) render(); });
  } catch (error) { if (signal.aborted) return; cur.data[w.id] = {status: 'error', error: describe(error)}; }
  if (active()) { render(); if (cur.mode) X.syncMap(cur); }
}
export const readAll = (cur, signal = controller?.signal) => Promise.all(cur.doc.widgets.map(w => readWidget(cur, w, signal)));

export async function loadWorkshop() {
  controller?.abort(); controller = new AbortController();
  const signal = controller.signal, u = workshopState(), p = S.ui.params || {};
  const ok = await ensureTypes(signal); if (!ok || signal.aborted || !active()) return;
  if ((p.mode === 'edit' || p.mode === 'app') && p.id) {
    void loadDefinitions().then(() => { if (active()) render(); });
    const mode = p.mode, preview = p.draft === '1';
    if (u.cur?.id !== p.id || u.cur.mode !== mode || u.cur.status === 'error') u.cur = {status: 'loading', id: p.id, mode, preview, data: {}, values: {}, doc: M.emptyDoc(''), dirty: false, sel: '', proposal: null};
    render();
    try {
      const r = mode === 'edit' || preview ? await appsApi.draft(p.id, {signal}) : await appsApi.published(p.id, {signal});
      if (signal.aborted) return;
      void activityApi.record('app', p.id);
      Object.assign(u.cur, {status: 'ready', etag: r.etag, app: r.doc.application, doc: M.docOf(r.doc), dirty: false, error: '', data: {}, history: []});
      u.cur.base = baseOf(u.cur.doc);
      render();
      // DAT-266 (ONT-18): arriving from "Use this function" > Workshop, the Function widget dialog opens once with the Function chosen.
      if (mode === 'edit' && p.fn && u.fnHandled !== `${p.id}:${p.fn}:${p.fv ?? ''}`) { u.fnHandled = `${p.id}:${p.fn}:${p.fv ?? ''}`; X.A.wwAdd({dataset: {value: 'function', fn: p.fn, fv: p.fv ?? ''}}); }
      await readAll(u.cur, signal);
    } catch (error) {
      if (signal.aborted) return;
      Object.assign(u.cur, error.status === 404 && mode === 'app' ? {status: 'unpublished'} : {status: 'error', error: describe(error)}); render();
    }
    return;
  }
  u.cur = null; u.list = {status: 'loading', items: u.list.items, error: ''}; render();
  if (p.fn) void functionApi.get(p.fn, signal).then(fn => { u.handoffName = fn.displayName; if (active()) render(); }, () => {});
  try { const items = await appsApi.list('operational', {signal}); if (signal.aborted) return; u.list = {status: 'ready', items, error: ''}; }
  catch (error) { if (signal.aborted) return; u.list = {status: 'error', items: [], error: describe(error)}; }
  render();
}

const guard = (mode) => { const cur = workshopState().cur; return cur?.status === 'ready' && (!mode || cur.mode === mode) ? cur : null; };
// ANL-04: each change saves the previous document in the draft history (only on screen); Undo returns a step.
const baseOf = doc => JSON.stringify(M.docBody(doc));
const change = (cur, doc) => { cur.history = remember(cur.history, cur.doc); cur.doc = doc; cur.dirty = true; render(); };
const props = type => (type?.properties ?? []).map(p => [p.name, p.name]);
// The widget just added or changed has no date until the draft is saved: the server reads the saved draft.
const needsSave = cur => cur.dirty;

function addForm(kind) {
  const cur = guard('edit'); if (!cur) return;
  if (NEW_KINDS.includes(kind)) return X.A.wwAdd({dataset: {value: kind}});
  const first = types()[0]?.id, sels = cur.doc.variables.filter(v => v.kind === 'selection');
  const title = {key: 'title', label: phrase('Title')};
  const typeField = {key: 'type', label: phrase('Object type'), type: 'select', options: typeOpts()};
  if (kind === 'object_table') return openForm({title: phrase('Add Object table'), note: phrase('The rows of one object type. Clicking a row selects the object for the other widgets.'), vals: {title: '', type: first}, fields: [title, typeField], label: phrase('Add'), run(v) { change(cur, M.addObjectTable(cur.doc, typeOf(types(), v.type), {title: v.title.trim()})); }});
  if (kind === 'filter') return openForm({title: phrase('Add Filter'), note: phrase('Tables and charts of the same type follow this filter.'), vals: {title: '', type: first, property: ''}, fields: v => { const t = typeOf(types(), v.type), ok = (t?.properties ?? []).filter(p => M.FILTER_TYPES.includes(p.type)); if (!ok.some(p => p.name === v.property)) v.property = ok[0]?.name || ''; return [title, typeField, {key: 'property', label: phrase('Property'), type: 'select', options: ok.map(p => [p.name, p.name])}]; }, label: phrase('Add'), run(v) { if (!v.property) return phrase('Choose a property.'); change(cur, M.addFilter(cur.doc, typeOf(types(), v.type), v.property, v.title.trim())); }});
  if (kind === 'chart') return openForm({title: phrase('Add Chart'), vals: {title: '', type: first, property: '', chartType: 'bar'}, fields: v => { const t = typeOf(types(), v.type); if (!(t?.properties ?? []).some(p => p.name === v.property)) v.property = t?.properties[0]?.name || ''; return [title, typeField, {key: 'property', label: phrase('Group by'), type: 'select', options: props(t)}, {key: 'chartType', label: phrase('Chart type'), type: 'select', options: [['bar', phrase('Bar')], ['pie', phrase('Pie')]]}]; }, label: phrase('Add'), run(v) { change(cur, M.addChart(cur.doc, typeOf(types(), v.type), v.property, {title: v.title.trim(), chartType: v.chartType})); }});
  if (kind === 'property') {
    if (!sels.length) return toast(phrase('Add an Object table first: a Property widget shows a property of the selected object.'), true);
    return openForm({title: phrase('Add Property'), vals: {title: '', sel: sels[0].name, property: ''}, fields: v => { const t = typeOf(types(), sels.find(s => s.name === v.sel)?.objectType.id); if (!(t?.properties ?? []).some(p => p.name === v.property)) v.property = t?.properties[0]?.name || ''; return [title, {key: 'sel', label: phrase('Selection'), type: 'select', options: sels.map(s => [s.name, s.name])}, {key: 'property', label: phrase('Property'), type: 'select', options: props(t)}]; }, label: phrase('Add'), run(v) { change(cur, M.addProperty(cur.doc, v.sel, v.property, v.title.trim())); }});
  }
  if (kind === 'action_button') {
    if (!sels.length) return toast(phrase('Add an Object table first: an Action button acts on the selected object.'), true);
    if (!workshopState().defs.length) return toast(phrase('No action type is published for you yet.'), true);
    const defs = workshopState().defs;
    return openForm({title: phrase('Add Action button'), wide: true, note: phrase('The button only proposes the action. A person approves it in Actions.'), vals: {title: '', def: defs[0].id, sel: sels[0].name, bind: ''}, fields: v => {
      const d = defs.find(x => x.id === v.def), selectionType=sels.find(s=>s.name===v.sel)?.objectType.id, names = d?.parameters ? d.parameters.filter(p=>p.kind!=='value'&&parameterTypes(p,d,realState.types).includes(selectionType)).map(p=>p.name) : (d?.inputs ?? []).map(c => c.name);
      if (!names.includes(v.bind)) v.bind = names[0] || '';
      const fixed = d?.parameters ? [{type:'heading',label:phrase('Other parameters are filled in the action form at use time.')}] : (d?.inputs ?? []).filter(c => c.name !== v.bind).map(c => ({key: 'in_' + c.name, label: `${c.name} (${c.type})`, req: c.nullable === false}));
      return [title, {key: 'def', label: phrase('Action type'), type: 'select', options: defs.map(x => [x.id, x.id])}, {key: 'sel', label: phrase('Selection'), type: 'select', options: sels.map(s => [s.name, s.name])}, {key: 'bind', label: phrase('Parameter that receives the selected object'), type: 'select', options: names.map(n => [n, n])}, ...fixed];
    }, label: phrase('Add'), run(v) {
      const d = defs.find(x => x.id === v.def), input = {};
      if(d.parameters&&!v.bind)return phrase('Choose a selection and a matching object parameter.');
      for (const c of d.inputs) if (c.name !== v.bind && String(v['in_' + c.name] ?? '').trim()) input[c.name] = {type: ['integer', 'decimal', 'boolean', 'date', 'timestamp'].includes(c.type) ? c.type : 'string', value: c.type === 'boolean' ? String(v['in_' + c.name]).trim() === 'true' : v['in_' + c.name].trim()};
      change(cur, M.addActionButton(cur.doc, {title: v.title.trim(), definition: d.ref, selectionVariable: v.sel, bindings: v.bind ? [{parameter: v.bind, variable: v.sel}] : [], input}));
    }});
  }
}

async function save(cur, publish) {
  if (cur.saving) return;
  cur.saving = true; cur.error = ''; render();
  try {
    const r = await appsApi.saveDraft(cur.id, M.docBody(cur.doc), cur.etag);
    Object.assign(cur, {etag: r.etag, app: r.doc.application, dirty: false, base: baseOf(cur.doc)});
    if (publish) { const p = await appsApi.publish(cur.id, cur.etag); Object.assign(cur, {etag: p.etag, app: p.doc.application}); toast(phrase('Application published')); } else toast(phrase('Draft saved'));
    cur.saving = false; render(); await readAll(cur);
  } catch (error) { cur.saving = false; cur.error = describe(error); render(); }
}

const X = widgetActions({guard, change, readAll, readOne: (cur, w) => readWidget(cur, w, controller?.signal ?? new AbortController().signal), versionOf, workshopState});
export const WRA = {
  wrRowMenu(el){openResourceMenu(el,()=>WRA.wrTrash(el));},
  async wrTrash(el){const u=workshopState(),cur=guard(),row=cur?.app??u.list.items.find(r=>r.ref.id===el.dataset.id);if(!row||cur?.saving)return;const id=row.ref.id,view=location.hash,intent=++trashIntent;let current;try{current=(await appsApi.draft(id)).doc.application;}catch(e){if(active()&&location.hash===view&&intent===trashIntent)toast(describe(e),true);return;}if(!active()||location.hash!==view||intent!==trashIntent)return;const revision=current.revision;openConfirm({title:lt.trashTitle,text:lt.trashConfirm(current.title),label:lt.delete,async run(){try{await appsApi.trash(id,`"${revision}"`);toast(lt.trashed);if(active()&&location.hash===view){if(cur){cancelWorkshop();location.hash='#/workshop';}else await loadWorkshop();}}catch(e){return describe(e);}}});},
  ...X.A,
  wrRetry() { return loadWorkshop(); },
  wrNew() {
    openForm({title: phrase('New module'), vals: {name: '', type: types()[0]?.id}, fields: [{key: 'name', label: phrase('Name'), req: true, ph: 'Pedidos'}, {key: 'type', label: phrase('Object type'), type: 'select', options: typeOpts()}], label: phrase('Create'), run(v) {
      const type = typeOf(types(), v.type), name = v.name.trim(); if (!type) return phrase('There is no object type yet. Create one in the Ontology Manager.');
      const doc = M.addObjectTable(M.emptyDoc(name), type);
      const p = S.ui.params || {}, handoff = p.fn ? `&fn=${encodeURIComponent(p.fn)}${p.fv ? '&fv=' + encodeURIComponent(p.fv) : ''}` : '';
      appsApi.create(M.docBody(doc)).then(({doc: made}) => { toast(phrase`Module "${name}" created`); location.hash = '#/workshop?mode=edit&id=' + encodeURIComponent(made.application.ref.id) + handoff; }, error => toast(describe(error), true));
    }});
  },
  // Undo the last draft change. No changes are saved when you return to what the server has saved; widgets that return and are already
  // in the saved draft are read again (those that have never been saved wait for Save, as when adding).
  wrUndo() {
    const cur = guard('edit'), step = cur && !cur.saving ? undo(cur.history) : null; if (!step) return;
    Object.assign(cur, {doc: step.doc, history: step.history, picker: false}); cur.dirty = baseOf(cur.doc) !== cur.base;
    if (cur.selW && !cur.doc.widgets.some(w => w.id === cur.selW)) cur.selW = '';
    const saved = new Set(JSON.parse(cur.base).widgets.map(w => w.id));
    render(); void Promise.all(cur.doc.widgets.filter(w => !cur.data[w.id] && saved.has(w.id)).map(w => readWidget(cur, w, controller.signal)));
  },
  wrRename() { const cur = guard(); if (!cur) return; openForm({title: phrase('Rename module'), vals: {name: cur.doc.title}, fields: [{key: 'name', label: phrase('Name'), req: true}], label: phrase('Save'), run(v) { change(cur, {...cur.doc, title: v.name.trim().slice(0, 256)}); }}); },
  wrPick() { const cur = guard('edit'); if (!cur) return; cur.picker = !cur.picker; render(); },
  wrAdd(el) { const cur = guard('edit'); if (cur) cur.picker = false; addForm(el.dataset.value); },
  wrSelW(el) { const cur = guard(); if (cur) { cur.selW = el.dataset.value; render(); } },
  wrRemove() { const cur = guard('edit'); if (!cur?.selW) return; const id = cur.selW; cur.selW = ''; delete cur.data[id]; change(cur, M.removeWidget(cur.doc, id)); },
  wrEditTitle() { const cur = guard('edit'), w = cur?.doc.widgets.find(x => x.id === cur.selW); if (!w) return; openForm({title: phrase('Widget title'), vals: {title: w.title}, fields: [{key: 'title', label: phrase('Title'), req: true}], label: phrase('Save'), run(v) { change(cur, M.renameWidget(cur.doc, w.id, v.title)); }}); },
  wrSave() { const cur = guard('edit'); if (cur) return save(cur, false); },
  wrPublish() { const cur = guard('edit'); if (cur) return save(cur, true); },
  wrShare(el) { const cur = guard(); if (cur) openItemShare({kind: 'app', id: cur.id, name: cur.doc.title, link: '#/workshop?mode=app&id=' + cur.id}, el); },
  wrRow(el) {
    const cur = guard(); if (!cur) return;
    const w = cur.doc.widgets.find(x => x.id === el.dataset.widget); if (!w?.selectionVariable) return;
    (cur.selections||={})[w.selectionVariable]=[el.dataset.id];cur.values[w.selectionVariable] = el.dataset.id; cur.proposal = null; render(); void readAll(cur);
  },
  async wrPropose(el) {
    const cur = guard(); if (!cur) return;
    const w = cur.doc.widgets.find(x => x.id === el.dataset.widget); if (!w) return;
    const definition=workshopState().defs.find(d=>d.id===w.definition.id);
    if(definition?.parameters){
      if(cur.dirty)return toast(phrase('Save the application draft first.'),true);
      if(definition.version!==w.definition.version)return toast(phrase('The action type changed. Update the Action button before using it.'),true);
      const ids=cur.selections?.[w.selectionVariable]||[cur.values[w.selectionVariable]].filter(Boolean);
      return openRulesAction(definition,ids,{typeId:w.query.type.id,binding:w.inputBindings.find(b=>b.variable===w.selectionVariable)?.parameter,values:w.input});
    }
    cur.proposal = {widget: w.id, status: 'loading'}; render();
    try { const p = await appsApi.propose(cur.id, w.id, proposalBody(versionOf(cur), M.stateOf(cur.doc.variables, cur.values)), cur.etag); cur.proposal = {widget: w.id, status: 'ready', value: p}; }
    catch (error) { cur.proposal = {widget: w.id, status: 'error', error: describe(error)}; }
    render();
  },
};
export const WRI = {
  ...X.I,
  wrSelect(el){const cur=guard();if(!cur)return;const w=cur.doc.widgets.find(w=>w.id===el.dataset.widget);if(!w?.selectionVariable)return;const name=w.selectionVariable,ids=cur.selections?.[name]||[cur.values[name]].filter(Boolean);(cur.selections||={})[name]=el.checked?[...new Set([...ids,el.dataset.id])]:ids.filter(id=>id!==el.dataset.id);cur.values[name]=cur.selections[name][0]||'';cur.proposal=null;render();void readAll(cur);},
  wrQuery(el) { workshopState().q = el.value; render(); },
  wrFilter(el) { const cur = guard(); if (!cur) return; cur.values[el.dataset.var] = el.value; cur.proposal = null; render(); void readAll(cur); },
};
export async function loadDefinitions() {
  const u = workshopState();
  try { u.defs = await allActionPages(args=>actionsApi.definitions(args)); } catch { u.defs = []; }
}
void cellText; void isNumeric; void needsSave;
