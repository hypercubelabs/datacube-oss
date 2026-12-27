// Ancient installations: types of objects created before the creator's grants are unreadable for those who defined them (the administrative grant of object-type does not bring
// properties) and, until DAT-245, without writing on the properties that come from the table: the creator did not see, I didn't propose or approve an Action that changes them.
// Wheels on bootstrap: for each live type of each workspace, guarantees the explicit reading and writing of the v1 author with the properties of the current version
// (publishPolicy: immutable version + audit). Service account does not gain writing, as in the creation of the type.
// Impotent; repealed rule is never reopened.
import type { TenantSession } from '@datacube/db';
import { ensureOwnerTypeRead, ensureOwnerTypeWrite } from '@datacube/policy';

interface Row { workspace_id: string; type_id: string; created_by: string; subject_kind: 'human' | 'service' | null; properties: string[] }

export async function backfillOwnerTypeReads(session: TenantSession): Promise<string[]> {
  await session.query("SELECT pg_advisory_xact_lock(hashtext('datacube-owner-type-reads'))");
  const { rows } = await session.query<Row>(
    `SELECT f.workspace_id, f.type_id, f.created_by,
            (SELECT m.subject_kind FROM fundacao.memberships m WHERE m.tenant_id = f.tenant_id AND m.workspace_id = f.workspace_id AND m.subject_id = f.created_by LIMIT 1) AS subject_kind,
            ARRAY(SELECT p->'column'->>'name' FROM jsonb_array_elements(h.definition->'properties') p) AS properties
       FROM ontologia.object_type_versions f
       JOIN LATERAL (SELECT definition FROM ontologia.object_type_versions x WHERE x.tenant_id = f.tenant_id AND x.workspace_id = f.workspace_id AND x.type_id = f.type_id ORDER BY version_no DESC LIMIT 1) h ON true
      WHERE f.tenant_id = 'installation' AND f.version_no = 1
        AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = f.tenant_id AND l.workspace_id = f.workspace_id AND l.resource_kind = 'object-type' AND l.resource_id = f.type_id)
      ORDER BY f.workspace_id, f.type_id`);
  const changed: string[] = [];
  for (const row of rows) {
    const actor = { tenantId: 'installation', workspaceId: row.workspace_id, subjectId: 'system-installer', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    const input = { workspaceId: row.workspace_id, typeId: row.type_id, subject: { kind: row.subject_kind ?? 'human' as const, id: row.created_by }, properties: row.properties };
    const results = [await ensureOwnerTypeRead(session, { actor, requestId: 'installation-owner-type-read-backfill' }, input)];
    if (input.subject.kind !== 'service') results.push(await ensureOwnerTypeWrite(session, { actor, requestId: 'installation-owner-type-write-backfill' }, input));
    if (results.some(result => result === 'granted' || result === 'extended')) changed.push(row.type_id);
  }
  return changed;
}
