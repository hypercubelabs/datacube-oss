// Vertex on the real API. Same layout as the approved screen (start with an object, graph with a side panel, counts by type);
// the nodes and links are the ones the server returns. Timeline and scenes have no serve behind them yet.
// Process tab (DAT-270, ANL-03): the Actions applied to the objects of one type, read from the executions (GET /v1/action-process).
import {esc} from '../core/utils.js';
import {objectHref} from '../services/object-links.js';
import {S} from '../core/store.js';
import {realState} from '../services/dx-real.js';
import {dxi, badge, head, kv, tabs, ibtn, empty, typesFailed} from './dx-kit.js';
import {graphHtml, gst} from './dx-graph.js';
import {vertexState, titleOf} from '../actions/vertex-real.js';
import {skeleton} from '../shell/skeletons.js';
import {errorBanner, cellText, typeOf} from './live-kit.js';
import {phrase, t, formatNumber, formatDate} from '../core/i18n.js';
import {processGraph, variantsThrough, durationUnit, PROCESS_START, PROCESS_END} from '../services/action-process.js';
import './dx-icons-ext.js';
import {registerOpenIn} from '../services/dx-openin.js';
import {vertexOpenHref} from '../services/open-in-links.js';
import {T as TV} from '../core/foundry-strings-vertex.js';

// "Open in Vertex" (menu "Open in..." of the object, type and Explorer): the graph around the object; of the type, the choice of the initial object.
registerOpenIn({id: 'vertex', label: TV.mp.openVertex, icon: 'vertex', kinds: ['type', 'object'], order: 60, href: vertexOpenHref});

