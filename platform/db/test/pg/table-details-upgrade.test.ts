import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { defaultMigrationsDir,migrate } from '../../src/index.ts';
import { createTestDb, removeMigrationsFrom } from './helpers.ts';

test('C-C upgrade preserves tables and tombstones; immutable ID and isolation remain active',async()=>{
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dc-table-upgrade-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});const pending=removeMigrationsFrom(dir,['dados/0030_table_details.sql']);await migrate(db.adminUrl,{dir});
  for(const tenant of ['a','b']){
   await db.admin.query("INSERT INTO dados.catalogs(tenant_id,workspace_id,catalog_name,owner_subject_id) VALUES($1,'ws','lake','creator')",[tenant]);
   await db.admin.query("INSERT INTO dados.schemas(tenant_id,workspace_id,catalog_name,schema_name,owner_subject_id) VALUES($1,'ws','lake','raw','creator')",[tenant]);
   await db.admin.query("INSERT INTO dados.table_names(tenant_id,workspace_id,catalog_name,schema_name,table_name,dataset_id,created_by) VALUES($1,'ws','lake','raw','orders','dataset','creator')",[tenant]);
   await db.admin.query("INSERT INTO dados.dropped_tables(tenant_id,workspace_id,dataset_id,catalog_name,schema_name,table_name,owner_subject_id,dropped_by,dropped_at,created_by,created_at) VALUES($1,'ws','old','lake','raw','old','owner','dropper',clock_timestamp(),'creator',clock_timestamp())",[tenant]);
  }
  const original=(await db.admin.query('SELECT * FROM dados.table_names ORDER BY tenant_id')).rows;
  assert.deepEqual((await migrate(db.adminUrl)).applied,pending);
  const rows=(await db.admin.query('SELECT * FROM dados.table_names ORDER BY tenant_id')).rows;
  for(let n=0;n<rows.length;n++){const {table_id,metadata_updated_by,metadata_updated_at,...unchanged}=rows[n];assert.match(table_id,/^tbl:/);assert.equal(metadata_updated_by,null);assert.equal(metadata_updated_at,null);assert.deepEqual(Object.fromEntries(Object.keys(original[n]).map(key=>[key,(unchanged as Record<string,unknown>)[key]])),original[n]);}
  await db.enableLogins();const app=db.openApp();assert.equal((await app.withTenant('a',s=>s.query('SELECT * FROM dados.table_names'))).rows.length,1);
  assert.equal((await app.withTenant('a',s=>s.query('SELECT * FROM dados.dropped_tables'))).rows.length,1);
  await assert.rejects(db.admin.query("UPDATE dados.table_names SET table_id='changed' WHERE tenant_id='a'"),(error:unknown)=>(error as {code:string}).code==='23514');
  await assert.rejects(app.withTenant('a',s=>s.query("UPDATE dados.dropped_tables SET table_id='changed'")),(error:unknown)=>(error as {code:string}).code==='23514');
  assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
 }finally{
  await db.drop();assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.ok(basename(dir).startsWith('dc-table-upgrade-'));rmSync(dir,{recursive:true,force:true});
 }
});
