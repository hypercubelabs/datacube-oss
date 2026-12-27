// DAT-246: links between the screens of ontology (object address, unformated keys, Object Explorer pass to Quiver
// and Automate). Only pure modules or with the minimum loader/dom-stub.mjs browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {installDom} from './loader/dom-stub.mjs';
import {objectHref, objectKeyOf, objectIdFromParam} from '../src/services/object-links.js';
import {handoffFilters} from '../src/services/explorer-handoff.js';
import {setRealTypes, realDocument} from '../src/services/dx-real.js';
import {filterBody} from '../src/services/automate-bodies.js';
import {objectsCardQuery} from '../src/services/apps-bodies.js';

installDom();
const {isKeyProp, isMeasure} = await import('../src/services/dx-explore.js');

test('edit metadata keeps the title missing without changing the label of objects',async()=>{
  const {typeVersion}=await import('../src/services/ontology-api.js');
  const {typeToDx}=await import('../src/services/dx-real.js');
  const {objTitle}=await import('../src/services/dx-data.js');
  const {versionRequest}=await import('../src/services/ontology-bodies.js');
  const dataset={tenantId:'t',workspaceId:'w',kind:'dataset',id:'rows',version:'1'};
  const raw={ref:{...dataset,kind:'object-type',id:'item',version:'v1'},identifierProperty:'id',properties:[{column:{name:'id',type:'integer',nullable:false},owner:'source'},{column:{name:'name',type:'string',nullable:true},owner:'source'}],interfaces:[],relations:[],projection:{source:{resource:dataset,snapshotId:'s1'},strategy:'materialized'}};
  const mapped=typeToDx(typeVersion(raw));
  assert.equal(mapped.titleProperty,'');assert.ok(mapped.props.every(p=>!p.title));
  assert.equal(objTitle(mapped,{id:'001',name:'Display name'}),'Display name');
  assert.equal(Object.hasOwn(versionRequest(raw,{displayName:'Renamed',titleProperty:mapped.titleProperty}),'titleProperty'),false,'rename does not publish an inferred title');
  const chosen={...raw,titleProperty:'name'},explicit=typeToDx(typeVersion(chosen));
  assert.equal(explicit.props.find(p=>p.key==='name').title,true);
  assert.equal(versionRequest(chosen,{displayName:'Renamed',titleProperty:explicit.titleProperty}).titleProperty,'name');
});

test('the object address always uses the key, and the old full id keeps opening', () => {
  assert.equal(objectHref('PedidoInteg', '1009'), '#/object/PedidoInteg/1009');
  assert.equal(objectHref('ClienteInteg', 'ClienteInteg:8'), '#/object/ClienteInteg/8');
  assert.equal(objectKeyOf('ClienteInteg', 'ClienteInteg:8'), '8');
  // Key out of literal pattern: the server uses hash and the address saves the entire id.
  const hashed = 'ClienteInteg::' + 'a'.repeat(40);
  assert.equal(objectKeyOf('ClienteInteg', hashed), hashed);
  assert.equal(objectIdFromParam('ClienteInteg', hashed), hashed);
  assert.equal(objectIdFromParam('ClienteInteg', '8'), 'ClienteInteg:8');
  assert.equal(objectIdFromParam('ClienteInteg', 'ClienteInteg:8'), 'ClienteInteg:8');
  assert.equal(objectIdFromParam('ClienteInteg', 'São Paulo'), null);
});

const serverType = (id, properties, extra = {}) => ({id, ref: {tenantId: 'installation', workspaceId: 'default', kind: 'object-type', id, version: 'v1'}, identifier: properties[0][0], properties: properties.map(([name, type]) => ({name, type})), relations: [], ...extra});

test('primary key, title and link keys are not measured', () => {
  setRealTypes([
    serverType('PedidoInteg', [['pedido_id', 'integer'], ['cliente_id', 'integer'], ['valor', 'decimal'], ['status', 'string']], {relations: [{name: 'cliente', target: 'ClienteInteg', sourceProperty: 'cliente_id', cardinality: 'one'}]}),
    serverType('ClienteInteg', [['cliente_id', 'integer'], ['nome', 'string']]),
  ]);
  const types = realDocument().model.types, prop = (t, k) => types.find(x => x.id === t).props.find(p => p.key === k);
  assert.equal(isKeyProp(prop('PedidoInteg', 'pedido_id')), true);
  assert.equal(isKeyProp(prop('PedidoInteg', 'cliente_id')), true, 'link source key');
  assert.equal(isKeyProp(prop('ClienteInteg', 'cliente_id')), true, 'link destination key');
  assert.equal(isMeasure(prop('PedidoInteg', 'cliente_id')), false);
  assert.equal(isMeasure(prop('PedidoInteg', 'valor')), true);
  assert.equal(isMeasure(prop('PedidoInteg', 'status')), false);
});

