// Focal check: the new object type body matches ObjectTypeRequest.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {typeRequest,wizardTypeRequest} from '../src/services/ontology-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = ajv.getSchema('datacube#/$defs/ObjectTypeRequest');
const dataset = {tenantId: 't', workspaceId: 'w', kind: 'dataset', id: '6e9d6391-6912-4a35-86c8-f08f04598af5', version: '1'};
const columns = [{name: 'pedido_id', type: 'integer', nullable: false}, {name: 'valor', type: 'decimal', nullable: false, precision: 18, scale: 2}, {name: 'cliente', type: 'string', nullable: true}];

test('publish metadata preserves the temporal definition and the non-numerical measure refusal contract',()=>{
  const timeSeries=[{name:'humidity',displayName:'Humidity',unit:'%',seriesIdProperty:'pedido_id',dataset:{...dataset,id:'observations'},seriesIdColumn:'unit_id',timestampColumn:'observed_at',valueColumn:'relative_humidity',valueType:{type:'decimal',precision:8,scale:3}}];
  const raw={ref:{...dataset,kind:'object-type',id:'unit'},identifierProperty:'pedido_id',properties:columns.map(column=>({column,owner:'source'})),relations:[],interfaces:[],timeSeries,projection:{source:{resource:dataset,snapshotId:'s1'},strategy:'materialized'}};
  const body=versionRequest(raw,{displayName:'Reserve'});
  assert.deepEqual(body.timeSeries,timeSeries);assert.ok(check(body),JSON.stringify(check.errors));
  assert.equal(check({...body,timeSeries:[{...timeSeries[0],valueType:{type:'string'}}]}),false);
});

test('versions and renaming preserve backing and link attributes by public contract', async()=>{
  const {addLinkRequest,renameLinkRequest}=await import('../src/services/ontology-bodies.js');
  const raw={ref:{...dataset,kind:'object-type',id:'exhibition'},identifierProperty:'pedido_id',properties:columns.map(column=>({column,owner:'source',source:null,expressionDigest:null})),interfaces:[],relations:[],projection:{source:{resource:dataset,snapshotId:'s1'},strategy:'materialized'}};
  const backing={kind:'dataset',dataset:{...dataset,id:'loans'},sourceColumn:'exhibition_id',targetColumn:'item_id',properties:[{name:'loan_start',type:'date',nullable:false}]};
  const relation={name:'items',targetType:{...dataset,kind:'object-type',id:'item'},cardinality:'many',onDelete:'unlink',backing};
  const body=addLinkRequest(raw,relation);
  assert.ok(check(body),JSON.stringify(check.errors));
  assert.deepEqual(body.relations[0].backing,backing);
  const updated=renameLinkRequest({...raw,relations:[relation]},'items',{displayName:'Items',inverseDisplayName:'Exhibitions'});
  assert.deepEqual(updated.relations[0].backing,backing);
  assert.ok(check(updated),JSON.stringify(check.errors));
  assert.equal(check({...body,relations:[{...relation,backing:{...backing,sourceColumn:undefined}}]}),false);
});
test('a type created from a table is a valid ObjectTypeRequest', () => {
  const body = typeRequest({typeId: ' pedido ', identifier: 'pedido_id', columns, dataset, strategy: 'virtual'});
  assert.ok(check(body), JSON.stringify(check.errors));
  assert.equal(body.typeId, 'pedido');
  assert.ok(check(typeRequest({typeId: 'pedido', identifier: 'pedido_id', columns, dataset, strategy: 'materialized'})));
  assert.equal(check({...body, projection: {strategy: 'virtual'}}), false, 'the projection needs the dataset');
});

test('wizard publishes free name, technical identity and title without turning display name into ID',()=>{
  const w={name:'North Warehouse · Reserva',apiName:'NorthWarehouse',plural:'North Warehouses',pk:'pedido_id',title:'cliente',cols:columns.map(c=>c.name),include:{valor:false}};
  const body=wizardTypeRequest(w,{dataset,columns});
  assert.ok(check(body),JSON.stringify(check.errors));
  assert.equal(body.typeId,'NorthWarehouse');assert.equal(body.displayName,w.name);assert.equal(body.titleProperty,'cliente');
  assert.deepEqual(body.properties.map(p=>p.column.name),['pedido_id','cliente']);
  const primaryTitle=wizardTypeRequest({...w,title:'pedido_id'},{dataset,columns});
  assert.equal(primaryTitle.titleProperty,'pedido_id','choosing the key as a title is an explicit choice');
  assert.ok(check(primaryTitle),JSON.stringify(check.errors));
  assert.equal(check({...body,typeId:w.name}),false);
});

