// DAT-248 (E6-19, SET-07): Draws the Plotly figures of notebook outputs with plotly.js that comes in the Datacube package (without CDN).
// The output arrives as HTML with a place [data-plotly-slot] and the figure (date and layout) in data-figure; here the plotly.js is
// loaded only when the first figure appears and draws each new place. The toolbar follows Settings › Appearance › Plotly (plotlyToolbar).
import {sessionInfo} from '../core/session-info.js';

let library = null, watching = false;
const load = () => (library ??= import('plotly.js-dist-min').then(module => module.default ?? module));
const token = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Nothing leaves the installation: plotly.js would search out the outline of geo maps (topojson in Plotly CDN), map styles and blocks (map/mapbox)
// and images per URL. Maps are left with the style without blocks ('white-bg'), layers and images from another address come out and the
// topijson points to a path of the installation itself (the geo map appears without the contour).
const external = value => { if (typeof value !== 'string' || !/^\s*(https?:)?\/\//i.test(value)) return false; try { return new URL(value, location.href).origin !== location.origin; } catch { return true; } };
function localOnly(layout) {
  for (const [key, value] of Object.entries(layout)) {
    if (!/^map(box)?\d*$/.test(key) || !value || typeof value !== 'object') continue;
    layout[key] = {...value, style: 'white-bg', ...(Array.isArray(value.layers) ? {layers: value.layers.filter(layer => !external(layer?.source) && !(Array.isArray(layer?.source) && layer.source.some(external)))} : {})};
  }
  if (Array.isArray(layout.images)) layout.images = layout.images.filter(image => !external(image?.source));
  return layout;
}
const MAP_TRACES = /^(scatter|choropleth|density)map(box)?$/;

/** Figure coming from the server -> arguments of newPlot. Transparent background and text of the theme when the figure does not define colors. */
export function plotArguments(figure, {toolbar = true, text = ''} = {}) {
  const layout = {...(figure?.layout && typeof figure.layout === 'object' ? figure.layout : {})};
  const data = Array.isArray(figure?.data) ? figure.data : [];
  for (const trace of data) { const subplot = typeof trace?.subplot === 'string' ? trace.subplot : String(trace?.type || '').endsWith('mapbox') ? 'mapbox' : 'map'; if (MAP_TRACES.test(String(trace?.type || '')) && !layout[subplot]) layout[subplot] = {}; }
  localOnly(layout);
  if (layout.paper_bgcolor === undefined) layout.paper_bgcolor = 'rgba(0,0,0,0)';
  if (layout.plot_bgcolor === undefined) layout.plot_bgcolor = 'rgba(0,0,0,0)';
  if (text && layout.font === undefined) layout.font = {color: text};
  return {data, layout, config: {displayModeBar: toolbar ? 'hover' : false, displaylogo: false, responsive: true, topojsonURL: '/assets/plotly-topojson/'}};
}

async function draw(slot) {
  slot.dataset.plotlyDrawn = 'pending';
  let figure;
  try { figure = JSON.parse(slot.dataset.figure || '{}'); } catch { slot.dataset.plotlyDrawn = 'failed'; return; }
  try {
    const Plotly = await load();
    if (!slot.isConnected) return;
    const {data, layout, config} = plotArguments(figure, {toolbar: sessionInfo.defaults().plotlyToolbar !== false, text: token('--text')});
    slot.replaceChildren();
    await Plotly.newPlot(slot, data, layout, config);
    slot.dataset.plotlyDrawn = 'done';
  } catch { slot.dataset.plotlyDrawn = 'failed'; }
}
export function drawPlotly(root = document) {
  for (const slot of root.querySelectorAll('[data-plotly-slot]:not([data-plotly-drawn])')) void draw(slot);
}
/** Starts the automatic drawing: each new output with figure is drawn as soon as it enters the page. */
export function watchPlotly() {
  if (watching || typeof MutationObserver === 'undefined') return;
  watching = true;
  drawPlotly();
  new MutationObserver(() => { if (document.querySelector('[data-plotly-slot]:not([data-plotly-drawn])')) drawPlotly(); }).observe(document.getElementById('app') || document.body, {childList: true, subtree: true});
}