test('the pass only takes the filters that the server accepts and tells what was left out', () => {
  const type = serverType('PedidoInteg', [['pedido_id', 'integer'], ['status', 'string'], ['valor', 'decimal'], ['entrega', 'date'], ['criado', 'timestamp'], ['pago', 'boolean']]);
  const st = {q: 'atraso', base: {ids: ['1'], label: ''}, filters: [
    {prop: 'status', op: 'is', value: 'Late'}, {prop: 'status', op: 'is not', value: 'Open'}, {prop: 'valor', op: '>', value: '10'},
    {prop: 'valor', op: 'between', value: '1|2'}, {prop: 'entrega', op: 'before', value: '2026-10-01'}, {prop: 'entrega', op: 'in month', value: '2026-10'},
    {prop: 'criado', op: 'after', value: '2026-10-01'}, {prop: 'criado', op: 'on', value: '2026-10-01'}, {prop: 'pago', op: 'is', value: 'true'}, {prop: 'status', op: 'contains', value: 'at'},
  ]};
  const auto = handoffFilters(type, st, {target: 'automate'});
  assert.deepEqual(auto.filters, [
    {property: 'status', operator: 'eq', value: 'Late'}, {property: 'valor', operator: 'gt', value: '10'}, {property: 'entrega', operator: 'lt', value: '2026-10-01'},
    {property: 'criado', operator: 'gt', value: '2026-10-01 00:00'}, {property: 'pago', operator: 'eq', value: 'true'}, {property: 'status', operator: 'contains', value: 'at'},
  ]);
  assert.equal(auto.left.length, 4);
  assert.equal(auto.search, 'atraso');
  assert.equal(auto.around, true);
  // The filters taken form valid bodies in both destinations.
  auto.filters.forEach((f, i) => filterBody(type, f, i + 1));
  const quiver = handoffFilters(type, st, {target: 'quiver', max: 1000});
  assert.equal(objectsCardQuery(type, {filters: quiver.filters}).filters.find(f => f.property === 'criado').value.value, '2026-10-01T00:00:00.000Z');
  // The Automate condition accepts up to 8 filters; the rest is listed.
  const many = handoffFilters(type, {filters: Array.from({length: 10}, (_, i) => ({prop: 'status', op: 'is', value: String(i)}))});
  assert.equal(many.filters.length, 8);
  assert.equal(many.left.length, 2);
});

test('use of type: dependents come from the lineage graph and automations of the Automate API', async () => {
  const {typeConsumers, typeAutomations} = await import('../src/services/type-usage.js');
  const node = (kind, id, name) => ({id: `${kind}:${id}`, kind, resourceId: id, workspaceId: 'default', name});
  const graph = {nodes: [node('type', 'PedidoInteg', 'Pedido Integ'), node('type', 'ClienteInteg', 'Cliente Integ'), node('app', 'a1', 'app_pedidos'), node('analysis', 'q1', 'analise'), node('automation', 'au1', 'auto'), node('action', 'mudar', 'mudar'), node('dataset', 'd1', 'pedidos'), {...node('function', 'f', 'f'), id: 'function:f@v1'}, node('function', 'f', 'f')],
    edges: [{from: 'dataset:d1', to: 'type:PedidoInteg', relation: 'dependency'}, {from: 'type:PedidoInteg', to: 'type:ClienteInteg', relation: 'relation'}, {from: 'type:PedidoInteg', to: 'app:a1', relation: 'dependency'}, {from: 'type:PedidoInteg', to: 'analysis:q1', relation: 'dependency'}, {from: 'type:PedidoInteg', to: 'automation:au1', relation: 'dependency'}, {from: 'type:PedidoInteg', to: 'action:mudar', relation: 'dependency'}, {from: 'type:PedidoInteg', to: 'function:f@v1', relation: 'dependency'}, {from: 'type:PedidoInteg', to: 'function:f', relation: 'dependency'}]};
  assert.deepEqual(typeConsumers(graph, 'PedidoInteg').map(n => n.kind), ['action', 'function', 'app', 'analysis', 'automation']);
  assert.deepEqual(typeConsumers(graph, 'ClienteInteg'), []);
  const auto = (id, typeId, extra = {}) => ({id, condition: {kind: 'objects', typeId, filters: []}, state: 'enabled', ...extra});
  const items = [auto('a', 'PedidoInteg', {state: 'paused'}), auto('b', 'ClienteInteg'), auto('c', 'PedidoInteg', {archived: true}), {id: 'd', condition: {kind: 'time', schedule: {cron: '0 9 * * *'}}}];
  assert.deepEqual(typeAutomations(items, 'PedidoInteg').map(a => [a.id, a.state]), [['a', 'paused']]);
});

