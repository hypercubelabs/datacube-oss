// Screen test (Node with minimum DOM) of the Object Explorer summary, the interface opened in Explorer and the map Fit.
// Rounded by explorer-map-bodies.test.mjs; exits with code different from zero on the first failure.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/explorer'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 80));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const real = await import(base + 'services/dx-real.js');
const routes = await import(base + 'pages/dx-routes.js');
const {measureOf, chartData, xs} = await import(base + 'services/dx-explore.js');
const ref = (kind, id, version = 'v1') => ({tenantId: 't', workspaceId: 'w', kind, id, version});
const iref = ref('object-interface', 'ItemDoAcervo');
const prop = (name, type, extra = {}) => ({name, type, nullable: true, owner: 'source', displayName: '', ...extra});
// Six photographs, one of which is not worth the insurance: total 84.000, mean 16.800 (the void is out), as in the FES test.
const fotografia = {id: 'Fotografia', version: 'v2', ref: ref('object-type', 'Fotografia', 'v2'), identifier: 'numero_registro', titleProperty: 'titulo', interfaces: [], objectCount: 6, relations: [], projection: {strategy: 'materialized', dataset: 'ds', watermark: '2026-11-02T00:00:00Z', snapshot: 's1'},
  properties: [prop('numero_registro', 'string', {nullable: false, displayName: 'Número de registro'}), prop('titulo', 'string', {displayName: 'Título'}), prop('data', 'date', {displayName: 'Data'}), prop('valor_seguro', 'decimal', {precision: 18, scale: 2, displayName: 'Valor do seguro', valueFormatting: {kind: 'currency', currencyCode: 'BRL', notation: 'standard'}})],
  raw: {interfaceImplementations: [{interface: iref, properties: {numero_registro: 'numero_registro', titulo: 'titulo', data: 'data'}, links: {}, actions: {}}]}};
// Plant implements the interface without connecting the title of the type (name): the title comes from reading the object.
const planta = {id: 'Planta', version: 'v1', ref: ref('object-type', 'Planta'), identifier: 'codigo', titleProperty: 'nome', interfaces: [], objectCount: 1, relations: [], projection: {strategy: 'materialized', dataset: 'ds2', watermark: '2026-11-02T00:00:00Z', snapshot: 's1'},
  properties: [prop('codigo', 'string', {nullable: false, displayName: 'Código'}), prop('nome', 'string', {displayName: 'Nome da planta'}), prop('desenho', 'string', {displayName: 'Título'})],
  raw: {interfaceImplementations: [{interface: iref, properties: {numero_registro: 'codigo', titulo: 'desenho'}, links: {}, actions: {}}]}};
