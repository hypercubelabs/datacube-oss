// Real upgrade: does not use the API world that already grants create:file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '@datacube/db/pg-helpers';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createCatalogService, createFilesService, ensureWorkspaceHome, Denied, unwrap } from '@datacube/catalog';
import { provisionFirstAdmin } from '../../src/first-admin.ts';
import { upgradeAdminPolicies } from '../../src/admin-policies.ts';

test('DAT-100: Upgrade grants File and Markdown to existing admin without reopening repealed rule', async () => {
  const db=await createTestDb(), app=db.openApp(), policy={versionKey:new Uint8Array(32).fill(3)};
  const principal={tenantId:'installation',workspaceId:'default',subjectId:'operator',subjectKind:'human' as const,groups:['admin','users'],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()};
  const identity={principal,delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:Date.now()/1000+3600}},ctx={requestId:'dat100-file-upgrade'};
  const catalog=createCatalogService({policy,cursorKey:new Uint8Array(32).fill(4)}),files=createFilesService(catalog);
  try {
    await app.withTenant('installation',async s=>{
      await provisionFirstAdmin(s,{subject:'operator',tenantId:null,workspaceId:null,actor:null,scopes:[],jti:null,sid:null,issuedAt:Date.now()/1000,authenticatedAt:Date.now()/1000,expiresAt:Date.now()/1000+3600,fingerprint:'a'.repeat(64)});
    });
    // Rebuilds the database prior to delivery, without grant, maintaining user and Home.
    await db.admin.query("DELETE FROM fundacao.policies WHERE tenant_id='installation' AND policy_id='installation-admin-file'");
    const home=await app.withTenant('installation',s=>ensureWorkspaceHome(s,'default',{subjectId:'operator',email:'operator@example.test'},{principal,requestId:ctx.requestId}));
    const create=(name:string,key:string,who=identity)=>app.withTenant('installation',s=>files.create(s,who,{name,parentId:home.homeId,content:''},key,ctx));
    assert.ok(await create('Before.py','before') instanceof Denied);
    assert.deepEqual(await app.withTenant('installation',upgradeAdminPolicies),['installation-admin-file']);
    for (const [name,language] of [['New File.py','python'],['New Markdown.md','markdown']]) {
      const doc=unwrap(await create(name!,name!));assert.equal(doc.language,language);assert.equal(doc.asset.ownerSubjectId,'operator');
      const saved=unwrap(await app.withTenant('installation',s=>files.save(s,identity,doc.ref.id,{content:'conteúdo'},doc.revision,ctx)));
      assert.equal(saved.content,'conteúdo');
    }
    assert.deepEqual(await app.withTenant('installation',upgradeAdminPolicies),[]);
    const outsider={...identity,principal:{...principal,subjectId:'reader',groups:['users']}};
    await app.withTenant('installation',s=>grantMembership(s,{actor:principal,requestId:ctx.requestId},{workspaceId:'default',subjectId:'reader',subjectKind:'human'}));
    assert.ok(await create('Denied.md','denied',outsider) instanceof Denied);
    await app.withTenant('installation',s=>publishPolicy(s,{actor:principal,requestId:ctx.requestId},{workspaceId:'default',policyId:'installation-admin-file',subject:{kind:'group',id:'admin'},resource:{kind:'file'},operations:['create'],expiresAt:new Date(0)}));
    assert.deepEqual(await app.withTenant('installation',upgradeAdminPolicies),[]);
    assert.ok(await create('Revoked.md','revoked') instanceof Denied);
  } finally {await db.drop();}
});
