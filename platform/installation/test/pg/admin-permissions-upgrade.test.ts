import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '@datacube/db/pg-helpers';
import { publishPolicy } from '@datacube/policy';
import { provisionFirstAdmin } from '../../src/first-admin.ts';
import { upgradeAdminPolicies } from '../../src/admin-policies.ts';

test('S9-b: upgrade grants grant to the old admin without reopening or changing identity',async()=>{
 const db=await createTestDb(),app=db.openApp(),actor={tenantId:'installation',workspaceId:'default',subjectId:'system-installer',subjectKind:'service' as const,groups:[],purpose:'bootstrap',sessionExpiresAt:new Date(Date.now()+60000).toISOString()};
 try{
  await app.withTenant('installation',s=>provisionFirstAdmin(s,{subject:'operator',tenantId:null,workspaceId:null,actor:null,scopes:[],jti:null,sid:null,issuedAt:Date.now()/1000,authenticatedAt:Date.now()/1000,expiresAt:Date.now()/1000+3600,fingerprint:'a'.repeat(64)}));
  const publish=(kind:string,expiresAt?:Date)=>app.withTenant('installation',s=>publishPolicy(s,{actor,requestId:'legacy'},{workspaceId:'default',policyId:'installation-admin-'+kind,subject:{kind:'group',id:'admin'},resource:{kind},operations:['create','read','write','delete','execute','cancel','invoke','publish'],...(expiresAt?{expiresAt}:{})}));
  await publish('notebook');await publish('query',new Date(0));
  const members=(await db.admin.query('SELECT * FROM fundacao.memberships ORDER BY subject_id')).rows;
  assert.deepEqual(await app.withTenant('installation',upgradeAdminPolicies),['installation-admin-notebook']);
  const rows=(await db.admin.query("SELECT resource_kind,operations,expires_at FROM fundacao.effective_policies WHERE resource_kind IN ('notebook','query') ORDER BY resource_kind")).rows;
  assert.ok(rows.find(r=>r.resource_kind==='notebook').operations.includes('grant'));
  assert.ok(rows.find(r=>r.resource_kind==='query').expires_at);assert.ok(!rows.find(r=>r.resource_kind==='query').operations.includes('grant'));
  assert.deepEqual((await db.admin.query('SELECT * FROM fundacao.memberships ORDER BY subject_id')).rows,members);
  assert.deepEqual(await app.withTenant('installation',upgradeAdminPolicies),[]);
 }finally{await db.drop();}
});
