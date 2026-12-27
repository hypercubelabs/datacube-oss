import maplibregl from 'maplibre-gl';
import {Protocol} from 'pmtiles';
import 'maplibre-gl/dist/maplibre-gl.css';
import {mapStyle, mapToken} from './map-style.js';
import {mapRegionsApi} from './map-regions-api.js';
let map, hooks, node, theme, frame;
let regions = [], regionTimer, regionRequest;
async function refreshRegions() {
  clearTimeout(regionTimer); regionRequest?.abort(); const controller = regionRequest = new AbortController();
  try {
    const result = await mapRegionsApi.list(controller.signal);
    if (controller.signal.aborted) return;
    const next = result.items.filter(r => r.state === 'installed');
    if (JSON.stringify(next) !== JSON.stringify(regions)) {
      regions = next;
      if (map) map.setStyle(mapStyle(node.closest('[data-real-map-root]'), regions), {diff: false});
      hooks?.regions(regions);
    }
  } catch (e) { if (!controller.signal.aborted) hooks?.error(e); }
  if (map) regionTimer = setTimeout(refreshRegions, 15000);
}
const protocol = new Protocol();
maplibregl.addProtocol('pmtiles', protocol.tile);
const collection = features => ({type: 'FeatureCollection', features});
const feature = (geometry, properties = {}) => ({type: 'Feature', geometry, properties});
export function setupMap(h) { hooks = h; regions = []; mountMap(); void refreshRegions(); }
export function destroyMap() { pendingFit = null; cancelAnimationFrame(frame); clearTimeout(regionTimer); regionRequest?.abort(); map?.remove(); map = node = null; }
export function centerMap(point, zoom = 13) { map?.easeTo({center: point, zoom, duration: 350}); }
export function zoomMap(delta) { if (delta) map?.zoomTo(map.getZoom() + delta); else map?.fitBounds([[-180, -70], [180, 75]], {padding: 20}); }
// DAT-150: the frame expects the map to exist, be loaded and have size; before that it is pending and rotates as soon as it gives (before, the order too early was lost).
let pendingFit = null;
function applyFit() {
  if (!pendingFit || !map) return;
  if (!map.loaded() && !map.isStyleLoaded()) return;
  map.resize();
  const box = map.getContainer();
  if (!box.clientWidth || !box.clientHeight) { frame = requestAnimationFrame(applyFit); return; }
  const {points, exact} = pendingFit, b = new maplibregl.LngLatBounds(); points.forEach(p => b.extend(p)); pendingFit = null;
  // Exact: the frame saved in the address (?bbox=) returns equal, without margin or zoom limit.
  map.fitBounds(b, exact ? {padding: 0, duration: 0} : {padding: fitPadding(box), maxZoom: 14, duration: 0});
}
// The frame takes out what is above the map (zoom and Fit on the right, scale below) and the pin label (half the width of the
// sides, a line below): no pin or title is hidden under the controls or cut at the edge.
function fitPadding(box) {
  const base = 40, labelX = 64, labelY = 28, area = box.getBoundingClientRect();
  const padding = {top: base, right: base + labelX, bottom: base + labelY, left: base + labelX};
  const controls = box.closest('.dxm-stage')?.querySelector('.dxm-zoom'), scale = box.querySelector('.maplibregl-ctrl-scale');
  if (controls) padding.right = Math.max(padding.right, Math.ceil(area.right - controls.getBoundingClientRect().left) + 16 + labelX);
  if (scale) padding.bottom = Math.max(padding.bottom, Math.ceil(area.bottom - scale.getBoundingClientRect().top) + 16 + labelY);
  // Narrow map: padding never eats the entire area (MapLibre would refuse the frame).
  const room = (total, a, b) => total - a - b > 40;
  if (!room(box.clientWidth, padding.left, padding.right)) padding.left = padding.right = Math.max(8, Math.floor((box.clientWidth - 40) / 2));
  if (!room(box.clientHeight, padding.top, padding.bottom)) padding.top = padding.bottom = Math.max(8, Math.floor((box.clientHeight - 40) / 2));
  return padding;
}
export function fitMap(points, {exact = false} = {}) {
  const valid = (points || []).filter(p => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]))).map(p => [Number(p[0]), Number(p[1])]);
  if (!valid.length) return;
  pendingFit = {points: valid, exact}; applyFit();
}
function sources() {
  for (const id of ['pins', 'lines', 'drawings', 'draft']) map.addSource(id, {type: 'geojson', data: collection([])});
  map.addLayer({id: 'links', type: 'line', source: 'lines', paint: {'line-color': '#5b8fc7', 'line-width': 2, 'line-dasharray': [3, 2]}});
  for (const id of ['drawings', 'draft']) {
    map.addLayer({id: id + '-area', type: 'fill', source: id, filter: ['==', '$type', 'Polygon'], paint: {'fill-color': '#ad8d35', 'fill-opacity': 0.15}});
    map.addLayer({id: id + '-line', type: 'line', source: id, filter: ['!=', '$type', 'Point'], paint: {'line-color': '#ad8d35', 'line-width': 2}});
    map.addLayer({id: id + '-point', type: 'circle', source: id, filter: ['==', '$type', 'Point'], paint: {'circle-color': '#ad8d35', 'circle-radius': 5}});
  }
  map.addLayer({id: 'pins', type: 'circle', source: 'pins', paint: {'circle-radius': ['case', ['get', 'selected'], 9, 6.5], 'circle-color': ['get', 'color'], 'circle-stroke-width': 2, 'circle-stroke-color': ['case', ['get', 'selected'], '#ffffff', '#303b48']}});
  // Title of the object next to the pin, as in Palantir Map: below, or on cima/ao side when another label occupies the place; what still overlaps
  // disappear until the zoom opens space.
  const root = node?.closest('[data-real-map-root]');
  map.addLayer({id: 'pin-labels', type: 'symbol', source: 'pins', layout: {'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-variable-anchor': ['top', 'bottom', 'left', 'right'], 'text-radial-offset': 0.9, 'text-max-width': 14}, paint: {'text-color': mapToken(root, '--text'), 'text-halo-color': mapToken(root, '--surface'), 'text-halo-width': 1.4}});
}
function geometry(kind, points) {
  if (!points.length) return null;
  if (kind === 'point' || points.length === 1) return {type: 'Point', coordinates: points[0]};
  if (kind === 'polygon' && points.length > 2) return {type: 'Polygon', coordinates: [[...points, points[0]]]};
  return {type: 'LineString', coordinates: points};
}
function sync() {
  if (!hooks || !map?.getSource('pins')) return; // DAT-141: does not require isStyleLoaded(): soon after setStyle the new sources still load and the sending of the pins was discarded
  const u = hooks.state(), pins = hooks.pins(), byId = new Map(pins.map(p => [p.objectId, p]));
  const css = getComputedStyle(document.querySelector('[data-real-map-root]'));
  map.getSource('pins').setData(collection(pins.map(p => feature({type: 'Point', coordinates: [p.longitude, p.latitude]}, {id: p.objectId, label: p.label || '', selected: u.selected.includes(p.objectId), color: css.getPropertyValue(`--c${p.ci}`).trim() || '#3976b8'}))));
  const lines = u.routes.filter(r => byId.has(r.from) && byId.has(r.to)).map(r => feature({type: 'LineString', coordinates: [r.from, r.to].map(id => [byId.get(id).longitude, byId.get(id).latitude])}));
  map.getSource('lines').setData(collection(lines));
  map.getSource('drawings').setData(collection(u.drawings.items.map(d => feature(geometry(d.kind, d.points), {id: d.id}))));
  const shape = geometry(u.kind, u.draft);
  map.getSource('draft').setData(collection(shape ? [feature(shape)] : []));
  const drawing = ['draw', 'measure', 'area'].includes(u.tool);
  map.doubleClickZoom[drawing ? 'disable' : 'enable']();
  map.getCanvas().style.cursor = drawing ? 'crosshair' : 'grab';
}
export function mountMap() {
  frame = requestAnimationFrame(() => {
    const slot = document.querySelector('[data-map-slot]');
    if (!slot || !hooks) return;
    const root = slot.closest('[data-real-map-root]');
    const nextTheme = `${document.documentElement.dataset.theme}|${document.documentElement.dataset.brand}|${getComputedStyle(document.documentElement).getPropertyValue('--surface').trim()}`;
    if (!map) {
      node = document.createElement('div'); node.style.cssText = 'position:absolute;inset:0'; slot.append(node); theme = nextTheme;
      try { map = new maplibregl.Map({container: node, style: mapStyle(root, regions), center: [0, 15], zoom: 1.5, maxZoom: 18, attributionControl: false, renderWorldCopies: false}); }
      catch (e) { hooks.error(e); return; }
      map.addControl(new maplibregl.ScaleControl({unit: 'metric'}), 'bottom-left');
      map.on('load', () => { if (!map.getSource('pins')) sources(); sync(); hooks.viewport(map.getBounds().toArray()); applyFit(); });
      map.on('style.load', () => { if (!map.getSource('pins')) sources(); sync(); applyFit(); });
      map.on('idle', applyFit);
      map.on('moveend', () => hooks.viewport(map.getBounds().toArray()));
      map.on('error', e => hooks.error(e.error));
      map.on('click', e => {
        const u = hooks.state();
        if (['draw', 'measure', 'area'].includes(u.tool)) { hooks.point([e.lngLat.lng, e.lngLat.lat]); return; }
        const p = map.queryRenderedFeatures(e.point, {layers: ['pins', 'pin-labels']})[0];
        if (p) hooks.select(p.properties.id, e.originalEvent.ctrlKey || e.originalEvent.metaKey || e.originalEvent.shiftKey);
        else { const d = map.queryRenderedFeatures(e.point, {layers: ['drawings-area', 'drawings-line', 'drawings-point']})[0]; if (d) hooks.drawing(d.properties.id); }
      });
      map.on('dblclick', e => { if (['draw', 'area'].includes(hooks.state().tool)) { e.preventDefault(); hooks.finish(); } });
    } else {
      if (node.parentElement !== slot) { slot.append(node); map.resize(); }
      if (theme !== nextTheme) { theme = nextTheme; map.setStyle(mapStyle(root, regions), {diff: false}); } else sync(); // diff:false forces style.load, which replaces sources and layers of objects
    }
  });
}
if (typeof document !== 'undefined') {
  new MutationObserver(() => { if (document.querySelector('[data-map-slot]') && !node?.isConnected) mountMap(); }).observe(document.getElementById('app') || document.body, {childList: true, subtree: true});
  window.addEventListener('resize', mountMap);
  new MutationObserver(() => { if (map && node?.isConnected) mountMap(); }).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'data-brand']});
}
