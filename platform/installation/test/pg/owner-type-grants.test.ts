// Old installation update (DAT-245): the creator of an existing type wins the missing writing in all workspaces. Requires DATACUBE_TEST_PG_ADMIN_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '@datacube/db';
import { ensureOwnerTypeRead, ensureOwnerTypeWrite, ownerTypeWritePolicyId, publishPolicy } from '@datacube/policy';
import { createTestDb } from '../../../db/test/pg/helpers.ts';
import { backfillOwnerTypeReads } from '../../src/owner-type-reads.ts';

const T = 'installation';

test('update completes the type creator\'s writing, preserves repealed rule and ignores deleted type and service account', async () => {
  const testDb = await createTestDb();
  const db = createDatabase({ connectionString: testDb.adminUrl, max: 1 });
  try {
    const property = (name: string, owner: string) => ({ column: { name, type: 'string', nullable: true }, owner, derivation: null });
    const definition = JSON.stringify({ properties: [property('id', 'source'), property('status', 'source'), property('note', 'operational')] });
    const seed = (workspace: string, type: string, creator: string) => testDb.admin.query(
      `INSERT INTO ontologia.object_type_versions (tenant_id, workspace_id, type_id, version_no, definition, definition_digest, source_dataset_id, source_snapshot, source_snapshots, strategy, policy_version, created_by, created_at)
       VALUES ($1, $2, $3, 1, $4, $5, 'ds', '{}', '[]', 'materialized', 'p1', $6, now())`, [T, workspace, type, definition, 'sha256:' + 'a'.repeat(64), creator]);
    for (const [workspace, type, creator] of [['default', 'antigo', 'ana'], ['outro', 'antigo', 'bia'], ['default', 'revogado', 'ana'], ['default', 'excluido', 'ana'], ['default', 'servico', 'svc-carga']] as const) await seed(workspace, type, creator);
    await testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, 'default', 'object-type', 'excluido', 'user_request')", [T]);
    await testDb.admin.query("INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind, groups) VALUES ($1, 'default', 'svc-carga', 'service', '{}')", [T]);
    const actor = { tenantId: T, workspaceId: 'default', subjectId: 'system-installer', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    const context = { actor, requestId: 'seed' };
    const subject = { kind: 'human' as const, id: 'ana' };
    await db.withTenant(T, async s => {
      // Status of before: full reading and written only on operational property.
      await ensureOwnerTypeRead(s, context, { workspaceId: 'default', typeId: 'antigo', subject, properties: ['id', 'status', 'note'] });
      await ensureOwnerTypeWrite(s, context, { workspaceId: 'default', typeId: 'antigo', subject, properties: ['note'] });
      await publishPolicy(s, context, { policyId: ownerTypeWritePolicyId('revogado'), workspaceId: 'default', subject, resource: { kind: 'object-type', id: 'revogado' }, operations: ['write'], allowedColumns: ['note'], expiresAt: new Date(Date.now() - 1000) });
    });
    assert.deepEqual(await db.withTenant(T, backfillOwnerTypeReads), ['antigo', 'revogado', 'servico', 'antigo']);
    const writes = (await testDb.admin.query("SELECT workspace_id, resource_id, subject_id, allowed_columns FROM fundacao.effective_policies WHERE tenant_id = $1 AND policy_id LIKE 'owner-write-type-%' ORDER BY workspace_id, resource_id", [T])).rows;
    assert.deepEqual(writes, [
      { workspace_id: 'default', resource_id: 'antigo', subject_id: 'ana', allowed_columns: ['id', 'note', 'status'] },
      { workspace_id: 'default', resource_id: 'revogado', subject_id: 'ana', allowed_columns: ['note'] },
      { workspace_id: 'outro', resource_id: 'antigo', subject_id: 'bia', allowed_columns: ['id', 'note', 'status'] },
    ]);
    // Repeat update does not publish anything.
    assert.deepEqual(await db.withTenant(T, backfillOwnerTypeReads), []);
  } finally {
    await db.close();
    await testDb.drop();
  }
});