real.setRealTypes([fotografia, planta]);
const values = ['15000.00', '18000.00', null, '12000.00', '21000.00', '18000.00'];
real.setRealObjects('Fotografia', {rows: values.map((valor, i) => ({id: `Fotografia:FES-FOT-000${i + 1}`, state: 'fresh', revision: 1, properties: {numero_registro: `FES-FOT-000${i + 1}`, titulo: `Fotografia ${i + 1}`, data: '1920-01-15', valor_seguro: valor}}))});
{
  const rows = real.realObjects('Fotografia').rows;
  const m = measureOf('Fotografia', rows, 'valor_seguro');
  expect(m.count === 5 && m.sum === 84000 && m.avg === 16800 && m.min === 12000 && m.max === 21000, 'measureOf counts the empty value: ' + JSON.stringify(m));
  const none = measureOf('Fotografia', rows.slice(2, 3), 'valor_seguro');
  expect(none.count === 0 && none.avg === null && none.sum === null && none.min === null, 'measureOf without values is not empty: ' + JSON.stringify(none));
  const histogram = chartData('Fotografia', {prop: 'valor_seguro', metric: 'count'}, rows);
  expect(histogram.groups.reduce((n, g) => n + g.n, 0) === 5, 'the histogram puts the empty value in a range');
  expect(histogram.groups[0].label.startsWith('12000'), 'the histogram starts at zero: ' + histogram.groups[0].label);
  const sums = chartData('Fotografia', {prop: 'titulo', metric: 'sum:valor_seguro'}, rows);
  expect(sums.groups.find(g => g.key === 'Fotografia 3').value === null && sums.groups.find(g => g.key === 'Fotografia 2').value === 18000, 'the sum of a group without values is not empty');
  S.ui.route = 'explorer'; S.ui.params = {t: 'Fotografia'};
  xs('Fotografia').charts = [{prop: 'titulo', metric: 'sum:valor_seguro'}];
  const html = routes.dxPage('explorer');
  expect(html.includes('R$16,800.00') && !html.includes('R$14,000.00'), 'the summary average counts the empty value as zero');
  expect(html.includes('R$84,000.00'), 'the summary total changed');
}
// Open interface in Explorer: title of each object, concrete type, properties by display name and total server.
{
  const {interfaceState} = await import(base + 'services/ontology-interfaces-api.js');
  const {labelInterfaceRows} = await import(base + 'services/interface-objects.js');
  const item = {ref: iref, displayName: 'Item do acervo', description: '', properties: [{column: {name: 'numero_registro', type: 'string', nullable: false}, required: true}, {column: {name: 'titulo', type: 'string', nullable: true}, required: true}, {column: {name: 'data', type: 'date', nullable: true}, required: false}], links: [], actions: []};
  const rows = [
    {object: {typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0001'}, properties: {numero_registro: {type: 'string', value: 'FES-FOT-0001'}, titulo: {type: 'string', value: 'Casa de máquinas – Usina Corumbataí'}, data: {type: 'date', value: '1920-01-15'}}, implementation: ref('object-type', 'Fotografia', 'v2')},
    {object: {typeId: 'Planta', objectId: 'Planta:FES-PLA-0001'}, properties: {numero_registro: {type: 'string', value: 'FES-PLA-0001'}, titulo: {type: 'string', value: 'Corte longitudinal'}}, implementation: ref('object-type', 'Planta')},
  ];
  const reads = [];
  await labelInterfaceRows(rows, item, real.realState.types, async id => { reads.push(id); return {properties: {codigo: 'FES-PLA-0001', nome: 'Planta da barragem – Usina Corumbataí'}}; });
  expect(reads.length === 1 && reads[0] === 'Planta:FES-PLA-0001', 'titles read objects whose title the interface already has: ' + reads.join());
  Object.assign(interfaceState, {status: 'ready', items: [item], selected: item, selectedStatus: 'ready', objects: {...interfaceState.objects, status: 'ready', q: 'corumbatai', items: rows, nextCursor: null, matchedCount: 2}});
  S.ui.params = {i: 'ItemDoAcervo', version: 'v1'};
  const view = routes.dxPage('explorer');
  expect(view.includes('Casa de máquinas – Usina Corumbataí') && view.includes('Planta da barragem – Usina Corumbataí'), 'interface objects are not shown by title');
  expect(!view.includes('>Fotografia:FES-FOT-0001<') && view.includes('href="#/object/Fotografia/FES-FOT-0001"'), 'interface objects still show the technical id');
  expect(view.includes('>Número de registro<') && view.includes('>Título<') && view.includes('>Data<') && !view.includes('>numero_registro<'), 'interface columns use the technical names');
  expect(view.includes('</strong><small>Fotografia</small>') && view.includes('</strong><small>Planta</small>'), 'the concrete type of each object is missing');
  expect(view.includes('2 results'), 'the result count is missing');
  expect(view.includes('Jan 15, 1920'), 'dates of the interface lose the year format of the type');
  expect(view.includes('<option value="numero_registro" >Número de registro</option>'), 'the filter lists the technical names');
  Object.assign(interfaceState, {status: 'idle', items: [], selected: null, selectedStatus: 'idle', objects: {...interfaceState.objects, status: 'idle', q: '', items: [], matchedCount: null}});
}
// Map: Fit reads the layers around the world (not just Find's area) and frames everything.
{
  const {mapApi} = await import(base + 'services/map-api.js');
  const map = await import(base + 'actions/map-real.js');
  const unidade = {id: 'Unidade', version: 'v1', ref: ref('object-type', 'Unidade'), identifier: 'codigo', titleProperty: 'nome', interfaces: [], objectCount: 7, relations: [], properties: [prop('codigo', 'string', {nullable: false}), prop('nome', 'string'), prop('latitude', 'decimal', {precision: 9, scale: 6}), prop('longitude', 'decimal', {precision: 9, scale: 6})], raw: {}};
  real.setRealTypes([unidade]);
  const all = [[-46.63, -23.55], [-46.88, -23.18], [-47.29, -23.26], [-45.85, -23.53], [-47.6, -22.42], [-48.6, -22.0], [-47.06, -22.9]];
  const bodies = [];
  const original = mapApi.geo;
  mapApi.geo = async body => { bodies.push(body); const inside = all.filter(([lon, lat]) => lon >= body.bounds.west && lon <= body.bounds.east && lat >= body.bounds.south && lat <= body.bounds.north); return {features: inside.map(([longitude, latitude], i) => ({objectId: `Unidade:U${i}`, longitude, latitude, properties: {}})), cells: [], matchedCount: inside.length, exact: true, policyVersion: 'p', nextCursor: null}; };
  S.ui.route = 'map';
  // After Find: only the pin found is loaded (area of 500 m).
  Object.assign(map.mapState(), {layers: {Unidade: {on: true, status: 'ready', features: [{objectId: 'Unidade:U0', typeId: 'Unidade', longitude: -46.63, latitude: -23.55, props: {}, label: 'SP'}], matched: 1}}, bounds: {west: -46.64, south: -23.56, east: -46.62, north: -23.54}});
  await map.MAPRA.mrFit();
  const fit = bodies.at(-1);
  expect(bodies.length === 1 && fit.bounds.west === -180 && fit.bounds.east === 180 && fit.limit === 1000 && fit.select?.length === 1 && fit.select[0] === 'latitude', 'Fit does not read the whole layer: ' + JSON.stringify(fit));
  expect(!map.mapState().fitBusy, 'Fit stays busy');
  mapApi.geo = original;
}
// DAT-248 (ONT-15, ONT-17, ONT-06): Geospatial offline takes the type from the map; latitude/longitude chosen are valid before name; the panel follows the published panel view and Visibility.
{
  const map = await import(base + 'actions/map-real.js');
  const kit = await import(base + 'pages/dx-kit.js');
  const props = [prop('codigo', 'string', {nullable: false}), prop('nome', 'string'), {...prop('y', 'decimal'), visibility: 'prominent'}, prop('x', 'decimal'), {...prop('interno', 'string'), visibility: 'hidden'}, prop('latitude', 'decimal'), prop('longitude', 'decimal')];
  const base1 = {id: 'Posto', version: 'v2', ref: ref('object-type', 'Posto'), identifier: 'codigo', interfaces: [], relations: [], properties: props};
  expect(JSON.stringify(map.geoProps({...base1, raw: {}})) === JSON.stringify({latitudeProperty: 'latitude', longitudeProperty: 'longitude'}), 'without a choice the map stops guessing by name');
  expect(JSON.stringify(map.geoProps({...base1, raw: {geoProperties: {latitude: 'y', longitude: 'x'}}})) === JSON.stringify({latitudeProperty: 'y', longitudeProperty: 'x'}), 'the latitude/longitude chosen in Capabilities is ignored');
  expect(map.geoProps({...base1, raw: {geoEnabled: false}}) === null, 'a type with Geospatial off still shows on the map');
  const names = ['codigo', 'nome', 'y', 'x', 'interno'];
  map.mapState().panels = {};
  expect(JSON.stringify(map.panelProperties(base1, names)) === JSON.stringify(['y', 'codigo', 'nome', 'x']), 'the map panel ignores Visibility: ' + JSON.stringify(map.panelProperties(base1, names)));
  map.mapState().panels = {Posto: {status: 'ready', data: {isDefault: false, layout: {tabs: [{id: 'panel', name: 'Overview', widgets: [{id: 'p', kind: 'properties', width: 12, binding: {properties: ['nome', 'codigo']}}]}]}}}};
  expect(JSON.stringify(map.panelProperties(base1, names)) === JSON.stringify(['nome', 'codigo']), 'the map panel ignores the published panel view');
  expect(kit.formatted({valueFormatting: {kind: 'percent'}}, 0.25).includes('25'), 'percent formatting is missing');
  expect(kit.formatted({valueFormatting: {kind: 'link'}}, 'https://exemplo.org/a').startsWith('<a href="https://exemplo.org/a"') && !kit.formatted({valueFormatting: {kind: 'link'}}, 'javascript:alert(1)').includes('<a'), 'link formatting opens unsafe addresses');
  expect(kit.shownProps([{key: 'a', vis: 'Normal'}, {key: 'b', vis: 'Hidden'}, {key: 'c', vis: 'Prominent'}]).map(p => p.key).join() === 'c,a', 'Visibility does not order the properties');
}
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('explorer and map probe: ok');
process.exit(0);
