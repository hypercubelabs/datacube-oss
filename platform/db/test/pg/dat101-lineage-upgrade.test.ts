import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { defaultMigrationsDir,migrate } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';
import { createTestDb } from './helpers.ts';

test('S6 upgrade of0027: previous and successor resets preserved between tenants; backfill definition only if unequivocal',async()=>{
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dc-dat101-lineage-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});for(const name of ['dados/0028_lineage_reset.sql','fundacao/0053_run_definition_ref.sql'])rmSync(join(dir,name));
  await migrate(db.adminUrl,{dir});
  for(const tenant of ['upgrade-a','upgrade-b']){
   for(const id of ['old','next','untouched']){
    await db.admin.query(`INSERT INTO dados.datasets(tenant_id,workspace_id,dataset_id,version_no,schema_def,format,snapshot_id,snapshot_digest,producer_run_id,attempt_id,fencing_token,idempotency_key,commit_digest,validated_output_digest,receipt_id,lineage_id,classification,owner_subject_id,quality,retention,physical_binding,committed_by)
     VALUES($1,'ws',$2::text,1,'{"columns":[{"name":"id","type":"integer","nullable":false}],"schemaVersion":"v1"}','iceberg',$2::text,'sha256:'||repeat('1',64),'run','attempt',1,$2::text,'sha256:'||repeat('2',64),'sha256:'||repeat('3',64),$2::text||'-receipt',$2::text||'-lineage','internal','ana','passed','{}','{}','ana')`,[tenant,id]);
   }
   await db.admin.query("UPDATE dados.datasets SET superseded_by='next' WHERE tenant_id=$1 AND dataset_id='old'",[tenant]);
   await db.admin.query(`INSERT INTO dados.lineage(tenant_id,workspace_id,lineage_id,dataset_id,version_no,run_id,attempt_id,transformation_digest,inputs,outputs,columns,completeness,observed_at,policy_version,recorded_by)
    VALUES($1,'ws','reset','old',1,'run','attempt','sha256:'||repeat('1',64),'[]','[]','[]','unknown','2026-01-01','p1','ana')`,[tenant]);
   // Minimum FK of the execution record, only in the disposable PostgreSQL.
   await db.admin.query(`INSERT INTO fundacao.engines(tenant_id,workspace_id,engine_id,capabilities,state) VALUES($1,'ws','engine','{}','enabled')`,[tenant]);
   await db.admin.query(`INSERT INTO fundacao.compute_pools(tenant_id,workspace_id,pool_id,engine_id,state,max_concurrent_runs,max_queued_runs,budget) VALUES($1,'ws','pool','engine','ready',1,1,'{}')`,[tenant]);
   for(const [id,definitionDigest] of [['unique','1'],['ambiguous','2']])await db.admin.query(`INSERT INTO fundacao.runs(tenant_id,workspace_id,run_id,engine_id,pool_id,subject_id,state,spec,spec_digest,request_id,trace_id,queued_at)
    VALUES($1,'ws',$2,'engine','pool','ana','queued',jsonb_build_object('definitionDigest','sha256:'||repeat($3::text,64),'inputs','[]'::jsonb),'sha256:'||repeat('3',64),'req','trace',clock_timestamp())`,[tenant,id,definitionDigest]);
   for(const [id,definitionDigest] of [['q1','1'],['q2','2'],['q3','2']])await db.admin.query(`INSERT INTO fundacao.artifacts(tenant_id,workspace_id,artifact_id,version,kind,manifest) VALUES($1,'ws',$2,'1','query',jsonb_build_object('digest','sha256:'||repeat($3::text,64)))`,[tenant,id,definitionDigest]);
  }
  const applied=await migrate(db.adminUrl);assert.deepEqual(applied.applied,['fundacao/0053_run_definition_ref.sql','dados/0028_lineage_reset.sql']);
  const datasets=(await db.admin.query('SELECT tenant_id,dataset_id,lineage_reset_at IS NOT NULL AS reset FROM dados.datasets ORDER BY tenant_id,dataset_id')).rows;
  assert.deepEqual(datasets,['upgrade-a','upgrade-b'].flatMap(tenant_id=>[{tenant_id,dataset_id:'next',reset:true},{tenant_id,dataset_id:'old',reset:true},{tenant_id,dataset_id:'untouched',reset:false}]));
  const refs=(await db.admin.query("SELECT tenant_id,run_id,definition_ref->>'id' AS id FROM fundacao.runs ORDER BY tenant_id,run_id")).rows;
  assert.deepEqual(refs,['upgrade-a','upgrade-b'].flatMap(tenant_id=>[{tenant_id,run_id:'ambiguous',id:null},{tenant_id,run_id:'unique',id:'q1'}]));
  assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
  // After the upgrade, FORCE RLS still hides all dados.datasets rows from the application without tenant context.
  // Test as the application role. Since dados/0078, dados_owner has a separate read policy for SECURITY DEFINER functions.
  assert.deepEqual((await db.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='dados.datasets'::regclass")).rows[0],{relrowsecurity:true,relforcerowsecurity:true});
  await db.enableLogins();assert.equal((await testPool(db.openApp(1)).query('SELECT count(*)::int AS n FROM dados.datasets')).rows[0].n,0);
 }finally{await db.drop();assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.ok(basename(dir).startsWith('dc-dat101-lineage-'));rmSync(dir,{recursive:true,force:true});}
});
