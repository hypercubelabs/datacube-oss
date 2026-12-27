import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultMigrationsDir,migrate } from '@datacube/db';
import { createTestDb } from '@datacube/db/pg-helpers';
import { legacyCompactPoolBudgets } from '@datacube/runs';

// Profile that the installer recorded when these migrations ran (output of 1 MiB), the same as 0055/0056 recognize. The current compact budget
// (output of 16 MiB since #366, DAT-249) did not exist before them: the installer only saves it after migrations.
const installerBudget = legacyCompactPoolBudgets.find(budget => budget.memoryBytes === 256 * 1024 ** 2)!;

test('K-D: Legada authorship without type receives auto stop without assigning identity and without playing custom profile',async()=>{
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dat101-legacy-compute-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});
  for(const name of ['0056_compact_legacy_auto_stop.sql','0057_compute_processes.sql','0090_workspace_rls.sql'])rmSync(join(dir,'fundacao',name));
  await migrate(db.adminUrl,{dir});
  for(const tenant of ['legacy','custom']){
   await db.admin.query("INSERT INTO fundacao.engines(tenant_id,workspace_id,engine_id,capabilities) VALUES($1,'default','duckdb','{}')",[tenant]);
   await db.admin.query(`INSERT INTO fundacao.compute_pools(tenant_id,workspace_id,pool_id,engine_id,state,max_concurrent_runs,max_queued_runs,budget,created_by,created_by_kind)
    VALUES($1,'default','compact-duckdb','duckdb','ready',1,10,$2,'installation-cli',NULL)`,[tenant,{...installerBudget,...(tenant==='custom'?{timeoutSeconds:180}:{})}]);
  }
  assert.deepEqual((await migrate(db.adminUrl)).applied,['fundacao/0056_compact_legacy_auto_stop.sql','fundacao/0057_compute_processes.sql','fundacao/0090_workspace_rls.sql']);
  const rows=(await db.admin.query('SELECT tenant_id,auto_stop_minutes,created_by_kind,budget FROM fundacao.compute_pools ORDER BY tenant_id')).rows;
  assert.equal(rows.find(r=>r.tenant_id==='legacy').auto_stop_minutes,1);assert.equal(rows.find(r=>r.tenant_id==='custom').auto_stop_minutes,0);
  assert.ok(rows.every(r=>r.created_by_kind===null));assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
 }finally{await db.drop();rmSync(dir,{recursive:true,force:true});}
});
