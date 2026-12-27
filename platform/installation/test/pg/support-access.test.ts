import { publishPolicy } from '@datacube/policy';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import bcrypt from 'bcryptjs';
import type { Database } from '@datacube/db';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createIdentityManagement,createIdentityService,grantMembership } from '@datacube/identity';
import type { ResolvedIdentity,VerifiedToken } from '@datacube/identity';
import { createBrowserStore } from '../../src/browser-store.ts';
import { createBrowserAuth } from '../../src/browser-auth.ts';
import type { DexAdmin,LocalPassword } from '../../src/dex-admin.ts';
const random=()=>randomBytes(32).toString('base64url');
const actor:ResolvedIdentity={principal:{tenantId:'installation',workspaceId:'default',subjectId:'admin',subjectKind:'human',groups:['admin'],purpose:'interactive',sessionExpiresAt:'2099-01-01T00:00:00.000Z'},delegate:null,token:{jti:null,sid:null,fingerprint:'x',expiresAt:4e9}};
function motor(){const users=new Map<string,LocalPassword>();let creates=0;const dex:DexAdmin={async list(){return [...users.values()].map(p=>({...p,hash:Buffer.alloc(0)}));},async create(p){creates++;if(users.has(p.email))return false;users.set(p.email,p);return true;},async update(){throw Error('invitation never exchange password');},async verify(email,password){const p=users.get(email);return !!p&&bcrypt.compare(password,p.hash.toString());},close(){}};return {dex,users,count:()=>creates};}
const auth=()=>createIdentityService({config:{issuer:'http://127.0.0.1:8470/auth/identity',audience:'datacube-api',jwksUri:'http://127.0.0.1:8470/keys',allowInsecureHttp:true,defaultTenantId:'installation',defaultWorkspaceId:'default',scopes:{read:null,internal:null}}});
const verified=(subject:string):VerifiedToken=>({subject,issuedAt:Math.floor(Date.now()/1000),authenticatedAt:Math.floor(Date.now()/1000),expiresAt:Math.floor(Date.now()/1000)+600,tenantId:null,workspaceId:null,scopes:[],actor:null,jti:null,sid:null,fingerprint:randomBytes(32).toString('hex')});
async function setup(){const w=await createTestDb(),db=w.openApp(),m=motor(),identity=auth(),service=createIdentityManagement({signingKey:Buffer.alloc(32,7),origin:'http://127.0.0.1:8470',authorize:async()=> 'policy-test'});await db.withTenant('installation',s=>grantMembership(s,{actor:actor.principal,requestId:'seed'},{workspaceId:'default',subjectId:'admin',subjectKind:'human',groups:['admin']}));await db.withTenant('installation',s=>publishPolicy(s,{actor:actor.principal,requestId:'seed-policy'},{workspaceId:'default',policyId:'identity-admin',subject:{kind:'group',id:'admin'},resource:{kind:'workspace-identity'},operations:['read','write']}));return {w,db,m,identity,service,invite:(email:string,key:string,workspaceAdmin=false)=>db.withTenant('installation',s=>service.invite(s,actor,{email,workspaceAdmin},key,{requestId:'invite'}))};}

// SET-12: Temporary access to workspace support.
const req={scope:'read',callerKind:'any',allowDelegation:false} as const;
type X=Awaited<ReturnType<typeof setup>>;
const resolveAs=(x:X,subject:string)=>x.db.withTenant('installation',s=>x.identity.resolve(s,verified(subject),req));
const denied=(e:any)=>e?.name==='AccessDenied'||e?.reason==='membership';
const unused=()=>{throw Error('bootstrap not allowed');};
const asIdentity=(subjectId:string,groups:string[]):ResolvedIdentity=>({...actor,principal:{...actor.principal,subjectId,groups}});
const enable=(x:X,email:string,key:string,days=2,workspaceAdmin?:boolean,who=actor)=>x.db.withTenant('installation',s=>x.service.enableSupportAccess(s,who,{email,durationDays:days,...(workspaceAdmin===undefined?{}:{workspaceAdmin})},key,{requestId:'support'}));
const status=(x:X,who=actor)=>x.db.withTenant('installation',s=>x.service.supportAccess(s,who,{requestId:'status'}));
const disable=(x:X,key:string,who=actor)=>x.db.withTenant('installation',s=>x.service.disableSupportAccess(s,who,key,{requestId:'support'}));
async function register(x:X,store:ReturnType<typeof createBrowserStore>,url:string,email:string){const browser=random(),password=random();await store.bind(unused,new URL(url).hash.slice(7),browser);await store.setup(email,password,browser);return {password,subject:(await x.w.admin.query('SELECT subject_id FROM fundacao.local_accounts WHERE email=$1',[email])).rows[0].subject_id as string};}