test('type without the first projection is indexed, without number', () => {
  setRealTypes([
    serverType('Novo', [['id', 'string']], {objectCount: 0, projection: {dataset: 'd', watermark: null}}),
    serverType('Pronto', [['id', 'string']], {objectCount: 0, projection: {dataset: 'd', watermark: '2026-11-02T05:00:00Z'}}),
    serverType('Falhou', [['id', 'string']], {objectCount: 0, projection: {dataset: 'd', watermark: null, failure: {code: 'no_reader'}}}),
  ]);
  const byId = Object.fromEntries(realDocument().model.types.map(x => [x.id, x]));
  assert.equal(byId.Novo.indexing, true);
  assert.equal(byId.Novo.count, null);
  assert.equal(byId.Pronto.indexing, false);
  assert.equal(byId.Pronto.count, 0);
  assert.equal(byId.Falhou.indexing, false);
});

test('Lineage tab: one active per line, of the same graph, with direction filters, type and period', async () => {
  const {lineageRows, rootOf} = await import('../src/services/lineage-assets.js');
  const node = (kind, id, name, extra = {}) => ({id: `${kind}:${id}`, kind, resourceId: id, workspaceId: 'default', name, ...extra});
  const graph = {nodes: [node('source', 's1', 'pedidos'), node('dataset', 'd', 'w.default.pedidos'), node('type', 'P', 'Pedido'), node('app', 'a', 'app_pedidos'), node('query', 'q', 'antiga', {lastActivityAt: '2020-01-01T00:00:00Z'}), node('dashboard', 'b', 'painel'), node('type', 'C', 'Cliente')],
    edges: [{from: 'source:s1', to: 'dataset:d', relation: 'dependency'}, {from: 'dataset:d', to: 'type:P', relation: 'dependency'}, {from: 'type:P', to: 'app:a', relation: 'dependency'}, {from: 'dataset:d', to: 'query:q', relation: 'activity'}, {from: 'query:q', to: 'dashboard:b', relation: 'dependency'}, {from: 'type:P', to: 'type:C', relation: 'relation'}]};
  const now = Date.parse('2026-11-02T00:00:00Z'), rows = opts => lineageRows(graph, {kind: 'dataset', id: 'd', ...opts}, now).rows.map(r => `${r.direction}:${r.node.kind}:${r.node.name}`);
  assert.equal(rootOf(graph, 'table', 'd'), 'dataset:d');
  assert.deepEqual(rows({period: 'all'}), ['upstream:source:pedidos', 'downstream:type:Pedido', 'downstream:query:antiga', 'downstream:app:app_pedidos', 'downstream:dashboard:painel']);
  assert.ok(!rows({period: 'year'}).includes('downstream:query:antiga'), 'Ancient activity is out of the period');
  assert.deepEqual(rows({direction: 'upstream', period: 'all'}), ['upstream:source:pedidos']);
  assert.deepEqual(rows({type: 'dashboard', period: 'all'}), ['downstream:dashboard:painel']);
  assert.equal(lineageRows(graph, {kind: 'dataset', id: 'outro'}).found, false);
  // Job Lineage Section (E6-10): Only tables connected directly to the job, as the graph draws, at any date.
  const jobGraph = {nodes: [node('dataset', 'in', 'c.s.entrada', {lastActivityAt: '2020-01-01T00:00:00Z'}), node('job', 'j', 'carga'), node('dataset', 'out', 'c.s.saida'), node('job', 'k', 'outra'), node('dataset', 'far', 'c.s.longe')],
    edges: [{from: 'dataset:in', to: 'job:j', relation: 'activity'}, {from: 'job:j', to: 'dataset:out', relation: 'activity'}, {from: 'dataset:out', to: 'job:k', relation: 'activity'}, {from: 'job:k', to: 'dataset:far', relation: 'activity'}]};
  const job = opts => lineageRows(jobGraph, {kind: 'job', id: 'j', ...opts}, now).rows.filter(r => r.node.kind === 'dataset').map(r => `${r.direction}:${r.node.name}`);
  assert.deepEqual(job({period: 'all', levels: 1}), ['upstream:c.s.entrada', 'downstream:c.s.saida']);
  assert.ok(job({period: 'all'}).includes('downstream:c.s.longe'), 'without step limit, the list follows the whole graph');
});