test('rename display conserves API name of the connection and independent FK property',async()=>{
  const {addLinkRequest,renameLinkRequest}=await import('../src/services/ontology-bodies.js');
  const raw={ref:{...dataset,kind:'object-type',id:'item'},identifierProperty:'pedido_id',properties:columns.map(column=>({column,owner:'source',source:null,expressionDigest:null})),interfaces:[],relations:[],projection:{source:{resource:dataset,snapshotId:'s1'},strategy:'materialized'}};
  const relation={name:'warehouse',sourceProperty:'cliente',targetType:{...dataset,kind:'object-type',id:'warehouse'},cardinality:'one',onDelete:'unlink'};
  const body=addLinkRequest(raw,relation);assert.ok(check(body),JSON.stringify(check.errors));
  const renamed=renameLinkRequest({...raw,relations:[relation]},'warehouse',{displayName:'Stored at',inverseDisplayName:'Items'});
  assert.deepEqual([renamed.relations[0].name,renamed.relations[0].sourceProperty],['warehouse','cliente']);
  assert.ok(check(renamed),JSON.stringify(check.errors));
  assert.equal(check({...body,relations:[{...relation,sourceProperty:7}]}),false);
});
import {versionRequest, groupRequest} from '../src/services/ontology-bodies.js';
const groupCheck = ajv.getSchema('datacube#/$defs/ObjectTypeGroupRequest');

