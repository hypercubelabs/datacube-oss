// PG and real services; physical execution and external transportation are not exercised here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import { digest,Refusal } from '@datacube/contracts-ts';
import type { JobCreateRequest } from '@datacube/contracts-ts';
import { grantMembership,revokeMembership,servicePrincipalPermissionTarget } from '@datacube/identity';
import { createNotebooksService } from '@datacube/notebooks';
import { createPermissionsService,operationsFor,PermissionDenied,publishPolicy } from '@datacube/policy';
import { createPipelinesService } from '@datacube/pipelines';
import { createNotificationsService } from '../../../notifications/src/service.ts';
import { notificationVault } from '../../../notifications/src/vault.ts';
import { createSecrets,keyEntryOf } from '@datacube/secrets';
import { adminContext,testBudget } from '@datacube/runs/testing';
import { A,WS,buildWorld,identityOf,ordersSchema } from '../../../queries/test/pg/world.ts';
import { must } from '../../../runs/test/pg/world.ts';
import { createJobsService } from '../../src/service.ts';

test('J-A: Authorized executable, captured parameters, competition, timeout and durable events',async()=>{
 const w=await buildWorld(),ctx={requestId:'job-settings'},who=identityOf(A,'ana',{groups:['analysts','admin','users']}),bob=identityOf(A,'bob');
 const policy={versionKey:w.policyKey,now:()=>w.clock.current},run=<T>(fn:Parameters<typeof w.app.withTenant<T>>[1])=>w.app.withTenant(A,fn);
 const pipelines=createPipelinesService({policy,runs:w.runs.runs,catalog:w.catalog,now:()=>w.clock.current});
 let jobs:ReturnType<typeof createJobsService>;
 const notifications=createNotificationsService({policy,vault:notificationVault(createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]}})),transport:{validate(){}},source:{async read(s,i,source,c){
   if(source.kind!=='job'||!source.runId||!source.event)return null;
   const event=await jobs.notificationEvent(s,i,source.id,source.runId,source.event,c);
   return event?{name:event.name,state:event.state,link:'/#/jobs/'+source.id+'?run='+source.runId}:null;
 }}});
 jobs=createJobsService({policy,runs:w.runs.runs,queries:w.queries,pipelines,now:()=>w.clock.current,notifications:{check:(s,i,id,c)=>notifications.checkUse(s,i,id,c),enqueue:(s,i,destinationId,id,runId,event,key,c)=>notifications.enqueue(s,i,{destinationId,source:{kind:'job',id,runId,event}},key,c)}});
 try{
  await run(async s=>{
   for(const [subjectId,subjectKind,groups] of [['ana','human',['analysts','admin']],['bob','human',['analysts']],['svc-job','service',['analysts','users']]] as const)await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId,subjectKind,groups:[...groups]});
   await publishPolicy(s,adminContext(A,WS),{policyId:'notification-admin',workspaceId:WS,subject:{kind:'group',id:'admin'},resource:{kind:'project'},operations:['read','create','write','delete']});
  });
  const ds=await w.dataset(A,'settings-orders',ordersSchema);await w.allow(A,[{id:ds.id,columns:['id','region','amount']}]);
  const schema={schemaVersion:'v1',columns:[{name:'region',type:'string',nullable:false}]};
  const query=await run(async s=>unwrap(await w.queries.save(s,who,{queryId:'settings-query',sql:`SELECT id FROM "${ds.id}" WHERE region=:region`,dialect:'duckdb',parameters:{schema,schemaDigest:digest(schema)},datasets:[ds.snapshot.resource]},'settings-query',ctx)));
  const task={id:'query',kind:'query' as const,query:{...query.ref,kind:'query' as const},parameters:{region:{type:'string' as const,value:'task'}},budget:{...testBudget,memoryBytes:268435456}};
  const body:JobCreateRequest={name:'Configuração',schedule:null,tasks:[task],parameters:[{name:'region',default:'job'},{name:'unused',default:'not passed'}],queue:{enabled:true},maxConcurrentRuns:1,compute:{kind:'pool',poolId:w.duck[A]!.poolId}};
  const job=must(await run(s=>jobs.create(s,who,body,'create',ctx)));
  await run(s=>publishPolicy(s,adminContext(A,WS),{policyId:'job-write-only',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'job',id:job.ref.id},operations:['write']}));
  assert.equal((await run(s=>jobs.update(s,bob,job.ref.id,{...body,runAs:'bob'},1,'write-only',ctx))).ok,false);
  const first=must(await run(s=>jobs.start(s,who,job.ref.id,1,'first',ctx))),second=must(await run(s=>jobs.start(s,who,job.ref.id,1,'second',ctx)));
  assert.equal(first.state,'running');assert.equal(second.state,'queued');assert.equal(second.tasks.length,0);assert.equal(second.startedAt,null);
  const captured=(await run(s=>s.query('SELECT spec,pool_id FROM fundacao.runs WHERE run_id=$1',[first.tasks[0]!.execution!.id]))).rows[0]!;
  assert.deepEqual(captured.spec.parameters,{region:{type:'string',value:'job'}});assert.equal(captured.pool_id,w.duck[A]!.poolId);
  const edited=must(await run(s=>jobs.update(s,who,job.ref.id,{...body,parameters:[{name:'region',default:'edited'}]},1,'edit',ctx)));
  await run(s=>jobs.cancelRun(s,who,job.ref.id,first.ref.id,edited.revision,'cancel',ctx));await run(s=>jobs.tick(s,ctx));
  const activated=must(await run(s=>jobs.getRun(s,who,job.ref.id,second.ref.id,ctx)));assert.equal(activated.state,'running');assert.equal(activated.parameters?.region,'job');
  await run(s=>jobs.cancelRun(s,who,job.ref.id,second.ref.id,edited.revision,'cancel-second',ctx));
  const zero=must(await run(s=>jobs.create(s,who,{...body,maxConcurrentRuns:0},'zero',ctx)));
  assert.equal(must(await run(s=>jobs.start(s,who,zero.ref.id,1,'skip',ctx))).state,'skipped');
  assert.equal((await run(s=>jobs.update(s,who,job.ref.id,{...body,runAs:'svc-job'},edited.revision,'no-use',ctx))).ok,false,'admin does not replace use');
  const permissions=createPermissionsService(policy,{target:(s,ws,_kind,id)=>servicePrincipalPermissionTarget(s,ws,id)});
  assert.ok(await run(s=>permissions.get(s,bob,'service_principal','svc-job',ctx)) instanceof PermissionDenied);
  const permission=await run(s=>permissions.get(s,who,'service_principal','svc-job',ctx));assert.ok(!(permission instanceof PermissionDenied));
  const granted=await run(s=>permissions.put(s,who,'service_principal','svc-job',{changes:[{principal:{kind:'human',id:'ana'},level:'use'}]},permission.etag,'grant-use',ctx));assert.ok(!(granted instanceof PermissionDenied));
  const asService=must(await run(s=>jobs.update(s,who,job.ref.id,{...body,runAs:'svc-job'},edited.revision,'as-service',ctx)));
  const serviceRun=must(await run(s=>jobs.start(s,who,job.ref.id,asService.revision,'service-run',ctx)));
  assert.equal(serviceRun.runAs,'svc-job');assert.equal((await run(s=>s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1',[serviceRun.tasks[0]!.execution!.id]))).rows[0]!.spec.principal.subjectId,'svc-job');
  await run(s=>jobs.cancelRun(s,who,job.ref.id,serviceRun.ref.id,asService.revision,'cancel-service',ctx));
  const revoked=must(await run(s=>jobs.start(s,who,job.ref.id,asService.revision,'revoke-service-use',ctx)));
  const useGrant=granted.grants.find(g=>g.principal.id==='ana'&&g.level==='use')!;
  await run(s=>permissions.put(s,who,'service_principal','svc-job',{changes:[{principal:{kind:'human',id:'ana'},policyId:useGrant.policyId,level:null}]},granted.etag,'revoke-use',ctx));
  await run(s=>jobs.tick(s,ctx));
  assert.equal(must(await run(s=>jobs.getRun(s,who,job.ref.id,revoked.ref.id,ctx))).state,'failed');
  const d=await run(s=>notifications.create(s,who,{name:'Destino de teste',type:'webhook',config:{type:'webhook',url:'https://test.invalid/notify'}},'destination',ctx));
  const timed=must(await run(s=>jobs.create(s,who,{...body,name:'Nome'.repeat(1024),description:'D'.repeat(27700),health:{rules:[{metric:'RUN_DURATION_SECONDS',op:'GREATER_THAN',value:1}]},timeoutSeconds:3,notifications:{onStart:[d.id],onFailure:[d.id],onDurationWarning:[d.id]}},'timed',ctx)));
  const timedRun=must(await run(s=>jobs.start(s,who,timed.ref.id,1,'timed-run',ctx)));
  w.clock.current=new Date(w.clock.current.getTime()+2000);await run(s=>jobs.tick(s,ctx));
  w.clock.current=new Date(w.clock.current.getTime()+2000);await run(s=>jobs.tick(s,ctx));
  assert.equal(must(await run(s=>jobs.getRun(s,who,timed.ref.id,timedRun.ref.id,ctx))).state,'timed_out');
  const deliveries=(await run(s=>s.query("SELECT source FROM acoes.notification_deliveries WHERE source->>'runId'=$1",[timedRun.ref.id]))).rows;
  assert.deepEqual(deliveries.map(r=>r.source.event).sort(),['onDurationWarning','onFailure','onStart']);
  await run(s=>jobs.tick(s,ctx));assert.equal((await run(s=>s.query("SELECT count(*)::int n FROM acoes.notification_deliveries WHERE source->>'runId'=$1",[timedRun.ref.id]))).rows[0]!.n,3);
  const event=await run(s=>jobs.notificationEvent(s,who,timed.ref.id,timedRun.ref.id,'onStart',ctx));assert.equal(event?.state,'running');
  assert.equal(event?.name.length,200);
  await assert.rejects(run(s=>s.query("UPDATE jobs.job_runs SET events='{}' WHERE run_id=$1",[timedRun.ref.id])),/imutável/);
  assert.equal(await run(s=>jobs.notificationEvent(s,bob,timed.ref.id,timedRun.ref.id,'onStart',ctx)),null);
  assert.equal((await run(s=>jobs.create(s,who,{...body,notifications:{onStart:['missing']}},'missing-destination',ctx))).ok,false);
  // J-B: timeout by attempt, interval, disabled task and outbox without duplication.
  const retryJob=must(await run(s=>jobs.create(s,who,{...body,tasks:[{...task,id:'disabled',disabled:true},{...task,timeoutSeconds:1,retries:{max:1,minIntervalSeconds:5,retryOnTimeout:true},notifications:{onStart:[d.id],onFailure:[d.id],alertOnLastAttempt:true}}]},'task-retries',ctx)));
  const retryRun=must(await run(s=>jobs.start(s,who,retryJob.ref.id,1,'task-retries-run',ctx)));
  assert.equal(retryRun.tasks[0]!.state,'skipped');assert.equal(retryRun.tasks[0]!.execution,null);
  const readRetry=async()=>must(await run(s=>jobs.getRun(s,who,retryJob.ref.id,retryRun.ref.id,ctx)));
  w.clock.current=new Date(w.clock.current.getTime()+2000);await run(s=>jobs.tick(s,ctx));
  assert.equal((await readRetry()).tasks[1]!.state,'retry_wait');
  w.clock.current=new Date(w.clock.current.getTime()+4000);await run(s=>jobs.tick(s,ctx));
  assert.equal((await readRetry()).tasks[1]!.attempt,1);
  w.clock.current=new Date(w.clock.current.getTime()+2000);await run(s=>jobs.tick(s,ctx));
  const retrying=await readRetry();assert.equal(retrying.tasks[1]!.attempt,2);assert.notEqual(retrying.tasks[1]!.execution!.id,retryRun.tasks[1]!.execution!.id);
  w.clock.current=new Date(w.clock.current.getTime()+2000);await run(s=>jobs.tick(s,ctx));
  assert.equal((await readRetry()).state,'failed');assert.equal((await readRetry()).tasks[1]!.state,'timed_out');
  const taskDeliveries=(await run(s=>s.query("SELECT source FROM acoes.notification_deliveries WHERE source->>'runId'=$1",[retryRun.ref.id]))).rows;
  assert.equal(taskDeliveries.length,3);assert.equal(taskDeliveries.filter(r=>r.source.event.endsWith('onFailure')).length,1);
  await run(s=>jobs.tick(s,ctx));assert.equal((await run(s=>s.query("SELECT count(*)::int n FROM acoes.notification_deliveries WHERE source->>'runId'=$1",[retryRun.ref.id]))).rows[0]!.n,3);
  await assert.rejects(run(s=>s.query("UPDATE jobs.task_attempts SET target='{}' WHERE run_id=$1",[retryRun.ref.id])),/permission denied/);
  await assert.rejects(run(s=>s.query("UPDATE jobs.task_attempts SET document=jsonb_set(document,'{execution}', 'null') WHERE run_id=$1",[retryRun.ref.id])),/imutável/);
  assert.equal((await w.app.withTenant('tenant-b',s=>s.query('SELECT * FROM jobs.task_attempts'))).rowCount,0);
  const selfJob=must(await run(s=>jobs.create(s,who,body,'membership-job',ctx)));
  const selfRun=must(await run(s=>jobs.start(s,who,selfJob.ref.id,1,'membership-run',ctx)));
  const child=selfRun.tasks[0]!.execution!.id;
  assert.equal(await run(s=>w.runs.runs.cancelRevoked(s,WS,child,{subjectId:'ana',subjectKind:'human'},ctx)),null);
  await run(s=>revokeMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'ana'}));
  assert.equal(await run(s=>w.runs.runs.cancelRevoked(s,WS,child,{subjectId:'bob',subjectKind:'human'},ctx)),null);
  await run(s=>jobs.tick(s,ctx));
  const cleaned=(await run(s=>s.query('SELECT state,failure_code FROM jobs.job_runs WHERE run_id=$1',[selfRun.ref.id]))).rows[0]!;
  assert.deepEqual(cleaned,{state:'failed',failure_code:'policy_revoked'});
  assert.equal((await run(s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[child]))).rows[0]!.state,'canceled');

 }finally{await w.close();}
});

