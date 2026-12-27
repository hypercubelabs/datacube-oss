import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerEngine,registerComputePool,getComputePool,compactPoolBudget,legacyCompactPoolBudgets,upgradeCompactPool,updateComputePool,applyComputeReserve,computeMinReady,releaseFixedPool } from '@datacube/runs';
import { publishPolicy,operationsFor } from '@datacube/policy';
import { adminContext,requestFor } from '@datacube/runs/testing';
import { drainIdlePools } from '../../../runs/src/submit.ts';
import { A,WS,buildRunsWorld } from './runs-world.ts';

test('compact: upgrade preserves IDs/estado/customization and Python + DuckDB fit together; third pool is refused',async t=>{
 process.env.DATACUBE_COMPUTE_MEMORY_BYTES=String(512*1024**2);process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS='2';process.env.DATACUBE_MAX_PARALLEL='2';
 const w=await buildRunsWorld();t.after(()=>w.close());const ana=await w.user('ana');
 const ctx=adminContext(A,WS);ctx.actor={...ctx.actor,subjectId:'installation-cli',subjectKind:'service'};
 await w.app.withTenant(A,async s=>{
  await updateComputePool(s,ctx,WS,'pool-default',{state:'stopped'});
  const engine=JSON.parse(readFileSync(new URL('../../../../adapters/engines/duckdb/adapter.json',import.meta.url),'utf8')).engine;
  await registerEngine(s,ctx,WS,engine);
  // The two old installer profiles: 512 MiB memory (before) and 1 MiB output (before shipping in parts up to 16 MiB).
  for(const [id,engineId,legacy] of [['compact-python','python-sandbox',1],['compact-duckdb','duckdb',0],['extra','python-sandbox',0]] as const){
   await registerComputePool(s,ctx,WS,{poolId:id,engineId,state:'stopped',maxConcurrentRuns:1,maxQueuedRuns:10,budget:legacyCompactPoolBudgets[legacy]!});
   await publishPolicy(s,ctx,{policyId:'manage-'+id,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id},operations:operationsFor('compute_pool','manage')});
  }
  for(const id of ['compact-python','compact-duckdb']){
   await upgradeCompactPool(s,ctx,WS,id);
   const first=await getComputePool(s,WS,id);assert(first);assert.equal(first.pool.profile!.memoryBytes,256*1024**2);assert.equal(first.pool.state,'stopped');assert.equal(first.pool.ref.id,id);
   await upgradeCompactPool(s,ctx,WS,id);assert.equal((await getComputePool(s,WS,id))?.revision,first.revision);
   const stored=await s.query<{budget:{outputBytes:number}}>('SELECT budget FROM fundacao.compute_pools WHERE pool_id=$1',[id]);assert.equal(stored.rows[0]!.budget.outputBytes,16*1024**2);
  }
  // Custom profile is not overwritten by the installer.
  await updateComputePool(s,ctx,WS,'compact-python',{budget:{...compactPoolBudget,cpuMillis:30000,memoryBytes:512*1024**2}});
  await upgradeCompactPool(s,ctx,WS,'compact-python');assert.equal((await getComputePool(s,WS,'compact-python'))?.pool.profile!.memoryBytes,512*1024**2);
  await updateComputePool(s,ctx,WS,'compact-python',{budget:compactPoolBudget});await updateComputePool(s,ctx,WS,'extra',{budget:compactPoolBudget});
 });
 // DAT-251: List, detail and all screens read the same name; pool that is not from the installer catalog follows with the identifier.
 const names=new Map((await w.req('GET','/v1/compute-pools',ana)).body.items.map((p:{ref:{id:string};name:string})=>[p.ref.id,p.name]));
 assert.equal(names.get('compact-duckdb'),'Serverless Starter Warehouse');assert.equal(names.get('compact-python'),'Serverless Python 3.12');assert.equal(names.get('extra'),'extra');
 assert.equal((await w.req('GET','/v1/compute-pools/compact-duckdb',ana)).body.name,'Serverless Starter Warehouse');
 for(const id of ['compact-duckdb','compact-python','extra']){
  const url='/v1/compute-pools/'+id,current=await w.req('GET',url,ana);
  const r=await w.req('POST',url+'/start',ana,{headers:{'idempotency-key':'start-'+id,'if-match':current.headers.etag}});
  assert.equal(r.status,id==='extra'?429:200,r.raw);
 }
 const rows=await w.testDb.admin.query("SELECT pool_id,state FROM fundacao.compute_pools WHERE pool_id IN ('compact-python','compact-duckdb') ORDER BY pool_id");assert(rows.rows.every(row=>row.state==='ready'));
 assert.deepEqual(w.unexpected,[]);
});

