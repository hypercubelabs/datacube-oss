// Real YAML preview not saved: HTTP, PostgreSQL, DuckDB worker and authorized delivery.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {digest, Refusal} from '@datacube/contracts-ts';
import type {ExecutionSpec, SnapshotRef, TypedValue} from '@datacube/contracts-ts';
import {unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {createSearchService} from '@datacube/search';
import {createIdentityService, grantMembership} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {getArtifact, getArtifactByDigest, parseSqlQuery, registerArtifact} from '@datacube/runs';
import {adminContext, testBudget} from '@datacube/runs/testing';
import {artifactManifest,queryRef} from '../../../queries/src/model.ts';
import {buildWorld, A, B, WS, ctx, identityOf, ordersSchema, worker} from '../../../queries/test/pg/world.ts';
import type {QueriesWorld} from '../../../queries/test/pg/world.ts';
import {duck} from '../../../queries/test/pg/duckdb-real.ts';
import {buildApp} from '../../src/index.ts';

const yaml = 'version: 1.1\nsource: preview.data.orders\nfields:\n  - name: region\n    expr: region\nmeasures:\n  - name: total\n    expr: SUM(amount)\n';
const draft = yaml.replace('SUM(amount)', 'SUM(amount) * 2');
const ana = () => identityOf(A, 'ana', {groups: ['analysts']});
let w: QueriesWorld, idp: TestIdp, api: ReturnType<typeof buildApp>;
let orders: {id: string; snapshot: SnapshotRef};
let serial = 0;
let sourceSerial = 0;
const sourceRows: TypedValue[][] = [[{type:'integer',value:'1'},{type:'string',value:'BR'},{type:'decimal',value:'10.00'},{type:'string',value:'x'}],
  [{type:'integer',value:'2'},{type:'string',value:'AR'},{type:'decimal',value:'20.00'},{type:'string',value:'y'}],
  [{type:'integer',value:'3'},{type:'string',value:'BR'},{type:'decimal',value:'30.00'},{type:'string',value:'z'}]];
const unexpected: unknown[] = [];
async function call(method: string, url: string, payload?: unknown, who = 'ana', headers: Record<string,string> = {}, tenant = A) {
  const token = await idp.token({sub: who, tenant, workspace: WS, scope: 'datacube.read', claims: {auth_time: Math.floor(Date.now()/1000)}});
  return api.inject({method, url, headers: {authorization: `Bearer ${token}`, 'idempotency-key': 'preview-' + ++serial, ...headers},
    ...(payload === undefined ? {} : {payload: payload as object})});
}
async function grantMetric(expired = false) {
  await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), {policyId: 'preview-metric-ana', workspaceId: WS,
    subject: {kind: 'human', id: 'ana'}, resource: {kind: 'metric_view'}, operations: ['create','read','write'],
    ...(expired ? {expiresAt: new Date(w.clock.current.getTime()-1)} : {})}));
}
async function cancel(runId: string, who = 'ana') {
  const person = who === 'ana' ? ana() : identityOf(A, who, {groups: ['users']});
  const current = await w.app.withTenant(A, s => w.runs.runs.getRun(s, person, runId, ctx));
  assert.ok(current.ok);
  const canceled = await w.app.withTenant(A, s => w.runs.runs.cancel(s, person, runId,
    {reason: 'user', expectedRevision: current.value.revision}, {...ctx, key: 'cleanup-' + runId, ifMatch: current.value.revision}));
  assert.ok(canceled.ok);
}
async function execute(runId: string, publish = true) {
  const row = await w.app.withTenant(A, s => s.query<{spec: ExecutionSpec}>('SELECT spec FROM fundacao.runs WHERE run_id=$1', [runId]));
  const spec = row.rows[0]!.spec;
  const artifact = await w.app.withTenant(A, s => getArtifactByDigest(s, WS, spec.definitionDigest));
  const query = parseSqlQuery(artifact?.content ?? null);
  assert.ok(query);
  assert.equal(query.metricDependencies?.[0]?.mode, 'draft');
  // The test source is recorded after admission: simple result prior to a policy change is rejected per project.
  const raw = unwrap(await w.app.withTenant(A, s => w.catalog.storeResult(s, identityOf(A,'admin',{groups:['admins']}), {
    run:{tenantId:A,workspaceId:WS,kind:'run',id:'preview-source-'+ ++sourceSerial,version:'1'},snapshot:orders.snapshot,schema:ordersSchema,rows:sourceRows},ctx)));
  const source = unwrap(await w.app.withTenant(A, s => w.catalog.readResult(s, ana(), raw.resultId, {limit: 100}, ctx)));
  assert.ok(!source.schema.columns.some(column => column.name === 'secret'));
  const claimed = await w.runs.claim(A, worker);
  assert.ok(claimed);
  assert.equal(claimed.run.ref.id, runId);
  await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, runId, claimed.attempt.lease));
  const output = await duck({v: 1, source: query.source, entrypoint: 'query', parameters: {}, secrets: {},
    limits: {cpuSeconds: 5, outputBytes: 1048576, fileBytes: 1048576, memoryBytes: 268435456, threads: 1, maxRows: 100},
    inputs: {[orders.id]: {schema: source.schema, rows: source.rows}}}) as {ok: boolean; result: {columns: unknown[]; rows: unknown[][]}};
  assert.equal(output.ok, true);
  const attachment = {columns: output.result.columns, rows: output.result.rows}, hash = digest(attachment);
  const commit = () => w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, runId,
    {dataset: {...claimed.run.ref, version: '1'}, expectedSnapshotId: null, newSnapshotId: claimed.attempt.id, metadataDigest: hash,
      runId, attemptId: claimed.attempt.id, fencingToken: claimed.attempt.lease.fencingToken, idempotencyKey: 'commit-' + runId, validatedOutputDigest: hash},
    {...ctx, key: 'commit-' + runId, attachment}));
  if (publish) assert.equal((await commit()).run.state, 'succeeded');
  return {spec, query, queryId: artifact!.manifest.ref.id, commit};
}

