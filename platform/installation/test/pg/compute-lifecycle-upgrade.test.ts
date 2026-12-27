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

test('K-D: Upgrade prior to 0055 active auto stop compact and preserves custom profile and IDs',async()=>{
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dat101-before-compute-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});
  for(const name of ['0055_compute_on_demand.sql','0056_compact_legacy_auto_stop.sql','0057_compute_processes.sql','0090_workspace_rls.sql'])rmSync(join(dir,'fundacao',name));
  await migrate(db.adminUrl,{dir});
  for(const [tenant,memory] of [['original',256*1024**2],['custom',128*1024**2],['custom-cpu',256*1024**2]] as const){
   await db.admin.query("INSERT INTO fundacao.engines(tenant_id,workspace_id,engine_id,capabilities) VALUES($1,'default','python-sandbox','{}')",[tenant]);
   await db.admin.query(`INSERT INTO fundacao.compute_pools(tenant_id,workspace_id,pool_id,engine_id,state,max_concurrent_runs,max_queued_runs,budget,created_by,created_by_kind,started_at)
    VALUES($1,'default','compact-python','python-sandbox','ready',1,10,$2,'installation-cli','service',clock_timestamp())`,[tenant,{...installerBudget,memoryBytes:memory,...(tenant==='custom-cpu'?{cpuMillis:20000}:{})}]);
  }
  const before=(await db.admin.query('SELECT tenant_id,pool_id,budget,state,revision FROM fundacao.compute_pools ORDER BY tenant_id')).rows;
  assert.deepEqual((await migrate(db.adminUrl)).applied,['fundacao/0055_compute_on_demand.sql','fundacao/0056_compact_legacy_auto_stop.sql','fundacao/0057_compute_processes.sql','fundacao/0090_workspace_rls.sql']);
  const after=(await db.admin.query('SELECT tenant_id,pool_id,budget,state,revision,auto_stop_minutes FROM fundacao.compute_pools ORDER BY tenant_id')).rows;
  for(let n=0;n<before.length;n++)for(const key of ['tenant_id','pool_id','budget','state'])assert.deepEqual(after[n][key],before[n][key]);
  assert.equal(after.find(r=>r.tenant_id==='original').auto_stop_minutes,1);
  assert.equal(after.find(r=>r.tenant_id==='custom').auto_stop_minutes,0);
  assert.equal(after.find(r=>r.tenant_id==='custom-cpu').auto_stop_minutes,0);
  assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
  assert.deepEqual((await db.admin.query('SELECT tenant_id,pool_id,budget,state,revision,auto_stop_minutes FROM fundacao.compute_pools ORDER BY tenant_id')).rows,after);
 }finally{await db.drop();rmSync(dir,{recursive:true,force:true});}
});
