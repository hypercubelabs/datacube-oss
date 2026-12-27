// Isolation, privacy and CAS by the real handlers with own PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {revokeMembership} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {createSecretScopesService} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {createSecrets,keyEntryOf,workspaceSecretVault} from '@datacube/secrets';
import {A,B,WS,dat100World} from './dat100-world.ts';

test('Secret Scopes: ACL collective, private safe, rotation and insulation',async t=>{
 const value='own-fixture-'+randomBytes(16).toString('hex');
 const secrets=createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]}});
 const w=await dat100World({secrets});t.after(()=>w.close());
 const root='/v1/secret-scopes',admin=adminContext(A,WS);
 const identity:ResolvedIdentity={principal:{tenantId:A,workspaceId:WS,subjectKind:'human',subjectId:'ana',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+60000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'0'.repeat(64),expiresAt:0}};
 async function waitForLock(){
  for(let n=0;n<120;n++){
   const waiting=(await w.db.admin.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT pg_advisory_xact_lock%') AS waiting")).rows[0]!.waiting;
   if(waiting)return;
   await delay(25);
  }
  assert.fail('a requisição não aguardou a trava');
 }
 const match=(revision:number,key?:string)=>({'if-match':`"${revision}"`,...(key?{'idempotency-key':key}:{})});
 const made=await w.call('POST',root,{name:'Proof.Scope'},'ana',{'idempotency-key':'make-scope'});
 assert.equal(made.statusCode,201,made.body);
 const {id}=made.json(),path=root+'/'+id,acl='/v1/permissions/secret_scope/'+id;
 assert.deepEqual(made.json().access,{canRead:true,canWrite:true,canManage:true});
 const other=await w.call('POST',root,{name:'Other.Scope'});assert.equal(other.statusCode,201,other.body);
 const aclChange=async(level:'view'|'edit'|null)=>{
  const got=await w.call('GET',acl);assert.equal(got.statusCode,200,got.body);
  const changed=await w.call('PUT',acl,{changes:[{principal:{kind:'human',id:'bob'},level}]},'ana',{'if-match':String(got.headers.etag)});
  assert.equal(changed.statusCode,200,changed.body);
 };
 let keyId:string,oldCursor:string;
 await t.test('scope visible to members, keys filtered by ACL and tenant/workspace',async()=>{
  assert.equal((await w.call('POST',root,{name:'Proof.Scope'},'ana',{'idempotency-key':'make-scope'})).json().id,id);
  assert.equal((await w.call('POST',root,{name:'proof.scope'})).statusCode,409);
  assert.deepEqual((await w.call('GET',root,undefined,'bob')).json().items.map((r:{name:string})=>r.name),['Other.Scope','Proof.Scope']);
  for(const [tenant,workspace]of [[B,WS],[A,'ws-2']] as const){
   assert.deepEqual((await w.call('GET',root,undefined,'ana',{},tenant,workspace)).json().items,[]);
   assert.equal((await w.call('GET',path+'/keys',undefined,'ana',{},tenant,workspace)).statusCode,404);
  }
  const first=await w.call('PUT',path+'/keys/API.Key',{value},'ana',match(1));assert.equal(first.statusCode,200,first.body);
  keyId=first.json().key.id;assert.equal(first.headers.etag,'"2"');assert.ok(!first.body.includes(value)&&!first.body.includes('workspace-secret'));
  const second=await w.call('PUT',path+'/keys/db_key',{value:'é'.repeat(32768)},'ana',match(2));assert.equal(second.statusCode,200,second.body);
  assert.equal((await w.call('GET',path+'/keys',undefined,'bob')).statusCode,404);
  await aclChange('view');
  const firstPage=await w.call('GET',path+'/keys?limit=1',undefined,'bob');assert.equal(firstPage.statusCode,200,firstPage.body);
  assert.deepEqual(firstPage.json().items.map((r:{name:string})=>r.name),['API.Key']);oldCursor=firstPage.json().nextCursor;
  const next=await w.call('GET',path+'/keys?limit=1&cursor='+oldCursor,undefined,'bob');assert.deepEqual(next.json().items.map((r:{name:string})=>r.name),['db_key']);
  assert.equal((await w.call('GET',root+'/'+other.json().id+'/keys',undefined,'bob')).statusCode,404);
  assert.equal((await w.call('PUT',path+'/keys/api.key',{value},'bob',match(3))).statusCode,403);
  assert.equal((await w.call('DELETE',path,undefined,'bob',match(3))).statusCode,403);
  const isolation=await w.app.withTenant(B,async s=>({scopes:(await s.query('SELECT 1 FROM dados.secret_scopes')).rows.length,keys:(await s.query('SELECT 1 FROM dados.secret_scope_keys')).rows.length}));
  assert.deepEqual(isolation,{scopes:0,keys:0});
 });
 await t.test('CAS serializes rotation, replay and boundaries without remaining clear',async()=>{
  const over=await w.call('PUT',path+'/keys/api.key',{value:'é'.repeat(32769)},'ana',match(3));assert.equal(over.statusCode,400);
  assert.equal((await w.call('PUT',path+'/keys/api.key',{value:'\uD800'},'ana',match(3))).statusCode,400);
  assert.equal((await w.call('PUT',path+'/keys/%2E%2E',{value},'ana',match(3))).statusCode,404);
  const failure=createSecretScopesService({policy:w.policy,vault:{...workspaceSecretVault(secrets),async revoke(){throw new Refusal(503,'dependency_unavailable');}}});
  await assert.rejects(w.app.withTenant(A,s=>failure.putKey(s,identity,id,'api.key',{value},'"3"','fail-after-encrypt',{requestId:'fail-after-encrypt'})),(e:unknown)=>e instanceof Refusal&&e.status===503);
  assert.deepEqual((await w.db.admin.query('SELECT revision,revoked_at FROM fundacao.secrets WHERE tenant_id=$1 AND secret_id=$2',[A,keyId])).rows,[{revision:'1',revoked_at:null}]);
  const attempts=[{idempotency:'rotate-a',value:value+'-a'},{idempotency:'rotate-b',value:value+'-b'}];
  const results=await Promise.all(attempts.map(input=>w.call('PUT',path+'/keys/api.key',{value:input.value},'ana',match(3,input.idempotency))));
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
  const won=attempts[results.findIndex(r=>r.statusCode===200)]!;
  const replay=await w.call('PUT',path+'/keys/API.KEY',{value:won.value},'ana',match(3,won.idempotency));
  assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().revision,4);assert.equal(replay.json().key.id,keyId);assert.equal(replay.json().key.revision,2);
  assert.equal((await w.call('PUT',path+'/keys/api.key',{value},'ana',match(3,won.idempotency))).statusCode,409);
  assert.equal((await w.call('GET',path+'/keys?cursor='+oldCursor)).statusCode,409);
  const versions=(await w.db.admin.query(`SELECT revision,revoked_at IS NOT NULL AS revoked,position(convert_to($3,'UTF8') in ciphertext)>0 AS clear
   FROM fundacao.secrets WHERE tenant_id=$1 AND provider='workspace-secret' AND secret_id=$2 ORDER BY revision`,[A,keyId,value])).rows;
  assert.deepEqual(versions,[{revision:'1',revoked:true,clear:false},{revision:'2',revoked:false,clear:false}]);
  const leaks=(await w.db.admin.query(`SELECT
    EXISTS(SELECT 1 FROM dados.secret_scope_keys k WHERE k.tenant_id=$1 AND row_to_json(k)::text LIKE '%'||$2||'%') AS keys,
    EXISTS(SELECT 1 FROM fundacao.idempotency WHERE tenant_id=$1 AND receipt::text LIKE '%'||$2||'%') AS receipts,
    EXISTS(SELECT 1 FROM fundacao.audit a WHERE a.tenant_id=$1 AND row_to_json(a)::text LIKE '%'||$2||'%') AS audit`,[A,value])).rows[0];
  assert.deepEqual(leaks,{keys:false,receipts:false,audit:false});
 });
 await t.test('page waits for the recording and returns the keys with new revision',async()=>{
  const otherId=other.json().id,otherPath=root+'/'+otherId;
  const service=createSecretScopesService({policy:w.policy,vault:workspaceSecretVault(secrets)});
  let staged!:()=>void,release!:()=>void;
  const ready=new Promise<void>(resolve=>{staged=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
  const writing=w.app.withTenant(A,async s=>{
   await service.putKey(s,identity,otherId,'barrier',{value},'"1"','barrier-write',{requestId:'barrier-write'});
   staged();await hold;
  });
  await Promise.race([ready,writing]);
  const reading=w.call('GET',otherPath+'/keys');
  try{await waitForLock();}finally{release();await writing;}
  const page=await reading;assert.equal(page.statusCode,200,page.body);
  assert.equal(page.json().revision,2);assert.equal(page.json().items[0].name,'barrier');
  assert.equal((await w.call('DELETE',otherPath+'/keys/barrier',undefined,'ana',match(2))).statusCode,204);
 });
 await t.test('edit writes keys, scope/ACL require management, deletion and recreation avoid ABA',async()=>{
  await aclChange('edit');
  const created=await w.call('PUT',path+'/keys/extra',{value},'bob',match(4));assert.equal(created.statusCode,200,created.body);
  assert.equal((await w.call('DELETE',path,undefined,'bob',match(5))).statusCode,403);
  const before=await w.call('GET',acl);assert.equal(before.statusCode,200,before.body);
  const escalation=await w.call('PUT',acl,{changes:[{principal:{kind:'human',id:'bob'},level:'manage'}]},'bob',{'if-match':String(before.headers.etag)});assert.equal(escalation.statusCode,403);
  const drop=()=>w.call('DELETE',path+'/keys/extra',undefined,'bob',match(5,'delete-extra'));
  assert.equal((await drop()).statusCode,204);
  const replacement=await w.call('PUT',path+'/keys/EXTRA',{value},'ana',match(6));assert.equal(replacement.statusCode,200,replacement.body);
  assert.notEqual(replacement.json().key.id,created.json().key.id);
  assert.equal((await drop()).statusCode,204);
  assert.equal((await w.call('GET',path+'/keys')).json().items.length,3);
  await aclChange(null);
  for(const rule of [{purpose:'service'},{expiresAt:new Date(0)}]){
   await w.app.withTenant(A,s=>publishPolicy(s,admin,{policyId:'bob-limited-secret-scope',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'secret_scope',id},operations:['read'],...rule}));
   assert.equal((await w.call('GET',path+'/keys',undefined,'bob')).statusCode,404);
  }
  const remove=()=>w.call('DELETE',path,undefined,'ana',match(7,'delete-scope'));
  assert.equal((await remove()).statusCode,204);assert.equal((await remove()).statusCode,204);
  assert.equal((await w.call('GET',path)).statusCode,404);
  const active=(await w.db.admin.query(`SELECT count(*)::int AS n FROM fundacao.secrets WHERE tenant_id=$1 AND provider='workspace-secret' AND revoked_at IS NULL`,[A])).rows[0]!.n;
  assert.equal(active,0);
  const again=await w.call('POST',root,{name:'proof.scope'});assert.equal(again.statusCode,201,again.body);assert.notEqual(again.json().id,id);
  assert.equal((await w.call('GET',root+'/'+again.json().id+'/keys',undefined,'bob')).statusCode,404);
 });
 await t.test('membership revoked during wait for the lock prevents creating',async()=>{
  let locked!:()=>void,release!:()=>void;
  const acquired=new Promise<void>(resolve=>{locked=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
  const holding=w.app.withTenant(A,async s=>{
   await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`secret-scopes\n${A}\n${WS}`]);locked();await hold;
  });
  await acquired;
  const pending=w.call('POST',root,{name:'revoked-during-lock'},'bob');
  try{
   await waitForLock();
   await w.app.withTenant(A,s=>revokeMembership(s,admin,{workspaceId:WS,subjectId:'bob'}));
  }finally{release();await holding;}
  assert.equal((await pending).statusCode,403);
  assert.equal((await w.db.admin.query("SELECT 1 FROM dados.secret_scopes WHERE name='revoked-during-lock'")).rowCount,0);
 });
});
