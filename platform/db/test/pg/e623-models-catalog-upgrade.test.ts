import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultMigrationsDir, migrate } from '../../src/index.ts';
import { createTestDb } from './helpers.ts';

// DAT-248 (E6-23): the workspace templates log comes out; the old models pass to workspace.default without losing anything.
test('E6-23 upgrade: Workspace registry models go to workspace.default with versions, aliases and Recycle Bin', async () => {
  const db = await createTestDb({ migrate: false }), dir = mkdtempSync(join(tmpdir(), 'dc-e623-'));
  try {
    cpSync(defaultMigrationsDir, dir, { recursive: true });
    // The old installation: without 0107 and without the migrations of the Tess that come after it.
    for (const file of readdirSync(join(dir, 'tess'))) if (file >= '0107') rmSync(join(dir, 'tess', file));
    await migrate(db.adminUrl, { dir });
    const q = (sql: string, values: unknown[] = []) => db.admin.query(sql, values);
    // ws1 already has workspace.default (with a live model "humidity"; ws2 does not have the scheme.
    await q(`INSERT INTO dados.catalogs(tenant_id,workspace_id,catalog_name,owner_subject_id) VALUES('up','ws1','workspace','admin')`);
    await q(`INSERT INTO dados.schemas(tenant_id,workspace_id,catalog_name,schema_name,owner_subject_id) VALUES('up','ws1','workspace','default','admin')`);
    const generation = (await q(`SELECT namespace_generation::text AS g FROM dados.schemas WHERE tenant_id='up' AND workspace_id='ws1'`)).rows[0].g;
    for (const ws of ['ws1', 'ws2']) await q(`INSERT INTO fundacao.assets(tenant_id,workspace_id,asset_id,kind,name,owner_subject_id,classification) VALUES('up',$1,'home-ana','folder','ana','ana','internal')`, [ws]);
    await q(`INSERT INTO tess.registered_models(tenant_id,workspace_id,model_id,registry,namespace_ref,namespace_generation,catalog_name,schema_name,name,owner_subject_id,created_by)
      VALUES('up','ws1','rm-catalog','catalog',$1,$2,'workspace','default','humidity','admin','admin')`, [{ tenantId: 'up', workspaceId: 'ws1', kind: 'schema', id: 'workspace.default', version: 'v1' }, generation]);
    const old = (ws: string, id: string, name: string, at: string, deleted = false) => q(`INSERT INTO tess.registered_models(tenant_id,workspace_id,model_id,registry,namespace_ref,namespace_generation,folder_id,name,owner_subject_id,created_by,created_at,updated_at,description,tags,deleted_at,deleted_by)
      VALUES('up',$1,$2,'workspace',$3,'home-ana','home-ana',$4,'ana','ana',$5,$5,'kept',$6,$7,$8)`,
      [ws, id, { tenantId: 'up', workspaceId: ws, kind: 'folder', id: 'home-ana', version: 'r1' }, name, at, JSON.stringify([{ key: 'team', value: 'water' }]), deleted ? at : null, deleted ? 'ana' : null]);
    await old('ws1', 'rm-a', 'Humidity', '2026-10-01T00:00:00Z');
    await old('ws1', 'rm-b', 'Previsão de Vazão', '2026-10-02T00:00:00Z');
    await old('ws1', 'rm-c', 'previsao-de-vazao', '2026-10-03T00:00:00Z');
    await old('ws1', 'rm-d', 'Old one', '2026-10-04T00:00:00Z', true);
    await old('ws2', 'rm-e', '--', '2026-10-05T00:00:00Z');
    const digest = `sha256:${'a'.repeat(64)}`, source = { tenantId: 'up', workspaceId: 'ws1', kind: 'version', id: 'src', version: 'v1' };
    await q(`INSERT INTO tess.registered_model_versions(tenant_id,workspace_id,model_id,version_no,source_ref,artifact_ref,artifact_digest,created_by) VALUES('up','ws1','rm-b',1,$1,$2,$3,'ana')`, [source, { ...source, kind: 'model' }, digest]);
    await q(`INSERT INTO tess.registered_model_aliases(tenant_id,workspace_id,model_id,alias_name,alias_key,version_no) VALUES('up','ws1','rm-b','Champion','champion',1)`);

    await migrate(db.adminUrl);
    const rows = (await q(`SELECT workspace_id,model_id,registry,catalog_name,schema_name,folder_id,name,namespace_ref,namespace_generation,revision,description,tags,deleted_at IS NOT NULL AS trashed,updated_at
      FROM tess.registered_models WHERE tenant_id='up' ORDER BY model_id`)).rows;
    const byId = Object.fromEntries(rows.map(r => [r.model_id, r]));
    assert.ok(rows.every(r => r.registry === 'catalog' && r.catalog_name === 'workspace' && r.schema_name === 'default' && r.folder_id === null && r.namespace_ref.kind === 'schema' && r.namespace_ref.id === 'workspace.default'));
    // Live name already in the scheme and repeated name among those arriving get stable suffix; the first gets a clean name.
    assert.equal(byId['rm-catalog'].name, 'humidity');
    assert.match(byId['rm-a'].name, /^humidity_[0-9a-f]{6}$/);
    assert.equal(byId['rm-b'].name, 'previsao_de_vazao');
    assert.match(byId['rm-c'].name, /^previsao_de_vazao_[0-9a-f]{6}$/);
    assert.equal(byId['rm-d'].name, 'old_one');
    assert.equal(byId['rm-d'].trashed, true);
    assert.equal(byId['rm-e'].name, 'model');
    assert.equal(byId['rm-a'].revision, 2);
    assert.equal(byId['rm-a'].namespace_generation, generation);
    assert.equal(byId['rm-a'].updated_at.toISOString(), '2026-10-01T00:00:00.000Z');
    assert.deepEqual([byId['rm-b'].description, byId['rm-b'].tags], ['kept', [{ key: 'team', value: 'water' }]]);
    // ws2 did not have the standard scheme: it is born with the first model owner, and the model points to its generation.
    const ws2 = (await q(`SELECT owner_subject_id,namespace_generation::text AS g FROM dados.schemas WHERE tenant_id='up' AND workspace_id='ws2' AND catalog_name='workspace' AND schema_name='default'`)).rows[0];
    assert.equal(ws2.owner_subject_id, 'ana');
    assert.equal(byId['rm-e'].namespace_generation, ws2.g);
    assert.equal((await q(`SELECT count(*)::int AS n FROM dados.catalogs WHERE tenant_id='up' AND workspace_id='ws2' AND catalog_name='workspace'`)).rows[0].n, 1);
    // Versions and aliases remain linked to the same id.
    assert.equal((await q(`SELECT count(*)::int AS n FROM tess.registered_model_versions WHERE tenant_id='up' AND model_id='rm-b'`)).rows[0].n, 1);
    assert.equal((await q(`SELECT version_no FROM tess.registered_model_aliases WHERE tenant_id='up' AND model_id='rm-b'`)).rows[0].version_no, 1);
    // The old record no longer accepts new model.
    await assert.rejects(old('ws1', 'rm-new', 'again', '2026-10-06T00:00:00Z'), /registered_models_catalog_only/);
    assert.deepEqual((await migrate(db.adminUrl)).applied, []);
  } finally {
    await db.drop();
    assert.ok(resolve(dir).startsWith(resolve(tmpdir()))); rmSync(dir, { recursive: true, force: true });
  }
});
