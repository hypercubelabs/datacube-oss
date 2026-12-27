// The path of a shipment: validate (dead end execution), receive the report, decide to change schema, load (execution with an output, along the path of DAT-36)
// and settle the result. Nothing here publishes on its own: the one who publishes is the commit of run (staging, schema conferred, CAS, receipt and lineage).
//
//   validating --report--> rejected |
//   drift_pending | ready. drift_pending
//   --decision--> discarded | ready. ready --load
//   submitted--> publishing --run finished
//
// `ready` is the "validated and waiting for the time": a dataset receives one publication at a time (two loads with the same base would fight for compare-and-swap and one of them
// would fail for nothing), so the load only leaves when no other shipment is publishing in the same destination.
import { NO_POLICY, record } from '@datacube/audit';
import { Denied } from '@datacube/catalog';
import { canonical } from '@datacube/contracts-ts';
import type { Budget, ExecutionRequest, LogicalSchema, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { ensureOwnerRead } from '@datacube/policy';
import type { ResolvedIdentity } from '@datacube/identity';
import { selectRun, terminalRunStates } from '@datacube/runs';
import type { Outcome, RunState, SubmitResult } from '@datacube/runs';
import { ensureDefinition } from './definitions.ts';
import { objectBudget, workerConfig } from './model.ts';
import type { FullFileParams, ImportReason, ImportRow, StoredReport } from './model.ts';
import { executionIdentity } from './runtime.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { loadConnector, loadImport, patchImport, importColumns } from './store.ts';

const str = (value: string): TypedValue => ({ type: 'string', value });

function budgetFor(rt: Runtime, parameters: Record<string, TypedValue>, limits = rt.limits.budget): Budget {
  const { cpuMillis, memoryBytes, timeoutSeconds, outputBytes } = limits;
  return { cpuMillis, memoryBytes, timeoutSeconds, inputBytes: Math.max(4096, Buffer.byteLength(canonical(parameters)) + 1024), outputBytes, egressHosts: [], maxCalls: 0 };
}

async function batchReleased(session: TenantSession, workspaceId: string, batchId: string): Promise<boolean> {
  const { rows } = await session.query<{ released: boolean }>('SELECT released FROM dados.object_storage_ingestions WHERE tenant_id = $1 AND workspace_id = $2 AND ingestion_id = $3', [session.tenantId, workspaceId, batchId]);
  return rows[0]?.released === true;
}

const isTerminalRun = (state: string): boolean => (terminalRunStates as ReadonlySet<string>).has(state);

/** Passing failure of admission (full line, dependency out of the air): sending waits and tries again; the others are definitive. */
const transient = (outcome: Extract<Outcome<unknown>, { ok: false }>): boolean => outcome.refusal.status === 429 || outcome.refusal.status === 503;

// ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** Submit the validation execution (no output). Returns the admission result without launching: caller decides what to do with the refusal. */
export async function submitValidate(
  rt: Runtime, session: TenantSession, identity: ResolvedIdentity, input: { importId: string; params: FullFileParams; dedupeKeys: string[]; sha256: string; objectSize?: number }, context: IngestionContext,
): Promise<Outcome<SubmitResult>> {
  const workspaceId = identity.principal.workspaceId;
  // Object storage read file (DAT-147): budget proportional to size, same in validation and load.
  const limits = input.objectSize !== undefined ? objectBudget(rt.limits, input.objectSize) : rt.limits.budget;
  const parameters: Record<string, TypedValue> = { config: str(JSON.stringify(workerConfig(input.params, input.dedupeKeys, rt.limits, limits.outputBytes))) };
  // Parquet arrives at the sandbox already standardized by the adapter: the hash of the original file is not the bytes that the function reads.
  if (input.params.format !== 'parquet') parameters.file_sha256 = str(input.sha256);
  const definition = await ensureDefinition(session, identity.principal, context.requestId, { prefix: 'ingest-validate', entrypoint: 'validate' });
  const request: ExecutionRequest = { definition, runtime: rt.runtimeRef(session.tenantId, workspaceId), inputs: [], parameters, budget: budgetFor(rt, parameters, limits) };
  return rt.runs.submit(session, identity, request, { key: `ingest-validate-${input.importId}`, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}) });
}

/** Next status after a report checked out. */
export function nextStateOf(report: StoredReport): { state: 'rejected' | 'drift_pending' | 'ready'; reason: ImportReason | null } {
  if (report.fatal !== null) return { state: 'rejected', reason: report.fatal as ImportReason };
  if (report.rows.accepted === 0) return { state: 'rejected', reason: 'nenhuma_linha_valida' };
  if (report.drift !== null) return { state: 'drift_pending', reason: null };
  return { state: 'ready', reason: null };
}

