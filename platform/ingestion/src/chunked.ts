// File sending in parts (Add data › Create table). The installation gateway rejects bodies larger than 1 MiB.
// For larger catalog files the browser opens a session with the connector, name, size and any optional
// shift in which the previous one stopped, with the revision of the session in If-Match, as the sending of regions of the map) and concludes. Each part goes to
// the staging of the storage of objects with the hash checked; the database guard only session. In `complete` the parts are reread (hash rechecked), mounted and the file
// follows EXATAMENTE the path of the submission at once (upload.ts): permission, type by signature, SHA-256, duplicate, posting and validation.
//
//   open --partes in order--> open (receivedBytes = size) --complete--> completed (points the
//   shipment) open --DELETE--> aborted open --1 hour without completing--> expired (worker scan deletes parts)
//
// Teto: the workinger input file (16 MiB, `maxFileBytes`). See README ("Limits and configuration") for why and what is missing to go beyond.
import { createHash, randomUUID } from 'node:crypto';
import { NO_POLICY, record } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { IngestionReceipt, IngestionUpload, IngestionUploadRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideSnapshotWrite } from '@datacube/policy';
import { IntegrityError } from '@datacube/storage';
import { liveConnector } from './connectors.ts';
import { validatedRequest } from './model.ts';
import { receiptFor } from './receipts.ts';
import { authorize, connectorKind, resourceOf } from './runtime.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { loadConnector, loadImport } from './store.ts';
import { assertFileName, upload } from './upload.ts';

/** Size of each part: below the `client_max_body_size 1m` of the gateway (distribution/compose/config/nginx.conf), as sending regions of the map. */
export const CHUNK_BYTES = 512 * 1024;
/** Uncompleted session however this exits in the scan (the parts are deleted). */
export const UPLOAD_TTL_MS = 60 * 60_000;
/** Sessions open at the same time per person: each occupies up to 16 MiB in staging. */
export const MAX_OPEN_UPLOADS = 8;

interface UploadRow {
  upload_id: string;
  connector_id: string;
  file_name: string;
  size_bytes: string | number;
  sha256: string | null;
  received_bytes: string | number;
  state: IngestionUpload['state'];
  import_id: string | null;
  created_by: string;
  revision: number;
  expires_at: Date;
  created_at: Date;
}

const columns = 'upload_id, connector_id, file_name, size_bytes, sha256, received_bytes, state, import_id, created_by, revision, expires_at, created_at';

/** Where the parts are: storage staging, per session (never the same shipping prefix, `import-<id>`). */
export const uploadScope = (tenantId: string, workspaceId: string, uploadId: string) => ({ tenantId, workspaceId, runId: `ingestion-upload-${uploadId}`, attemptId: 'parts' });
const partName = (index: number): string => `part-${String(index).padStart(5, '0')}`;
const conflict = (field: string): Refusal => new Refusal(409, 'invalid_transition', [{ field, reason: 'conflict' }]);

