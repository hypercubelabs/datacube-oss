import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cpSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { defaultMigrationsDir,migrate } from '../../src/index.ts';
import { createTestDb, removeMigrationsFrom } from './helpers.ts';
import { grantMembership } from '@datacube/identity';
import { identityOf } from '@datacube/runs/pg-world';
import { runIdentity } from '../../../jobs/src/settings.ts';
import type { Runtime } from '../../../jobs/src/runtime.ts';
import { runColumns } from '../../../jobs/src/store.ts';
import type { RunRow } from '../../../jobs/src/store.ts';

test('J-A upgrade preserves human and service executors, immutable records and RLS',async()=>{
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dc-job-settings-upgrade-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});const pending=removeMigrationsFrom(dir,['jobs/0005_run_settings.sql']);await migrate(db.adminUrl,{dir});
  await db.enableLogins();const app=db.openApp();
  for(const [tenant,subject,kind] of [['a','ana','human'],['b','svc-legacy','service']] as const){
   const i=identityOf(tenant,subject,{kind,workspaceId:'ws'});
   await app.withTenant(tenant,s=>grantMembership(s,{actor:i.principal,requestId:'upgrade'},{workspaceId:'ws',subjectId:subject,subjectKind:kind,groups:[]}));
   await db.admin.query("INSERT INTO jobs.jobs(tenant_id,workspace_id,job_id,owner_subject_id,owner_kind,purpose,definition,schedule_state,created_at) VALUES($1,'ws','job',$2,$3,'original','{\"name\":\"Legado\",\"tasks\":[],\"schedule\":null}','none',clock_timestamp())",[tenant,subject,kind]);
   await db.admin.query("INSERT INTO jobs.job_runs(tenant_id,workspace_id,job_id,run_id,owner_subject_id,occurrence,expected_revision,trigger,definition,created_at) SELECT tenant_id,workspace_id,job_id,'run',owner_subject_id,'manual:original',1,'manual',definition,created_at FROM jobs.jobs WHERE tenant_id=$1",[tenant]);
  }
  const before=(await db.admin.query('SELECT tenant_id,created_at,definition FROM jobs.job_runs ORDER BY tenant_id')).rows;
  assert.deepEqual((await migrate(db.adminUrl)).applied,pending);
  for(const [tenant,subject,kind] of [['a','ana','human'],['b','svc-legacy','service']] as const){
   const row=(await app.withTenant(tenant,s=>s.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs`))).rows[0]!;
   assert.equal(row.run_as,subject);assert.equal(row.run_as_kind,kind);assert.equal(row.purpose,'original');assert.deepEqual(row.events,{});
   assert.deepEqual(row.definition,before.find(r=>r.tenant_id===tenant)!.definition);assert.deepEqual(row.started_at,before.find(r=>r.tenant_id===tenant)!.created_at);
   // This evidence only calls for the reconstruction of identity, without simulated executor or transport.
   const rt={now:()=>new Date(),policy:{versionKey:randomBytes(32)}} satisfies Pick<Runtime,'now'|'policy'> as unknown as Runtime;
   const executor=await app.withTenant(tenant,s=>runIdentity(rt,s,row,{requestId:'upgrade-run'}));assert.equal(executor?.principal.subjectId,subject);
   assert.equal((await app.withTenant(tenant,s=>s.query('SELECT run_id FROM jobs.job_runs'))).rowCount,1);
   await assert.rejects(db.admin.query("UPDATE jobs.job_runs SET run_as='other' WHERE tenant_id=$1",[tenant]),/imutável/);
  }
  assert.equal((await db.admin.query("SELECT count(*)::int n FROM fundacao.policies WHERE resource_kind='service_principal'")).rows[0].n,0);
  assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
 }finally{await db.drop();assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.ok(basename(dir).startsWith('dc-job-settings-upgrade-'));rmSync(dir,{recursive:true,force:true});}
});
