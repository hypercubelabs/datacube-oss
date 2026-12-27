// DAT-129: real data; local state is only screen interaction.
import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {ontologyApi} from '../services/ontology-api.js';
import {objectViewApi} from '../services/object-view-state.js';
import {mapApi} from '../services/map-api.js';
import {appsApi} from '../services/apps-api.js';
import {typeRef, pathQuery, objectsQuery} from '../services/apps-bodies.js';
import {objectIdFromParam} from '../services/object-links.js';
import {setUrlParams} from '../services/url-state.js';
import {phrase, t as tr} from '../core/i18n.js';
import {openRulesAction} from './action-rules-propose.js';
import {realState, writtenTypes} from '../services/dx-real.js';
import {parameterTypes} from '../services/action-rules.js';
import {objectLabel} from '../services/object-label.js';
import {ensureTypes} from './ontology.js';
import {describe} from '../pages/live-kit.js';
import {openForm, openConfirm} from './dx-dialog.js';
import {setupMap, destroyMap, mountMap, centerMap, fitMap, zoomMap} from '../services/map-renderer.js';
import {inPolygon, pathLength, polygonArea} from '../data/dx-geo.js';
import {fitPositions} from '../services/map-fit.js';

let controller, queryController, findController, playTimer, findTimer, viewportTimer;
const active = () => S.ui.route === 'map';
export const mapState = () => S.ui.mapReal ||= {layers: {}, sel: null, selected: [], tab: 'details', legendTab: 'legend', find: '', found: [], tool: 'select', kind: 'line', draft: [], closed: false, color: '', timeProperty: '', time: 0, playing: false, routes: [], drawings: {items: [], nextCursor: null}, definitions: [], bounds: {west: -180, south: -85, east: 180, north: 85}};
export function cancelMap() { controller?.abort(); queryController?.abort(); findController?.abort(); clearTimeout(findTimer); clearTimeout(viewportTimer); clearInterval(playTimer); destroyMap(); if (S.ui.mapReal) S.ui.mapReal.playing = false; }
const LAT = /^(lat|latitude|latitude_deg)$/i, LON = /^(lon|lng|long|longitude|longitude_deg)$/i;
// DAT-248 (ONT-15): Geospatial disconnected in Capabilities tab takes the type from the map; the latitude/longitude chosen there is worth before the name guesses.
export function geoProps(type) {
  if (type.raw?.geoEnabled === false) return null;
  const nums = type.properties.filter(p => ['integer', 'decimal', 'double'].includes(p.type)), chosen = type.raw?.geoProperties;
  const lat = chosen ? nums.find(p => p.name === chosen.latitude) : nums.find(p => LAT.test(p.name)), lon = chosen ? nums.find(p => p.name === chosen.longitude) : nums.find(p => LON.test(p.name));
  return lat && lon ? {latitudeProperty: lat.name, longitudeProperty: lon.name} : null;
}
export const geoTypes = () => realState.types.filter(geoProps);
export const me = () => sessionInfo.get().subjectId;
const typeIdOf = oid => oid.slice(0, oid.indexOf(':'));
export const typeFor = oid => realState.types.find(t => t.id === typeIdOf(oid));
export const titleFor = objectLabel;
const plain = props => Object.fromEntries(Object.entries(props ?? {}).map(([k, v]) => [k, v?.type === 'null' ? null : v?.value]));
const pin = (f, t) => ({...f, typeId: t.id, props: plain(f.properties), label: titleFor(t, plain(f.properties), f.objectId)});
export function allPins() { return geoTypes().flatMap(t => mapState().layers[t.id]?.on !== false ? mapState().layers[t.id]?.features ?? [] : []); }
/** Objects of the selection, with or without position: map pins and what came from the Search around (which may not have latitude and longitude). */
export function selectedItems() {
  const u = mapState(), byId = new Map([...(u.around?.items ?? []), ...allPins()].map(p => [p.objectId, p]));
  return u.selected.map(id => byId.get(id)).filter(Boolean);
}
// Position of the object by the properties of latitude and longitude of type; null when it does not.
function position(type, props) {
  const geo = type && geoProps(type); if (!geo || props?.[geo.latitudeProperty] == null || props?.[geo.longitudeProperty] == null) return null;
  const latitude = Number(props[geo.latitudeProperty]), longitude = Number(props[geo.longitudeProperty]);
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? {latitude, longitude} : null;
}
// Link name seen from the `from` object (link display name or the reverse, as in the Ontology Manager).
function relationName(relation, from) {
  const def = realState.types.find(x => x.id === relation.source.typeId)?.relations.find(r => r.name === relation.type);
  return (relation.source.id === from ? def?.displayName : def?.inverseDisplayName || def?.displayName) || relation.type;
}
export function dates() {
  const u = mapState(); if (!u.timeProperty) return [];
  const [tid, property] = u.timeProperty.split('/');
  return [...new Set(allPins().filter(p => p.typeId === tid).map(p => Date.parse(p.props[property])).filter(Number.isFinite))].sort((a, b) => a - b);
}
export function visiblePins() {
  const u = mapState(), times = dates(), [tid, property] = u.timeProperty.split('/');
  const list = allPins().filter(p => !times.length || p.typeId !== tid || Date.parse(p.props[property]) <= times[Math.min(u.time, times.length - 1)]);
  const value = p => u.color ? String(p.props[u.color] ?? phrase('No value')) : p.typeId;
  const values = [...new Set(list.map(value))].sort();
  return list.map(p => ({...p, colorValue: value(p), ci: values.indexOf(value(p)) % 8}));
}
// Selection (?sel=) and frame (?bbox=) at the address: reload or return from object returns the map as it was.
const syncSelection = () => setUrlParams('map', {sel: mapState().selected.slice(0, 50).join(','), id: ''});
const syncBounds = b => setUrlParams('map', {bbox: [b.west, b.south, b.east, b.north].map(n => Number(n.toFixed(5))).join(',')});
export const measurement = () => ({km: pathLength(mapState().draft, mapState().closed), area: mapState().closed ? polygonArea(mapState().draft) : 0});
const bodyFor = (t, extra = {}) => ({type: typeRef(t), filters: [], ...geoProps(t), bounds: mapState().bounds, cursor: null, limit: 100, ...extra});
async function loadLayer(t, signal, more = false) {
  const u = mapState(), l = u.layers[t.id] ||= {on: true, features: []}, old = more ? l.features : [];
  l.status = 'loading'; l.error = ''; render();
  try {
    const d = await mapApi.geo(bodyFor(t, {cursor: more ? l.nextCursor : null}), signal); if (signal.aborted) return;
    Object.assign(l, {status: 'ready', features: [...old, ...d.features.map(f => pin(f, t))], matched: d.matchedCount, nextCursor: d.nextCursor});
  } catch (e) { if (signal.aborted) return; Object.assign(l, {status: 'error', features: [], error: describe(e)}); }
  if (active()) render();
}
async function loadLayers() {
  queryController?.abort(); queryController = new AbortController(); const signal = queryController.signal;
  const types = geoTypes().filter(t => mapState().layers[t.id]?.on !== false); let at = 0;
  await Promise.all(Array.from({length: Math.min(2, types.length)}, async () => { while (at < types.length && !signal.aborted) await loadLayer(types[at++], signal); }));
  // The selection saves what is still on the map and the search around result (which may not have a position).
  if (!signal.aborted) { const ids = new Set([...allPins(), ...(mapState().around?.items ?? [])].map(p => p.objectId)), before = mapState().selected.length; mapState().selected = mapState().selected.filter(id => ids.has(id)); if (mapState().selected.length !== before) syncSelection(); render(); }
}
async function loadDrawings(more = false) {
  const u = mapState();
  try { const p = await mapApi.drawings(more ? u.drawings.nextCursor : null, controller.signal); u.drawings = {...p, items: more ? [...u.drawings.items, ...p.items] : p.items}; }
  catch (e) { if (!controller.signal.aborted) u.drawings.error = describe(e); }
  if (active()) render();
}
// DAT-248 (ONT-17): The Ontology Manager (Object views) panel view chooses which properties the Entity 360 shows and in what order.
async function loadPanel(typeId) {
  const u = mapState(), panels = u.panels ||= {};
  if (panels[typeId]?.status === 'ready' || panels[typeId]?.status === 'loading') return;
  panels[typeId] = {status: 'loading'};
  try { const data = await objectViewApi.get(typeId, controller.signal, 'panel'); panels[typeId] = {status: 'ready', data}; }
  catch { panels[typeId] = {status: 'error'}; }
  if (active()) render();
}
/** Panel properties: the Properties widget of the published panel view; no published view, all but Hidden, with the Prominent first. */
export function panelProperties(type, names) {
  const panel = mapState().panels?.[type?.id];
  const bound = panel?.status === 'ready' && !panel.data.isDefault ? panel.data.layout.tabs.flatMap(tab => tab.widgets).find(w => w.kind === 'properties' && w.binding)?.binding.properties : null;
  if (bound) return bound.filter(name => names.includes(name));
  const spec = name => type?.properties.find(p => p.name === name);
  return names.filter(name => spec(name)?.visibility !== 'hidden').sort((a, b) => (spec(b)?.visibility === 'prominent') - (spec(a)?.visibility === 'prominent'));
}
async function select(oid, add = false) {
  const u = mapState(); u.selected = add ? u.selected.includes(oid) ? u.selected.filter(id => id !== oid) : [...u.selected, oid] : [oid];
  u.sel = {oid, status: 'loading'}; u.tab = 'details'; syncSelection(); render();
  try {
    const rec = await ontologyApi.object(oid, controller.signal); if (u.sel?.oid !== oid) return;
    u.sel = {oid, status: 'ready', rec, linked: []}; render();
    void loadPanel(rec.typeId);
    const p = await ontologyApi.relations(oid, {signal: controller.signal}), linked = [];
    for (const r of p.items) { const other = r.source.id === oid ? r.target.id : r.source.id; try { linked.push({relation: r, rec: await ontologyApi.object(other, controller.signal)}); } catch (e) { if (![403, 404].includes(e.status)) throw e; } }
    if (u.sel?.oid === oid) Object.assign(u.sel, {linked, more: !!p.nextCursor});
  } catch (e) { if (controller.signal.aborted || u.sel?.oid !== oid) return; u.sel = {oid, status: 'error', error: describe(e)}; }
  if (active()) render();
}
function point(p) { const u = mapState(); if (u.draft.length >= 500) return toast(phrase('A drawing can contain at most 500 points.'), true); u.draft.push(p); if (u.tool === 'draw' && u.kind === 'point') finish(); else render(); }
function finish() {
  const u = mapState(), min = u.tool === 'area' || u.kind === 'polygon' ? 3 : u.kind === 'point' ? 1 : 2;
  if (u.draft.length < min) return;
  if (u.tool === 'area') { u.selected = visiblePins().filter(p => inPolygon([p.longitude, p.latitude], u.draft)).map(p => p.objectId); u.sel = null; u.tool = 'select'; u.draft = []; syncSelection(); render(); return; }
  const points = u.draft.map(p => [...p]), kind = u.kind;
  openForm({title: phrase('Save drawing'), fields: [{key: 'name', label: phrase('Name'), req: true}], vals: {name: phrase('Drawing')}, label: phrase('Save'), run: async v => {
    try { await mapApi.save({name: v.name, kind, points, sharedWith: []}); u.draft = []; u.tool = 'select'; u.tab = 'shapes'; await loadDrawings(); } catch (e) { return describe(e); }
  }});
}
function viewport(b) {
  if (!active()) return;
  const bounds = {west: Math.max(-180, b[0][0]), south: Math.max(-85, b[0][1]), east: Math.min(180, b[1][0]), north: Math.min(85, b[1][1])};
  if (JSON.stringify(bounds) === JSON.stringify(mapState().bounds)) return;
  mapState().bounds = bounds; syncBounds(bounds); clearTimeout(viewportTimer); viewportTimer = setTimeout(loadLayers, 180);
}
// "Open in Map" of the object, type and Explorer (#/map?t=<type>&id=<key>) and the stored state (?sel=, ?bbox=). Only the type: the map
// shows its layer and frames its objects. The object: is selected and the map goes to it. Type without latitude and longitude has no layer.
async function fromUrl(signal) {
  const u = mapState(), p = S.ui.params || {}, type = p.t ? geoTypes().find(t => t.id === p.t) : null;
  const numbers = String(p.bbox || '').split(',').map(Number), box = numbers.length === 4 && numbers.every(Number.isFinite) ? [[numbers[0], numbers[1]], [numbers[2], numbers[3]]] : null;
  let ids = String(p.sel || '').split(',').filter(id => id.includes(':')).slice(0, 50);
  if (p.t && !type) toast(tr('navigation.mapNoPlace'), true);
  if (type && p.id) {
    let oid = objectIdFromParam(type.id, p.id);
    if (!oid) { try { const page = await appsApi.run('query', objectsQuery(type, {filters: [{property: type.identifier, operator: 'eq', value: p.id}], limit: 1}), {signal}); oid = page.items?.[0]?.object?.objectId || null; } catch (e) { if (signal.aborted) return {ids: [], points: []}; } }
    if (oid) ids = [oid];
  }
  if (type && !p.id && !p.sel) for (const t of geoTypes()) (u.layers[t.id] ||= {features: []}).on = t.id === type.id;
  const points = [];
  if (!box) for (const id of ids.slice(0, 10)) {
    try { const rec = await ontologyApi.object(id, signal), at = position(typeFor(id), rec.properties); if (at) points.push([at.longitude, at.latitude]); } catch (e) { if (signal.aborted) break; }
  }
  for (const id of ids) { const t = typeFor(id); if (t && geoProps(t)) (u.layers[t.id] ||= {features: []}).on = true; }
  return {ids, points, box, type};
}
export async function loadMap() {
  controller?.abort(); controller = new AbortController();
  const ok = await ensureTypes(controller.signal); if (!ok || controller.signal.aborted || !active()) return;
  const u = mapState(); u.error = ''; u.routes = []; u.selected = []; u.sel = null; u.regions = []; u.around = null; u.aroundBusy = false;
  const wanted = await fromUrl(controller.signal); if (controller.signal.aborted || !active()) return;
  setupMap({state: mapState, pins: visiblePins, point, finish, select, viewport, regions(items) { u.regions = items; if (active()) render(); }, drawing(id) { u.drawing = id; u.tab = 'shapes'; render(); }, error(e) { const text = describe(e); if (u.error !== text) { u.error = text; render(); } }});
  render(); mountMap();
  if (wanted.ids.length === 1) void select(wanted.ids[0]); else if (wanted.ids.length) { u.selected = wanted.ids; syncSelection(); }
  if (wanted.box) fitMap(wanted.box, {exact: true}); else if (wanted.points.length) fitMap(wanted.points); else if (wanted.type) void fit();
  await loadDrawings();
  try { const p = await mapApi.definitions(null, controller.signal); u.definitions = p.items; u.definitionsMore = !!p.nextCursor; } catch (e) { u.actionsError = describe(e); }
  if (active()) render();
}
// Actions on selection (such as "Actions" of the selection in Palantir Map): All Action with rules that have an object parameter of the selected type.
// Opens the same form as the Object Explorer Action and Actions screen, with the selection already filled in in this parameter.
export function availableActions() {
  const selected = mapState().selected, ids = new Set(selected.map(typeIdOf));
  if (!selected.length || ids.size !== 1 || selected.length > 1000) return [];
  const [typeId] = ids, raw = realState.types.find(t => t.id === typeId)?.raw;
  // Capabilities tab of the type: with "Actions" turned off no Action appears; with "User edits" turned off, only those that do not change the type.
  if (raw?.actionsEnabled === false) return [];
  const changes = d => raw?.editsEnabled === false && writtenTypes(d.input?.parameters, d.rules, (d.affectedTypes ?? []).map(t => t.id)).includes(typeId);
  // Interface Parameter (Actions on interfaces): applies for all types of definition that implements it.
  const accepts = (d, p) => parameterTypes(p, {affectedTypes: (d.affectedTypes ?? []).map(t => t.id)}, realState.types).includes(typeId);
  return mapState().definitions.filter(d => d.rules?.length && !changes(d) && (d.input?.parameters ?? []).some(p => p.kind !== 'value' && accepts(d, p) && (p.kind === 'objectList' || selected.length <= 100)));
}
function action(d) { return openRulesAction({id: d.ref.id, version: d.ref.version}, [...mapState().selected], {typeId: typeIdOf(mapState().selected[0])}); }
// Search around ends with the selected linked objects; the one with position turns pin and line to source.
async function searchAround() {
  const u = mapState(), from = [...u.selected]; if (!from.length || u.aroundBusy) return;
  u.aroundBusy = true; render();
  try {
    const found = new Map(), known = new Set(allPins().map(p => p.objectId));
    for (const id of from) {
      let cursor;
      do {
        const page = await ontologyApi.relations(id, {cursor, signal: controller.signal}); cursor = page.nextCursor;
        for (const r of page.items) {
          const other = r.source.id === id ? r.target.id : r.source.id, relation = relationName(r, id);
          if (from.includes(other)) continue;
          let item = found.get(other);
          if (!item) {
            if (found.size >= 1000) throw new Error(tr('map.aroundLimit'));
            let rec; try { rec = await ontologyApi.object(other, controller.signal); } catch (e) { if ([403, 404].includes(e.status)) continue; throw e; }
            const type = typeFor(other), at = position(type, rec.properties);
            item = {objectId: other, typeId: rec.typeId, props: rec.properties, label: titleFor(type, rec.properties, other), relations: [], ...(at ?? {})};
            found.set(other, item);
            if (at) {
              const l = u.layers[type.id] ||= {on: true, status: 'ready', features: []}; l.on = true;
              if (!known.has(other)) { l.features.push({objectId: other, typeId: type.id, props: rec.properties, label: item.label, ...at}); known.add(other); }
            }
          }
          if (!item.relations.includes(relation)) item.relations.push(relation);
          if (item.latitude !== undefined && !u.routes.some(x => x.id === r.id)) u.routes.push({id: r.id, from: id, to: other, name: relation});
        }
      } while (cursor);
    }
    const items = [...found.values()];
    u.around = {from, items};
    if (items.length) { u.selected = items.map(i => i.objectId); u.sel = null; syncSelection(); }
    u.tab = 'details'; u.legendTab = 'legend';
    toast(tr('map.aroundFound', {count: items.length}));
  } catch (e) { if (!controller.signal.aborted) toast(describe(e), true); }
  u.aroundBusy = false; if (active()) render();
}
// Route between two selected objects: the path of legible bonds (up to two steps, for example Unit ← Photography → Unit).
async function route() {
  const u = mapState(); if (u.selected.length !== 2) return;
  try {
    const [from, to] = u.selected, p = await appsApi.run('path', pathQuery({fromObjectId: from, toObjectId: to, maxHops: 2, maxNodes: 500}), {signal: controller.signal});
    if (!p.found) return toast(tr('map.routeNone'), true);
    const label = async id => { const known = selectedItems().find(x => x.objectId === id); if (known) return known.label; try { const r = await ontologyApi.object(id, controller.signal); return titleFor(typeFor(id), r.properties, id); } catch { return id; } };
    const steps = [];
    for (const [i, e] of p.edges.entries()) {
      const here = p.nodes[i].objectId, next = p.nodes[i + 1].objectId;
      steps.push(relationName({type: e.relationType, source: {id: e.sourceObjectId, typeId: typeIdOf(e.sourceObjectId)}}, here));
      if (next !== to) steps.push(await label(next));
    }
    const name = `${await label(from)} → ${await label(to)}`, via = steps.join(' · ');
    if (!u.routes.some(r => r.from === from && r.to === to && r.path)) u.routes.push({id: crypto.randomUUID(), from, to, name, via, path: true});
    u.tab = 'routes'; render();
    const ends = allPins().filter(x => x.objectId === from || x.objectId === to);
    if (ends.length === 2) fitMap(ends.map(x => [x.longitude, x.latitude]));
  } catch (e) { if (!controller.signal.aborted) toast(describe(e), true); }
}
// Fit: all objects of the linked layers (services/map-fit.js), plus what is only on the map by Search around; the loaded pins are on reserve
// when reading fails. Before Fit only framed the loaded ones in the visible area and after a Find, it wouldn't come out of the found pin.
async function fit() {
  const u = mapState(); if (u.fitBusy) return;
  const times = dates(), [tid, property] = u.timeProperty.split('/'), until = times.length ? times[Math.min(u.time, times.length - 1)] : null;
  const layers = geoTypes().filter(t => u.layers[t.id]?.on !== false).map(t => ({body: bodyFor(t), timeProperty: t.id === tid ? property : ''}));
  const signal = controller?.signal; let points = [];
  u.fitBusy = true; render();
  try { points = await fitPositions(layers, (body, s) => mapApi.geo(body, s), {until, signal}); }
  catch (e) { if (!signal?.aborted) toast(describe(e), true); }
  u.fitBusy = false;
  if (!points || signal?.aborted || !active()) return;
  render(); fitMap([...points, ...visiblePins().map(p => [p.longitude, p.latitude])]);
}
export const MAPRA = {
  mrRetry() { return loadMap(); },
  mrTab(el) { mapState().tab = el.dataset.value; render(); },
  mrLegend(el) { mapState().legendTab = el.dataset.value; render(); },
  mrPin(el, e) { return select(el.dataset.key, !!(e?.ctrlKey || e?.metaKey || e?.shiftKey)); },
  mrFound(el) { const p = [...allPins(), ...mapState().found].find(x => x.objectId === el.dataset.key); if (p) centerMap([p.longitude, p.latitude]); return select(el.dataset.key); },
  mrClear() { mapState().sel = null; mapState().selected = []; syncSelection(); render(); },
  mrTool(el) { const u = mapState(); u.tool = el.dataset.value; u.draft = []; u.closed = false; if (u.tool === 'area') u.kind = 'polygon'; if (u.tool === 'measure') { u.kind = 'line'; u.tab = 'measure'; } render(); mountMap(); },
  mrKind(el) { const u = mapState(); u.kind = el.dataset.value; u.closed = u.kind === 'polygon'; u.draft = []; render(); },
  mrFinish() { return finish(); }, mrReset() { mapState().draft = []; render(); },
  mrClose() { const u = mapState(); u.closed = !u.closed; u.kind = u.closed ? 'polygon' : 'line'; render(); },
  mrZoom(el) { zoomMap(Number(el.dataset.value)); }, mrFit() { return fit(); },
  mrMore(el) { const t = geoTypes().find(t => t.id === el.dataset.value); if (t) return loadLayer(t, queryController.signal, true); },
  mrDrawingsMore() { return loadDrawings(true); },
  mrAround() { return searchAround(); },
  mrRoute() { return route(); },
  mrAroundPick(el, e) { const u = mapState(), id = el.dataset.key, item = u.around?.items.find(x => x.objectId === id); if (item?.latitude !== undefined && !(e?.ctrlKey || e?.metaKey || e?.shiftKey)) centerMap([item.longitude, item.latitude]); return select(id, !!(e?.ctrlKey || e?.metaKey || e?.shiftKey)); },
  mrAroundSelect(el) { const u = mapState(), type = el.dataset.value; if (!u.around) return; u.selected = u.around.items.filter(x => !type || x.typeId === type).map(x => x.objectId); u.sel = null; u.tab = 'details'; syncSelection(); render(); },
  mrAroundClear() { const u = mapState(), ids = new Set(u.around?.items.map(x => x.objectId)); u.around = null; u.selected = u.selected.filter(id => !ids.has(id)); u.routes = u.routes.filter(r => r.path || !ids.has(r.to)); syncSelection(); render(); },
  mrDrawing(el) { const u = mapState(); u.drawing = el.dataset.value; const d = u.drawings.items.find(x => x.id === u.drawing); if (d) fitMap(d.points); render(); },
  mrShare(el) {
    const d = mapState().drawings.items.find(x => x.id === el.dataset.value); if (!d || d.ownerSubjectId !== me()) return;
    openForm({title: phrase('Share drawing'), note: phrase('Only selected workspace members can read this drawing. Clear the list to revoke access.'), fields: [{key: 'subjects', label: phrase('Subject IDs (comma separated)')}], vals: {subjects: d.sharedWith.join(', ')}, label: phrase('Save'), run: async v => { try { await mapApi.save({name: d.name, kind: d.kind, points: d.points, sharedWith: v.subjects.split(',').map(s => s.trim()).filter(Boolean)}, d); await loadDrawings(); } catch (e) { return describe(e); } }});
  },
  mrDelete(el) {
    const u = mapState(), d = u.drawings.items.find(x => x.id === (el.dataset.value || u.drawing)); if (!d || d.ownerSubjectId !== me()) return;
    openConfirm({title: phrase('Delete drawing'), text: d.name, danger: true, label: phrase('Delete'), run: async () => { try { await mapApi.remove(d); u.drawing = null; await loadDrawings(); } catch (e) { return describe(e); } }});
  },
  mrAction(el) { const d = availableActions().find(x => x.ref.id === el.dataset.value); if (d) return action(d); },
  mrPlay() { const u = mapState(); clearInterval(playTimer); u.playing = !u.playing; if (u.playing) playTimer = setInterval(() => { const ds = dates(); if (!active() || !ds.length) { clearInterval(playTimer); u.playing = false; return; } u.time = (u.time + 1) % ds.length; render(); }, 900); render(); },
};
export const MAPRI = {
  mrLayer(el) { const u = mapState(), l = u.layers[el.dataset.value] ||= {features: []}; l.on = el.checked; u.selected = []; u.sel = null; syncSelection(); render(); if (el.checked) return loadLayers(); },
  mrColor(el) { mapState().color = el.value; render(); },
  mrDateProperty(el) { const u = mapState(); u.timeProperty = el.value; u.time = 0; u.playing = false; clearInterval(playTimer); render(); },
  mrTime(el) { mapState().time = Number(el.value); render(); },
  mrFind(el) {
    const u = mapState(); u.find = el.value; clearTimeout(findTimer); findController?.abort();
    findTimer = setTimeout(async () => {
      findController = new AbortController(); const signal = findController.signal; u.found = []; u.findError = '';
      if (u.find.trim()) for (const t of geoTypes()) { try { const p = await mapApi.geo(bodyFor(t, {q: u.find.trim(), bounds: {west: -180, south: -85, east: 180, north: 85}, limit: 20}), signal); if (signal.aborted) return; u.found.push(...p.features.map(f => pin(f, t))); } catch (e) { if (signal.aborted) return; u.findError = describe(e); } }
      if (active() && !signal.aborted) render();
    }, 250);
  },
};
