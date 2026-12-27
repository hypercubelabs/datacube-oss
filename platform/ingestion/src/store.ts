// Read and write dados.connectors and dados.imports using the session tenant (FORCE RLS). Pass the workspace to every SQL statement.
import type { TenantSession } from '@datacube/db';
import type { ConnectorRow, ImportRow, StoredReport } from './model.ts';

export const connectorColumns = 'connector_id, name, adapter, dataset_id, schema_version, classification, spec, revision, owner_subject_id, created_at, updated_at, archived_at, archived_by';
export const importColumns = `import_id, connector_id, dataset_id, file_name, file_size, file_format, file_sha256, staged_key, subject_id, principal, config, state, reason, decision, decided_by,
  duplicate_of, validate_run_id, publish_run_id, target_dataset_id, report, accepted_digest, applied, snapshot, dataset_version, lineage_id, schema_version, publish_attempts, batch_id, source_key, source_etag, revision, created_at, updated_at`;

export async function loadConnector(session: TenantSession, workspaceId: string, connectorId: string, lock = false): Promise<ConnectorRow | null> {
  const { rows } = await session.query<ConnectorRow>(
    `SELECT ${connectorColumns} FROM dados.connectors WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspaceId, connectorId]);
  return rows[0] ?? null;
}

export async function loadImport(session: TenantSession, workspaceId: string, importId: string, lock = false): Promise<ImportRow | null> {
  const { rows } = await session.query<ImportRow>(
    `SELECT ${importColumns} FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND import_id = $3${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspaceId, importId]);
  return rows[0] ?? null;
}

/** The sending that has this execution as validation or as load (intake only treats what it created). */
export async function importOfRun(session: TenantSession, workspaceId: string, runId: string, lock = false): Promise<{ row: ImportRow; role: 'validate' | 'load' } | null> {
  const { rows } = await session.query<ImportRow>(
    `SELECT ${importColumns} FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND (validate_run_id = $3 OR publish_run_id = $3)${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspaceId, runId]);
  const row = rows[0];
  if (!row) return null;
  return { row, role: row.validate_run_id === runId ? 'validate' : 'load' };
}

export interface ImportInsert {
  importId: string;
  connectorId: string;
  datasetId: string;
  fileName: string;
  fileSize: number;
  fileFormat: ImportRow['file_format'];
  fileSha256: string;
  stagedKey: string | null;
  subjectId: string;
  principal: ImportRow['principal'];
  config: ImportRow['config'];
  state: ImportRow['state'];
  duplicateOf: string | null;
  validateRunId: string | null;
  schemaVersion: string;
  now: Date;
  batchId?: string | null;
  sourceKey?: string | null;
  sourceEtag?: string | null;
}

export async function insertImport(session: TenantSession, workspaceId: string, input: ImportInsert): Promise<ImportRow> {
  const { rows } = await session.query<ImportRow>(
    `INSERT INTO dados.imports (tenant_id, workspace_id, import_id, connector_id, dataset_id, file_name, file_size, file_format, file_sha256, staged_key, subject_id, principal, config, state,
        duplicate_of, validate_run_id, schema_version, created_at, updated_at, batch_id, source_key, source_etag)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15, $16, $17, $18, $18, $19, $20, $21) RETURNING ${importColumns}`,
    [session.tenantId, workspaceId, input.importId, input.connectorId, input.datasetId, input.fileName, input.fileSize, input.fileFormat, input.fileSha256, input.stagedKey, input.subjectId,
      JSON.stringify(input.principal), JSON.stringify(input.config), input.state, input.duplicateOf, input.validateRunId, input.schemaVersion, input.now, input.batchId ?? null, input.sourceKey ?? null, input.sourceEtag ?? null]);
  return rows[0]!;
}

/** Columns that the application can change in one upload (the other the database refuses). */
export interface ImportPatch {
  state?: ImportRow['state'];
  reason?: ImportRow['reason'];
  decision?: ImportRow['decision'];
  decidedBy?: string | null;
  principal?: ImportRow['principal'];
  validateRunId?: string | null;
  publishRunId?: string | null;
  targetDatasetId?: string | null;
  report?: StoredReport | null;
  acceptedDigest?: string | null;
  applied?: boolean;
  snapshot?: ImportRow['snapshot'];
  datasetVersion?: string | null;
  lineageId?: string | null;
  schemaVersion?: string | null;
  publishAttempts?: number;
}

const patchColumns: Record<keyof ImportPatch, { column: string; json?: boolean }> = {
  state: { column: 'state' }, reason: { column: 'reason' }, decision: { column: 'decision' }, decidedBy: { column: 'decided_by' }, principal: { column: 'principal', json: true }, validateRunId: { column: 'validate_run_id' },
  publishRunId: { column: 'publish_run_id' }, targetDatasetId: { column: 'target_dataset_id' }, report: { column: 'report', json: true }, acceptedDigest: { column: 'accepted_digest' },
  applied: { column: 'applied' }, snapshot: { column: 'snapshot', json: true }, datasetVersion: { column: 'dataset_version' }, lineageId: { column: 'lineage_id' }, schemaVersion: { column: 'schema_version' }, publishAttempts: { column: 'publish_attempts' },
};

/** Change the upload and up revision. Call with locked line (loadImport with lock). */
export async function patchImport(session: TenantSession, workspaceId: string, importId: string, patch: ImportPatch, now: Date): Promise<ImportRow> {
  const sets: string[] = [];
  const values: unknown[] = [session.tenantId, workspaceId, importId, now];
  for (const key of Object.keys(patch) as Array<keyof ImportPatch>) {
    const value = patch[key];
    if (value === undefined) continue;
    const { column, json } = patchColumns[key];
    values.push(json && value !== null ? JSON.stringify(value) : value);
    sets.push(`${column} = $${values.length}${json ? '::jsonb' : ''}`);
  }
  const { rows } = await session.query<ImportRow>(
    `UPDATE dados.imports SET ${sets.length ? `${sets.join(', ')}, ` : ''}revision = revision + 1, updated_at = $4
      WHERE tenant_id = $1 AND workspace_id = $2 AND import_id = $3 RETURNING ${importColumns}`, values);
  return rows[0]!;
}

/** Serializes new admissions and lifecycle without inverting existing import locks. */
export async function lockConnectorAdmission(s:TenantSession,ws:string,id:string){await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`ingestion-connector\n${s.tenantId}\n${ws}\n${id}`]);}