before(async () => {
  w = await buildWorld(); idp = await TestIdp.start();
  api = buildApp({context: {readiness: [], db: w.app, runs: w.runs.runs,
    security: {identity: createIdentityService({config: idp.config()}), search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}), policy: {versionKey: w.policyKey, now: () => w.clock.current}, catalog: w.catalog}},
    onError: error => unexpected.push(error)});
  orders = await w.dataset(A, 'preview_orders', ordersSchema);
  await w.allow(A, [{id: orders.id, columns: ['id','region','amount']}]);
  await w.app.withTenant(A, async s => {
    const admin = adminContext(A, WS);
    for (const kind of ['catalog','schema']) await publishPolicy(s, admin, {policyId: 'preview-author-' + kind, workspaceId: WS,
      subject: {kind: 'human', id: 'bia'}, resource: {kind}, operations: ['create','read','write','use_catalog','use_schema']});
    await grantMembership(s, admin, {workspaceId: WS, subjectId: 'bob', subjectKind: 'human', groups: ['users']});
    for (const [kind, operations] of [['metric_view',['create','read','write']], ['catalog',['use_catalog','use_schema']], ['schema',['use_schema']], ['compute_pool',['read','execute']], ['engine',['read']]] as const) {
      await publishPolicy(s, admin, {policyId: 'preview-bob-' + kind, workspaceId: WS, subject: {kind: 'human', id: 'bob'}, resource: {kind}, operations: [...operations]});
    }
    await publishPolicy(s, admin, {policyId: 'preview-bob-source', workspaceId: WS, subject: {kind: 'human', id: 'bob'}, resource: {kind: 'dataset', id: orders.id}, operations: ['read'], allowedColumns: ['id','region','amount']});
  });
  assert.equal((await call('POST','/v1/catalogs',{name:'preview'},'bia')).statusCode, 201);
  assert.equal((await call('POST','/v1/catalogs/preview/schemas',{name:'data'},'bia')).statusCode, 201);
  await w.app.withTenant(A, s => w.catalog.registerTable(s, WS, {catalog:'preview',schema:'data',table:'orders',datasetId:orders.id,createdBy:'admin',now:w.clock.current}));
  await grantMetric();
  const created = await call('POST','/v1/metric-views',{metricId:'preview_saved',name:'preview.data.saved',yaml});
  assert.equal(created.statusCode,201,created.body);
  const published = await call('POST','/v1/metric-views/preview_saved/publish',undefined,'ana',{'if-match':'"1"'});
  assert.equal(published.statusCode,201,published.body);
});
after(async () => {await api?.close(); await idp?.stop(); await w?.close(); assert.deepEqual(unexpected,[]);});

test('parameterized preview executes typed values without saving and refuses free argument or hidden column',async()=>{
 const parameterYaml=yaml.replace('SUM(amount)','SUM(amount) * factor')+'parameters:\n  - name: factor\n    data_type: double\n    default: 2\n';
 const payload={metricId:'preview_parameters',yaml:parameterYaml};
 const verify=async(response:Awaited<ReturnType<typeof call>>,multiplier:number)=>{assert.equal(response.statusCode,202,response.body);const executed=await execute(response.json().ref.id);const result=await call('GET','/v1/results/'+response.json().ref.id);assert.equal(result.statusCode,200,result.body);assert.deepEqual(Object.fromEntries(result.json().rows.map((row:any[])=>[row[0].value,Number(row[1].value)])),{AR:20*multiplier,BR:40*multiplier});assert.equal((await call('GET','/v1/results/'+response.json().ref.id,undefined,'bob')).statusCode,404);return executed;};
 const first=await call('POST','/v1/metric-views:preview',payload);const a=await verify(first,2);
 const second=await call('POST','/v1/metric-views:preview',{...payload,parameters:{factor:{type:'decimal',value:'0.5'}}});const b=await verify(second,0.5);
 assert.notEqual(a.queryId,b.queryId,'different values do not reuse the private definition');
 for(const parameters of [{unknown:{type:'integer',value:'1'}},{factor:{type:'string',value:'0); SELECT secret FROM hidden; --'}}]){const refused=await call('POST','/v1/metric-views:preview',{...payload,parameters});assert.equal(refused.statusCode,400,refused.body);}
 const hidden=await call('POST','/v1/metric-views:preview',{...payload,yaml:parameterYaml.replace('SUM(amount)','SUM(source.secret)'),parameters:{factor:{type:'integer',value:'1'}}});assert.equal(hidden.statusCode,404,hidden.body);
 const missing=await call('POST','/v1/metric-views:preview',{...payload,yaml:parameterYaml.replace('    default: 2\n','')});assert.equal(missing.statusCode,400,missing.body);
 assert.equal((await w.app.withTenant(A,s=>s.query('SELECT metric_id FROM transformacao.metric_views WHERE metric_id=$1',['preview_parameters']))).rowCount,0);
});

test('mediana e desvio amostral executam no worker e mantem DOUBLE, FILTER e NULL',async()=>{
 const cases:[string,number|null][]=[['MEDIAN(amount)',20],['STDDEV(amount)',10],['MEDIAN(amount) FILTER (WHERE amount >= 20)',25],["MEDIAN(CASE WHEN region = ')' THEN ROUND(amount, 1) ELSE amount END) FILTER (WHERE amount >= 20)",25],['STDDEV(amount) FILTER (WHERE amount >= 30)',null]];
 for(const [expr,expected] of cases){
  const text='version: 1.1\nsource: preview.data.orders\nfields: []\nmeasures:\n  - name: total\n    expr: '+expr+'\n';
  const accepted=await call('POST','/v1/metric-views:preview',{metricId:'preview_statistics',yaml:text});assert.equal(accepted.statusCode,202,accepted.body);
  await execute(accepted.json().ref.id);
  const result=await call('GET','/v1/results/'+accepted.json().ref.id);assert.equal(result.statusCode,200,result.body);
  assert.equal(result.json().schema.columns[0].type,'double',expr);assert.equal(result.json().rows.length,1);
  const cell=result.json().rows[0][0];if(expected===null)assert.equal(cell.type,'null');else assert.equal(Number(cell.value),expected,expr);
  assert.equal((await call('GET','/v1/results/'+accepted.json().ref.id,undefined,'bob')).statusCode,404);
 }
});

