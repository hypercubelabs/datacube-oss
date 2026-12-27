// Old installations: datasets created by ingestion before the owner's reading grant (ADR-26) are unreadable for those who created them.
// Wheels on the bootstrap of each `datacube up`: for each dataset published by upload, ensures explicit owner grant with the columns of the current version
// (publishPolicy: immutable version + audit). Impotent; repealed rule is never reopened; Without posting it, it's not doing anything.
import type { TenantSession } from '@datacube/db';
import { ensureOwnerRead } from '@datacube/policy';

interface Row { dataset_id: string; owner_subject_id: string; subject_kind: 'human' | 'service' | 'group' | null; columns: string[] }

export async function backfillOwnerReads(session: TenantSession): Promise<string[]> {
  await session.query("SELECT pg_advisory_xact_lock(hashtext('datacube-owner-reads'))");
  const { rows } = await session.query<Row>(
    `SELECT a.asset_id AS dataset_id, a.owner_subject_id,
            coalesce(a.owner_kind,(SELECT m.subject_kind FROM fundacao.memberships m WHERE m.tenant_id = a.tenant_id AND m.workspace_id = a.workspace_id AND m.subject_id = a.owner_subject_id LIMIT 1)) AS subject_kind,
            ARRAY(SELECT c->>'name' FROM jsonb_array_elements(h.schema_def->'columns') c) AS columns
       FROM fundacao.assets a
       JOIN LATERAL (SELECT schema_def FROM dados.datasets d WHERE d.tenant_id = a.tenant_id AND d.workspace_id = a.workspace_id AND d.dataset_id = a.asset_id ORDER BY version_no DESC LIMIT 1) h ON true
      WHERE a.tenant_id = 'installation' AND a.workspace_id = 'default' AND a.kind = 'dataset'
        AND EXISTS (SELECT 1 FROM dados.imports i WHERE i.tenant_id = a.tenant_id AND i.workspace_id = a.workspace_id AND i.state = 'published' AND coalesce(i.target_dataset_id, i.dataset_id) = a.asset_id)`);
  const actor = { tenantId: 'installation', workspaceId: 'default', subjectId: 'system-installer', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  const changed: string[] = [];
  for (const row of rows) {
    const result = await ensureOwnerRead(session, { actor, requestId: 'installation-owner-read-backfill' }, { workspaceId: 'default', datasetId: row.dataset_id, subject: { kind: row.subject_kind ?? 'human', id: row.owner_subject_id }, columns: row.columns });
    if (result === 'granted' || result === 'extended') changed.push(row.dataset_id);
  }
  return changed;
}
