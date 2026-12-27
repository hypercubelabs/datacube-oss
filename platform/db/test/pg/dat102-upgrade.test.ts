// DAT-102: Upgrade of an installation with DAT-101 data does not lose tags, policies or functions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultMigrationsDir, migrate } from '../../src/index.ts';
import { createTestDb } from './helpers.ts';

test('DAT-101 upgrade -> DAT-102 preserves governed tags, policies and saved functions', async () => {
  const db = await createTestDb({ migrate: false });
  const dir = mkdtempSync(join(tmpdir(), 'dc-dat102-'));
  try {
    cpSync(defaultMigrationsDir, dir, { recursive: true });
    rmSync(join(dir, 'dados/0031_governance_abac.sql'));
    await migrate(db.adminUrl, { dir });
    const content = JSON.stringify({ language: 'sql', parameters: ['value'], returnType: 'string', expression: 'sha256(value)' });
    const digest = 'sha256:' + createHash('sha256').update(content, 'utf8').digest('hex');
    const manifest = { ref: { tenantId: 't1', workspaceId: 'ws1', kind: 'artifact', id: 'Hash-Secret', version: 'v1' }, kind: 'function', semver: '1.0.0', state: 'published', digest };
    await db.admin.query("INSERT INTO fundacao.artifacts(tenant_id,workspace_id,artifact_id,version,kind,manifest,content) VALUES('t1','ws1','Hash-Secret','v1','function',$1,$2)", [manifest, content]);
    await db.admin.query("INSERT INTO dados.governed_tags(tenant_id,workspace_id,tag_key,definition,owner_subject_id,owner_kind,revision) VALUES('t1','metastore','pii','{\"key\":\"pii\",\"allowedValues\":[\"email\"],\"assignTo\":[]}','ana','human',3)");
    await db.admin.query(`INSERT INTO dados.data_policies(tenant_id,workspace_id,policy_id,securable_kind,securable_id,name,definition,executable,created_by,revision)
      VALUES('t1','ws1','p1','catalog','workspace','Mascara',$1,'{}','ana',2)`, [{ name: 'Mascara', type: 'column_mask', securable: 'catalog:workspace', functionName: 'Hash-Secret', columns: ['secret'] }]);
    assert.deepEqual((await migrate(db.adminUrl)).applied, ['dados/0031_governance_abac.sql']);
    const tag = (await db.admin.query("SELECT revision,propagation,created_at FROM dados.governed_tags WHERE tag_key='pii'")).rows[0];
    assert.equal(tag.revision, 3); assert.equal(tag.propagation, false); assert.ok(tag.created_at);
    const fn = (await db.admin.query("SELECT catalog_name,schema_name,function_name,artifact_id,return_type,language FROM dados.function_names")).rows;
    assert.deepEqual(fn, [{ catalog_name: 'workspace', schema_name: 'default', function_name: 'hash_secret', artifact_id: 'Hash-Secret', return_type: 'string', language: 'sql' }]);
    const policy = (await db.admin.query("SELECT definition FROM dados.data_policies WHERE policy_id='p1'")).rows[0].definition;
    assert.equal(policy.functionName, 'workspace.default.hash_secret'); assert.deepEqual(policy.columns, ['secret']);
    for (const table of ['function_names', 'tag_automations', 'tag_automation_runs']) assert.equal((await db.admin.query('SELECT relforcerowsecurity FROM pg_class WHERE oid=$1::regclass', ['dados.' + table])).rows[0].relforcerowsecurity, true);
    // Nothing was erased from the original artifact.
    assert.equal((await db.admin.query("SELECT count(*)::int n FROM fundacao.artifacts WHERE kind='function'")).rows[0].n, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); await db.drop(); }
});
