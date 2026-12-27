import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '@datacube/db/pg-helpers';
import { ensureDefaultWorkspace } from '@datacube/identity';
import { bootstrapCatalog } from '../../src/catalog-names.ts';
import { bootstrapWorkspace } from '../../src/workspace.ts';
import { provisionWorkspace } from '../../src/provision.ts';
import { adminKinds } from '../../src/first-admin.ts';

test('provisionWorkspace: ws-teste is born complete, active, idempotent and nothing leaks to the default', async () => {
  const db = await createTestDb(), app = db.openApp();
  try {
    await app.withTenant('installation', s => ensureDefaultWorkspace(s, 'bootstrap'));
    await app.withTenant('installation', bootstrapCatalog);
    await db.admin.query("INSERT INTO fundacao.memberships (tenant_id,workspace_id,subject_id,subject_kind,groups) VALUES ('installation','default','root-admin','human','{admin}')");
    await db.admin.query("INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES ('installation','root@example.invalid','user-root','root-admin',false,false)");
    await app.withTenant('installation', s => bootstrapWorkspace(s));
    await db.admin.query("INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES ('installation','ana@example.invalid','user-ana','ana',false,false)");
    const snapshot = async (ws: string) => {
      const q = async (sql: string) => (await db.admin.query(sql, [ws])).rows.map(r => JSON.stringify(r)).sort();
      return {
        policies: await q("SELECT policy_id FROM fundacao.policies WHERE workspace_id=$1"),
        members: await q("SELECT subject_id,groups FROM fundacao.memberships WHERE workspace_id=$1"),
        assets: await q("SELECT kind,workspace_role,name FROM fundacao.assets WHERE workspace_id=$1"),
        settings: await q("SELECT name FROM fundacao.workspace_settings WHERE workspace_id=$1"),
        catalogs: await q("SELECT catalog_name FROM dados.catalogs WHERE workspace_id=$1"),
      };
    };
    const defaultBefore = await snapshot('default');
    await app.withTenant('installation', s => provisionWorkspace(s, { workspaceId: 'ws-teste', name: 'Teste', adminSubject: 'ana' }));
    await app.withTenant('installation', s => provisionWorkspace(s, { workspaceId: 'ws-teste', name: 'Teste', adminSubject: 'ana' }));
    const ws = await snapshot('ws-teste');
    assert.deepEqual((await db.admin.query("SELECT name,state,revision,created_by FROM fundacao.workspaces WHERE workspace_id='ws-teste'")).rows, [{ name: 'Teste', state: 'active', revision: 2, created_by: 'ana' }]);
    assert.deepEqual(ws.settings, [JSON.stringify({ name: 'Teste' })]);
    assert.equal(ws.policies.filter(p => p.includes('installation-admin-')).length, adminKinds.length);
    assert.ok(ws.policies.some(p => p.includes('workspace-shared-users')));
    assert.deepEqual(ws.members, [JSON.stringify({ subject_id: 'ana', groups: ['admin', 'users'] })]);
    assert.deepEqual(ws.catalogs, [JSON.stringify({ catalog_name: 'workspace' })]);
    for (const role of ['root', 'users', 'shared']) assert.ok(ws.assets.some(a => a.includes(`"workspace_role":"${role}"`)), role);
    assert.ok(ws.assets.length >= 4, 'admin workspace and Home folders');
    assert.deepEqual(await snapshot('default'), defaultBefore, 'default does not change');
    // The default continues to have its record; the new does not duplicate the line.
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.workspaces WHERE tenant_id='installation'")).rows[0].n, 2);
  } finally { await db.drop(); }
});
