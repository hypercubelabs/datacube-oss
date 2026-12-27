// Metric view editor (DAT-248, R6A): what the screen sends matches with the v1 contract (MetricViewRequest), the routes lead Idempotency-Key
// and If-Match, Save save save saves and publishes, the trash and Restore go to the server and the refusal shows the reason for the server.
// Nothing is saved in the browser; Catalog lists schema metric views from the same source; editor draws "local" text without text.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const fn = ajv.getSchema('datacube#/$defs/' + name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };

await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/catalog'});
const writes = [];
globalThis.localStorage = {getItem: () => null, setItem: (key) => { writes.push(key); }, removeItem: () => {}};
const {metricViewExamples} = await import('../../contracts/src/metric-views.mjs');
const {metricViews, METRIC_VIEW_NAME} = await import('../src/services/metric-views.js');
const {catalogApi} = await import('../src/services/catalog-api.js');
const {sessionInfo} = await import('../src/core/session-info.js');
const {pageMetricView} = await import('../src/pages/metric-view.js');
const {metricViewCreateOverlay} = await import('../src/overlays/metric-view-create.js');

const yaml = 'version: 1.1\nsource: mv.data.orders\nfields:\n  - name: region\n    expr: region\nmeasures:\n  - name: total\n    expr: SUM(amount)\n';
const view = (extra = {}) => ({...structuredClone(metricViewExamples.MetricView), ref: {...metricViewExamples.MetricView.ref, id: 'metric_abc'}, name: 'mv.data.orders_metrics', yaml, ownerSubjectId: 'ana', ...extra});
let calls = [], answer = () => view();
globalThis.fetch = async (path, init = {}) => {
  if (path === '/auth/state') return {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
  const call = {path, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, key: init.headers?.['Idempotency-Key'] ?? null, etag: init.headers?.['If-Match'] ?? null};
  calls.push(call);
  const out = answer(call);
  const status = out?.status ?? 200;
  return {ok: status < 400, status, json: async () => out?.body ?? out, headers: {get: name => name.toLowerCase() === 'etag' && out?.revision ? `"${out.revision}"` : null}};
};
await (await import('../src/real/auth.js')).initializeAuth();
sessionInfo.set({email: 'ana@example.invalid', principal: {workspaceId: 'workspace-a', subjectId: 'ana', tenantId: 'tenant-a', groups: []}});

const {formatMetricValue}=await import('../src/services/metric-display-format.js');
test('monetario format saves decimal cents above the exact limit of Number',()=>{
 const cell={type:'decimal',value:'9007199254740993.125'},before=structuredClone(cell);
 assert.equal(formatMetricValue(cell,{type:'currency',currency_code:'USD',decimal_places:{type:'exact',places:2}}),'$9,007,199,254,740,993.13');
 assert.equal(formatMetricValue({type:'decimal',value:'0.125'},{type:'percentage',decimal_places:{type:'exact',places:2}}),'12.50%');
 assert.equal(formatMetricValue({type:'decimal',value:'1234.56'},{type:'byte',decimal_places:{type:'all'}}),'1.205625 KB');
 assert.deepEqual(cell,before,'the typed value received from the server is not rewritten');
});
test('Invalid format keeps raw value and timeless date does not change day by spindle',()=>{
 const cell={type:'decimal',value:'9007199254740993.125'};
 assert.equal(formatMetricValue({type:'double',value:5e-324},{type:'number',decimal_places:{type:'all'}}),'5e-324');
 for(const format of [{type:'currency',currency_code:'<bad>'},{type:'number',decimal_places:{type:'exact',places:11}},{type:'number',decimal_places:{type:'unknown'}},{type:'unknown'}])assert.equal(formatMetricValue(cell,format),cell.value);
 assert.equal(formatMetricValue({type:'date',value:'2024-01-01'},{type:'date',date_format:'year_month_day',leading_zeros:true},{timezone:'America/Los_Angeles'}),'2024-01-01');
 assert.equal(formatMetricValue({type:'timestamp',value:'2024-01-01T01:00:00Z',timezone:'America/Los_Angeles'},{type:'date',date_format:'year_month_day',leading_zeros:true}),'2023-12-31');
});

test('examples of the contract and name rule', () => {
  valid('MetricView', view());
  valid('MetricViewRequest', {metricId: 'metric_abc', name: 'mv.data.orders_metrics', yaml});
  for (const bad of ['', 'Bad Name', 'Orders', 'a.b', 'x'.repeat(64)]) assert.ok(!METRIC_VIEW_NAME.test(bad), bad);
  assert.ok(METRIC_VIEW_NAME.test('orders_metrics'));
});

test('Save saves YAML and publishes with If-Match; Trash and Restore go to the server', async () => {
  calls = [];
  answer = call => call.path.endsWith('/publish') ? view({revision: 2, publishedVersion: 1, state: 'published'}) : view();
  const created = await metricViews.create({name: 'orders_metrics', catalog: 'mv', schema: 'data', yaml}, {metricId: 'metric_abc'});
  assert.deepEqual(calls.map(c => [c.method, c.path, c.etag, typeof c.key]), [['POST', '/v1/metric-views', null, 'string'], ['POST', '/v1/metric-views/metric_abc/publish', '"1"', 'string']]);
  valid('MetricViewRequest', calls[0].body);
  assert.deepEqual(calls[0].body, {metricId: 'metric_abc', name: 'mv.data.orders_metrics', yaml});
  assert.deepEqual([created.id, created.fullName, created.name, created.catalog, created.schema, created.state, created.etag, created.canEdit], ['metric_abc', 'mv.data.orders_metrics', 'orders_metrics', 'mv', 'data', 'published', '"2"', true]);
  assert.deepEqual(created.config, {name: 'orders_metrics', catalog: 'mv', schema: 'data', yaml});

  calls = [];
  answer = call => call.method === 'PUT' ? view({revision: 3}) : view({revision: 4, publishedVersion: 2, state: 'published'});
  const saved = await metricViews.save('metric_abc', {value: {...created.config, yaml: yaml.replace('SUM', 'MAX')}, etag: '"2"'});
  assert.deepEqual(calls.map(c => [c.method, c.path, c.etag]), [['PUT', '/v1/metric-views/metric_abc', '"2"'], ['POST', '/v1/metric-views/metric_abc/publish', '"3"']]);
  valid('MetricViewRequest', calls[0].body);
  assert.equal(saved.revision, 4);

  calls = [];
  answer = () => view({revision: 5, state: 'retired'});
  const trashed = await metricViews.remove('metric_abc', {etag: '"4"'});
  assert.deepEqual([calls[0].method, calls[0].path, calls[0].etag, typeof calls[0].key], ['DELETE', '/v1/metric-views/metric_abc', '"4"', 'string']);
  assert.deepEqual([trashed.canEdit, trashed.canRestore, !!trashed.deletedAt], [false, true, true]);
  answer = () => view({revision: 6, state: 'published', publishedVersion: 2});
  const restored = await metricViews.restore('metric_abc', {etag: '"5"'});
  assert.deepEqual([calls[1].method, calls[1].path, calls[1].etag], ['POST', '/v1/metric-views/metric_abc/restore', '"5"']);
  assert.equal(restored.deletedAt, null);
  // Another person is owner: the screen does not offer editing (the server also refuses).
  answer = () => view({ownerSubjectId: 'bob'});
  assert.equal((await metricViews.get('metric_abc')).canEdit, false);
  assert.deepEqual(writes, [], 'nothing goes to browser storage');
});

test('the server refusal arrives with the reason; refused publication does not lose the recording', async () => {
  answer = () => ({status: 422, body: {type: 'https://datacube.example.invalid/problems/capability_unsupported', title: 'x', status: 422, code: 'capability_unsupported', requestId: 'r', retryable: false, details: [{field: 'body.yaml.materialization', reason: 'unsupported'}], errorClass: 'unsupported_statement', message: 'The Datacube engine does not materialize metric views: queries always read the source tables.'}});
  await assert.rejects(metricViews.save('metric_abc', {value: {name: 'orders_metrics', catalog: 'mv', schema: 'data', yaml: yaml + 'materialization:\n  mode: relaxed\n'}, etag: '"2"'}), /does not materialize metric views/);
  answer = call => call.path.endsWith('/publish') ? {status: 404, body: {type: 'https://datacube.example.invalid/problems/not_found', title: 'x', status: 404, code: 'not_found', requestId: 'r', retryable: false, details: [], errorClass: 'catalog', message: 'The source table, a joined table or a column used in an expression does not exist or you cannot read it.'}} : view();
  const draft = await metricViews.create({name: 'orders_metrics', catalog: 'mv', schema: 'data', yaml}, {metricId: 'metric_abc'});
  assert.equal(draft.state, 'draft');
  assert.match(draft.publishError, /does not exist or you cannot read it/);
  calls = [];
  await assert.rejects(metricViews.create({name: 'Orders Metrics', catalog: 'mv', schema: 'data', yaml}), /lowercase/);
  await assert.rejects(metricViews.create({name: 'orders', catalog: 'mv', schema: 'data', yaml: 'version: 1.1\n'}), /source table/);
  assert.deepEqual(calls, [], 'invalid name or YAML does not leave the screen');
});

test('Catalog lists schema metric views from the same source; list and trash page on the server', async () => {
  calls = [];
  answer = call => call.path.startsWith('/v1/metric-views') ? {items: [view(), view({ref: {...view().ref, id: 'metric_other'}, name: 'mv.other.x'})], nextCursor: null} : call.path.includes('/tables') ? {items: [], nextCursor: null} : {items: [], nextCursor: null};
  const rows = await catalogApi.listChildren('mv.data');
  const metric = rows.filter(row => row.type === 'Metric view');
  assert.deepEqual(metric.map(row => [row.id, row.name, row.fullName]), [['metric_abc', 'orders_metrics', 'mv.data.orders_metrics']]);
  assert.equal(metric[0].config, undefined);
  assert.ok(calls.some(c => c.path === '/v1/metric-views?limit=100'));
  calls = [];
  await metricViews.list({trash: true});
  assert.equal(calls[0].path, '/v1/metric-views?limit=100&trashed=true');
});

test('Initial YAML: columns of the Fields source table and the COUNT(*) measure; names that the engine solves', () => {
  const text = metricViews.defaults('mv.data.orders', [{name: 'id'}, {name: 'Region Name'}, {name: 'amount'}]);
  const value = metricViews.validate(text);
  assert.equal(value.version, '1.1');
  assert.equal(value.source, 'mv.data.orders');
  assert.deepEqual(value.fields, [{name: 'id', expr: 'source.id'}, {name: 'region_name', expr: 'source."Region Name"'}, {name: 'amount', expr: 'source.amount'}]);
  assert.deepEqual(value.measures, [{name: 'count', expr: 'COUNT(*)'}]);
  const added = metricViews.inspect(metricViews.edit(metricViews.edit(text, {kind: 'measures', op: 'add'}), {kind: 'measures', op: 'add'}));
  assert.deepEqual(added.measures.map(m => m.name), ['count', 'new_measure', 'new_measure_2']);
  assert.throws(() => metricViews.validate(metricViews.defaults('', [])), /source table/);
});

test('clear comment or label removes optional key and server accepts save', async () => {
  const {parseMetricViewYaml}=await import('../../platform/queries/src/metric-yaml.ts');
  for(const kind of ['fields','measures'])for(const key of ['comment','display_name'])for(const value of ['','   ']){
    const filled=metricViews.edit(yaml,{kind,index:0,key,value:'Before'});
    const cleared=metricViews.edit(filled,{kind,index:0,key,value});
    assert.ok(!Object.hasOwn(metricViews.inspect(cleared)[kind][0],key));
    assert.doesNotThrow(()=>parseMetricViewYaml(cleared));
  }
  const cleared=metricViews.edit(yaml+'comment: Before\n',{kind:'definition',key:'comment',value:'   '});
  assert.equal(parseMetricViewYaml(cleared).comment,null);
});

test('Save, Create, Trash or Restore\'s late response preserves another route and its draft', () => {
  const code=String.raw`
    import assert from 'node:assert/strict';
    import {register} from 'node:module';
    register('data:text/javascript,'+encodeURIComponent('export async function load(url,context,next){if(url.endsWith("/src/shell/render.js"))return {format:"module",source:"export function render(){} export function renderOverlay(){}",shortCircuit:true};return next(url,context);}'),import.meta.url);
    (await import('./scripts/loader/dom-stub.mjs')).installDom({hash:'#/catalog?metric=metric_a'});
    const {S}=await import('./src/core/store.js');
    const {metricViews}=await import('./src/services/metric-views.js');
    const {activityApi}=await import('./src/services/activity-api.js');activityApi.record=()=>{};
    const {MV,MVS}=await import('./src/actions/metric-view.js');
    const yaml='version: 1.1\nsource: mv.data.orders\nmeasures:\n  - name: count\n    expr: COUNT(*)\n';
    for(const action of ['save','create','trash','restore'])for(const navigation of ['other-view','leave']){
      const pending=Promise.withResolvers();let calls=0;
      const method={save:'save',create:'create',trash:'remove',restore:'restore'}[action];
      metricViews[method]=()=>{calls++;return pending.promise;};
      const u={id:'metric_a',metricId:'metric_a',isNew:action==='create',status:'ready',etag:'"1"',dirty:action==='save'||action==='create',draft:{name:'orders',catalog:'mv',schema:'data',yaml},resource:{canEdit:true},dialog:{kind:action}};
      S.ui.route='catalog';S.ui.params={metric:'metric_a'};S.ui.metricView=u;location.hash='#/catalog?metric=metric_a';
      const work=action==='save'||action==='create'?MV.mvSave():MVS.mvConfirm();
      assert.equal(calls,1,action+' must start the request');
      const next={id:'metric_b',status:'ready',dirty:true,draft:{yaml:'unsaved draft B'}};
      if(navigation==='other-view'){S.ui.metricView=next;S.ui.params={metric:'metric_b'};location.hash='#/catalog?metric=metric_b';}
      else{S.ui.route='home';S.ui.params={};location.hash='#/home';}
      const destination=location.hash;
      pending.resolve({id:'metric_a',config:u.draft,revision:2,etag:'"2"',deletedAt:action==='trash'?'2026-11-02T00:00:00Z':null});
      await work;
      assert.equal(location.hash,destination,action+' cannot change the current route');
      if(navigation==='other-view'){assert.equal(S.ui.metricView,next);assert.equal(next.draft.yaml,'unsaved draft B');assert.equal(next.dirty,true);}
    }
    process.exit(0);
  `;
  const result=spawnSync(process.execPath,['--import',new URL('./loader/register.mjs',import.meta.url).href,'--input-type=module','-e',code],{cwd:fileURLToPath(new URL('../',import.meta.url)),encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});

test('editor and dialogue: catalog texts, draft preview, Restore dump, no "local"', () => {
  const resource = {id: 'metric_abc', fullName: 'mv.data.orders_metrics', canEdit: true, canRestore: false, owner: 'ana@example.invalid', deletedAt: null, config: {name: 'orders_metrics', catalog: 'mv', schema: 'data', yaml}};
  const state = {status: 'ready', id: 'metric_abc', mode: 'ui', panel: 'settings', resource, draft: structuredClone(resource.config), definition: metricViews.inspect(yaml), dirty: false, selected: {kind: 'measures', index: 0}, savedViews: [{id: 'metric_abc', fullName: 'mv.data.orders_metrics'}, {id: 'metric_old', fullName: 'mv.data.old', deletedAt: '2026-11-02T00:00:00Z'}]};
  let html = pageMetricView(state);
  assert.match(html, /data-a="mvPreview" >Preview<\/button>/);
  assert.match(html, /data-a="mvSave" disabled/);
  assert.match(html, /href="#\/catalog\?metric=metric_old&trash=1"/);
  assert.match(html, /Owner: ana@example\.invalid/);
  assert.doesNotMatch(html, /[Ll]ocal/);
  html = pageMetricView({...state, dirty: true});
  assert.doesNotMatch(html, /data-a="mvSave" disabled/);
  html = pageMetricView({...state, resource: {...resource, canEdit: false, canRestore: true, deletedAt: '2026-11-02T00:00:00Z'}});
  assert.match(html, /data-a="mvRestore"/);
  assert.match(html, /data-a="mvTrash" disabled/);
  assert.match(html, /in Trash/);
  html = pageMetricView({...state, dialog: {kind: 'trash'}});
  assert.match(html, /Move to Trash/);
  const dialog = metricViewCreateOverlay({draft: {name: '', catalog: 'mv', schema: ''}, namespaces: {catalogs: ['mv'], schemas: {mv: ['data']}}, list: 'schema', query: ''});
  assert.match(dialog, /Create metric view/);
  assert.match(dialog, /data-a="mvcPick" data-name="schema" data-value="data"/);
});

test('the old local storage has left the screens and services', () => {
  const source = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8').replace(/^\/\/.*$/gm, '');
  for (const file of ['services/metric-views.js', 'actions/metric-view.js', 'pages/metric-view.js']) assert.doesNotMatch(source(file), /metricViewsLocal|store\.(get|update)|localStorage|catalogRows/, file);
  for (const file of ['services/catalog.js', 'services/shared-read.js', 'services/ingestion-access.js', 'services/genie-sources.js', 'services/home.js', 'services/catalog-api.js', 'actions/catalog.js']) assert.doesNotMatch(source(file), /metricViewsLocal/, file);
});

// Privacy and integrity: result linked to run and decimal without going through Number.
test('pre-send YAML unsaved, check the result run and preserve the decimal',async()=>{
 const receipt={ref:{tenantId:'tenant-a',workspaceId:'workspace-a',kind:'run',id:'preview_run',version:'1'},state:'succeeded'};
 const page={run:receipt.ref,schema:{columns:[{name:'total',type:'decimal'}]},rows:[[{type:'decimal',value:'9007199254740993.01'}]]};
 calls=[];answer=call=>call.method==='POST'?receipt:page;
 const draft=yaml.replace('SUM(amount)','SUM(amount) * 2');
 const started=await metricViews.startPreview({metricId:'metric_abc',yaml:draft,etag:'"2"',computePoolId:'warehouse'});
 valid('MetricViewPreviewRequest',calls[0].body);
 assert.deepEqual([calls[0].path,calls[0].etag,calls[0].body.yaml],['/v1/metric-views:preview','"2"',draft]);
 const result=await metricViews.waitPreview(started);assert.equal(result.rows[0][0].value,'9007199254740993.01');assert.ok(calls.at(-1).path.endsWith('?limit=100'));
 answer=()=>({...page,run:{...receipt.ref,workspaceId:'workspace-other'}});
 await assert.rejects(metricViews.waitPreview(started),/incompatible preview/);
});

test('editing or exit during the previous discard late result and cancels the admitted run',()=>{
 const code=String.raw`
 import assert from 'node:assert/strict';
 import {register} from 'node:module';
 register('data:text/javascript,'+encodeURIComponent('export async function load(url,context,next){if(url.endsWith("/src/shell/render.js"))return {format:"module",source:"export function render(){} export function renderOverlay(){}",shortCircuit:true};return next(url,context);}'),import.meta.url);
 (await import('./scripts/loader/dom-stub.mjs')).installDom({hash:'#/catalog?metric=metric_a'});
 const {S}=await import('./src/core/store.js');
 const {metricViews}=await import('./src/services/metric-views.js');
 const {MV,MVI,cancelMetricView,loadMetricView}=await import('./src/actions/metric-view.js');
 const {catalogApi}=await import('./src/services/catalog-api.js');
 const {sessionCompute}=await import('./src/services/session-compute.js');
 const yaml='version: 1.1\nsource: mv.data.orders\nmeasures:\n  - name: count\n    expr: COUNT(*)\n';
 catalogApi.completionColumns=async()=>[];metricViews.list=async()=>[];sessionCompute.refresh=async()=>[];
 S.ui.route='catalog';S.ui.params={create:'Metric view',name:'orders',catalog:'mv',schema:'data',source:'mv.data.orders'};
 location.hash='#/catalog?create=Metric%20view&name=orders';await loadMetricView();
 let sent;metricViews.create=()=>{throw Error('Preview cannot save the view');};
 metricViews.startPreview=async value=>{sent=value;return {ref:{id:'new_run'}};};metricViews.waitPreview=async()=>({rows:[]});
 assert.equal(S.ui.metricView.resource.canEdit,true);assert.equal(S.ui.metricView.isNew,true);await MV.mvPreview();
 assert.equal(sent.etag,undefined);assert.equal(sent.metricId,S.ui.metricView.metricId);assert.ok(S.ui.metricView.preview.result);
 for(const phase of ['receipt','result'])for(const change of ['edit','route']){
  const pending=Promise.withResolvers(),receipt={ref:{id:'private_run'}};let canceled=0;
  metricViews.startPreview=()=>phase==='receipt'?pending.promise:Promise.resolve(receipt);
  metricViews.waitPreview=()=>pending.promise;
  metricViews.cancelPreview=async r=>{assert.equal(r,receipt);canceled++;};
  const u={id:'metric_a',metricId:'metric_a',isNew:false,status:'ready',etag:'"1"',draft:{name:'orders',catalog:'mv',schema:'data',yaml},resource:{canEdit:true}};
  S.ui.route='catalog';S.ui.params={metric:'metric_a'};S.ui.metricView=u;location.hash='#/catalog?metric=metric_a';
  const work=MV.mvPreview();await Promise.resolve();
  if(change==='edit')MVI.mvYaml({value:yaml+'comment: changed\n'});
  else{cancelMetricView();S.ui.route='home';S.ui.params={};location.hash='#/home';}
  pending.resolve(phase==='receipt'?receipt:{rows:[['private result']]});await work;
  assert.equal(canceled,1,phase+' '+change);assert.ok(!u.preview?.result);
  if(change==='edit')assert.ok(u.draft.yaml.endsWith('comment: changed\n'));
 }
 process.exit(0);
 `;
 const result=spawnSync(process.execPath,['--import',new URL('./loader/register.mjs',import.meta.url).href,'--input-type=module','-e',code],{cwd:fileURLToPath(new URL('../',import.meta.url)),encoding:'utf8',timeout:30000});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});