const TONES = ['type', 'teal', 'purple', 'indigo', 'brown', 'lime', 'blue', 'charcoal'];
const ICONS = ['doc', 'user', 'link', 'flow', 'cube', 'grid'];
const toneOf = id => TONES[Math.max(0, realState.types.findIndex(t => t.id === id)) % TONES.length];
const iconOf = id => ICONS[Math.max(0, realState.types.findIndex(t => t.id === id)) % ICONS.length];
const options = (rows, sel) => rows.map(([v, l]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');

function pickForm(u) {
  const type = typeOf(realState.types, u.pickType), list = u.objects[u.pickType];
  const rows = (list?.items ?? []).map(o => [o.id, `${titleOf(type, o.properties, o.id)}${titleOf(type, o.properties, o.id) !== o.id.slice(o.id.indexOf(':') + 1) ? ' · ' + o.id.slice(o.id.indexOf(':') + 1) : ''}`]);
  return `<div class="vx-pick"><label class="dx-field"><span>${phrase`Object type`}</span><select class="dx-input sm" data-in="vrType" aria-label="${phrase`Object type`}">${options(realState.types.map(t => [t.id, t.displayName || t.id]), u.pickType)}</select></label>
  <label class="dx-field"><span>${phrase`Object`}</span><select class="dx-input sm" data-in="vrObj" aria-label="${phrase`Object`}" ${list?.status === 'ready' && rows.length ? '' : 'disabled'}>${options(rows, u.pickObj)}</select></label>
  <button class="btn primary dx-sm" data-a="vrStart" data-id="${esc(u.pickObj)}" ${u.pickObj ? '' : 'disabled'}>${dxi('plus')}<span>${phrase`Start graph`}</span></button></div>${list?.status === 'error' ? errorBanner(list.error) : list?.status === 'ready' && !rows.length ? `<p class="dx-mute">${phrase`This type has no objects yet.`}</p>` : ''}`;
}
function startScreen(u) {
  const type = typeOf(realState.types, u.pickType), items = (u.objects[u.pickType]?.items ?? []).slice(0, 4), saved = u.saved;
  return `<div class="vx-start"><section class="dx-box"><header><h3>${phrase`Start with an object`}</h3></header><p class="dx-mute">${phrase`Pick one object. The graph shows the objects linked to it, as many hops away as you choose.`}</p>${realState.types.length ? pickForm(u) : empty(phrase('No object types'), phrase('Create an object type in the Ontology Manager first.'))}
  ${items.length ? `<h4 class="dx-label">${phrase`Good places to start`}</h4><div class="dx-cards">${items.map(o => `<button class="dx-card dx-row" data-a="vrStart" data-id="${esc(o.id)}"><span class="dx-tile">${dxi(iconOf(o.typeId))}</span><span class="dx-card-t"><strong>${esc(titleOf(type, o.properties, o.id))}</strong><small>${esc(type?.displayName || o.typeId)} · ${esc(o.id.slice(o.id.indexOf(':') + 1))}</small></span></button>`).join('')}</div>` : ''}</section>
  <section class="dx-box"><header><h3>${phrase`Saved graphs`} <span class="dx-count">${saved.items.length}</span></h3></header>${saved.status === 'error' ? errorBanner(saved.error) : saved.items.length ? `<ul class="dx-ul">${saved.items.map(g => `<li><button class="dx-link" data-a="vrLoad" data-id="${esc(g.id)}">${dxi('vertex')}${esc(g.name)}</button><small class="dx-mute">${esc(g.query.startObjectId)} · ${phrase`${g.query.maxHops} hop`}${g.query.maxHops === 1 ? '' : 's'}</small></li>`).join('')}</ul>` : `<p class="dx-mute">${phrase`No saved graphs yet. Build a graph and use Save graph.`}</p>`}</section></div>`;
}
function nodePanel(g) {
  return n => {
    const oid = n.id, rec = g.records[oid], type = typeOf(realState.types, n.type), rel = g.edges.filter(e => e.sourceObjectId === oid || e.targetObjectId === oid);
    const props = rec ? Object.entries(rec.properties).filter(([k]) => k !== type?.identifier).slice(0, 6).map(([k, v]) => [k, esc(cellText(v) || '—')]) : [];
    return `<p>${badge(type?.displayName || n.type, 'info')} <small class="dx-mute">${esc(oid)}</small></p>${rec ? kv(props) : `<p class="dx-mute">${phrase`Loading properties…`}</p>`}<h4 class="dx-label">${phrase`Links`}</h4><ul class="vx-around">${rel.map(e => `<li><span><small class="dx-mute">${esc(e.relationType)}</small> ${esc(e.sourceObjectId === oid ? '→ ' + e.targetObjectId : '← ' + e.sourceObjectId)}</span></li>`).join('') || `<li class="dx-mute">${phrase`No links within the hops asked.`}</li>`}</ul>
    <div class="dx-btnrow"><button class="btn primary dx-sm" data-a="vrAround" data-key="${esc(oid)}">${dxi('around')}<span>${phrase`Search around`}</span></button></div>
    <div class="dx-btnrow"><a class="btn dx-sm" href="${objectHref(n.type, oid)}">${dxi('doc')}<span>${phrase`Open object`}</span></a><button class="btn dx-sm" data-a="vrRemove" data-key="${esc(oid)}">${dxi('close')}<span>${phrase`Remove from graph`}</span></button></div>`;
  };
}
function pathBar(u, g) {
  const opts = rows => `<option value="">${phrase`Choose…`}</option>${options(rows, '')}`;
  const ids = g.nodes.map(n => [n.objectId, titleOf(typeOf(realState.types, n.typeId), g.records[n.objectId]?.properties, n.objectId)]);
  const sel = id => `<option value="">${phrase`Choose…`}</option>${options(ids, id)}`;
  const p = u.path;
  return `<section class="dx-box"><header><h3>${phrase`Path between two objects`}</h3>${p ? `<button class="btn dx-sm" data-a="vrPathClear">${dxi('close')}<span>${phrase`Clear`}</span></button>` : ''}</header><div class="vx-sc-form"><label class="dx-field"><span>${phrase`From`}</span><select class="dx-input sm" data-in="vrFrom">${sel(u.from)}</select></label><label class="dx-field"><span>${phrase`To`}</span><select class="dx-input sm" data-in="vrTo">${sel(u.to)}</select></label><div class="dx-btnrow"><button class="btn primary dx-sm" data-a="vrPathRun" ${u.from && u.to && u.from !== u.to ? '' : 'disabled'}>${dxi('flow')}<span>${phrase`Find path`}</span></button></div></div>${!p ? '' : p.status === 'loading' ? `<p class="dx-mute">${phrase`Searching…`}</p>` : p.status === 'error' ? errorBanner(p.error) : p.found ? `<p>${p.nodes.map(n => `<strong>${esc(n.objectId)}</strong>`).join(' › ')}</p><small class="dx-mute">${p.edges.length} link${p.edges.length === 1 ? '' : 's'}: ${esc(p.edges.map(e => e.relationType).join(', '))}</small>` : `<p class="dx-mute">${phrase`No path between these objects within the hops asked.`}</p>`}</section>`;
  void opts;
}
function graphView(u) {
  const g = u.graph;
  if (g.status === 'loading') return skeleton(phrase('Reading the graph'));
  if (g.status === 'error') return `${errorBanner(g.error)}<div class="dx-btnrow"><button class="btn" data-a="vrClear">${phrase`Back`}</button></div>`;
  const onPath = new Set(u.path?.found ? u.path.nodes.map(n => n.objectId) : []);
  const nodes = g.nodes.map(n => { const type = typeOf(realState.types, n.typeId), rec = g.records[n.objectId]; return {id: n.objectId, type: n.typeId, title: titleOf(type, rec?.properties, n.objectId), tone: toneOf(n.typeId), icon: iconOf(n.typeId), sub: type?.displayName || n.typeId, strip: true, tip: n.objectId, state: onPath.has(n.objectId) ? 'warn' : undefined, size: 1}; });
  const edges = g.edges.map(e => ({from: e.sourceObjectId, to: e.targetObjectId, label: e.relationType, tone: onPath.size && onPath.has(e.sourceObjectId) && onPath.has(e.targetObjectId) ? 'warn' : undefined})).filter(e => nodes.some(n => n.id === e.from) && nodes.some(n => n.id === e.to));
  const counts = {}; for (const n of g.nodes) counts[n.typeId] = (counts[n.typeId] || 0) + 1;
  const chips = Object.entries(counts).map(([ty, n]) => `<span class="vx-chip"><i class="sw tone-${toneOf(ty)}"></i>${n} ${esc(typeOf(realState.types, ty)?.displayName || ty)}</span>`).join('');
  const legend = Object.keys(counts).map(ty => ({key: ty, label: typeOf(realState.types, ty)?.displayName || ty, tone: toneOf(ty)}));
  const sel = gst('vx').sel;
  const tb = `<button class="btn dx-sm" data-a="vrAround" data-key="${esc(sel || '')}" ${sel ? '' : 'disabled'} title="${phrase`Add the objects linked to the selected one`}">${dxi('around')}<span>${phrase`Search around the selection`}</span></button>`;
  const graph = graphHtml({id: 'vx', label: phrase('Object graph'), nodes, edges, legend, mode: 'neighbors', free: true, legendTitle: 'Object types', panel: nodePanel(g), panelEmpty: phrase('Select an object to see its properties and links.'), defaultSel: g.start, toolbar: tb, legendPos: 'top', eye: true});
  const ctl = `<label class="dx-field inline"><span>${phrase`Hops`}</span><select class="dx-input sm" data-in="vrHops">${options([1, 2, 3, 4, 5].map(n => [String(n), String(n)]), String(u.hops))}</select></label><label class="dx-field inline"><span>${phrase`Up to`}</span><select class="dx-input sm" data-in="vrMax">${options([25, 50, 100, 200, 500].map(n => [String(n), phrase`${n} objects`]), String(u.max))}</select></label><button class="btn dx-sm" data-a="vrStart" data-id="${esc(g.start)}">${dxi('around')}<span>${phrase`Read again`}</span></button>`;
  return `<div class="vx-bar"><div class="vx-chips" aria-label="${phrase`Objects by type`}">${chips}</div><div class="dx-btnrow">${ctl}</div></div>${graph}${g.nodes.length === 1 && !g.edges.length ? `<p class="dx-mute">${phrase`This object has no links within the hops asked.`}</p>` : ''}${pathBar(u, g)}`;
}
// ---------- process (ANL-03) ----------
const n = value => formatNumber(value);
const duration = seconds => { const d = durationUnit(seconds); return t('vertex.dur.' + d.unit, {count: formatNumber(d.value)}); };
const share = value => formatNumber(value, {style: 'percent', maximumFractionDigits: 1});
const pathText = names => names.join(' › ');
function stepPanel(m, p) {
  return node => {
    if (node.id === PROCESS_START || node.id === PROCESS_END) {
      const start = node.id === PROCESS_START, rows = m.steps.filter(s => start ? s.starts : s.ends).map(s => [s.name, start ? s.starts : s.ends]);
      return `<p class="dx-mute">${esc(t(start ? 'vertex.procStartText' : 'vertex.procEndText', {count: p.cases}))}</p><ul class="dx-ul">${rows.map(([name, count]) => `<li><span>${esc(name)}</span><b>${esc(t('vertex.procObjectsCount', {count: n(count)}))}</b></li>`).join('')}</ul>`;
    }
    const s = m.steps.find(x => x.action === node.id); if (!s) return '';
    const through = variantsThrough(m.variants, s.action);
    const rows = [[t('vertex.procObjects'), esc(n(s.cases))], [t('vertex.procEvents'), esc(n(s.events))], [t('vertex.procStarts'), esc(n(s.starts))], [t('vertex.procEnds'), esc(n(s.ends))], [t('vertex.procFromPrevious'), esc(s.avgSecondsFromPrevious == null ? '—' : duration(s.avgSecondsFromPrevious))]];
    if (m.repeats[s.action]) rows.push([t('vertex.procRepeats'), esc(n(m.repeats[s.action]))]);
    return `<p><small class="dx-mute">${esc(s.action)}</small></p>${kv(rows)}<h4 class="dx-label">${esc(t('vertex.procVariants'))}</h4><ul class="dx-ul">${through.map(v => `<li><span>${esc(pathText(v.names))}</span><b>${esc(share(v.share))}</b></li>`).join('') || `<li class="dx-mute">${esc(t('vertex.procNoVariant'))}</li>`}</ul>`;
  };
}
function processView(u) {
  const pr = u.process, type = typeOf(realState.types, u.procType), typeName = type?.displayName || u.procType;
  const bar = `<div class="vx-bar"><label class="dx-field inline"><span>${esc(t('vertex.procType'))}</span><select class="dx-input sm" data-in="vrProcType" aria-label="${esc(t('vertex.procType'))}">${options(realState.types.map(x => [x.id, x.displayName || x.id]), u.procType)}</select></label><div class="dx-btnrow"><button class="btn dx-sm" data-a="vrProcRead" ${u.procType ? '' : 'disabled'}>${dxi('around')}<span>${esc(t('vertex.procRead'))}</span></button></div></div>`;
  if (!realState.types.length) return empty(t('vertex.procNoTypesTitle'), t('vertex.procNoTypesText'));
  if (!pr || pr.status === 'loading') return `${bar}${skeleton(t('vertex.procLoading'))}`;
  if (pr.status === 'error') return `${bar}${errorBanner(pr.error)}<div class="dx-btnrow"><button class="btn" data-a="vrProcRead">${esc(t('vertex.procRetry'))}</button></div>`;
  const p = pr.data;
  if (!p.events) return `${bar}${empty(t('vertex.procEmptyTitle'), t('vertex.procEmptyText', {type: typeName}))}`;
  const m = processGraph(p);
  const chip = text => `<span class="vx-chip">${esc(text)}</span>`;
  const chips = `<div class="vx-chips" aria-label="${esc(t('vertex.procSummary'))}">${chip(t('vertex.procObjectsCount', {count: n(p.cases)}))}${chip(t('vertex.procEventsCount', {count: n(p.events)}))}${chip(t('vertex.procActionsCount', {count: n(p.steps.length)}))}${p.firstAt ? chip(`${formatDate(p.firstAt, {dateStyle: 'medium'})} – ${formatDate(p.lastAt, {dateStyle: 'medium'})}`) : ''}</div>`;
  const nodes = [
    {id: PROCESS_START, type: 'edge', title: t('vertex.procStart'), tone: 'neutral', icon: 'play', sub: t('vertex.procObjectsCount', {count: n(p.cases)}), strip: true},
    ...m.steps.map(s => ({id: s.action, type: 'action', title: s.name, tone: 'indigo', icon: 'bolt', sub: `${t('vertex.procObjectsCount', {count: n(s.cases)})} · ${t('vertex.procEventsCount', {count: n(s.events)})}`, strip: true, tip: s.action})),
    {id: PROCESS_END, type: 'edge', title: t('vertex.procEnd'), tone: 'neutral', icon: 'check', sub: t('vertex.procObjectsCount', {count: n(p.cases)}), strip: true},
  ];
  const edges = m.edges.map(e => e.avgSeconds == null ? {from: e.from, to: e.to, label: t('vertex.procObjectsCount', {count: n(e.cases)}), dash: true} : {from: e.from, to: e.to, label: duration(e.avgSeconds), badge: {text: t('vertex.procObjectsCount', {count: n(e.cases)})}});
  const legend = [{key: 'action', label: t('vertex.procLegendAction'), tone: 'indigo'}, {key: 'edge', label: t('vertex.procLegendEdge'), tone: 'neutral'}];
  const graph = graphHtml({id: 'vx-proc', label: t('vertex.procLabel', {type: typeName}), nodes, edges, legend, mode: 'neighbors', legendTitle: t('vertex.procLegend'), panel: stepPanel(m, p), panelEmpty: t('vertex.procPanelEmpty'), eye: true});
  const table = `<div class="dx-table" style="--cols:minmax(220px,3fr) 80px 100px 120px"><div class="dx-tr h">${['procPath', 'procShare', 'procObjects', 'procAvgDuration'].map(k => `<span>${esc(t('vertex.' + k))}</span>`).join('')}</div>${m.variants.map(v => `<div class="dx-tr"><span>${esc(pathText(v.names))}</span><span>${esc(share(v.share))}</span><span>${esc(n(v.cases))}</span><span>${esc(duration(v.avgSeconds))}</span></div>`).join('')}</div>`;
  const notes = [p.truncated ? t('vertex.procTruncated', {count: n(p.executions)}) : '', m.more ? t('vertex.procMoreVariants', {count: n(m.more)}) : ''].filter(Boolean).map(x => `<p class="dx-mute">${esc(x)}</p>`).join('');
  return `${bar}<div class="vx-proc"><div class="vx-bar">${chips}</div>${graph}<section class="dx-box"><header><h3>${esc(t('vertex.procVariants'))} <span class="dx-count">${esc(n(p.variantCount))}</span></h3></header>${table}${notes}</section></div>`;
}
export function pageVertexReal() {
  const u = vertexState(), p = S.ui.params || {};
  if (realState.typesStatus === 'error') return typesFailed(phrase('Vertex'), 'vertex', realState.typesError, 'vrRetry');
  if (['loading', 'idle'].includes(realState.typesStatus)) return `<div class="dx-page">${skeleton(phrase('Loading the ontology'))}</div>`;
  const ready = u.graph?.status === 'ready', proc = u.view === 'process';
  const acts = u.graph && !proc ? `<button class="btn dx-sm" data-a="vrSave" ${ready ? '' : 'disabled'}>${dxi('download')}<span>${phrase`Save graph`}</span></button><button class="btn dx-sm" data-a="vrClear">${dxi('trash')}<span>${phrase`Clear graph`}</span></button>` : '';
  const body = proc ? processView(u) : u.graph ? graphView(u) : p.id && !u.graph ? skeleton(phrase('Reading the graph')) : startScreen(u);
  return `<div class="dx-page vx">${head(phrase('Vertex'), {icon: 'vertex', sub: phrase('Start with one object and follow its connections: hops, links and the path between two objects.'), actions: acts})}${tabs([['graph', phrase('Object graph')], ['process', t('vertex.process')]], proc ? 'process' : 'graph', 'vrTab')}${body}</div>`;
}
void ibtn;
