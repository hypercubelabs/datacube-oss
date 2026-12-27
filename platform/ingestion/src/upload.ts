// File upload. Fixed order, and all you refuse comes before you save any byte:
//   connector and permission (`ingest`) -> size -> type by ASSINATURA of content -> SHA-256 -> idempotence -> duplicated (even connector and even digest)
//   -> staging with the hash checked (read back) -> validation execution -> shipping line -> trail.
// The file goes to the storage staging, never to the database; the database saves the digest, the object key and the report. If any step after the staging fails, the object
// is deleted (nothing partial stays). Same file twice in the same connector is the same shipment: the second receipt points to the first and nothing duplicates.
import { createHash, randomUUID } from 'node:crypto';
import { decideSnapshotWrite } from '@datacube/policy';
import { record } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { IngestionReceipt } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import {lockConnectorAdmission} from './store.ts';
import { liveConnector } from './connectors.ts';
import type { ImportRow } from './model.ts';
import { settle, stagingScope, submitValidate } from './pipeline.ts';
import { receiptFor } from './receipts.ts';
import { authorize, connectorKind, resourceOf } from './runtime.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { importColumns, insertImport, loadImport } from './store.ts';
import { matchesFormat, sniffFile } from './sniff.ts';

export interface UploadInput {
  connectorId: string;
  fileName: string;
  bytes: Buffer;
  /** Idempotency-Key Header: same key with the same file returns the same shipment. */
  key: string;
  /** SHA-256 that sender announced (64 character hex). If you come and don't hit the bytes received, upload is refused before recording. */
  expectedSha256?: string;
  /**
   * * Called shortly after the file goes to staging (with the sending id). Caller uses to clear object if the COMMIT of transaction fails after the service returns:
   * in this case the upload line does not exist and the object would be orphaned (see `discardOrphan` of service).
   */
  onStaged?: (importId: string) => void;
}

const invalid = (field: string, reason: 'invalid' | 'required' = 'invalid'): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason }]);

/** Name as the person sees it: no path, no control, up to 255 characters. The name never decides the type or destination. */
export function assertFileName(name: unknown): string {
  if (typeof name !== 'string' || name.length < 1 || name.length > 255 || /[\\/\u0000-\u001f\u007f]/.test(name) || name === '.' || name === '..') throw invalid('name');
  return name;
}

const statesThatHold: readonly ImportRow['state'][] = ['validating', 'drift_pending', 'ready', 'publishing', 'published'];

/** Previous upload of the same file in this connector that still applies (in progress or published), if any. Sending that failed, was refused or discarded does not count. */
export async function earlierSameFile(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, connectorId: string, sha256: string, context: IngestionContext): Promise<ImportRow | null> {
  const workspaceId = identity.principal.workspaceId;
  const { rows } = await session.query<ImportRow>(
    `SELECT ${importColumns} FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3 AND file_sha256 = $4 AND state <> 'duplicate' ORDER BY created_at, import_id FOR UPDATE`,
    [session.tenantId, workspaceId, connectorId, sha256]);
  for (const candidate of rows) {
    const current = await settle(rt, session, identity, candidate, context);
    if (statesThatHold.includes(current.state)) return current;
  }
  return null;
}

