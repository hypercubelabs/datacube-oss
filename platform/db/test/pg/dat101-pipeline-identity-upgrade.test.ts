import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { defaultMigrationsDir,migrate } from '../../src/index.ts';
import { createTestDb, removeMigrationsFrom } from './helpers.ts';

test('S9 upgrade saves proven executable and immutable identity, with FORCE RLS between tenants',async()=>{
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dc-s9-upgrade-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});const pending=removeMigrationsFrom(dir,['transformacao/0022_pipeline_run_as.sql']);
  await migrate(db.adminUrl,{dir});
  for(const tenant of ['upgrade-a','upgrade-b']){
   const principal={tenantId:tenant,workspaceId:'ws',subjectId:tenant==='upgrade-a'?'ana':'svc-original',subjectKind:tenant==='upgrade-a'?'human':'service',groups:['old-group'],purpose:'original-purpose',sessionExpiresAt:'2026-01-01T00:00:00.000Z'};
   await db.admin.query("INSERT INTO fundacao.engines(tenant_id,workspace_id,engine_id,capabilities,state) VALUES($1,'ws','engine','{}','enabled')",[tenant]);
   await db.admin.query("INSERT INTO fundacao.compute_pools(tenant_id,workspace_id,pool_id,engine_id,state,max_concurrent_runs,max_queued_runs,budget) VALUES($1,'ws','pool','engine','ready',1,1,'{}')",[tenant]);
   await db.admin.query(`INSERT INTO fundacao.runs(tenant_id,workspace_id,run_id,engine_id,pool_id,subject_id,state,spec,spec_digest,request_id,trace_id,queued_at)
    VALUES($1,'ws','run','engine','pool',$2,'queued',jsonb_build_object('principal',$3::jsonb),'sha256:'||repeat('1',64),'req','trace',clock_timestamp())`,[tenant,principal.subjectId,JSON.stringify(principal)]);
   await db.admin.query(`INSERT INTO transformacao.pipelines(tenant_id,workspace_id,pipeline_id,version_no,definition,definition_digest,created_by) VALUES($1,'ws','pipeline',1,'{}','sha256:'||repeat('2',64),'different-current-owner')`,[tenant]);
   for(const [id,subject,steps] of [['proved',principal.subjectId,[{run:{id:'run'}}]],['unproved',principal.subjectId,[]],['wrong-actor','other',[{run:{id:'run'}}]]] as const)
    await db.admin.query(`INSERT INTO transformacao.pipeline_executions(tenant_id,workspace_id,execution_id,pipeline_id,version_no,subject_id,request,steps) VALUES($1,'ws',$2,'pipeline',1,$3,'{}',$4)`,[tenant,id,subject,JSON.stringify(steps)]);
  }
  assert.deepEqual((await migrate(db.adminUrl)).applied,pending);
  const rows=(await db.admin.query('SELECT tenant_id,execution_id,run_as FROM transformacao.pipeline_executions ORDER BY tenant_id,execution_id')).rows;
  for(const row of rows){
   if(row.execution_id!=='proved')assert.equal(row.run_as,null);
   else {assert.equal(row.run_as.tenantId,row.tenant_id);assert.equal(row.run_as.subjectId,row.tenant_id==='upgrade-a'?'ana':'svc-original');assert.equal(row.run_as.purpose,'original-purpose');assert.notEqual(row.run_as.subjectId,'different-current-owner');}
  }
  assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
  await db.enableLogins();const app=db.openApp();assert.equal((await app.withTenant('upgrade-a',s=>s.query('SELECT execution_id FROM transformacao.pipeline_executions'))).rowCount,3);
  await assert.rejects(app.withTenant('upgrade-a',s=>s.query("UPDATE transformacao.pipeline_executions SET run_as='{}'")),(e:unknown)=>(e as {code:string}).code==='42501');
 }finally{await db.drop();assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.ok(basename(dir).startsWith('dc-s9-upgrade-'));rmSync(dir,{recursive:true,force:true});}
});