test('support: league, registration, read only, hang up cuts on time, reconnect and expired deadline cut; non-admin and invalid deadline refused; no secret on track',async()=>{
 const x=await setup(),store=createBrowserStore(x.db,x.m.dex,x.identity,{policy:{versionKey:Buffer.alloc(32,7)}});
 try{
  await x.db.withTenant('installation',s=>grantMembership(s,{actor:actor.principal,requestId:'seed'},{workspaceId:'default',subjectId:'plain',subjectKind:'human',groups:[]}));
  const plain=asIdentity('plain',['users']);
  // Just admin calls, reads and hangs up.
  await assert.rejects(enable(x,'support@example.invalid','np',2,false,plain),(e:any)=>e.status===404);
  await assert.rejects(status(x,plain),(e:any)=>e.status===404);
  await assert.rejects(disable(x,'nd',plain),(e:any)=>e.status===404);
  assert.deepEqual(await status(x),{enabled:false,email:null,workspaceAdmin:false,registered:false,grantedBy:null,grantedAt:null,expiresAt:null});
  // Deadline of 1 to 7 days is refused.
  for(const days of [0,8])await assert.rejects(enable(x,'support@example.invalid','bad'+days,days),(e:any)=>e.status===400);
  // Connect: default read-only level; link exits once (replay with same key returns the same).
  const on=await enable(x,'Support@Example.invalid','k1',2);
  assert.equal(on.enabled,true);assert.equal(on.email,'support@example.invalid');assert.equal(on.workspaceAdmin,false);assert.equal(on.registered,false);assert.match(on.registrationUrl!,/#setup=[\w-]{43}$/);
  const hours=(new Date(on.expiresAt!).getTime()-Date.now())/3.6e6;assert.ok(hours>47.9&&hours<48.1);
  assert.deepEqual(await enable(x,'support@example.invalid','k1',2),on);
  await assert.rejects(enable(x,'other@example.invalid','k2',2),(e:any)=>e.status===409);
  const view=await status(x);assert.equal(view.enabled,true);assert.ok(!('registrationUrl' in view));
  // Registration gives membership only reading with deadline.
  const {password,subject}=await register(x,store,on.registrationUrl!,'support@example.invalid');
  const m=(await x.w.admin.query('SELECT groups,state,expires_at FROM fundacao.memberships WHERE subject_id=$1',[subject])).rows[0];assert.deepEqual(m.groups,['users']);assert.equal(m.state,'active');assert.ok(m.expires_at);
  assert.equal((await status(x)).registered,true);
  const who=await resolveAs(x,subject);assert.deepEqual(who.principal.groups,['users']);
  const support=asIdentity(subject,['users']);
  await assert.rejects(status(x,support),(e:any)=>e.status===404);
  await assert.rejects(enable(x,'x@example.invalid','sx',1,false,support),(e:any)=>e.status===404);
  // Shutting off cuts on time; the other members follow.
  assert.equal((await disable(x,'d1')).enabled,false);
  await assert.rejects(resolveAs(x,subject),denied);
  assert.equal((await x.w.admin.query('SELECT state FROM fundacao.memberships WHERE subject_id=$1',[subject])).rows[0].state,'revoked');
  assert.equal((await x.w.admin.query('SELECT end_reason FROM fundacao.workspace_support_access')).rows[0].end_reason,'disabled');
  await resolveAs(x,'admin');await resolveAs(x,'plain');
  // Reactivate the person by PATCH does not resurrect support access: only a new concession returns.
  const listed=(await x.db.withTenant('installation',s=>x.service.listUsers(s,actor,{limit:100} as any,{requestId:'list'}))) as any;
  const row=listed.items.find((u:any)=>u.id===subject);assert.ok(row);
  await assert.rejects(x.db.withTenant('installation',s=>x.service.patchUser(s,actor,subject,{active:true},row.etag,'react1',{requestId:'react'})),(e:any)=>e.status===409);
  await assert.rejects(resolveAs(x,subject),denied);
  assert.equal((await disable(x,'d2')).enabled,false);
  // Reconnect the same person: no new registration (no link), access returns with new deadline.
  const again=await enable(x,'support@example.invalid','k3',1);assert.equal(again.registrationUrl,null);assert.equal(again.registered,true);
  await resolveAs(x,subject);
  // Time-out cuts in time before any sweep.
  await x.w.admin.query("UPDATE fundacao.memberships SET expires_at=clock_timestamp()-interval '1 second' WHERE subject_id=$1",[subject]);
  await assert.rejects(resolveAs(x,subject),denied);
  await x.w.admin.query("UPDATE fundacao.workspace_support_access SET expires_at=clock_timestamp()-interval '1 second' WHERE ended_at IS NULL");
  assert.equal((await status(x)).enabled,false);
  assert.equal((await x.w.admin.query('SELECT state FROM fundacao.memberships WHERE subject_id=$1',[subject])).rows[0].state,'revoked');
  assert.deepEqual((await x.w.admin.query('SELECT end_reason FROM fundacao.workspace_support_access ORDER BY granted_at')).rows.map(r=>r.end_reason),['disabled','expired']);
  // Once you've lost, you can call again, now as explicit admin.
  const admin=await enable(x,'support@example.invalid','k4',7,true);assert.equal(admin.workspaceAdmin,true);
  assert.deepEqual((await x.w.admin.query('SELECT groups FROM fundacao.memberships WHERE subject_id=$1',[subject])).rows[0].groups,['admin','users']);
  await disable(x,'d3');await assert.rejects(resolveAs(x,subject),denied);
  // Account of an ordinary person (without a support history) is not assumed.
  await x.w.admin.query("INSERT INTO fundacao.local_accounts(tenant_id,email,user_id,subject_id,provision_pending) VALUES('installation','plain@example.invalid','u-plain','plain',false)");
  await assert.rejects(enable(x,'plain@example.invalid','k6',1),(e:any)=>e.status===409);
  // Audit: who released, who turned off, expiration; no link, password or token.
  const ops=(await x.w.admin.query("SELECT operation,subject_id FROM fundacao.audit WHERE operation LIKE 'identity.support-access.%' OR operation IN ('identity.membership.expire','identity.membership.revoke')")).rows;
  const names=new Set(ops.map(r=>r.operation));for(const n of ['identity.support-access.register','identity.support-access.expire','identity.membership.expire','identity.membership.revoke'])assert.ok(names.has(n),n);
  const hashed=(await x.w.admin.query("SELECT subject_id FROM fundacao.audit WHERE operation LIKE 'identity.%' AND resource_kind='workspace-identity' AND subject_id='admin'")).rows.length;assert.ok(hashed>0);
  const dump=JSON.stringify((await x.w.admin.query('SELECT * FROM fundacao.audit')).rows)+JSON.stringify((await x.w.admin.query('SELECT * FROM fundacao.workspace_support_access')).rows)+JSON.stringify((await x.w.admin.query('SELECT * FROM fundacao.idempotency')).rows)+JSON.stringify((await x.w.admin.query('SELECT * FROM fundacao.workspace_invitations')).rows);
  assert.ok(!dump.includes(new URL(on.registrationUrl!).hash.slice(7))&&!dump.includes(password)&&!dump.includes('#setup='));
 }finally{await x.w.drop();}
});

test('support: disconnect before registration revokes pending invitation; other tenant and other workspace do not see or are affected',async()=>{
 const x=await setup(),store=createBrowserStore(x.db,x.m.dex,x.identity,{policy:{versionKey:Buffer.alloc(32,7)}});
 try{
  const on=await enable(x,'pending@example.invalid','p1',3);
  const browser=random();await store.bind(unused,new URL(on.registrationUrl!).hash.slice(7),browser);
  await disable(x,'p2');
  await assert.rejects(store.setup('pending@example.invalid',random(),browser));
  assert.equal((await x.w.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE subject_id<>'admin'")).rows[0].n,0);
  assert.equal(x.m.count(),0);
  // Grant closed after the bid: registration is refused.
  const on2=await enable(x,'race@example.invalid','p3',3),b2=random();await store.bind(unused,new URL(on2.registrationUrl!).hash.slice(7),b2);
  await x.w.admin.query("UPDATE fundacao.workspace_support_access SET ended_at=clock_timestamp(),end_reason='disabled' WHERE ended_at IS NULL");
  await assert.rejects(store.setup('race@example.invalid',random(),b2));
  // RLS: Another tenant and another workspace see no concessions.
  await enable(x,'rls@example.invalid','p4',1);
  await x.db.withTenant('other',async s=>{await s.query("SELECT set_config('app.identity_workspace','default',true)");assert.equal((await s.query('SELECT * FROM fundacao.workspace_support_access')).rows.length,0);});
  await x.db.withTenant('installation',async s=>{await s.query("SELECT set_config('app.identity_workspace','other',true)");assert.equal((await s.query('SELECT * FROM fundacao.workspace_support_access')).rows.length,0);});
  // Membership won in another workspace is not touched by default scan.
  await x.w.admin.query("INSERT INTO fundacao.memberships(tenant_id,workspace_id,subject_id,subject_kind,groups,expires_at) VALUES('installation','ws2','admin','human','{users}',clock_timestamp()-interval '1 second')");
  await status(x);
  assert.equal((await x.w.admin.query("SELECT state FROM fundacao.memberships WHERE workspace_id='ws2'")).rows[0].state,'active');
  assert.equal((await x.w.admin.query("SELECT state FROM fundacao.memberships WHERE workspace_id='default' AND subject_id='admin'")).rows[0].state,'active');
 }finally{await x.w.drop();}
});
