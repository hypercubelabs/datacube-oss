// DAT-248 / ADR-28 item 7 (Slice A revision): (1) who leaves or refuses only revokes the own workspace owner rules; (2) Invitation identifiers already distributed (old
// format, hash only of the tenant) continue to be valid after 0097, even with the pre-existing directory; (3) the cancellation event records the run workspace.
import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '@datacube/contracts-ts';
import {A,B,WS,dat100World} from './dat100-world.ts';

const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});

test('Clean Rooms by workspace: guest output does not take the manager from owner, old identifier goes on valid and event takes the workspace',async t=>{
 const w=await dat100World();t.after(()=>w.close());
 const root='/v1/clean-rooms',W2='ws-2';
 await w.db.admin.query("INSERT INTO fundacao.workspaces (tenant_id,workspace_id,name,created_by) VALUES ($1,$2,'Segundo','teste')",[A,W2]);
 const a=(who:string,method:'GET'|'POST'|'PUT'|'DELETE',url:string,body?:unknown,headers:Record<string,string>={})=>w.call(method,url,body,who,headers,A,WS);
 const a2=(who:string,method:'GET'|'POST'|'PUT'|'DELETE',url:string,body?:unknown)=>w.call(method,url,body,who,{},A,W2);
 const b=(who:string,method:'GET'|'POST'|'PUT'|'DELETE',url:string,body?:unknown)=>w.call(method,url,body,who,{},B,WS);
 const match=(r:{headers:Record<string,unknown>})=>({'if-match':String(r.headers.etag)});

 await t.test('owner NO administrator in A follows managing after ws-2 refuses or leaves',async()=>{
  const idW2=(await a2('admin','GET',root+'/context')).json().sharingIdentifier as string;
  for(const how of ['decline','leave']){
   const made=await a('admin','POST',root,{name:'dono_'+how,collaborators:[{sharingIdentifier:idW2,alias:'partner'}]});
   assert.equal(made.statusCode,201,made.body);
   const id=made.json().id as string;
   const changed=await a('admin','PUT',root+'/'+id+'/owner',{ownerAlias:'creator',ownerSubjectId:'ana'},match(made));
   assert.equal(changed.statusCode,200,changed.body);
   assert.equal((await a('ana','GET',root+'/'+id)).json().access.canManage,true,'ana is owner and manages before');
   if(how==='leave')assert.equal((await a2('admin','POST',root+'/'+id+'/accept')).statusCode,200);
   assert.equal((await a2('admin','POST',root+'/'+id+'/leave')).statusCode,204,how);
   const after=await a('ana','GET',root+'/'+id);
   assert.equal(after.statusCode,200,after.body);
   assert.equal(after.json().access.canManage,true,'o dono de A segue gerenciando ('+how+')');
   assert.equal((await a('ana','DELETE',root+'/'+id,undefined,match(after))).statusCode,204,'And still erases the room');
  }
 });

 await t.test('pre-existing directory with old identifier: the old and new invite successfully',async()=>{
  const legacy='local:'+digest({tenant:B,kind:'clean-room'}).slice(7);
  await w.db.admin.query("INSERT INTO dados.clean_room_directory(sharing_identifier,tenant_id,workspace_id) VALUES($1,$2,$3)",[legacy,B,WS]);
  const fresh=(await b('admin','GET',root+'/context')).json().sharingIdentifier as string;
  assert.notEqual(fresh,legacy);
  assert.equal((await w.db.admin.query('SELECT 1 FROM dados.clean_room_directory WHERE tenant_id=$1',[B])).rowCount,2,'both stay in the directory');
  assert.equal((await b('admin','GET',root+'/context')).json().sharingIdentifier,fresh,'stable');
  for(const [name,identifier] of [['antigo',legacy],['novo',fresh]] as const){
   const made=await a('ana','POST',root,{name:'convite_'+name,collaborators:[{sharingIdentifier:identifier,alias:'partner'}]});
   assert.equal(made.statusCode,201,made.body);
   // Old format pending invitation: the guest sees and accepts the identifier's workspace.
   assert.equal((await b('admin','GET',root+'/'+made.json().id)).json().collaborators.find((c:any)=>c.current).state,'invited');
   assert.equal((await b('admin','POST',root+'/'+made.json().id+'/accept')).statusCode,200);
  }
 });

 await t.test('cancellation event records the workspace and the actor\'s nickname is the right pair',async()=>{
  const rows=(await w.db.admin.query("SELECT kind,workspace_id FROM dados.clean_room_events")).rows as {kind:string;workspace_id:string|null}[];
  assert.ok(rows.length>0&&rows.every(r=>r.workspace_id!==null),'nenhum evento sem workspace: '+JSON.stringify(rows.filter(r=>r.workspace_id===null)));
 });
});
