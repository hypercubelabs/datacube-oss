// Focal check: the bodies of Workshop, Quiver, Vertex and Map match the v1 contract (AppDraftRequest, AnalysisDraftRequest, the analysis queries).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {objectsQuery, objectsCardQuery, aggregateQuery, graphQuery, pathQuery, geoQuery, analysisBody, card, widgetReadBody, proposalBody, typedValue} from '../src/services/apps-bodies.js';
import {emptyDoc, addObjectTable, addFilter, addChart, addProperty, addActionButton, removeWidget, docBody, stateOf} from '../src/services/workshop-model.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const f = ajv.getSchema('datacube#/$defs/' + name); assert.ok(f(body), name + ' ' + JSON.stringify(f.errors)); };
const ref = {tenantId: 'installation', workspaceId: 'default', kind: 'object-type', id: 'pedidos', version: 'v2'};
const type = {id: 'pedidos', displayName: 'Pedidos', ref, identifier: 'pedido_id', properties: [{name: 'pedido_id', type: 'string'}, {name: 'cliente', type: 'string'}, {name: 'valor', type: 'decimal'}, {name: 'dia', type: 'date'}]};
const filters = [{property: 'cliente', operator: 'eq', value: 'Oficina Aurora'}, {property: 'valor', operator: 'gt', value: '10.5'}];

