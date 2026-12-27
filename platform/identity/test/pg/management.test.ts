import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createIdentityService,grantMembership,createIdentityManagement,workspacePrincipalExists,searchWorkspacePrincipals,identityWorkspace } from '../../src/index.ts';
import type { ResolvedIdentity } from '../../src/index.ts';
import { TestIdp } from '../../src/testing.ts';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { buildApp } from '../../../api/src/app.ts';
import { createInstallationModule } from '../../../api/src/modules/installation.ts';
const ctx={requestId:'dat80-test'},key=randomBytes(32);
const who=(subjectId:string,tenantId='installation',workspaceId='default'):ResolvedIdentity=>({principal:{subjectId,tenantId,workspaceId,subjectKind:'human',groups:['admin'],purpose:'interactive',sessionExpiresAt:'2099-01-01T00:00:00.000Z'},delegate:null,token:{jti:null,sid:null,fingerprint:'x',expiresAt:4e9}});

test('Real HTTP: current human admin, empty groups, roles, CAS/replay, last admin, atomic audit and RLS',async()=>{
 const w=await createTestDb(),db=w.openApp(),idp=await TestIdp.start();const errors:unknown[]=[];
 const identity=createIdentityService({config:idp.config()});
 for(const [t,ws,n,g,k] of [['installation','default','a',['admin'],'human'],['installation','default','b',[],'human'],['installation','default','svc',['admin'],'service'],['installation','other','a',['admin'],'human'],['other','default','a',['admin'],'human']] as const)await db.withTenant(t,async s=>{
  const actor=who('installer',t,ws).principal;
  await grantMembership(s,{actor,requestId:'seed'},{workspaceId:ws,subjectId:n,subjectKind:k,groups:[...g]});
  if(n==='a')await publishPolicy(s,{actor,requestId:'seed'},{workspaceId:ws,policyId:'identity-admin',subject:{kind:'group',id:'admin'},resource:{kind:'workspace-identity'},operations:['read','write']});
 });
 const api=buildApp({modules:[createInstallationModule({manifest:()=>undefined})],context:{readiness:[],db,security:{identity,policy:{versionKey:key},search:createSearchService({cursorKey:key,policyVersionKey:key})}},onError:e=>errors.push(e)});
 const tokens:Record<string,string>={};for(const n of ['a','b','svc'])tokens[n]=await idp.token({sub:n,tenant:'installation',workspace:'default'});
 tokens.other=await idp.token({sub:'a',tenant:'other',workspace:'default'});tokens.ws=await idp.token({sub:'a',tenant:'installation',workspace:'other'});tokens.delegated=await idp.token({sub:'a',actor:'svc',tenant:'installation',workspace:'default'});
 const call=(method:'GET'|'POST'|'PATCH'|'PUT'|'DELETE',url:string,n='a',body?:object,headers:Record<string,string>={})=>api.inject({method,url,headers:{authorization:`Bearer ${tokens[n]}`,...headers},...(body?{payload:body}:{})});
 const h=(k:string,etag?:string)=>({'idempotency-key':k,...(etag?{'if-match':etag}:{})});
 try{
  assert.equal((await call('GET','/v1/workspace-users','b')).statusCode,404);
  assert.equal((await call('GET','/v1/workspace-users','svc')).statusCode,404);
  assert.equal((await call('GET','/v1/workspace-users','delegated')).statusCode,403);
  // Invitations pending to the user list: same /v1/workspace-users reading (only the administrator).
  assert.equal((await call('GET','/v1/workspace-invitations','b')).statusCode,404);
  const invites=await call('GET','/v1/workspace-invitations');assert.equal(invites.statusCode,200,invites.body);assert.deepEqual(invites.json(),{items:[],nextCursor:null});
  assert.equal((await call('GET','/v1/workspace-invitations?tenantId=other')).statusCode,400);
  assert.equal((await call('POST','/v1/workspace-groups','a',{name:'Analysts'})).statusCode,400);
  const created=await call('POST','/v1/workspace-groups','a',{name:'Analysts'},h('group'));assert.equal(created.statusCode,201,created.body+String(errors[0]));let g=created.json();assert.equal(g.memberCount,0);assert.equal(created.headers.etag,g.etag);
  assert.deepEqual((await call('POST','/v1/workspace-groups','a',{name:'Analysts'},h('group'))).json(),g);
  assert.equal((await call('POST','/v1/workspace-groups','a',{name:'Different'},h('group'))).statusCode,409);
  await db.withTenant('installation',async s=>{assert.equal(await workspacePrincipalExists(s,'default','group',g.id),true);assert.ok((await searchWorkspacePrincipals(s,'default','Analysts')).items.some(v=>v.id===g.id));await identityWorkspace(s,'other');assert.equal((await s.query('SELECT * FROM fundacao.workspace_groups WHERE group_id=$1',[g.id])).rows.length,0);});
  assert.equal((await call('GET',`/v1/workspace-groups/${g.id}`,'other')).statusCode,404);assert.equal((await call('GET',`/v1/workspace-groups/${g.id}`,'ws')).statusCode,404);
  const page=await call('GET','/v1/workspace-groups?limit=1');assert.equal(page.statusCode,200,page.body);const cursor=page.json().nextCursor;assert.ok(cursor);assert.equal((await call('GET',`/v1/workspace-groups?limit=1&cursor=${encodeURIComponent(cursor)}`,'ws')).statusCode,400);
  const add=await call('PUT',`/v1/workspace-groups/${g.id}/members/b`,'a',undefined,h('add',g.etag));assert.equal(add.statusCode,200,add.body);g=add.json();assert.equal(g.memberCount,1);assert.equal((await call('GET',`/v1/workspace-groups/${g.id}`)).json().members[0].id,'b');
  assert.equal((await call('PUT',`/v1/workspace-groups/${g.id}/members/a`,'a',undefined,h('stale',created.json().etag))).statusCode,409);
  const users=(await call('GET','/v1/workspace-users')).json().items;assert.ok(users.every((u:any)=>u.groups.includes('users')));let a=users.find((u:any)=>u.id==='a'),b=users.find((u:any)=>u.id==='b');
  assert.equal((await call('PATCH','/v1/workspace-users/a','a',{active:false},h('last',a.etag))).statusCode,409);
  const ag=(await call('GET','/v1/workspace-groups/admin')).json().group;
  assert.equal((await call('DELETE','/v1/workspace-groups/admin/members/a','a',undefined,h('last-group',ag.etag))).statusCode,409);
  assert.equal((await call('DELETE','/v1/workspace-groups/admin','a',undefined,h('reserved',ag.etag))).statusCode,403);
  const promoted=await call('PATCH','/v1/workspace-users/b','a',{workspaceAdmin:true},h('promote',b.etag));assert.equal(promoted.statusCode,200,promoted.body);b=promoted.json();
  let ownedByB=(await call('POST','/v1/workspace-groups','b',{name:'Owned by B'},h('group-b'))).json();ownedByB=(await call('PUT',`/v1/workspace-groups/${ownedByB.id}/members/a`,'b',undefined,h('member-b',ownedByB.etag))).json();
  const two=await Promise.all([call('PATCH','/v1/workspace-users/a','a',{workspaceAdmin:false},h('race-a',a.etag)),call('PATCH','/v1/workspace-users/b','b',{workspaceAdmin:false},h('race-b',b.etag))]);assert.deepEqual(two.map(x=>x.statusCode).sort(),[200,409]);
  const current=(await w.admin.query("SELECT subject_id FROM fundacao.memberships WHERE tenant_id='installation' AND workspace_id='default' AND subject_kind='human' AND state='active' AND 'admin'=ANY(groups)")).rows[0].subject_id;const stale=current==='a'?'b':'a';
  // ex-admin Creator only reads metadata, no emails, roles or other member groups.
  const own=await call('GET',`/v1/workspace-groups/${stale==='a'?g.id:ownedByB.id}`,stale);assert.equal(own.statusCode,200,own.body);assert.deepEqual(own.json().members,[]);assert.equal((await call('GET','/v1/workspace-users',stale)).statusCode,404);
  await db.withTenant('installation',s=>publishPolicy(s,{actor:who(current).principal,requestId:'deny-directory'},{workspaceId:'default',policyId:'identity-admin',subject:{kind:'group',id:'admin'},resource:{kind:'workspace-identity'},operations:['read','write'],expiresAt:new Date(0)}));
  const revokedOwner=await call('GET',`/v1/workspace-groups/${current==='a'?g.id:ownedByB.id}`,current);assert.equal(revokedOwner.statusCode,200,revokedOwner.body);assert.deepEqual(revokedOwner.json().members,[]);assert.equal((await call('GET','/v1/workspace-users',current)).statusCode,404);
  await db.withTenant('installation',s=>publishPolicy(s,{actor:who(current).principal,requestId:'restore-directory'},{workspaceId:'default',policyId:'identity-admin',subject:{kind:'group',id:'admin'},resource:{kind:'workspace-identity'},operations:['read','write']}));
  const domain=createIdentityManagement({signingKey:key,authorize:async()=> 'policy'});await assert.rejects(db.withTenant('installation',s=>domain.createGroup(s,who(stale),{name:'stale'},'stale-domain',ctx)),(e:any)=>e.status===404);
  // Audit failure undoes user change, without partial success.
  const victim=(await call('GET','/v1/workspace-users',current)).json().items.find((u:any)=>u.id===stale);
  await w.admin.query(`CREATE FUNCTION fundacao.reject_identity_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation='identity.user.change' THEN RAISE EXCEPTION 'induced'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_identity_audit BEFORE INSERT ON fundacao.audit FOR EACH ROW EXECUTE FUNCTION fundacao.reject_identity_audit()`);
  const failed=await call('PATCH',`/v1/workspace-users/${stale}`,current,{active:false},h('audit-fail',victim.etag));assert.equal(failed.statusCode,503);assert.equal((await call('GET','/v1/workspace-users',current)).json().items.find((u:any)=>u.id===stale).active,true);
  await w.admin.query('DROP TRIGGER reject_identity_audit ON fundacao.audit');errors.length=0;
  const deactivate=await call('PATCH',`/v1/workspace-users/${stale}`,current,{active:false},h('deactivate',victim.etag));assert.equal(deactivate.statusCode,200,deactivate.body);assert.equal((await call('GET','/v1/workspace-groups',stale)).statusCode,403);
  const reactivate=await call('PATCH',`/v1/workspace-users/${stale}`,current,{active:true},h('reactivate',deactivate.json().etag));assert.equal(reactivate.statusCode,200,reactivate.body);assert.equal((await call('GET','/v1/workspace-groups',stale)).statusCode,200);
  const deleted=await call('DELETE',`/v1/workspace-groups/${g.id}`,current,undefined,h('delete',g.etag));assert.equal(deleted.statusCode,200,deleted.body);assert.equal(deleted.json().deleted,true);
  await db.withTenant('installation',async s=>{assert.equal(await workspacePrincipalExists(s,'default','group',g.id),false);});
  assert.equal((await call('POST','/v1/workspace-invitations',current,{email:'new@example.invalid'},h('no-browser'))).statusCode,422);
  assert.deepEqual(errors,[]);
 }finally{await api.close();await idp.stop();await w.drop();}
});