test('edit metadata and properties preserves all fonts and unique writeback',()=>{
  const secondary={...dataset,id:'source-two'},writeback={...dataset,id:'overlay'};
  const raw={ref:{...dataset,kind:'object-type',id:'item'},identifierProperty:'pedido_id',properties:columns.map(column=>({column,owner:'source',source:null,expressionDigest:null})),relations:[],interfaces:[],projection:{source:{resource:dataset,snapshotId:'s1'},sources:[{resource:dataset,snapshotId:'s1'},{resource:secondary,snapshotId:'s2'}],strategy:'materialized',writeback}};
  for(const body of [versionRequest(raw,{displayName:'Items'}),addPropertyRequest(raw,{name:'note',base:'String'})]){
    assert.ok(check(body),JSON.stringify(check.errors));
    assert.deepEqual(body.projection.sources,[dataset,secondary]);
    assert.deepEqual(body.projection.writeback,{dataset:writeback,mode:'latest-overlay'});
  }
  const bad=versionRequest(raw,{});bad.projection.writeback.mode='append';
  assert.equal(check(bad),false,'the semantic refusal contract that would lose the current overlay');
});
test('metadata of a new type is a valid ObjectTypeRequest and empty fields are left out', () => {
  const body = typeRequest({typeId: 'pedido', identifier: 'pedido_id', columns, dataset, strategy: 'materialized', pluralName: 'Pedidos', description: 'Pedidos de clientes', groups: ['vendas']});
  assert.ok(check(body), JSON.stringify(check.errors));
  assert.equal(body.pluralName, 'Pedidos');
  const bare = typeRequest({typeId: 'pedido', identifier: 'pedido_id', columns, dataset, strategy: 'materialized', pluralName: ' ', description: '', groups: []});
  assert.ok(check(bare) && !('pluralName' in bare) && !('groups' in bare));
  assert.equal(check({...body, icon: 'rocket'}), false, 'icon outside the list is refused');
  assert.equal(check({...body, color: 'red'}), false, 'color must be #RRGGBB');
  assert.ok(check({...body, icon: 'truck', color: '#12aBef'}));
});
test('a new version keeps the type and changes only the metadata', () => {
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'objectType', id: 'pedido', version: '1'};
  const raw = {ref, identifierProperty: 'pedido_id', properties: columns.map(column => ({column, owner: 'source', source: null, expressionDigest: null})), interfaces: [], relations: [], projection: {source: {resource: dataset, snapshotId: 's1'}, strategy: 'materialized', watermark: null}};
  const body = versionRequest(raw, {displayName: 'Pedido', description: 'Pedidos de clientes', groups: ['vendas'], icon: 'cube', color: '#6366F1'});
  assert.ok(check(body), JSON.stringify(check.errors));
  assert.deepEqual(body.projection.dataset, dataset);
  assert.equal(versionRequest({...raw, properties: [{...raw.properties[0], owner: 'derived'}]}, {}), null);
});
test('Capabilities: the User edits and Actions switches travel in the version and later edits keep them', async () => {
  const {metaOf, addPropertyRequest} = await import('../src/services/ontology-bodies.js');
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v2'};
  const raw = {ref, identifierProperty: 'pedido_id', properties: columns.map(column => ({column, owner: 'source', source: null, expressionDigest: null})), interfaces: [], relations: [], projection: {source: {resource: dataset, snapshotId: 's1'}, strategy: 'materialized', watermark: null}};
  const off = versionRequest(raw, {...metaOf(raw), editsEnabled: false});
  assert.ok(check(off), JSON.stringify(check.errors));
  assert.equal(off.editsEnabled, false);
  assert.equal('actionsEnabled' in off, false);
  const saved = {...raw, editsEnabled: false, actionsEnabled: true};
  const next = addPropertyRequest(saved, {name: 'nota', base: 'String'});
  assert.ok(check(next), JSON.stringify(check.errors));
  assert.deepEqual([next.editsEnabled, next.actionsEnabled], [false, true]);
  assert.equal(check({...off, editsEnabled: 'no'}), false);
});
test('a group request is a valid ObjectTypeGroupRequest', () => {
  assert.ok(groupCheck(groupRequest({name: ' Vendas ', description: ''})));
  assert.deepEqual(groupRequest({name: ' Vendas '}), {name: 'Vendas'});
  assert.equal(groupCheck({description: 'x'}), false);
});
import {addPropertyRequest, removePropertyRequest} from '../src/services/ontology-bodies.js';
test('adding or removing a property makes a valid operational version that keeps the rest', () => {
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'objectType', id: 'pedido', version: '1'};
  const raw = {ref, identifierProperty: 'pedido_id', displayName: 'Pedido', pluralName: 'Pedidos', description: 'd', icon: 'truck', color: '#12aBef', groups: ['vendas'], properties: columns.map(column => ({column, owner: 'source', source: null, expressionDigest: null})), interfaces: [], relations: [], projection: {source: {resource: dataset}, strategy: 'materialized'}};
  for (const base of ['String', 'Integer', 'Decimal', 'Boolean', 'Date', 'Timestamp']) {
    const body = addPropertyRequest(raw, {name: ' nota ', base});
    assert.ok(check(body), base + ' ' + JSON.stringify(check.errors));
    const added = body.properties.at(-1);
    assert.deepEqual([added.owner, added.column.name, added.column.nullable, added.derivation], ['operational', 'nota', true, null]);
  }
  const body = addPropertyRequest(raw, {name: 'nota', base: 'String'});
  assert.equal(body.properties.length, 4);
  assert.equal(body.displayName, 'Pedido');
  assert.deepEqual(body.groups, ['vendas']);
  const back = removePropertyRequest({...raw, properties: body.properties.map(p => ({...p, source: null}))}, 'nota');
  assert.ok(check(back), JSON.stringify(check.errors));
  assert.equal(back.properties.length, 3);
});