test('DAT-322: Validation and saving of execution confers the assignment without blocking metadata',async()=>{
 const w=await buildWorld();
 const ctx={requestId:'job-execution-author'};
 const owner=identityOf(A,'ana',{groups:['admin','users']});
 const manager=identityOf(A,'bob');
 const policy={versionKey:w.policyKey,now:()=>w.clock.current};
 const run=<T>(fn:Parameters<typeof w.app.withTenant<T>>[1])=>w.app.withTenant(A,fn);
 const pipelines=createPipelinesService({policy,runs:w.runs.runs,catalog:w.catalog});
 const notebooks=createNotebooksService({policy,runs:w.runs.runs,catalog:w.catalog,queries:w.queries,cursorKey:w.policyKey});
 const jobs=createJobsService({
  policy,pipelines,runs:w.runs.runs,queries:w.queries,catalog:w.catalog,notebooks,
  notifications:{
   async check(){throw new Error('no external destination in this test');},
   async enqueue(){throw new Error('no execution in this test');},
   async checkMail(){},
  },
 });
 try{
  await run(async s=>{
   await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:['admin','users']});
   await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'bob',subjectKind:'human',groups:[]});
   await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'svc-execution',subjectKind:'service',groups:[]});
  });
  const allowService=(id:string)=>run(s=>publishPolicy(s,adminContext(A,WS),{
   policyId:'use-execution-'+id,workspaceId:WS,subject:{kind:'human',id},
   resource:{kind:'service_principal',id:'svc-execution'},operations:['use'],
  }));
  await allowService('ana');
  const notebookPath=await run(async s=>{
   const admin=adminContext(A,WS);
   const actor={principal:admin.actor,requestId:ctx.requestId};
   const {sharedId}=await ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},actor);
   await ensureWorkspaceHome(s,WS,{subjectId:'bob',email:'bob@example.invalid'},actor);
   await publishPolicy(s,admin,{policyId:'dat322-notebook-create',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'notebook'},operations:['create']});
   await publishPolicy(s,admin,{policyId:'dat322-shared-write',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'folder',id:sharedId},operations:['write']});
   const notebook=unwrap(await notebooks.create(s,owner,{
    name:'Ensaio DAT-322',parentId:sharedId,language:'python',cells:[{id:'nota',kind:'markdown',source:'Dados fictícios'}],
   },'dat322-notebook',ctx));
   await publishPolicy(s,admin,{policyId:'dat322-notebook-read',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'notebook',id:notebook.ref.id},operations:['read']});
   return '/Shared/'+notebook.asset.name;
  });
  const definition:JobCreateRequest={
   name:'Ensaio de definição',schedule:null,runAs:'svc-execution',
   tasks:[{id:'notebook',kind:'notebook',notebook:{path:notebookPath,source:'WORKSPACE'}}],
  };
  const job=must(await run(s=>jobs.create(s,owner,definition,'dat322-create',ctx)));
  const id=job.ref.id;
  assert.deepEqual(job.tasks[0]!.runtime,{name:'python-3.12',version:'1'});
  await run(s=>s.query('UPDATE jobs.jobs SET definition=$2 WHERE job_id=$1',[id,JSON.stringify(definition)]));
  await run(s=>publishPolicy(s,adminContext(A,WS),{
   policyId:'manage-execution-job',workspaceId:WS,subject:{kind:'human',id:'bob'},
   resource:{kind:'job',id},operations:operationsFor('job','manage'),
  }));
  const authors=async()=> (await run(s=>s.query(
   'SELECT definition, run_as_author, notification_author FROM jobs.jobs WHERE job_id=$1',[id],
  ))).rows[0]!;
  const metadata:JobCreateRequest={...definition,description:'Descrição revisada',emailNotifications:{onFailure:['fictional@example.invalid']}};
  assert.equal(await run(s=>jobs.check(s,manager,metadata,ctx,id)),null);
  let edited=must(await run(s=>jobs.update(s,manager,id,metadata,job.revision,'dat322-metadata',ctx)));
  const afterMetadata=await authors();
  assert.equal(afterMetadata.run_as_author.subjectId,'ana');
  assert.equal(afterMetadata.notification_author.subjectId,'bob');
  assert.deepEqual(afterMetadata.definition.tasks,definition.tasks);

  const execution={...metadata,parameters:[{name:'periodo',default:'teste'}]};
  assert.equal((await run(s=>jobs.check(s,manager,execution,ctx,id)))?.status,403);
  const denied=await run(s=>jobs.update(s,manager,id,execution,edited.revision,'dat322-execution',ctx));
  assert.ok(!denied.ok);
  assert.equal(denied.refusal.status,403);
  assert.match(denied.refusal.extras?.message??'',/runs as an identity that you cannot use/);
  assert.equal(must(await run(s=>jobs.get(s,owner,id,ctx))).revision,edited.revision);

  const ghost=await run(s=>jobs.check(s,manager,{...metadata,runAs:'svc-inexistente'},ctx,id));
  assert.equal(ghost?.status,404);

  await allowService('bob');
  // DAT-342: Without reading the target of the task, the name changes; the execution does not.
  // Reading comes from the policy of notebook and folders to it; all win and then come back.
  const bobReads=(await run(s=>s.query<{policy_id:string;resource_kind:string;resource_id:string}>(
   "SELECT policy_id,resource_kind,resource_id FROM fundacao.effective_policies WHERE workspace_id=$1 AND subject_id='bob' AND resource_kind IN ('notebook','folder')",[WS]))).rows;
  const setReads=(expiresAt?:Date)=>run(async s=>{
   for(const row of bobReads)await publishPolicy(s,adminContext(A,WS),{policyId:row.policy_id,workspaceId:WS,subject:{kind:'human',id:'bob'},
    resource:{kind:row.resource_kind,id:row.resource_id},operations:['read'],...(expiresAt?{expiresAt}:{})});
  });
  await setReads(new Date(0));
  const renamed:JobCreateRequest={...metadata,name:'Nome novo'};
  assert.equal(await run(s=>jobs.check(s,manager,renamed,ctx,id)),null);
  edited=must(await run(s=>jobs.update(s,manager,id,renamed,edited.revision,'dat342-rename',ctx)));
  assert.equal(edited.name,'Nome novo');
  assert.deepEqual((await authors()).definition.tasks,definition.tasks);
  assert.equal((await authors()).run_as_author.subjectId,'ana');
  const unread=await run(s=>jobs.update(s,manager,id,execution,edited.revision,'dat342-execution',ctx));
  assert.ok(!unread.ok);
  assert.equal(unread.refusal.status,404);
  assert.match(unread.refusal.extras?.message??'',/task "notebook" uses an item/);
  await setReads();
  assert.equal(await run(s=>jobs.check(s,manager,execution,ctx,id)),null);
  const updated=must(await run(s=>jobs.update(s,manager,id,execution,edited.revision,'dat322-execution',ctx)));
  assert.equal(updated.revision,edited.revision+1);
  assert.deepEqual(updated.tasks[0]!.runtime,{name:'python-3.12',version:'1'});
  assert.equal((await authors()).run_as_author.subjectId,'bob');
 }finally{await w.close();}
});