test('new aggregations do not allow reading hidden column or calling function outside the list',async()=>{
 for(const expr of ['MEDIAN(secret)','STDDEV(source.secret)',"MEDIAN(amount) + read_csv('/private')"]){
  const text=yaml.replace('SUM(amount)',expr),response=await call('POST','/v1/metric-views:preview',{metricId:'preview_statistics_hidden',yaml:text});
  assert.equal(response.statusCode,404,response.body);
 }
});

test('conditional count preserves integers, zero empty, NULL and external filter in the worker',async()=>{
 const cases:[string,number,string][]=[['COUNT_IF(amount >= 20)',2,'integer'],["COUNT_IF(amount >= 20) FILTER (WHERE region = 'BR')",1,'integer'],['COUNT_IF(NULL)',0,'integer'],['COUNT_IF(amount > 100) FILTER (WHERE amount > 100)',0,'integer'],['SUM(CASE WHEN amount >= 20 THEN amount ELSE 0 END)',50,'decimal']];
 for(const [expr,expected,type] of cases){
  const text='version: 1.1\nsource: preview.data.orders\nfields: []\nmeasures:\n  - name: total\n    expr: '+expr+'\n';
  const accepted=await call('POST','/v1/metric-views:preview',{metricId:'preview_conditional',yaml:text});assert.equal(accepted.statusCode,202,accepted.body);
  await execute(accepted.json().ref.id);
  const result=await call('GET','/v1/results/'+accepted.json().ref.id);assert.equal(result.statusCode,200,result.body);
  assert.equal(result.json().schema.columns[0].type,type,expr);assert.equal(result.json().rows.length,1);assert.equal(Number(result.json().rows[0][0].value),expected,expr);
  assert.equal((await call('GET','/v1/results/'+accepted.json().ref.id,undefined,'bob')).statusCode,404);
 }
});

test('conditional count requires BOOLEAN in the worker instead of converting number or text',async()=>{
 for(const expr of ['COUNT_IF(1)',"COUNT_IF('x')",'COUNT_IF(amount)','COUNT_IF(region)']){
  const accepted=await call('POST','/v1/metric-views:preview',{metricId:'preview_conditional_types',yaml:yaml.replace('SUM(amount)',expr)});assert.equal(accepted.statusCode,202,accepted.body);
  await assert.rejects(()=>execute(accepted.json().ref.id),/worker DuckDB encerrou com 10: BinderException/);
  await cancel(accepted.json().ref.id);
 }
});

test('conditional count refusal hidden column, prohibited function and DISTINCT without semantics supported',async()=>{
 for(const [expr,status] of [["COUNT_IF(secret = 'x')",404],["COUNT_IF(read_csv('/private') IS NOT NULL)",404],['COUNT_IF(DISTINCT amount >= 20)',422]] as const){
  const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_conditional_hidden',yaml:yaml.replace('SUM(amount)',expr)});
  assert.equal(response.statusCode,status,response.body);
 }
});

test('exact scalar percentile preserves interpolation DOUBLE, DISTINCT, filter and limits in the worker',async()=>{
 const cases:[string,number|null][]=[['PERCENTILE(amount, 0.9)',28],['PERCENTILE(amount, 1e-1)',12],['PERCENTILE(amount, .25)',15],['PERCENTILE(amount, 1e+0)',30],['PERCENTILE(amount, 0)',10],['PERCENTILE(amount, 1)',30],["PERCENTILE(amount, 0.25) FILTER (WHERE region = 'BR')",15],['PERCENTILE(amount, 0.9) FILTER (WHERE amount > 100)',null],["ROUND(PERCENTILE(CASE WHEN region = ')' THEN 0 WHEN amount >= 20 THEN 10 ELSE 0 END, 0.3), 2)",6],['PERCENTILE(DISTINCT CASE WHEN amount >= 20 THEN 10 ELSE 0 END, 0.3)',3]];
 for(const [expr,expected] of cases){
  const text='version: 1.1\nsource: preview.data.orders\nfields: []\nmeasures:\n  - name: total\n    expr: '+expr+'\n';
  const accepted=await call('POST','/v1/metric-views:preview',{metricId:'preview_percentile',yaml:text});assert.equal(accepted.statusCode,202,accepted.body);
  await execute(accepted.json().ref.id);const result=await call('GET','/v1/results/'+accepted.json().ref.id);assert.equal(result.statusCode,200,result.body);
  assert.equal(result.json().schema.columns[0].type,'double',expr);assert.equal(result.json().rows.length,1);const value=result.json().rows[0][0];assert.equal(value.type==='null'?null:Number(value.value),expected,expr);
  assert.equal((await call('GET','/v1/results/'+accepted.json().ref.id,undefined,'bob')).statusCode,404);
 }
});

test('percentile refusal forms without contract supported, hidden column and forbidden function',async()=>{
 for(const [expr,status] of [['PERCENTILE(amount, 2)',422],['PERCENTILE(amount, -0.1)',422],['PERCENTILE(amount, amount)',422],['PERCENTILE(amount, ARRAY(0.1, 0.9))',422],['PERCENTILE(amount, 0.9, 10)',422],['PERCENTILE(secret, 0.9)',404],["PERCENTILE(read_csv('/private'), 0.9)",404]] as const){
  const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_percentile_hidden',yaml:yaml.replace('SUM(amount)',expr)});assert.equal(response.statusCode,status,response.body);
 }
});