// DAT-248 (ONT-06 to ONT-15, ONT-11): Keys to the Properties, Capabilities and Data sources tab travel in the version and the following editions keep them.
test('Properties: visibility, editing by Action, search, mandatory and sensitivity go in the version and the default is out', async () => {
  const {editPropertyRequest, addPropertyRequest} = await import('../src/services/ontology-bodies.js');
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v3'};
  const raw = {ref, identifierProperty: 'pedido_id', properties: columns.map(column => ({column, owner: 'source', source: null, expressionDigest: null})), interfaces: [], relations: [], projection: {source: {resource: dataset, snapshotId: 's1'}, strategy: 'materialized', watermark: null}};
  const body = editPropertyRequest(raw, 'cliente', {displayName: 'Cliente', description: '', settings: {visibility: 'prominent', editable: false, searchable: false, required: true, sensitive: true}});
  assert.ok(check(body), JSON.stringify(check.errors));
  const cliente = body.properties.find(p => p.column.name === 'cliente');
  assert.deepEqual([cliente.visibility, cliente.editable, cliente.searchable, cliente.required, cliente.sensitive], ['prominent', false, false, true, true]);
  // The server pattern (normal, editable, searchable, optional, non-sensitive) does not travel.
  const back = editPropertyRequest({...raw, properties: body.properties}, 'cliente', {displayName: 'Cliente', description: '', settings: {visibility: 'normal', editable: true, searchable: true, required: false, sensitive: false}});
  assert.deepEqual(Object.keys(back.properties.find(p => p.column.name === 'cliente')).filter(k => ['visibility', 'editable', 'searchable', 'required', 'sensitive'].includes(k)), []);
  // Missing key keeps the current choice (control disabled on screen).
  const kept = editPropertyRequest({...raw, properties: body.properties}, 'cliente', {displayName: 'Cliente', description: '', settings: {visibility: undefined}});
  assert.equal(kept.properties.find(p => p.column.name === 'cliente').sensitive, true);
  const added = addPropertyRequest({...raw, properties: body.properties}, {name: 'nota', base: 'String'});
  assert.equal(added.properties.find(p => p.column.name === 'cliente').visibility, 'prominent');
  assert.equal(check({...body, properties: body.properties.map(p => p.column.name === 'cliente' ? {...p, visibility: 'secret'} : p)}), false);
});
test('Surrender: percentage in number and link in text; contract refuses link with currency', async () => {
  const {editPropertyRequest} = await import('../src/services/ontology-bodies.js');
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v3'};
  const raw = {ref, identifierProperty: 'pedido_id', properties: columns.map(column => ({column, owner: 'source'})), interfaces: [], relations: [], projection: {source: {resource: dataset, snapshotId: 's1'}, strategy: 'materialized', watermark: null}};
  const pct = editPropertyRequest(raw, 'valor', {displayName: 'Valor', description: '', valueFormatting: {kind: 'percent'}});
  const link = editPropertyRequest(raw, 'cliente', {displayName: 'Cliente', description: '', valueFormatting: {kind: 'link'}});
  assert.ok(check(pct), JSON.stringify(check.errors));
  assert.ok(check(link), JSON.stringify(check.errors));
  assert.equal(check({...link, properties: link.properties.map(p => p.column.name === 'cliente' ? {...p, valueFormatting: {kind: 'link', currencyCode: 'BRL'}} : p)}), false);
});
test('Capabilities and Data sources: search, views, series, map, latitude/longitude and manual synchronization travel and are maintained', async () => {
  const {metaOf, addPropertyRequest} = await import('../src/services/ontology-bodies.js');
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v2'};
  const raw = {ref, identifierProperty: 'pedido_id', properties: columns.map(column => ({column, owner: 'source'})), interfaces: [], relations: [], projection: {source: {resource: dataset, snapshotId: 's1'}, strategy: 'materialized', watermark: null}};
  const body = versionRequest(raw, {...metaOf(raw), searchEnabled: false, objectViewsEnabled: false, timeSeriesEnabled: false, geoEnabled: true, geoProperties: {latitude: 'valor', longitude: 'pedido_id'}, sourceSync: 'manual'});
  assert.ok(check(body), JSON.stringify(check.errors));
  assert.deepEqual([body.searchEnabled, body.objectViewsEnabled, body.timeSeriesEnabled, body.geoEnabled, body.sourceSync], [false, false, false, true, 'manual']);
  const next = addPropertyRequest({...raw, ...body, ref, projection: raw.projection}, {name: 'nota', base: 'String'});
  assert.deepEqual([next.searchEnabled, next.sourceSync, next.geoProperties.latitude], [false, 'manual', 'valor']);
  assert.equal(check({...body, sourceSync: 'hourly'}), false);
  assert.equal(check({...body, geoProperties: {latitude: 'valor'}}), false);
});
test('Base type: the operating property changes the column in the new version; the others stay as they are', async () => {
  const {editPropertyRequest, OPERATIONAL_TYPES} = await import('../src/services/ontology-bodies.js');
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v4'};
  const memo = {column: {name: 'memo', type: 'string', nullable: true}, owner: 'operational'};
  const raw = {ref, identifierProperty: 'pedido_id', properties: [...columns.map(column => ({column, owner: 'source'})), memo], interfaces: [], relations: [], projection: {source: {resource: dataset, snapshotId: 's1'}, strategy: 'materialized', watermark: null}};
  const body = editPropertyRequest(raw, 'memo', {displayName: 'Memo', description: '', valueFormatting: null, column: {name: 'memo', ...OPERATIONAL_TYPES.Decimal, nullable: true}});
  assert.ok(check(body), JSON.stringify(check.errors));
  assert.deepEqual(body.properties.find(p => p.column.name === 'memo').column, {name: 'memo', type: 'decimal', precision: 18, scale: 2, nullable: true});
  assert.deepEqual(body.properties.find(p => p.column.name === 'valor').column, columns[1]);
});

