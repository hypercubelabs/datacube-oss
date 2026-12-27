// Shortbread, served at the installation itself. Colors come from the tokens of both themes (styles/tokens.css).
// Secure values by theme: MapLibre refuses the whole style if a color comes empty.
const FALLBACK = {
  light: {'--surface': '#ffffff', '--surface-2': '#f2f5f7', '--accent-soft': '#e7f2fb', '--border': '#c0cdd8', '--text': '#11171c', '--text-2': '#445666'},
  dark: {'--surface': '#11171c', '--surface-2': '#181d22', '--accent-soft': '#1c2f3f', '--border': '#37444f', '--text': '#e8ecf0', '--text-2': '#8da2b1'},
};
/** Color of a theme token for MapLibre (never empty: without the token, the vault value of the theme). Also used in the layers of objects. */
export function mapToken(root, name) {
  const html = document.documentElement, safe = FALLBACK[html.dataset.theme === 'dark' ? 'dark' : 'light'];
  const read = el => { try { return getComputedStyle(el).getPropertyValue(name).trim(); } catch { return ''; } };
  // Tokens are defined in the root element; the screen node only serves if it has its own color.
  return [html, root].map(el => el && read(el)).find(v => v && !v.startsWith('var(') && CSS.supports('color', v)) || safe[name];
}
export function mapStyle(root, regions = []) {
  const token = name => mapToken(root, name);
  const surface = token('--surface'), land = token('--surface-2'), water = token('--accent-soft'), border = token('--border'), text = token('--text-2');
  let source;
  const fill = (id, layer, color, extra = {}) => ({id, type: 'fill', source, 'source-layer': layer, paint: {'fill-color': color}, ...extra});
  const line = (id, layer, color, width, extra = {}) => ({id, type: 'line', source, 'source-layer': layer, paint: {'line-color': color, 'line-width': width}, ...extra});
  const label = (id, layer, minzoom, size, extra = {}) => ({id, type: 'symbol', source, 'source-layer': layer, minzoom, layout: {'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': size, ...extra}, paint: {'text-color': text, 'text-halo-color': surface, 'text-halo-width': 1.4}});
  const sources = {world: {type:'vector',url:`pmtiles://${location.origin}/maps/world.pmtiles`,attribution:'© OpenStreetMap contributors'}};
  const layers = [
    {id: 'background', type: 'background', paint: {'background-color': land}},
    {id:'world-water',type:'fill',source:'world','source-layer':'water',paint:{'fill-color':water}},
    {id:'world-borders',type:'line',source:'world','source-layer':'boundaries',paint:{'line-color':border,'line-width':1}},
    {id:'world-places',type:'symbol',source:'world','source-layer':'places',layout:{'text-field':['coalesce',['get','name'],['get','name:en']],'text-font':['Noto Sans Regular'],'text-size':12},paint:{'text-color':text,'text-halo-color':surface,'text-halo-width':1.4}},
  ];
  for (const region of regions.filter(r => r.state === 'installed')) {
    source = `region-${region.id}`;
    sources[source] = {type:'vector',url:`pmtiles://${location.origin}${region.url}`,bounds:region.bounds,attribution:'© OpenStreetMap contributors'};
    const detail = [
    fill('land', 'land', land), fill('ocean', 'ocean', water), fill('lakes', 'water_polygons', water),
    line('rivers', 'water_lines', water, 1.5),
    line('municipalities', 'boundaries', border, 0.6, {minzoom: 8, filter: ['>=', ['get', 'admin_level'], 6]}),
    line('states', 'boundaries', text, 1, {filter: ['<=', ['get', 'admin_level'], 4]}),
    line('streets', 'streets', border, ['interpolate', ['linear'], ['zoom'], 10, 0.5, 16, 3]),
    fill('buildings', 'buildings', border, {minzoom: 14}),
    label('state-names', 'boundary_labels', 3, 12), label('cities', 'place_labels', 4, 12),
    label('street-names', 'street_labels', 12, 10, {'symbol-placement': 'line'}),
    label('river-names', 'water_lines_labels', 11, 10, {'symbol-placement': 'line'}),
    ];
    for (const layer of detail) layers.push({...layer,id:`${source}-${layer.id}`,minzoom:Math.max(6,layer.minzoom || 0)});
  }
  return {version:8,glyphs:`${location.origin}/maps/fonts/{fontstack}/{range}.pbf`,sources,layers};
}
