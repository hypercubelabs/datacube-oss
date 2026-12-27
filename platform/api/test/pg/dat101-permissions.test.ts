// DAT-101 S9: HTTP, signed identity and actual PostgreSQL; does not perform physical workers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdentityService, grantMembership, revokeMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createJobsService } from '@datacube/jobs';
import { createPipelinesService } from '@datacube/pipelines';
import { publishPolicy, operationsFor } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { unwrap } from '@datacube/catalog';
import { adminContext, publishFunction, testBudget } from '@datacube/runs/testing';
import { buildWorld,A,B,WS,identityOf,ordersSchema } from '../../../queries/test/pg/world.ts';
import { buildApp } from '../../src/app.ts';
import permissions from '../../src/modules/permissions.ts';
import jobsModule from '../../src/modules/jobs.ts';
import pipelinesModule from '../../src/modules/pipelines.ts';
import { buildRunsWorld } from './runs-world.ts';
import { registerComputePool, createRunsService } from '@datacube/runs';
const ctx={requestId:'dat101-s9'};

test('job and pipeline: levels, execution as owner, shared history, revocation, CAS and isolation',async()=>{
 const w=await buildWorld(),idp=await TestIdp.start(),policy={versionKey:w.policyKey,now:()=>w.clock.current};
 const runs=createRunsService({policy,now:()=>w.clock.current,outputs:{head:(s,ws,id)=>w.catalog.datasetHead(s,ws,id)}});
 const pipelines=createPipelinesService({catalog:w.catalog,runs,policy,now:()=>w.clock.current});
 const jobs=createJobsService({queries:w.queries,pipelines,runs:w.runs.runs,policy,now:()=>w.clock.current}),errors:unknown[]=[];
 const api=buildApp({modules:[permissions,jobsModule,pipelinesModule],context:{readiness:[],db:w.app,jobs,pipelines,runs:w.runs.runs,security:{identity:createIdentityService({config:idp.config()}),catalog:w.catalog,policy,search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey})}},onError:e=>errors.push(e)});
 try{
  const run=<T>(fn:Parameters<typeof w.app.withTenant<T>>[1])=>w.app.withTenant(A,fn),ana=identityOf(A,'ana');
  await run(async s=>{for(const [id,kind,groups] of [['ana','human',['analysts']],['bob','human',[]],['carol','human',[]],['root','human',['admin']],['svc-s9','service',[]]] as const)await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:id,subjectKind:kind,groups:[...groups]});});
  const tokens:Record<string,string>={};for(const sub of ['ana','bob','carol','root'])tokens[sub]=await idp.token({sub,tenant:A,workspace:WS,scope:'datacube.read'});
  tokens.foreign=await idp.token({sub:'ana',tenant:B,workspace:WS,scope:'datacube.read'});
  let seq=0;const call=(method:'GET'|'POST'|'PUT',url:string,who='ana',body?:unknown,match?:string,key?:string)=>api.inject({method,url,headers:{authorization:`Bearer ${tokens[who]}`,'idempotency-key':key??`s9-${++seq}`,...(match?{'if-match':match}:{})},...(body===undefined?{}:{payload:body as object})});
  const share=async(kind:string,id:string,level:string|null,who='ana',subject='bob')=>{const before=await call('GET',`/v1/permissions/${kind}/${id}`,who);assert.equal(before.statusCode,200,before.body);return call('PUT',`/v1/permissions/${kind}/${id}`,who,{changes:[{principal:{kind:'human',id:subject},level}]},String(before.headers.etag));};
  const data=await w.dataset(A,'S9',ordersSchema);await w.allow(A,[{id:data.id,columns:['id','region','amount']}]);
  const query=await run(async s=>unwrap(await w.queries.save(s,ana,{queryId:'s9-query',sql:`SELECT id FROM "${data.id}"`,dialect:'duckdb',parameters:null,datasets:[data.snapshot.resource]},'s9-query',ctx)));
  const definition={name:'S9 job',schedule:null,tasks:[{id:'query',kind:'query',query:query.ref,parameters:{},budget:{...testBudget,memoryBytes:256*1024**2}}]};
  const created=await call('POST','/v1/jobs','ana',definition);assert.equal(created.statusCode,201,created.body);const job=created.json(),url='/v1/jobs/'+job.ref.id;
  assert.equal((await call('GET',url,'bob')).statusCode,404);
  assert.equal((await share('job',job.ref.id,'view')).statusCode,200);
  assert.equal((await call('GET',url,'bob')).statusCode,200);
  assert.equal((await call('GET','/v1/jobs?limit=1','bob')).json().items[0].ref.id,job.ref.id);
  assert.equal((await call('POST',url+'/runs','bob',{},'"1"')).statusCode,404);
  assert.equal((await share('job',job.ref.id,'manage','bob','carol')).statusCode,403);
  assert.equal((await share('job',job.ref.id,'edit')).statusCode,400);
  assert.equal((await share('job',job.ref.id,'run')).statusCode,200);
  const first=await call('POST',url+'/runs','bob',{},'"1"','same-operator-key');assert.equal(first.statusCode,202,first.body);
  assert.equal((await w.runs.testDb.admin.query("SELECT subject_id FROM fundacao.audit WHERE tenant_id=$1 AND operation='job.run.start' ORDER BY occurred_at DESC LIMIT 1",[A])).rows[0]?.subject_id,'bob');
  const second=await call('POST',url+'/runs','ana',{},'"1"','same-operator-key');assert.equal(second.statusCode,202,second.body);assert.notEqual(first.json().ref.id,second.json().ref.id);
  // Upgrade Fixture: occurrence created by the owner-only format prior to S9.
  // The execution source is immutable (jobs.preserve_repair_context trigger): the old line is simulated with the triggers off only in this transaction.
  await w.runs.testDb.admin.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE jobs.job_runs SET occurrence='manual:legacy-key' WHERE run_id='${String(second.json().ref.id).replace(/'/g,"''")}'; COMMIT;`);
  assert.equal((await call('POST',url+'/runs','ana',{},'"1"','legacy-key')).json().ref.id,second.json().ref.id);
  const executor=(await w.runs.testDb.admin.query('SELECT DISTINCT subject_id FROM fundacao.runs WHERE tenant_id=$1',[A])).rows;assert.deepEqual(executor.map(r=>r.subject_id),['ana']);
  assert.equal((await call('GET',url+'/runs/'+first.json().ref.id,'bob')).statusCode,200);
  assert.equal((await share('job',job.ref.id,null)).statusCode,200);
  assert.equal((await call('GET',url,'bob')).statusCode,404);
  assert.equal((await call('POST',url+'/runs','bob',{},'"1"','same-operator-key')).statusCode,404);
  assert.equal((await call('GET',url,'foreign')).statusCode,404);
  assert.equal((await call('GET',url,'root')).statusCode,200);
  assert.equal((await share('job',job.ref.id,'view','root','carol')).statusCode,200);
  assert.equal((await call('GET','/v1/principals?q=svc-s9')).json().items[0].kind,'service');
  assert.equal((await share('job',job.ref.id,'view','ana','ana')).statusCode,403,'dono fixo');

  // Regular pipeline: the operator does not receive permission in the artefatos/datasets of the owner.
  const draft=await run(async s=>{
   for(const kind of ['pipeline','notebook','runtime','dataset'])await publishPolicy(s,adminContext(A,WS),{policyId:'s9-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','publish','execute'],allowedColumns:['id']});
   const asset=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'pipeline',name:'S9 pipeline',classification:'internal'},'s9-pipe',ctx));
   const output=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name:'S9 saída',classification:'internal'},'s9-output',ctx));
   const schema={schemaVersion:'v1',columns:[{name:'id',type:'string' as const,nullable:false}]};
   const fn=await publishFunction(s,adminContext(A,WS),WS,{kind:'notebook',id:'s9-notebook',source:'def main(p,s):\n    return {}\n',outputs:[{dataset:output.ref.id,schema}]});
   const made=await pipelines.createVersion(s,ana,{pipelineId:asset.ref.id,runtime:w.runs.tenants[A]!.seeded.runtime,steps:[{id:'one',kind:'notebook',definition:fn,dependsOn:[],inputs:[],outputSchema:schema}]},null,'s9-version',ctx);assert.ok(made.ok);const published=await pipelines.publish(s,ana,asset.ref.id,'v1',made.value.revision!,'s9-publish',ctx);assert.ok(published.ok);return published.value;
  });
  assert.equal((await share('pipeline',draft.ref.id,'view')).statusCode,200);
  const pu='/v1/pipelines/'+draft.ref.id;
  const request={version:'v1',parameters:{},budget:testBudget};
  assert.equal((await call('POST',pu+'/executions','bob',request,`"${draft.revision}"`)).statusCode,404);
  assert.equal((await share('pipeline',draft.ref.id,'run')).statusCode,200);
  const started=await call('POST',pu+'/executions','bob',request,`"${draft.revision}"`);assert.equal(started.statusCode,202,started.body);
  const execution=started.json(),raw=(await w.runs.testDb.admin.query('SELECT subject_id,run_as FROM transformacao.pipeline_executions WHERE execution_id=$1',[execution.ref.id])).rows[0];assert.equal(raw.subject_id,'bob');assert.equal(raw.run_as.subjectId,'ana');
  assert.equal((await share('pipeline',draft.ref.id,'view','ana','carol')).statusCode,200);
  assert.equal((await call('GET',pu+'/runs','carol')).json().items[0].ref.id,execution.ref.id);
  assert.equal((await call('GET','/v1/pipelines/executions/'+execution.ref.id,'carol')).statusCode,200);
  assert.equal((await call('POST','/v1/pipelines/executions/'+execution.ref.id+'/advance','carol',{retryFailed:false},'"1"')).statusCode,404);
  assert.equal((await share('pipeline',draft.ref.id,'edit')).statusCode,400);
  const declarative=await run(async s=>{
   for(const kind of ['schema','catalog'])await publishPolicy(s,adminContext(A,WS),{policyId:'s9-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:['read','write']});
   await w.catalog.ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
   return pipelines.declarative.create(s,ana,{name:'S9 declarativo',catalog:'workspace',schema:'default',mode:'triggered',dialect:'sqlite',runtime:w.runs.tenants[A]!.seeded.runtime,budget:testBudget,sources:[{name:'s9_result',sql:'SELECT 1 AS id',dependsOn:[],inputs:[],outputSchema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]}}]},'s9-declarative',ctx);
  });
  assert.equal((await share('pipeline',declarative.id,'run')).statusCode,200);
  const du='/v1/declarative-pipelines/'+declarative.id+'/updates';
  const update=await call('POST',du,'bob',{fullRefresh:false},'"1"');assert.equal(update.statusCode,202,update.body);
  assert.equal((await w.runs.testDb.admin.query('SELECT principal FROM transformacao.declarative_updates WHERE update_id=$1',[update.json().id])).rows[0].principal.subjectId,'ana');
  assert.equal((await call('GET',du+'/'+update.json().id,'bob')).statusCode,200);
  assert.equal((await call('POST',du+'/'+update.json().id+'/stop','bob',{},String(update.headers.etag))).statusCode,202);
  assert.equal((await share('pipeline',draft.ref.id,null)).statusCode,200);
  assert.equal((await call('GET',pu+'/runs','bob')).statusCode,404);
  assert.equal((await share('pipeline',draft.ref.id,'run')).statusCode,200);
  await run(s=>revokeMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'ana'}));
  assert.equal((await call('POST','/v1/pipelines/executions/'+execution.ref.id+'/advance','bob',{retryFailed:false},'"1"')).statusCode,404,'revoke executor blocks advance even with authorised operator');
 }finally{await api.close();await idp.stop();await w.close();assert.deepEqual(errors,[]);}
});

