// DAT-129: Approved layout; controls linked to real services.
import {esc} from '../core/utils.js';
import {objectHref} from '../services/object-links.js';
import {realState} from '../services/dx-real.js';
import {dxi, badge, head, kv, typesFailed} from './dx-kit.js';
import {mapState, geoTypes, typeFor, titleFor, allPins, visiblePins, dates, measurement, availableActions, selectedItems, me, panelProperties} from '../actions/map-real.js';
import {phrase, intlLocale,t as tr} from '../core/i18n.js';
import {actionLabel} from '../services/action-labels.js';
import {skeleton} from '../shell/skeletons.js';
import {OFF, errorBanner, cellText} from './live-kit.js';
import {pathLength, polygonArea} from '../data/dx-geo.js';
import './dx-icons-ext.js';
import '../styles/pages/map-real.css';
import {registerOpenIn} from '../services/dx-openin.js';
import {mapOpenHref} from '../services/open-in-links.js';
import {T as TV} from '../core/foundry-strings-vertex.js';
import {geoProps} from '../actions/map-real.js';

// "Open in Map" (menu "Open in..." of the object, type and Explorer): the type with latitude and longitude opens its layer; the object opens selected.
const isGeo = typeId => { const t = realState.types.find(x => x.id === typeId); return !!t && !!geoProps(t); };
registerOpenIn({id: 'map', label: TV.mp.openMapBtn, icon: 'map', kinds: ['type', 'object'], order: 61, href: (kind, id) => mapOpenHref(kind, id, isGeo)});

