import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import type { Database } from '../../../../platform/db/src/index.ts';
import { A,B,WS,buildWorld,identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { adminContext, seedDuckdbEngine } from '../../../../platform/runs/src/testing.ts';
import { registerEngine } from '../../../../platform/runs/src/registry.ts';
import { createComputeProcesses } from '../../src/compute-processes.ts';
import { createComputeProcessScanner,acquireComputeHost } from '../../../../platform/runs/src/compute-host.ts';
import { loadProfiles } from '../../src/profiles.ts';
import {createJobScanner,createJobsScheduler} from '../../../../platform/jobs/src/index.ts';
import type { Attached,DockerClient } from '../../src/docker-client.ts';
import type { SandboxArgs } from '../../src/sandbox.ts';

test('Physical Min/Max, fenced bond, pending removal reserve, RLS and exclusive host',async()=>{
 const w=await buildWorld({clock:{current:new Date()},config:{tenantMaxActiveRuns:3}}),scanner=createComputeProcessScanner(w.testDb.systemUrl),lifecycleScanner=createJobScanner({connectionString:w.testDb.systemUrl});
 const scheduler=createJobsScheduler({db:w.app,scanner:lifecycleScanner,schedulables:[{kind:'compute',tick:(s,c)=>w.runs.reconcile(s,c)}],now:()=>w.clock.current});
 const profiles=loadProfiles(fileURLToPath(new URL('../../../../',import.meta.url)),{libs:'trust'}),profile=profiles.find(p=>p.engineId==='python-sandbox')!;
 const containers=new Map<string,{body:any;running:boolean;removed:boolean;handler:(kind:'stdout'|'stderr',chunk:Buffer)=>void;close:()=>void}>();let number=0,refuseRemoval=false;
 const client:DockerClient={ping:async()=>{},create:async(body)=>{const id=(++number).toString(16).padStart(64,'a');containers.set(id,{body,running:false,removed:false,handler:()=>{},close:()=>{}});return id;},
  attach:async id=>{const c=containers.get(id)!;const closed=new Promise<void>(resolve=>{c.close=resolve;});return {closed,onData:handler=>{c.handler=handler;},destroy:()=>c.close(),send:data=>{
   const document=JSON.parse(data.subarray(data.indexOf(10)+1).toString());assert.deepEqual(Object.keys(document).sort(),['prepare','v']);
   const stage=c.body.Cmd.at(-1).endsWith('/duckdb_worker.py')?'engine_initialized':'executor_initialized';
   assert.equal(c.running,true);c.handler('stderr',Buffer.from('DATACUBE_READY '+JSON.stringify({v:1,stage,memoryBytes:document.prepare.memoryBytes,threads:document.prepare.threads})+'\n'));
  }} satisfies Attached;},
  start:async id=>{containers.get(id)!.running=true;},wait:async()=>0,kill:async()=>{},inspect:async id=>({Running:containers.get(id)!.running,OOMKilled:false,ExitCode:0,Error:''}),
  remove:async id=>{if(refuseRemoval)throw Error('remove_failed');const c=containers.get(id)!;c.running=false;c.removed=true;c.close();},listManaged:async()=>[...containers].filter(([,c])=>!c.removed).map(([id])=>id)};
 const manager=createComputeProcesses({db:w.app,scanner,client,profiles,worker:'worker-1',subject:'svc-dispatcher',maxMemoryBytes:256*1024**2,maxProcesses:2});
 try{
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET budget=jsonb_set(budget,'{memoryBytes}','134217728'),min_processes=CASE WHEN tenant_id=$1 THEN 1 ELSE 0 END",[A]);
  await manager.recover();await manager.tick();assert.equal(manager.stats().processes,1);assert.deepEqual(manager.readyPools(B),[]);
  assert.deepEqual(manager.readyPools(A),[{workspaceId:WS,poolId:'pool-default'}]);
  const runs=[];for(let i=0;i<3;i++)runs.push(await w.accepted(A,'physical-'+i));
  await manager.tick();assert.equal(manager.stats().processes,2);
  const claims=[(await w.claim(A))!, (await w.claim(A))!];assert.ok(claims.every(Boolean));assert.equal(await w.claim(A),null);
  const args=(claim:typeof claims[number]):SandboxArgs=>({profile,attempt:claim.attempt.id,worker:'worker-1',memoryBytes:134217728,cpuSeconds:2,outputBytes:4096,timeoutMs:10000,
   job:{source:'',entrypoint:'main',parameters:{},secrets:{}},pool:{tenantId:A,workspaceId:WS,poolId:claim.poolId!,runId:claim.run.ref.id,fencingToken:claim.attempt.lease!.fencingToken}});
  manager.reserveClaim(A,claims[0]!);manager.reserveClaim(A,claims[1]!);assert.deepEqual(manager.readyPools(A),[],'clay reserves the spare before reading entradas/segredos');
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET state='draining' WHERE tenant_id=$1",[A]);await manager.tick();assert.equal(manager.stats().processes,2,'stop drains the reserved clan without killing your executioner');
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET state='ready' WHERE tenant_id=$1",[A]);
  const first=await manager.take(args(claims[0]!)),second=await manager.take(args(claims[1]!));
  assert.notEqual(first.id,second.id);assert.deepEqual(manager.readyPools(A),[]);
  const ledger=await w.testDb.admin.query("SELECT state,run_id,attempt_id,fencing_token FROM fundacao.compute_processes WHERE state='bound'");assert.equal(ledger.rowCount,2);
  for(const c of containers.values())c.running=false;
  await w.testDb.admin.query("UPDATE fundacao.compute_processes SET heartbeat_at=clock_timestamp()-interval '1 minute'");await manager.tick();w.clock.current=new Date();
  const unavailable=await w.app.withTenant(A,s=>w.runs.getComputePoolDetail(s,identityOf(A,'ana'),'pool-default',{}, {requestId:'readiness'}));
  assert.ok(unavailable.ok);assert.equal(unavailable.value.pool.liveState,'unavailable','LESE DOESN\'T MAKE UP HEALTHY PROCESS');
  for(const c of containers.values())if(!c.removed)c.running=true;await manager.tick();
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT * FROM fundacao.compute_processes'))).rowCount,0);
  await assert.rejects(manager.take({...args(claims[0]!),pool:{...args(claims[0]!).pool!,fencingToken:999}}));assert.equal(manager.stats().processes,2);
  await w.testDb.admin.query("UPDATE fundacao.run_attempts SET state='failed',outcome='infra',finished_at=clock_timestamp() WHERE state IN ('preparing','running','committing')");
  await w.testDb.admin.query("UPDATE fundacao.runs SET state='failed',finished_at=clock_timestamp(),failure='{}' WHERE state NOT IN ('succeeded','failed','canceled','expired')");
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET state='draining',stopped_reason='manual' WHERE tenant_id=$1",[A]);
  refuseRemoval=true;await first.remove();assert.equal(manager.stats().processes,2,'fault removal keeps reserve');
  assert.ok((await lifecycleScanner.tenants(w.clock.current)).includes(A));await scheduler.tick();assert.equal((await w.testDb.admin.query('SELECT state FROM fundacao.compute_pools WHERE tenant_id=$1',[A])).rows[0].state,'draining');
  refuseRemoval=false;await first.remove();assert.equal(manager.stats().processes,1);await second.remove();
  assert.ok((await lifecycleScanner.tenants(w.clock.current)).includes(A));await scheduler.tick();assert.equal((await w.testDb.admin.query('SELECT state FROM fundacao.compute_pools WHERE tenant_id=$1',[A])).rows[0].state,'stopped');
  manager.releaseClaim(claims[0]!.attempt.id);manager.releaseClaim(claims[1]!.attempt.id);
  const host=await acquireComputeHost(w.testDb.systemUrl,'same-host',()=>{});try{await assert.rejects(acquireComputeHost(w.testDb.systemUrl,'same-host',()=>{}),/compute_host_owned/);}finally{await host.close();}
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET state='stopped'");await manager.tick();assert.equal(manager.stats().processes,0);
  // Engine without preparing keeps path cold and uses the same budget/inventory.
  await w.testDb.admin.query("UPDATE fundacao.run_attempts SET state='failed',outcome='infra',finished_at=clock_timestamp() WHERE state IN ('preparing','running','committing')");
  await w.testDb.admin.query("UPDATE fundacao.runs SET state='failed',finished_at=clock_timestamp(),failure='{}' WHERE state NOT IN ('succeeded','failed','canceled','expired')");
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET state='ready',runtime_required=false WHERE tenant_id=$1",[A]);
  const legacy={...profile,prepare:undefined},cold=createComputeProcesses({db:w.app,scanner,client,profiles:[legacy],worker:'worker-1',subject:'svc-dispatcher',maxMemoryBytes:256*1024**2,maxProcesses:2});
  try{
   await cold.tick();assert.deepEqual(cold.readyPools(A),[{workspaceId:WS,poolId:'pool-default'}]);
   await w.accepted(A,'cold');
   assert.equal(await w.app.withTenant(A,s=>w.runs.claim(s,{subjectId:'svc-dispatcher',workerId:'worker-1'},{requestId:'wrong-workspace',readyPools:[{workspaceId:'other',poolId:'pool-default'}]})),null);
   const claim=(await w.claim(A))!;cold.reserveClaim(A,claim);const container=await cold.take({...args(claim),profile:legacy});assert.equal(container.active?.(),true);
   cold.invalidate();assert.equal(container.active?.(),false);assert.deepEqual(cold.readyPools(A),[]);await container.remove();cold.releaseClaim(claim.attempt.id);
  }finally{await cold.close();}

  // Stop tick after reading Current, before booking any process.
  const preview=JSON.parse(readFileSync(new URL('../../../../adapters/engines/duckdb-preview/adapter.json',import.meta.url),'utf8'));
  await w.app.withTenant(A,async s=>{
   const ctx=adminContext(A,WS);
   await s.query("UPDATE fundacao.compute_pools SET state='stopped' WHERE tenant_id=$1",[A]);
   await seedDuckdbEngine(s,ctx,WS,{maxConcurrentRuns:1});
   await registerEngine(s,ctx,WS,preview.engine);
   await s.query("UPDATE fundacao.compute_pools SET budget=jsonb_set(budget,'{memoryBytes}','268435456') WHERE tenant_id=$1 AND pool_id='pool-duckdb'",[A]);
  });
  let snapshotRead!:()=>void,resumeTick!:()=>void;
  const snapshot=new Promise<void>(resolve=>{snapshotRead=resolve;});
  const resume=new Promise<void>(resolve=>{resumeTick=resolve;});
  let paused=false;
  const delayedDb:Database={...w.app,async withTenant(tenantId,fn,options){
   const result=await w.app.withTenant(tenantId,fn,options);
   if(!paused){paused=true;snapshotRead();await resume;}
   return result;
  }};
  const channels=createComputeProcesses({db:delayedDb,scanner:{query:async()=>({rows:[{tenant_id:A}]})},client,profiles,
   worker:'worker-1',subject:'svc-dispatcher',maxMemoryBytes:256*1024**2,maxProcesses:1});
  const staleTick=channels.tick(),beforeCreates=number;
  try{
   await snapshot;
   await w.app.withTenant(A,async s=>{
    await s.query("UPDATE fundacao.compute_pools SET state='stopped' WHERE tenant_id=$1 AND pool_id='pool-duckdb'",[A]);
    await s.query("UPDATE fundacao.compute_pools SET engine_id='duckdb-preview',channel='CHANNEL_NAME_PREVIEW',state='starting',runtime_required=true WHERE tenant_id=$1 AND pool_id='pool-duckdb'",[A]);
   });
   resumeTick();
   await staleTick;
   assert.equal(number,beforeCreates,'Old reading doesn\'t reach Docker');
   const state=async()=>(await w.app.withTenant(A,s=>s.query("SELECT state FROM fundacao.compute_pools WHERE tenant_id=$1 AND pool_id='pool-duckdb'",[A]))).rows[0]!.state;
   assert.equal(await state(),'starting','Tick Current does not publish Preview readinss');
   await channels.tick();
   assert.equal(number,beforeCreates+1);
   const prepared=[...containers.values()].at(-1)!;
   assert.deepEqual(prepared.body.Cmd,preview.runtime.command);
   assert.equal(await state(),'ready');
  }finally{resumeTick();await staleTick.catch(()=>{});await channels.close();}
 }finally{refuseRemoval=false;await manager.close();await scanner.close();await scheduler.close();await lifecycleScanner.close();await w.close();}
});
