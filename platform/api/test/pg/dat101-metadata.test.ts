import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

test('S3 HTTP: rename with ETag/replay and DELETE force protected',async()=>{
 const w=await dat100World();try{
  assert.equal((await w.call('POST','/v1/catalogs',{name:'rename_test'})).statusCode,201);
  assert.equal((await w.call('POST','/v1/catalogs/rename_test/schemas',{name:'child'})).statusCode,201);
  const path='/v1/catalogs/rename_test',body={name:'renamed_test'},headers={'if-match':'"1"','idempotency-key':'rename'};
  assert.equal((await w.call('PUT',path,body,'bob',headers)).statusCode,404);
  const changed=await w.call('PUT',path,body,'ana',headers);assert.equal(changed.statusCode,200,changed.body);assert.equal(changed.headers.etag,'"2"');
  assert.deepEqual((await w.call('PUT',path,body,'ana',headers)).json(),changed.json());
  assert.equal((await w.call('GET',path)).statusCode,404);
  assert.equal((await w.call('DELETE','/v1/catalogs/renamed_test',undefined,'ana',{'if-match':'"2"'})).statusCode,409);
  assert.equal((await w.call('DELETE','/v1/catalogs/renamed_test?force=wrong',undefined,'ana',{'if-match':'"2"'})).statusCode,400);
  const del={'if-match':'"2"','idempotency-key':'delete'};
  assert.equal((await w.call('DELETE','/v1/catalogs/renamed_test?force=true',undefined,'bob',del)).statusCode,404);
  const removed=await w.call('DELETE','/v1/catalogs/renamed_test?force=true',undefined,'ana',del);assert.equal(removed.statusCode,204,removed.body);
  assert.equal((await w.call('DELETE','/v1/catalogs/renamed_test?force=true',undefined,'ana',del)).statusCode,204);
  assert.ok((await w.app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE decision='denied' AND operation='catalog.catalog.delete'"))).rowCount!>0);
 }finally{await w.close();}
});

test('S1 tags: values, CAS, replay, autocomplete authorized and tenant/workspace isolation', async () => {
  const w = await dat100World();
  try {
    const doc = await w.notebook('Tags DAT-101'), url = `/v1/tags/notebook/${doc.ref.id}`;
    const before = await w.call('GET',url);
    assert.equal(before.statusCode,200,before.body);
    const body={tags:[{key:'domain',value:'finance'},{key:'reviewed'}]}, headers={'if-match':String(before.headers.etag),'idempotency-key':'tags-dat101'};
    const saved=await w.call('PUT',url,body,'ana',headers);
    assert.equal(saved.statusCode,200,saved.body);
    assert.deepEqual(saved.json().tags,body.tags.map(tag=>({...tag,governed:false,system:false})));
    assert.deepEqual((await w.call('PUT',url,body,'ana',headers)).json(),saved.json());
    assert.equal((await w.call('PUT',url,body,'ana',{'if-match':'"1"'})).statusCode,409);
    assert.equal((await w.call('GET',url,undefined,'bob')).statusCode,404);
    assert.equal((await w.call('PUT',url,body,'bob',{'if-match':'"2"'})).statusCode,404);
    assert.ok((await w.app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE subject_id='bob' AND decision='denied'"))).rowCount!>0);
    assert.deepEqual((await w.call('GET','/v1/tags/keys?prefix=d',undefined,'bob')).json().items,[]);
    assert.deepEqual((await w.call('GET','/v1/tags/keys?prefix=d')).json().items,[{key:'domain',values:['finance']}]);
    assert.equal((await w.call('GET',url,undefined,'ana',{},B)).statusCode,404);
    assert.equal((await w.call('GET',url,undefined,'ana',{},A,'ws-2')).statusCode,404);
    assert.equal((await w.app.withTenant(B,s=>s.query('SELECT 1 FROM fundacao.object_metadata'))).rowCount,0);
    assert.equal((await w.db.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='fundacao.object_metadata'::regclass")).rows[0].relforcerowsecurity,true);
    assert.equal((await w.app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE workspace_id=$1 AND operation='metadata.tags.write'",[WS]))).rowCount,1);
    const invalid=[{tags:Array.from({length:51},(_,n)=>({key:'tag'+n}))},{tags:[{key:'bad.key'}]},{tags:[{key:' leading'}]},{tags:[{key:'trailing '}]},{tags:[{key:'a',value:'x'.repeat(257)}]}];
    for(const value of invalid)assert.equal((await w.call('PUT',url,value,'ana',{'if-match':'"2"'})).statusCode,400);
    const boundary={tags:[{key:'a'.repeat(256),value:'v'.repeat(256)}]};
    assert.equal((await w.call('PUT',url,boundary,'ana',{'if-match':'"2"'})).statusCode,200);
  } finally { await w.close(); }
});

test('S2 HTTP: contract, ETag, idempotence, audit of refusal and governed tag',async()=>{
 const w=await dat100World();try{
  const created=await w.call('POST','/v1/catalogs',{name:'policies'});assert.equal(created.statusCode,201,created.body);
  const body={name:'Visibilidade',type:'row_filter',securable:'catalog:policies',expression:'true'};
  const saved=await w.call('POST','/v1/policies',body,'ana',{'idempotency-key':'policy-create'});assert.equal(saved.statusCode,201,saved.body);assert.equal(saved.headers.etag,'"1"');
  assert.deepEqual((await w.call('POST','/v1/policies',body,'ana',{'idempotency-key':'policy-create'})).json(),saved.json());
  const path='/v1/policies/'+saved.json().id;
  assert.equal((await w.call('GET','/v1/policies?securable=catalog:policies',undefined,'bob')).statusCode,404);
  assert.equal((await w.call('PUT',path,body)).statusCode,400);
  const updated=await w.call('PUT',path,{...body,expression:'false'},'ana',{'if-match':'"1"'});assert.equal(updated.statusCode,200,updated.body);assert.equal(updated.headers.etag,'"2"');
  assert.equal((await w.call('PUT',path,body,'ana',{'if-match':'"1"'})).statusCode,409);
  const denied=await w.call('DELETE',path,undefined,'bob',{'if-match':'"2"'});assert.equal(denied.statusCode,404,denied.body);
  assert.ok((await w.app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE subject_id='bob' AND decision='denied'"))).rowCount!>0);
  const deleted=await w.call('DELETE',path,undefined,'ana',{'if-match':'"2"','idempotency-key':'policy-delete'});assert.equal(deleted.statusCode,204,deleted.body);
  assert.equal((await w.call('DELETE',path,undefined,'ana',{'if-match':'"2"','idempotency-key':'policy-delete'})).statusCode,204);
  assert.equal((await w.call('POST','/v1/governed-tags',{key:'sensitivity'},'admin')).statusCode,403);
 }finally{await w.close();}
});

test('S3 HTTP: Certification in PUT with ETag and system tag preserved by S1 dialog',async()=>{
 const w=await dat100World();try{
  assert.equal((await w.call('POST','/v1/catalogs',{name:'certification'})).statusCode,201);
  const path='/v1/catalogs/certification',body={certification:'certified'};
  assert.equal((await w.call('PUT',path,body,'ana',{'if-match':'"1"'})).statusCode,403);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'assign-system-certification',subject:{kind:'human',id:'ana'},resource:{kind:'governed_tag',id:digest('system.certification_status').slice(7)},operations:['assign']}));
  const saved=await w.call('PUT',path,body,'ana',{'if-match':'"1"','idempotency-key':'certification-save'});assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.headers.etag,'"2"');assert.equal(saved.json().certification,'certified');
  assert.deepEqual((await w.call('PUT',path,body,'ana',{'if-match':'"1"','idempotency-key':'certification-save'})).json(),saved.json());
  const tagsPath='/v1/tags/catalog/certification',tags=await w.call('GET',tagsPath);assert.deepEqual(tags.json().tags,[{key:'system.certification_status',value:'certified',system:true,governed:false}]);
  const ordinary=await w.call('PUT',tagsPath,{tags:[]},'ana',{'if-match':String(tags.headers.etag)});assert.equal(ordinary.statusCode,200,ordinary.body);
  assert.equal((await w.call('GET',path)).json().certification,'certified');
  assert.equal((await w.call('PUT',path,{certification:'deprecated'},'ana',{'if-match':'"1"'})).statusCode,409);
 }finally{await w.close();}
});

test('HTTP S3: Owner transfer preserves ETag and new authority',async()=>{
 const w=await dat100World();try{
  assert.equal((await w.call('POST','/v1/catalogs',{name:'owner_test'})).statusCode,201);
  const path='/v1/catalogs/owner_test';assert.equal((await w.call('GET',path,undefined,'bob')).statusCode,404);
  const moved=await w.call('PUT',path,{owner:'bob'},'ana',{'if-match':'"1"'});assert.equal(moved.statusCode,200,moved.body);assert.equal(moved.json().ownerSubjectId,'bob');assert.equal(moved.headers.etag,'"2"');
  assert.equal((await w.call('GET',path,undefined,'bob')).json().ownerSubjectId,'bob');
  assert.equal((await w.call('PUT',path,{owner:'ana'},'ana',{'if-match':'"2"'})).statusCode,403);
  const back=await w.call('PUT',path,{owner:'ana'},'bob',{'if-match':'"2"'});assert.equal(back.statusCode,200,back.body);assert.equal(back.json().ownerSubjectId,'ana');
  assert.equal((await w.call('GET',path,undefined,'bob')).statusCode,404);
 }finally{await w.close();}
});
