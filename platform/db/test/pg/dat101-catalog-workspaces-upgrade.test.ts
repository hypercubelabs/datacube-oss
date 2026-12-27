import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { defaultMigrationsDir,migrate } from '../../src/index.ts';
import { createTestDb, removeMigrationsFrom } from './helpers.ts';

test('C-A upgrade saves location, snapshots, successors and aliases without expanding access between workspaces/tenants',async()=>{
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dc-ca-upgrade-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});
  const pending=removeMigrationsFrom(dir,['dados/0029_catalog_workspaces.sql']);
  await migrate(db.adminUrl,{dir});
  for(const tenant of ['ca-a','ca-b'])for(const ws of ['ws-1','ws-2']){
   for(const name of ['workspace','finance']){
    await db.admin.query('INSERT INTO dados.catalogs(tenant_id,workspace_id,catalog_name,owner_subject_id) VALUES($1,$2,$3,\'owner\')',[tenant,ws,name]);
    await db.admin.query('INSERT INTO dados.schemas(tenant_id,workspace_id,catalog_name,schema_name,owner_subject_id) VALUES($1,$2,$3,\'default\',\'owner\')',[tenant,ws,name]);
   }
   for(const id of ['old','new','unnamed'])await db.admin.query(`INSERT INTO dados.datasets(tenant_id,workspace_id,dataset_id,version_no,schema_def,format,snapshot_id,snapshot_digest,producer_run_id,attempt_id,fencing_token,idempotency_key,commit_digest,validated_output_digest,receipt_id,lineage_id,classification,owner_subject_id,quality,retention,physical_binding,committed_by,superseded_by)
    VALUES($1::text,$2::text,$3::text,1,'{"schemaVersion":"v1","columns":[{"name":"id","type":"integer","nullable":false}]}','iceberg',$3||'-snapshot','sha256:'||repeat('1',64),'run','attempt',1,$3,'sha256:'||repeat('2',64),'sha256:'||repeat('3',64),$3||'-receipt',$3||'-lineage','internal','owner','passed','{}',jsonb_build_object('tenantId',$1::text,'workspaceId',$2::text,'id',$3::text),'owner',CASE WHEN $3='old' THEN 'new' ELSE NULL END)`,[tenant,ws,id]);
   await db.admin.query('INSERT INTO dados.table_names(tenant_id,workspace_id,catalog_name,schema_name,table_name,dataset_id,created_by) VALUES($1,$2,\'finance\',\'default\',\'orders\',\'new\',\'owner\')',[tenant,ws]);
  }
  const before=(await db.admin.query('SELECT tenant_id,workspace_id,dataset_id,snapshot_id,snapshot_digest,physical_binding FROM dados.datasets ORDER BY tenant_id,workspace_id,dataset_id')).rows;
  assert.deepEqual((await migrate(db.adminUrl)).applied,pending);
  assert.deepEqual((await db.admin.query('SELECT tenant_id,workspace_id,dataset_id,snapshot_id,snapshot_digest,physical_binding FROM dados.datasets ORDER BY tenant_id,workspace_id,dataset_id')).rows,before);
  const catalogs=(await db.admin.query('SELECT * FROM dados.catalogs ORDER BY tenant_id,workspace_id,catalog_name')).rows;
  assert.equal(catalogs.length,8);assert.equal(new Set(catalogs.map(c=>c.catalog_id)).size,8);
  for(const c of catalogs){
   assert.equal(c.isolation_mode,'isolated');assert.notEqual(c.public_name,'workspace');
   assert.equal((await db.admin.query('SELECT consumer_workspace_id,access FROM dados.catalog_workspace_bindings WHERE tenant_id=$1 AND catalog_id=$2',[c.tenant_id,c.catalog_id])).rows.length,1);
   assert.deepEqual((await db.admin.query('SELECT catalog_id FROM dados.catalog_aliases WHERE tenant_id=$1 AND workspace_id=$2 AND alias=$3',[c.tenant_id,c.workspace_id,c.catalog_name])).rows,[{catalog_id:c.catalog_id}]);
  }
  for(const tenant of ['ca-a','ca-b'])for(const ws of ['ws-1','ws-2']){
   const expected=catalogs.find(c=>c.tenant_id===tenant&&c.workspace_id===ws&&c.catalog_name==='finance').catalog_id;
   assert.deepEqual((await db.admin.query('SELECT dataset_id,catalog_origin_id FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY dataset_id',[tenant,ws])).rows,[{dataset_id:'new',catalog_origin_id:expected},{dataset_id:'old',catalog_origin_id:expected},{dataset_id:'unnamed',catalog_origin_id:null}]);
  }
  await db.enableLogins();const app=db.openApp();
  assert.equal((await app.withTenant('ca-a',s=>s.query('SELECT * FROM dados.catalog_aliases'))).rows.length,4);
  assert.equal((await app.withTenant('ca-a',s=>s.query('SELECT * FROM dados.catalog_workspace_bindings'))).rows.length,4);
  await assert.rejects(app.withTenant('ca-a',s=>s.query("UPDATE dados.datasets SET catalog_origin_id=NULL WHERE workspace_id='ws-1' AND dataset_id='old'")),(e:unknown)=>(e as {code:string}).code==='23514');
  await app.withTenant('ca-a',s=>s.query("INSERT INTO dados.catalogs(tenant_id,workspace_id,catalog_name,owner_subject_id) VALUES('ca-a','ws-3','workspace','owner') ON CONFLICT DO NOTHING"));
  await app.withTenant('ca-a',s=>s.query("INSERT INTO dados.catalogs(tenant_id,workspace_id,catalog_name,owner_subject_id) VALUES('ca-a','ws-3','workspace','owner') ON CONFLICT DO NOTHING"));
  assert.equal((await db.admin.query("SELECT public_name FROM dados.catalogs WHERE tenant_id='ca-a' AND workspace_id='ws-3'")).rows[0]!.public_name.startsWith('workspace_'),true);
  assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
 }finally{
  await db.drop();
  assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.ok(basename(dir).startsWith('dc-ca-upgrade-'));
  rmSync(dir,{recursive:true,force:true});
 }
});
