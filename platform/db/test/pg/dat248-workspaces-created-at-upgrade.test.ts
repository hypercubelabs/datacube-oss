// DAT-248 (W01 proof): fundacao/0092 takes created_at from workspace to the smallest between the oldest membership and the current value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { defaultMigrationsDir,migrate } from '../../src/index.ts';
import { createTestDb, removeMigrationsFrom } from './helpers.ts';

test('fundacao/0092: created_at returns to the oldest membership only when it is previous; updated_at gets; idempotent',async()=>{
 const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dc-ws-created-'));
 try{
  cpSync(defaultMigrationsDir,dir,{recursive:true});
  const pending=removeMigrationsFrom(dir,['fundacao/0092_workspaces_created_at.sql']);
  await migrate(db.adminUrl,{dir});
  // `late`: installed in 22/10 (memberships), record line recorded by the backfill of 0089 in 02/11; ws-b created by the route, after memberships.
  await db.admin.query(`INSERT INTO fundacao.memberships(tenant_id,workspace_id,subject_id,subject_kind,created_at) VALUES
   ('late','default','admin','human','2026-10-22T10:00:00Z'),('late','default','ana','human','2026-10-25T10:00:00Z'),('late','ws-b','admin','human','2026-11-05T10:00:00Z'),
   ('fresh','default','admin','human','2026-10-30T08:00:01Z')`);
  // `fresh`: Bootstrap created the line before the first membership. `empty`: no membership. Neither changes.
  await db.admin.query(`INSERT INTO fundacao.workspaces(tenant_id,workspace_id,name,created_by,created_at,updated_at) VALUES
   ('late','default','default','migration','2026-11-02T12:00:00Z','2026-11-02T12:00:00Z'),('late','ws-b','B','admin','2026-11-05T09:00:00Z','2026-11-05T09:00:00Z'),
   ('fresh','default','default','bootstrap','2026-10-30T08:00:00Z','2026-10-30T08:00:00Z'),('empty','default','default','migration','2026-11-02T12:00:00Z','2026-11-02T12:00:00Z')`);
  assert.deepEqual((await migrate(db.adminUrl)).applied,pending);
  const rows=async()=>(await db.admin.query<{tenant_id:string;workspace_id:string;created_at:Date;updated_at:Date}>('SELECT tenant_id,workspace_id,created_at,updated_at FROM fundacao.workspaces ORDER BY tenant_id,workspace_id')).rows;
  const after=await rows(),at=(t:string,w:string)=>after.find(r=>r.tenant_id===t&&r.workspace_id===w)!;
  assert.equal(at('late','default').created_at.toISOString(),'2026-10-22T10:00:00.000Z');
  assert.equal(at('late','default').updated_at.toISOString(),'2026-11-02T12:00:00.000Z');
  assert.equal(at('late','ws-b').created_at.toISOString(),'2026-11-05T09:00:00.000Z');
  assert.equal(at('fresh','default').created_at.toISOString(),'2026-10-30T08:00:00.000Z');
  assert.equal(at('empty','default').created_at.toISOString(),'2026-11-02T12:00:00.000Z');
  assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
  assert.deepEqual(await rows(),after);
 }finally{
  await db.drop();
  assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.ok(basename(dir).startsWith('dc-ws-created-'));
  rmSync(dir,{recursive:true,force:true});
 }
});
