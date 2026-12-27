import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createIdentityService} from '@datacube/identity';
import {createRunsService,registerComputePool,compactPoolBudget} from '@datacube/runs';
import {createSearchService} from '@datacube/search';
import {buildApp} from '../../src/index.ts';
import {publishPolicy} from '@datacube/policy';
import {adminContext,seedCatalogEngine,seedDuckdbEngine} from '@datacube/runs/testing';
import {dat100World,A,WS} from './dat100-world.ts';

test('HTTP: without idle pool the capacity refusal does not leave orphaned destination; with idle pool drainage and a single run are confirmed together',async()=>{
 const keys=['DATACUBE_COMPUTE_MEMORY_BYTES','DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS','DATACUBE_MAX_PARALLEL'];
 const before=keys.map(k=>process.env[k]);keys.forEach((k,n)=>process.env[k]=n===0?'536870912':'2');
 const w=await dat100World(),policy={versionKey:randomBytes(32)},runs=createRunsService({policy,outputs:{head:(s,ws,id)=>w.catalog.datasetHead(s,ws,id)}});
 const api=buildApp({context:{readiness:[],db:w.app,runs,security:{catalog:w.catalog,policy,search:createSearchService({cursorKey:policy.versionKey,policyVersionKey:policy.versionKey}),identity:createIdentityService({config:w.idp.config()})}}});
 let serial=0;const call=async(method:'GET'|'POST',url:string,body?:unknown,who='ana',headers:Record<string,string>={})=>{
  const token=await w.idp.token({sub:who,tenant:A,workspace:WS,scope:'datacube.read',claims:{auth_time:Math.floor(Date.now()/1000)}});
  return api.inject({method,url,headers:{authorization:`Bearer ${token}`,'idempotency-key':`dat202-${++serial}`,...headers},...(body===undefined?{}:{payload:body as object})});
 };
 try{
  const admin=adminContext(A,WS);
  await w.app.withTenant(A,async s=>{
   for(const kind of ['pipeline','runtime','engine','compute_pool','run','dataset','schema','catalog'])await publishPolicy(s,admin,{workspaceId:WS,policyId:'dat202-'+kind,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','execute','replace_snapshot'],allowedColumns:['id','category','amount','active']});
   await w.catalog.ensureDefaultNamespaces(s,WS,{principal:admin.actor,requestId:'dat202'});
   await seedCatalogEngine(s,admin,WS,'python-data',{memoryBytes:268435456,maxConcurrentRuns:1});
   await registerComputePool(s,admin,WS,{poolId:'a-legacy',engineId:'python-data',state:'ready',maxConcurrentRuns:1,maxQueuedRuns:10,budget:{...compactPoolBudget,memoryBytes:536870912}});
   await seedDuckdbEngine(s,admin,WS);
   await seedCatalogEngine(s,admin,WS,'node-22',{memoryBytes:268435456,maxConcurrentRuns:1});
   await s.query("UPDATE fundacao.compute_pools SET min_processes=0,max_concurrent_runs=1,budget=jsonb_set(budget,'{memoryBytes}','268435456'),state=CASE WHEN engine_id='python-data' THEN 'stopped' ELSE 'ready' END,stopped_reason=CASE WHEN engine_id='python-data' THEN 'auto_stop' ELSE NULL END WHERE tenant_id=$1",[A]);
   await s.query("UPDATE fundacao.compute_pools SET budget=jsonb_set(budget,'{memoryBytes}','536870912') WHERE tenant_id=$1 AND pool_id='a-legacy'",[A]);
  });
  const doc={name:'rt11_prep admission proof',document:{nodes:[{id:'s',type:'source',name:'Source',config:{sample:'local-sample'},position:{x:0,y:0}},{id:'o',type:'output',name:'Output',config:{destination:'workspace.default.rt11_visual_prep'},position:{x:260,y:0}}],edges:[{id:'e',source:'s',target:'o'}]}};
  const saved=await call('POST','/v1/visual-preparations',doc);assert.equal(saved.statusCode,201,saved.body);
  const recipe=saved.json(),url=`/v1/visual-preparations/${recipe.id}/runs`,headers={'if-match':`"${recipe.revision}"`,'idempotency-key':'dat202-run'};
  const assets=()=>w.app.withTenant(A,s=>s.query('SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 ORDER BY asset_id',[A]));
  const prior=await assets();
  // Pools with minimal process are not idle: nothing can drain and refusal comes out on time.
  const minimum=(value:number)=>w.app.withTenant(A,s=>s.query("UPDATE fundacao.compute_pools SET min_processes=$2 WHERE tenant_id=$1 AND state='ready'",[A,value]));
  await minimum(1);
  const refused=await call('POST',url,{},'ana',headers);assert.equal(refused.statusCode,429,refused.body);assert.equal(refused.json().details[0].field,'compute.capacity');
  assert.deepEqual((await assets()).rows,prior.rows,'no orphaned output asset');
  assert.equal((await call('GET','/v1/catalogs/workspace/schemas/default/tables/rt11_visual_prep')).statusCode,404);
  assert.deepEqual((await call('GET',url)).json().items,[]);
  // Idle Pool (DAT-248, DAT-366): the same call orders idle people to stop and accept without returning 429 to the person.
  await minimum(0);
  const accepted=await call('POST',url,{},'ana',headers);assert.equal(accepted.statusCode,202,accepted.body);
  const states=await w.app.withTenant(A,s=>s.query('SELECT pool_id,engine_id,state FROM fundacao.compute_pools WHERE tenant_id=$1 ORDER BY engine_id,pool_id',[A]));
  assert.deepEqual(states.rows.map(r=>r.state),['draining','draining','stopped','starting'],'os ociosos param e só o pool da receita liga: '+JSON.stringify(states.rows));
  const replay=await call('POST',url,{},'ana',headers);assert.equal(replay.statusCode,202,replay.body);assert.equal(replay.json().ref.id,accepted.json().ref.id);
  assert.equal((await call('GET',url)).json().items.length,1);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT 1 FROM dados.table_names WHERE tenant_id=$1 AND table_name=$2',[A,'rt11_visual_prep']))).rowCount,1);
  // A budget refusal is different: it does not release pools or create output.
  await w.app.withTenant(A,s=>s.query("UPDATE fundacao.compute_pools SET state='ready',budget=jsonb_set(budget,'{cpuMillis}','100') WHERE tenant_id=$1 AND engine_id='python-data'",[A]));
  const second=await call('POST','/v1/visual-preparations',{...doc,name:'Budget refusal',document:{...doc.document,nodes:doc.document.nodes.map(n=>n.type==='output'?{...n,config:{destination:'workspace.default.denied_budget'}}:n)}});assert.equal(second.statusCode,201,second.body);
  const over=await call('POST',`/v1/visual-preparations/${second.json().id}/runs`,{},'ana',{'if-match':`"${second.json().revision}"`});assert.equal(over.statusCode,429,over.body);assert.equal(over.json().details[0].field,'body.budget.cpuMillis');
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT 1 FROM dados.table_names WHERE tenant_id=$1 AND table_name=$2',[A,'denied_budget']))).rowCount,0);
 }finally{await api.close();await w.close();keys.forEach((k,n)=>{if(before[n]===undefined)delete process.env[k];else process.env[k]=before[n];});}
});