test('Top search: object by title, type by display name and dashboard without "app"', async () => {
  const {rowOf, labelOntologyRows, descriptionOf} = await import('../src/services/search-api.js');
  const ref = (kind, id) => ({tenantId: 'installation', workspaceId: 'default', kind, id, version: 'r1'});
  const item = (kind, resourceKind, id, title, snippet, extra = {}) => ({resource: ref(resourceKind, id), title, snippet, kind, name: title, path: null, ...extra});
  assert.equal(descriptionOf(item('dashboard', 'app', 'a1', 'painel', 'app internal')), 'Dashboard');
  assert.equal(descriptionOf(item('table', 'table', 'w.d.t', 't', 'table')), 'Table');
  assert.equal(descriptionOf(item('schema', 'schema', 'w.d', 'd', 'Esquema dos pedidos')), 'Esquema dos pedidos', 'real description stays');
  const rows = [item('object', 'object', 'PedidoInteg:1001', 'PedidoInteg 1001', 'object PedidoInteg'), item('object', 'object', 'PedidoInteg:1002', 'PedidoInteg 1002', 'object PedidoInteg'), item('object-type', 'object-type', 'PedidoInteg', 'PedidoInteg', 'object-type'), item('object', 'object', 'Oculto:1', 'Oculto 1', 'object Oculto')].map(rowOf);
  const type = {id: 'PedidoInteg', displayName: 'Pedido Integ', identifier: 'pedido_id', titleProperty: 'cliente', properties: [{name: 'pedido_id', type: 'integer'}, {name: 'cliente', type: 'string'}]};
  const api = {
    async type(id) { if (id !== 'PedidoInteg') throw Object.assign(new Error('not found'), {status: 404}); return type; },
    async object(id) { if (id === 'PedidoInteg:1002') throw Object.assign(new Error('forbidden'), {status: 403}); return {properties: {pedido_id: 1001, cliente: 'Mercado Sol'}}; },
  };
  await labelOntologyRows(rows, undefined, api);
  assert.deepEqual(rows.map(r => [r.name, r.description]), [['Mercado Sol', 'Pedido Integ'], ['1002', 'Pedido Integ'], ['Pedido Integ', 'Object type'], ['Oculto 1', 'Object']]);
  assert.equal(rows[0].href, '#/object/PedidoInteg/1001');
});

test('Quiver: Editing a card keeps all filters saved, and changing the type loose only those that do not exist in it', async () => {
  const {filterVals, filterFields, filtersOf} = await import('../src/services/quiver-filters.js');
  const options = {operators: [['eq', 'is']], max: 8, text: {on: 'on', and: 'and', none: 'none', operator: 'op', value: 'value'}};
  const saved = [{property: 'status', operator: 'eq', value: {type: 'string', value: 'atrasado'}}, {property: 'total', operator: 'gt', value: {type: 'decimal', value: '10.5'}}];
  const type = names => ({properties: names.map(name => ({name, type: 'string'}))});
  const v = filterVals({filters: saved});
  const keys = () => filterFields(v, type(['status', 'total', 'cidade']), options).map(f => f.key);
  assert.deepEqual(keys(), ['fprop0', 'fop0', 'fval0', 'fprop1', 'fop1', 'fval1', 'fprop2']);
  assert.deepEqual(filtersOf(v), [{property: 'status', operator: 'eq', value: 'atrasado'}, {property: 'total', operator: 'gt', value: '10.5'}]);
  Object.assign(v, {fprop2: 'cidade'}); keys(); v.fval2 = 'Santos';
  assert.equal(filtersOf(v).length, 3, 'the empty end line adds a filter');
  v.fprop0 = '';
  assert.deepEqual(keys(), ['fprop1', 'fop1', 'fval1', 'fprop2', 'fop2', 'fval2', 'fprop3'], 'Take the first one off don\'t touch the others');
  assert.ok(!filterFields(v, type(['status', 'total', 'cidade']), {...options, max: 2}).some(f => f.key === 'fprop3'), 'no new line at server border');
  filterFields(v, type(['cidade']), options);
  assert.deepEqual(filtersOf(v), [{property: 'cidade', operator: 'eq', value: 'Santos'}]);
});