test('DAT-366: With external databases connected to the default capacity, a Python run starts; old installer fixed pool stops on its own',async t=>{
 process.env.DATACUBE_COMPUTE_MEMORY_BYTES=String(512*1024**2);process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS='2';process.env.DATACUBE_MAX_PARALLEL='2';
 const w=await buildRunsWorld();t.after(()=>w.close());const ana=await w.user('ana');
 const ctx=adminContext(A,WS);ctx.actor={...ctx.actor,subjectId:'installation-cli',subjectKind:'service'};
 const pool=async(id:string)=>(await w.testDb.admin.query('SELECT state,min_processes,auto_stop_minutes FROM fundacao.compute_pools WHERE tenant_id=$1 AND pool_id=$2',[A,id])).rows[0];
 await w.app.withTenant(A,async s=>{
  await updateComputePool(s,ctx,WS,'pool-default',{state:'stopped',maxConcurrentRuns:1,budget:compactPoolBudget});
  await registerEngine(s,ctx,WS,JSON.parse(readFileSync(new URL('../../../../adapters/engines/duckdb/adapter.json',import.meta.url),'utf8')).engine);
  for(const id of ['compact-duckdb','compact-database'])await registerComputePool(s,ctx,WS,{poolId:id,engineId:'duckdb',state:'ready',maxConcurrentRuns:1,maxQueuedRuns:10,budget:compactPoolBudget});
  await applyComputeReserve(s,WS,'compact-duckdb',1,{maxConcurrent:2,memoryBytes:512*1024**2});
 });
 assert.deepEqual(await pool('compact-database'),{state:'ready',min_processes:0,auto_stop_minutes:1});
 // Old facility: the pool of databases was born fixed.
 await w.testDb.admin.query("UPDATE fundacao.compute_pools SET min_processes=1,auto_stop_minutes=0 WHERE tenant_id=$1 AND pool_id='compact-database'",[A]);
 assert.equal(await w.app.withTenant(A,s=>releaseFixedPool(s,WS,'compact-database')),true);
 assert.equal(await w.app.withTenant(A,s=>releaseFixedPool(s,WS,'compact-duckdb')),false,'The reservation is');
 // They both have a live and idle executor.
 for(const id of ['compact-duckdb','compact-database'])await w.testDb.admin.query("INSERT INTO fundacao.compute_processes(tenant_id,workspace_id,process_id,pool_id,worker_id,generation,fingerprint,memory_bytes,state) VALUES ($1,$2,$3,$4,'w','g1','f',268435456,'ready')",[A,WS,'idle-'+id,id]);
 const request=requestFor({tenantId:A,workspaceId:WS,kind:'action',id:'fn-sum',version:'1'},w.seeded[A]!.runtime,{budget:{timeoutSeconds:60}});
 const r=await w.req('POST','/v1/runs',ana,{body:request,headers:{'idempotency-key':'dat-366'}});assert.equal(r.status,202,r.raw);
 assert.equal((await pool('pool-default')).state,'starting');assert.equal((await pool('compact-database')).state,'draining');
});