test('Serverless solves single pool: canonical grants, monitor/use, CAS, ambiguity and tenant',async()=>{
 const w=await buildRunsWorld(),a=await w.user('ana'),b=await w.user('bob');
 const envKeys=['DATACUBE_COMPUTE_MEMORY_BYTES','DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS','DATACUBE_MAX_PARALLEL'],oldEnv=envKeys.map(k=>process.env[k]);process.env.DATACUBE_COMPUTE_MEMORY_BYTES=String(16*1024**3);process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS='10';process.env.DATACUBE_MAX_PARALLEL='10';
 try{
  await w.app.withTenant(A,async s=>{
   await publishPolicy(s,adminContext(A,WS),{policyId:'s9-manage-pool',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:'pool-default'},operations:operationsFor('compute_pool','manage')});
   await publishPolicy(s,adminContext(A,WS),{policyId:'s9-engine-bob',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'engine',id:'python-sandbox'},operations:['read']});
  });
  const alias='/v1/permissions/compute_pool/python-sandbox',canonical='/v1/permissions/compute_pool/pool-default';
  assert.equal((await w.req('GET',alias,b)).status,404);
  const put=async(level:string,key:string)=>{const current=await w.req('GET',alias,a);assert.equal(current.status,200,current.raw);return w.req('PUT',alias,a,{body:{changes:[{principal:{kind:'human',id:'bob'},level}]},headers:{'if-match':current.headers.etag,'idempotency-key':key}});};
  assert.equal((await put('view','s9-view')).status,200);
  const aliasDetail=await w.req('GET','/v1/compute-pools/python-sandbox',b);assert.equal(aliasDetail.status,200,aliasDetail.raw);assert.equal(aliasDetail.body.ref.id,'pool-default');
  let pool=await w.req('GET','/v1/compute-pools/pool-default',b);
  assert.equal((await w.req('POST','/v1/compute-pools/pool-default/start',b,{headers:{'if-match':pool.headers.etag,'idempotency-key':'s9-view-start'}})).status,403);
  assert.equal((await put('monitor','s9-monitor')).status,200);
  const common=await w.req('GET',canonical,b);assert.equal(common.status,200,common.raw);assert.equal(common.body.grants.find((g:any)=>g.principal.id==='bob').level,'run','use/monitor v1 aliases');
  const raw=(await w.testDb.admin.query("SELECT resource_id,operations FROM fundacao.effective_policies WHERE policy_id LIKE 'share-%' AND subject_id='bob' AND tenant_id=$1",[A])).rows;assert.deepEqual(raw.map(r=>r.resource_id),['pool-default']);assert.deepEqual(raw[0].operations.sort(),['execute','read']);
  pool=await w.req('GET','/v1/compute-pools/pool-default',b);
  const started=await w.req('POST','/v1/compute-pools/pool-default/start',b,{headers:{'if-match':pool.headers.etag,'idempotency-key':'s9-monitor-start'}});assert.equal(started.status,200,started.raw);
  assert.equal((await w.req('POST','/v1/compute-pools/pool-default/stop',b,{headers:{'if-match':started.headers.etag,'idempotency-key':'s9-monitor-stop'}})).status,403);
  assert.equal((await put('use','s9-use')).status,200);
  assert.equal((await put('edit','s9-bad-level')).status,400);
  assert.equal((await w.req('GET',alias,await w.user('bob',B))).status,404);
  await w.app.withTenant(A,s=>registerComputePool(s,adminContext(A,WS),WS,{poolId:'second-python',engineId:'python-sandbox',state:'stopped',maxConcurrentRuns:1,maxQueuedRuns:1,budget:testBudget}));
  assert.equal((await w.req('GET',alias,a)).status,404,'ambiguity does not choose arbitrary pool');
  assert.equal((await w.req('GET','/v1/compute-pools/python-sandbox',a)).status,404);
  assert.equal((await w.req('GET',canonical,a)).status,200,'explicit id remains valid');
 }finally{envKeys.forEach((key,n)=>{if(oldEnv[n]===undefined)delete process.env[key];else process.env[key]=oldEnv[n];});await w.close();assert.deepEqual(w.unexpected,[]);}
});
