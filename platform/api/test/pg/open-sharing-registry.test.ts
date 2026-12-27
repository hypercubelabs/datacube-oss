// Public procurement and registration identity; creating metadata never grants data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {dat100World,A,B,WS} from './dat100-world.ts';

const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});
const share={name:'pedidos',description:'Pedidos para análise.'};

test('OpenSharing registry: authentication, owner, revision, replay and audit of preserved refusal',async()=>{
 const w=await dat100World();
 try{
  const root='/v1/open-sharing/shares';
  assert.equal((await w.call('GET',root,undefined,null)).statusCode,401);
  assert.equal((await w.call('POST',root,share,'ana')).statusCode,403);
  let r=await w.call('POST',root,share,'admin',{'idempotency-key':'share-create'});
  assert.equal(r.statusCode,201,r.body);const item=r.json();assert.equal(r.headers.etag,'"1"');
  assert.equal(item.publisherWorkspaceId,WS);assert.equal(item.ownerSubjectId,'admin');
  r=await w.call('POST',root,share,'admin',{'idempotency-key':'share-create'});
  assert.equal(r.statusCode,201,r.body);assert.equal(r.json().id,item.id);
  assert.equal((await w.call('POST',root,{...share,description:'outro'},'admin',{'idempotency-key':'share-create'})).statusCode,409);
  assert.equal((await w.call('GET',root+'/'+item.id,undefined,'bob')).statusCode,404);
  assert.deepEqual((await w.call('GET',root,undefined,'bob')).json().items,[]);
  assert.equal((await w.call('GET',root+'/'+item.id,undefined,'admin',{},B)).statusCode,404);
  assert.equal((await w.call('GET',root+'/'+item.id,undefined,'admin',{},A,'ws-2')).statusCode,404);
  assert.equal((await w.call('PUT',root+'/'+item.id,share,'admin')).statusCode,400);
  const update={...share,description:'Descrição atualizada.'};
  r=await w.call('PUT',root+'/'+item.id,update,'admin',{'if-match':'"1"','idempotency-key':'share-update'});
  assert.equal(r.statusCode,200,r.body);assert.equal(r.headers.etag,'"2"');
  r=await w.call('PUT',root+'/'+item.id,update,'admin',{'if-match':'"1"','idempotency-key':'share-update'});
  assert.equal(r.statusCode,200,r.body);assert.equal(r.json().revision,2);
  assert.equal((await w.call('PUT',root+'/'+item.id,share,'admin',{'if-match':'"1"'})).statusCode,409);
  const denied=await w.app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND operation='open-sharing.share.read' AND decision='denied'",[A]));
  assert.ok(denied.rowCount,'404 maintains audit after COMMIT');
 }finally{await w.close();}
});

test('OpenSharing registry: recipient requires living identities and registration does not create concessions',async()=>{
 const w=await dat100World();
 try{
  const state=()=>w.app.withTenant(A,async s=>({policies:(await s.query('SELECT count(*)::int AS n FROM fundacao.policies WHERE tenant_id=$1',[A])).rows[0]!.n,
   bindings:(await s.query('SELECT count(*)::int AS n FROM dados.catalog_workspace_bindings WHERE tenant_id=$1',[A])).rows[0]!.n,
   memberships:(await s.query('SELECT count(*)::int AS n FROM fundacao.memberships WHERE tenant_id=$1',[A])).rows[0]!.n}));
  const before=await state(),root='/v1/open-sharing/recipients',recipient={name:'analytics',description:'Análise local.',workspaceId:'ws-2',subjectId:'bob',subjectKind:'human'};
  assert.equal((await w.call('POST',root,{...recipient,subjectId:'unknown'},'admin')).statusCode,404);
  const results=await Promise.all([1,2].map(()=>w.call('POST',root,recipient,'admin',{'idempotency-key':'recipient-concurrent'})));
  for(const r of results)assert.equal(r.statusCode,201,r.body);
  assert.equal(results[0]!.json().id,results[1]!.json().id);
  const id=results[0]!.json().id;
  assert.equal((await w.call('POST',root,{...recipient,workspaceId:WS},'admin',{},B)).statusCode,201);
  assert.equal((await w.call('PUT',root+'/'+id,{...recipient,subjectId:'ana'},'admin',{'if-match':'"1"'})).statusCode,409,'recipient does not silently exchange identity');
  assert.equal((await w.call('POST','/v1/open-sharing/shares',share,'admin')).statusCode,201);
  assert.equal((await w.call('POST','/v1/open-sharing/shares',share,'admin',{},B)).statusCode,201);
  assert.deepEqual(await state(),before,'metadata do not grant policies, binding or membership');
  await w.app.withTenant(A,async s=>{
   for(const table of ['open_shares','open_share_recipients']){
    const rows=(await s.query('SELECT tenant_id FROM dados.'+table)).rows;
    assert.equal(rows.length,1);assert.ok(rows.every(r=>r.tenant_id===A),'RLS sem WHERE na tabela '+table);
   }
   const tables=(await s.query("SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,r.rolname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='dados' AND c.relname=ANY($1::text[])",[['open_shares','open_share_recipients']])).rows;
   assert.equal(tables.length,2);
   for(const row of tables){assert.equal(row.relrowsecurity,true);assert.equal(row.relforcerowsecurity,true);assert.equal(row.rolname,'dados_owner');}
  });
  assert.equal((await w.call('POST',root,{...recipient,token:'forged'},'admin')).statusCode,400);
 }finally{await w.close();}
});

test('OpenSharing registry: cursor is linked to identity, filter and collection review',async()=>{
 const w=await dat100World();
 try{
  const root='/v1/open-sharing/shares';
  for(const name of ['a','b'])assert.equal((await w.call('POST',root,{...share,name},'admin')).statusCode,201);
  const r=await w.call('GET',root+'?limit=1',undefined,'admin');assert.equal(r.statusCode,200,r.body);
  const cursor=r.json().nextCursor;assert.ok(cursor);
  const next=await w.call('GET',root+'?limit=1&cursor='+encodeURIComponent(cursor),undefined,'admin');
  assert.equal(next.statusCode,200,next.body);assert.equal(next.json().items[0].name,'b');
  assert.notEqual((await w.call('GET',root+'?limit=1&cursor='+encodeURIComponent(cursor),undefined,'bob')).statusCode,200);
  assert.notEqual((await w.call('GET',root+'?q=a&limit=1&cursor='+encodeURIComponent(cursor),undefined,'admin')).statusCode,200);
  assert.equal((await w.call('POST',root,{...share,name:'c'},'admin')).statusCode,201);
  assert.notEqual((await w.call('GET',root+'?limit=1&cursor='+encodeURIComponent(cursor),undefined,'admin')).statusCode,200);
 }finally{await w.close();}
});
