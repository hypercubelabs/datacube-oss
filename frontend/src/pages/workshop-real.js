import {phrase} from '../core/i18n.js';
import {resourceMenuButton} from '../components/resource-lifecycle-menu.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
// Workshop on the real API. Same layout as the approved screen: list of modules, editor (variables, canvas, widget settings) and the application.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {realState} from '../services/dx-real.js';
import {dxi, badge, head, empty, searchBox, ibtn, kv, typesFailed} from './dx-kit.js';
import {workshopState} from '../actions/workshop-real.js';
import {KIND_LABEL} from '../services/workshop-model.js';
import {skeleton} from '../shell/skeletons.js';
import {bars, objectsTable, errorBanner, cellText} from './live-kit.js';
import {newWidgetBody, NEW_ICON, pickerItems} from './workshop-widgets.js';
import {linksOf, FOLLOWING_KINDS} from '../services/workshop-widgets.js';
import {WW} from '../core/workshop-strings.js';
import {dashboardHtml} from './quiver-real.js';

const KIND_ICON = {object_table: 'table', property: 'doc', filter: 'filter', chart: 'bars', action_button: 'bolt', quiver_dashboard: 'chart', ...NEW_ICON};
function widgetBody(cur, w) {
  const d = cur.data[w.id];
  if (!d || (d.status === 'loading' && !d.page)) return `<p class="dx-mute" role="status">${phrase`Loading…`}</p>`;
  if (d.status === 'error') return errorBanner(d.error);
  const page = d.page;
  if (w.kind === 'quiver_dashboard') return dashboardHtml(page, d.results);
  if (['metric', 'timeline', 'map', 'form', 'agent_chat', 'function'].includes(w.kind)) return newWidgetBody(cur, w, page, workshopState().defs);
  if (w.kind === 'object_table') {const ids=cur.selections?.[w.selectionVariable]||[cur.values[w.selectionVariable]].filter(Boolean);return `<p class="dx-mute"><strong>${page.count}</strong> ${phrase`objects · ${ids.length} selected`}${page.nextCursor ? phrase(' · first rows shown') : ''}</p>${objectsTable(page.items, w.query.select, {selected:cur.values[w.selectionVariable],multi:{widget:w.id,ids}})}`;}
  if (w.kind === 'property') return page.object ? `<div class="dx-bignum"><strong>${esc(cellText(page.value))}</strong></div><small class="dx-mute">${esc(w.property)} · ${esc(page.object.objectId)}</small>` : `<p class="dx-mute">${phrase`Select an object in a table.`}</p>`;
  if (w.kind === 'filter') {
    const chosen = cur.values[w.variable] ?? '';
    return `<label class="dx-field"><span>${esc(w.property)}</span><select class="dx-input sm" data-in="wrFilter" data-var="${esc(w.variable)}" aria-label="${esc(w.title)}"><option value="">${phrase`All`}</option>${page.values.map(x => { const v = cellText(x.value); return `<option value="${esc(v)}" ${v === chosen ? 'selected' : ''}>${esc(v)} (${x.count})</option>`; }).join('')}</select></label>${page.partial ? `<small class="dx-mute">${phrase`Only the most frequent values are listed.`}</small>` : ''}`;
  }
  if (w.kind === 'chart') return bars(page.values.map(x => ({label: cellText(x.value) || '—', v: x.count})));
  const p = cur.proposal?.widget === w.id ? cur.proposal : null, sel = cur.values[w.selectionVariable];
  return `<div class="dx-btnrow"><button class="btn primary" data-a="wrPropose" data-widget="${esc(w.id)}" ${sel && !cur.dirty ? '' : 'disabled'} title="${sel ? (cur.dirty ? phrase('Save the draft first') : '') : phrase('Select an object first')}">${dxi('bolt')}${esc(w.title)}</button></div><small class="dx-mute">${phrase`Proposes the action ${esc(w.definition.id)}; a person approves it in Actions.`}</small>${!p ? '' : p.status === 'loading' ? `<p class="dx-mute">${phrase`Proposing…`}</p>` : p.status === 'error' ? errorBanner(p.error) : `<div class="dx-banner ok">${dxi('check')}<span>${phrase`Proposal ${esc(p.value.ref.id)} is ${esc(p.value.state)}`} · <a href="#/actions?p=${encodeURIComponent(p.value.ref.id)}">${phrase`Open in Actions`}</a></span></div>`}`;
}
const slot = (cur, w, edit) => `<div class="dx-slot ${edit && cur.selW === w.id ? 'on' : ''} ${['object_table', 'timeline', 'map', 'quiver_dashboard'].includes(w.kind) ? 'span2' : ''}">${edit ? `<button class="dx-slot-h" data-a="wrSelW" data-value="${esc(w.id)}" aria-pressed="${cur.selW === w.id}">${dxi(KIND_ICON[w.kind])}${esc(w.title)} · ${esc(KIND_LABEL[w.kind])}</button>` : `<h4>${esc(w.title)}</h4>`}<div class="dx-wg">${widgetBody(cur, w)}</div></div>`;
const status = cur => badge(cur.app.state === 'published' ? phrase`Published · v${cur.app.revision}` : phrase`Draft · v${cur.app.revision}`, cur.app.state === 'published' ? 'ok' : 'warn');
const stateWait = cur => cur.status === 'loading' ? `<div class="dx-page">${skeleton(phrase('Loading the module'))}</div>` : cur.status === 'unpublished' ? `<div class="dx-page">${empty(phrase('This module is not published'), phrase('Open it in the editor and use Save and publish.'), `<a class="btn primary" href="#/workshop?mode=edit&id=${encodeURIComponent(cur.id)}">${phrase`Open the editor`}</a>`)}</div>` : cur.status === 'error' ? `<div class="dx-page">${empty(phrase('Unable to load the module'), cur.error, `<a class="btn" href="#/workshop">${phrase`Back`}</a>`)}</div>` : '';

