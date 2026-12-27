// Vertex on the real API: the graph around one object (POST /v1/objects:graph, hops and node limit chosen by the person),
// the path between two objects (POST /v1/objects:path) and saved graphs (an analysis with one graph card). Cost limits answer 429
// and the message is shown. Node labels come from the objects themselves (GET /v1/objects/{id}).
// Process tab (DAT-270, ANL-03): the Actions applied to the objects of one type, as process mining (GET /v1/action-process?type=).
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {appsApi} from '../services/apps-api.js';
import {actionsApi} from '../services/actions-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {graphQuery, pathQuery, analysisBody, card} from '../services/apps-bodies.js';
import {realState} from '../services/dx-real.js';
import {ensureTypes} from './ontology.js';
import {openForm, openConfirm} from './dx-dialog.js';
import {gst} from '../pages/dx-graph.js';
import {describe, typeOf} from '../pages/live-kit.js';
import {objectLabel} from '../services/object-label.js';

let controller;
const active = () => S.ui.route === 'vertex';
export const vertexState = () => S.ui.vertexReal ||= {view: 'graph', sig: null, pickType: '', pickObj: '', objects: {}, graph: null, hops: 2, max: 50, path: null, from: '', to: '', saved: {status: 'idle', items: []}, procType: '', process: null};
export function cancelVertex() { controller?.abort(); }
const types = () => realState.types;
const keyOf = oid => oid;
export const titleOf = (type, props, oid) => objectLabel(type,props,oid.slice(oid.indexOf(':')+1));

async function loadObjects(typeId, signal) {
  const u = vertexState(); if (!typeId || u.objects[typeId]?.status === 'ready') return;
  u.objects[typeId] = {status: 'loading', items: []}; render();
  try { const page = await ontologyApi.objects({type: typeId, limit: 100, signal}); if (signal.aborted) return; u.objects[typeId] = {status: 'ready', items: page.items, more: !!page.nextCursor}; }
  catch (error) { if (signal.aborted) return; u.objects[typeId] = {status: 'error', items: [], error: describe(error)}; }
}
// The records behind the nodes (titles, properties): one read each, in parallel, never more than the graph holds.
async function describeNodes(g, ids, signal) {
  await Promise.all(ids.filter(id => !g.records[id]).map(async id => { try { g.records[id] = await ontologyApi.object(id, signal); } catch { g.records[id] = null; } }));
}
async function runGraph(start, signal) {
  const u = vertexState();
  u.graph = {start, status: 'loading', nodes: [], edges: [], records: {}, hops: u.hops, max: u.max}; u.path = null; render();
  try {
    const data = await appsApi.run('graph', graphQuery({startObjectId: start, maxHops: u.hops, maxNodes: u.max}), {signal}); if (signal.aborted) return;
    Object.assign(u.graph, {status: 'ready', nodes: data.nodes, edges: data.edges}); render();
    await describeNodes(u.graph, data.nodes.map(n => n.objectId), signal);
  } catch (error) { if (signal.aborted) return; Object.assign(u.graph, {status: 'error', error: describe(error)}); }
  if (active()) render();
}
async function loadSaved(signal) {
  const u = vertexState(); u.saved = {status: 'loading', items: u.saved.items};
  try {
    const list = await appsApi.analyses({signal}), found = [];
    await Promise.all(list.slice(0, 20).map(async a => { try { const {doc} = await appsApi.analysis(a.ref.id, {signal}); const c = (doc.cards ?? []).find(x => x.kind === 'graph'); if (c) found.push({id: a.ref.id, name: a.title, query: c.query}); } catch { /* an analysis that cannot be read is not listed */ } }));
    if (signal.aborted) return; u.saved = {status: 'ready', items: found};
  } catch (error) { if (signal.aborted) return; u.saved = {status: 'error', items: [], error: describe(error)}; }
}
// The process of one type: read again on each visit to the tab (the server builds it from the executions on every request).
async function loadProcess(signal) {
  const u = vertexState(), type = u.procType;
  if (!type) { u.process = null; return; }
  u.process = {status: 'loading', type}; render();
  try { const data = await actionsApi.process({type, signal}); if (signal.aborted) return; u.process = {status: 'ready', type, data}; }
  catch (error) { if (signal.aborted) return; u.process = {status: 'error', type, error: describe(error)}; }
  if (active()) render();
}
export async function loadVertex() {
  controller?.abort(); controller = new AbortController();
  const signal = controller.signal, u = vertexState(), p = S.ui.params || {};
  const ok = await ensureTypes(signal); if (!ok || signal.aborted || !active()) return;
  // #/vertex?view=process&t=<type> opens the Process tab; the tab buttons change the view without touching the address.
  const sig = JSON.stringify([p.view ?? '', p.t ?? '']);
  if (u.sig !== sig) { u.sig = sig; if (p.view === 'process') { u.view = 'process'; if (p.t) u.procType = p.t; } }
  if (u.view === 'process') {
    if (!u.procType || !typeOf(types(), u.procType)) u.procType = u.pickType && typeOf(types(), u.pickType) ? u.pickType : types()[0]?.id || '';
    render(); await loadProcess(signal); return;
  }
  const wanted = p.id ? (p.id.includes(':') ? decodeURIComponent(p.id) : p.t ? `${p.t}:${decodeURIComponent(p.id)}` : '') : '';
  if (!u.pickType || !typeOf(types(), u.pickType)) u.pickType = p.t || types()[0]?.id || '';
  render();
  if (wanted && u.graph?.start !== wanted) { u.pickType = wanted.slice(0, wanted.indexOf(':')); await runGraph(wanted, signal); return; }
  if (!u.graph) { await loadObjects(u.pickType, signal); if (!signal.aborted && !u.pickObj) u.pickObj = u.objects[u.pickType]?.items[0]?.id || ''; render(); void loadSaved(signal).then(() => active() && render()); }
}
const start = oid => { const st = gst('vx'); st.sel = undefined; st.view = null; st.auto = true; st.pos = {}; st.off.clear(); return runGraph(oid, controller.signal); };