test('migration preserves legacy groups between tenants/workspaces and puts every human in users under FORCE RLS',async()=>{
 const {loadMigrations}=await import('@datacube/db');const w=await createTestDb({migrate:false});
 try{
  const migrations=loadMigrations(),upgrade=migrations.find(m=>m.name.startsWith('fundacao/0016_'))!;
  for(const m of migrations.filter(m=>m!==upgrade)){await w.admin.query('BEGIN');try{await w.admin.query(m.sql);await w.admin.query('COMMIT');}catch(e){await w.admin.query('ROLLBACK');throw e;}}
  await w.admin.query("INSERT INTO fundacao.memberships(tenant_id,workspace_id,subject_id,subject_kind,groups) VALUES ('a','w','old-human','human','{Analysts,analysts}'),('a','other','other-human','human','{private}'),('b','w','other-tenant','human','{team}'),('a','w','service','service','{service-group}')");
  await w.admin.query('BEGIN');await w.admin.query(upgrade.sql);await w.admin.query('COMMIT');
  const rows=(await w.admin.query('SELECT subject_kind,groups,revision FROM fundacao.memberships')).rows;
  assert.ok(rows.filter(r=>r.subject_kind==='human').every(r=>r.groups.includes('users')&&r.revision===2));assert.ok(!rows.find(r=>r.subject_kind==='service').groups.includes('users'));
  const flags=(await w.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid IN ('fundacao.workspace_groups'::regclass,'fundacao.workspace_invitations'::regclass)")).rows;assert.ok(flags.every(r=>r.relrowsecurity&&r.relforcerowsecurity));
  await w.admin.query("BEGIN; SET LOCAL ROLE datacube_app; SELECT set_config('app.tenant_id','a',true),set_config('app.identity_workspace','w',true)");
  const groups=(await w.admin.query('SELECT group_id FROM fundacao.workspace_groups ORDER BY group_id')).rows.map(r=>r.group_id);assert.deepEqual(groups.sort(),['Analysts','admin','analysts','service-group','users']);await w.admin.query('ROLLBACK');
 }finally{await w.drop();}
});
