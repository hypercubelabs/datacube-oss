// Release Gate (Explorer and Map): Map Fit over all layers, Explorer summary without counting empty as zero and Explorer interface
// by title, display name, concrete type and total. Bodies follow contract v1; the screen is checked in explorer-map-probe.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fitPositions, WORLD} from '../src/services/map-fit.js';
import {interfaceColumnNames, implementersOf, rowTitle, labelInterfaceRows} from '../src/services/interface-objects.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const accepts = (name, value) => assert.ok(check(name)(value), JSON.stringify(check(name).errors));
const ref = (kind, id, version = 'v1') => ({tenantId: 't', workspaceId: 'w', kind, id, version});

test('Fit reads every layer in the whole world, page by page, with valid body of objects:geo', async () => {
  const layer = {body: {type: ref('object-type', 'Unidade', 'current'), filters: [], latitudeProperty: 'latitude', longitudeProperty: 'longitude', bounds: {west: -46.64, south: -23.56, east: -46.62, north: -23.54}, cursor: null, limit: 100}, timeProperty: ''};
  const bodies = [];
  const pages = [{features: [{objectId: 'Unidade:1', longitude: -46.6, latitude: -23.5, properties: {}}], nextCursor: 'c2'}, {features: [{objectId: 'Unidade:2', longitude: -45.8, latitude: -23.5, properties: {}}], nextCursor: null}];
  const points = await fitPositions([layer], async body => { bodies.push(body); return pages[bodies.length - 1]; });
  assert.deepEqual(points, [[-46.6, -23.5], [-45.8, -23.5]]);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].bounds, WORLD);
  assert.equal(bodies[0].cursor, null); assert.equal(bodies[1].cursor, 'c2');
  assert.deepEqual(bodies[0].select, ['latitude']); assert.equal(bodies[0].limit, 1000);
  for (const body of bodies) accepts('AnalysisGeoQuery', body);
});

test('Fit respects the timeline and page limit, and for when the order is cancelled', async () => {
  const layer = {body: {type: ref('object-type', 'Fotografia', 'current'), filters: [], latitudeProperty: 'lat', longitudeProperty: 'lon', bounds: WORLD, cursor: null, limit: 100}, timeProperty: 'data'};
  const until = Date.parse('1930-01-01');
  const feature = (date, lon) => ({objectId: 'F:' + lon, longitude: lon, latitude: -22, properties: date ? {data: {type: 'date', value: date}} : {data: {type: 'null', value: null}}});
  const seen = [];
  const points = await fitPositions([layer], async body => { seen.push(body); return {features: [feature('1920-01-15', -47), feature('1941-08-15', -48), feature(null, -49)], nextCursor: 'more'}; }, {until, maxPages: 3});
  assert.deepEqual(points, [[-47, -22], [-47, -22], [-47, -22]], 'only what the timeline shows, in 3 pages');
  assert.equal(seen.length, 3); assert.deepEqual(seen[0].select, ['lat', 'data']);
  for (const body of seen) accepts('AnalysisGeoQuery', body);
  const controller = new AbortController();
  assert.equal(await fitPositions([layer], async () => { controller.abort(); return {features: [], nextCursor: null}; }, {signal: controller.signal}), null);
});

test('interface: display names of the types that implement it and title by type rule', async () => {
  const iref = ref('object-interface', 'ItemDoAcervo');
  const item = {ref: iref, properties: [{column: {name: 'numero_registro', type: 'string'}}, {column: {name: 'titulo', type: 'string'}}, {column: {name: 'peso', type: 'decimal'}}]};
  const implement = properties => ({interfaceImplementations: [{interface: iref, properties, links: {}, actions: {}}]});
  const types = [
    {id: 'Fotografia', identifier: 'numero_registro', titleProperty: 'titulo', properties: [{name: 'numero_registro', type: 'string', displayName: 'Número de registro'}, {name: 'titulo', type: 'string', displayName: 'Título'}], raw: implement({numero_registro: 'numero_registro', titulo: 'titulo'})},
    {id: 'Planta', identifier: 'codigo', titleProperty: 'nome', properties: [{name: 'codigo', type: 'string', displayName: 'Número de registro'}, {name: 'nome', type: 'string', displayName: 'Nome'}, {name: 'desenho', type: 'string', displayName: 'Título do desenho'}], raw: implement({numero_registro: 'codigo', titulo: 'desenho'})},
    {id: 'Objeto', identifier: 'codigo', properties: [{name: 'codigo', type: 'string', displayName: 'Registro'}, {name: 'titulo', type: 'string', displayName: 'Título'}, {name: 'peso_kg', type: 'decimal', displayName: ''}], ...implement({numero_registro: 'codigo', titulo: 'titulo', peso: 'peso_kg'})},
    {id: 'Outro', identifier: 'id', properties: [], raw: {}},
  ];
  assert.deepEqual(implementersOf(item, types).map(t => t.id), ['Fotografia', 'Planta', 'Objeto']);
  assert.deepEqual(interfaceColumnNames(item, implementersOf(item, types)), {numero_registro: 'Número de registro', titulo: 'Título', peso: 'peso'});
  const row = (typeId, key, properties) => ({object: {typeId, objectId: `${typeId}:${key}`}, properties, implementation: ref('object-type', typeId)});
  const foto = row('Fotografia', 'FES-FOT-0001', {numero_registro: {type: 'string', value: 'FES-FOT-0001'}, titulo: {type: 'string', value: 'Casa de máquinas'}});
  const planta = row('Planta', 'FES-PLA-0001', {numero_registro: {type: 'string', value: 'FES-PLA-0001'}, titulo: {type: 'string', value: 'Corte'}});
  const vazio = row('Fotografia', 'FES-FOT-0009', {numero_registro: {type: 'string', value: 'FES-FOT-0009'}, titulo: {type: 'null', value: null}});
  assert.equal(rowTitle(foto, item, types[0]), 'Casa de máquinas');
  assert.equal(rowTitle(vazio, item, types[0]), 'FES-FOT-0009', 'empty title falls on key, like objectLabel');
  assert.equal(rowTitle(planta, item, types[1]), null, 'the title of the Plant (name) does not come through the interface');
  const sumido = row('Planta', 'FES-PLA-0002', {});
  const reads = [];
  await labelInterfaceRows([foto, planta, sumido], item, types, async id => { reads.push(id); if (id.endsWith('0002')) throw Object.assign(new Error('gone'), {status: 404}); return {properties: {codigo: 'FES-PLA-0001', nome: 'Planta da barragem'}}; });
  assert.deepEqual(reads, ['Planta:FES-PLA-0001', 'Planta:FES-PLA-0002']);
  assert.deepEqual([foto.title, planta.title, sumido.title], ['Casa de máquinas', 'Planta da barragem', 'FES-PLA-0002']);
});

test('interface objects page brings total in contract', () => {
  const page = JSON.parse(readFileSync(new URL('../../contracts/fixtures/valid.json', import.meta.url), 'utf8')).InterfaceObjectPage;
  accepts('InterfaceObjectPage', page);
  assert.equal(typeof page.matchedCount, 'number');
  const {matchedCount, ...withoutCount} = page;
  assert.equal(check('InterfaceObjectPage')(withoutCount), false, 'the page without total is refused');
  assert.equal(check('InterfaceObjectPage')({...page, matchedCount: -1}), false);
});

test('screen: Explorer summary, Explorer and Fit interface of the map', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./explorer-map-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