/**
 * * Saves the report that the function returned (called by the dispatcher before the commit of the validation execution; repeat is harmless) and, if there is no change of schema,
 * already tries the load with the Main recorded on the upload. Return false if the execution is not a upload validation (nothing to do).
 */
export async function storeReport(rt: Runtime, session: TenantSession, workspaceId: string, runId: string, parse: (row: ImportRow) => StoredReport, context: IngestionContext): Promise<boolean> {
  const { rows } = await session.query<ImportRow>(`SELECT ${importColumns} FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND validate_run_id = $3 FOR UPDATE`, [session.tenantId, workspaceId, runId]);
  const row = rows[0];
  if (!row) return false;
  let report = parse(row);
  if (row.state !== 'validating') return true; // another attempt of the same execution has already kept the same report
  const connector = await loadConnector(session, workspaceId, row.connector_id);
  if (connector?.spec.publication === 'replace_snapshot' && report.fatal === null) {
    // A new connector cannot disguise drift by choosing the schema from the new file as configuration.
    // Compare also with the existing table; the decision remains explicit by normal drift flow.
    const current = (await session.query<{ schema_def: LogicalSchema }>(
      'SELECT schema_def FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1',
      [session.tenantId, workspaceId, row.dataset_id])).rows[0];
    if (current) {
      const changes = new Map((report.drift?.changes ?? []).map(change => [change.column, change]));
      const before = new Map(current.schema_def.columns.map(column => [column.name, column]));
      const after = new Map(report.columns.map(column => [column.name, column]));
      for (const [name, column] of before) {
        const candidate = after.get(name);
        if (!candidate || canonical(column) !== canonical(candidate)) changes.set(name, { column: name, kind: candidate ? 'tipo_alterado' : 'coluna_ausente', before: column.type, after: candidate?.type ?? null, compatible: false });
      }
      for (const [name, column] of after) if (!before.has(name)) changes.set(name, { column: name, kind: 'coluna_nova', before: null, after: column.type, compatible: column.nullable });
      report = { ...report, drift: changes.size ? { changes: [...changes.values()] } : null };
    }
  }
  const next = nextStateOf(report);
  const stored = await patchImport(session, workspaceId, row.import_id, {
    state: next.state, reason: next.reason, report, acceptedDigest: report.acceptedDigest,
    ...(next.state === 'ready' ? { targetDatasetId: row.dataset_id } : {}),
  }, rt.now());
  await record(session, {
    principal: row.principal, operation: 'ingestion.validated', resource: { kind: 'ingestion', id: row.import_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: context.requestId,
    payload: { state: next.state, reason: next.reason, rows: report.rows, drift: report.drift?.changes.length ?? 0 },
  });
  if (next.state === 'rejected') await discardStaged(rt, session, stored);
  // With the Main recorded on upload (the session may have won: in this case the load expects a reading of who can ingest).
  if (next.state === 'ready') await tryStartLoad(rt, session, stored, context);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Carga
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** Is another shipment already publishing in the same destination? (the ones that finished are seated before, so as not to block for nothing) */
async function targetBusy(rt: Runtime, session: TenantSession, workspaceId: string, row: ImportRow, target: string, context: IngestionContext): Promise<boolean> {
  const { rows } = await session.query<ImportRow>(
    `SELECT ${importColumns} FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND target_dataset_id = $3 AND state = 'publishing' AND import_id <> $4 ORDER BY created_at FOR UPDATE`,
    [session.tenantId, workspaceId, target, row.import_id]);
  for (const other of rows) if ((await settle(rt, session, null, other, context)).state === 'publishing') return true;
  return false;
}

/**
 * Submit a ready upload when its destination is available. Admission refusals do not throw. Temporary refusals
 * leave the upload ready, while permanent refusals fail it. Recheck the recorded principal's membership
 * and use that identity to submit the load, independently of who reads the receipt.
 * Revoked membership or denied dataset write or definition execution permissions are permanent failures.
 * Record the reason and remove the staged file.
 */
export async function tryStartLoad(rt: Runtime, session: TenantSession, row: ImportRow, context: IngestionContext): Promise<ImportRow> {
  const workspaceId = row.principal.workspaceId;
  if (row.state !== 'ready' || row.report === null || row.accepted_digest === null) return row;
  // Reading multiple files (DAT-147): no load starts before all files have been validated and have the same schema.
  if (row.batch_id !== null && !(await batchReleased(session, workspaceId, row.batch_id))) return row;
  const target = row.target_dataset_id ?? row.dataset_id;
  if (await targetBusy(rt, session, workspaceId, row, target, context)) return row;
  const fresh = await loadImport(session, workspaceId, row.import_id, true);
  if (!fresh || fresh.state !== 'ready') return fresh ?? row;
  const identity = await executionIdentity(session, fresh.principal, rt.now());
  if (identity === null) {
    const revoked = await patchImport(session, workspaceId, fresh.import_id, { state: 'failed', reason: 'politica_revogada' }, rt.now());
    await discardStaged(rt, session, revoked);
    return revoked;
  }
  const report = fresh.report!;
  const schemaVersion = fresh.schema_version ?? '1.0';
  // The deduplication key is the connector and never changes; the shipping configuration brings the rest exactly as it was worth in validation.
  const connector = await loadConnector(session, workspaceId, fresh.connector_id);
  const operation = connector?.spec.publication;
  const outputs = [{ dataset: target, schema: { columns: report.columns, schemaVersion }, ...(operation ? { operation } : {}) }];
  const limits = fresh.batch_id !== null ? objectBudget(rt.limits, Number(fresh.file_size)) : rt.limits.budget;
  const parameters: Record<string, TypedValue> = {
    config: str(JSON.stringify(workerConfig(fresh.config, connector?.spec.dedupeKeys ?? [], rt.limits, limits.outputBytes))),
    dataset: str(target),
    expected_digest: str(fresh.accepted_digest!),
  };
  if (fresh.file_format !== 'parquet') parameters.file_sha256 = str(fresh.file_sha256);
  const definition = await ensureDefinition(session, identity.principal, context.requestId, { prefix: 'ingest-load', entrypoint: 'load', outputs });
  const request: ExecutionRequest = { definition, runtime: rt.runtimeRef(session.tenantId, workspaceId), inputs: [], parameters, budget: budgetFor(rt, parameters, limits) };
  const outcome = await rt.runs.submit(session, identity, request, { key: fresh.publish_attempts > 0 ? `ingest-load-${fresh.import_id}-r${fresh.publish_attempts}` : `ingest-load-${fresh.import_id}`, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}) });
  if (!outcome.ok) {
    if (transient(outcome)) return fresh;
    const reason: ImportReason = outcome.refusal.status === 403 ? 'politica_revogada' : 'execucao_falhou';
    const failed = await patchImport(session, workspaceId, fresh.import_id, { state: 'failed', reason }, rt.now());
    await discardStaged(rt, session, failed);
    return failed;
  }
  const started = await patchImport(session, workspaceId, fresh.import_id, { state: 'publishing', publishRunId: outcome.value.run.ref.id, targetDatasetId: target }, rt.now());
  await record(session, {
    principal: identity.principal, operation: 'ingestion.publish.start', resource: { kind: 'ingestion', id: fresh.import_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: context.requestId,
    payload: { run: outcome.value.run.ref.id, dataset: target, operation: operation ?? 'append', schemaVersion, rows: report.rows.accepted },
  });
  return started;
}

/** The file saved in the staging no longer serves (send without posting): deletes. What has been published keeps the file, which is its origin. */
export async function discardStaged(rt: Runtime, session: TenantSession, row: ImportRow): Promise<void> {
  if (!rt.gateway || row.staged_key === null) return;
  await rt.gateway.discardStaging(stagingScope(session.tenantId, row.principal.workspaceId, row.import_id)).catch(() => 0);
}

export const stagingScope = (tenantId: string, workspaceId: string, importId: string) => ({ tenantId, workspaceId, runId: `import-${importId}`, attemptId: 'upload' });

// ----- Reconcile run
// results
// ---------------------------------------------------------------------------------------------------------------------------------------------

function failureReason(code: string | undefined): ImportReason {
  if (code === 'policy_revoked') return 'politica_revogada';
  if (code === 'snapshot_conflict') return 'base_mudou';
  return 'execucao_falhou';
}

/** How often the server sends a refused load alone just because the workspace policy changed during execution. */
const maxLoadRetries = 3;

/**
 * * Publishing a policy (reading the owner of a newly created table, for example) changes the workspace policy version, and a load admitted before it is refused on the commit
 * (`policy_revoked` on `run.outputs`). This is not a true revocation: the shipment returns to `ready` and the load is resent with new admission, which reassesss membership and
 * policy from scratch (if access was even revoked, admission refusal and sending fails with `politica_revogada`). Limited to `maxLoadRetries`.
 */
function retriable(run: { failure?: { code?: string; details?: ReadonlyArray<{ field?: string }> } | null }, row: ImportRow): boolean {
  return row.publish_attempts < maxLoadRetries && run.failure?.code === 'policy_revoked' && (run.failure.details ?? []).some(detail => detail.field === 'run.outputs');
}

/**
 * * Brings the send to the state that his executions have already achieved: validation that failed without report, load that ended (published or not) and `ready` dispatch that has not yet left.
 * Only the upload owner (who sent or decided) and the system process (`reader` null) ASSENTAM: record the state, delete the staging file and break the load. Reading by another person
 * is just reading: it sees the state that executions have already reached (calculated, without recording anything), and who really sits is the owner or the system.
 */
export async function settle(rt: Runtime, session: TenantSession, reader: ResolvedIdentity | null, row: ImportRow, context: IngestionContext): Promise<ImportRow> {
  const workspaceId = row.principal.workspaceId;
  if (reader !== null && reader.principal.subjectId !== row.subject_id && reader.principal.subjectId !== row.principal.subjectId) return observe(rt, session, row);
  if (row.state === 'validating') {
    const run = row.validate_run_id ? await selectRun(session, workspaceId, row.validate_run_id) : null;
    if (run === null || !isTerminalRun(run.state as RunState)) return row;
    const locked = await loadImport(session, workspaceId, row.import_id, true);
    if (!locked || locked.state !== 'validating') return locked ?? row;
    // Validation refused by revoked policy (e.g. the delegated service lost access before execution departs) says this, as in cargo; the rest is execution that failed.
    const failed = await patchImport(session, workspaceId, row.import_id, { state: 'failed', reason: failureReason(run.failure?.code) }, rt.now());
    await discardStaged(rt, session, failed);
    return failed;
  }
  if (row.state === 'publishing') {
    const run = row.publish_run_id ? await selectRun(session, workspaceId, row.publish_run_id) : null;
    if (run === null || !isTerminalRun(run.state as RunState)) return row;
    const locked = await loadImport(session, workspaceId, row.import_id, true);
    if (!locked || locked.state !== 'publishing') return locked ?? row;
    const target = locked.target_dataset_id ?? locked.dataset_id;
    const receipt = run.state === 'succeeded' ? await rt.catalog.receiptOfRun(session, workspaceId, target, run.run_id) : null;
    if (receipt) {
      const snapshot = receipt.outputs[0]!;
      const published = await patchImport(session, workspaceId, row.import_id, { state: 'published', snapshot, datasetVersion: snapshot.resource.version, lineageId: receipt.lineageEventId }, rt.now());
      await applyPublished(rt, session, published);
      await kickReady(rt, session, workspaceId, target, context);
      return (await loadImport(session, workspaceId, row.import_id)) ?? published;
    }
    if (retriable(run, locked)) {
      const again = await patchImport(session, workspaceId, row.import_id, { state: 'ready', publishRunId: null, publishAttempts: locked.publish_attempts + 1 }, rt.now());
      return tryStartLoad(rt, session, again, context);
    }
    const failed = await patchImport(session, workspaceId, row.import_id, { state: 'failed', reason: failureReason(run.failure?.code) }, rt.now());
    await discardStaged(rt, session, failed);
    await kickReady(rt, session, workspaceId, target, context);
    return failed;
  }
  // Validated and waiting for the turn: part (with the Main recorded on upload) if the destination is already free.
  if (row.state === 'ready') return tryStartLoad(rt, session, row, context);
  return row;
}

/** The state that executions have already reached, without recording: to those who read the sending of someone else. */
async function observe(rt: Runtime, session: TenantSession, row: ImportRow): Promise<ImportRow> {
  const workspaceId = row.principal.workspaceId;
  if (row.state === 'validating') {
    const run = row.validate_run_id ? await selectRun(session, workspaceId, row.validate_run_id) : null;
    return run !== null && isTerminalRun(run.state as RunState) ? { ...row, state: 'failed', reason: failureReason(run.failure?.code) } : row;
  }
  if (row.state === 'publishing') {
    const run = row.publish_run_id ? await selectRun(session, workspaceId, row.publish_run_id) : null;
    if (run === null || !isTerminalRun(run.state as RunState)) return row;
    const receipt = run.state === 'succeeded' ? await rt.catalog.receiptOfRun(session, workspaceId, row.target_dataset_id ?? row.dataset_id, run.run_id) : null;
    if (receipt) {
      const snapshot = receipt.outputs[0]!;
      return { ...row, state: 'published', snapshot, dataset_version: snapshot.resource.version, lineage_id: receipt.lineageEventId };
    }
    return retriable(run, row) ? row : { ...row, state: 'failed', reason: failureReason(run.failure?.code) };
  }
  return row;
}

/** After a destination is free, it starts the oldest shipment that expected the time, with the Main recorded on it. */
async function kickReady(rt: Runtime, session: TenantSession, workspaceId: string, target: string, context: IngestionContext): Promise<void> {
  const { rows } = await session.query<ImportRow>(
    `SELECT ${importColumns} FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND target_dataset_id = $3 AND state = 'ready' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
    [session.tenantId, workspaceId, target]);
  const next = rows[0];
  if (next) await tryStartLoad(rt, session, next, context);
}

/**
 * * Apply to the connector what the publication decided, only once: new column (evolve) enters the expected columns; "new version" points the connector to the new
 * dataset and adopts the file columns. Column that enters here is born SENSIBLE (the quarantine sample does not show its value until someone says otherwise).
 */
async function applyPublished(rt: Runtime, session: TenantSession, row: ImportRow): Promise<void> {
  if (row.applied) return;
  const workspaceId = row.principal.workspaceId;
  const report = row.report;
  const connector = await loadConnector(session, workspaceId, row.connector_id, true);
  if (connector && report !== null && (row.decision === 'evolve' || row.decision === 'new_version')) {
    const known = new Map(connector.spec.file.columns.map(rule => [rule.column.name, rule]));
    const columns = report.columns.map(column => {
      const old = known.get(column.name);
      if (old && old.column.type === column.type) return old;
      return { column, source: report.sources[column.name] ?? column.name, sensitive: old?.sensitive ?? true };
    });
    const spec = { ...connector.spec, file: { ...connector.spec.file, columns } };
    await session.query(
      `UPDATE dados.connectors SET dataset_id = $4, schema_version = $5, spec = $6::jsonb, revision = revision + 1, updated_at = $7
        WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3`,
      [session.tenantId, workspaceId, connector.connector_id, row.decision === 'new_version' ? (row.target_dataset_id ?? connector.dataset_id) : connector.dataset_id, row.schema_version ?? connector.schema_version, JSON.stringify(spec), rt.now()]);
    // The name catalog.schema.table follows the connector for the new dataset (the table remains the same for those who read it).
    if (row.decision === 'new_version' && row.target_dataset_id && row.target_dataset_id !== connector.dataset_id) await rt.catalog.moveTable(session, workspaceId, connector.dataset_id, row.target_dataset_id,{actor:row.principal,requestId:'ingestion-owner-columns-'+row.import_id});
  }
  if (report !== null) await grantOwnerRead(session, workspaceId, row.target_dataset_id ?? row.dataset_id, report.columns.map(column => column.name), row.import_id);
  await patchImport(session, workspaceId, row.import_id, { applied: true }, rt.now());
}

/**
 * * Who creates the table by the real flow reads what he published: explicit reading grant (dataset + columns of what was published) for the dataset owner, audited.
 * New column only arrives here after the decision to change schema accepted (the publication only occurs after it). See ADR-26.
 */
async function grantOwnerRead(session: TenantSession, workspaceId: string, datasetId: string, columns: string[], importId: string): Promise<void> {
  const { rows } = await session.query<{ owner_subject_id: string; subject_kind: 'human' | 'service' | 'group' | null }>(
    `SELECT a.owner_subject_id, coalesce(a.owner_kind,(SELECT m.subject_kind FROM fundacao.memberships m WHERE m.tenant_id = a.tenant_id AND m.workspace_id = a.workspace_id AND m.subject_id = a.owner_subject_id LIMIT 1)) AS subject_kind
       FROM fundacao.assets a WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.asset_id = $3 AND a.kind = 'dataset'`, [session.tenantId, workspaceId, datasetId]);
  const owner = rows[0];
  if (!owner) return;
  const actor = { tenantId: session.tenantId, workspaceId, subjectId: 'system-ingestion', subjectKind: 'service' as const, groups: [], purpose: 'ingestion', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  await ensureOwnerRead(session, { actor, requestId: `ingestion-owner-read-${importId}` }, { workspaceId, datasetId, subject: { kind: owner.subject_kind ?? 'human', id: owner.owner_subject_id }, columns });
}