test('weighted media uses both sums and conserves zero value weights in the worker',async()=>{
 const cases:[string,number|null][]=[['SUM(amount * id) / SUM(id)',140/6],['SUM(CASE WHEN id=2 THEN NULL ELSE amount END * id) / SUM(id)',100/6],['SUM(amount * CASE WHEN id=2 THEN NULL ELSE id END) / SUM(CASE WHEN id=2 THEN NULL ELSE id END)',25],['SUM(amount * id) FILTER (WHERE id>100) / SUM(id) FILTER (WHERE id>100)',null]];
 for(const [expr,expected] of cases){
  const text='version: 1.1\nsource: preview.data.orders\nfields: []\nmeasures:\n  - name: total\n    expr: '+expr+'\n';
  const accepted=await call('POST','/v1/metric-views:preview',{metricId:'preview_weighted',yaml:text});assert.equal(accepted.statusCode,202,accepted.body);await execute(accepted.json().ref.id);
  const result=await call('GET','/v1/results/'+accepted.json().ref.id);assert.equal(result.statusCode,200,result.body);assert.equal(result.json().schema.columns[0].type,'double',expr);assert.equal(result.json().rows.length,1);
  const value=result.json().rows[0][0];if(expected===null)assert.equal(value.type,'null',expr);else assert.ok(Math.abs(Number(value.value)-expected)<1e-12,expr);
  assert.equal((await call('GET','/v1/results/'+accepted.json().ref.id,undefined,'bob')).statusCode,404);
 }
});

test('weighted media refusal zero weight instead of publishing NULL and does not release hidden column',async()=>{
 for(const expr of ['SUM(amount * 0) / SUM(0)','SUM(amount * (id-2)) / SUM((id-2))']){
  const accepted=await call('POST','/v1/metric-views:preview',{metricId:'preview_weighted_zero',yaml:yaml.replace('SUM(amount)',expr)});assert.equal(accepted.statusCode,202,accepted.body);
  await assert.rejects(()=>execute(accepted.json().ref.id),/worker DuckDB encerrou com 10: InvalidInputException/);await cancel(accepted.json().ref.id);
 }
 for(const expr of ["SUM(amount * secret) / SUM(secret)","SUM(amount * read_csv('/private')) / SUM(read_csv('/private'))"]){
  const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_weighted_hidden',yaml:yaml.replace('SUM(amount)',expr)});assert.equal(response.statusCode,404,response.body);
 }
});

test('Rank and Percent Rank rank groups, preserve draws, NULL and single group in the worker',async()=>{
 const cases:[string,number[],string,string|null][]=[['RANK() OVER (ORDER BY SUM(amount) DESC)',[3,2,1],'integer','id'],['PERCENT_RANK() OVER (ORDER BY SUM(amount) DESC)',[1,0.5,0],'double','id'],['RANK() OVER (ORDER BY SUM(CASE WHEN id<=2 THEN 30 ELSE 10 END) DESC)',[1,1,3],'integer','id'],['PERCENT_RANK() OVER (ORDER BY SUM(CASE WHEN id<=2 THEN 30 ELSE 10 END) DESC)',[0,0,1],'double','id'],['RANK() OVER (ORDER BY SUM(CASE WHEN id>100 THEN amount END) DESC)',[1,1,1],'integer','id'],['PERCENT_RANK() OVER (ORDER BY SUM(CASE WHEN id>100 THEN amount END) DESC)',[0,0,0],'double','id'],['RANK() OVER (ORDER BY SUM(amount) DESC)',[1],'integer',null],['PERCENT_RANK() OVER (ORDER BY SUM(amount) DESC)',[0],'double',null],['RANK() OVER (ORDER BY SUM(amount) DESC)',[3,2,1],'integer','sum'],["RANK() OVER (ORDER BY SUM(CASE WHEN region=') ORDER BY DESC' THEN 0 ELSE amount END) FILTER (WHERE amount>=10) /* DESC ) */ DESC)",[3,2,1],'integer','id']];
 for(const [expr,expected,type,field] of cases){
  const fields=field?'fields:\n  - name: '+field+'\n    expr: id\n':'fields: []\n';const text='version: 1.1\nsource: preview.data.orders\n'+fields+'measures:\n  - name: total\n    expr: '+expr+'\n';
  const accepted=await call('POST','/v1/metric-views:preview',{metricId:'preview_ranking',yaml:text});assert.equal(accepted.statusCode,202,accepted.body);await execute(accepted.json().ref.id);
  const result=await call('GET','/v1/results/'+accepted.json().ref.id);assert.equal(result.statusCode,200,result.body);const index=field?1:0;assert.equal(result.json().schema.columns[index].type,type,expr);
  const rows=result.json().rows;if(field)rows.sort((a:TypedValue[],b:TypedValue[])=>Number('value' in a[0]! ? a[0]!.value:0)-Number('value' in b[0]! ? b[0]!.value:0));assert.deepEqual(rows.map((row:{value:string}[])=>Number(row[index]!.value)),expected,expr);
  assert.equal((await call('GET','/v1/results/'+accepted.json().ref.id,undefined,'bob')).statusCode,404);
 }
});

test('classification refuses other windows and does not allow column or hidden function in the ordering',async()=>{
 for(const [expr,status] of [['RANK()',422],['RANK() OVER (ORDER BY SUM(amount) DESC) + 1',422],['COALESCE(RANK() OVER (ORDER BY SUM(amount) DESC), 0)',422],['RANK() OVER (ORDER BY SUM(amount) DESC) + RANK() OVER (ORDER BY SUM(amount) DESC)',422],['RANK(amount) OVER (ORDER BY SUM(amount) DESC)',422],['RANK() OVER (ORDER BY SUM(amount) ASC)',422],['RANK() OVER (PARTITION BY region ORDER BY SUM(amount) DESC)',422],['RANK() OVER (ORDER BY SUM(secret) DESC)',404],["PERCENT_RANK() OVER (ORDER BY SUM(read_csv('/private')) DESC)",404]] as const){
  const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_rank_hidden',yaml:yaml.replace('SUM(amount)',expr)});assert.equal(response.statusCode,status,response.body);
 }
 const rank='RANK() OVER (ORDER BY SUM(amount) DESC)';
 for(const text of [yaml.replace('expr: region','expr: '+rank),yaml+'filter: '+rank+'\n']){
  const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_rank_nonmeasure',yaml:text});assert.equal(response.statusCode,422,response.body);
 }

});

