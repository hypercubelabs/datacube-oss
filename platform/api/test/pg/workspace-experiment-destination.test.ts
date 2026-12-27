// Public contract, identity, permissions, pagination across owners and namespace integrity.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {publishPolicy} from '@datacube/policy';
import {grantMembership} from '@datacube/identity';
import {adminContext} from '@datacube/runs/testing';
import {dat100World,A,B,WS} from './dat100-world.ts';
import type {Dat100World} from './dat100-world.ts';
async function folder(w:Dat100World,name:string){const r=await w.call('POST','/v1/folders',{name,parent:{tenantId:A,workspaceId:WS,kind:'folder',id:w.home,version:'current'}});assert.equal(r.statusCode,201,r.body);return r.json();}
async function experiment(w:Dat100World,name:string,parentId?:string){const r=await w.call('POST','/v1/tracking/experiments',{name,...parentId?{parentId}:{}});assert.equal(r.statusCode,201,r.body);return r.json();}

test('Experiment: canonical destination, Home by default, replay and refusals without parallel active',async()=>{
 const w=await dat100World();try{
  const selected=await folder(w,'Experiment destination'),other=await folder(w,'Other destination'),removed=await folder(w,'Removed destination');
  const body={name:'Selected experiment',parentId:selected.ref.id},key={'idempotency-key':'selected-experiment'},made=await w.call('POST','/v1/tracking/experiments',body,'ana',key);assert.equal(made.statusCode,201,made.body);const exp=made.json();assert.ok(isValid('TrackingExperiment',exp));assert.equal(exp.home.id,selected.ref.id);assert.match(exp.location,/\/Experiment destination$/);
  const replay=await w.call('POST','/v1/tracking/experiments',body,'ana',key);assert.equal(replay.statusCode,201,replay.body);assert.equal(replay.json().ref.id,exp.ref.id);
  assert.equal((await w.call('POST','/v1/tracking/experiments',{...body,parentId:other.ref.id},'ana',key)).statusCode,409);
  assert.equal((await experiment(w,'Home experiment')).home.id,w.home);
  let deep=selected;for(let n=0;n<5;n++){const r=await w.call('POST','/v1/folders',{name:'Deep '+n+' '+ 'x'.repeat(210),parent:deep.ref});assert.equal(r.statusCode,201,r.body);deep=r.json();}
  const deepExperiment=await experiment(w,'Deep experiment',deep.ref.id);assert.equal(deepExperiment.home.id,deep.ref.id);assert.ok(deepExperiment.location.length>1024);
  const file=await w.call('POST','/v1/files',{name:'Not a folder',parentId:w.home,content:'test'});assert.equal(file.statusCode,201,file.body);
  assert.equal((await w.call('DELETE',`/v1/folders/${removed.ref.id}`,undefined,'ana',{'if-match':`"${removed.revision}"`})).statusCode,204);
  const foreignWorkspace=(await w.call('GET','/v1/workspace',undefined,'ana',{},A,'ws-2')).json().home.ref.id,foreignTenant=(await w.call('GET','/v1/workspace',undefined,'ana',{},B,WS)).json().home.ref.id;
  for(const parentId of [removed.ref.id,file.json().ref.id,foreignWorkspace,foreignTenant,'missing-folder'])assert.equal((await w.call('POST','/v1/tracking/experiments',{name:'Must not exist',parentId})).statusCode,404);
  for(const folderId of [w.home]){
   const policy=(await w.db.admin.query("SELECT policy_id FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='folder' AND resource_id=$3 AND subject_kind='human' AND subject_id='ana'",[A,WS,folderId])).rows[0];assert.ok(policy);
   await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:policy.policy_id,subject:{kind:'human',id:'ana'},resource:{kind:'folder',id:folderId},operations:['read']}));
  }
  const retry=await w.call('POST','/v1/tracking/experiments',body,'ana',key);assert.equal(retry.statusCode,201,retry.body);assert.equal(retry.json().ref.id,exp.ref.id);assert.equal(retry.json().canEdit,false);
  assert.equal((await w.call('POST','/v1/tracking/experiments',{name:'Read only refused',parentId:selected.ref.id})).statusCode,404);
  assert.equal((await w.call('GET',`/v1/tracking/experiments/${exp.ref.id}`,undefined,'bob')).statusCode,404);
  assert.equal((await w.call('GET',`/v1/assets/${exp.ref.id}`)).statusCode,404);
  assert.equal((await w.call('PATCH',`/v1/assets/${exp.ref.id}`,{name:'Wrong owner'},'ana',{'if-match':'"1"'})).statusCode,404);
  assert.equal((await w.db.admin.query("SELECT count(*)::int AS count FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3",[A,WS,exp.ref.id])).rows[0].count,0);
  assert.equal((await w.db.admin.query("SELECT count(*)::int AS count FROM tess.experiments WHERE tenant_id=$1 AND workspace_id=$2",[A,WS])).rows[0].count,3);
 }finally{await w.close();}
});

