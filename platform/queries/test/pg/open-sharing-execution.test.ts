// Real PostgreSQL and DuckDB worker; test own input without external storage/8470.
import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '@datacube/contracts-ts';
import {createOpenSharingRegistry,createOpenSharingDelivery,Denied,unwrap} from '@datacube/catalog';
import {grantMembership} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {adminContext,seedDuckdbEngine,testBudget} from '@datacube/runs/testing';
import {A,WS,buildWorld,identityOf,ordersSchema,worker,ctx} from './world.ts';
import {duck} from './duckdb-real.ts';
const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});

test('OpenSharing SQL: DuckDB calculates only authorised columns in the consumer; suspend cuts result and replay', {timeout:120000},async()=>{
 const w=await buildWorld(),consumer='sharing-consumer',publisher=identityOf(A,'admin',{groups:['admins','admin']}),reader=identityOf(A,'bob',{workspaceId:consumer,groups:['consumers','users']});
 const registry=createOpenSharingRegistry(),delivery=createOpenSharingDelivery();
 const context=(session:Parameters<typeof registry.list>[0]['session'])=>({session,identity:publisher,policy:{versionKey:w.policyKey},requestId:ctx.requestId});
 try{
  await w.app.withTenant(A,async s=>{
   await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admins','admin']});
   for(const ws of [WS,consumer])await grantMembership(s,adminContext(A,ws),{workspaceId:ws,subjectId:'bob',subjectKind:'human',groups:ws===consumer?['consumers']:[]});
   await seedDuckdbEngine(s,adminContext(A,consumer),consumer);
   for(const kind of ['query','engine','compute_pool'])await publishPolicy(s,adminContext(A,consumer),{workspaceId:consumer,policyId:'sharing-consumer-'+kind,subject:{kind:'group',id:'consumers'},resource:{kind},operations:['create','read','write','execute']});
   await w.catalog.ensureDefaultNamespaces(s,WS,{principal:publisher.principal,requestId:ctx.requestId});
  });
  const data=await w.dataset(A,'SharedSQL',ordersSchema);
  await w.app.withTenant(A,s=>w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'sharing_orders',datasetId:data.id,createdBy:'admin',now:w.clock.current,ownershipActor:publisher.principal}));
  const share=await w.app.withTenant(A,s=>registry.save(context(s),'share',null,{name:'sql_share',description:''},null,'sql-share').then(unwrap));
  const recipient=await w.app.withTenant(A,s=>registry.save(context(s),'recipient',null,{name:'sql_consumer',description:'',workspaceId:consumer,subjectId:'bob',subjectKind:'human'},null,'sql-recipient').then(unwrap));
  const body={state:'active',assets:[{datasetId:data.id,columns:['id','amount']}],recipientIds:[recipient.id]};
  const activated=await w.app.withTenant(A,s=>delivery.save(context(s),share.id,body,share.revision,'sql-activate').then(unwrap));
  const access=await w.app.withTenant(A,s=>w.catalog.datasetAccess(s,reader,data.id,{...ctx,datasetWorkspaceId:WS}).then(unwrap));
  assert.deepEqual(access.decision.allowedColumns,['amount','id']);
  const saved=await w.app.withTenant(A,s=>w.queries.save(s,reader,{queryId:'shared-sql',sql:`SELECT sum(amount) AS total FROM "${data.id}"`,dialect:'duckdb',parameters:null,datasets:[{...data.snapshot.resource,version:'current'}]},'shared-sql-save',ctx).then(unwrap));
  const request={query:saved.ref,parameters:{},inputs:[data.snapshot],budget:{...testBudget,memoryBytes:256*1024**2,outputBytes:65536}};
  const admitted=await w.app.withTenant(A,s=>w.queries.run(s,reader,request,'shared-sql-run',ctx));assert.ok(admitted.ok);
  assert.equal(admitted.value.run.ref.workspaceId,consumer);
  const cols=ordersSchema.columns.map((col,index)=>({col,index})).filter(v=>access.decision.allowedColumns.includes(v.col.name));
  const rows=[[{type:'integer',value:'1'},{type:'string',value:'BR'},{type:'decimal',value:'10.00'},{type:'string',value:'private'}],[{type:'integer',value:'2'},{type:'string',value:'BR'},{type:'decimal',value:'20.00'},{type:'string',value:'private'}]];
  const calculated=await duck({v:1,source:saved.sql,entrypoint:'query',parameters:{},secrets:{},limits:{cpuSeconds:5,outputBytes:65536,fileBytes:65536,memoryBytes:256*1024**2,threads:1,maxRows:100},inputs:{[data.id]:{schema:{schemaVersion:'v1',columns:cols.map(v=>v.col)},rows:rows.map(row=>cols.map(v=>row[v.index]))}}}) as {ok:boolean;result:{columns:unknown;rows:string[][]}};
  assert.equal(calculated.ok,true);assert.deepEqual(calculated.result.rows,[['30.00']]);
  const claim=(await w.runs.claim(A,worker))!;assert.equal(claim.run.ref.id,admitted.value.run.ref.id);
  await w.app.withTenant(A,s=>w.runs.runs.heartbeat(s,worker,consumer,claim.run.ref.id,claim.attempt.lease));
  const attachment=calculated.result;
  const committed=await w.app.withTenant(A,s=>w.runs.runs.commit(s,worker,consumer,claim.run.ref.id,{dataset:{...claim.run.ref,version:'1'},expectedSnapshotId:null,newSnapshotId:claim.attempt.id,metadataDigest:digest(attachment),runId:claim.run.ref.id,attemptId:claim.attempt.id,fencingToken:claim.attempt.lease.fencingToken,idempotencyKey:'sharing-sql-commit',validatedOutputDigest:digest(attachment)},{key:'sharing-sql-commit',requestId:ctx.requestId,attachment}));
  assert.equal(committed.run.state,'succeeded');
  const page=unwrap(await w.app.withTenant(A,s=>w.catalog.readResult(s,reader,claim.run.ref.id,{},ctx)));assert.deepEqual(page.rows.map(row=>row.map(cell=>cell.value)),[['30.00']]);
  const replay=await w.app.withTenant(A,s=>w.queries.run(s,reader,request,'shared-sql-run',ctx));assert.ok(replay.ok);assert.equal(replay.value.run.ref.id,claim.run.ref.id);
  await w.app.withTenant(A,s=>delivery.save(context(s),share.id,{state:'suspended',assets:[],recipientIds:[]},activated.revision,'sql-suspend').then(unwrap));
  assert.ok(await w.app.withTenant(A,s=>w.catalog.readResult(s,reader,claim.run.ref.id,{},ctx)) instanceof Denied);
  const refused=await w.app.withTenant(A,s=>w.queries.run(s,reader,request,'shared-sql-run',ctx));assert.equal(refused.ok,false,'Run receipt does not deliver revoked access');
  const replacement=await w.dataset(A,'SharedSQLReplacement',ordersSchema,'snapshot-replacement');
  await w.app.withTenant(A,async s=>{
   assert.equal(await w.catalog.moveTable(s,WS,data.id,replacement.id,{actor:publisher.principal,requestId:ctx.requestId}),true);
   const copied=(await s.query('SELECT policy_id FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND resource_kind=$4 AND resource_id=$5',[A,WS,'bob','dataset',replacement.id])).rows;
   assert.deepEqual(copied,[],'new_version does not turn grant Share into independent rule in successor');
  });
 }finally{await w.close();}
});