test('decimal table appears with the houses she guards; common number follows as was', async () => {
  const {fmtVal} = await import('../src/pages/object-widgets.js');
  const total = {key: 'total', type: 'Decimal', column: {name: 'total', type: 'decimal', precision: 18, scale: 2}};
  assert.deepEqual(['999.90', '310.00', '-1234.50', '12345678901234567890.10'].map(v => fmtVal(total, v)), ['999.90', '310.00', '-1,234.50', '12,345,678,901,234,567,890.10']);
  assert.equal(fmtVal({key: 'peso', type: 'Double', column: {name: 'peso', type: 'double'}}, 1.5), '1.5');
});

const pedidos = {id: 'Pedidos', displayName: 'Pedidos', identifier: 'pedido_id', relations: [{name: 'cliente_id'}], properties: [
  {name: 'pedido_id', type: 'integer', owner: 'source', column: {name: 'pedido_id', type: 'integer', nullable: false}},
  {name: 'cliente_id', type: 'string', owner: 'source', column: {name: 'cliente_id', type: 'string', nullable: true}},
  {name: 'status', type: 'string', owner: 'source', displayName: 'Status', column: {name: 'status', type: 'string', nullable: true}},
  {name: 'target', type: 'string', owner: 'operational', column: {name: 'target', type: 'string', nullable: false}},
  {name: 'atraso', type: 'integer', owner: 'derived', column: {name: 'atraso', type: 'integer', nullable: true}}]};
test('type wizard: create, edit and delete only with what an Action can write, and edit is born with the current value', async () => {
  const {starterActions} = await import('../src/services/action-rules.js');
  const [create, edit, remove] = starterActions(pedidos);
  assert.deepEqual([create, edit, remove].map(a => a.actionId), ['create-Pedidos', 'edit-Pedidos', 'delete-Pedidos']);
  assert.deepEqual(create.rules[0].properties, {target: {parameter: 'target_2'}, cliente_id: {parameter: 'cliente_id'}, status: {parameter: 'status'}});
  assert.deepEqual(create.rules[0].primaryKey, {parameter: 'pedido_id'});
  // The key, link column and calculated property are out of editing.
  assert.deepEqual(edit.rules[0].properties, {target: {parameter: 'target_2'}, status: {parameter: 'status'}});
  assert.deepEqual(edit.parameters.find(p => p.name === 'status').default, {parameter: 'target', property: 'status'});
  for (const p of [...create.parameters, ...edit.parameters]) if (p.kind === 'value') assert.equal(p.name, p.column.name);
  assert.deepEqual(remove.rules, [{kind: 'deleteObject', target: 'target'}]);
  // Wide type fits the limit of 50 parameters of the definition.
  const wide = {...pedidos, relations: [], properties: [pedidos.properties[0], ...Array.from({length: 80}, (_, i) => ({name: 'c' + i, type: 'string', owner: 'source', column: {name: 'c' + i, type: 'string', nullable: true}}))]};
  for (const action of starterActions(wide)) assert.ok(action.parameters.length <= 50);
});
test('Set property first offers the parameter of the same type; the object only enters text, said as identifier', async () => {
  const {parametersFor} = await import('../src/services/action-rules.js');
  const params = [{name: 'pedido', displayName: 'Pedido', kind: 'object', typeId: 'Pedidos'}, {name: 'novo', kind: 'value', column: {name: 'novo', type: 'string'}}, {name: 'data', kind: 'value', column: {name: 'data', type: 'date'}}];
  assert.deepEqual(parametersFor(params, {type: 'string'}).map(([name]) => name), ['novo', 'pedido']);
  assert.match(parametersFor(params, {type: 'string'})[1][1], /object ID/);
  assert.deepEqual(parametersFor(params, {type: 'date'}).map(([name]) => name), ['data']);
  assert.deepEqual(parametersFor(params, {type: 'integer'}), []);
});
test('search: objects with the same title say the type and key', async () => {
  const {labelOntologyRows} = await import('../src/services/search-api.js');
  const rows = ['Pedidos:1523', 'Clientes:7'].map(id => ({kindName: 'object', resourceId: id, name: id}));
  await labelOntologyRows(rows, undefined, {type: async id => ({id, displayName: id, titleProperty: 'nome', identifier: 'id', properties: [{name: 'nome', type: 'string'}]}), object: async () => ({properties: {nome: 'Padaria Aurora'}})});
  assert.deepEqual(rows.map(r => [r.name, r.subtitle]), [['Padaria Aurora', 'Pedidos · 1523'], ['Padaria Aurora', 'Clientes · 7']]);
});
