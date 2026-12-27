// PostgreSQL and real owners; engine completion uses the working protocol without physical executor in this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '@datacube/catalog';
import { digest } from '@datacube/contracts-ts';
import type { JobCreateRequest } from '@datacube/contracts-ts';
import { grantMembership,revokeMembership } from '@datacube/identity';
import { createPipelinesService } from '@datacube/pipelines';
import { adminContext,testBudget } from '@datacube/runs/testing';
import { A,B,WS,buildWorld,identityOf,ordersSchema,worker } from '../../../queries/test/pg/world.ts';
import { must } from '../../../runs/test/pg/world.ts';
import { createJobsService } from '../../src/service.ts';

test('J-C: selection, serialized repairs, immutable identity and history',async()=>{
 const w=await buildWorld(),c={requestId:'job-repair'},who=identityOf(A,'ana'),bob=identityOf(A,'bob');
 const execute=<T>(fn:Parameters<typeof w.app.withTenant<T>>[1])=>w.app.withTenant(A,fn);
 const policy={versionKey:w.policyKey,now:()=>w.clock.current};
 const pipelines=createPipelinesService({policy,runs:w.runs.runs,catalog:w.catalog,now:()=>w.clock.current});
 const jobs=createJobsService({policy,runs:w.runs.runs,queries:w.queries,pipelines,now:()=>w.clock.current});
 try{
  await execute(async s=>{for(const subjectId of ['ana','bob'])await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId,subjectKind:'human',groups:['analysts']});});
  const ds=await w.dataset(A,'repair-orders',ordersSchema);await w.allow(A,[{id:ds.id,columns:['id','region','amount']}]);
  const schema={schemaVersion:'v1',columns:[{name:'region',type:'string',nullable:false}]};
  const query=await execute(async s=>unwrap(await w.queries.save(s,who,{queryId:'repair-query',sql:`SELECT id FROM "${ds.id}" WHERE region=:region`,dialect:'duckdb',parameters:{schema,schemaDigest:digest(schema)},datasets:[ds.snapshot.resource]},'query',c)));
  const task={id:'first',kind:'query' as const,query:{...query.ref,kind:'query' as const},parameters:{},budget:{...testBudget,memoryBytes:268435456}};
  const body:JobCreateRequest={name:'Reparo',schedule:null,parameters:[{name:'region',default:'saved'}],tasks:[{...task,timeoutSeconds:1,retries:{max:1,retryOnTimeout:true}},{...task,id:'second',disabled:true},{...task,id:'third'}]};
  const job=must(await execute(s=>jobs.create(s,who,body,'create',c)));
  const selected=must(await execute(s=>jobs.start(s,who,job.ref.id,1,'only',c,{parameters:{region:'selected'},onlyTasks:['second']})));
  assert.equal(selected.tasks[0]!.taskId,'second');assert.equal(selected.tasks[0]!.state,'running');
  assert.equal((await execute(s=>s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1',[selected.tasks[0]!.execution!.id]))).rows[0]!.spec.parameters.region.value,'selected');
  await assert.rejects(execute(s=>jobs.start(s,who,job.ref.id,1,'only',c,{onlyTasks:['first']})),{code:'idempotency_conflict'});
  await assert.rejects(execute(s=>jobs.start(s,who,job.ref.id,1,'bad-task',c,{onlyTasks:['missing']})),{code:'invalid_schema'});
  await execute(s=>jobs.cancelRun(s,who,job.ref.id,selected.ref.id,1,'cancel-only',c));
  const initial=must(await execute(s=>jobs.start(s,who,job.ref.id,1,'full',c,{parameters:{region:'original'}})));
  const tick=()=>execute(s=>jobs.tick(s,c));
  for(let n=0;n<3;n++){w.clock.current=new Date(w.clock.current.getTime()+2000);await tick();}
  const failed=must(await execute(s=>jobs.getRun(s,who,job.ref.id,initial.ref.id,c)));
  assert.equal(failed.state,'failed');assert.equal(failed.tasks[0]!.attempt,2);
  const updated=must(await execute(s=>jobs.update(s,who,job.ref.id,{...body,parameters:[{name:'region',default:'new-default'}],tasks:[{...body.tasks[0]!,disabled:true},body.tasks[1]!,body.tasks[2]!]},1,'disable-current',c)));
  const repairs=await Promise.allSettled(['repair-a','repair-b'].map(key=>execute(s=>jobs.repair(s,who,job.ref.id,initial.ref.id,{tasks:['first']},updated.revision,key,c))));
  assert.equal(repairs.filter(r=>r.status==='fulfilled').length,1);assert.equal(repairs.filter(r=>r.status==='rejected').length,1);
  const winner=repairs.findIndex(r=>r.status==='fulfilled'),key=winner===0?'repair-a':'repair-b';
  const accepted=must((repairs[winner] as PromiseFulfilledResult<Awaited<ReturnType<typeof jobs.repair>>>).value);
  assert.equal(accepted.ref.id,initial.ref.id);assert.equal(accepted.repairCount,1);assert.equal(accepted.jobRevision,updated.revision+1);
  assert.equal(accepted.tasks[0]!.attempt,3);assert.equal(accepted.parameters?.region,'original');
  assert.equal(accepted.tasks[0]!.state,'running','Repair ignores current disabled of chosen task');
  assert.deepEqual(must(await execute(s=>jobs.repair(s,who,job.ref.id,initial.ref.id,{tasks:['first']},updated.revision,key,c))),accepted);
  await assert.rejects(execute(s=>jobs.repair(s,bob,job.ref.id,initial.ref.id,{tasks:'failed'},accepted.jobRevision!,'bob',c)),{code:'not_found'});
  for(let n=0;n<3;n++){w.clock.current=new Date(w.clock.current.getTime()+2000);await tick();}
  const again=must(await execute(s=>jobs.getRun(s,who,job.ref.id,initial.ref.id,c)));assert.equal(again.state,'failed');assert.equal(again.tasks[0]!.attempt,4,'retry restarts budget per cycle');
  const partial=must(await execute(s=>jobs.repair(s,who,job.ref.id,initial.ref.id,{tasks:['second'],parameters:{region:'repair-only'}},accepted.jobRevision!,'partial',c)));
  assert.equal(partial.tasks.find(t=>t.taskId==='first')!.state,'timed_out');
  const claim=await execute(s=>w.runs.runs.claim(s,worker,c));assert.ok(claim);assert.equal(claim.run.ref.id,partial.tasks.find(t=>t.taskId==='second')!.execution!.id);
  await execute(s=>w.runs.runs.heartbeat(s,worker,WS,claim.run.ref.id,claim.attempt.lease));
  const result={columns:[{name:'id',type:'string',nullable:false}],rows:[['1']]};
  const commit={dataset:claim.run.ref,expectedSnapshotId:null,newSnapshotId:`snapshot-${claim.attempt.id}`,metadataDigest:digest(result),runId:claim.run.ref.id,attemptId:claim.attempt.id,fencingToken:claim.attempt.lease.fencingToken,idempotencyKey:`commit-${claim.attempt.id}`,validatedOutputDigest:digest(result)};
  await execute(s=>w.runs.runs.commit(s,worker,WS,claim.run.ref.id,commit,{...c,key:commit.idempotencyKey,attachment:result}));
  await tick();
  const done=must(await execute(s=>jobs.getRun(s,who,job.ref.id,initial.ref.id,c)));assert.equal(done.state,'succeeded_with_failures');
  assert.deepEqual(must(await execute(s=>jobs.repair(s,who,job.ref.id,initial.ref.id,{tasks:['first']},updated.revision,key,c))),accepted,'Replay old does not admit third repair');
  const original=(await execute(s=>s.query('SELECT definition,repair_number FROM jobs.job_runs WHERE run_id=$1',[initial.ref.id]))).rows[0]!;
  assert.equal(original.definition.parameters[0].default,'original');assert.equal(original.repair_number,2);
  assert.equal((await execute(s=>s.query('SELECT * FROM jobs.run_repairs WHERE run_id=$1',[initial.ref.id]))).rowCount,2);
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT * FROM jobs.run_repairs'))).rowCount,0);
  await assert.rejects(execute(s=>s.query('UPDATE jobs.run_repairs SET context=context')),/permission denied/);
  await assert.rejects(execute(s=>s.query('UPDATE jobs.job_runs SET repair_number=0 WHERE run_id=$1',[initial.ref.id])),/histórico imutável/);
  // Even without remaining link failure, still absent enabled task prevents full success.
  const noTimeout=must(await execute(s=>jobs.update(s,who,job.ref.id,{...body,tasks:[{...task,disabled:true},body.tasks[1]!,body.tasks[2]!] },partial.jobRevision!,'no-timeout',c)));
  const firstOnly=must(await execute(s=>jobs.repair(s,who,job.ref.id,initial.ref.id,{tasks:['first']},noTimeout.revision,'first-only',c)));
  const lastClaim=await execute(s=>w.runs.runs.claim(s,worker,c));assert.ok(lastClaim);
  await execute(s=>w.runs.runs.heartbeat(s,worker,WS,lastClaim.run.ref.id,lastClaim.attempt.lease));
  const lastCommit={...commit,dataset:lastClaim.run.ref,runId:lastClaim.run.ref.id,attemptId:lastClaim.attempt.id,fencingToken:lastClaim.attempt.lease.fencingToken,newSnapshotId:`snapshot-${lastClaim.attempt.id}`,idempotencyKey:`commit-${lastClaim.attempt.id}`};
  await execute(s=>w.runs.runs.commit(s,worker,WS,lastClaim.run.ref.id,lastCommit,{...c,key:lastCommit.idempotencyKey,attachment:result}));await tick();
  const missing=must(await execute(s=>jobs.getRun(s,who,job.ref.id,initial.ref.id,c)));assert.equal(missing.state,'succeeded_with_failures');assert.equal(missing.tasks.some(t=>t.taskId==='third'),false);
  // An old occurrence enters a new repair queue without inheriting the original 48h deadline.
  w.clock.current=new Date(w.clock.current.getTime()+49*3600000);
  const blocker=must(await execute(s=>jobs.start(s,who,job.ref.id,firstOnly.jobRevision!,'occupy',c,{onlyTasks:['second']})));
  const queued=must(await execute(s=>jobs.repair(s,who,job.ref.id,initial.ref.id,{tasks:'failed'},firstOnly.jobRevision!,'missing-third',c)));
  assert.equal(queued.state,'queued');assert.equal(queued.repairCount,4);
  await execute(s=>jobs.cancelRun(s,who,job.ref.id,blocker.ref.id,queued.jobRevision!,'free-slot',c));await tick();
  const resumed=must(await execute(s=>jobs.getRun(s,who,job.ref.id,initial.ref.id,c)));assert.equal(resumed.state,'running');assert.equal(resumed.tasks.find(t=>t.taskId==='third')!.state,'running');
  await execute(s=>jobs.cancelRun(s,who,job.ref.id,initial.ref.id,queued.jobRevision!,'finish-test',c));
  await execute(s=>revokeMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'ana'}));
  await assert.rejects(execute(s=>jobs.repair(s,who,job.ref.id,initial.ref.id,{tasks:'failed'},queued.jobRevision!,'revoked',c)),{code:'not_found'});
  assert.equal((await execute(s=>s.query('SELECT count(*)::int n FROM jobs.run_repairs WHERE run_id=$1',[initial.ref.id]))).rows[0]!.n,4);
 }finally{await w.close();}
});