test('Workspace: binary mixed pagination, source collision, backfill and identidade/politic bound cursor',async()=>{
 const w=await dat100World();try{
  const selected=await folder(w,'Mixed destination'),other=await folder(w,'Other destination'),files:{ref:{id:string}}[]=[];
  for(const name of ['A file','M same','Z file']){const r=await w.call('POST','/v1/files',{name,parentId:selected.ref.id,content:'test'});assert.equal(r.statusCode,201,r.body);files.push(r.json());}
  const hidden=await experiment(w,'A hidden',selected.ref.id),exps=[];for(const name of ['B experiment','M same','é experiment','😀 experiment'])exps.push(await experiment(w,name,selected.ref.id));
  // Negative state of retention in the database itself: candidate remains in the table, but the owner refuses it by the ledger.
  await w.db.admin.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'ml-experiment',$3,'user_request')",[A,WS,hidden.ref.id]);
  // Different owners IDs do not share PK; the list needs to keep both even in this deliberate collision.
  await w.db.admin.query('UPDATE tess.experiments SET experiment_id=$1 WHERE tenant_id=$2 AND workspace_id=$3 AND experiment_id=$4',[files[1]!.ref.id,A,WS,exps[1].ref.id]);
  const path=`/v1/folders/${selected.ref.id}/items?limit=2`,first=await w.call('GET',path);assert.equal(first.statusCode,200,first.body);assert.ok(isValid('FolderPage',first.json()));assert.ok(first.json().nextCursor);
  let page=first.json();const rows=[...page.items];for(let n=0;page.nextCursor&&n<10;n++){const r=await w.call('GET',path+'&cursor='+encodeURIComponent(page.nextCursor));assert.equal(r.statusCode,200,r.body);page=r.json();rows.push(...page.items);}assert.equal(page.nextCursor,null);
  assert.deepEqual(rows.map(r=>[r.name,r.kind]),[['A file','file'],['B experiment','ml-experiment'],['M same','file'],['M same','ml-experiment'],['Z file','file'],['é experiment','ml-experiment'],['😀 experiment','ml-experiment']]);assert.equal(rows.filter(r=>r.ref.id===files[1]!.ref.id).length,2);assert.ok(!JSON.stringify(rows).includes('A hidden'));
  const cursor=encodeURIComponent(first.json().nextCursor);
  assert.equal((await w.call('GET',`/v1/folders/${other.ref.id}/items?limit=2&cursor=${cursor}`)).statusCode,400);
  assert.equal((await w.call('GET',path+'&cursor='+cursor,undefined,'bob')).statusCode,400);
  assert.equal((await w.call('GET',path+'&cursor='+cursor.replace(/^./,c=>c==='A'?'B':'A'))).statusCode,400);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'mixed-policy-stamp',subject:{kind:'human',id:'ana'},resource:{kind:'folder',id:other.ref.id},operations:['read']}));
  assert.equal((await w.call('GET',path+'&cursor='+cursor)).statusCode,400);
  const current=(await w.call('GET',path)).json().nextCursor;assert.ok(current);
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:[]}));
  assert.equal((await w.call('GET',path+'&cursor='+encodeURIComponent(current))).statusCode,400);
 }finally{await w.close();}
});
