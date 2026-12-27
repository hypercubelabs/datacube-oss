// Backup and restore plan registry (operacao.backups and operacao.restore_plans). The API has read-only access.
// The CLI writes records in finish.ts using the migration role. All reads go through withTenant for RLS isolation
// (ADR-20). Returned references use the principal's tenant and workspace scope.
import type { TenantSession } from '@datacube/db';
import type { Backup, RestorePlan } from '@datacube/contracts-ts';
import { parseManifest, toBackup, toRestorePlan } from './manifest.ts';

export interface Scope {
  tenantId: string;
  workspaceId: string;
}

interface BackupRow {
  state: Backup['state'];
  manifest_digest: string;
  manifest: unknown;
  retain_until: Date;
  legal_hold: boolean;
  created_at: Date;
}

/** Backup, or null if not present in this tenant. The saved manifest is re-validated in the read (adulted line does not exit). */
export async function getBackup(session: TenantSession, id: string, scope: Scope): Promise<Backup | null> {
  const { rows } = await session.query<BackupRow>(
    'SELECT state, manifest_digest, manifest, retain_until, legal_hold, created_at FROM operacao.backups WHERE tenant_id = $1 AND backup_id = $2',
    [session.tenantId, id],
  );
  const row = rows[0];
  if (!row) return null;
  return toBackup({ manifest: parseManifest(JSON.stringify(row.manifest)), manifestDigest: row.manifest_digest, state: row.state, retainUntil: row.retain_until, legalHold: row.legal_hold, createdAt: row.created_at }, scope);
}

interface PlanRow {
  plan_id: string;
  backup_id: string;
  target_installation_id: string;
  state: RestorePlan['state'];
  deletion_ledger: { sha256?: unknown };
  reapplied_deletion_ledger: boolean;
  reconciliation_report: { id?: unknown; digest?: unknown } | null;
  traffic_allowed: boolean;
}

export async function getRestorePlan(session: TenantSession, id: string, scope: Scope): Promise<RestorePlan | null> {
  const { rows } = await session.query<PlanRow>(
    `SELECT plan_id, backup_id, target_installation_id, state, deletion_ledger, reapplied_deletion_ledger, reconciliation_report, traffic_allowed
       FROM operacao.restore_plans WHERE tenant_id = $1 AND plan_id = $2`,
    [session.tenantId, id],
  );
  const row = rows[0];
  if (!row) return null;
  const sha256 = typeof row.deletion_ledger.sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.deletion_ledger.sha256) ? row.deletion_ledger.sha256 : null;
  const report = row.reconciliation_report;
  return toRestorePlan({
    planId: row.plan_id,
    backupId: row.backup_id,
    targetInstallationId: row.target_installation_id,
    state: row.state,
    deletionLedger: { sha256 },
    reappliedDeletionLedger: row.reapplied_deletion_ledger,
    reconciliationReport: report && typeof report.id === 'string' && typeof report.digest === 'string' ? { id: report.id, digest: report.digest } : null,
    trafficAllowed: row.traffic_allowed,
  }, scope);
}