test('Source type base (ONT-04): Only the types that the column converts, and the version takes the new column with the font nullibility', async () => {
  const {editPropertyRequest, SOURCE_TYPES, sourceBaseTypes, linkKeyOf} = await import('../src/services/ontology-bodies.js');
  assert.deepEqual(sourceBaseTypes('integer'), ['String', 'Integer', 'Decimal', 'Double']);
  assert.deepEqual(sourceBaseTypes('timestamp'), ['String', 'Date', 'Timestamp']);
  assert.deepEqual(sourceBaseTypes('string'), ['String']);
  assert.deepEqual(sourceBaseTypes('boolean'), ['String', 'Boolean']);
  assert.deepEqual(sourceBaseTypes('struct'), []);
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v4'};
  const customer = {...ref, id: 'cliente'};
  const raw = {ref, identifierProperty: 'pedido_id', properties: columns.map(column => ({column, owner: 'source'})), interfaces: [], relations: [{name: 'cliente', targetType: customer, cardinality: 'one', onDelete: 'unlink'}], projection: {source: {resource: dataset, snapshotId: 's1'}, strategy: 'materialized', watermark: null}};
  assert.equal(linkKeyOf(raw, 'cliente'), true);
  assert.equal(linkKeyOf(raw, 'valor'), false);
  const body = editPropertyRequest(raw, 'valor', {displayName: 'Valor', description: '', valueFormatting: null, column: {name: 'valor', ...SOURCE_TYPES.String, nullable: false}});
  assert.ok(check(body), JSON.stringify(check.errors));
  assert.deepEqual(body.properties.find(p => p.column.name === 'valor').column, {name: 'valor', type: 'string', nullable: false});
  assert.equal(body.properties.find(p => p.column.name === 'valor').owner, 'source');
});

test('Primary key (ONT-05): Mark another property exchange identifierProperty and the title continues in the old key', async () => {
  const {editPropertyRequest} = await import('../src/services/ontology-bodies.js');
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v4'};
  const raw = {ref, identifierProperty: 'pedido_id', titleProperty: 'pedido_id', properties: columns.map(column => ({column, owner: 'source'})), interfaces: [], relations: [], projection: {source: {resource: dataset, snapshotId: 's1'}, strategy: 'materialized', watermark: null}};
  const body = editPropertyRequest(raw, 'cliente', {displayName: 'Cliente', description: '', primaryKey: true});
  assert.ok(check(body), JSON.stringify(check.errors));
  assert.equal(body.identifierProperty, 'cliente');
  assert.equal(body.titleProperty, 'pedido_id');
  // Without the mark, the key stays.
  assert.equal(editPropertyRequest(raw, 'cliente', {displayName: 'Cliente', description: ''}).identifierProperty, 'pedido_id');
});

test('change key or description does not invent title; omission preserves and uncheck clears explicit choice',async()=>{
  const {editPropertyRequest}=await import('../src/services/ontology-bodies.js');
  const raw={ref:{...dataset,kind:'object-type',id:'pedido',version:'v1'},identifierProperty:'pedido_id',properties:columns.map(column=>({column,owner:'source'})),interfaces:[],relations:[],projection:{source:{resource:dataset,snapshotId:'s1'},strategy:'materialized'}};
  const options={displayName:'Cliente',description:''};
  const changedKey=editPropertyRequest(raw,'cliente',{...options,primaryKey:true});
  assert.equal(changedKey.identifierProperty,'cliente');assert.equal(Object.hasOwn(changedKey,'titleProperty'),false);assert.ok(check(changedKey),JSON.stringify(check.errors));
  const chosen={...raw,titleProperty:'cliente'};
  assert.equal(editPropertyRequest(chosen,'cliente',options).titleProperty,'cliente','edit without title choice preserves title');
  const cleared=editPropertyRequest(chosen,'cliente',{...options,title:false});
  assert.equal(cleared.titleProperty,null);assert.ok(check(cleared),JSON.stringify(check.errors));
  assert.equal(editPropertyRequest(raw,'cliente',{...options,title:true}).titleProperty,'cliente');
});
