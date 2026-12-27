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

test('HTTP invitation in existing form: fixed email, CSRF, single link, immediate users, optional admin and only hash token',async()=>{
 const x=await setup(),store=createBrowserStore(x.db,x.m.dex,x.identity,{policy:{versionKey:Buffer.alloc(32,7)}}),app=Fastify();let bootstrapReads=0;
 createBrowserAuth({origin:'http://127.0.0.1:8470',identity:x.identity,store,ticket:()=>{bootstrapReads++;throw Error('you should not read bootstrap');}}).register(app);
 try{
  const invite=await x.invite('New@Example.Invalid','invite',true);assert.equal(invite.email,'new@example.invalid');assert.deepEqual(await x.invite('new@example.invalid','invite',true),invite);assert.match(invite.registrationUrl,/#setup=[\w-]{43}$/);const ticket=new URL(invite.registrationUrl).hash.slice('#setup='.length);
  const state=await app.inject({url:'/auth/state',headers:{host:'127.0.0.1:8470'}});assert.equal(state.json().setupRequired,false);assert.equal(state.json().invitation,undefined);
  // The user list shows the pending invitation (without the link), as in the reference.
  const pending=async()=>(await x.db.withTenant('installation',s=>x.service.listInvitations(s,actor,{limit:100},{requestId:'list'}))).items;
  assert.deepEqual((await pending()).map((item:any)=>[item.email,item.workspaceAdmin,'registrationUrl' in item]),[['new@example.invalid',true,false]]);
  const headers={host:'127.0.0.1:8470',origin:'http://127.0.0.1:8470',cookie:String(state.headers['set-cookie']).split(';')[0]!, 'x-datacube-csrf':state.json().csrfToken};
  assert.equal((await app.inject({method:'POST',url:'/auth/setup/bind',headers:{...headers,'x-datacube-csrf':'bad'},payload:{ticket}})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:'/auth/setup/bind',headers,payload:{ticket}})).statusCode,204);
  // After the bid the registration screen is that of the guest: the state brings the e-mail of the invitation (not that of the first administrator).
  const bound=(await app.inject({url:'/auth/state',headers})).json();assert.equal(bound.setupRequired,true);assert.deepEqual(bound.invitation,{email:'new@example.invalid'});
  assert.equal((await app.inject({method:'POST',url:'/auth/setup/account',headers,payload:{email:'other@example.invalid',password:random()}})).statusCode,403);
  const password=random();const registered=await app.inject({method:'POST',url:'/auth/setup/account',headers,payload:{email:'NEW@example.invalid',password}});assert.equal(registered.statusCode,201,registered.body);assert.equal(bootstrapReads,0);
  const row=(await x.w.admin.query("SELECT * FROM fundacao.memberships WHERE tenant_id='installation' AND subject_id<>'admin'")).rows[0];assert.deepEqual(row.groups,['admin','users']);assert.equal(row.state,'active');
  const done=(await app.inject({url:'/auth/state',headers})).json();assert.equal(done.setupRequired,false);assert.equal(done.invitation,undefined);
  assert.deepEqual(await pending(),[],'used invitation exits the list: the person is already user');
  assert.equal((await app.inject({method:'POST',url:'/auth/setup/bind',headers,payload:{ticket}})).statusCode,403);
  // Replay counts in the same navegador/senha does not recreate or restore roles.
  assert.equal((await app.inject({method:'POST',url:'/auth/setup/account',headers,payload:{email:invite.email,password}})).statusCode,201);assert.equal(x.m.count(),1);
  await store.finishLogin(verified(row.subject_id),{email:invite.email});
  const dump=JSON.stringify((await x.w.admin.query('SELECT * FROM fundacao.workspace_invitations')).rows)+JSON.stringify((await x.w.admin.query('SELECT * FROM fundacao.idempotency')).rows)+JSON.stringify((await x.w.admin.query('SELECT * FROM fundacao.audit')).rows);
  assert.ok(!dump.includes(ticket)&&!dump.includes(invite.registrationUrl)&&!dump.includes(password));
  await assert.rejects(x.invite(invite.email,'invite',true),(e:any)=>e.status===409);
  // RLS includes workspace beyond the tenant, including direct writing.
  await x.db.withTenant('other',async s=>{await s.query("SELECT set_config('app.identity_workspace','default',true)");assert.equal((await s.query('SELECT * FROM fundacao.workspace_invitations')).rows.length,0);});
  await x.db.withTenant('installation',async s=>{await s.query("SELECT set_config('app.identity_workspace','other',true)");assert.equal((await s.query('SELECT * FROM fundacao.workspace_invitations')).rows.length,0);});
 }finally{await app.close();await x.w.drop();}
});

