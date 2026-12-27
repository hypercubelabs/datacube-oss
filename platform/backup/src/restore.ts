// PostgreSQL restore steps (DAT-35, A07). Verify the restored database against the manifest, reapply the deletion
// ledger and save the plan. The migration role is a superuser that bypasses RLS and can see all tenants.
// Specify tenant and workspace explicitly in each statement, just as the catalog does.
import type pg from 'pg';
import { digest } from '@datacube/contracts-ts';
import { LedgerError } from './ledger.ts';
import type { LedgerEntry } from './ledger.ts';
import type { DatasetKey, LogicalDataset, Reverted } from './reconcile.ts';
import type { BackupManifest } from './manifest.ts';
import type { GatePending } from './gate.ts';
import { snapshotsSql } from './snapshots-sql.ts';

// The SQL of the abstract lives in a file without imports (snapshots-sql.ts): the distribution test reads it without the dependencies of the platform.
export { snapshotsSql };

export type Queryable = Pick<pg.Client, 'query'>;

export async function snapshotSummary(db: Queryable): Promise<{ count: number; digest: string }> {
  const { rows } = await db.query<{ n: number; digest: string }>(snapshotsSql);
  return { count: rows[0]!.n, digest: `sha256:${rows[0]!.digest}` };
}

export async function liveDatasets(db: Queryable): Promise<LogicalDataset[]> {
  const { rows } = await db.query<{ tenant_id: string; workspace_id: string; dataset_id: string; snapshot_id: string }>(
    `SELECT DISTINCT ON (d.tenant_id, d.workspace_id, d.dataset_id) d.tenant_id, d.workspace_id, d.dataset_id, d.snapshot_id
       FROM dados.datasets d
      WHERE NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = d.tenant_id AND l.workspace_id = d.workspace_id AND l.resource_kind = 'dataset' AND l.resource_id = d.dataset_id)
      ORDER BY d.tenant_id, d.workspace_id, d.dataset_id, d.version_no DESC`,
  );
  return rows.map(row => ({ tenantId: row.tenant_id, workspaceId: row.workspace_id, id: row.dataset_id, snapshotId: row.snapshot_id }));
}

export async function deletedDatasets(db: Queryable): Promise<DatasetKey[]> {
  const { rows } = await db.query<{ tenant_id: string; workspace_id: string; resource_id: string }>(
    "SELECT tenant_id, workspace_id, resource_id FROM fundacao.deletion_ledger WHERE resource_kind = 'dataset' ORDER BY checkpoint",
  );
  return rows.map(row => ({ tenantId: row.tenant_id, workspaceId: row.workspace_id, id: row.resource_id }));
}

/** Known installation tenants (who have members, assets or deletions): each receives the backup and plan records. */
export async function knownTenants(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ tenant_id: string }>(
    'SELECT tenant_id FROM fundacao.memberships UNION SELECT tenant_id FROM fundacao.deletion_ledger UNION SELECT tenant_id FROM fundacao.assets ORDER BY 1',
  );
  return rows.map(row => row.tenant_id);
}

export interface ReapplyResult {
  /** Ledger entries that the restored database did not yet have (the after-re backup deletions). */
  inserted: number;
  /** Assets marked as excluded now. */
  tombstoned: number;
  searchRemoved: number;
  resultsRemoved: number;
  /** Deleted outbox events (marked as delivered) for replay not to redeliver the deleted. */
  eventsSuppressed: number;
  /** Objects of ontology taken to tombstone because the dataset of origin, type or object itself is in the ledger (DAT-41). */
  objectsTombstoned: number;
}

/**
 * Reapply the export ledger to the restored database in a transaction only: (1) record the missing entries, with the same checkpoint
 * and id (an entry that already exists must be equal, otherwise history has diverged); (2) Remakes the effects of all
 * entries, in an identical way: tombstone of the asset, output of the search index, dataset results and pending outbox events. None of this
 * depends on the item having existed in the backup: the effect on what does not exist is none.
 */
