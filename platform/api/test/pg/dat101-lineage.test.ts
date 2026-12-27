// Public procurement, real capture on admission/claim and privacy after revocation/renamination.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Denied, unwrap, ensureWorkspaceHome } from '@datacube/catalog';
import { isValid } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { buildWorld, A, B, WS, identityOf, ordersSchema, worker, ctx } from '../../../queries/test/pg/world.ts';
import { buildApp } from '../../src/index.ts';

test('S6: dataset root, capture of exact query, filters, masked and reset without resurrecting old reading',async()=>{
 const w=await buildWorld();w.clock.current=new Date();const idp=await TestIdp.start();
 const policy={versionKey:w.policyKey,now:()=>w.clock.current};
 const app=buildApp({context:{readiness:[],db:w.app,runs:w.runs.runs,security:{catalog:w.catalog,policy,identity:createIdentityService({config:idp.config()}),search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:w.policyKey})}}});
 const ana=identityOf(A,'ana'),admin=identityOf(A,'admin',{groups:['admins']});
 try{
  const data=await w.dataset(A,'S6Pedidos',ordersSchema);await w.allow(A,[{id:data.id,columns:['id','region','amount']}]);
  const readOnly='reader';
  await w.app.withTenant(A,async s=>{
   const a=adminContext(A,WS);await grantMembership(s,a,{workspaceId:WS,subjectId:readOnly,subjectKind:'human',groups:[]});
   await grantMembership(s,a,{workspaceId:WS,subjectId:'browser',subjectKind:'human',groups:[]});
   await publishPolicy(s,a,{policyId:'browser-catalog',workspaceId:WS,subject:{kind:'human',id:'browser'},resource:{kind:'catalog',id:'lineage'},operations:['browse']});
   await publishPolicy(s,a,{policyId:'reader-data',workspaceId:WS,subject:{kind:'human',id:readOnly},resource:{kind:'dataset',id:data.id},operations:['read'],allowedColumns:['id']});
   for(const kind of ['catalog','schema'])await publishPolicy(s,a,{policyId:'admin-'+kind,workspaceId:WS,subject:{kind:'human',id:'admin'},resource:{kind},operations:['create','read','write']});
   unwrap(await w.catalog.createCatalog(s,admin,{name:'lineage'},'catalog',ctx));unwrap(await w.catalog.createSchema(s,admin,'lineage',{name:'before'},'schema',ctx));
   await w.catalog.registerTable(s,WS,{catalog:'lineage',schema:'before',table:'orders',datasetId:data.id,createdBy:'admin',now:w.clock.current});
  });
  const sql=`SELECT id FROM "${data.id}"`,save=async(id:string)=>unwrap(await w.app.withTenant(A,s=>w.queries.save(s,ana,{queryId:id,sql,dialect:'duckdb',parameters:null,datasets:[data.snapshot.resource]},'save-'+id,ctx)));
  const query=await save('s6-query'),sameSql=await save('s6-same-sql');
  const start=async(key:string,ref=query.ref)=>{
   const value=await w.app.withTenant(A,s=>w.queries.run(s,ana,{query:ref,parameters:{},inputs:[data.snapshot],budget:{...testBudget,memoryBytes:256*1024*1024,outputBytes:65536}},key,ctx));assert.ok(value.ok,value.ok?'':value.refusal.code);return value.value.run;
  };
  const run=await start('s6-start');
  const token=await idp.token({sub:'ana',tenant:A,workspace:WS,scope:'datacube.read'}),readerToken=await idp.token({sub:readOnly,tenant:A,workspace:WS,scope:'datacube.read'});
  const get=(id:string,query='direction=both',auth=token)=>app.inject({method:'GET',url:`/v1/lineage/${id}?${query}`,headers:{authorization:`Bearer ${auth}`}});
  let response=await get(data.id);assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.json().items,[],'queue does not check reading');
  const claim=await w.app.withTenant(A,s=>w.runs.runs.claim(s,worker,{engineId:w.duck[A]!.engineId,requestId:'s6-claim'}));assert.equal(claim?.run.ref.id,run.ref.id);
  response=await get(data.id);assert.equal(response.statusCode,200,response.body);assert.ok(isValid('LineagePage',response.json()));
  const items=response.json().items;assert.ok(items.filter((v:any)=>v.kind==='run').every((v:any)=>v.name!==v.id));assert.ok(items.some((v:any)=>v.kind==='query'&&v.id===query.ref.id));assert.ok(items.some((v:any)=>v.kind==='run'&&v.id===run.ref.id));assert.ok(!items.some((v:any)=>v.id===sameSql.ref.id),'even SQL does not invent relationship with another query');
  await w.runs.testDb.admin.query('UPDATE fundacao.runs SET definition_ref=NULL WHERE run_id=$1',[run.ref.id]);
  const internal=await get(data.id);assert.equal(internal.statusCode,200,internal.body);
  assert.ok(internal.json().items.some((v:any)=>v.kind==='run'&&v.id===run.ref.id&&v.name.includes('lineage.before.orders')),'internal run must use authorized table name');
  assert.deepEqual((await get(data.id,'direction=both',readerToken)).json().items,[{masked:true,direction:'downstream'}],'alternative name does not release hidden run');
  await w.runs.testDb.admin.query('UPDATE fundacao.runs SET definition_ref=$2 WHERE run_id=$1',[run.ref.id,JSON.stringify(query.ref)]);
  assert.ok(!/SELECT|definitionDigest|parameters|sessionExpiresAt/.test(response.body));
  response=await get(data.id,'direction=upstream');assert.deepEqual(response.json().items,[]);
  response=await get(data.id,'direction=both&type=query');assert.deepEqual(response.json().items.map((v:any)=>v.id),[query.ref.id]);
  response=await get(data.id,'direction=both&since=2999-01-01T00:00:00Z');assert.deepEqual(response.json().items,[]);
  response=await get(data.id,'direction=both&columns=secret');assert.deepEqual(response.json().items,[],'do not infer column used from SQL');
  response=await get(data.id,'direction=both',readerToken);assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.json().items,[{masked:true,direction:'downstream'}]);
  assert.equal((await get(run.ref.id,'direction=both&rootKind=run',readerToken)).statusCode,404);
  const hidden=await w.dataset(A,'S6Privado',ordersSchema);assert.equal((await get(hidden.id)).statusCode,404);assert.equal((await get('does-not-exist')).statusCode,404);
  const bToken=await idp.token({sub:'ana',tenant:B,workspace:WS,scope:'datacube.read'});assert.equal((await get(data.id,'direction=both',bToken)).statusCode,404);
  assert.equal((await get(data.id,'since=not-a-date')).statusCode,400);
  const raw=await w.app.withTenant(A,s=>s.query('SELECT definition_ref FROM fundacao.runs WHERE run_id=$1',[run.ref.id]));assert.equal(raw.rows[0]!.definition_ref.id,query.ref.id);
  const browserToken=await idp.token({sub:'browser',tenant:A,workspace:WS,scope:'datacube.read'});
  response=await get(data.id,'direction=both',browserToken);assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.json().items,[{masked:true,direction:'downstream'}],'BROWSE enough for metadata without releasing query/run');

  // Owners' content in PG fixtures; link uses a run actually submitted and removed.
  const bound=await w.app.withTenant(A,async s=>{
   const a=adminContext(A,WS),folders=await ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:a.actor,requestId:'home'});
   const home=folders.homeId,created:Record<string,string>={};
   for(const kind of ['notebook','pipeline','app']){
    await publishPolicy(s,a,{policyId:'create-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create']});
    const asset=unwrap(await w.catalog.createAsset(s,ana,{kind,name:'S6 '+kind,parent:{tenantId:A,workspaceId:WS,kind:'folder',id:home,version:'current'},classification:'internal'},'asset-'+kind,ctx));created[kind]=asset.ref.id;
   }
   await s.query("INSERT INTO transformacao.notebooks(tenant_id,workspace_id,notebook_id,current_version) VALUES($1,$2,$3,'v1')",[A,WS,created.notebook]);
   await s.query("INSERT INTO transformacao.notebook_executions(tenant_id,workspace_id,notebook_id,execution_id,subject_id,revision,document,plan) VALUES($1,$2,$3,'n-exec','ana',1,'{}',$4)",[A,WS,created.notebook,JSON.stringify([{runId:run.ref.id}])]);
   await s.query("INSERT INTO transformacao.pipelines(tenant_id,workspace_id,pipeline_id,version_no,state,definition,definition_digest,created_by) VALUES($1,$2,$3,1,'published','{}',$4,'ana')",[A,WS,created.pipeline,'sha256:'+'a'.repeat(64)]);
   await s.query("INSERT INTO transformacao.pipeline_executions(tenant_id,workspace_id,execution_id,pipeline_id,version_no,subject_id,request,steps) VALUES($1,$2,'p-exec',$3,1,'ana','{}',$4)",[A,WS,created.pipeline,JSON.stringify([{run:run.ref}])]);
   await s.query("INSERT INTO aplicacoes.applications(tenant_id,workspace_id,app_id,revision,draft) VALUES($1,$2,$3,1,'{\"kind\":\"dashboard\"}')",[A,WS,created.app]);
   await s.query("INSERT INTO aplicacoes.widget_runs(tenant_id,workspace_id,app_id,version,document_digest,widget_id,subject_id,run_id,query_ref) VALUES($1,$2,$3,'v1',$4,'widget','ana',$5,$6)",[A,WS,created.app,'sha256:'+'a'.repeat(64),run.ref.id,JSON.stringify(query.ref)]);
   await s.query("INSERT INTO jobs.jobs(tenant_id,workspace_id,job_id,owner_subject_id,owner_kind,purpose,definition,schedule_state,created_at) VALUES($1,$2,'s6-job','ana','human','interactive','{\"name\":\"S6 Job\"}','none',clock_timestamp())",[A,WS]);
   await s.query("INSERT INTO jobs.job_runs(tenant_id,workspace_id,job_id,run_id,owner_subject_id,occurrence,expected_revision,trigger,tasks,created_at,definition,run_as,run_as_kind,purpose) VALUES($1,$2,'s6-job','s6-job-run','ana','s6',1,'manual',$3,clock_timestamp(),'{}','ana','human','interactive')",[A,WS,JSON.stringify([{taskId:'p',execution:{tenantId:A,workspaceId:WS,kind:'pipeline-execution',id:'p-exec',version:'1'},state:'running'}])]);
   return created;
  });
  response=await get(data.id);for(const kind of ['notebook','pipeline','dashboard','job'])assert.ok(response.json().items.some((v:any)=>v.kind===kind),`${kind}: ${response.body}`);
  for(const [kind,id] of [['notebook',bound.notebook],['pipeline',bound.pipeline],['dashboard',bound.app],['job','s6-job']]){
   const root=await get(id!,`direction=both&rootKind=${kind}`);assert.equal(root.statusCode,200,root.body);assert.ok(root.json().items.some((v:any)=>v.id===data.id&&v.direction==='upstream'),root.body);
   assert.equal((await get(id!,`direction=both&rootKind=${kind}`,readerToken)).statusCode,404);
  }
  // Query answered by the cache (job that repeats a query already round): has no attempt, but read the same table.
  await w.runs.testDb.admin.query(`INSERT INTO fundacao.runs(tenant_id,workspace_id,run_id,state,engine_id,pool_id,subject_id,spec,spec_digest,request_id,trace_id,definition_ref,from_result_cache,cache_origin_run_id,cache_expires_at,finished_at)
    SELECT tenant_id,workspace_id,'s6-cached','succeeded',engine_id,pool_id,subject_id,spec,spec_digest,request_id,trace_id,definition_ref,true,run_id,clock_timestamp()+interval '1 hour',clock_timestamp() FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3`,[A,WS,run.ref.id]);
  await w.runs.testDb.admin.query(`INSERT INTO jobs.jobs(tenant_id,workspace_id,job_id,owner_subject_id,owner_kind,purpose,definition,schedule_state,created_at) VALUES($1,$2,'s6-cached-job','ana','human','interactive','{"name":"S6 Cached"}','none',clock_timestamp())`,[A,WS]);
  await w.runs.testDb.admin.query(`INSERT INTO jobs.job_runs(tenant_id,workspace_id,job_id,run_id,owner_subject_id,occurrence,expected_revision,trigger,tasks,created_at,definition,run_as,run_as_kind,purpose) VALUES($1,$2,'s6-cached-job','s6-cached-run','ana','s6c',1,'manual',$3,clock_timestamp(),'{}','ana','human','interactive')`,[A,WS,JSON.stringify([{taskId:'q',execution:{tenantId:A,workspaceId:WS,kind:'run',id:'s6-cached',version:'1'},state:'succeeded'}])]);
  response=await get('s6-cached-job','direction=both&rootKind=job');assert.equal(response.statusCode,200,response.body);assert.ok(response.json().items.some((v:any)=>v.id===data.id&&v.direction==='upstream'),response.body);
  response=await get(data.id);assert.ok(response.json().items.some((v:any)=>v.kind==='job'&&v.id==='s6-cached-job'),response.body);
  await w.runs.testDb.admin.query("DELETE FROM jobs.job_runs WHERE tenant_id=$1 AND job_id='s6-cached-job'",[A]);await w.runs.testDb.admin.query("DELETE FROM fundacao.runs WHERE tenant_id=$1 AND run_id='s6-cached'",[A]);
  // 1.002 more recent other people runs do not expel the job suit before the root filter.
  await w.runs.testDb.admin.query(`INSERT INTO fundacao.runs(tenant_id,workspace_id,run_id,state,engine_id,pool_id,subject_id,spec,spec_digest,request_id,trace_id)
    SELECT tenant_id,workspace_id,'alien-'||g::text,'preparing',engine_id,pool_id,'ana',spec,spec_digest,request_id,trace_id FROM fundacao.runs CROSS JOIN generate_series(1,1002) g WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3`,[A,WS,run.ref.id]);
  await w.runs.testDb.admin.query(`INSERT INTO fundacao.run_attempts(tenant_id,workspace_id,run_id,attempt_id,number,fencing_token,state,worker_id,claimed_by,issued_at,heartbeat_at,expires_at,deadline_at)
    SELECT tenant_id,workspace_id,'alien-'||g::text,'attempt',1,1,'preparing',worker_id,claimed_by,issued_at+interval '1 day',heartbeat_at,expires_at,deadline_at FROM fundacao.run_attempts CROSS JOIN generate_series(1,1002) g WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3`,[A,WS,run.ref.id]);
  response=await get('s6-job','direction=both&rootKind=job');assert.ok(response.json().items.some((v:any)=>v.id===data.id),response.body);
  // Remove fixtures from others before testing the actual queue (only on disposable PG).
  await w.runs.testDb.admin.query("DELETE FROM fundacao.run_attempts WHERE tenant_id=$1 AND run_id LIKE 'alien-%'",[A]);await w.runs.testDb.admin.query("DELETE FROM fundacao.runs WHERE tenant_id=$1 AND run_id LIKE 'alien-%'",[A]);
  // Rename cleans facts on both ends: including consulting by query/run.
  await w.app.withTenant(A,s=>w.catalog.updateSchemaMetadata(s,admin,'lineage','before',{name:'after'},1,'rename',ctx));
  assert.deepEqual((await get(data.id)).json().items,[]);assert.deepEqual((await get(query.ref.id,'direction=both&rootKind=query')).json().items,[]);assert.deepEqual((await get(run.ref.id,'direction=both&rootKind=run')).json().items,[]);
  // A future updated_at does not transform previous clay into later reading.
  await w.runs.testDb.admin.query("UPDATE fundacao.runs SET updated_at=clock_timestamp()+interval '1 day' WHERE tenant_id=$1 AND run_id=$2",[A,run.ref.id]);
  assert.deepEqual((await get(data.id)).json().items,[]);
  w.clock.current=new Date(Date.now()+1000);
  const next=await start('s6-new');const nextClaim=await w.app.withTenant(A,s=>w.runs.runs.claim(s,worker,{engineId:w.duck[A]!.engineId,requestId:'s6-new-claim'}));assert.equal(nextClaim?.run.ref.id,next.ref.id);
  response=await get(data.id);assert.ok(response.json().items.some((v:any)=>v.id===next.ref.id));assert.ok(!response.json().items.some((v:any)=>v.id===run.ref.id));
  // Repeal is checked for each reading; no cache reuses the title.
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'reader-data',workspaceId:WS,subject:{kind:'human',id:readOnly},resource:{kind:'dataset',id:data.id},operations:['read'],expiresAt:new Date(0)}));
  assert.equal((await get(data.id,'direction=both',readerToken)).statusCode,404);
 }finally{await app.close();await idp.stop();await w.close();}
});