test('object queries', () => {
  valid('ObjectQuery', objectsQuery(type, {filters}));
  valid('AnalysisObjectsQuery', objectsCardQuery(type, {filters, limit: 500}));
  assert.equal(objectsQuery(type).orderBy[0].property, 'pedido_id');
});
test('aggregate: sum by client, time series, metric', () => {
  valid('AnalysisAggregateQuery', aggregateQuery(type, {measures: [{op: 'sum', property: 'valor'}], groupBy: ['cliente'], limit: 100}));
  valid('AnalysisAggregateQuery', aggregateQuery(type, {measures: [{op: 'count'}], timeSeries: {property: 'dia', interval: 'month'}, filters}));
  valid('AnalysisAggregateQuery', aggregateQuery(type, {}));
  assert.throws(() => aggregateQuery(type, {measures: [{op: 'sum', property: 'nope'}]}));
});
test('graph, path and geo', () => {
  valid('AnalysisGraphQuery', graphQuery({startObjectId: 'pedidos:P001', maxHops: 2, maxNodes: 50}));
  valid('AnalysisPathQuery', pathQuery({fromObjectId: 'pedidos:P001', toObjectId: 'pedidos:P002'}));
  valid('AnalysisGeoQuery', geoQuery(type, {latitude: 'lat', longitude: 'lon', grid: {columns: 10, rows: 10}}));
  assert.throws(() => graphQuery({}));
});
test('analysis draft with every card kind', () => {
  const cards = [card('c1', 'Soma', 'aggregate', aggregateQuery(type, {measures: [{op: 'sum', property: 'valor'}], groupBy: ['cliente']})), card('c2', 'Lista', 'objects', objectsCardQuery(type)), card('c3', 'Grafo', 'graph', graphQuery({startObjectId: 'pedidos:P001'}))];
  valid('AnalysisDraftRequest', analysisBody('teste-quiver', cards));
});
test('Workshop document: table, filter, chart, property, action button', () => {
  let doc = addObjectTable(emptyDoc('teste-workshop'), type);
  doc = addFilter(doc, type, 'cliente');
  doc = addChart(doc, type, 'cliente');
  doc = addProperty(doc, 'selected_pedidos', 'valor');
  doc = addActionButton(doc, {title: 'Ajustar', definition: {...ref, kind: 'action', id: 'ajustar', version: 'v1'}, selectionVariable: 'selected_pedidos', bindings: [{parameter: 'pedido', variable: 'selected_pedidos'}], input: {motivo: {type: 'string', value: 'x'}}});
  valid('AppDraftRequest', docBody(doc));
  assert.equal(doc.widgets.find(w => w.kind === 'object_table').filterBindings[0].variable, 'filter_cliente');
  valid('AppDraftRequest', docBody(removeWidget(doc, 'w2')));
  assert.equal(removeWidget(doc, 'w2').widgets.find(w => w.kind === 'object_table').filterBindings.length, 0);
});
test('widget read and proposal bodies carry the ephemeral state', () => {
  const doc = addFilter(addObjectTable(emptyDoc('t'), type), type, 'cliente');
  const state = stateOf(doc.variables, {selected_pedidos: 'pedidos:P001', filter_cliente: 'Oficina Aurora'});
  valid('AppWidgetReadRequest', widgetReadBody('draft', {state}));
  valid('WorkshopProposalRequest', proposalBody('draft', state));
  assert.deepEqual(typedValue('decimal', '12.50'), {type: 'decimal', value: '12.50'});
  assert.throws(() => typedValue('integer', 'abc'));
});
// Front ANL (DAT-270): pure rules of Quiver and Workshop.
test('ANL-02: the Graph mode links each card to the object types it reads', async () => {
  const {sourcesOf} = await import('../src/services/analysis-model.js');
  assert.deepEqual(sourcesOf(card('c1', 'Soma', 'aggregate', aggregateQuery(type, {measures: [{op: 'count'}]}))), ['pedidos']);
  assert.deepEqual(sourcesOf(card('c2', 'Grafo', 'graph', graphQuery({startObjectId: 'pedidos:P001'}))), ['pedidos']);
  assert.deepEqual(sourcesOf(card('c3', 'Caminho', 'path', pathQuery({fromObjectId: 'pedidos:P001', toObjectId: 'clientes:C9'}))), ['pedidos', 'clientes']);
  assert.deepEqual(sourcesOf({id: 'x', kind: 'graph', query: {startObjectId: 'semtipo'}}), []);
});
test('ANL-04: the draft history keeps the previous documents, at most 50, and Undo goes back one step', async () => {
  const {remember, undo, HISTORY_LIMIT} = await import('../src/services/analysis-model.js');
  const a = emptyDoc('a'), b = addObjectTable(a, type), c = removeWidget(b, 'w1');
  let history = remember(remember([], a), b);
  assert.deepEqual(history, [a, b]);
  const step = undo(history);
  assert.equal(step.doc, b); assert.deepEqual(step.history, [a]);
  assert.equal(undo([]), null);
  for (let n = 0; n < 60; n++) history = remember(history, c);
  assert.equal(history.length, HISTORY_LIMIT);
  valid('AppDraftRequest', docBody(step.doc));
});
test('ANL-01: Create dashboard makes a Workshop module with the Quiver dashboard widget of the published analysis', async () => {
  const {dashboardDoc, dashboardBody, analysisRef} = await import('../src/services/analysis-model.js');
  const application = {ref: {...ref, kind: 'app', id: 'a1', version: 'draft'}, kind: 'analysis', title: 'Atrasos', state: 'draft', revision: 3};
  const body = dashboardBody(dashboardDoc('Painel de atrasos', application));
  valid('AppDraftRequest', body);
  assert.deepEqual(body.widgets[0], {id: 'w1', title: 'Atrasos', kind: 'quiver_dashboard', analysis: {...ref, kind: 'app', id: 'a1', version: 'published'}});
  assert.deepEqual(body.pages[0].sections[0].widgets, ['w1']);
  assert.throws(() => dashboardDoc(' ', application)); assert.throws(() => analysisRef({}));
  valid('WorkshopWidgetPage', {kind: 'quiver_dashboard', widgetId: 'w1', analysis: {...ref, kind: 'app', id: 'a1', version: 'v2'}, title: 'Atrasos', cards: [card('c1', 'Soma', 'aggregate', aggregateQuery(type, {measures: [{op: 'count'}]}))]});
});
