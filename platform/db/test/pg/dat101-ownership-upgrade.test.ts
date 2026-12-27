import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { defaultMigrationsDir,migrate } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';
import { createTestDb, removeMigrationsFrom } from './helpers.ts';

test('S3 upgrade: Preexisting generation link crosses FORCE RLS without disabling it',async()=>{
 // The old installation also does not have ontologia/0024, which fills the column created in fundacao/0065.
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dc-dat101-ownership-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});removeMigrationsFrom(dir,['fundacao/0046_catalog_ownership.sql','dados/0026_catalog_ownership.sql','ontologia/0024_busca_texto_dos_objetos.sql']);await migrate(db.adminUrl,{dir});
  for(const tenant of ['upgrade-a','upgrade-b']){
   for(const id of ['old','new']){
    await db.admin.query("INSERT INTO fundacao.assets(tenant_id,workspace_id,asset_id,kind,name,owner_subject_id,classification) VALUES($1,'ws',$2::text,'dataset',$2::text,'ana','internal')",[tenant,id]);
    await db.admin.query(`INSERT INTO dados.datasets(tenant_id,workspace_id,dataset_id,version_no,schema_def,format,snapshot_id,snapshot_digest,producer_run_id,attempt_id,fencing_token,idempotency_key,commit_digest,validated_output_digest,receipt_id,lineage_id,classification,owner_subject_id,quality,retention,physical_binding,committed_by)
      VALUES($1,'ws',$2::text,1,'{"columns":[{"name":"id","type":"integer","nullable":false}],"schemaVersion":"v1"}','iceberg',$2::text,'sha256:'||repeat('1',64),'run','attempt',1,$2::text,'sha256:'||repeat('2',64),'sha256:'||repeat('3',64),$2::text||'-receipt',$2::text||'-lineage','internal','ana','passed','{}','{}','ana')`,[tenant,id]);
   }
   await db.admin.query("INSERT INTO dados.catalogs(tenant_id,workspace_id,catalog_name,owner_subject_id) VALUES($1,'ws','workspace','ana')",[tenant]);
   await db.admin.query("INSERT INTO dados.schemas(tenant_id,workspace_id,catalog_name,schema_name,owner_subject_id) VALUES($1,'ws','workspace','default','ana')",[tenant]);
   await db.admin.query("INSERT INTO dados.table_names(tenant_id,workspace_id,catalog_name,schema_name,table_name,dataset_id,created_by) VALUES($1,'ws','workspace','default','history','new','ana')",[tenant]);
   await db.admin.query("INSERT INTO dados.connectors(tenant_id,workspace_id,connector_id,name,adapter,dataset_id,schema_version,classification,spec,owner_subject_id) VALUES($1,'ws','connector','Upgrade','file','new','v2','internal','{}','ana')",[tenant]);
   await db.admin.query(`INSERT INTO dados.imports(tenant_id,workspace_id,import_id,connector_id,dataset_id,file_name,file_size,file_format,file_sha256,staged_key,subject_id,principal,config,state,decision,target_dataset_id,applied,snapshot,lineage_id,accepted_digest)
     VALUES($1,'ws','import','connector','old','upgrade.csv',0,'csv',repeat('4',64),'staging/upgrade','ana','{}','{}','published','new_version','new',true,'{}','new-lineage','sha256:'||repeat('5',64))`,[tenant]);
  }
  await migrate(db.adminUrl);
  assert.deepEqual((await db.admin.query("SELECT tenant_id,superseded_by FROM dados.datasets WHERE dataset_id='old' ORDER BY tenant_id")).rows,[{tenant_id:'upgrade-a',superseded_by:'new'},{tenant_id:'upgrade-b',superseded_by:'new'}]);
  // After the upgrade, FORCE RLS still hides all dados.datasets rows from the application without tenant context.
  // Test as the application role. Since dados/0078, dados_owner has a separate read policy for SECURITY DEFINER functions.
  assert.deepEqual((await db.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='dados.datasets'::regclass")).rows[0],{relrowsecurity:true,relforcerowsecurity:true});
  await db.enableLogins();assert.equal((await testPool(db.openApp(1)).query('SELECT count(*)::int AS n FROM dados.datasets')).rows[0].n,0);
  assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
 }finally{await db.drop();assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.ok(basename(dir).startsWith('dc-dat101-ownership-'));rmSync(dir,{recursive:true,force:true});}
});