const btn = (act, icon, label, {value, disabled = false, on} = {}) => `<button class="btn dx-sm ${on ? 'on' : ''}" data-a="${act}" ${value !== undefined ? `data-value="${esc(value)}"` : ''} ${disabled ? 'disabled' : ''} ${on !== undefined ? `aria-pressed="${on}"` : ''}>${dxi(icon)}<span>${esc(label)}</span></button>`;
const result = p => `<li><button data-a="mrFound" data-key="${esc(p.objectId)}"><span class="sw c${p.ci ?? 0}"></span><span>${esc(p.label)}<small>${esc(typeFor(p.objectId)?.displayName || p.typeId)}</small></span></button></li>`;
const link = r => `<li><button data-a="mrFound" data-key="${esc(r.id)}"><span>${esc(titleFor(typeFor(r.id), r.properties, r.id))}<small>${esc(typeFor(r.id)?.displayName || r.typeId)}</small></span></button></li>`;
const typeName = id => realState.types.find(t => t.id === id)?.displayName || id;
// Search Around result: a layer in the caption (as in Palantir Map), with objects per type; what has no position is on the list.
function around(u) {
  const a = u.around; if (!a) return '';
  const types = [...new Set(a.items.map(x => x.typeId))];
  const item = x => `<li class="${u.selected.includes(x.objectId) ? 'on' : ''}"><button data-a="mrAroundPick" data-key="${esc(x.objectId)}"><span>${esc(x.label)}<small>${esc([typeName(x.typeId), x.relations.join(', '), x.latitude === undefined ? tr('map.notOnMap') : ''].filter(Boolean).join(' · '))}</small></span></button></li>`;
  const groups = types.map(id => { const list = a.items.filter(x => x.typeId === id); return `<li><button data-a="mrAroundSelect" data-value="${esc(id)}" aria-label="${esc(tr('map.aroundSelectType', {type: typeName(id)}))}"><span><strong>${esc(typeName(id))}</strong></span><em>${list.length}</em></button></li>${list.map(item).join('')}`; }).join('');
  return `<h5>${esc(tr('map.aroundTitle'))}</h5><p class="dx-mute">${esc(tr('map.aroundFrom', {count: a.from.length}))}</p><div class="dx-btnrow">${btn('mrAroundSelect', 'check', tr('map.aroundSelectAll'), {disabled: !a.items.length})}${btn('mrAroundClear', 'close', tr('map.aroundClear'))}</div><ul class="dxm-res">${groups || `<li class="dx-mute pad">${esc(tr('map.aroundNone'))}</li>`}</ul>`;
}
function legend(u, types, pins) {
  const nav = `<nav class="dx-tabs mini" role="tablist">${[['legend', phrase('Legend')], ['find', phrase('Find')]].map(([v, n]) => `<button role="tab" aria-selected="${u.legendTab === v}" class="${u.legendTab === v ? 'on' : ''}" data-a="mrLegend" data-value="${v}">${n}</button>`).join('')}</nav>`;
  if (u.legendTab === 'find') return `<aside class="dxm-legend">${nav}<label class="dx-search">${dxi('search')}<input type="search" data-in="mrFind" data-focus="mr-find" value="${esc(u.find)}" placeholder="${phrase`Find an object`}" aria-label="${phrase`Find an object`}"></label>${u.findError ? errorBanner(u.findError) : ''}<ul class="dxm-res">${u.found.map(result).join('') || `<li class="dx-mute">${phrase`Search for an object by name.`}</li>`}</ul></aside>`;
  const rows = types.map(t => { const l = u.layers[t.id] ?? {}; return `<label class="dx-check"><input type="checkbox" data-in="mrLayer" data-value="${esc(t.id)}" ${l.on !== false ? 'checked' : ''}><span>${esc(t.displayName || t.id)}</span><em>${l.status === 'loading' ? '…' : l.status === 'ready' ? `${l.features.length}/${l.matched}` : '—'}</em></label>${l.nextCursor ? btn('mrMore', 'plus', phrase('Load more'), {value: t.id, disabled: l.status === 'loading'}) : ''}`; }).join('');
  // Without chosen property, the pins follow the type: with a single layer attached the selector shows its name.
  const shownTypes = types.filter(t => (u.layers[t.id] ?? {}).on !== false);
  const props = [...new Set(types.flatMap(t => t.properties.filter(p => !['binary', 'geometry'].includes(p.type)).map(p => p.name)))].sort();
  const groups = [...new Set(pins.map(p => p.colorValue))].map(value => { const entries = pins.filter(p => p.colorValue === value); return `<li><span class="sw c${entries[0].ci}"></span><span>${esc(!u.color ? types.find(t => t.id === value)?.displayName || value : value)}</span><em>${entries.length}</em></li>`; }).join('');
  return `<aside class="dxm-legend" aria-label="${phrase`Legend and search`}">${nav}<h5>${phrase`Layers`}</h5>${rows || `<p class="dx-mute">${phrase`No object type has latitude and longitude.`}</p>`}<label class="dx-check" title="${phrase`Requires DAT-115 geoshape`}"><input type="checkbox" disabled><span>${phrase`Areas (geoshape)`}</span></label><h5>${phrase`Color pins by`}</h5><select class="dx-input sm" data-in="mrColor" aria-label="${phrase`Color pins by`}"><option value="">${esc(shownTypes.length === 1 ? shownTypes[0].displayName || shownTypes[0].id : phrase('Object type'))}</option>${props.map(p => `<option value="${esc(p)}" ${u.color === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select><ul class="dxm-lg">${groups || `<li class="dx-mute">${phrase`No pins on the map`}</li>`}</ul><small class="dx-mute">${phrase`Counts reflect loaded objects in visible layers.`}</small>${around(u)}</aside>`;
}
function actions(u) {
  const list = availableActions();
  return `<h5>${phrase`Actions`}</h5>${u.actionsError ? errorBanner(u.actionsError) : ''}<div class="dx-btnrow">${list.map(d => btn('mrAction', 'bolt', actionLabel(d.ref.id, d), {value: d.ref.id})).join('') || `<button class="btn dx-sm" ${OFF}>${phrase`No available action`}</button>`}</div>${u.selected.length > 1000 ? `<p class="dx-mute">${esc(tr('map.actionsLimit'))}</p>` : ''}`;
}
function entity(u) {
  if (u.selected.length > 1) return `<p><strong>${phrase`${u.selected.length} selected`}</strong></p><ul class="dxm-res">${selectedItems().map(p => p.latitude === undefined ? `<li><button data-a="mrAroundPick" data-key="${esc(p.objectId)}"><span>${esc(p.label)}<small>${esc(typeName(p.typeId))} · ${esc(tr('map.notOnMap'))}</small></span></button></li>` : result(p)).join('')}</ul>${btn('mrRoute', 'route', phrase('Create route'), {disabled: u.selected.length !== 2})}${actions(u)}`;
  const s = u.sel;
  if (!s) return `<p class="dx-mute">${phrase`Select a pin on the map to see its properties.`}</p>`;
  if (s.status === 'loading') return `<p class="dx-mute" role="status">${phrase`Loading…`}</p>`;
  if (s.status === 'error') return errorBanner(s.error);
  const t = typeFor(s.oid), rec = s.rec, props = panelProperties(t, Object.keys(rec.properties)).map(k => [t?.properties.find(p => p.name === k)?.displayName || k, esc(cellText(rec.properties[k]) || '—')]);
  return `<header class="dxm-eh"><span class="dx-tile">${dxi('pin')}</span><div><strong>${esc(titleFor(t, rec.properties, s.oid))}</strong><small>${esc(t?.displayName || rec.typeId)} · ${esc(s.oid)}</small></div>${badge(rec.state, rec.state === 'fresh' ? 'ok' : 'warn')}</header><h5>${phrase`Properties`}</h5>${kv(props)}<h5>${phrase`Linked objects`}</h5><ul class="dxm-res">${(s.linked ?? []).map(x => link(x.rec)).join('') || `<li class="dx-mute">${phrase`No linked objects.`}</li>`}</ul>${s.more ? `<small class="dx-mute">${phrase`More linked objects are available through Search around.`}</small>` : ''}${actions(u)}<div class="dx-btnrow"><a class="btn dx-sm primary" href="${objectHref(rec.typeId, s.oid)}">${dxi('doc')}<span>${phrase`Open object`}</span></a><a class="btn dx-sm" href="#/vertex?id=${encodeURIComponent(s.oid)}">${dxi('vertex')}<span>${phrase`Open in Vertex`}</span></a></div>`;
}
function drawings(u) {
  return `${u.drawings.error ? errorBanner(u.drawings.error) : ''}<ul class="dxm-res routes">${u.drawings.items.map(d => `<li class="${u.drawing === d.id ? 'on' : ''}"><button data-a="mrDrawing" data-value="${esc(d.id)}"><span>${esc(d.name)}<small>${esc(phrase(d.kind))} · ${d.kind === 'polygon' ? `${polygonArea(d.points).toFixed(2)} km²` : `${pathLength(d.points).toFixed(2)} km`}${d.sharedWith.length ? phrase` · shared with ${d.sharedWith.length}` : ''}</small></span></button>${d.ownerSubjectId === me() ? `${btn('mrShare', 'users', phrase('Share'), {value: d.id})}${btn('mrDelete', 'trash', phrase('Delete'), {value: d.id})}` : `<small class="dx-mute">${phrase`Read only`}</small>`}</li>`).join('') || `<li class="dx-mute">${phrase`No saved drawings.`}</li>`}</ul>${u.drawings.nextCursor ? btn('mrDrawingsMore', 'plus', phrase('Load more')) : ''}`;
}
function details(u) {
  let body;
  if (u.tab === 'measure') { const m = measurement(); body = `${kv([[phrase('Distance'), `${m.km.toFixed(2)} km`], [phrase('Points'), String(u.draft.length)], ...(u.closed ? [[phrase('Area'), `${m.area.toFixed(2)} km²`]] : [])])}<div class="dx-btnrow">${btn('mrClose', 'polygon', u.closed ? phrase('Open shape') : phrase('Close shape'), {disabled: u.draft.length < 3})}${btn('mrFinish', 'check', phrase('Save drawing'), {disabled: u.draft.length < 2})}${btn('mrReset', 'undo', phrase('Reset'))}</div>`; }
  else if (u.tab === 'routes') body = `<p class="dx-mute">${phrase`Select two linked objects. Routes connect their positions directly.`}</p>${btn('mrRoute', 'route', phrase('Create route'), {disabled: u.selected.length !== 2})}<ul class="dxm-res">${u.routes.map(r => `<li><span>${esc(r.name)}${r.via ? `<small>${esc(r.via)}</small>` : ''}</span></li>`).join('') || `<li class="dx-mute">${phrase`No routes.`}</li>`}</ul>`;
  else if (u.tab === 'shapes') body = drawings(u);
  else body = entity(u);
  return `<aside class="dxm-details" aria-label="${phrase`Entity details`}"><nav class="dx-tabs mini" role="tablist">${[['details', phrase('Entity 360')], ['measure', phrase('Measure')], ['routes', phrase('Routes')], ['shapes', phrase('Drawings')]].map(([v, n]) => `<button role="tab" class="${u.tab === v ? 'on' : ''}" aria-selected="${u.tab === v}" data-a="mrTab" data-value="${v}">${n}</button>`).join('')}</nav><div class="dxm-dbody">${body}</div></aside>`;
}
function timeline(u, types) {
  const ds = dates(), opts = types.flatMap(t => t.properties.filter(p => ['date', 'timestamp'].includes(p.type)).map(p => ({id: `${t.id}/${p.name}`, name: `${t.displayName || t.id} · ${p.displayName || p.name}`})));
  return `<div class="dxm-time" role="group" aria-label="${phrase`Timeline`}">${btn('mrPlay', u.playing ? 'pause' : 'play', u.playing ? phrase('Pause') : phrase('Play'), {disabled: ds.length < 2, on: u.playing})}<select class="dx-input sm" data-in="mrDateProperty" aria-label="${phrase`Time property`}"><option value="">${phrase`Choose a date property`}</option>${opts.map(o => `<option value="${esc(o.id)}" ${u.timeProperty === o.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select><div class="dxm-range"><input type="range" min="0" max="${Math.max(0, ds.length - 1)}" value="${Math.min(u.time, Math.max(0, ds.length - 1))}" data-in="mrTime" data-focus="mr-time" aria-label="${phrase`Selected time`}" ${ds.length ? '' : 'disabled'}></div><strong class="dxm-day">${ds.length ? esc(new Date(ds[Math.min(u.time, ds.length - 1)]).toLocaleDateString(intlLocale())) : '—'}</strong><span class="dxm-tsum">${phrase`${visiblePins().length} loaded objects visible`}</span></div>`;
}
export function pageMapReal() {
  if (realState.typesStatus === 'error') return typesFailed(phrase('Map'), 'map', realState.typesError, 'mrRetry');
  if (['idle', 'loading'].includes(realState.typesStatus)) return `<div class="dx-page">${skeleton(phrase('Loading the ontology'))}</div>`;
  const u = mapState(), types = geoTypes(), pins = visiblePins(), drawing = u.drawings.items.find(d => d.id === u.drawing);
  const tools = `<div class="dxm-tools" role="toolbar" aria-label="${phrase`Map tools`}">${btn('mrTool', 'cursor', phrase('Select'), {value: 'select', on: u.tool === 'select'})}${btn('mrTool', 'select', phrase('Select area'), {value: 'area', on: u.tool === 'area'})}${btn('mrAround', 'around', u.aroundBusy ? tr('map.aroundBusy') : phrase('Search around'), {disabled: !u.selected.length || u.aroundBusy})}${btn('mrTool', 'edit', phrase('Draw'), {value: 'draw', on: u.tool === 'draw'})}${u.tool === 'draw' ? `<span class="dxm-seg">${['point', 'line', 'polygon'].map(k => `<button data-a="mrKind" data-value="${k}" class="${u.kind === k ? 'on' : ''}">${dxi(k === 'line' ? 'line-tool' : k)}<span>${esc(phrase(k))}</span></button>`).join('')}</span>` : ''}${btn('mrTool', 'ruler', phrase('Measure'), {value: 'measure', on: u.tool === 'measure'})}${btn('mrDelete', 'trash', phrase('Delete'), {disabled: !drawing || drawing.ownerSubjectId !== me()})}${u.selected.length ? `<span class="dxm-selbadge">${phrase`${u.selected.length} selected`}</span>${btn('mrClear', 'close', phrase('Clear'))}` : ''}</div>`;
  const drafting = ['draw', 'area', 'measure'].includes(u.tool);
  const hint = `<div class="dxm-hint" role="status"><span>${drafting ? phrase('Click to add points. Finish to use the shape.') : phrase('Click a pin to select. Ctrl or Shift adds to the selection.')}</span>${drafting ? `<span>${phrase`${u.draft.length} points`}</span>${btn('mrFinish', 'check', u.tool === 'measure' ? phrase('Save drawing') : phrase('Finish'), {disabled: u.draft.length < (u.kind === 'polygon' ? 3 : u.kind === 'point' ? 1 : 2)})}${btn('mrReset', 'undo', phrase('Reset'))}` : ''}</div>`;
  const errors = types.map(t => u.layers[t.id]).filter(l => l?.status === 'error').map(l => errorBanner(l.error)).join('');
  return `<div class="dx-page dxm-page">${head(phrase('Map'), {icon: 'map', sub: phrase('Objects that have a latitude and a longitude, on a map you can read.')})}${errors}${u.error ? errorBanner(u.error) : ''}<div class="dxm app" data-real-map-root><div class="dxm-top">${tools}${hint}</div><div class="dxm-body">${legend(u, types, pins)}<div class="dxm-main"><div class="dxm-stage"><div class="dxm-live-canvas" data-map-slot role="group" aria-label="${phrase`Object map`}"></div><div class="dxm-zoom dxm-ui" role="group" aria-label="${phrase`Map zoom`}">${btn('mrZoom', 'plus', phrase('Zoom in'), {value: '1'})}${btn('mrZoom', 'minus', phrase('Zoom out'), {value: '-1'})}${btn('mrFit', 'fit', phrase('Fit'), {disabled: !!u.fitBusy})}</div></div>${timeline(u, types)}</div>${details(u)}</div><footer class="dxm-foot"><small class="dx-mute">${phrase`© OpenStreetMap contributors`} · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">ODbL</a> · ${phrase`World${(u.regions ?? []).map(r => ` + ${esc(r.name)}`).join('')} · offline`}</small></footer></div></div>`;
}
