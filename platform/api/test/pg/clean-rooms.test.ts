// CAT-08 (DAT-248, slice 1): Clean Rooms between tenants, by the actual routes with disposable PostgreSQL.
// Two tenants participate (Creathe, B accepts) and a third (C) stays out. No route reads data line.
// Collaborators are fixed after creation; guest refusal and collaborator leaves; only the tenant owner erases or swaps the owner; the pending guest reads nothing but basic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureDefaultNamespaces,unwrap} from '@datacube/catalog';
import {grantMembership} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {A,B,WS,dat100World} from './dat100-world.ts';

const denied=(e:unknown)=>(e as {code?:string}).code==='42501';

const C='dat100-c';
const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});

test('Clean Rooms: registration, invitation only in creation, refusal and output, assets only as metadata, only the owner erases, RLS of pending, limit of 10, immutable name and audit',async t=>{
 const w=await dat100World();t.after(()=>w.close());
 const root='/v1/clean-rooms';
 // Table "orders" in the Tenant A Catalogue, with SELECT only for the ana; "ledger" only for the admin of A to have nothing.
 const ana=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'clean-room-seed'};
 await w.app.withTenant(A,async s=>{
  await ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
  for(const name of ['orders','other']){
   const a=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name,classification:'internal'},'asset-'+name,ctx));
   await publishPolicy(s,adminContext(A,WS),{policyId:'writer-'+a.ref.id,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:['id','secret']});
   unwrap(await w.catalog.commitSnapshot(s,ana,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-'+name,metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-'+name,attemptId:'a1',fencingToken:1,idempotencyKey:'commit-'+name,validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:true}]},format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-'+name,version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:name,datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:ana.principal});
  }
 });
 await w.app.withTenant(C,async s=>{
  const admin=adminContext(C,WS);
  await grantMembership(s,admin,{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:[]});
  await grantMembership(s,admin,{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admin']});
 });
 const in_=(tenant:string)=>(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,who:string,body?:unknown,headers:Record<string,string>={})=>w.call(method,url,body,who,headers,tenant,WS);
 const a=in_(A),b=in_(B),c=in_(C);
 const match=(r:{headers:Record<string,unknown>})=>({'if-match':String(r.headers.etag)});
 const count=(tenant:string,table:string)=>w.app.withTenant(tenant,async s=>(await s.query(`SELECT count(*)::int AS n FROM dados.${table}`)).rows[0]!.n as number);

 // Share identifiers: one per tenant, stable, in Open Sharing format.
 const idA=(await a('GET',root+'/context','ana')).json().sharingIdentifier as string;
 const ctxB=await b('GET',root+'/context','admin'),idB=ctxB.json().sharingIdentifier as string;
 assert.match(idA,/^local:[a-f0-9]{64}$/);assert.notEqual(idA,idB);
 assert.equal((await b('GET',root+'/context','admin')).json().sharingIdentifier,idB);

 let made:any,asset:any;
 await t.test('create with invitation; unknown identifier, repeated name and immutable name',async()=>{
  const unknown=await a('POST',root,'ana',{name:'retail',collaborators:[{sharingIdentifier:'local:'+'0'.repeat(64),alias:'ghost'}]});
  assert.equal(unknown.statusCode,404,unknown.body);
  assert.equal(await count(A,'clean_rooms'),0,'The whole creation was undone');
  const r=await a('POST',root,'ana',{name:'retail',collaborators:[{sharingIdentifier:idB,alias:'partner'}]});
  assert.equal(r.statusCode,201,r.body);made=r.json();
  assert.equal(made.networkPolicy,'restricted');assert.equal(made.ownerAlias,'creator');assert.equal(made.ownerSubjectId,'ana');
  assert.deepEqual(made.collaborators.map((x:any)=>[x.alias,x.role,x.state]),[['creator','creator','active'],['partner','collaborator','invited']]);
  assert.equal((await a('POST',root,'ana',{name:'RETAIL'})).statusCode,409,'unique name without differentiating box');
  assert.equal((await a('PATCH',root+'/'+made.id,'ana',{name:'renamed'},match(r))).statusCode,409,'unchangeable name');
  assert.equal((await a('PATCH',root+'/'+made.id,'ana',{name:'retail',extra:1},match(r))).statusCode,400);
  assert.equal((await a('GET',root+'/'+made.id,'ana')).json().name,'retail');
 });

 await t.test('who is outside sees nothing; the guest only sees with permission and accepts',async()=>{
  assert.deepEqual((await c('GET',root,'admin')).json().items,[]);
  for(const url of ['','/assets','/events'])assert.equal((await c('GET',root+'/'+made.id+url,'admin')).statusCode,404,url);
  assert.equal((await c('POST',root+'/'+made.id+'/accept','admin')).statusCode,404);
  assert.equal((await b('GET',root+'/'+made.id,'ana')).statusCode,404,'without BROWSE');
  assert.equal((await b('POST',root+'/'+made.id+'/accept','ana')).statusCode,404);
  const invited=await b('GET',root+'/'+made.id,'admin');
  assert.equal(invited.statusCode,200,invited.body);
  assert.equal(invited.json().collaborators.find((x:any)=>x.current).state,'invited');
  assert.equal(invited.json().ownerSubjectId,null,'The owner\'s guy is his tenant.');
  assert.equal(invited.json().ownerAlias,'creator','The guest sees who invited');
  assert.deepEqual(invited.json().collaborators.map((x:any)=>[x.alias,x.state]),[['partner','invited']],'only the invitation itself');
  assert.equal((await b('GET',root+'/'+made.id+'/assets','admin')).statusCode,404,'guest not yet participating');
  assert.equal((await b('GET',root+'/'+made.id+'/events','admin')).statusCode,404);
  // The asset is placed before the accepted; on the database, the pending guest does not read assets, events or other contributors.
  const first=await a('POST',root+'/'+made.id+'/assets','ana',{kind:'table',catalog:'workspace',schema:'default',table:'orders',alias:'pedidos',partition:{column:'id',value:'7'}});
  assert.equal(first.statusCode,201,first.body);asset=first.json();
  const pending=await w.app.withTenant(B,async s=>{
   const out:Record<string,number|null>={};
   for(const [key,table] of [['assets','clean_room_assets'],['sources','clean_room_asset_sources'],['events','clean_room_events'],['collaborators','clean_room_collaborators'],['rooms','clean_rooms']] as const)out[key]=(await s.query(`SELECT 1 FROM dados.${table}`)).rowCount;
   return out;
  });
  assert.deepEqual(pending,{assets:0,sources:0,events:0,collaborators:1,rooms:1});
  const accepted=await b('POST',root+'/'+made.id+'/accept','admin');assert.equal(accepted.statusCode,200,accepted.body);
  assert.equal(accepted.json().collaborators.every((x:any)=>x.state==='active'),true);
  assert.equal((await b('POST',root+'/'+made.id+'/accept','admin')).statusCode,409,'I\'m ready for it.');
 });

 await t.test('A asset appears to B only as metadata; B does not reach lines or source',async()=>{
  assert.equal((await a('POST',root+'/'+made.id+'/assets','ana',{kind:'view',catalog:'workspace',schema:'default',table:'orders',alias:'v'})).statusCode,400,'view does not yet exist in the Catalog');
  assert.equal((await a('POST',root+'/'+made.id+'/assets','ana',{kind:'table',catalog:'workspace',schema:'default',table:'orders',alias:'pedidos',partition:{column:'nope',value:'1'}})).statusCode,400);
  assert.deepEqual(asset.columns.map((x:any)=>x.name),['id','secret']);assert.equal(asset.source.table,'orders');assert.equal(asset.partitioned,true);
  assert.equal((await a('POST',root+'/'+made.id+'/assets','ana',{kind:'table',catalog:'workspace',schema:'default',table:'other',alias:'pedidos'})).statusCode,409,'alias repetido');
  const seen=await b('GET',root+'/'+made.id+'/assets','admin');assert.equal(seen.statusCode,200,seen.body);
  assert.equal(seen.json().items.length,1);
  const other=seen.json().items[0];
  assert.equal(other.alias,'pedidos');assert.equal(other.collaboratorAlias,'creator');assert.equal(other.source,null);assert.deepEqual(other.columns,asset.columns);
  assert.ok(!seen.body.includes('orders')&&!seen.body.includes('workspace'),'nothing from the source leaks');
  // B doesn't put or take the asset from A, and there's no line route.
  assert.equal((await b('POST',root+'/'+made.id+'/assets','admin',{kind:'table',catalog:'workspace',schema:'default',table:'orders',alias:'espelho'})).statusCode,404,'The table is from Tenant A');
  assert.equal((await b('DELETE',root+'/'+made.id+'/assets/'+asset.id,'admin',undefined,{'if-match':'"1"'})).statusCode,404);
  assert.equal((await b('PUT',root+'/'+made.id+'/assets/'+asset.id,'admin',undefined,{'if-match':'"1"'})).statusCode,404);
  for(const url of ['/rows','/data','/sample','/query'])assert.ok([404,405].includes((await b('GET',root+'/'+made.id+'/assets/'+asset.id+url,'admin')).statusCode),url);
  // Even straight into the database: B sees the metadata line and never the source.
  const direct=await w.app.withTenant(B,async s=>({assets:(await s.query('SELECT row_to_json(x)::text AS j FROM dados.clean_room_assets x')).rows,sources:(await s.query('SELECT 1 FROM dados.clean_room_asset_sources')).rowCount}));
  assert.equal(direct.assets.length,1);assert.ok(!direct.assets[0]!.j.includes('orders'));assert.equal(direct.sources,0);
  assert.deepEqual(await Promise.all(['clean_rooms','clean_room_collaborators','clean_room_assets','clean_room_asset_sources','clean_room_events'].map(table=>count(C,table))),[0,0,0,0,0],'C doesn\'t see anything.');
 });

 await t.test('asset review and removal, only by the tenant owner, with If-Match',async()=>{
  const stale=await a('PUT',root+'/'+made.id+'/assets/'+asset.id,'ana',undefined,{'if-match':'"9"'});assert.equal(stale.statusCode,409);
  const revised=await a('PUT',root+'/'+made.id+'/assets/'+asset.id,'ana',undefined,{'if-match':'"1"'});assert.equal(revised.statusCode,200,revised.body);assert.equal(revised.json().revision,2);
  const second=await a('POST',root+'/'+made.id+'/assets','ana',{kind:'table',catalog:'workspace',schema:'default',table:'other',alias:'outros'});assert.equal(second.statusCode,201,second.body);
  assert.equal((await a('DELETE',root+'/'+made.id+'/assets/'+second.json().id,'ana',undefined,match(second))).statusCode,204);
  assert.equal((await a('GET',root+'/'+made.id+'/assets','ana')).json().items.length,1);
 });

 await t.test('permissions: without MANAGE does not delete or change the owner; SELECT remains required',async()=>{
  assert.equal((await a('GET',root+'/'+made.id,'bob')).statusCode,404,'without BROWSE');
  const grant=async(level:string)=>{
   const current=await a('GET','/v1/permissions/clean_room/'+made.id,'ana');assert.equal(current.statusCode,200,current.body);
   const done=await a('PUT','/v1/permissions/clean_room/'+made.id,'ana',{changes:[{principal:{kind:'human',id:'bob'},level}]},{'if-match':String(current.headers.etag)});
   assert.equal(done.statusCode,200,done.body);
  };
  await grant('BROWSE');
  const seen=await a('GET',root+'/'+made.id,'bob');assert.equal(seen.statusCode,200,seen.body);
  assert.deepEqual(seen.json().access,{canBrowse:true,canModify:false,canExecute:false,canManage:false});
  assert.equal((await a('POST',root+'/'+made.id+'/assets','bob',{kind:'table',catalog:'workspace',schema:'default',table:'other',alias:'x'})).statusCode,403,'BROWSE does not change assets');
  await grant('MODIFY CLEAN ROOM');
  const noSelect=await a('POST',root+'/'+made.id+'/assets','bob',{kind:'table',catalog:'workspace',schema:'default',table:'other',alias:'x'});
  assert.ok([403,404].includes(noSelect.statusCode),'sem SELECT na tabela: '+noSelect.statusCode);
  const now=await a('GET',root+'/'+made.id,'bob');
  assert.equal((await a('DELETE',root+'/'+made.id,'bob',undefined,match(now))).statusCode,403);
  assert.equal((await a('PUT',root+'/'+made.id+'/owner','bob',{ownerAlias:'partner'},match(now))).statusCode,403);
  assert.equal((await a('POST',root+'/'+made.id+'/collaborators','bob',{sharingIdentifier:idB,alias:'again'})).statusCode,403);
  assert.equal((await b('DELETE',root+'/'+made.id,'ana',undefined,{'if-match':'"1"'})).statusCode,404,'B-nanae can\'t even see');
  await grant('EXECUTE CLEAN ROOM TASK');
  assert.deepEqual((await a('GET',root+'/'+made.id,'bob')).json().access,{canBrowse:true,canModify:false,canExecute:true,canManage:false});
 });

 await t.test('RLS: nobody enters alone, only the owner changes the room, the directory does not list, fixed employees after creation',async()=>{
  const insert="INSERT INTO dados.clean_room_collaborators(room_id,tenant_id,workspace_id,alias,role,state,sharing_identifier,invited_by) VALUES($1,$2,'default','intruso','collaborator',$3,$4,'x')";
  await assert.rejects(w.app.withTenant(C,s=>s.query(insert,[made.id,C,'active','local:'+'c'.repeat(64)])),denied,'C não entra sozinho');
  await assert.rejects(w.app.withTenant(C,s=>s.query(insert,[made.id,C,'invited','local:'+'c'.repeat(64)])),denied);
  await assert.rejects(w.app.withTenant(B,s=>s.query(insert,[made.id,'fake-0','invited','local:'+'0'.repeat(64)])),denied,'colaborador não convida');
  await assert.rejects(w.app.withTenant(A,s=>s.query(insert,[made.id,'fake-0','invited','local:'+'0'.repeat(64)])),denied,'nem o dono, depois de selada');
  await assert.rejects(w.app.withTenant(B,s=>s.query("INSERT INTO dados.clean_rooms(room_id,name,owner_tenant_id,owner_workspace_id,created_by_tenant_id,created_by,owner_alias,creator_alias) VALUES(gen_random_uuid(),'x',$1,'default',$2,'x','a','a')",[A,B])),denied);
  assert.equal((await w.app.withTenant(B,s=>s.query('UPDATE dados.clean_rooms SET owner_tenant_id=$2 WHERE room_id=$1',[made.id,B]))).rowCount,0,'B doesn\'t take the room');
  assert.equal((await w.app.withTenant(B,s=>s.query("UPDATE dados.clean_rooms SET state='deleted',deleted_at=now() WHERE room_id=$1",[made.id]))).rowCount,0,'B does not delete the room by SQL');
  assert.equal((await w.app.withTenant(B,s=>s.query('DELETE FROM dados.clean_room_collaborators WHERE room_id=$1 AND tenant_id=$2',[made.id,A]))).rowCount,0,'B does not remove the owner');
  assert.equal((await w.app.withTenant(B,s=>s.query("UPDATE dados.clean_room_collaborators SET state='invited' WHERE room_id=$1",[made.id]))).rowCount,0);
  await assert.rejects(w.app.withTenant(A,s=>s.query('UPDATE dados.clean_rooms SET sealed=false WHERE room_id=$1',[made.id])),denied,'a sala selada não reabre');
  await assert.rejects(w.app.withTenant(B,s=>s.query('UPDATE dados.clean_rooms SET participants=ARRAY[]::text[]')),(e:unknown)=>(e as {code?:string}).code==='42703','a coluna participants não existe mais');
  await c('GET',root+'/context','admin');
  assert.equal((await w.app.withTenant(C,s=>s.query('SELECT 1 FROM dados.clean_room_directory'))).rowCount,1,'directory only shows the line of the tenant itself');
  assert.equal((await w.app.withTenant(C,s=>s.query('SELECT tenant_id AS t FROM dados.clean_room_directory_lookup($1)',[idA]))).rows[0]!.t,A,'search for exact identifier');
  // Invite in a room that already exists answers 409; who is not active collaborator, 404.
  assert.equal((await a('POST',root+'/'+made.id+'/collaborators','ana',{sharingIdentifier:idB,alias:'again'})).statusCode,409);
  assert.equal((await a('POST',root+'/'+made.id+'/collaborators','ana',{sharingIdentifier:'local:'+'0'.repeat(64),alias:'ghost'})).statusCode,409,'the same error for existing or non-existent identifier');
  assert.equal((await c('POST',root+'/'+made.id+'/collaborators','admin',{sharingIdentifier:idB,alias:'again'})).statusCode,404);
 });

 await t.test('limit of 10 employees, only in creation',async()=>{
  // Fictitious tenants in the directory (the directory only connects identifier to tenant).
  for(let n=0;n<9;n++)await w.db.admin.query("INSERT INTO dados.clean_room_directory(sharing_identifier,tenant_id,workspace_id) VALUES($1,$2,'default')",['local:'+String(n).repeat(64),'fake-'+n]);
  const guests=Array.from({length:9},(_,n)=>({sharingIdentifier:'local:'+String(n).repeat(64),alias:'guest_'+n}));
  const big=await a('POST',root,'ana',{name:'big',collaborators:guests});
  assert.equal(big.statusCode,201,big.body);assert.equal(big.json().collaborators.length,10);
  assert.equal((await a('POST',root,'ana',{name:'toobig',collaborators:[...guests,{sharingIdentifier:idB,alias:'partner'}]})).statusCode,400,'over 9 invitations');
  assert.equal((await a('POST',root+'/'+big.json().id+'/collaborators','ana',{sharingIdentifier:idB,alias:'guest_x'})).statusCode,409);
 });

 await t.test('guest refusal and collaborator leaves: the vision ends on time and the assets leave together',async()=>{
  const tables=['clean_rooms','clean_room_collaborators','clean_room_assets','clean_room_asset_sources','clean_room_events'];
  const visibleTo=(tenant:string,id:string)=>w.app.withTenant(tenant,async s=>{
   const out:Record<string,number|null>={};
   for(const table of tables)out[table]=(await s.query(`SELECT 1 FROM dados.${table} WHERE room_id=$1`,[id])).rowCount;
   return out;
  });
  const zero={clean_rooms:0,clean_room_collaborators:0,clean_room_assets:0,clean_room_asset_sources:0,clean_room_events:0};
  // Refusal: A invites B; B refuses.
  const solo=(await a('POST',root,'ana',{name:'solo',collaborators:[{sharingIdentifier:idB,alias:'partner'}]})).json();
  assert.equal((await c('POST',root+'/'+solo.id+'/leave','admin')).statusCode,404,'Who\'s out or refuses');
  assert.equal((await b('POST',root+'/'+solo.id+'/leave','ana')).statusCode,404,'without BROWSE');
  const declined=await b('POST',root+'/'+solo.id+'/leave','admin');assert.equal(declined.statusCode,204,declined.body);
  assert.equal((await b('GET',root+'/'+solo.id,'admin')).statusCode,404);
  assert.deepEqual(await visibleTo(B,solo.id),zero);
  assert.deepEqual((await a('GET',root+'/'+solo.id,'ana')).json().collaborators.map((x:any)=>x.alias),['creator'],'o convite acabou');
  assert.ok((await a('GET',root+'/'+solo.id+'/events','ana')).json().items.some((e:any)=>e.kind==='collaborator_declined'));
  // Output: B creates, A (admin) accepts and places an asset; a non-owner contributor does not delete or replace the owner.
  const theirs=await b('POST',root,'admin',{name:'theirs',collaborators:[{sharingIdentifier:idA,alias:'partner'}]});assert.equal(theirs.statusCode,201,theirs.body);
  const room=theirs.json();
  assert.equal((await a('POST',root+'/'+room.id+'/accept','admin')).statusCode,200);
  await w.app.withTenant(A,async s=>{
   const assetId='00000000-0000-4000-8000-000000000001';
   await s.query("INSERT INTO dados.clean_room_assets(room_id,asset_id,tenant_id,workspace_id,kind,alias,columns,created_by) VALUES($1,$2,$3,$4,'table','minha','[{\"name\":\"id\",\"type\":\"integer\"}]'::jsonb,'admin')",[room.id,assetId,A,WS]);
   await s.query("INSERT INTO dados.clean_room_asset_sources(room_id,asset_id,tenant_id,workspace_id,catalog_name,schema_name,table_name) VALUES($1,$2,$3,$4,'c','s','t')",[room.id,assetId,A,WS]);
  });
  const now=await a('GET',root+'/'+room.id,'admin');
  assert.ok(now.json().revision>room.revision,'accept up the room review');
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'reader-'+room.id,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'clean_room',id:room.id},operations:['read']}));
  assert.equal(now.json().access.canManage,true,'The one with MANAGE in the tenant himself and still doesn\'t run the room.');
  {const del=await a('DELETE',root+'/'+room.id,'admin',undefined,match(now));assert.equal(del.statusCode,403,'não apaga '+del.body);}
  assert.equal((await a('PUT',root+'/'+room.id+'/owner','admin',{ownerAlias:'partner'},match(now))).statusCode,403,'does not change the owner');
  assert.equal((await a('PATCH',root+'/'+room.id,'admin',{name:'theirs'},match(now))).statusCode,403);
  assert.equal((await a('POST',root+'/'+room.id+'/collaborators','admin',{sharingIdentifier:idB,alias:'x'})).statusCode,403,'active contributor who is not owner receives 403 when inviting');
  assert.equal((await b('POST',root+'/'+room.id+'/leave','admin')).statusCode,409,'the owner won\'t come out');
  const before=await visibleTo(A,room.id);
  assert.deepEqual([before.clean_rooms,before.clean_room_collaborators,before.clean_room_assets,before.clean_room_asset_sources],[1,2,1,1]);
  const leaveKey={'idempotency-key':'leave-1'};
  const left=await a('POST',root+'/'+room.id+'/leave','admin',undefined,leaveKey);assert.equal(left.statusCode,204,left.body);
  assert.equal((await a('POST',root+'/'+room.id+'/leave','admin',undefined,leaveKey)).statusCode,204,'same key, same result');
  for(const url of ['','/assets','/events'])assert.equal((await a('GET',root+'/'+room.id+url,'admin')).statusCode,404,url);
  const granted=(await w.db.admin.query('SELECT expires_at FROM fundacao.policies WHERE tenant_id=$1 AND policy_id=$2 ORDER BY policy_version DESC LIMIT 1',[A,'reader-'+room.id])).rows[0];
  assert.ok(granted.expires_at!==null&&granted.expires_at.getTime()<=Date.now(),'exit also repeals the rules granted to other people in the tenant');
  assert.ok((await b('GET',root+'/'+room.id,'admin')).json().revision>now.json().revision,'exit up the room review');
  // Support functions only respond to the session tenant: whoever left and who never entered does not discover owner, state or seal.
  for(const [outsider,id] of [[A,room.id],[C,room.id],[C,made.id]] as const){
   const r=(await w.app.withTenant(outsider,s=>s.query('SELECT dados.clean_room_owner($1) AS o, dados.clean_room_gone($1) AS g, dados.clean_room_sealed($1) AS s, dados.clean_room_member($1) AS m, dados.clean_room_active($1) AS a',[id]))).rows[0]!;
   assert.deepEqual([r.o,r.g,r.s,r.m,r.a],[false,false,true,false,false],'Tenant from outside gets nothing useful');
  }
  await assert.rejects(w.app.withTenant(A,s=>s.query('SELECT dados.clean_room_tenant_active($1,$2)',[room.id,B])),(e:unknown)=>(e as {code?:string}).code==='42883','a função com tenant livre não existe mais');
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT dados.clean_room_owner($1) AS o',[room.id]))).rows[0]!.o,true,'B is the owner of his office.');
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT dados.clean_room_owner($1) AS o',[made.id]))).rows[0]!.o,false,'B is a member, not an owner');
  assert.deepEqual(await visibleTo(A,room.id),zero,'the tenant who left reads nothing anymore');
  assert.equal((await w.db.admin.query('SELECT 1 FROM dados.clean_room_assets WHERE room_id=$1',[room.id])).rowCount,0,'the assets of those who left were erased');
  assert.deepEqual((await b('GET',root+'/'+room.id,'admin')).json().collaborators.map((x:any)=>x.alias),['creator']);
  assert.ok((await b('GET',root+'/'+room.id+'/events','admin')).json().items.some((e:any)=>e.kind==='collaborator_left'));
 });

 await t.test('owner swap and delete by owner; audit records all',async()=>{
  const room=await a('GET',root+'/'+made.id,'ana');
  const changed=await a('PUT',root+'/'+made.id+'/owner','ana',{ownerAlias:'partner'},match(room));assert.equal(changed.statusCode,200,changed.body);
  assert.equal(changed.json().ownerAlias,'partner');assert.equal(changed.json().ownerSubjectId,null);
  assert.equal((await a('GET',root+'/'+made.id,'ana')).statusCode,404,'without the owner\'s MANAGE rule, the ana no longer has access to the room.');
  assert.equal((await a('PUT',root+'/'+made.id+'/owner','admin',{ownerAlias:'partner'},match(changed))).statusCode,403,'the previous owner no longer changes');
  const events=await a('GET',root+'/'+made.id+'/events','admin');assert.equal(events.statusCode,200,events.body);
  const kinds=events.json().items.map((e:any)=>e.kind);
  for(const kind of ['room_created','collaborator_invited','collaborator_accepted','asset_added','asset_revised','asset_removed','owner_changed'])assert.ok(kinds.includes(kind),kind);
  assert.equal(events.json().items.find((e:any)=>e.kind==='collaborator_accepted').actorAlias,'partner');
  assert.equal(events.json().items.find((e:any)=>e.kind==='collaborator_accepted').actorSubjectId,null,'subject from another tenant does not appear');
  assert.equal((await b('GET',root+'/'+made.id+'/events','admin')).json().items.length,kinds.length,'B sees the same trail');
  assert.equal((await a('DELETE',root+'/'+made.id,'bob',undefined,match(changed))).statusCode,403);
  assert.equal((await a('DELETE',root+'/'+made.id,'admin',undefined,match(changed))).statusCode,403,'the previous owner lost power to erase');
  const ownerRule=(await w.db.admin.query('SELECT expires_at FROM fundacao.policies WHERE tenant_id=$1 AND policy_id=$2 ORDER BY policy_version DESC LIMIT 1',[A,'owner-clean-room-'+made.id])).rows[0];
  assert.ok(ownerRule.expires_at!==null&&ownerRule.expires_at.getTime()<=Date.now(),'the MANAGE rule of the previous owner has been revoked');
  const deleted=await b('DELETE',root+'/'+made.id,'admin',undefined,match(changed));assert.equal(deleted.statusCode,204,deleted.body);
  for(const table of ['clean_room_collaborators','clean_room_assets','clean_room_asset_sources'])assert.equal((await w.db.admin.query(`SELECT 1 FROM dados.${table} WHERE room_id=$1`,[made.id])).rowCount,0,table+' apagados com a sala');
  assert.equal((await a('GET',root+'/'+made.id,'admin')).statusCode,404);
  assert.equal((await a('GET',root,'ana')).json().items.some((x:any)=>x.id===made.id),false);
  const trail=(await w.db.admin.query("SELECT tenant_id FROM dados.clean_room_events WHERE kind='room_deleted' AND room_id=$1",[made.id])).rows;
  assert.deepEqual(trail.map(r=>r.tenant_id),[B],'the exclusion event was registered, in the tenant who deleted');
  assert.equal((await a('POST',root,'ana',{name:'retail'})).statusCode,201,'name goes back to free after delete');
 });
});
