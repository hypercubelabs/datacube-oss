import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy,operationsFor } from '@datacube/policy';
import { adminContext,requestFor } from '@datacube/runs/testing';
import { createJobScanner,createJobsScheduler } from '@datacube/jobs';
import { A,WS,buildRunsWorld } from './runs-world.ts';

test('K-C/K-D: first query wakes up, two leases respect max, scheduler off without screen reading',async()=>{
 const env={...process.env};process.env.DATACUBE_COMPUTE_MEMORY_BYTES=String(512*1024**2);process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS='2';process.env.DATACUBE_MAX_PARALLEL='2';
 const w=await buildRunsWorld(),ana=await w.user('ana'),ctx=adminContext(A,WS),headers=(key:string,etag?:string)=>({'idempotency-key':key,...(etag?{'if-match':etag}:{})});
 const scanner=createJobScanner({connectionString:w.testDb.systemUrl});
 try{
  await w.app.withTenant(A,async s=>{
   for(const [id,ops] of [['create',['create']],['pool-default',operationsFor('compute_pool','manage')]] as const)await publishPolicy(s,ctx,{workspaceId:WS,policyId:'ondemand-'+id,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id},operations:[...ops]});
  });
  const old=await w.req('GET','/v1/compute-pools/pool-default',ana);
  assert.equal((await w.req('POST','/v1/compute-pools/pool-default/stop',ana,{headers:headers('stop-original',old.headers.etag)})).status,200);
  const created=await w.req('POST','/v1/compute-pools',ana,{headers:headers('create'),body:{engineId:'python-sandbox',name:'On demand',profile:{memoryBytes:128*1024**2,cpuMillis:10000,timeoutSeconds:60},maxConcurrentRuns:2,maxQueuedRuns:10,autoStopMinutes:1}});
  assert.equal(created.status,201,created.raw);const id=created.body.ref.id;
  const request=requestFor({tenantId:A,workspaceId:WS,kind:'action',id:'fn-sum',version:'1'},w.seeded[A]!.runtime,{budget:{timeoutSeconds:60}});
  const first=await w.req('POST','/v1/runs',ana,{body:request,headers:headers('first-query')});assert.equal(first.status,202,first.raw);
  const state=async()=> (await w.testDb.admin.query('SELECT state FROM fundacao.compute_pools WHERE tenant_id=$1 AND pool_id=$2',[A,id])).rows[0].state;
  assert.equal(await state(),'starting');
  assert.ok((await scanner.tenants(w.clock.current)).includes(A));
  const scheduler=createJobsScheduler({db:w.app,scanner,schedulables:[{kind:'compute',tick:(s,c)=>w.runs.reconcile(s,c)}],now:()=>w.clock.current});
  await scheduler.tick();assert.equal(await state(),'ready');
  w.advance(1);const second=await w.req('POST','/v1/runs',ana,{body:request,headers:headers('parallel-query')});assert.equal(second.status,202,second.raw);
  w.advance(1);const third=await w.req('POST','/v1/runs',ana,{body:request,headers:headers('queued-query')});assert.equal(third.status,202,third.raw);
  const actor={subjectId:'svc-dispatcher',workerId:'on-demand-test'};
  const claims=[];
  for(let n=0;n<2;n++){const claim=await w.app.withTenant(A,s=>w.runs.claim(s,actor,{requestId:'parallel-'+n,availableMemoryBytes:256*1024**2}));assert.ok(claim);claims.push(claim);}
  assert.equal(await w.app.withTenant(A,s=>w.runs.claim(s,actor,{requestId:'max-bound'})),null);
  assert.equal((await w.testDb.admin.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[third.body.ref.id])).rows[0].state,'queued');
  const released=claims.shift()!;
  await w.app.withTenant(A,s=>w.runs.finish(s,actor,WS,released.run.ref.id,{attemptId:released.attempt.id,fencingToken:released.attempt.lease!.fencingToken,outcome:'user_error'},{requestId:'release-slot'}));
  const next=await w.app.withTenant(A,s=>w.runs.claim(s,actor,{requestId:'freed-slot'}));assert.ok(next);assert.equal(next.run.ref.id,third.body.ref.id);claims.push(next);
  for(const claim of claims)await w.app.withTenant(A,s=>w.runs.finish(s,actor,WS,claim.run.ref.id,{attemptId:claim.attempt.id,fencingToken:claim.attempt.lease!.fencingToken,outcome:'user_error'},{requestId:'finish'}));
  w.advance(61);await scheduler.tick();assert.equal(await state(),'stopped');
  // Just pool reading, no execution, you can't wake him up.
  const bob=await w.user('bob');await w.app.withTenant(A,s=>publishPolicy(s,ctx,{workspaceId:WS,policyId:'bob-view-pool',subject:{kind:'human',id:'bob'},resource:{kind:'compute_pool',id},operations:['read']}));
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{workspaceId:WS,policyId:'bob-definition',subject:{kind:'human',id:'bob'},resource:{kind:'action',id:'fn-sum'},operations:['execute']}));
  assert.equal((await w.req('POST','/v1/runs',bob,{body:request,headers:headers('denied-wake')})).status,404);assert.equal(await state(),'stopped');
  await scheduler.close();
 }finally{await scanner.close();await w.close();for(const key of ['DATACUBE_COMPUTE_MEMORY_BYTES','DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS','DATACUBE_MAX_PARALLEL']){if(env[key]===undefined)delete process.env[key];else process.env[key]=env[key];}}
});