test('invitation: RPC/COMMIT lost converges without taking Dex account; competition, expiration and audit abort safely',async()=>{
 const x=await setup();let induced=false;
 const crashing:Database={...x.db,withTenant:(tenant,fn,o)=>x.db.withTenant(tenant,async s=>{const v=await fn(s);if(x.m.users.has('retry@example.invalid')&&!induced){induced=true;const pid=(await s.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;await x.w.admin.query('SELECT pg_terminate_backend($1)',[pid]);}return v;},o)};
 const store=createBrowserStore(crashing,x.m.dex,x.identity,{policy:{versionKey:Buffer.alloc(32,7)}}),token=(url:string)=>new URL(url).hash.slice(7),unused=()=>{throw Error('bootstrap not allowed');};
 try{
  const invitation=await x.invite('retry@example.invalid','retry');let browser=random();const password=random();await store.bind(unused,token(invitation.registrationUrl),browser);
  await assert.rejects(store.setup(invitation.email,password,browser));assert.equal(x.m.count(),1);
  assert.equal((await x.w.admin.query("SELECT provision_pending FROM fundacao.local_accounts WHERE email='retry@example.invalid'")).rows[0].provision_pending,true);
  browser=random();await store.bind(unused,token(invitation.registrationUrl),browser);
  await assert.rejects(store.setup(invitation.email,random(),browser));assert.equal(x.m.count(),1);
  await store.setup(invitation.email,password,browser);assert.equal(x.m.count(),1);
  const membership=(await x.w.admin.query("SELECT groups FROM fundacao.memberships WHERE subject_id=(SELECT subject_id FROM fundacao.local_accounts WHERE email='retry@example.invalid')")).rows[0];assert.deepEqual(membership.groups,['users']);
  const collision=await x.invite('collision@example.invalid','collision'),browser2=random();await x.m.dex.create({email:collision.email,username:'existing',userId:'existing',hash:Buffer.from(await bcrypt.hash(random(),12))});await store.bind(unused,token(collision.registrationUrl),browser2);await assert.rejects(store.setup(collision.email,random(),browser2));assert.equal(x.m.users.get(collision.email)!.userId,'existing');
  const expire=await x.invite('expired@example.invalid','expire'),browser3=random();await store.bind(unused,token(expire.registrationUrl),browser3);await x.w.admin.query('UPDATE fundacao.workspace_invitations SET expires_at=clock_timestamp()-interval \'1 second\' WHERE invitation_id=$1',[expire.id]);await assert.rejects(store.setup(expire.email,random(),browser3));
  const concurrent=await x.invite('concurrent@example.invalid','concurrent'),b4=random();await store.bind(unused,token(concurrent.registrationUrl),b4);await store.bind(unused,token(concurrent.registrationUrl),random());await store.bind(unused,token(concurrent.registrationUrl),b4);const p4=random();await Promise.all([store.setup(concurrent.email,p4,b4),store.setup(concurrent.email,p4,b4)]);assert.equal((await x.w.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='identity.invitation.consume' AND resource_id=$1",[concurrent.id])).rows[0].n,1);
  const rollback=await x.invite('rollback@example.invalid','rollback'),b5=random();await store.bind(unused,token(rollback.registrationUrl),b5);
  await x.w.admin.query(`CREATE FUNCTION fundacao.reject_consume() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation='identity.invitation.consume' THEN RAISE EXCEPTION 'induced'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_consume BEFORE INSERT ON fundacao.audit FOR EACH ROW EXECUTE FUNCTION fundacao.reject_consume()`);
  const p5=random();await assert.rejects(store.setup(rollback.email,p5,b5));assert.equal((await x.w.admin.query('SELECT consumed_at FROM fundacao.workspace_invitations WHERE invitation_id=$1',[rollback.id])).rows[0].consumed_at,null);assert.equal((await x.w.admin.query('SELECT m.* FROM fundacao.memberships m JOIN fundacao.local_accounts a USING(tenant_id,subject_id) WHERE a.email=$1',[rollback.email])).rows.length,0);
  await x.w.admin.query('DROP TRIGGER reject_consume ON fundacao.audit');await store.setup(rollback.email,p5,b5);
 }finally{await x.w.drop();}
});

test('resumption of BrowserAuth allows rebind; revocation of the issuer policy prevents granting even with active admin',async()=>{
 const x=await setup(),policy={versionKey:Buffer.alloc(32,7)},store=createBrowserStore(x.db,x.m.dex,x.identity,{policy});
 const build=()=>{const app=Fastify();createBrowserAuth({origin:'http://127.0.0.1:8470',identity:x.identity,store,ticket:()=>{throw Error('bootstrap');}}).register(app);return app;};
 let app=build();
 const begin=async()=>{const state=await app.inject({url:'/auth/state',headers:{host:'127.0.0.1:8470'}});return {host:'127.0.0.1:8470',origin:'http://127.0.0.1:8470',cookie:String(state.headers['set-cookie']).split(';')[0]!, 'x-datacube-csrf':state.json().csrfToken};};
 try{
  const invitation=await x.invite('restart@example.invalid','restart'),ticket=new URL(invitation.registrationUrl).hash.slice(7);
  const old=await begin();assert.equal((await app.inject({method:'POST',url:'/auth/setup/bind',headers:old,payload:{ticket}})).statusCode,204);
  await app.close();app=build();const fresh=await begin();assert.equal((await app.inject({method:'POST',url:'/auth/setup/bind',headers:fresh,payload:{ticket}})).statusCode,204);
  const absent=createBrowserStore(x.db,x.m.dex,x.identity);await assert.rejects(absent.bind(()=>{throw Error();},ticket,random()),(e:any)=>e.status===503);
  await x.db.withTenant('installation',s=>publishPolicy(s,{actor:actor.principal,requestId:'revoke-policy'},{workspaceId:'default',policyId:'identity-admin',subject:{kind:'group',id:'admin'},resource:{kind:'workspace-identity'},operations:['read','write'],expiresAt:new Date(0)}));
  const password=random();assert.equal((await app.inject({method:'POST',url:'/auth/setup/account',headers:fresh,payload:{email:invitation.email,password}})).statusCode,403);
  assert.equal(x.m.count(),0);assert.equal((await x.w.admin.query('SELECT consumed_at FROM fundacao.workspace_invitations WHERE invitation_id=$1',[invitation.id])).rows[0].consumed_at,null);
  assert.equal((await x.w.admin.query("SELECT groups FROM fundacao.memberships WHERE subject_id='admin'")).rows[0].groups.includes('admin'),true);
  await x.db.withTenant('installation',s=>publishPolicy(s,{actor:actor.principal,requestId:'restore-policy'},{workspaceId:'default',policyId:'identity-admin',subject:{kind:'group',id:'admin'},resource:{kind:'workspace-identity'},operations:['read','write']}));
  assert.equal((await app.inject({method:'POST',url:'/auth/setup/account',headers:fresh,payload:{email:invitation.email,password}})).statusCode,201);assert.equal(x.m.count(),1);
  assert.equal((await app.inject({method:'POST',url:'/auth/setup/bind',headers:fresh,payload:{ticket}})).statusCode,403);
 }finally{await app.close();await x.w.drop();}
});
