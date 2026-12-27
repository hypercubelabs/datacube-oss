// CAT-08 (DAT-248, 3c slice): Clean Room run exit tables in the tenant EXECUTOR. Names as in the reference doc output-tables: an output catalogue per room (`<sala>_output`)
// and a new schema per run (`run_<id>`). Only the executor reads (`read` policy in the dataset, plus USE CATALOG/USE SCHEMA); the room owner and others
// employees have no politics or see the list. This module concentrates what is common to those who publish (dispatcher), deletes (cancellation, deleted room, 30-day expiration) and
// lists: names, the identity of the system service and complete deletion, which revokes policies, deletes the tables and schema and confirms on database.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { Denied } from './outcome.ts';
import type { CatalogService } from './index.ts';

export const cleanRoomOutputService = 'system-clean-room';
export const maxOutputTables = 10;

/** Output catalogue of the room and run schema, with only lowercase letters, digits and `_` (the standard of the names of the Catalog). */
export function outputNamesOf(roomName: string, cleanRunId: string, uniqueRoomId?: string): { catalog: string; schema: string } {
  // With `uniqueRoomId` the catalog takes a section of the room id (`<sala>_<8 hex>_output`): used when the simple name is already another owner in the executable workspace.
  const base = roomName.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, uniqueRoomId ? 40 : 50);
  const stem = `${/^[a-z0-9]/.test(base) ? base : 'r' + base}${uniqueRoomId ? '_' + uniqueRoomId.replace(/-/g, '').slice(0, 8) : ''}`;
  return { catalog: `${stem}_output`, schema: `run_${cleanRunId.replace(/-/g, '')}` };
}

export const outputPolicyIds = {
  create: (cleanRunId: string) => `clean-room-output-create-${cleanRunId}`,
  catalog: (cleanRunId: string) => `clean-room-output-use-catalog-${cleanRunId}`,
  schema: (cleanRunId: string) => `clean-room-output-use-schema-${cleanRunId}`,
  read: (datasetId: string) => `clean-room-output-read-${datasetId}`,
  write: (datasetId: string) => `clean-room-output-write-${datasetId}`,
};

/** Identity of clean room system service in workspace: who creates, records and deletes the output tables, only with the rules published by this module. */
export function serviceIdentity(tenantId: string, workspaceId: string, now: Date): ResolvedIdentity {
  return {
    principal: { tenantId, workspaceId, subjectId: cleanRoomOutputService, subjectKind: 'service', groups: [], purpose: 'execution', sessionExpiresAt: new Date(now.getTime() + 3_600_000).toISOString() },
    delegate: null, token: { jti: null, sid: null, fingerprint: '0'.repeat(64), expiresAt: 0 },
  };
}

interface PolicyRow { subject_kind: 'human' | 'service' | 'group'; subject_id: string; resource_kind: string; resource_id: string | null; operations: string[]; allowed_columns: string[]; expires_at: Date | null }

/**
 * * Repeats the rule (publishes the expired version), in the executable's workspace. Rule that should exist and there is no LANCE (missing workspace or lost rule would leave reading alive without anyone
 * noticing); `optional` only for the creation rule, which wins alone in 10 minutes.
 */
export async function revokeRule(s: TenantSession, workspaceId: string, policyId: string, requestId: string, now: Date, optional = false): Promise<void> {
  const row = (await s.query<PolicyRow>('SELECT subject_kind,subject_id,resource_kind,resource_id,operations,allowed_columns,expires_at FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3', [s.tenantId, workspaceId, policyId])).rows[0];
  if (!row) {
    if (optional) return;
    throw new Error(`exit rule not found to revoke: ${policyId}`);
  }
  const actor = serviceIdentity(s.tenantId, workspaceId, now).principal;
  await publishPolicy(s, { actor, requestId }, {
    policyId, workspaceId, subject: { kind: row.subject_kind, id: row.subject_id }, resource: { kind: row.resource_kind, ...(row.resource_id ? { id: row.resource_id } : {}) },
    operations: row.operations, allowedColumns: row.allowed_columns, expiresAt: new Date(0),
  });
}

export interface CleanRoomOutputs {
  /** Deletes undelete output tables from run (clean_room_runs.run_id) in the executable session. Impotent. Returns how many tables you deleted. */
  purge(s: TenantSession, cleanRunId: string, requestId: string): Promise<number>;
  /** Tenant retention job: Mark the expired runs in `now`, delete the marked and pass the expired ones to expire (run_output_expired event). Return the expired runs. */
  expireDue(s: TenantSession, now: Date, requestId: string): Promise<string[]>;
}

/** Physical cleaning (Polaris and S3) of an deleted output table; the same TableCleaner contract of DROP TABLE. Both steps are idempotent. */
export interface OutputFileCleaner {
  dropTable(dataset: { tenantId: string; workspaceId: string; id: string }): Promise<void>;
  purgeFiles(dataset: { tenantId: string; workspaceId: string; id: string }): Promise<number>;
}

