import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import type {ResolvedIdentity} from '@datacube/identity';
import {publishPolicy,hostedAppCatalogResourcePolicyId} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import {semanticFor} from '../../src/semantic-runtime.ts';
import {A,WS1,buildWorld} from './world.ts';

test('Apps: Vector search index resource grants, revokes and requires to manage the index',async t=>{
 const w=await buildWorld();t.after(()=>w.close());
 const policy={versionKey:randomBytes(32)},ctx=adminContext(A,WS1);
 const info={runtimes:[],memoryBytes:256*1024**2,nanoCpus:1e9,maxRunning:1,running:0};
 const who=(subjectId:string,subjectKind:'human'|'service'='human'):ResolvedIdentity=>({principal:{tenantId:A,workspaceId:WS1,subjectId,subjectKind,groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3_600_000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'0'.repeat(64),expiresAt:0}});
 const ana=who('ana'),bob=who('bob');
 await w.app.withTenant(A,async s=>{
  for(const [kind,id,subject,operations] of [
   ['knowledge-chunk',undefined,'ana',['create','read','write']],['semantic-index',undefined,'ana',['create']],
   ['hosted_app',WS1,'ana',['create']],['hosted_app',WS1,'bob',['create']],
  ] as const)await publishPolicy(s,ctx,{policyId:`vec-${kind}-${subject}`,workspaceId:WS1,subject:{kind:'human',id:subject},resource:{kind,...(id?{id}:{})},operations:[...operations]});
 });
 const token=await w.token({sub:'ana',tenant:A,workspace:WS1});
 const post=(url:string,body:object,key:string)=>w.fastify.inject({method:'POST',url,headers:{authorization:'Bearer '+token,'idempotency-key':key},payload:body});
 assert.equal((await post('/v1/tess-documents',{id:'vec-doc',title:'Acervo',text:'Inventário sintético',classification:'internal'},'vec-doc')).statusCode,201);
 const created=await post('/v1/semantic-indexes',{name:'Vec index',sources:[{kind:'document',documentId:'vec-doc'}]},'vec-index');
 assert.equal(created.statusCode,202,created.body);
 const indexId=created.json().ref.id as string;
 const apps=(who:ResolvedIdentity,s:any)=>hostedAppsFor({session:s,identity:who,security:{policy}},'vec-'+who.principal.subjectId,info);
 const binding={alias:'vector-index',kind:'vector_search_index' as const,indexId,permission:'query' as const};
 const canQuery=(sp:string,id=indexId)=>w.app.withTenant(A,s=>semanticFor({security:{policy}} as any).getIndex(s,who(sp,'service'),id,{requestId:'vec-sp'})).then(()=>true,()=>false);
 const grant=(appId:string,id=indexId)=>hostedAppCatalogResourcePolicyId(WS1,appId,binding.alias,'semantic-index',id,'query');
 const live=async(appId:string,id=indexId)=>(await w.app.withTenant(A,s=>s.query('SELECT expires_at,purpose FROM fundacao.effective_policies WHERE policy_id=$1 ORDER BY policy_version DESC',[grant(appId,id)]))).rows[0];

 const plain=await w.app.withTenant(A,s=>apps(ana,s).create({name:'vec-plain',resources:[]},'vec-plain'));
 const bound=await w.app.withTenant(A,s=>apps(ana,s).create({name:'vec-bound',resources:[binding]},'vec-bound'));
 await t.test('App with the feature query the index; App without the feature not',async()=>{
  assert.equal(await canQuery(bound.servicePrincipal.id),true);
  assert.equal(await canQuery(plain.servicePrincipal.id),false);
  const page=await w.app.withTenant(A,s=>apps(ana,s).resources(bound.name));
  assert.deepEqual(page.items,[binding]);
 });
 await t.test('those who do not see or read the index only cannot link; nonexistent index is refused',async()=>{
  const before=(await w.testDb.admin.query('SELECT count(*)::int AS n FROM aplicacoes.hosted_apps WHERE tenant_id=$1',[A])).rows[0].n;
  await assert.rejects(w.app.withTenant(A,s=>apps(bob,s).create({name:'vec-bob',resources:[binding]},'vec-bob')),(e:any)=>e.status===404);
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{policyId:'vec-bob-read',workspaceId:WS1,subject:{kind:'human',id:'bob'},resource:{kind:'semantic-index',id:indexId},operations:['read']}));
  await assert.rejects(w.app.withTenant(A,s=>apps(bob,s).create({name:'vec-bob',resources:[binding]},'vec-bob-2')),(e:any)=>e.status===403);
  await assert.rejects(w.app.withTenant(A,s=>apps(ana,s).create({name:'vec-ghost',resources:[{...binding,indexId:'si-inexistente'}]},'vec-ghost')),(e:any)=>e.status===404);
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM aplicacoes.hosted_apps WHERE tenant_id=$1',[A])).rows[0].n,before);
 });
 await t.test('detach and exclude withdraw the concession',async()=>{
  const row=await w.app.withTenant(A,s=>apps(ana,s).get(bound.name));
  const unbound=await w.app.withTenant(A,s=>apps(ana,s).replaceResources(bound.name,{items:[]},row.revision,'vec-unbind'));
  assert.equal(await canQuery(bound.servicePrincipal.id),false);
  assert.equal((await live(bound.id))!.expires_at.getTime(),0);
  const again=await w.app.withTenant(A,s=>apps(ana,s).replaceResources(bound.name,{items:[binding]},unbound.revision,'vec-rebind'));
  assert.equal(await canQuery(bound.servicePrincipal.id),true);
  await w.app.withTenant(A,s=>apps(ana,s).remove(bound.name,again.revision));
  assert.equal((await live(bound.id))!.expires_at.getTime(),0);
  assert.equal(await canQuery(bound.servicePrincipal.id),false);
 });

 await t.test('the concession of SP expires along with the rule with a deadline of those who bind',async()=>{
  const until=new Date(Date.now()+3_600_000);
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{policyId:'vec-bob-timed',workspaceId:WS1,subject:{kind:'human',id:'bob'},resource:{kind:'semantic-index',id:indexId},operations:['read','write'],expiresAt:until}));
  const timed=await w.app.withTenant(A,s=>apps(bob,s).create({name:'vec-timed',resources:[binding]},'vec-timed'));
  assert.equal((await live(timed.id))!.expires_at.getTime(),until.getTime());
  assert.equal(await canQuery(timed.servicePrincipal.id),true);
 });
 await t.test('change the link to another index revokes the old one; SP does not rebuild the index',async()=>{
  const second=await post('/v1/semantic-indexes',{name:'Vec index 2',sources:[{kind:'document',documentId:'vec-doc'}]},'vec-index-2');
  assert.equal(second.statusCode,202,second.body);
  const otherId=second.json().ref.id as string;
  const swap=await w.app.withTenant(A,s=>apps(ana,s).create({name:'vec-swap',resources:[binding]},'vec-swap'));
  assert.equal(await canQuery(swap.servicePrincipal.id),true);
  await assert.rejects(w.app.withTenant(A,s=>semanticFor({security:{policy}} as any).rebuild(s,who(swap.servicePrincipal.id,'service'),indexId,1,'vec-sp-rebuild',{requestId:'vec-sp'})),(e:any)=>[403,404].includes(e.status));
  const row=await w.app.withTenant(A,s=>apps(ana,s).get(swap.name));
  await w.app.withTenant(A,s=>apps(ana,s).replaceResources(swap.name,{items:[{...binding,indexId:otherId}]},row.revision,'vec-swap-2'));
  assert.equal(await canQuery(swap.servicePrincipal.id),false);
  assert.equal(await canQuery(swap.servicePrincipal.id,otherId),true);
  assert.equal((await live(swap.id))!.expires_at.getTime(),0);
 });
});
