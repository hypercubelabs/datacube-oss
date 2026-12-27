import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {revokeMembership,findMemberships} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {createSearchService} from '@datacube/search';
import {publishPolicy,operationsFor,hostedAppResourcePolicyId} from '@datacube/policy';
import {seedDuckdbEngine,seedPythonEngine,adminContext} from '@datacube/runs/testing';
import {registerComputePool} from '@datacube/runs';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import {A,B,WS1,buildWorld} from './world.ts';

test('Apps: creation with resources is atomic and maintains identity/idempotence',async t=>{
 const w=await buildWorld();t.after(()=>w.close());
 const principal={tenantId:A,workspaceId:WS1,subjectId:'ana',subjectKind:'human' as const,groups:['analysts'],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3_600_000).toISOString()};
 const identity:ResolvedIdentity={principal,delegate:null,token:{jti:null,sid:null,fingerprint:'0'.repeat(64),expiresAt:0}};
 const policy={versionKey:randomBytes(32)},ctx=adminContext(A,WS1);
 const info={runtimes:[],memoryBytes:256*1024**2,nanoCpus:1e9,maxRunning:1,running:0};
 const sql={alias:'sql-warehouse',kind:'sql_warehouse' as const,poolId:'pool-duckdb',permission:'use' as const};
 await w.app.withTenant(A,async s=>{
  const seeded=await seedDuckdbEngine(s,ctx,WS1,{usersCanUse:false});
  await registerComputePool(s,ctx,WS1,{poolId:'denied-pool',engineId:seeded.engineId,state:'ready',maxConcurrentRuns:1,maxQueuedRuns:5,budget:seeded.pool.pool.budget});
  await publishPolicy(s,ctx,{policyId:'create-resource-app',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS1},operations:['create']});
  await publishPolicy(s,ctx,{policyId:'manage-resource-pool',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:sql.poolId},operations:operationsFor('compute_pool','manage')});
 });
 const counts=async()=> (await w.testDb.admin.query(`SELECT
  (SELECT count(*)::int FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2) AS apps,
  (SELECT count(*)::int FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id LIKE 'app-%') AS principals,
  (SELECT count(*)::int FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND (policy_id LIKE 'owner-hosted-app-%' OR policy_id LIKE 'hosted-resource-%')) AS policies,
  (SELECT count(*)::int FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2) AS resources`,[A,WS1])).rows[0];
 await t.test('second appeal refused reverse App, SP and first grant',async()=>{
  const before=await counts();
  await assert.rejects(w.app.withTenant(A,s=>hostedAppsFor({session:s,identity,security:{policy}},'create-denied',info).create({name:'create-denied',resources:[sql,{...sql,alias:'denied',poolId:'denied-pool'}]},'create-denied')),error=>[403,404].includes((error as {status:number}).status));
  assert.deepEqual(await counts(),before);
 });
 await t.test('creation and replay preserve a App/SP/grant and coherent review',async()=>{
  const input={name:'create-bound',resources:[sql]};
  const create=()=>w.app.withTenant(A,s=>hostedAppsFor({session:s,identity,security:{policy}},'create-bound',info).create(input,'create-bound'));
  const created=await create(),replayed=await create();
  assert.equal(created.id,replayed.id);assert.equal(created.revision,2);assert.equal(replayed.revision,2);assert.equal(created.computeState,'STOPPED');
  const state=await w.app.withTenant(A,async s=>({page:await hostedAppsFor({session:s,identity,security:{policy}},'read-created',info).resources(created.name),memberships:await findMemberships(s,created.servicePrincipal.id,WS1)}));
  assert.deepEqual(state.page,{items:[sql],revision:created.revision});
  assert.equal(state.memberships.length,1);assert.equal(state.memberships[0]!.subjectKind,'service');assert.deepEqual(state.memberships[0]!.groups,[]);
  assert.deepEqual(await counts(),{apps:1,principals:1,policies:2,resources:1});
 });
 assert.deepEqual(w.unexpected,[]);
});

