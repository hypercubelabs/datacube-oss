// CAT-08 (DAT-248, slice 3a): admission of the run from an approved Clean Room notebook and fixed assets, by the actual routes with disposable PostgreSQL.
// Three tenants: A (owner, executable, has the order table), B (colaborator, notebook author) and C (outside). Nothing executes; execution is 3b slice.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureDefaultNamespaces,unwrap} from '@datacube/catalog';
import {grantMembership} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {adminContext,seedDuckdbEngine,seedPythonEngine} from '@datacube/runs/testing';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {A,B,WS,dat100World} from './dat100-world.ts';

const C='dat100-c';
const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});

test('Clean Rooms: Run admission, recalculated approval, executor, an active run, fixed assets immutable and invisible to others, cancellation and audit',async t=>{
 const w=await dat100World();t.after(()=>w.close());
 const root='/v1/clean-rooms';
 // Table "orders" in the Tenant A Catalogue, with SELECT only for the ana; "ledger" only for the admin of A to have nothing.
 const ctx={requestId:'clean-room-seed'};
 const ds:Record<string,string>={};
 for(const T of [A,B])await w.app.withTenant(T,async s=>{
  // Motors and pools for the run to turn a real run (3b); the tests of this slice do not wait for the dispatcher.
  await seedDuckdbEngine(s,adminContext(T,WS),WS);await seedPythonEngine(s,adminContext(T,WS),WS);
  const anaT=identityOf(T,'ana',{workspaceId:WS});
  await ensureDefaultNamespaces(s,WS,{principal:anaT.principal,requestId:ctx.requestId});
  for(const name of ['orders','other']){
   const a=unwrap(await w.catalog.createAsset(s,anaT,{parent:null,kind:'dataset',name,classification:'internal'},'asset-'+name,ctx));
   await publishPolicy(s,adminContext(T,WS),{policyId:'writer-'+a.ref.id,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:['id','secret']});
   if(T===B)await publishPolicy(s,adminContext(T,WS),{policyId:'writer-admin-'+a.ref.id,workspaceId:WS,subject:{kind:'human',id:'admin'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:['id','secret']});
   ds[T+name]=a.ref.id;
   unwrap(await w.catalog.commitSnapshot(s,anaT,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:(T===A?'snapshot-':'snapshot-b-')+name,metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-'+name,attemptId:'a1',fencingToken:1,idempotencyKey:'commit-'+name,validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:true}]},format:'iceberg',physicalBinding:{tenantId:T,workspaceId:WS,kind:'iceberg-binding',id:'binding-'+name,version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:name,datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:anaT.principal});
  }
 });
 await w.app.withTenant(C,async s=>{
  const admin=adminContext(C,WS);
  await grantMembership(s,admin,{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admin']});
 });
 const in_=(tenant:string)=>(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,who:string,body?:unknown,headers:Record<string,string>={})=>w.call(method,url,body,who,headers,tenant,WS);
 const a=in_(A),b=in_(B),c=in_(C);
 const sql=(tenant:string,text:string,values:unknown[]=[])=>w.app.withTenant(tenant,s=>s.query(text,values));
 const idB=(await b('GET',root+'/context','admin')).json().sharingIdentifier as string;
 await a('GET',root+'/context','ana');
 const make=async(name:string)=>{
  const made=(await a('POST',root,'ana',{name,collaborators:[{sharingIdentifier:idB,alias:'partner'}]})).json();
  assert.equal((await b('POST',root+'/'+made.id+'/accept','admin')).statusCode,200);
  return made.id as string;
 };
 const id=await make('runs_room'),room=root+'/'+id;
 const asset=await a('POST',room+'/assets','ana',{kind:'table',catalog:'workspace',schema:'default',table:'orders',alias:'pedidos',partition:{column:'id',value:'7'}});
 assert.equal(asset.statusCode,201,asset.body);
 // B writes the notebook and appoints A as an executable; A needs to approve.
 const nb=(await b('POST',room+'/notebooks','admin',{name:'regional',language:'sql',content:'SELECT count(*) FROM creator.pedidos',executorAlias:'creator'})).json();
 const runUrl=room+'/notebooks/'+nb.id+'/runs';
 const start=(who='ana',body:unknown={versionNo:1},headers:Record<string,string>={})=>a('POST',runUrl,who,body,headers);
 const runCount=async(tenant:string)=>(await sql(tenant,'SELECT 1 FROM dados.clean_room_runs WHERE room_id=$1',[id])).rowCount;

 await t.test('pending, rejected or old version: 409 and no run',async()=>{
  assert.equal((await start()).statusCode,409,'pendente');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions/1/reviews','ana',{decision:'reject'})).statusCode,201);
  assert.equal((await start()).statusCode,409,'rejeitada');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions/1/reviews','ana',{decision:'approve'})).statusCode,201);
  assert.equal((await start('ana',{versionNo:2})).statusCode,409,'version that is not the current one');
  assert.equal((await start('ana',{versionNo:11})).statusCode,400);
  assert.equal(await runCount(A),0);
 });

 await t.test('active collaborator who is not the executor receives 403; outside tenant receives 404',async()=>{
  assert.equal((await b('POST',runUrl,'admin',{versionNo:1})).statusCode,403);
  assert.equal((await c('POST',runUrl,'admin',{versionNo:1})).statusCode,404);
  assert.equal((await a('POST',runUrl,'bob',{versionNo:1})).statusCode,404,'without BROWSE');
  assert.equal(await runCount(A),0);
 });

 let run:any;
 await t.test('approved version executable: 202 Queued with fixed assets; replay by same key',async()=>{
  const done=await start('ana',{versionNo:1},{'idempotency-key':'run-1'});
  assert.equal(done.statusCode,202,done.body);run=done.json();
  assert.equal(run.state,'queued');assert.equal(run.service,'system-clean-room');assert.equal(run.outputReaders,'executor_and_owner');assert.equal(run.executorAlias,'creator');assert.equal(run.versionNo,1);
  assert.equal(run.assets.length,1);
  const pinned=run.assets[0];
  assert.equal(pinned.alias,'pedidos');assert.equal(pinned.collaboratorAlias,'creator');assert.equal(pinned.snapshotId,'snapshot-orders');assert.deepEqual(pinned.partition,{column:'id',value:'7'});
  assert.deepEqual(pinned.columns.map((x:any)=>x.name),asset.json().columns.map((x:any)=>x.name));
  assert.ok(Date.parse(run.expiresAt)-Date.parse(run.createdAt)>29*86400000,'30-day validity');
  assert.equal((await start('ana',{versionNo:1},{'idempotency-key':'run-1'})).json().id,run.id,'replay');
  assert.equal(await runCount(A),1);
 });

 await t.test('second run of the same notebook with an asset: 409',async()=>{
  assert.equal((await start()).statusCode,409);
  assert.equal(await runCount(A),1);
 });

 await t.test('B sees run without assets; fixed assets do not exist for B in database; C sees nothing',async()=>{
  const listed=await b('GET',room+'/runs','admin');assert.equal(listed.statusCode,200,listed.body);
  assert.equal(listed.json().items.length,1);assert.equal(listed.json().items[0].assets,null);assert.equal(listed.json().items[0].executorAlias,'creator');
  const one=await b('GET',room+'/runs/'+run.id,'admin');assert.equal(one.statusCode,200);assert.equal(one.json().assets,null);assert.ok(!one.body.includes('snapshot-orders'));
  assert.equal((await a('GET',room+'/runs/'+run.id,'ana')).json().assets.length,1);
  assert.equal((await sql(B,'SELECT 1 FROM dados.clean_room_run_assets')).rowCount,0,'B no banco');
  assert.equal((await sql(A,'SELECT 1 FROM dados.clean_room_run_assets')).rowCount,1,'A no banco');
  assert.equal((await sql(C,'SELECT 1 FROM dados.clean_room_runs')).rowCount,0);
  assert.equal((await sql(C,'SELECT 1 FROM dados.clean_room_run_assets')).rowCount,0);
  for(const url of ['/runs','/runs/'+run.id])assert.equal((await c('GET',room+url,'admin')).statusCode,404,url);
  assert.equal((await c('POST',room+'/runs/'+run.id+'/cancel','admin')).statusCode,404);
  // B does not fix assets in the name of A, and the attachment function only responds to the executor.
  await assert.rejects(sql(B,"INSERT INTO dados.clean_room_run_assets(run_id,asset_id,room_id,executor_tenant_id,executor_workspace_id,owner_tenant_id,workspace_id,dataset_id,snapshot_id,alias,columns) VALUES($1,$2,$3,$4,'ws-1',$4,'ws-1','d','s','x','[{\"name\":\"a\",\"type\":\"string\"}]')",[run.id,'0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a99',id,B]));
  await assert.rejects(sql(B,'SELECT dados.clean_room_run_pin($1::uuid,$2::uuid,$3::uuid)',[id,nb.id,run.id]),'pin só para o executor');
  await assert.rejects(sql(A,"INSERT INTO dados.clean_room_run_assets(run_id,asset_id,room_id,executor_tenant_id,executor_workspace_id,owner_tenant_id,workspace_id,dataset_id,snapshot_id,alias,columns) VALUES($1,$2,$3,$4,'ws-1',$5,'ws-1','d','s','x','[{\"name\":\"a\",\"type\":\"string\"}]')",[run.id,'0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a98',id,A,B]),'o app não grava ativo fixado nem como executor');
 });

 await t.test('Fixed assets are immutable (UPDATE and DELETE direct denied)',async()=>{
  await assert.rejects(sql(A,"UPDATE dados.clean_room_run_assets SET snapshot_id='x'"));
  await assert.rejects(sql(A,'DELETE FROM dados.clean_room_run_assets'));
  await assert.rejects(w.db.admin.query('DELETE FROM dados.clean_room_run_assets'));
  assert.equal((await sql(A,'SELECT 1 FROM dados.clean_room_run_assets')).rowCount,1);
 });

 await t.test('cancel: only the executable, only queued; then a new run is admitted',async()=>{
  assert.equal((await b('POST',room+'/runs/'+run.id+'/cancel','admin')).statusCode,403);
  const done=await a('POST',room+'/runs/'+run.id+'/cancel','ana');assert.equal(done.statusCode,200,done.body);assert.equal(done.json().state,'canceled');
  assert.equal((await a('POST',room+'/runs/'+run.id+'/cancel','ana')).statusCode,409);
  const again=await start();assert.equal(again.statusCode,202,again.body);
  assert.equal((await a('POST',room+'/runs/'+again.json().id+'/cancel','ana')).json().state,'canceled');
 });

 const admin=w.db.admin;
 const runRowOf=async(runId:string)=>(await admin.query('SELECT state,cancel_reason FROM dados.clean_room_runs WHERE run_id=$1',[runId])).rows[0];
 const approvedRun=async(name:string,add:(rurl:string)=>Promise<unknown>)=>{
  const rid=await make(name),rurl=root+'/'+rid,added=await add(rurl);
  const n=(await b('POST',rurl+'/notebooks','admin',{name:'nb',language:'sql',content:'SELECT 1',executorAlias:'creator'})).json();
  assert.equal((await a('POST',rurl+'/notebooks/'+n.id+'/versions/1/reviews','ana',{decision:'approve'})).statusCode,201);
  const started=await a('POST',rurl+'/notebooks/'+n.id+'/runs','ana',{versionNo:1});
  assert.equal(started.statusCode,202,started.body);
  return {rid,rurl,run:started.json(),added};
 };
 const aOrders=(rurl:string)=>a('POST',rurl+'/assets','ana',{kind:'table',catalog:'workspace',schema:'default',table:'orders',alias:'pedidos'});
 const bOrders=(rurl:string)=>b('POST',rurl+'/assets','admin',{kind:'table',catalog:'workspace',schema:'default',table:'orders',alias:'pedidos_b'});

 await t.test('name collision between tenants: A and B have workspace.default.orders and pin returns only dataset of A; states and direct deletions denied',async()=>{
  assert.notEqual(ds[A+'orders'],ds[B+'orders']);
  const made=await start();assert.equal(made.statusCode,202,made.body);
  const pinned=(await admin.query('SELECT owner_tenant_id,dataset_id,snapshot_id FROM dados.clean_room_run_assets WHERE run_id=$1',[made.json().id])).rows;
  assert.deepEqual(pinned.map((x:any)=>[x.owner_tenant_id,x.dataset_id,x.snapshot_id]),[[A,ds[A+'orders'],'snapshot-orders']]);
  const set=(state:string)=>sql(A,'UPDATE dados.clean_room_runs SET state=$2 WHERE run_id=$1',[made.json().id,state]);
  await assert.rejects(set('succeeded'));await assert.rejects(set('expired'));
  await set('running');await assert.rejects(set('queued'));await set('succeeded');await assert.rejects(set('running'));await assert.rejects(set('expired'));
  await assert.rejects(admin.query('TRUNCATE dados.clean_room_runs, dados.clean_room_run_assets'));
  await assert.rejects(admin.query('TRUNCATE dados.clean_room_run_assets'));
  await assert.rejects(admin.query('DELETE FROM dados.clean_room_runs'));
 });

 await t.test('B (author of the notebook and owner of an asset) exits with a run queued from A: run is cancelled with motive (B notebook comes out first)',async()=>{
  const r=await approvedRun('leave_room',bOrders);
  assert.equal((await b('POST',r.rurl+'/leave','admin')).statusCode,204);
  assert.deepEqual(await runRowOf(r.run.id),{state:'canceled',cancel_reason:'notebook_removed'});
  assert.ok((await a('GET',r.rurl+'/events','ana')).json().items.some((e:any)=>e.kind==='run_canceled'));
 });

 await t.test('The remove an asset used by run Queued: run is cancelled',async()=>{
  const r=await approvedRun('asset_room',aOrders);
  assert.equal((await a('DELETE',r.rurl+'/assets/'+(r.added as any).json().id,'ana',undefined,{'if-match':'"1"'})).statusCode,204);
  assert.deepEqual(await runRowOf(r.run.id),{state:'canceled',cancel_reason:'asset_removed'});
 });

 await t.test('The room is erased: the runs are cancelled',async()=>{
  const r=await approvedRun('delete_room',aOrders);
  const etag=String((await a('GET',r.rurl,'ana')).headers.etag);
  assert.equal((await a('DELETE',r.rurl,'ana',undefined,{'if-match':etag})).statusCode,204);
  assert.deepEqual(await runRowOf(r.run.id),{state:'canceled',cancel_reason:'room_deleted'});
 });

 await t.test('cancellation: the room owner (which is not the executable) and the executor cancel; who is outside does not',async()=>{
  const rid=await make('owner_cancel'),rurl=root+'/'+rid;
  await aOrders(rurl);
  const n=(await a('POST',rurl+'/notebooks','ana',{name:'nb',language:'sql',content:'SELECT 1',executorAlias:'partner'})).json();
  assert.equal((await b('POST',rurl+'/notebooks/'+n.id+'/versions/1/reviews','admin',{decision:'approve'})).statusCode,201);
  const go=()=>b('POST',rurl+'/notebooks/'+n.id+'/runs','admin',{versionNo:1});
  const first=await go();assert.equal(first.statusCode,202,first.body);
  assert.equal((await c('POST',rurl+'/runs/'+first.json().id+'/cancel','admin')).statusCode,404);
  const byOwner=await a('POST',rurl+'/runs/'+first.json().id+'/cancel','ana');assert.equal(byOwner.statusCode,200,byOwner.body);assert.equal(byOwner.json().state,'canceled');
  const second=await go();assert.equal(second.statusCode,202,second.body);
  assert.equal((await b('POST',rurl+'/runs/'+second.json().id+'/cancel','admin')).json().state,'canceled');
 });

 await t.test('Asset that disappeared: 409 and no new run',async()=>{
  const before=await runCount(A);
  await sql(A,"DELETE FROM dados.table_names WHERE table_name='orders'");
  assert.equal((await start()).statusCode,409);
  assert.equal(await runCount(A),before);
 });

 await t.test('author alone after the other collaborator left: approval is recalculated and passed',async()=>{
  const other=await make('solo_room');
  assert.equal((await a('POST',root+'/'+other+'/assets','ana',{kind:'table',catalog:'workspace',schema:'default',table:'other',alias:'meu'})).statusCode,201);
  const solo=(await a('POST',root+'/'+other+'/notebooks','ana',{name:'mine',language:'python',content:'print(1)',executorAlias:'creator'})).json();
  assert.equal(solo.version.approval.state,'pending','with active B, B needs to approve');
  assert.equal((await a('POST',root+'/'+other+'/notebooks/'+solo.id+'/runs','ana',{versionNo:1})).statusCode,409,'ainda pendente');
  assert.equal((await b('POST',root+'/'+other+'/leave','admin')).statusCode,204);
  const done=await a('POST',root+'/'+other+'/notebooks/'+solo.id+'/runs','ana',{versionNo:1});
  assert.equal(done.statusCode,202,done.body);assert.deepEqual(done.json().assets.map((x:any)=>[x.alias,x.collaboratorAlias,x.snapshotId]),[['meu','creator','snapshot-other']],'only the author\'s own assets');
  assert.equal((await b('GET',root+'/'+other+'/runs','admin')).statusCode,404,'Who\'s gone loses sight');
 });

 await t.test('audit: run_started and run_canceled with the executable',async()=>{
  const events=(await a('GET',room+'/events','ana')).json().items.filter((e:any)=>e.kind.startsWith('run_'));
  assert.deepEqual(events.map((e:any)=>e.kind).sort(),['run_canceled','run_canceled','run_started','run_started','run_started']);
  assert.ok(events.every((e:any)=>e.actorSubjectId==='ana'));
  assert.ok(events.filter((e:any)=>e.kind==='run_started').every((e:any)=>/^regional@v1:/.test(e.target)));
 });
});
