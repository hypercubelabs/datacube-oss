import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {unwrap,Denied,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {Refusal,digest} from '@datacube/contracts-ts';
import {grantMembership,createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {publishPolicy} from '@datacube/policy';
import {createSearchService} from '@datacube/search';
import {adminContext} from '@datacube/runs/testing';
import {buildApp} from '../../../api/src/index.ts';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {createObjectStorageService} from '../../src/object-storage-service.ts';
import {createObjectStorageBatch} from '../../src/object-storage-batch.ts';
import {lockConnectorAdmission} from '../../src/store.ts';
import {A,B,WS,buildIngestionWorld,createPedidos,pedidosRequest} from './world.ts';

test('lifecycle HTTP/PG connector: owner, replay reauthorized, historical and fate preserved; serialized admission',async()=>{
 const w=await buildIngestionWorld(),idp=await TestIdp.start(),policy={versionKey:w.runs.policyKey},ctx=w.ctx('lifecycle');
 const api=buildApp({context:{readiness:[],db:w.app,ingestion:w.service,security:{identity:createIdentityService({config:idp.config()}),catalog:w.catalog,policy,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:w.runs.policyKey})}}});
 const run=<T>(f:(s:Parameters<Parameters<typeof w.app.withTenant>[1]>[0])=>Promise<T>)=>w.app.withTenant(A,f);
 try{
  const spec=pedidosRequest({name:'Lifecycle'}),c=await createPedidos(w,w.ana,spec,'create-lifecycle'),id=c.ref.id;
  const bytes=Buffer.from('pedido_id;cliente_id;data_pedido;valor;margem;status;documento\nP-1;C1;22/10/2026;1,00;1,0;open;123\n');
  const receipt=unwrap(await run(s=>w.service.upload(s,w.ana,{connectorId:id,fileName:'proof.csv',bytes,key:'proof-upload'},ctx))).receipt;
  await assert.rejects(run(s=>w.service.setConnectorArchived(s,w.ana,id,{archived:true},1,'busy',ctx)),e=>e instanceof Refusal&&e.status===409);
  // The lifecycle scenario begins after a terminal ingestion; physical execution has its own proof.
  await w.runs.testDb.admin.query("UPDATE dados.imports SET state='failed' WHERE tenant_id=$1 AND import_id=$2",[A,receipt.ref.id]);
  await run(async s=>{await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'writer-lifecycle',subject:{kind:'human',id:'edu'},resource:{kind:'connector',id},operations:['read','ingest']});await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admin']});await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'admin-lifecycle',subject:{kind:'human',id:'admin'},resource:{kind:'connector',id},operations:['read']});await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'admin-destination',subject:{kind:'human',id:'admin'},resource:{kind:'dataset',id:c.dataset!.id},operations:['read']});});
  async function call(path:string,body?:unknown,who='ana',headers:Record<string,string>={}){const token=await idp.token({sub:who,tenant:A,workspace:WS,scope:'datacube.read'});return api.inject({method:body?'POST':'GET',url:path,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{}),...headers},...(body?{payload:JSON.stringify(body)}:{})});}
  const url='/v1/connectors/'+id+'/lifecycle',head={'if-match':'"1"','idempotency-key':'archive'};
  assert.equal((await call(url,{archived:true},'ana',{'if-match':'"1"'})).statusCode,400);
  assert.equal((await call(url,{archived:true},'ana',{'idempotency-key':'no-match'})).statusCode,400);
  assert.equal((await call(url,{archived:true},'edu',head)).statusCode,403);
  const gone=await call(url,{archived:true},'ana',head);assert.equal(gone.statusCode,201,gone.body);assert.equal(gone.json().archived,true);
  assert.equal((await call('/v1/connectors')).json().items.some((v:any)=>v.ref.id===id),false);
  assert.ok((await call('/v1/connectors?archived=true')).json().items.some((v:any)=>v.ref.id===id));
  assert.equal((await call('/v1/connectors?archived=true',undefined,'edu')).json().items.length,0);
  assert.ok(await run(s=>w.service.upload(s,w.ana,{connectorId:id,fileName:'proof.csv',bytes,key:'proof-upload'},ctx)) instanceof Denied);
  assert.ok(await run(s=>w.service.createConnector(s,w.ana,spec,'create-lifecycle',ctx)) instanceof Denied);
  await assert.rejects(run(s=>w.service.createConnector(s,w.ana,{...spec,destination:{...c.destination!,mode:'create'}},'fresh-abandoned-reuse',ctx)),e=>e instanceof Refusal&&e.status===409);
  assert.equal(unwrap(await run(s=>w.service.getConnector(s,w.ana,id,ctx))).spec.archived,true);
  assert.equal(unwrap(await run(s=>w.service.getReceipt(s,w.ana,receipt.ref.id,ctx))).state,'failed');
  assert.ok(unwrap(await run(s=>w.service.listReceipts(s,w.ana,{connector:id},ctx))).items.some(v=>v.ref.id===receipt.ref.id));
  assert.ok(await run(s=>w.catalog.datasetHead(s,WS,c.dataset!.id)));
  assert.ok(await w.app.withTenant(B,s=>w.service.getConnector(s,w.zed,id,ctx)) instanceof Denied);
  const restored=await call(url,{archived:false},'admin',{'if-match':String(gone.headers.etag),'idempotency-key':'restore'});assert.equal(restored.statusCode,201,restored.body);assert.equal(restored.json().archived,false);
  await run(s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:[]}));
  assert.equal((await call(url,{archived:false},'admin',{'if-match':String(gone.headers.etag),'idempotency-key':'restore'})).statusCode,403);
  assert.equal((await call(url,{archived:true},'ana',head)).statusCode,409);
  assert.ok((await run(s=>s.query("SELECT 1 FROM fundacao.audit WHERE operation='ingestion.connector.archived'"))).rows.length);
  const race=await createPedidos(w,w.ana,pedidosRequest({name:'Admission race'}));let release!:()=>void,ready!:()=>void,attempted!:()=>void;
  const hold=new Promise<void>(r=>release=r),locked=new Promise<void>(r=>ready=r),attempt=new Promise<void>(r=>attempted=r);
  const deleting=run(async s=>{await lockConnectorAdmission(s,WS,race.ref.id);ready();await hold;return unwrap(await w.service.setConnectorArchived(s,w.ana,race.ref.id,{archived:true},1,'race-delete',ctx));});await locked;
  const uploading=run(s=>w.service.upload({...s,query:(text,values)=>{if(text.includes('pg_advisory_xact_lock'))attempted();return s.query(text,values);}},w.ana,{connectorId:race.ref.id,fileName:'race.csv',bytes,key:'race-upload'},ctx));await attempt;release();await deleting;assert.ok(await uploading instanceof Denied);
 }finally{await api.close();await idp.stop();await w.close();}
});