export const VRA = {
  vrRetry() { return loadVertex(); },
  vrTab(el) { const u = vertexState(), view = el.dataset.value === 'process' ? 'process' : 'graph'; if (u.view === view) return; u.view = view; return loadVertex(); },
  vrProcRead() { return loadVertex(); },
  vrStart(el) { const oid = el.dataset.id || vertexState().pickObj; if (!oid) return toast(phrase('Choose an object first.'), true); return start(oid); },
  async vrAround(el) {
    const u = vertexState(), g = u.graph; if (!g || g.status !== 'ready') return;
    const oid = el.dataset.key; if (!oid) return;
    try {
      const data = await appsApi.run('graph', graphQuery({startObjectId: oid, maxHops: 1, maxNodes: u.max}), {signal: controller.signal});
      const known = new Set(g.nodes.map(n => n.objectId)), edgeIds = new Set(g.edges.map(e => e.id)), fresh = data.nodes.filter(n => !known.has(n.objectId));
      g.nodes = [...g.nodes, ...fresh]; g.edges = [...g.edges, ...data.edges.filter(e => !edgeIds.has(e.id))];
      toast(fresh.length ? phrase`${fresh.length} linked object${fresh.length === 1 ? '' : 's'} added` : phrase('Nothing new around this object')); render();
      await describeNodes(g, fresh.map(n => n.objectId), controller.signal); render();
    } catch (error) { toast(describe(error), true); }
  },
  vrClear() { vertexState().graph = null; vertexState().path = null; location.hash = '#/vertex'; return loadVertex(); },
  vrRemove(el) { const g = vertexState().graph; if (!g) return; const id = el.dataset.key; g.nodes = g.nodes.filter(n => n.objectId !== id); g.edges = g.edges.filter(e => e.sourceObjectId !== id && e.targetObjectId !== id); gst('vx').sel = undefined; render(); },
  async vrPathRun() {
    const u = vertexState(), g = u.graph; if (!g || !u.from || !u.to || u.from === u.to) return toast(phrase('Choose two different objects.'), true);
    u.path = {status: 'loading'}; render();
    try { const r = await appsApi.run('path', pathQuery({fromObjectId: u.from, toObjectId: u.to, maxHops: Math.max(u.hops, 3)}), {signal: controller.signal}); u.path = {status: 'ready', ...r}; }
    catch (error) { u.path = {status: 'error', error: describe(error)}; }
    render();
  },
  vrPathClear() { vertexState().path = null; render(); },
  vrSave() {
    const g = vertexState().graph; if (!g || g.status !== 'ready') return;
    openForm({title: phrase('Save graph'), vals: {name: phrase`Graph of ${g.start}`}, fields: [{key: 'name', label: phrase('Name'), req: true}], label: phrase('Save'), run(v) {
      const body = analysisBody(v.name.trim(), [card('c1', v.name.trim(), 'graph', graphQuery({startObjectId: g.start, maxHops: g.hops, maxNodes: g.max}))]);
      appsApi.createAnalysis(body).then(() => { toast(phrase('Graph saved')); vertexState().saved.status = 'idle'; if (active()) void loadSaved(controller.signal).then(render); }, error => toast(describe(error), true));
    }});
  },
  vrLoad(el) { const item = vertexState().saved.items.find(x => x.id === el.dataset.id); if (!item) return; const u = vertexState(); u.hops = item.query.maxHops; u.max = item.query.maxNodes; return start(item.query.startObjectId); },
};
export const VRI = {
  async vrType(el) { const u = vertexState(); u.pickType = el.value; u.pickObj = ''; await loadObjects(el.value, controller.signal); u.pickObj = u.objects[el.value]?.items[0]?.id || ''; render(); },
  vrObj(el) { vertexState().pickObj = el.value; render(); },
  vrProcType(el) { vertexState().procType = el.value; return loadProcess((controller ||= new AbortController()).signal); },
  vrHops(el) { vertexState().hops = Number(el.value); render(); },
  vrMax(el) { vertexState().max = Number(el.value); render(); },
  vrFrom(el) { vertexState().from = el.value; render(); },
  vrTo(el) { vertexState().to = el.value; render(); },
};
void openConfirm; void keyOf;