test('minimum reserve: only in compact-duckdb, respect admin adjustment, off with 0 and not lock other pools',async t=>{
 process.env.DATACUBE_COMPUTE_MEMORY_BYTES=String(512*1024**2);process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS='2';process.env.DATACUBE_MAX_PARALLEL='2';
 const w=await buildRunsWorld();t.after(()=>w.close());
 const ctx=adminContext(A,WS);ctx.actor={...ctx.actor,subjectId:'installation-cli',subjectKind:'service'};
 const cap={maxConcurrent:2,memoryBytes:512*1024**2};
 assert.equal(computeMinReady({}),1);assert.equal(computeMinReady({DATACUBE_COMPUTE_MIN_READY:'0'}),0);assert.equal(computeMinReady({DATACUBE_COMPUTE_MIN_READY:'abc'}),1);assert.equal(computeMinReady({DATACUBE_COMPUTE_MIN_READY:'3'}),1);
 await w.app.withTenant(A,async s=>{
  const engine=JSON.parse(readFileSync(new URL('../../../../adapters/engines/duckdb/adapter.json',import.meta.url),'utf8')).engine;
  await updateComputePool(s,ctx,WS,'pool-default',{state:'stopped'});
  await registerEngine(s,ctx,WS,engine);
  for(const [id,engineId] of [['compact-python','python-sandbox'],['compact-duckdb','duckdb'],['outro','python-sandbox']])
   await registerComputePool(s,ctx,WS,{poolId:id!,engineId:engineId!,state:'stopped',maxConcurrentRuns:1,maxQueuedRuns:10,budget:compactPoolBudget});
  // Register of installer is born with 1 minimum process and no automatic stop of 0; compact-duckdb profile part min 0 / stop 1 (migrations 0056/0057).
  await s.query("UPDATE fundacao.compute_pools SET min_processes=0,auto_stop_minutes=1 WHERE tenant_id=$1 AND pool_id IN ('compact-duckdb','compact-python')",[s.tenantId]);
  // Another pool never wins the reservation.
  assert.equal(await applyComputeReserve(s,WS,'compact-python',1,cap),'unchanged');
  assert.equal((await getComputePool(s,WS,'compact-python'))?.pool.minProcesses,0);
  // Call: min 1, no stop, and as it fits next to the other pools goes up ready for the dispatcher.
  assert.equal(await applyComputeReserve(s,WS,'compact-duckdb',1,cap),'reserved');
  let p=(await getComputePool(s,WS,'compact-duckdb'))!.pool;assert.equal(p.minProcesses,1);assert.equal(p.autoStopMinutes,0);assert.notEqual(p.state,'stopped');
  // Impotent: repeat does not touch the review.
  const rev=(await getComputePool(s,WS,'compact-duckdb'))!.revision;assert.equal(await applyComputeReserve(s,WS,'compact-duckdb',1,cap),'unchanged');assert.equal((await getComputePool(s,WS,'compact-duckdb'))!.revision,rev);
  // Turn it off with 0: stop again in 1 minute and no process.
  assert.equal(await applyComputeReserve(s,WS,'compact-duckdb',0,cap),'released');
  p=(await getComputePool(s,WS,'compact-duckdb'))!.pool;assert.equal(p.minProcesses,0);assert.equal(p.autoStopMinutes,1);
  // No space next to the other active pools, the reservation is marked but the pool is still standing.
  await s.query("UPDATE fundacao.compute_pools SET state='stopped' WHERE tenant_id=$1 AND pool_id='compact-duckdb'",[s.tenantId]);
  await s.query("UPDATE fundacao.compute_pools SET state='ready' WHERE tenant_id=$1 AND pool_id IN ('compact-python','outro')",[s.tenantId]);
  assert.equal(await applyComputeReserve(s,WS,'compact-duckdb',1,cap),'reserved');
  assert.equal((await getComputePool(s,WS,'compact-duckdb'))!.pool.state,'stopped');
  await s.query("UPDATE fundacao.compute_pools SET state='stopped' WHERE tenant_id=$1 AND pool_id IN ('compact-python','outro')",[s.tenantId]);
  // The compact-duckdb reserve does not lock the other pools: idle, it is drained when another pool needs capacity (and returns in the next query, by auto_start).
  await applyComputeReserve(s,WS,'compact-duckdb',1,{maxConcurrent:9,memoryBytes:9*1024**3});
  await s.query("UPDATE fundacao.compute_pools SET state='ready' WHERE tenant_id=$1 AND pool_id='compact-duckdb'",[s.tenantId]);
  await drainIdlePools(s,WS,'outro');
  assert.equal((await s.query("SELECT state FROM fundacao.compute_pools WHERE tenant_id=$1 AND pool_id='compact-duckdb'",[s.tenantId])).rows[0]!.state,'draining');
 });
 // Pool adjusted by a person (audited) is not overwritten, neither turning on nor hanging up.
 const ana=await w.user('ana');
 await w.app.withTenant(A,async s=>{
  await publishPolicy(s,ctx,{policyId:'manage-compact-duckdb',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:'compact-duckdb'},operations:operationsFor('compute_pool','manage')});
 });
 const url='/v1/compute-pools/compact-duckdb',cur=await w.req('GET',url,ana);
 const upd=await w.req('PATCH',url,ana,{headers:{'idempotency-key':'adm-1','if-match':cur.headers.etag},body:{name:'compact-duckdb',profile:{memoryBytes:256*1024**2,cpuMillis:60000,timeoutSeconds:120},maxConcurrentRuns:1,maxQueuedRuns:10,autoStopMinutes:10,minProcesses:0}});
 assert.equal(upd.status,200,upd.raw);
 await w.app.withTenant(A,async s=>{
  assert.equal(await applyComputeReserve(s,WS,'compact-duckdb',1,cap),'admin_owned');
  assert.equal(await applyComputeReserve(s,WS,'compact-duckdb',0,cap),'admin_owned');
  const p=(await getComputePool(s,WS,'compact-duckdb'))!.pool;assert.equal(p.minProcesses,0);assert.equal(p.autoStopMinutes,10);
 });
 assert.deepEqual(w.unexpected,[]);
});
