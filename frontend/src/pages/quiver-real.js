// Quiver on the real API. Same layout as the approved screen (list of analyses, editor with cards, toolbar); the cards come from the server.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {realState} from '../services/dx-real.js';
import {dxi, badge, head, empty, searchBox, ibtn, menuBtn, menuItem, typesFailed} from './dx-kit.js';
import {quiverState, cardKind} from '../actions/quiver-real.js';
import {skeleton} from '../shell/skeletons.js';
import {bars, line, objectsTable, errorBanner, cellText, asNumber, fmt, typeOf} from './live-kit.js';
import {graphHtml} from './dx-graph.js';
import {phrase, t} from '../core/i18n.js';
import {sourcesOf} from '../services/analysis-model.js';

const KIND_LABEL = {objects: phrase('Objects'), group: phrase('Chart'), metric: phrase('Metric'), series: phrase('Time series'), graph: phrase('Graph'), path: phrase('Path'), geo: 'Geo'};
const measureLabel = m => m.op === 'count' ? phrase('Count') : phrase`${m.op} of ${m.property}`;

function aggBody(c, data) {
  const q = c.query, ms = q.measures, kind = cardKind(c);
  if (kind === 'metric') {
    const vals = data.groups[0]?.values ?? [];
    return `<div class="dx-kpis">${ms.map((m, i) => `<div class="dx-kpi"><strong>${fmt(vals[i] ?? '')}</strong><small>${esc(measureLabel(m))}</small></div>`).join('')}</div>`;
  }
  if (kind === 'series') return line(data.groups.map(g => ({label: String(g.timeBucket ?? '').slice(0, 10), v: asNumber(g.values[0])})), measureLabel(ms[0]));
  const rows = data.groups.map(g => ({label: g.keys.map(k => k ?? '—').join(' / '), v: asNumber(g.values[0])}));
  return `${bars(rows)}<div class="dx-scrollx"><table class="dx-mini"><thead><tr>${q.groupBy.map(g => `<th>${esc(g)}</th>`).join('')}${ms.map(m => `<th>${esc(measureLabel(m))}</th>`).join('')}</tr></thead><tbody>${data.groups.map(g => `<tr>${g.keys.map(k => `<td>${esc(k ?? '—')}</td>`).join('')}${g.values.map(v => `<td>${fmt(v ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function body(c, r, retry = true) {
  if (!r || r.status === 'loading') return `<p class="dx-mute" role="status">${phrase`Computing…`}</p>`;
  if (r.status === 'error') return `${errorBanner(r.error)}${retry ? `<button class="btn dx-sm" data-a="rqCardRun" data-card="${esc(c.id)}">${phrase`Try again`}</button>` : ''}`;
  const d = r.data;
  if (c.kind === 'objects') return `<p class="dx-mute"><strong>${d.items.length}</strong>${phrase`${d.page?.nextCursor ? '+' : ''} objects`}</p>${objectsTable(d.items, c.query.select)}`;
  if (c.kind === 'aggregate') return aggBody(c, d);
  if (c.kind === 'graph') return `<p class="dx-mute">${phrase`${d.nodes.length} objects · ${d.edges.length} links`} · <a href="#/vertex?id=${encodeURIComponent(c.query.startObjectId)}">${phrase`Open in Vertex`}</a></p>`;
  if (c.kind === 'path') return `<p class="dx-mute">${d.found ? phrase`Path of ${d.edges.length} links` : phrase('No path within the hops asked')}</p>`;
  return `<p class="dx-mute">${phrase`${d.matchedCount ?? d.features?.length ?? 0} objects with coordinates`}</p>`;
}
// ANL-01: the Quiver panel in the Workshop: the published cards of analysis, calculated for those who see.
export function dashboardHtml(page, results = {}) {
  const cards = page.cards.map(c => `<section class="dx-qcard ${cardKind(c) === 'series' ? 'wide' : ''} ${results[c.id]?.status === 'error' ? 'bad' : ''}"><header><strong>${esc(c.title)}</strong></header>${body(c, results[c.id], false)}</section>`).join('');
  return `${cards ? `<div class="dx-qcards">${cards}</div>` : `<p class="dx-mute">${esc(t('quiver.dashEmpty'))}</p>`}<a class="dx-more" href="#/quiver?open=${encodeURIComponent(page.analysis.id)}">${esc(t('quiver.openAnalysis'))} ${dxi('next')}</a>`;
}
function cardHtml(c, r) {
  const kind = cardKind(c), editable = ['objects', 'aggregate'].includes(c.kind), t = typeOf(realState.types, c.query?.type?.id);
  return `<section class="dx-qcard ${kind === 'series' ? 'wide' : ''} ${r?.status === 'error' ? 'bad' : ''}" data-card="${esc(c.id)}"><header><span class="dx-code">$${esc(c.id)}</span><strong>${esc(c.title)}</strong><span class="grow"></span>${editable ? ibtn('edit', phrase('Edit card'), 'rqCardEdit', `data-card="${esc(c.id)}"`) : ''}${ibtn('trash', phrase('Remove card'), 'rqCardDel', `data-card="${esc(c.id)}"`)}</header><div class="dx-qmeta"><span class="dx-badge gray">${esc(KIND_LABEL[kind] || kind)}</span>${t ? `<span class="dx-mute">${esc(t.displayName || t.id)}</span>` : ''}</div>${body(c, r)}</section>`;
}
// Graph mode (ANL-02): analysis as a dependencies graph. Each card reads an object type (his query, or the type of objects from which the graph and path
// are broken); the graph connects the type to the card. Everything comes from the cards and results that the server has already calculated.
const KIND_ICON = {objects: 'cube', group: 'bars', metric: 'star', series: 'chart', graph: 'flow', path: 'around', geo: 'map'};
const KIND_TONE = {objects: 'blue', group: 'teal', metric: 'purple', series: 'indigo', graph: 'brown', path: 'lime', geo: 'charcoal'};
function summaryOf(c, r) {
  if (!r || r.status === 'loading') return t('quiver.computing');
  if (r.status === 'error') return r.error;
  const d = r.data;
  if (c.kind === 'objects') return t('quiver.sumObjects', {count: d.items.length, more: d.page?.nextCursor ? '+' : ''});
  if (c.kind === 'aggregate') return cardKind(c) === 'metric' ? (d.groups[0]?.values ?? []).map(v => fmt(v ?? '')).join(' · ') : t('quiver.sumGroups', {count: d.groups.length});
  if (c.kind === 'graph') return t('quiver.sumGraph', {nodes: d.nodes.length, edges: d.edges.length});
  if (c.kind === 'path') return d.found ? t('quiver.sumPath', {count: d.edges.length}) : t('quiver.sumNoPath');
  return t('quiver.sumGeo', {count: d.matchedCount ?? d.features?.length ?? 0});
}
function graphView(cur) {
  const typeName = id => typeOf(realState.types, id)?.displayName || id, kinds = [...new Set(cur.cards.map(cardKind))];
  const types = [...new Set(cur.cards.flatMap(sourcesOf))], node = id => 'type:' + id;
  const nodes = [...types.map(id => ({id: node(id), type: 'source', title: typeName(id), sub: t('quiver.objectType'), icon: 'cube', tone: 'type', strip: true, tip: id})),
    ...cur.cards.map(c => { const kind = cardKind(c), r = cur.results[c.id]; return {id: c.id, type: kind, title: c.title, code: '$' + c.id, sub: KIND_LABEL[kind] || kind, icon: KIND_ICON[kind] || 'cube', tone: KIND_TONE[kind] || 'neutral', strip: true, badge: r?.status === 'error' ? '!' : '', tip: `$${c.id} · ${c.title}`}; })];
  const edges = cur.cards.flatMap(c => sourcesOf(c).map(id => ({from: node(id), to: c.id})));
  const legend = [{key: 'source', label: t('quiver.objectTypes'), tone: 'type'}, ...kinds.map(k => ({key: k, label: KIND_LABEL[k] || k, tone: KIND_TONE[k] || 'neutral'}))];
  const chips = list => list.map(([code, title]) => `<span class="dx-chip">${esc(code)} ${esc(title)}</span>`).join(' ');
  const panel = n => {
    if (n.type === 'source') {
      const id = n.id.slice(5), users = cur.cards.filter(c => sourcesOf(c).includes(id));
      return `<p>${badge(t('quiver.objectType'), 'info')} <span class="dx-mute">${esc(id)}</span></p><p><strong>${esc(t('quiver.usedBy'))}</strong></p><p>${chips(users.map(c => ['$' + c.id, c.title]))}</p><div class="dx-btnrow"><a class="btn dx-sm" href="#/explorer?t=${encodeURIComponent(id)}">${dxi('cube')}${esc(t('quiver.openExplorer'))}</a></div>`;
    }
    const c = cur.cards.find(x => x.id === n.id), editable = ['objects', 'aggregate'].includes(c.kind);
    return `<p>${badge(KIND_LABEL[cardKind(c)] || c.kind, 'gray')} <span class="dx-mute">$${esc(c.id)}</span></p><p class="dx-mute">${esc(summaryOf(c, cur.results[c.id]))}</p><p><strong>${esc(t('quiver.reads'))}</strong></p><p>${chips(sourcesOf(c).map(id => [t('quiver.objectType'), typeName(id)]))}</p>
<div class="dx-btnrow">${editable ? `<button class="btn dx-sm" data-a="rqCardEdit" data-card="${esc(c.id)}">${dxi('edit')}${esc(t('quiver.editCard'))}</button>` : ''}<button class="btn dx-sm dx-danger" data-a="rqCardDel" data-card="${esc(c.id)}">${dxi('trash')}${esc(t('quiver.removeCard'))}</button></div>`;
  };
  return graphHtml({id: 'qv-' + cur.id, label: t('quiver.graphLabel'), nodes, edges, legend, legendTitle: t('quiver.graphLegend'), legendPos: 'top', eye: true, mode: 'deps', panel, panelEmpty: t('quiver.graphPanelEmpty'), depLabel: n => n.code ? `${n.code} ${n.title}` : n.title});
}
function editor(cur) {
  if (cur.status === 'loading') return `<div class="dx-page">${skeleton(phrase('Loading the analysis'))}</div>`;
  if (cur.status === 'error') return `<div class="dx-page">${empty(phrase('Unable to load the analysis'), cur.error, `<a class="btn" href="#/quiver">${phrase`Back`}</a>`)}</div>`;
  const app = cur.doc.application, noTypes = !realState.types.length, mode = quiverState().mode === 'graph' ? 'graph' : 'canvas';
  const add = menuBtn('qvadd', phrase('Add card'), `${menuItem(phrase('Chart'), 'rqAddAgg', 'data-value="group"', {sub: phrase('Group objects and measure each group')})}${menuItem(phrase('Metric'), 'rqAddAgg', 'data-value="metric"', {sub: phrase('One number over the objects')})}`, {cls: 'btn dx-sm', icon: 'plus'});
  return `<div class="dx-qv"><header class="dx-edh"><span class="dx-tile">${dxi('chart')}</span><div class="dx-bc"><small>${phrase`Quiver`}</small><strong>${esc(cur.title)}</strong></div>${ibtn('edit', phrase('Rename'), 'rqRename')}${badge(app.state === 'published' ? phrase`Published · v${app.revision}` : phrase`Draft · v${app.revision}`, app.state === 'published' ? 'ok' : 'warn')}${cur.dirty ? badge(phrase('Unsaved changes'), 'warn') : ''}<span class="grow"></span><button class="btn" data-a="rqShare">${dxi('share')}${phrase`Share`}</button><button class="btn" data-a="rqDashboard" ${cur.saving ? 'disabled' : ''}>${dxi('grid')}${phrase`Create dashboard`}</button><button class="btn" data-a="rqPublish" ${cur.saving ? 'disabled' : ''}>${phrase`Publish`}</button><button class="btn primary" data-a="rqSave" ${cur.saving || !cur.dirty ? 'disabled' : ''}>${phrase`Save`}</button></header>
 <div class="dx-qtool"><span class="dx-mute">${phrase`Add data`}</span><button class="btn dx-sm" data-a="rqAddObjects" ${noTypes ? 'disabled' : ''}>${dxi('cube')}${phrase`Objects`}</button><button class="btn dx-sm" data-a="rqAddAgg" data-value="series" ${noTypes ? 'disabled' : ''}>${dxi('chart')}${phrase`Time series`}</button><span class="dx-mute">${phrase`Add card`}</span>${add}<span class="grow"></span><span class="dx-seg"><button class="${mode === 'canvas' ? 'on' : ''}" aria-pressed="${mode === 'canvas'}" data-a="rqMode" data-value="canvas">Canvas</button><button class="${mode === 'graph' ? 'on' : ''}" aria-pressed="${mode === 'graph'}" data-a="rqMode" data-value="graph">${phrase`Graph`}</button></span></div>
 ${cur.error ? errorBanner(cur.error) : ''}
 ${cur.dashboard ? `<div class="dx-banner ok">${dxi('check')}<span>${esc(t('quiver.dashBanner', {name: cur.dashboard.title}))} <a href="#/workshop?mode=edit&id=${encodeURIComponent(cur.dashboard.id)}">${esc(t('quiver.useInWorkshop'))}</a></span></div>` : ''}
 <div class="dx-qbody">${cur.cards.length ? mode === 'graph' ? graphView(cur) : `<div class="dx-qcards">${cur.cards.map(c => cardHtml(c, cur.results[c.id])).join('')}</div>` :`<div class="dx-qempty">${dxi('chart')}<h2>${phrase`Start with data`}</h2><p class="dx-mute">${phrase`Add the objects of a type, then charts, metrics and time series computed on them.`}</p><button class="btn primary" data-a="rqAddObjects" ${noTypes ? 'disabled' : ''}>${dxi('plus')}${phrase`Add data`}</button></div>`}</div></div>`;
}
function landing(u) {
  const f = (u.q || '').toLowerCase(), rows = u.list.items.filter(a => !f || a.title.toLowerCase().includes(f));
  const actions = `<button class="btn primary" data-a="rqNew">${dxi('plus')}${phrase`New analysis`}</button>`;
  let content;
  if (u.list.status === 'idle' || u.list.status === 'loading') content = skeleton(phrase('Loading analyses'));
  else if (u.list.status === 'error') content = empty(phrase('Unable to load the analyses'), u.list.error, `<button class="btn" data-a="rqRetry">${phrase`Try again`}</button>`);
  else content = `${u.list.items.length ? `<div class="dx-bar-row">${searchBox(u.q, phrase('Search analyses'), 'rqQuery', 'qv-q')}</div>` : ''}${rows.length ? `<div class="dx-table" style="--cols:minmax(220px,2fr) 120px 100px"><div class="dx-tr h"><span>${phrase`Analysis`}</span><span>${phrase`Status`}</span><span>${phrase`Version`}</span></div>${rows.map(a => `<div class="dx-tr"><span><a href="#/quiver?open=${encodeURIComponent(a.ref.id)}"><strong>${esc(a.title)}</strong></a></span><span>${badge(a.state === 'published' ? phrase('Published') : phrase('Draft'), a.state === 'published' ? 'ok' : 'warn')}</span><span>v${a.revision}</span></div>`).join('')}</div>` : u.list.items.length ? `<p class="dx-mute">${phrase`No analysis matches.`}</p>` : empty(phrase('No analyses yet'), phrase('Create an analysis to compute charts and time series over your objects.'), actions)}`;
  return `<div class="dx-page">${head(phrase('Quiver'), {icon: 'chart', sub: phrase('Analyze the objects of a type with aggregations, time series and saved charts.'), actions})}${content}</div>`;
}
export function pageQuiverReal() {
  const u = quiverState(), p = S.ui.params || {};
  if (realState.typesStatus === 'error') return typesFailed(phrase('Quiver'), 'chart', realState.typesError, 'rqRetry');
  if (p.open) return u.cur && u.cur.id === p.open ? editor(u.cur) : `<div class="dx-page">${skeleton(phrase('Loading the analysis'))}</div>`;
  return landing(u);
}
void cellText;