export async function upload(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, input: UploadInput, context: IngestionContext): Promise<{ receipt: IngestionReceipt; created: boolean } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const fileName = assertFileName(input.fileName);
  await lockConnectorAdmission(session,workspaceId,input.connectorId);
  const connector = await liveConnector(rt, session, workspaceId, input.connectorId);
  if (!connector) return hidden();
  const decision = await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, connector.connector_id), 'ingest', context);
  if (decision instanceof Denied) return decision;
  if (connector.spec.publication === 'replace_snapshot') {
    const replace = await decideSnapshotWrite(session, identity, resourceOf(session, workspaceId, 'dataset', connector.dataset_id), 'replace_snapshot', context, { ...rt.policy, now: rt.now });
    if (!replace.allow) return hidden();
  }
  const gateway = rt.gateway;
  if (!gateway) throw new Refusal(503, 'dependency_unavailable');

  // Size and type before any copy, hash or recording.
  const { bytes } = input;
  if (bytes.length === 0) throw invalid('file.size', 'required');
  if (bytes.length > rt.limits.maxFileBytes) throw new Refusal(422, 'quota_exceeded', [{ field: 'file.size', reason: 'invalid' }]);
  const format = connector.spec.file.format;
  if (!matchesFormat(sniffFile(bytes), format)) throw new Refusal(422, 'invalid_schema', [{ field: 'file.format', reason: 'invalid' }]);

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  // File corrupted or tampered with on the way: the hash announced is not the one that arrived. Nothing is recorded.
  if (input.expectedSha256 !== undefined && input.expectedSha256 !== sha256) throw invalid('checksum');
  const payloadDigest = digest({ workspaceId, connector: connector.connector_id, sha256, fileName });
  const started = await beginIdempotent<{ importId: string }>(session, principal.subjectId, 'ingestion.upload', input.key, payloadDigest);
  if (started.replay) {
    const again = await loadImport(session, workspaceId, started.replay.importId);
    if (again) return { receipt: await receiptFor(rt, session, identity, await settle(rt, session, identity, again, context), connector, context), created: false };
  }
  // Two uploads from the same file at the same time: the second waits for the first one (and turns duplicated from it).
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ingestion-file\n${session.tenantId}\n${workspaceId}\n${connector.connector_id}\n${sha256}`]);

  const now = rt.now();
  const importId = randomUUID();
  const base = {
    importId, connectorId: connector.connector_id, datasetId: connector.dataset_id, fileName, fileSize: bytes.length, fileFormat: format, fileSha256: sha256, subjectId: principal.subjectId,
    principal, config: connector.spec.file, schemaVersion: connector.schema_version, now,
  };
  const earlier = await earlierSameFile(rt, session, identity, connector.connector_id, sha256, context);
  if (earlier) {
    const row = await insertImport(session, workspaceId, { ...base, stagedKey: null, state: 'duplicate', duplicateOf: earlier.import_id, validateRunId: null });
    await record(session, {
      principal, operation: 'ingestion.upload', resource: { kind: 'ingestion', id: importId }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId,
      ...(context.traceId ? { traceId: context.traceId } : {}), payload: { connector: connector.connector_id, size: bytes.length, format, digest: sha256, duplicateOf: earlier.import_id },
    });
    await finishIdempotent(session, principal.subjectId, 'ingestion.upload', input.key, payloadDigest, { importId });
    return { receipt: await receiptFor(rt, session, identity, row, connector, context), created: true };
  }

  const scope = stagingScope(session.tenantId, workspaceId, importId);
  try {
    const staged = await gateway.putStaged(scope, 'file', bytes, sha256);
    input.onStaged?.(importId);
    const outcome = await submitValidate(rt, session, identity, { importId, params: connector.spec.file, dedupeKeys: connector.spec.dedupeKeys, sha256 }, context);
    if (!outcome.ok) {
      await gateway.discardStaging(scope).catch(() => 0);
      // The refusal of admission (executive policy, full queue...) rises as Denied: her trail survives the COMMIT.
      return new Denied(outcome.refusal.status, outcome.refusal.code, outcome.refusal.details);
    }
    const row = await insertImport(session, workspaceId, { ...base, stagedKey: staged.key, state: 'validating', duplicateOf: null, validateRunId: outcome.value.run.ref.id });
    await record(session, {
      principal, operation: 'ingestion.upload', resource: { kind: 'ingestion', id: importId }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId,
      ...(context.traceId ? { traceId: context.traceId } : {}), payload: { connector: connector.connector_id, size: bytes.length, format, digest: sha256, run: outcome.value.run.ref.id },
    });
    await finishIdempotent(session, principal.subjectId, 'ingestion.upload', input.key, payloadDigest, { importId });
    return { receipt: await receiptFor(rt, session, identity, row, connector, context), created: true };
  } catch (error) {
    // Nothing partial: the object recorded in the staging does not survive a shipment that did not come to an end.
    await gateway.discardStaging(scope).catch(() => 0);
    throw error;
  }
}