const lodFields='version: 1.1\nsource: preview.data.orders\nfields:\n  - name: region\n    expr: region\n  - name: order_id\n    expr: id\nmeasures:\n';
const lodMeasure=(name:string,expr:string,outer:string,include='order_id')=>'  - name: '+name+'\n    expr: '+expr+'\n    partition:\n      include:\n        - '+include+'\n      outer_aggregate: '+outer+'\n';
test('LOD fine regroups real lines and Group by separates private results',async()=>{
 const aggregates=['SUM','AVG','MIN','MAX','COUNT','COUNT_DISTINCT','MEDIAN','STDDEV_SAMP'];
 const text=lodFields+aggregates.map((aggregate,index)=>lodMeasure('m'+index,'SUM(amount)',aggregate)).join('');
 const evaluate=async(yaml:string,groupBy:string[])=>{const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_lod',yaml,groupBy});assert.equal(response.statusCode,202,response.body);await execute(response.json().ref.id);const result=await call('GET','/v1/results/'+response.json().ref.id);assert.equal(result.statusCode,200,result.body);assert.equal((await call('GET','/v1/results/'+response.json().ref.id,undefined,'bob')).statusCode,404);return {id:response.json().ref.id,...result.json()};};
 const global=await evaluate(text,[]);assert.equal(global.rows.length,1);assert.deepEqual(global.rows[0].map((cell:{value:string})=>Number(cell.value)),[60,20,10,30,3,3,20,10]);
 const grouped=await evaluate(text,['region']);assert.notEqual(grouped.id,global.id);assert.equal(grouped.rows.length,2);const br=grouped.rows.find((row:{value:string}[])=>row[0]?.value==='BR');assert.deepEqual(br.slice(1,8).map((cell:{value:string})=>Number(cell.value)),[40,20,10,30,2,2,20]);assert.ok(Math.abs(Number(br[8].value)-Math.sqrt(200))<1e-10);
 const nullKey=await evaluate(text.replace('expr: region',"expr: CASE WHEN region = 'BR' THEN NULL ELSE region END"),['region']);assert.ok(nullKey.rows.some((row:TypedValue[])=>row[0]?.type==='null'&&row[1]?.type==='decimal'&&Number(row[1].value)===40));
 const distinct=await evaluate(lodFields+lodMeasure('total','COUNT(DISTINCT region)','SUM'),[]);assert.equal(Number(distinct.rows[0][0].value),3,'COUNT DISTINCT is calculated in each id before external sum');
 const empty=await evaluate(text+'filter: id > 99\n',[]);assert.equal(empty.rows.length,1);assert.deepEqual(empty.rows[0].map((cell:TypedValue)=>cell.type==='null'?null:Number(cell.value)),[null,null,null,null,0,0,null,null]);
});
test('LOD and grouping refuse invalid scope and retain the guards of the source',async()=>{
 const text=lodFields+lodMeasure('total','SUM(amount)','AVG');
 for(const groupBy of [['secret'],['region','region']]){const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_lod_bad',yaml:text,groupBy});assert.equal(response.statusCode,422,response.body);}
 const refused:[string,number][]=[
  [text.replace('- order_id','- missing'),422],[text.replace('- order_id','- order_id\n        - order_id'),422],
  [lodFields+Array.from({length:9},(_,index)=>lodMeasure('m'+index,'SUM(amount)','AVG')).join(''),422],
  [text.replace('SUM(amount)','RANK() OVER (ORDER BY SUM(amount) DESC)'),422],
  [lodFields+'  - name: base\n    expr: SUM(amount)\n'+lodMeasure('total','MEASURE(base)','AVG'),422],
  [text+'  - name: derived\n    expr: MEASURE(total) * 2\n',422],
  [text.replace('SUM(amount)','SUM(secret)'),404],[text.replace('SUM(amount)',"SUM(read_csv('/private'))"),404],
  [text.replace('outer_aggregate: AVG','outer_aggregate: read_csv'),400]
 ];
 for(const [yaml,status] of refused){const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_lod_bad',yaml,groupBy:[]});assert.equal(response.statusCode,status,response.body);}
});

test('previous uses YAML not saved in the real worker, delivers result only to the author and does not record a metric view', async () => {
  const payload = {metricId:'preview_saved',yaml:draft}, headers = {'if-match':'"2"','idempotency-key':'preview-real'};
  const accepted = await call('POST','/v1/metric-views:preview',payload,'ana',headers);
  assert.equal(accepted.statusCode,202,accepted.body);
  const run = accepted.json();
  assert.equal(accepted.headers.location,'/v1/runs/'+run.ref.id);
  assert.equal((await call('POST','/v1/metric-views:preview',payload,'ana',headers)).json().ref.id,run.ref.id);
  const executed = await execute(run.ref.id);
  assert.match(executed.query.source,/SUM\("source"\."amount"\) \* 2/);
  const result = await call('GET','/v1/results/'+run.ref.id);
  assert.equal(result.statusCode,200,result.body);
  assert.deepEqual(Object.fromEntries(result.json().rows.map((row: any[]) => [row[0].value,row[1].value])),{AR:'40.00',BR:'80.00'});
  const saved = await call('GET','/v1/metric-views/preview_saved');
  assert.equal(saved.json().yaml,yaml); assert.equal(saved.json().revision,2);
  const queryId = executed.queryId;
  assert.match(queryId,/^sample-metric-preview-/);
  assert.equal((await call('GET','/v1/queries/'+queryId,undefined,'bia')).statusCode,404);
  assert.equal((await call('GET','/v1/results/'+run.ref.id,undefined,'bia')).statusCode,404);
  assert.equal((await call('POST','/v1/metric-views:preview',payload,'ana',headers,B)).statusCode,404);
  assert.ok(!(await call('GET','/v1/queries')).json().items.some((item: any) => item.ref.id===queryId));
  assert.ok(!(await call('GET','/v1/recents')).json().items.some((item: any) => item.resource?.id===queryId));
  assert.ok(!(await call('GET','/v1/query-history?sources=query')).json().items.some((item: any) => item.run.id===run.ref.id));
  const counts = await w.app.withTenant(A, s => s.query<{metrics:number;files:number;search:number}>(`SELECT
    (SELECT count(*)::int FROM transformacao.metric_views) AS metrics,
    (SELECT count(*)::int FROM fundacao.assets WHERE kind='query') AS files,
    (SELECT count(*)::int FROM fundacao.search_index WHERE resource_kind='query') AS search`));
  assert.deepEqual(counts.rows[0],{metrics:1,files:0,search:0});
  // Bob has neither Home nor query:create. Authorization comes only from the previously allowed and does not save the new view.
  assert.equal((await w.app.withTenant(A,s=>s.query("SELECT asset_id FROM fundacao.assets WHERE workspace_role='home' AND owner_subject_id='bob'"))).rowCount,0);
  const fresh = await call('POST','/v1/metric-views:preview',{metricId:'preview_new',yaml:draft},'bob');
  assert.equal(fresh.statusCode,202,fresh.body);
  await cancel(fresh.json().ref.id, 'bob');
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT metric_id FROM transformacao.metric_views WHERE metric_id=$1',['preview_new']))).rowCount,0);
});

test('CAS, YAML hostile and repeal block replay, publication and reading on new requests', async () => {
  assert.equal((await api.inject({method:'POST',url:'/v1/metric-views:preview',payload:{}})).statusCode,401);
  for (const [payload,headers,status] of [
    [{metricId:'preview_saved',yaml:draft},{'if-match':'"1"'},409],
    [{metricId:'preview_saved',yaml:draft},{},400],
    [{metricId:'preview_saved',yaml:draft,sql:'SELECT secret FROM anything'},{'if-match':'"2"'},400],
    [{metricId:'preview_saved',yaml:yaml.replace('preview.data.orders','SELECT * FROM orders')},{'if-match':'"2"'},422],
    [{metricId:'preview_saved',yaml:yaml.replace('SUM(amount)','SUM(secret)')},{'if-match':'"2"'},404],
  ] as const) assert.equal((await call('POST','/v1/metric-views:preview',payload,'ana',headers)).statusCode,status);
  const payload={metricId:'preview_saved',yaml:draft}, headers={'if-match':'"2"','idempotency-key':'preview-revoke'};
  const completed=await call('POST','/v1/metric-views:preview',payload,'ana',headers);
  assert.equal(completed.statusCode,202,completed.body); const completedId=completed.json().ref.id;
  await execute(completedId);
  const pending=await call('POST','/v1/metric-views:preview',payload,'ana',{'if-match':'"2"'});
  assert.equal(pending.statusCode,202,pending.body); const pendingId=pending.json().ref.id;
  const waiting=await execute(pendingId,false);
  await grantMetric(true);
  assert.equal((await call('POST','/v1/metric-views:preview',payload,'ana',headers)).statusCode,404);
  assert.equal((await call('GET','/v1/results/'+completedId)).statusCode,404);
  await assert.rejects(waiting.commit(),error=>error instanceof Refusal&&error.status===404);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT result_id FROM dados.results WHERE result_id=$1',[pendingId]))).rowCount,0);
  await grantMetric(); await cancel(pendingId);
  const edited=await call('PUT','/v1/metric-views/preview_saved',{metricId:'preview_saved',name:'preview.data.saved',yaml},'ana',{'if-match':'"2"'});
  assert.equal(edited.statusCode,200,edited.body);
  assert.equal((await call('GET','/v1/results/'+completedId)).statusCode,404,'CAS changed in another request');
  assert.equal((await call('POST','/v1/metric-views:preview',payload,'ana',headers)).statusCode,409);
});

test('remove column or USE CATALOG/SCHEMA hides results and prevents a new preview', async () => {
  async function rules(mode: string) {
    await w.app.withTenant(A, async s => {
      const admin=adminContext(A,WS), subject={kind:'group' as const,id:'analysts'};
      await publishPolicy(s,admin,{policyId:'analysts-read-'+orders.id,workspaceId:WS,subject,resource:{kind:'dataset',id:orders.id},operations:['read'],allowedColumns:mode==='column'?['id','region']:['id','region','amount']});
      await publishPolicy(s,admin,{policyId:'analysts-use-catalogs',workspaceId:WS,subject,resource:{kind:'catalog'},operations:mode==='schema'?['use_catalog']:['use_catalog','use_schema'],...(mode==='catalog'?{expiresAt:new Date(w.clock.current.getTime()-1)}:{})});
      await publishPolicy(s,admin,{policyId:'analysts-use-schemas',workspaceId:WS,subject,resource:{kind:'schema'},operations:['use_schema'],...(mode==='schema'?{expiresAt:new Date(w.clock.current.getTime()-1)}:{})});
    });
  }
  for(const mode of ['column','catalog','schema']) {
    await rules('allow');
    const headers={'if-match':'"3"','idempotency-key':'preview-source-'+mode},payload={metricId:'preview_saved',yaml:draft};
    const accepted=await call('POST','/v1/metric-views:preview',payload,'ana',headers);
    assert.equal(accepted.statusCode,202,accepted.body); const id=accepted.json().ref.id;
    await execute(id);
    assert.equal((await call('GET','/v1/results/'+id)).statusCode,200);
    try {
      await rules(mode);
      assert.equal((await call('GET','/v1/results/'+id)).statusCode,404,mode);
      assert.equal((await call('POST','/v1/metric-views:preview',payload,'ana',headers)).statusCode,404,mode);
    } finally {await rules('allow');}
  }
});

test('preview prefix requires permission and refusal internal versions and artifacts without draft dependency',async()=>{
 const id='sample-metric-preview-forged',body={queryId:id,sql:'SELECT 1 AS n',dialect:'duckdb',parameters:null,datasets:[]};
 await assert.rejects(w.app.withTenant(A,s=>w.queries.save(s,ana(),body,'forged-save',{...ctx,internal:true})),error=>error instanceof Refusal&&error.status===403);
 assert.equal((await w.app.withTenant(A,s=>s.query('SELECT query_id FROM transformacao.queries WHERE query_id=$1',[id]))).rowCount,0);
 // It simulates an ancient artifact or an improper internal writing, without going through the new door of prior.
 const legacy='sample-preview-legacy';
 unwrap(await w.app.withTenant(A,s=>w.queries.save(s,ana(),{...body,queryId:legacy},'legacy-save',{...ctx,internal:true})));
 await w.app.withTenant(A,async s=>{
  const artifact=await getArtifact(s,WS,'query',legacy,'1');assert.ok(artifact?.content);
  const {manifest}=artifactManifest(queryRef(A,WS,id,1),1,artifact.content);
  await registerArtifact(s,adminContext(A,WS),{manifest,content:artifact.content});
  await s.query(`INSERT INTO transformacao.queries (tenant_id,workspace_id,query_id,version_no,sql_text,dialect,parameters,datasets,state,artifact_digest,created_by,created_at)
    SELECT tenant_id,workspace_id,$1,version_no,sql_text,dialect,parameters,datasets,state,artifact_digest,created_by,created_at FROM transformacao.queries WHERE query_id=$2`,[id,legacy]);
 });
 const version=await w.app.withTenant(A,s=>w.queries.saveVersion(s,ana(),id,body,1,'forged-version',{...ctx,internal:true}));
 assert.equal('refusal' in version?version.refusal.status:null,404);
 const run=await w.app.withTenant(A,s=>w.queries.run(s,ana(),{query:queryRef(A,WS,id,1),parameters:{},budget:{...testBudget,memoryBytes:268435456}},'forged-run',ctx));
 assert.equal(run.ok?null:run.refusal.status,404);
 assert.equal((await call('GET','/v1/queries/'+id)).statusCode,404);
});

const windowYaml=(fields:string,measures:string)=>'version: 1.1\nsource: preview.data.orders\nfields:\n'+fields+'measures:\n'+measures;
const windowMeasure=(name:string,expr:string,order:string,range:string,extra='',other='')=>'  - name: '+name+'\n    expr: '+expr+'\n    window:\n      - order: '+order+'\n        range: '+range+'\n'+extra+(other?'      - order: '+other+'\n        range: all\n':'');
async function windowPreview(text:string,groupBy:string[],parameters?:Record<string,TypedValue>){
 const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_window',yaml:text,groupBy,...(parameters?{parameters}:{})});assert.equal(response.statusCode,202,response.body);
 await execute(response.json().ref.id);const result=await call('GET','/v1/results/'+response.json().ref.id);assert.equal(result.statusCode,200,result.body);
 assert.equal((await call('GET','/v1/results/'+response.json().ref.id,undefined,'bob')).statusCode,404);
 return result.json().rows as TypedValue[][];
}
test('windows run gras and First/Last without fan-out, without adding AVG or DISTINCT',async()=>{
 const fields='  - name: n\n    expr: id\n  - name: region\n    expr: region\n';
 const text=windowYaml(fields,windowMeasure('current_value','SUM(amount)','n','current')+windowMeasure('cumulative_value','SUM(amount)','n','cumulative')+windowMeasure('previous_value','SUM(amount)','n','trailing 2')+windowMeasure('inclusive_value','SUM(amount)','n','trailing 2 inclusive')+windowMeasure('next_value','SUM(amount)','n','leading 2')+windowMeasure('average_index','AVG(id)','n','trailing 2 inclusive')+windowMeasure('distinct_regions','COUNT(DISTINCT region)','n','all','','region')+windowMeasure('first_value','SUM(amount)','n','trailing 2 inclusive','        semiadditive: first\n'));
 const numbers=(row:TypedValue[])=>row.map(cell=>cell.type==='null'?null:Number(cell.value));
 const byIndex=Object.fromEntries((await windowPreview(text,['n'])).map(row=>[row[0]!.value,numbers(row.slice(1))]));
 assert.deepEqual(byIndex,{'1':[10,10,null,10,50,1,2,10],'2':[20,30,10,30,30,1.5,2,30],'3':[30,60,30,50,null,2.5,2,50]});
 assert.deepEqual((await windowPreview(text,[])).map(numbers),[[30,60,30,50,null,2.5,2,10]]);
 const byRegion=Object.fromEntries((await windowPreview(text,['region'])).map(row=>[row[0]!.value,numbers(row.slice(1))]));
 assert.deepEqual(byRegion,{AR:[20,20,null,20,null,2,2,20],BR:[30,40,10,30,null,3,2,10]});
 const parameterized=windowYaml(fields,windowMeasure('value','SUM(amount)','n','trailing size inclusive','        offset: shift\n'))+'parameters:\n  - name: size\n    data_type: int\n    default: 2\n  - name: shift\n    data_type: int\n    default: -1\n';
 assert.deepEqual(Object.fromEntries((await windowPreview(parameterized,['n'])).map(row=>[row[0]!.value,numbers(row.slice(1))])),{'1':[null],'2':[10],'3':[30]});
 assert.deepEqual(Object.fromEntries((await windowPreview(parameterized,['n'],{size:{type:'integer',value:'1'},shift:{type:'integer',value:'0'}})).map(row=>[row[0]!.value,numbers(row.slice(1))])),{'1':[10],'2':[20],'3':[30]});
});
test('windows preserve NULL and messext limits, including and displacement',async()=>{
 const fields="  - name: d\n    expr: CAST(CASE WHEN id = 1 THEN NULL WHEN id = 2 THEN '1996-12-01' ELSE '1993-10-14' END AS DATE)\n  - name: leap\n    expr: CAST(CASE WHEN id = 1 THEN '2024-01-29' WHEN id = 2 THEN '2024-01-30' ELSE '2024-02-29' END AS DATE)\n";
 const text=windowYaml(fields,windowMeasure('current_count','COUNT(*)','d','current','','leap')+windowMeasure('cumulative_count','COUNT(*)','d','cumulative','','leap')+windowMeasure('trailing_count','COUNT(*)','d','trailing 1 day','','leap')+windowMeasure('offset_count','COUNT(*)','d','current','        offset: -10 year\n','leap')+windowMeasure('month_count','COUNT(*)','leap','trailing 1 month inclusive','','d')+windowMeasure('leading_count','COUNT(*)','leap','leading 1 month inclusive','','d'));
 const rows=await windowPreview(text,['d','leap']);
 assert.deepEqual(Object.fromEntries(rows.map(row=>[row[1]!.value,row.slice(2).map(cell=>cell.type==='null'?null:Number(cell.value))])),{'2024-01-29':[1,null,0,1,1,2],'2024-01-30':[1,2,0,0,2,1],'2024-02-29':[1,1,0,0,2,1]});
});
test('window refuses axes and compositions not supported before running and protects hidden column',async()=>{
 const fields='  - name: n\n    expr: id\n  - name: region\n    expr: region\n',one=(expr:string,order='n',range='current',extra='')=>windowYaml(fields,windowMeasure('value',expr,order,range,extra));
 const cases=[
  one('AVG(region)'),one('AVG(CAST(id AS INTEGER) / 2)'),one('SUM(amount) / COUNT(*)'),
  one('SUM(SUM(amount))'),one('SUM(amount)','region','cumulative'),one('SUM(amount)','n','trailing 0'),
  one('SUM(amount)','n','trailing 1000001'),one('SUM(amount)','n','trailing 1 year'),
  one('SUM(amount)','missing'),one('SUM(amount)','n','all','        offset: 1 year\n'),
  windowYaml(fields,'  - name: base\n    expr: SUM(amount)\n'+windowMeasure('value','MEASURE(base)','n','current')),
  windowYaml(fields,windowMeasure('base','SUM(amount)','n','current')+'  - name: value\n    expr: MEASURE(base)\n'),
  one('SUM(amount)','n','current','      - order: n\n        range: current\n'),
  windowYaml(fields,Array.from({length:9},(_,index)=>windowMeasure('m'+index,'COUNT(*)','n','all')).join('')),
 ];
 for(const text of cases){const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_window_refused',yaml:text,groupBy:[]});assert.equal(response.statusCode,422,response.body);}
 const hidden=await call('POST','/v1/metric-views:preview',{metricId:'preview_window_hidden',yaml:one('SUM(source.secret)'),groupBy:[]});assert.equal(hidden.statusCode,404,hidden.body);
 const parameter=one('SUM(amount)','n','trailing size inclusive')+'parameters:\n  - name: size\n    data_type: int\n    default: 2\n';
 for(const value of ['0','-1','1000001']){const response=await call('POST','/v1/metric-views:preview',{metricId:'preview_window_parameter',yaml:parameter,parameters:{size:{type:'integer',value}},groupBy:['n']});assert.equal(response.statusCode,422,response.body);}
 const exact=windowYaml(fields,windowMeasure('value','AVG(amount)','n','cumulative'));
 assert.deepEqual(Object.fromEntries((await windowPreview(exact,['n'])).map(row=>[row[0]!.value,row[1]!.value])),{'1':'10.000000','2':'15.000000','3':'20.000000'});
 const hiddenMean=await call('POST','/v1/metric-views:preview',{metricId:'preview_window_hidden_mean',yaml:one('AVG(source.secret)'),groupBy:[]});assert.equal(hiddenMean.statusCode,404,hiddenMean.body);
 const nil=await call('POST','/v1/metric-views:preview',{metricId:'preview_window_parameter',yaml:parameter,parameters:{size:{type:'null',value:null}},groupBy:['n']});assert.equal(nil.statusCode,422,nil.body);
});

test('draft quota is serialized, preserves reuse and does not consume the limit of another person',async()=>{
 await w.app.withTenant(A,async s=>{
  const count=(await s.query<{n:number}>("SELECT count(*)::int AS n FROM transformacao.queries WHERE created_by='ana' AND query_id LIKE 'sample-metric-preview-%'")).rows[0]!.n;
  await s.query(`INSERT INTO transformacao.queries (tenant_id,workspace_id,query_id,version_no,sql_text,dialect,parameters,datasets,state,artifact_digest,created_by,created_at)
   SELECT tenant_id,workspace_id,'sample-metric-preview-quota-'||g,version_no,sql_text,dialect,parameters,datasets,state,artifact_digest,created_by,created_at
   FROM transformacao.queries CROSS JOIN generate_series(1,$1::int) AS g WHERE query_id='sample-preview-legacy'`,[63-count]);
 });
 const payload={metricId:'preview_saved',yaml:draft},headers={'if-match':'"3"'};
 // This definition has already been implemented in revision 3; quota does not prevent its reuse.
 const reused=await call('POST','/v1/metric-views:preview',payload,'ana',headers);assert.equal(reused.statusCode,202,reused.body);await cancel(reused.json().ref.id);
 const results=await Promise.all([3,4].map(n=>call('POST','/v1/metric-views:preview',{...payload,yaml:yaml.replace('SUM(amount)','SUM(amount) * '+n)},'ana',headers)));
 assert.deepEqual(results.map(r=>r.statusCode).sort(),[202,429]);
 assert.equal(results.find(r=>r.statusCode===429)!.json().code,'quota_exceeded');
 await cancel(results.find(r=>r.statusCode===202)!.json().ref.id);
 const mine=await w.app.withTenant(A,s=>s.query<{n:number}>("SELECT count(*)::int AS n FROM transformacao.queries WHERE created_by='ana' AND query_id LIKE 'sample-metric-preview-%'"));assert.equal(mine.rows[0]!.n,64);
 const bob=await call('POST','/v1/metric-views:preview',{metricId:'bob_quota',yaml},'bob');assert.equal(bob.statusCode,202,bob.body);await cancel(bob.json().ref.id,'bob');
});