export async function reapplyLedger(db: Queryable, entries: LedgerEntry[]): Promise<ReapplyResult> {
  const result: ReapplyResult = { inserted: 0, tombstoned: 0, searchRemoved: 0, resultsRemoved: 0, eventsSuppressed: 0, objectsTombstoned: 0 };
  // Dump from before the ontology schema: there is no object to take the tombstone, and refer to table that does not exist would overturn the entire ledger transaction.
  const ontologyPresent = (await db.query<{ present: boolean }>("SELECT to_regclass('ontologia.objects') IS NOT NULL AS present")).rows[0]!.present;
  await db.query('BEGIN');
  try {
    for (const entry of entries) {
      const inserted = await db.query(
        `INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, ledger_id, checkpoint, resource_kind, resource_id, reason, deletion_request_id, recorded_at)
         OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
        [entry.tenantId, entry.workspaceId, entry.ledgerId, entry.checkpoint, entry.resourceKind, entry.resourceId, entry.reason, entry.deletionRequestId, entry.recordedAt],
      );
      if ((inserted.rowCount ?? 0) > 0) result.inserted += 1;
      else {
        const { rows } = await db.query<{ ledger_id: string; checkpoint: string }>(
          'SELECT ledger_id, checkpoint FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND workspace_id = $2 AND resource_kind = $3 AND resource_id = $4',
          [entry.tenantId, entry.workspaceId, entry.resourceKind, entry.resourceId],
        );
        const existing = rows[0];
        if (!existing || existing.ledger_id !== entry.ledgerId || Number(existing.checkpoint) !== entry.checkpoint) {
          throw new LedgerError('diverged', `ledger mismatch: the restored database already has a different entry for ${entry.resourceKind} ${entry.resourceId} (checkpoint ${existing?.checkpoint ?? 'other'})`);
        }
      }
      const where = [entry.tenantId, entry.workspaceId];
      result.tombstoned += (await db.query(
        'UPDATE fundacao.assets SET deleted_at = clock_timestamp(), updated_at = clock_timestamp(), revision = revision + 1 WHERE tenant_id = $1 AND workspace_id = $2 AND kind = $3 AND asset_id = $4 AND deleted_at IS NULL',
        [...where, entry.resourceKind, entry.resourceId],
      )).rowCount ?? 0;
      result.searchRemoved += (await db.query(
        'DELETE FROM fundacao.search_index WHERE tenant_id = $1 AND workspace_id = $2 AND resource_kind = $3 AND resource_id = $4',
        [...where, entry.resourceKind, entry.resourceId],
      )).rowCount ?? 0;
      if (entry.resourceKind === 'dataset') {
        result.resultsRemoved += (await db.query('DELETE FROM dados.results WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3', [...where, entry.resourceId])).rowCount ?? 0;
      }
      // Ontology (DAT-41): The object is derived from the dataset. Delete the source dataset, type or object itself takes the objects to tombstone, tira-os
      // from the search index and leaves their relationships as historical; restored dump may have them as living.
      const ontologyColumn = entry.resourceKind === 'dataset' ? 'source_dataset_id' : entry.resourceKind === 'object-type' ? 'type_id' : entry.resourceKind === 'object' ? 'object_id' : null;
      if (ontologyColumn !== null && ontologyPresent) {
        const gone = await db.query<{ object_id: string }>(
          `UPDATE ontologia.objects SET lifecycle = 'tombstone', revision = revision + 1, updated_at = clock_timestamp()
            WHERE tenant_id = $1 AND workspace_id = $2 AND ${ontologyColumn} = $3 AND lifecycle <> 'tombstone' RETURNING object_id`,
          [...where, entry.resourceId],
        );
        const ids = gone.rows.map(row => row.object_id);
        result.objectsTombstoned += ids.length;
        if (ids.length > 0) {
          result.searchRemoved += (await db.query("DELETE FROM fundacao.search_index WHERE tenant_id = $1 AND workspace_id = $2 AND resource_kind = 'object' AND resource_id = ANY($3::text[])", [...where, ids])).rowCount ?? 0;
          await db.query('UPDATE ontologia.relations SET tombstone = true, revision = revision + 1, updated_at = clock_timestamp() WHERE tenant_id = $1 AND workspace_id = $2 AND NOT tombstone AND (source_object_id = ANY($3::text[]) OR target_object_id = ANY($3::text[]))', [...where, ids]);
        }
      }
      result.eventsSuppressed += (await db.query(
        `UPDATE fundacao.outbox SET delivered_at = clock_timestamp()
          WHERE tenant_id = $1 AND workspace_id = $2 AND delivered_at IS NULL AND (aggregate_id = $3 OR payload #>> '{resource,id}' = $3)`,
        [...where, entry.resourceId],
      )).rowCount ?? 0;
    }
    // Checkpoint sequence continues of the highest value: the next deletion does not collide or go back.
    const max = entries.reduce((highest, entry) => Math.max(highest, entry.checkpoint), 0);
    if (max > 0) await db.query("SELECT setval(pg_get_serial_sequence('fundacao.deletion_ledger', 'checkpoint'), greatest($1::bigint, (SELECT coalesce(max(checkpoint), 0) FROM fundacao.deletion_ledger)))", [max]);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
  return result;
}

// --- backup restoration plan and record (recorded by tool; API only reads) ---

export interface PlanWrite {
  planId: string;
  backupId: string;
  targetInstallationId: string;
  state: 'planned' | 'approved' | 'restoring' | 'reconciling' | 'verified' | 'failed';
  /** The plan ledger: checkpoint (internal) and hash (what the contract exposes). */
  ledger: { checkpoint: number; sha256: string; exportedAt?: string; mode?: 'fresh' | 'stale' };
  reapplied: boolean;
  report: { id: string; digest: string; blocking: number; findings: number } | null;
  trafficAllowed: boolean;
  pending: GatePending[];
}

/** Saves (or updates) the plan for each tenant. The database refuses `trafficAllowed` without reapplied ledger and recorded report. */
export async function savePlan(db: Queryable, tenants: string[], plan: PlanWrite): Promise<void> {
  const pending = plan.pending.map(item => ({ field: item.field, reason: item.reason }));
  for (const tenant of tenants) {
    await db.query(
      `INSERT INTO operacao.restore_plans (tenant_id, plan_id, backup_id, target_installation_id, state, deletion_ledger, reapplied_deletion_ledger, reconciliation_report, traffic_allowed, pending)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10::jsonb)
       ON CONFLICT (tenant_id, plan_id) DO UPDATE
         SET state = EXCLUDED.state, deletion_ledger = EXCLUDED.deletion_ledger, reapplied_deletion_ledger = EXCLUDED.reapplied_deletion_ledger,
             reconciliation_report = EXCLUDED.reconciliation_report, traffic_allowed = EXCLUDED.traffic_allowed, pending = EXCLUDED.pending,
             revision = operacao.restore_plans.revision + 1, updated_at = clock_timestamp()`,
      [tenant, plan.planId, plan.backupId, plan.targetInstallationId, plan.state, JSON.stringify({ checkpoint: plan.ledger.checkpoint, sha256: plan.ledger.sha256, ...(plan.ledger.exportedAt === undefined ? {} : { exportedAt: plan.ledger.exportedAt }), ...(plan.ledger.mode === undefined ? {} : { mode: plan.ledger.mode }) }), plan.reapplied, plan.report === null ? null : JSON.stringify(plan.report), plan.trafficAllowed, JSON.stringify(pending)],
    );
  }
}

/** The source backup is also registered in the restored installation (dump was taken before the record existed). */
export async function saveBackup(db: Queryable, tenants: string[], manifest: BackupManifest, manifestDigest: string, manifestJson: unknown): Promise<void> {
  for (const tenant of tenants) {
    await db.query(
      `INSERT INTO operacao.backups (tenant_id, backup_id, installation_id, state, manifest_digest, manifest, retain_until, created_at)
       VALUES ($1, $2, $3, 'verified', $4, $5::jsonb, $6, $7) ON CONFLICT DO NOTHING`,
      [tenant, manifest.backupId, manifest.installation.id, manifestDigest, JSON.stringify(manifestJson), manifest.retention.retainUntil, manifest.createdAt],
    );
  }
}

/**
 * An orphaned commit audit line that reconciliation has undone (physical `main` has returned to logical snapshot), in the dataset tenant and workspace. The
 * summary (undone snapshot, attempt and snapshot that it returned to) is in the payload digest; The reconciliation report has the detail.
 */
export async function auditReverted(db: Queryable, planId: string, reverted: Reverted[]): Promise<number> {
  let written = 0;
  for (const item of reverted) {
    const { rowCount } = await db.query(
      `INSERT INTO fundacao.audit (tenant_id, workspace_id, subject_id, operation, resource_kind, resource_id, decision, policy_version, request_id, payload_digest)
       VALUES ($1, $2, 'system-restore', 'operacao.restore.revert-snapshot', 'dataset', $3, 'allowed', 'none', $4, $5)`,
      [item.tenantId, item.workspaceId, item.datasetId, planId, digest({ snapshotId: item.snapshotId, runId: item.runId, attemptId: item.attemptId, restoredSnapshotId: item.restoredSnapshotId })],
    );
    written += rowCount ?? 0;
  }
  return written;
}

/** An audit line by known tenant and workspace (with members, assets or deletions): restoration and what it has re-applied stay on the trail of the new installation. */
export async function auditRestore(db: Queryable, planId: string, summary: unknown): Promise<number> {
  const payloadDigest = digest(summary);
  const { rowCount } = await db.query(
    `INSERT INTO fundacao.audit (tenant_id, workspace_id, subject_id, operation, resource_kind, resource_id, decision, policy_version, request_id, payload_digest)
     SELECT scope.tenant_id, scope.workspace_id, 'system-restore', 'operacao.restore.verify', 'restore-plan', $1::text, 'allowed', 'none', $1::text, $2::text
       FROM (SELECT tenant_id, workspace_id FROM fundacao.memberships UNION SELECT tenant_id, workspace_id FROM fundacao.assets UNION SELECT tenant_id, workspace_id FROM fundacao.deletion_ledger) scope`,
    [planId, payloadDigest],
  );
  return rowCount ?? 0;
}