export function createCleanRoomOutputs(options: { catalog: Pick<CatalogService, 'tombstoneAsset'>; /** Who has the storage (dispatcher). Without it (API) the Catalog is erased on time and the files stay for the retention job. */ cleaner?: OutputFileCleaner; now?: () => Date }): CleanRoomOutputs {
  const clock = options.now ?? (() => new Date());
  async function cleanFiles(s: TenantSession, cleanRunId: string, table: string, datasetId: string, workspaceId: string): Promise<void> {
    const dataset = { tenantId: s.tenantId, workspaceId, id: datasetId };
    await options.cleaner!.dropTable(dataset);
    await options.cleaner!.purgeFiles(dataset);
    await s.query('SELECT dados.clean_room_files_cleaned($1::uuid,$2)', [cleanRunId, table]);
  }
  async function purge(s: TenantSession, cleanRunId: string, requestId: string): Promise<number> {
    const rows = (await s.query<{ table_name: string; dataset_id: string; catalog_name: string; schema_name: string; workspace_id: string }>(
      'SELECT table_name,dataset_id,catalog_name,schema_name,workspace_id FROM dados.clean_room_run_outputs WHERE run_id=$1 AND purged_at IS NULL ORDER BY table_name', [cleanRunId])).rows;
    const now = clock();
    for (const row of rows) {
      const identity = serviceIdentity(s.tenantId, row.workspace_id, now);
      // The asset leaves before the rules (the exclusion requires the `delete` rule of the service); then the rules are revoked and the name is left from the Catalog.
      const outcome = await options.catalog.tombstoneAsset(s, identity, row.dataset_id, 'retention', { requestId });
      if (outcome instanceof Denied && outcome.refusal.status !== 404) throw new Error('could not delete output table');
      await revokeRule(s, row.workspace_id, outputPolicyIds.read(row.dataset_id), requestId, now);
      await revokeRule(s, row.workspace_id, outputPolicyIds.write(row.dataset_id), requestId, now);
      await s.query('DELETE FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, row.workspace_id, row.dataset_id]);
      await s.query('SELECT dados.clean_room_output_purged($1::uuid,$2)', [cleanRunId, row.table_name]);
      // tombstoneAsset only marks the asset as deleted: Parquet files and Polaris table exit here (dispatcher) or in the next job cycle (API). Failed undoes everything and the next cycle repeats.
      if (options.cleaner) await cleanFiles(s, cleanRunId, row.table_name, row.dataset_id, row.workspace_id);
    }
    for (const schema of new Map(rows.map(r => [`${r.workspace_id}\n${r.catalog_name}\n${r.schema_name}`, r])).values()) {
      if ((await s.query('SELECT 1 FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 LIMIT 1', [s.tenantId, schema.workspace_id, schema.catalog_name, schema.schema_name])).rowCount) continue;
      await s.query('DELETE FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4', [s.tenantId, schema.workspace_id, schema.catalog_name, schema.schema_name]);
      await revokeRule(s, schema.workspace_id, outputPolicyIds.schema(cleanRunId), requestId, now);
      await revokeRule(s, schema.workspace_id, outputPolicyIds.catalog(cleanRunId), requestId, now);
      await revokeRule(s, schema.workspace_id, outputPolicyIds.create(cleanRunId), requestId, now, true);
      // The `<sala>_output` catalogue is ours (the publication only uses it if it is new or from the same room): without schema, it also leaves.
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`clean-room-output-ns\n${s.tenantId}\n${schema.workspace_id}\n${schema.catalog_name}`]);
      if (!(await s.query('SELECT 1 FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 LIMIT 1', [s.tenantId, schema.workspace_id, schema.catalog_name])).rowCount) {
        await s.query('DELETE FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, schema.workspace_id, schema.catalog_name]);
      }
    }
    return rows.length;
  }
  return {
    purge,
    async expireDue(s, now, requestId) {
      if (options.cleaner) {
        // Table files that the API has already deleted from the Catalog (or from a cycle that fell in the middle).
        for (const f of (await s.query<{ run_id: string; table_name: string; dataset_id: string; workspace_id: string }>('SELECT run_id,table_name,dataset_id,workspace_id FROM dados.clean_room_files_pending()')).rows) await cleanFiles(s, f.run_id, f.table_name, f.dataset_id, f.workspace_id);
      }
      const due = (await s.query<{ run_id: string }>('SELECT run_id FROM dados.clean_room_mark_expired($1::timestamptz)', [now])).rows.map(r => r.run_id);
      const pending = (await s.query<{ run_id: string }>('SELECT run_id FROM dados.clean_room_purge_pending()')).rows.map(r => r.run_id);
      for (const id of new Set([...due, ...pending])) await purge(s, id, requestId);
      const expired: string[] = [];
      for (const id of due) if ((await s.query<{ ok: boolean }>('SELECT dados.clean_room_expire_run($1::uuid,$2::timestamptz) AS ok', [id, now])).rows[0]!.ok) expired.push(id);
      return expired;
    },
  };
}