const newRows = w => {
  if (!NEW_ICON[w.kind]) return [];
  const l = linksOf(w);
  return [...(w.op ? [[WW.panel.calc, esc(w.op)]] : []), ...(w.kind === 'timeline' ? [[WW.panel.date, esc(w.property)], [WW.panel.order, esc(w.direction)]] : []), ...(w.labelProperty ? [[WW.panel.label, esc(w.labelProperty)]] : []),
    ...(w.kind === 'map' ? [[WW.panel.lat, esc(w.latitudeProperty)], [WW.panel.lon, esc(w.longitudeProperty)]] : []), ...(w.agentId ? [[WW.panel.agent, esc(w.agentId)]] : []),
    ...(w.kind === 'function' ? [[WW.panel.function, `${esc(w.functionId)} v${esc(w.version)}`], [WW.panel.inputs, esc([...Object.keys(w.input ?? {}).map(k => `${k} = ${WW.fn.fixed}`), ...(w.inputBindings ?? []).map(b => `${b.parameter} = ${b.variable}`)].join(', ') || '—')]] : []),
    ...(l.publishes ? [[WW.panel.publishes, esc(l.publishes)]] : []), ...l.follows.map(f => [WW.panel.follows, esc(f)]), ...(l.filters.length ? [[WW.panel.filters, esc(l.filters.join(', '))]] : [])];
};
const newButtons = w => !NEW_ICON[w.kind] ? '' : `<div class="dx-btnrow"><button class="btn dx-sm" data-a="wwEdit">${dxi('edit')}${esc(WW.panel.edit)}</button>${FOLLOWING_KINDS.includes(w.kind) ? `<button class="btn dx-sm" data-a="wwFollow">${dxi('filter')}${esc(WW.follow.button)}</button>` : ''}</div>${(w.selectionBindings ?? []).length ? `<div class="wsw-links">${w.selectionBindings.map(b => `<button class="btn dx-sm" data-a="wwUnfollow" data-value="${esc(b.property)}">${esc(WW.follow.remove)} · ${esc(b.property)}</button>`).join('')}</div>` : ''}`;
function picker() {
  const items = [['object_table', phrase('Shows the objects of a type')], ['filter', phrase('Filters the other widgets of the type')], ['chart', phrase('Counts objects by a property')], ['property', phrase('Shows a property of the selected object')], ['action_button', phrase('Proposes an action on the selected object')], ...pickerItems()];
  return `<div class="dx-menu" role="menu">${items.map(([k, sub]) => `<button role="menuitem" data-a="wrAdd" data-value="${k}">${esc(KIND_LABEL[k])}<small>${esc(sub)}</small></button>`).join('')}</div>`;
}
function editor(cur) {
  const w = cur.doc.widgets.find(x => x.id === cur.selW), vars = cur.doc.variables;
  const cfg = w
    ? kv([['Type', esc(KIND_LABEL[w.kind])], ['Object type', esc(w.query?.type?.id ?? '—')], ...(w.property ? [[phrase('Property'), esc(w.property)]] : []), ...(w.selectionVariable ? [[phrase('Selection'), esc(w.selectionVariable)]] : []), ...(w.variable ? [[phrase('Variable'), esc(w.variable)]] : []), ...(w.filterBindings?.length ? [[phrase('Follows'), esc(w.filterBindings.map(b => b.variable).join(', '))]] : []), ...(w.definition ? [[phrase('Action type'), esc(w.definition.id)]] : []), ...newRows(w)]) + newButtons(w) + `<div class="dx-btnrow"><button class="btn dx-sm" data-a="wrEditTitle">${dxi('edit')}${phrase`Rename widget`}</button><button class="btn dx-sm dx-danger" data-a="wrRemove">${dxi('trash')}${phrase`Remove widget`}</button></div>`
    : kv([[phrase('Page'), esc(cur.doc.title)], ['Widgets', String(cur.doc.widgets.length)]]);
  const addBtn = (cls, id) => `<span class="dx-addtool" data-dxmenu><button class="${cls}" data-a="wrPick" aria-haspopup="menu" aria-expanded="${!!cur.picker}">${dxi('plus')}${phrase`Add widget`}</button>${cur.picker ? picker() : ''}</span>`;
  return `<div class="dx-wsed"><header class="dx-edh"><span class="dx-tile">${dxi('chart')}</span><div class="dx-bc"><small>${phrase`Workshop`}</small><strong>${esc(cur.doc.title)}</strong></div>${ibtn('edit', phrase('Rename module'), 'wrRename')}${status(cur)}${cur.dirty ? badge(phrase('Unsaved changes'), 'warn') : ''}<span class="grow"></span>${ibtn('undo', phrase('Undo'), 'wrUndo', cur.history?.length && !cur.saving ? '' : 'disabled aria-disabled="true"')}<a class="btn" href="#/workshop?mode=app&id=${encodeURIComponent(cur.id)}&draft=1">${dxi('play')}${phrase`Preview`}</a><button class="btn" data-a="wrTrash" ${cur.saving?'disabled':''}>${lt.delete}</button><button class="btn" data-a="wrShare">${dxi('share')}${phrase`Share`}</button><button class="btn" data-a="wrSave" ${cur.saving || !cur.dirty ? 'disabled' : ''}>${phrase`Save`}</button><button class="btn primary" data-a="wrPublish" ${cur.saving ? 'disabled' : ''}>${phrase`Save and publish`}</button></header>${cur.error ? errorBanner(cur.error) : ''}
 <div class="dx-edb"><aside class="dx-edl"><h3>${phrase`Variables`}</h3><ul class="dx-ul dx-vars">${vars.map(v => `<li><span class="dx-vrow"><span class="dx-vk ${v.kind}">${esc(v.kind)}</span><span class="dx-vn" title="${esc(v.name)}">${esc(v.name)}</span></span><small class="dx-mute dx-vt" title="${esc(v.kind === 'selection' ? v.objectType.id : v.valueType)}">${esc(v.kind === 'selection' ? v.objectType.id : v.valueType)}</small></li>`).join('') || `<li class="dx-mute">${phrase`None yet. Widgets create the variables they need.`}</li>`}</ul><h3>${phrase`Capabilities`}</h3>${kv([[phrase('Pages'), '1'], [phrase('Reads'), phrase('Per widget, with the viewer state')], [phrase('Actions##ontology'), phrase('Proposals only')]])}</aside>
 <div class="dx-canvas" aria-label="Canvas">${cur.doc.widgets.length ? `<div class="dx-canvas-in">${cur.doc.widgets.map(x => slot(cur, x, true)).join('')}${addBtn('dx-add')}</div>` : `<div class="dx-canvas-in two"><div class="dx-slot empty"><strong>${phrase`Section 1`}</strong>${addBtn('btn')}</div></div>`}</div>
 <aside class="dx-edr"><h3>${w ? esc(w.title) : phrase('Page')}</h3>${cfg}</aside></div></div>`;
}
function app(cur) {
  const ws = cur.doc.widgets;
  return `<div class="dx-app"><header class="dx-app-h"><span class="dx-tile">${dxi('doc')}</span><strong>${esc(cur.doc.title)}</strong><span class="grow"></span>${status(cur)}${cur.preview ? badge(phrase('Draft preview'), 'info') : ''}<a class="btn" href="#/workshop?mode=edit&id=${encodeURIComponent(cur.id)}">${dxi('chart')}${phrase`Edit in Workshop`}</a><button class="btn" data-a="wrTrash" ${cur.saving?'disabled':''}>${lt.delete}</button><button class="btn" data-a="wrShare">${dxi('share')}${phrase`Share`}</button></header>${ws.length ? `<div class="dx-canvas-in dx-app-grid">${ws.map(w => slot(cur, w, false)).join('')}</div>` : empty(phrase('No widgets'), phrase('This module has no widgets yet.'))}</div>`;
}
// DAT-266 (ONT-18): "Use this function" > Workshop arrives with fn (and fv) in the address: modules open in the editor with the Function widget ready.
const handoff = p => p.fn ? `&fn=${encodeURIComponent(p.fn)}${p.fv ? '&fv=' + encodeURIComponent(p.fv) : ''}` : '';
function listPage(u) {
  const p = S.ui.params || {}, f = (u.q || '').toLowerCase(), rows = u.list.items.filter(m => !f || m.title.toLowerCase().includes(f)), actions = `<button class="btn primary" data-a="wrNew">${dxi('plus')}${phrase`New module`}</button>`;
  let content;
  if (['idle', 'loading'].includes(u.list.status)) content = skeleton(phrase('Loading modules'));
  else if (u.list.status === 'error') content = empty(phrase('Unable to load the modules'), u.list.error, `<button class="btn" data-a="wrRetry">${phrase`Try again`}</button>`);
  else content = `${u.list.items.length ? `<div class="dx-bar-row">${searchBox(u.q, phrase('Search modules'), 'wrQuery', 'ws-q')}</div>` : ''}${rows.length ? `<div class="dx-table" style="--cols:minmax(200px,2fr) 130px 100px 90px"><div class="dx-tr h"><span>${phrase`Module`}</span><span>${phrase`Status`}</span><span>${phrase`Version`}</span><span></span></div>${rows.map(m => `<div class="dx-tr"><span><a href="#/workshop?mode=${m.state === 'published' && !p.fn ? 'app' : 'edit'}&id=${encodeURIComponent(m.ref.id)}${handoff(p)}"><strong>${esc(m.title)}</strong></a></span><span>${badge(m.state === 'published' ? phrase('Published') : phrase('Draft'), m.state === 'published' ? 'ok' : 'warn')}</span><span>v${m.revision}</span><span>${resourceMenuButton({action:'wrRowMenu',id:m.ref.id,name:m.title})}</span></div>`).join('')}</div>` : u.list.items.length ? `<p class="dx-mute">${phrase`No module matches.`}</p>` : empty(phrase('No modules yet'), phrase('Create a module to build an application over your objects.'), actions)}`;
  const banner = p.fn ? `<div class="dx-banner info" role="status">${dxi('flow')}<span>${esc(WW.fn.handoff((u.handoffName || p.fn) + (p.fv ? ' v' + p.fv : '')))}</span> <a class="btn dx-sm" href="#/workshop">${esc(WW.fn.cancel)}</a></div>` : '';
  return `<div class="dx-page">${head(phrase('Workshop'), {icon: 'chart', sub: phrase('Build operational applications on top of ontology objects.'), actions})}${banner}${content}</div>`;
}
export function pageWorkshopReal() {
  const u = workshopState(), p = S.ui.params || {};
  if (realState.typesStatus === 'error') return typesFailed(phrase('Workshop'), 'chart', realState.typesError, 'wrRetry');
  if ((p.mode === 'edit' || p.mode === 'app') && p.id) {
    const cur = u.cur;
    if (!cur || cur.id !== p.id || cur.mode !== p.mode) return `<div class="dx-page">${skeleton(phrase('Loading the module'))}</div>`;
    return stateWait(cur) || (cur.mode === 'edit' ? editor(cur) : app(cur));
  }
  return listPage(u);
}