async function loadUpload(session: TenantSession, workspaceId: string, uploadId: string, lock = false): Promise<UploadRow | null> {
  const { rows } = await session.query<UploadRow>(`SELECT ${columns} FROM dados.ingestion_uploads WHERE tenant_id = $1 AND workspace_id = $2 AND upload_id = $3${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspaceId, uploadId]);
  return rows[0] ?? null;
}

/** Only those who opened the session see it: for the others, "there is no" (404), like the other resources. */
async function ownUpload(session: TenantSession, identity: ResolvedIdentity, uploadId: string, lock = false): Promise<UploadRow | null> {
  const row = await loadUpload(session, identity.principal.workspaceId, uploadId, lock);
  return row && row.created_by === identity.principal.subjectId ? row : null;
}

function view(rt: Runtime, session: TenantSession, workspaceId: string, row: UploadRow): IngestionUpload {
  return assertValid<IngestionUpload>('IngestionUpload', {
    ref: resourceOf(session, workspaceId, 'ingestion-upload', row.upload_id, String(row.revision)),
    connector: resourceOf(session, workspaceId, connectorKind, row.connector_id),
    fileName: row.file_name, size: Number(row.size_bytes), receivedBytes: Number(row.received_bytes), chunkBytes: CHUNK_BYTES, maxBytes: rt.limits.maxFileBytes,
    state: row.state, ingestion: row.import_id ? resourceOf(session, workspaceId, 'ingestion', row.import_id) : null, revision: row.revision,
    expiresAt: row.expires_at.toISOString(), createdAt: row.created_at.toISOString(),
  });
}

async function patch(session: TenantSession, workspaceId: string, uploadId: string, values: { receivedBytes?: number; state?: IngestionUpload['state']; importId?: string }, now: Date): Promise<UploadRow> {
  const { rows } = await session.query<UploadRow>(
    `UPDATE dados.ingestion_uploads SET received_bytes = coalesce($4, received_bytes), state = coalesce($5, state), import_id = coalesce($6, import_id), revision = revision + 1, updated_at = $7
      WHERE tenant_id = $1 AND workspace_id = $2 AND upload_id = $3 RETURNING ${columns}`,
    [session.tenantId, workspaceId, uploadId, values.receivedBytes ?? null, values.state ?? null, values.importId ?? null, now]);
  return rows[0]!;
}

/**
 * * Opens the session. Refuses before receiving any byte which the sending would refuse anyway: connector that the person cannot use (404), size above
 * limit (422 `quota_exceeded`) and installation without storage (503). The type and hash can only be checked with the entire file in `complete`.
 */
export async function createUpload(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, context: IngestionContext): Promise<IngestionUpload | Denied> {
  const request = validatedRequest<IngestionUploadRequest>('IngestionUploadRequest', body);
  const fileName = assertFileName(request.name);
  if (request.size > rt.limits.maxFileBytes) throw new Refusal(422, 'quota_exceeded', [{ field: 'file.size', reason: 'invalid' }]);
  const workspaceId = identity.principal.workspaceId;
  const connector = await liveConnector(rt, session, workspaceId, request.connector);
  if (!connector) return hidden();
  const decision = await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, connector.connector_id), 'ingest', context);
  if (decision instanceof Denied) return decision;
  if (connector.spec.publication === 'replace_snapshot') {
    const replace = await decideSnapshotWrite(session, identity, resourceOf(session, workspaceId, 'dataset', connector.dataset_id), 'replace_snapshot', context, { ...rt.policy, now: rt.now });
    if (!replace.allow) return hidden();
  }
  if (!rt.gateway) throw new Refusal(503, 'dependency_unavailable');
  const subject = identity.principal.subjectId;
  const payloadDigest = digest({ workspaceId, connector: connector.connector_id, fileName, size: request.size, sha256: request.sha256 ?? null });
  const started = await beginIdempotent<{ uploadId: string }>(session, subject, 'ingestion.upload.open', key, payloadDigest);
  if (started.replay) {
    const again = await loadUpload(session, workspaceId, started.replay.uploadId);
    if (again) return view(rt, session, workspaceId, again);
  }
  const now = rt.now();
  const { rows: open } = await session.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM dados.ingestion_uploads WHERE tenant_id = $1 AND workspace_id = $2 AND created_by = $3 AND state = 'open' AND expires_at > $4",
    [session.tenantId, workspaceId, subject, now]);
  if ((open[0]?.n ?? 0) >= MAX_OPEN_UPLOADS) throw new Refusal(429, 'quota_exceeded', [{ field: 'uploads', reason: 'invalid' }]);
  const uploadId = `upl-${randomUUID()}`;
  const { rows } = await session.query<UploadRow>(
    `INSERT INTO dados.ingestion_uploads (tenant_id, workspace_id, upload_id, connector_id, file_name, size_bytes, sha256, state, created_by, expires_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8, $9, $10, $10) RETURNING ${columns}`,
    [session.tenantId, workspaceId, uploadId, connector.connector_id, fileName, request.size, request.sha256 ?? null, subject, new Date(now.getTime() + UPLOAD_TTL_MS), now]);
  await record(session, {
    principal: identity.principal, operation: 'ingestion.upload.open', resource: { kind: 'ingestion-upload', id: uploadId }, decision: 'allowed', policyVersion: decision.policyVersion,
    requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { connector: connector.connector_id, size: request.size },
  });
  await finishIdempotent(session, subject, 'ingestion.upload.open', key, payloadDigest, { uploadId });
  return view(rt, session, workspaceId, rows[0]!);
}

export async function getUpload(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, uploadId: string): Promise<IngestionUpload | Denied> {
  const row = await ownUpload(session, identity, uploadId);
  return row ? view(rt, session, identity.principal.workspaceId, row) : hidden();
}

const live = (rt: Runtime, row: UploadRow): boolean => row.state === 'open' && row.expires_at.getTime() > rt.now().getTime();

/**
 * * Part of the shift in which the previous one stopped. Parts have 512 KiB (the latter may be smaller), so the displacement says which part is. Off-order shift or old revision
 * is 409 (who sends the session reload and continues from `receivedBytes`): nothing is overwritten unintentionally, and repeating a part already accepted does not duplicate.
 */
export async function putChunk(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, uploadId: string, offset: number, bytes: Buffer, expectedRevision: number | undefined): Promise<IngestionUpload | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = await ownUpload(session, identity, uploadId, true);
  if (!row) return hidden();
  if (!live(rt, row)) throw conflict('state');
  if (expectedRevision !== undefined && expectedRevision !== row.revision) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  const size = Number(row.size_bytes), received = Number(row.received_bytes);
  if (!Number.isSafeInteger(offset) || offset !== received) throw conflict('offset');
  const end = offset + bytes.length;
  if (bytes.length === 0 || bytes.length > CHUNK_BYTES || end > size || (end < size && bytes.length !== CHUNK_BYTES)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
  if (!rt.gateway) throw new Refusal(503, 'dependency_unavailable');
  await rt.gateway.putStaged(uploadScope(session.tenantId, workspaceId, uploadId), partName(offset / CHUNK_BYTES), bytes, createHash('sha256').update(bytes).digest('hex'));
  return view(rt, session, workspaceId, await patch(session, workspaceId, uploadId, { receivedBytes: end }, rt.now()));
}

/** Reloads the parts of the stagging (hash checked by the gateway) in order and mounts the file. Missing part, left or missing: the session is no longer good. */
async function assemble(rt: Runtime, session: TenantSession, workspaceId: string, row: UploadRow): Promise<Buffer> {
  const gateway = rt.gateway!;
  const size = Number(row.size_bytes), count = Math.ceil(size / CHUNK_BYTES);
  const staged = new Map((await gateway.listStaged(uploadScope(session.tenantId, workspaceId, row.upload_id))).map(object => [object.key.slice(object.key.lastIndexOf('/') + 1), object]));
  if (staged.size !== count) throw conflict('parts');
  const parts: Uint8Array[] = [];
  for (let index = 0; index < count; index++) {
    const object = staged.get(partName(index));
    const expected = index < count - 1 ? CHUNK_BYTES : size - CHUNK_BYTES * (count - 1);
    if (!object || object.size !== expected) throw conflict('parts');
    try {
      parts.push(await gateway.readStaged(object));
    } catch (error) {
      if (error instanceof IntegrityError) throw conflict('parts');
      throw error;
    }
  }
  return Buffer.concat(parts, size);
}

/**
 * * Completes: the mounted file becomes a upload by the same path as the upload at once (upload.ts), with everything it checks out. Finishing again returns the
 * same shipment. Passing refusal of execution (full file, 429/503) keeps the session open to try again; policy refusal closes the session and deletes the parts. `onStaged` is the same as sending at once (cleaning of the sending object if COMMIT fails).
 */
export async function completeUpload(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, uploadId: string, expectedRevision: number | undefined, context: IngestionContext, onStaged?: (importId: string) => void): Promise<{ receipt: IngestionReceipt; created: boolean } | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = await ownUpload(session, identity, uploadId, true);
  if (!row) return hidden();
  if (row.state === 'completed' && row.import_id) {
    const done = await loadImport(session, workspaceId, row.import_id);
    const connector = done ? await loadConnector(session, workspaceId, done.connector_id) : null;
    if (!done || !connector) return hidden();
    return { receipt: await receiptFor(rt, session, identity, done, connector, context), created: false };
  }
  if (!live(rt, row)) throw conflict('state');
  if (expectedRevision !== undefined && expectedRevision !== row.revision) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  if (Number(row.received_bytes) !== Number(row.size_bytes)) throw conflict('receivedBytes');
  if (!rt.gateway) throw new Refusal(503, 'dependency_unavailable');
  const scope = uploadScope(session.tenantId, workspaceId, uploadId);
  // Dropped refusal (type, hash, part that does not confer) undo transaction: session remains open, repeat gives the same answer and scan deletes the parts.
  const bytes = await assemble(rt, session, workspaceId, row);
  const close = async (state: 'completed' | 'aborted', importId?: string): Promise<void> => {
    await patch(session, workspaceId, uploadId, { state, ...(importId ? { importId } : {}) }, rt.now());
    await rt.gateway!.discardStaging(scope).catch(() => 0);
  };
  const outcome = await upload(rt, session, identity, { connectorId: row.connector_id, fileName: row.file_name, bytes, key: `ingestion-upload:${uploadId}`, ...(row.sha256 ? { expectedSha256: row.sha256 } : {}), ...(onStaged ? { onStaged } : {}) }, context);
  if (outcome instanceof Denied) {
    if (outcome.refusal.status !== 429 && outcome.refusal.status !== 503) await close('aborted');
    return outcome;
  }
  await close('completed', outcome.receipt.ref.id);
  await record(session, {
    principal: identity.principal, operation: 'ingestion.upload.complete', resource: { kind: 'ingestion-upload', id: uploadId }, decision: 'allowed', policyVersion: NO_POLICY,
    requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { ingestion: outcome.receipt.ref.id, size: bytes.length },
  });
  return outcome;
}

/** Quit: delete the parts. Repeat is harmless; session already completed does not go back (409). */
export async function abortUpload(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, uploadId: string): Promise<IngestionUpload | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = await ownUpload(session, identity, uploadId, true);
  if (!row) return hidden();
  if (row.state === 'completed') throw conflict('state');
  if (row.state !== 'open') return view(rt, session, workspaceId, row);
  await rt.gateway?.discardStaging(uploadScope(session.tenantId, workspaceId, uploadId)).catch(() => 0);
  return view(rt, session, workspaceId, await patch(session, workspaceId, uploadId, { state: 'aborted' }, rt.now()));
}

/** Intake worker sweep: open and expired sessions turn `expired` and the parts exit staging. Up to 20 per round and tenant. */
export async function sweepUploads(rt: Runtime, session: TenantSession): Promise<number> {
  if (!rt.gateway) return 0;
  const { rows } = await session.query<UploadRow & { workspace_id: string }>(
    `SELECT workspace_id, ${columns} FROM dados.ingestion_uploads WHERE tenant_id = $1 AND state = 'open' AND expires_at <= $2 ORDER BY expires_at LIMIT 20 FOR UPDATE SKIP LOCKED`,
    [session.tenantId, rt.now()]);
  for (const row of rows) {
    await rt.gateway.discardStaging(uploadScope(session.tenantId, row.workspace_id, row.upload_id));
    await patch(session, row.workspace_id, row.upload_id, { state: 'expired' }, rt.now());
  }
  return rows.length;
}
