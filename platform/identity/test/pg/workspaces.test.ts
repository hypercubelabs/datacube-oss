import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Database } from '@datacube/db';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import { ensureDefaultWorkspace, getWorkspace, listWorkspaces } from '../../src/index.ts';

let db: TestDb;
let app: Database;
before(async () => { db = await createTestDb(); app = db.openApp(); });
after(async () => { await db.drop(); });

test('record: default created with the name of workspace_settings, idempotent, and read by list and id', async () => {
  await db.admin.query("INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits) VALUES ('acme','default','Acme principal','UTC','{}')");
  assert.equal(await app.withTenant('acme', s => ensureDefaultWorkspace(s, 'bootstrap')), true);
  assert.equal(await app.withTenant('acme', s => ensureDefaultWorkspace(s, 'bootstrap')), false);
  const list = await app.withTenant('acme', s => listWorkspaces(s));
  assert.equal(list.length, 1);
  assert.deepEqual([list[0]!.workspaceId, list[0]!.name, list[0]!.state, list[0]!.revision, list[0]!.createdBy], ['default', 'Acme principal', 'active', 1, 'bootstrap']);
  assert.equal((await app.withTenant('acme', s => getWorkspace(s, 'default')))?.name, 'Acme principal');
  assert.equal(await app.withTenant('acme', s => getWorkspace(s, 'outro')), null);
});

test('without workspace_settings the name is default; name repeated in account is rejected', async () => {
  await app.withTenant('beta', s => ensureDefaultWorkspace(s, 'bootstrap'));
  assert.equal((await app.withTenant('beta', s => getWorkspace(s, 'default')))?.name, 'default');
  await assert.rejects(app.withTenant('beta', s => s.query("INSERT INTO fundacao.workspaces(tenant_id,workspace_id,name,created_by) VALUES ('beta','ws-x','default','t')")), /workspaces_name_unique/);
});

test('RLS: another tenant does not see or record the line of others', async () => {
  const seenFromBeta = await app.withTenant('beta', s => listWorkspaces(s));
  assert.deepEqual(seenFromBeta.map(w => w.tenantId), ['beta']);
  assert.equal(await app.withTenant('beta', s => getWorkspace(s, 'default').then(w => w?.tenantId)), 'beta');
  await assert.rejects(app.withTenant('beta', s => s.query("INSERT INTO fundacao.workspaces(tenant_id,workspace_id,name,created_by) VALUES ('acme','ws-y','y','t')")), /row-level security/);
  const forced = (await db.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='fundacao.workspaces'::regclass")).rows[0].relforcerowsecurity;
  assert.equal(forced, true);
});

test('migration backfill: already existing tenant wins default', async () => {
  // Reapply the backfill snippet on data that migration has not seen (idempotent: does not duplicate or overwrite).
  await db.admin.query("INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits) VALUES ('gama','default','Gama','UTC','{}')");
  const sql = (await import('node:fs')).readFileSync(new URL('../../../db/migrations/fundacao/0089_workspaces.sql', import.meta.url), 'utf8');
  const backfill = sql.slice(sql.indexOf('INSERT INTO fundacao.workspaces'));
  await db.admin.query(backfill);
  await db.admin.query(backfill);
  const rows = (await db.admin.query("SELECT tenant_id,name,created_by FROM fundacao.workspaces WHERE tenant_id='gama'")).rows;
  assert.deepEqual(rows, [{ tenant_id: 'gama', name: 'Gama', created_by: 'migration' }]);
});

test('long name (150) and white name in workspace_settings do not drop backfill or ensure', async () => {
  const long = 'n'.repeat(150);
  await db.admin.query("INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits) VALUES ('longo','default',$1,'UTC','{}'), ('branco','default','   ','UTC','{}')", [long]);
  const sql = (await import('node:fs')).readFileSync(new URL('../../../db/migrations/fundacao/0089_workspaces.sql', import.meta.url), 'utf8');
  await db.admin.query(sql.slice(sql.indexOf('INSERT INTO fundacao.workspaces')));
  const names = Object.fromEntries((await db.admin.query("SELECT tenant_id,name FROM fundacao.workspaces WHERE tenant_id IN ('longo','branco')")).rows.map(r => [r.tenant_id, r.name]));
  assert.deepEqual(names, { longo: long, branco: 'default' });
  await db.admin.query("INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits) VALUES ('branco2','default','  ','UTC','{}')");
  await app.withTenant('branco2', s => ensureDefaultWorkspace(s, 'bootstrap'));
  assert.equal((await app.withTenant('branco2', s => getWorkspace(s, 'default')))?.name, 'default');
});
