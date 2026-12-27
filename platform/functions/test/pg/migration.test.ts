// Real upgrade of 0010 published in PR121: checksum and preserved data, additive magnification.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve,dirname} from 'node:path';
import {createTestDb} from '../../../db/test/pg/helpers.ts';
import {loadMigrations,migrate} from '../../../db/src/index.ts';

test('Functions migrate to 0010 published without changing checksum/dados and refuses to rebuild old authorization',async()=>{
 const all=loadMigrations(),upgrade='ontologia/0011_function_current_reads.sql';
 assert.equal(all.find(m=>m.name==='ontologia/0010_functions.sql')!.checksum,'72cbfacc3c8e4b0d3c4ef47c4877e19094cda4bed18e90b589ae8f7368bc4be5');
 const dir=resolve(fileURLToPath(new URL('../../../../',import.meta.url)),'.local','functions-upgrade-'+randomUUID());
 for(const m of all.filter(m=>m.name!==upgrade)){const path=resolve(dir,m.name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,m.sql);}
 const db=await createTestDb({migrate:false});
 try{
  await migrate(db.adminUrl,{dir});
  await db.admin.query("INSERT INTO ontologia.functions(tenant_id,workspace_id,function_id,api_name,display_name,language,owner_subject_id) VALUES ('t','ws','ofn-old','old','Antiga','python','ana')");
  await db.admin.query("INSERT INTO ontologia.function_executions(tenant_id,workspace_id,execution_id,function_id,subject_id,mode,artifact_version,output_type,document) VALUES ('t','ws','old-execution','ofn-old','ana','test','test-old','{}','{\"historic\":true}')");
  assert.deepEqual((await migrate(db.adminUrl)).applied,[upgrade]);
  const row=(await db.admin.query('SELECT parameters,arguments,delegate_subject_id,preparations,document FROM ontologia.function_executions')).rows[0];
  assert.deepEqual(row,{parameters:null,arguments:null,delegate_subject_id:null,preparations:{},document:{historic:true}});
  const rls=(await db.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='ontologia.function_executions'::regclass")).rows[0];assert.equal(rls.relforcerowsecurity,true);
 }finally{await db.drop();}
});