test('connector: batch without import and active schedule block; file closes replay and paused agenda resumes',async()=>{
 const w=await buildIngestionWorld(),ctx=w.ctx('storage-lifecycle'),run=<T>(f:(s:Parameters<Parameters<typeof w.app.withTenant>[1]>[0])=>Promise<T>)=>w.app.withTenant(A,f);
 try{
  const c=await createPedidos(w),id=c.ref.id,policy={versionKey:w.runs.policyKey};
  const os=createObjectStorageService({catalog:w.catalog,runs:w.runs.runs,policy,enabled:true}),batches=createObjectStorageBatch(w.service.runtime,{service:os,enabled:()=>true});
  await run(async s=>{await s.query('INSERT INTO dados.object_storage_connections(tenant_id,workspace_id,connection_id,spec,owner_subject_id) VALUES($1,$2,$3,$4,$5)',[A,WS,'storage-proof',JSON.stringify({name:'Storage proof'}),'ana']);await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'storage-proof',subject:{kind:'human',id:'ana'},resource:{kind:'connector',id:'storage-proof'},operations:['read','execute']});});
  const scheduleBody={connection:'storage-proof',connector:id,prefix:'proof/',every:'hourly'},schedule=unwrap(await run(s=>batches.createSchedule(s,w.ana,scheduleBody,'schedule',ctx)));
  await assert.rejects(run(s=>w.service.setConnectorArchived(s,w.ana,id,{archived:true},1,'active-schedule',ctx)),e=>e instanceof Refusal&&e.details?.some(d=>d.field==='schedules'));
  unwrap(await run(s=>batches.setScheduleState(s,w.ana,schedule.ref.id,'paused',ctx)));
  const body={connector:id,keys:['proof.csv']},op='object-storage.ingest.submit',d=digest({w:WS,connectionId:'storage-proof',revision:1,body});
  await run(async s=>{await s.query("INSERT INTO dados.object_storage_ingestions(tenant_id,workspace_id,ingestion_id,connection_id,connection_revision,connector_id,principal,source,state,plan) VALUES($1,$2,$3,$4,1,$5,$6,$7,'reading','[]')",[A,WS,'batch-proof','storage-proof',id,JSON.stringify(w.ana.principal),JSON.stringify({kind:'keys',prefix:null,watermark:false,enumerated:true,enumRunId:null})]);await beginIdempotent(s,'ana',op,'batch',d);await finishIdempotent(s,'ana',op,'batch',d,{id:'batch-proof'});});
  await assert.rejects(run(s=>w.service.setConnectorArchived(s,w.ana,id,{archived:true},1,'reading-batch',ctx)),e=>e instanceof Refusal&&e.details?.some(d=>d.field==='ingestions'));
  await run(s=>s.query("UPDATE dados.object_storage_ingestions SET state='done' WHERE ingestion_id='batch-proof'"));
  const gone=unwrap(await run(s=>w.service.setConnectorArchived(s,w.ana,id,{archived:true},1,'archive',ctx)));
  assert.ok(await run(s=>batches.setScheduleState(s,w.ana,schedule.ref.id,'active',ctx)) instanceof Denied);
  assert.ok(await run(s=>batches.createSchedule(s,w.ana,scheduleBody,'schedule',ctx)) instanceof Denied);
  assert.ok(await run(s=>batches.start(s,w.ana,'storage-proof',body,'batch',1,ctx)) instanceof Denied);
  const back=unwrap(await run(s=>w.service.setConnectorArchived(s,w.ana,id,{archived:false},Number(gone.ref.version),'restore',ctx)));assert.equal(back.archived,false);
  assert.equal((await run(s=>batches.scheduleRow(s,WS,schedule.ref.id)))!.state,'paused');
  // The scheduler locks schedule before admission. Sume should wait for the schedule without retaining admission.
  let held!:()=>void,resuming!:()=>void,admitted!:()=>void,release!:()=>void;
  const locked=new Promise<void>(r=>held=r),attempt=new Promise<void>(r=>resuming=r),admission=new Promise<void>(r=>admitted=r),hold=new Promise<void>(r=>release=r);
  const scheduler=run(async s=>{await batches.scheduleRow(s,WS,schedule.ref.id,true);held();await attempt;await lockConnectorAdmission(s,WS,id);admitted();await hold;}).then(()=>null,e=>e);
  await locked;
  const resume=run(s=>batches.setScheduleState({...s,query:(text,values)=>{if(text.includes('object_storage_schedules')&&text.includes('FOR UPDATE'))resuming();return s.query(text,values);}},w.ana,schedule.ref.id,'active',ctx));
  await admission;release();assert.equal(await scheduler,null);assert.equal(unwrap(await resume).state,'active');

 }finally{await w.close();}
});