test('Apps: Atomic SQL/CAS/RLS bond, limited concession and revocation only of the managed rule',async t=>{
 const w=await buildWorld();t.after(()=>w.close());
 const principal={tenantId:A,workspaceId:WS1,subjectId:'ana',subjectKind:'human' as const,groups:['analysts'],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3_600_000).toISOString()};
 const identity:ResolvedIdentity={principal,delegate:null,token:{jti:null,sid:null,fingerprint:'0'.repeat(64),expiresAt:0}};
 const policy={versionKey:randomBytes(32)},ctx=adminContext(A,WS1);
 const sql={alias:'sql-warehouse',kind:'sql_warehouse',poolId:'pool-duckdb',permission:'use'};
 const {created,second}=await w.app.withTenant(A,async session=>{
  const seeded=await seedDuckdbEngine(session,ctx,WS1,{usersCanUse:false});
  await registerComputePool(session,ctx,WS1,{poolId:'pool-second',engineId:seeded.engineId,state:'ready',maxConcurrentRuns:1,maxQueuedRuns:5,budget:seeded.pool.pool.budget});
  await seedPythonEngine(session,ctx,WS1,{usersCanUse:false});
  await publishPolicy(session,ctx,{policyId:'create-hosted',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS1},operations:['create']});
  const security={policy,identity:w.identity,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:policy.versionKey})};
  const service=hostedAppsFor({session,identity,security},'create-own',{runtimes:[],memoryBytes:256*1024**2,nanoCpus:1e9,maxRunning:1,running:0});
  return {created:await service.create({name:'resources-proof'},'create-own'),second:await service.create({name:'resources-other'},'create-other')};
 });
 const token=await w.token({sub:'ana'}),other=await w.token({sub:'bob'}),foreign=await w.token({sub:'zed',tenant:B});
 const url='/v1/hosted-apps/resources-proof/resources';
 const put=async(items:unknown[],revision:number,key:string,auth=token)=>w.fastify.inject({method:'PUT',url,headers:{authorization:'Bearer '+auth,'if-match':`"${revision}"`,'idempotency-key':key},payload:{items}});
 const ruleId=hostedAppResourcePolicyId(WS1,created.id,sql.alias,sql.poolId);
 const state=()=>w.app.withTenant(A,async s=>({bindings:(await s.query('SELECT * FROM aplicacoes.hosted_app_resources')).rows,policies:(await s.query('SELECT * FROM fundacao.effective_policies WHERE policy_id=$1',[ruleId])).rows}));
 await t.test('without Can manage no warehouse does not grant; batch refused leaves no partial rule',async()=>{
  const denied=await put([sql],1,'no-manage');assert.equal(denied.statusCode,404,denied.body);
  assert.equal((await state()).bindings.length,0);
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{policyId:'warehouse-manager',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:sql.poolId},operations:operationsFor('compute_pool','manage'),purpose:'interactive',expiresAt:new Date(Date.now()+120_000)}));
  const mixed=await put([sql,{...sql,alias:'not-sql',poolId:'pool-default'}],1,'mixed-denied');
  assert.equal(mixed.statusCode,404,mixed.body);assert.deepEqual((await state()).policies,[]);assert.deepEqual((await state()).bindings,[]);
  const duplicate=await put([sql,sql],1,'duplicate');assert.equal(duplicate.statusCode,400);
 });
 await t.test('grant limitado, Can manage App, CAS, replay e namespace protegido',async()=>{
  const added=await put([sql],1,'attach');assert.equal(added.statusCode,200,added.body);assert.equal(added.json().revision,2);
  const snapshot=await state();assert.equal(snapshot.bindings.length,1);const owned=snapshot.policies[0]!;
  const foreignRows=await w.app.withTenant(B,s=>s.query('SELECT * FROM aplicacoes.hosted_app_resources'));assert.equal(foreignRows.rows.length,0);
  await assert.rejects(w.app.withTenant(B,s=>s.query(`INSERT INTO aplicacoes.hosted_app_resources(tenant_id,workspace_id,app_id,alias,kind,pool_id,permission,created_by) VALUES($1,$2,$3,'forged','sql_warehouse',$4,'use','zed')`,[A,WS1,created.id,sql.poolId])),(e:unknown)=>(e as {code?:string}).code==='42501');
  const rls=await w.testDb.admin.query(`SELECT c.relrowsecurity,c.relforcerowsecurity,r.rolname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='aplicacoes' AND c.relname='hosted_app_resources'`);assert.deepEqual(rls.rows,[{relrowsecurity:true,relforcerowsecurity:true,rolname:'aplicacoes_owner'}]);
  assert.equal(owned.subject_id,created.servicePrincipal.id);assert.deepEqual(owned.operations,['execute','read']);assert.equal(owned.purpose,'interactive');assert.ok(owned.expires_at instanceof Date);
  assert.equal((await put([sql],1,'attach')).statusCode,200);assert.equal((await put([],1,'stale')).statusCode,409);
  assert.equal((await w.get(url,other)).status,404);assert.equal((await w.get(url,foreign)).status,404);
  assert.equal((await put([],2,'foreign',foreign)).statusCode,404);
  const forged=await w.fastify.inject({method:'PUT',url,headers:{authorization:'Bearer '+token,'if-match':'"2"','idempotency-key':'forged-identity'},payload:{items:[{...sql,subjectId:'bob'}]}});assert.equal(forged.statusCode,400);
  const permissions=await w.get('/v1/permissions/compute_pool/'+sql.poolId,token);
  const managed=permissions.body.grants.find((g:{policyId:string})=>g.policyId===ruleId);assert.equal(managed.editable,false);
  const bypass=await w.fastify.inject({method:'PUT',url:'/v1/permissions/compute_pool/'+sql.poolId,headers:{authorization:'Bearer '+token,'idempotency-key':'bypass-managed','if-match':permissions.body.etag},payload:{changes:[{principal:{kind:'service',id:created.servicePrincipal.id},policyId:ruleId,level:'manage'}]}});
  assert.equal(bypass.statusCode,403,bypass.body);
  const manual=await w.fastify.inject({method:'PUT',url:'/v1/permissions/compute_pool/'+sql.poolId,headers:{authorization:'Bearer '+token,'idempotency-key':'manual-without-id','if-match':permissions.body.etag},payload:{changes:[{principal:{kind:'service',id:created.servicePrincipal.id},level:'view'}]}});
  assert.equal(manual.statusCode,200,manual.body);assert.deepEqual((await state()).policies[0]!.operations,['execute','read']);
  const revokeManual=await w.fastify.inject({method:'PUT',url:'/v1/permissions/compute_pool/'+sql.poolId,headers:{authorization:'Bearer '+token,'idempotency-key':'remove-manual-without-id','if-match':manual.json().etag},payload:{changes:[{principal:{kind:'service',id:created.servicePrincipal.id},level:null}]}});
  assert.equal(revokeManual.statusCode,200,revokeManual.body);assert.deepEqual((await state()).policies[0]!.operations,['execute','read']);
 });
 await t.test('retarget and level change only revoke the previous policy; according to isolated App',async()=>{
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{policyId:'second-warehouse-manager',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:'pool-second'},operations:operationsFor('compute_pool','manage')}));
  const target={...sql,poolId:'pool-second'};
  assert.equal((await put([target],2,'retarget')).statusCode,200);assert.equal((await state()).policies[0]!.expires_at.getTime(),0);
  assert.equal((await put([{...target,permission:'manage'}],3,'upgrade')).statusCode,200);
  const nextId=hostedAppResourcePolicyId(WS1,created.id,target.alias,target.poolId);
  let next=await w.app.withTenant(A,s=>s.query('SELECT operations FROM fundacao.effective_policies WHERE policy_id=$1',[nextId]));assert.ok(next.rows[0]!.operations.includes('grant'));
  assert.equal((await put([target],4,'downgrade')).statusCode,200);
  next=await w.app.withTenant(A,s=>s.query('SELECT operations FROM fundacao.effective_policies WHERE policy_id=$1',[nextId]));assert.deepEqual(next.rows[0]!.operations,['execute','read']);
  assert.equal((await put([sql],5,'retarget-back')).statusCode,200);
  const attachedOther=await w.fastify.inject({method:'PUT',url:'/v1/hosted-apps/resources-other/resources',headers:{authorization:'Bearer '+token,'if-match':'"1"','idempotency-key':'attach-other'},payload:{items:[sql]}});
  assert.equal(attachedOther.statusCode,200,attachedOther.body);
 });
 await t.test('sharing restriction also applies to other aliases of the App',async()=>{
  await w.app.withTenant(A,async s=>{
   await publishPolicy(s,ctx,{policyId:'warehouse-manager',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:sql.poolId},operations:operationsFor('compute_pool','manage'),expiresAt:new Date(0)});
   await publishPolicy(s,ctx,{policyId:'restricted-manager',workspaceId:WS1,subject:{kind:'group',id:'analysts'},resource:{kind:'compute_pool',id:sql.poolId},operations:operationsFor('compute_pool','manage')});
   await s.query(`INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits,options) VALUES($1,$2,'Test','UTC','{}',$3) ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET options=EXCLUDED.options`,[A,WS1,JSON.stringify({restrictSharingGroups:['analysts']})]);
  });
  const denied=await put([sql,{...sql,alias:'second'}],6,'restricted');assert.equal(denied.statusCode,403,denied.body);assert.equal((await state()).bindings.filter(r=>r.app_id===created.id).length,1);
 });
 await t.test('remove after loss of the warehouse and SP revoked; manual grant and other service preserved',async()=>{
  const manual='manual-app-access';
  await w.app.withTenant(A,async s=>{
   await publishPolicy(s,ctx,{policyId:manual,workspaceId:WS1,subject:{kind:'service',id:created.servicePrincipal.id},resource:{kind:'compute_pool',id:sql.poolId},operations:['read']});
   await revokeMembership(s,ctx,{workspaceId:WS1,subjectId:created.servicePrincipal.id});
   await publishPolicy(s,ctx,{policyId:'restricted-manager',workspaceId:WS1,subject:{kind:'group',id:'analysts'},resource:{kind:'compute_pool',id:sql.poolId},operations:operationsFor('compute_pool','manage'),expiresAt:new Date(0)});
  });
  const removed=await put([],6,'remove');assert.equal(removed.statusCode,200,removed.body);assert.equal(removed.json().revision,7);
  const after=await state();assert.equal(after.bindings.filter(r=>r.app_id===created.id).length,0);assert.equal(after.policies[0]!.expires_at.getTime(),0);
  const otherPolicy=hostedAppResourcePolicyId(WS1,second.id,sql.alias,sql.poolId);
  const untouched=await w.app.withTenant(A,s=>s.query('SELECT policy_id,expires_at FROM fundacao.effective_policies WHERE policy_id=ANY($1)',[[manual,otherPolicy]]));
  assert.equal(untouched.rows.length,2);assert.equal(untouched.rows.find(r=>r.policy_id===manual)!.expires_at,null);assert.ok(untouched.rows.find(r=>r.policy_id===otherPolicy)!.expires_at.getTime()>Date.now());
  const deleted=await w.fastify.inject({method:'DELETE',url:'/v1/hosted-apps/resources-other',headers:{authorization:'Bearer '+token,'if-match':'"2"'}});assert.equal(deleted.statusCode,204,deleted.body);
  const cleaned=await w.app.withTenant(A,s=>s.query('SELECT expires_at FROM fundacao.effective_policies WHERE policy_id=$1',[otherPolicy]));assert.equal(cleaned.rows[0]!.expires_at.getTime(),0);
  assert.equal((await state()).bindings.length,0);
  assert.deepEqual(w.unexpected,[]);
 });
});
