// DAT-264 (CAT-26): external volume files, as in the reference: the volume shows and records what is in the path of external location,
// with its storage credentials, respecting READ VOLUME and WRITE VOLUME. The access path is the Object Storage (DAT-145): each operation
// (list, download, send, delete) is an execution of the same function S3 (connectors/object-storage/ingest.py) on the isolated, networkless machine, which only exits through the
// gateway with a capacity attached to this execution and to the server of the credentials; The secret key comes out of the vault for the machine in isolation and never
// it goes through the API. The volume is authorized: the person does not receive use of the secret (which would open the key to any function of it). The configuration
// of the function is mounted only here, from volume, location and credentials; The path requested is relative to volume and never leaves it.
import { createHash, randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, hidden, beginIdempotent, finishIdempotent, assertIdempotencyKey, externalVolumeStorage } from '@datacube/catalog';
import type { ExternalVolumeStorage } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid, canonical } from '@datacube/contracts-ts';
import type { ExecutionSpec, ExternalVolumeOperation, ExternalVolumeOperationRequest, Principal, ResourceRef, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { selectRun, selectAttempts, terminalRunStates, contentDigest, getArtifact, registerArtifact, databaseRuntimeRef } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import type { StorageGateway } from '@datacube/storage';
import { assertVolumePath, externalVolumeAccess } from '../../volumes/src/index.ts';
import { objectStorageDefinition } from './object-storage-definition.ts';
import { parseEndpoint, isBucketName, connectHost } from './object-storage-egress.ts';

/** Upload: file goes whole in the execution parameters, which fit in the worker input (1 MiB). Reading: up to 8 MiB in the result. */
export const EXTERNAL_VOLUME_MAX_WRITE = 512 * 1024;
export const EXTERNAL_VOLUME_MAX_READ = 8 * 1024 * 1024;
const PART = 99996;
const outcomes = ['ok', 'access_denied', 'bucket_not_found', 'endpoint_unreachable', 'tls_failed', 'bad_response', 'not_found', 'too_large', 'already_exists', 'not_empty'];
// R4D (CAT-26): create_directory and delete_directory are the Create directory and the empty directory Delete of the reference (the folder is the bookmark in the bucket).
type Kind = 'list' | 'read' | 'write' | 'delete' | 'create_directory' | 'delete_directory';
const functionOperation: Record<Kind, string> = { list: 'list', read: 'object', write: 'put', delete: 'remove', create_directory: 'mkdir', delete_directory: 'rmdir' };
/** Send, delete and move folder change the bucket: request WRITE VOLUME and writeable location (dispatcher and gateway check out the same). */
export const writesVolume = (kind: string) => kind !== 'list' && kind !== 'read';
export interface ExternalVolumeOperationRow {
  operation_id: string; volume_id: string; location_id: string; credential_id: string; credential_revision: number; kind: Kind; path: string;
  request: { config: Record<string, unknown>; continuationToken?: string | null }; principal: Principal; run_id: string; definition_digest: string;
  report: Record<string, any> | null; report_attempt_id: string | null; created_at: Date;
}
export interface ExternalVolumeFilesOptions { runs: RunsService; policy: DecideOptions; gateway?: StorageGateway; enabled: boolean; now?: () => Date }
type Ctx = { requestId: string };

export async function externalVolumeOperationOfRun(s: TenantSession, w: string, run: string): Promise<ExternalVolumeOperationRow | null> {
  return (await s.query<ExternalVolumeOperationRow>('SELECT * FROM dados.external_volume_operations WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3', [s.tenantId, w, run])).rows[0] ?? null;
}
/** Bucket and volume prefix: s3://bucket/a/b -> {bucket, root: 'a/b' }. */
export function volumeRoot(url: string): { bucket: string; root: string } {
  const m = /^s3:\/\/([^/]+)(?:\/(.*))?$/.exec(url.replace(/\/+$/, ''));
  if (!m || !isBucketName(m[1]!)) throw new Refusal(422, 'capability_unsupported', [{ field: 'volume', reason: 'unsupported' }]);
  return { bucket: m[1]!, root: m[2] ?? '' };
}
const keyOf = (root: string, path: string) => root ? `${root}/${path}` : path;
/** The function definition: the same source as Object storage, with the location's key of credentials as the only secret. */
export const externalVolumeDefinition = (secret: SecretRef) => objectStorageDefinition(secret);
async function ensureDefinition(s: TenantSession, actor: Principal, requestId: string, content: string): Promise<ResourceRef> {
  const d = contentDigest(content), id = `extvol-${d.slice(7, 31)}`, ref = { tenantId: s.tenantId, workspaceId: actor.workspaceId, kind: 'pipeline', id, version: '1' };
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`extvol-definition:${s.tenantId}:${actor.workspaceId}:${id}`]);
  const prior = await getArtifact(s, actor.workspaceId, 'pipeline', id, '1');
  if (!prior) await registerArtifact(s, { actor, requestId, owner: 'ingestion' }, { content, manifest: { ref: { ...ref, kind: 'artifact' }, kind: 'pipeline', semver: '1.0.0', state: 'published', digest: d, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [], sbomDigest: d, provenanceDigest: d, signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' } } });
  else if (prior.content !== content || prior.manifest.digest !== d) throw new Error('divergent definition');
  return ref;
}
/**
 * * Function configuration: mounted only here (and reassembled by the dispatcher and gateway to check), never coming from the body. Credential
 * without S3 server (endpoint and region) or no access key answers 422.
 */
export function volumeFunctionConfig(storage: ExternalVolumeStorage, volumeUrl: string, kind: Kind, path: string, extra: { token?: string | null; size?: number; sha256?: string; parts?: number } = {}) {
  const endpoint = storage.endpoint ? parseEndpoint(storage.endpoint) : null;
  if (!endpoint || !storage.region || !storage.secretRef || !storage.accessKeyId) throw new Refusal(422, 'capability_unsupported', [{ field: 'credential', reason: 'unsupported' }], { message: 'The storage credential of this external location has no S3 endpoint. Create a credential with the endpoint and region of the storage server.' });
  const { bucket, root } = volumeRoot(volumeUrl);
  const base = { operation: functionOperation[kind], connectHost: connectHost(endpoint, bucket, storage.pathStyle), port: endpoint.port, tls: endpoint.tls, region: storage.region, bucket, accessKeyId: storage.accessKeyId, secretId: storage.secretRef.id, pathStyle: storage.pathStyle };
  if (kind === 'list') return { ...base, maxBytes: 0, prefix: path ? `${keyOf(root, path)}/` : root ? `${root}/` : '', token: extra.token ?? null };
  if (kind === 'read') return { ...base, maxBytes: EXTERNAL_VOLUME_MAX_READ, key: keyOf(root, path) };
  if (kind === 'write') return { ...base, maxBytes: EXTERNAL_VOLUME_MAX_WRITE, key: keyOf(root, path), size: extra.size!, sha256: extra.sha256!, parts: extra.parts! };
  // The folder in the bucket is the key completed in / (the marker that S3 uses for the empty folder).
  if (kind === 'create_directory' || kind === 'delete_directory') return { ...base, maxBytes: 0, key: `${keyOf(root, path)}/` };
  return { ...base, maxBytes: 0, key: keyOf(root, path) };
}
const budget = (kind: Kind) => ({ cpuMillis: 30000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: kind === 'read' ? Math.ceil(EXTERNAL_VOLUME_MAX_READ * 4 / 3) + 16384 : 1048576, egressHosts: [], maxCalls: 0 });
const ref = (s: TenantSession, w: string, kind: string, id: string, version = '1') => ({ tenantId: s.tenantId, workspaceId: w, kind, id, version });
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const stagingScope = (s: TenantSession, w: string, id: string) => ({ tenantId: s.tenantId, workspaceId: w, runId: `extvol-${id}`, attemptId: 'read' });

export function createExternalVolumeFiles(options: ExternalVolumeFilesOptions) {
  const now = options.now ?? (() => new Date()), { runs, policy } = options;
  async function view(s: TenantSession, w: string, row: ExternalVolumeOperationRow): Promise<ExternalVolumeOperation> {
    const run = await selectRun(s, w, row.run_id);
    let state: ExternalVolumeOperation['state'] = 'queued', outcome: ExternalVolumeOperation['outcome'] = null;
    if (run && terminalRunStates.has(run.state)) {
      state = run.state === 'succeeded' && row.report && run.receipt?.attemptId === row.report_attempt_id && row.report.outcome === 'ok' ? 'succeeded' : 'failed';
      // Execution that did not return result (insulated machine, gateway or time out): failed to reach the server.
      outcome = run.state === 'succeeded' && row.report && run.receipt?.attemptId === row.report_attempt_id ? row.report.outcome : 'endpoint_unreachable';
    } else if (run && !['accepted', 'queued'].includes(run.state)) state = 'running';
    const ok = state === 'succeeded' ? row.report : null;
    return assertValid<ExternalVolumeOperation>('ExternalVolumeOperation', { ref: ref(s, w, 'external-volume-operation', row.operation_id), volume: ref(s, w, 'volume', row.volume_id), kind: row.kind, path: row.path, state, outcome, listing: ok?.listing ?? null, file: ok?.file ?? null, createdAt: row.created_at.toISOString(), revision: 1 });
  }
  /** The operation is from whom you requested; another person (even with volume reading) does not see it. READ VOLUME is checked again. */
  async function mine(s: TenantSession, i: ResolvedIdentity, volumeId: string, id: string, ctx: Ctx): Promise<ExternalVolumeOperationRow | Denied> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return hidden();
    const row = (await s.query<ExternalVolumeOperationRow>('SELECT * FROM dados.external_volume_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3 AND volume_id=$4', [s.tenantId, i.principal.workspaceId, id, volumeId])).rows[0];
    if (!row || row.principal.subjectId !== i.principal.subjectId || row.principal.subjectKind !== i.principal.subjectKind) return hidden();
    const access = await externalVolumeAccess(s, i, volumeId, false, ctx, { ...policy, now });
    if (access === null) return hidden();
    return access instanceof Denied ? access : row;
  }
  return {
    async submit(s: TenantSession, i: ResolvedIdentity, volumeId: string, value: unknown, key: string, ctx: Ctx): Promise<ExternalVolumeOperation | Denied> {
      key = assertIdempotencyKey(key);
      if (!isValid('ExternalVolumeOperationRequest', value)) throw new Refusal(400, 'invalid_schema');
      const body = value as ExternalVolumeOperationRequest & { path?: string; continuationToken?: string; content?: string; sha256?: string };
      const kind = body.kind as Kind, path = kind === 'list' && !body.path ? '' : assertVolumePath(body.path);
      const write = writesVolume(kind), p = i.principal, w = p.workspaceId;
      const access = await externalVolumeAccess(s, i, volumeId, write, ctx, { ...policy, now });
      if (access instanceof Denied) return access;
      if (access === null) throw new Refusal(422, 'capability_unsupported', [{ field: 'volume', reason: 'unsupported' }], { message: 'This is a managed volume; its files use the volume file routes.' });
      let bytes: Buffer | null = null;
      if (kind === 'write') {
        bytes = Buffer.from(body.content!, 'base64');
        if (bytes.length > EXTERNAL_VOLUME_MAX_WRITE) throw new Refusal(422, 'quota_exceeded', [{ field: 'content', reason: 'denied' }]);
        if (sha256(bytes) !== body.sha256) throw new Refusal(400, 'invalid_schema', [{ field: 'sha256', reason: 'invalid' }]);
      }
      // The text of the file does not enter the digest of idempotence; its summary, yes.
      const stored = { volumeId, kind, path, token: body.continuationToken ?? null, sha256: body.sha256 ?? null };
      const operation = `external-volume.${kind}`, d = digest({ workspaceId: w, ...stored }), started = await beginIdempotent<ExternalVolumeOperation>(s, p.subjectId, operation, key, d);
      if (started.replay) { const again = await mine(s, i, volumeId, started.replay.ref.id, ctx); return again instanceof Denied ? again : view(s, w, again); }
      const storage = await externalVolumeStorage(s, w, access.locationId);
      if (!storage) return hidden();
      if (write && storage.readOnly) return new Denied(403, 'forbidden');
      if (!options.enabled) throw new Refusal(503, 'dependency_unavailable');
      const content = bytes?.toString('base64') ?? '', parts = Math.ceil(content.length / PART);
      const config = volumeFunctionConfig(storage, access.storageLocation, kind, path, { token: body.continuationToken ?? null, ...(bytes ? { size: bytes.length, sha256: body.sha256!, parts } : {}) });
      const definitionContent = externalVolumeDefinition(storage.secretRef!), definition = await ensureDefinition(s, p, ctx.requestId, definitionContent);
      const parameters: Record<string, { type: 'string'; value: string }> = { config: { type: 'string', value: JSON.stringify(config) } };
      for (let n = 0; n < parts; n++) parameters[`content${n}`] = { type: 'string', value: content.slice(n * PART, (n + 1) * PART) };
      // The internal door: only the embedded definition of this credentials and its secret; access to the volume was checked above. The pool is the person's.
      const platformGrant = async (resource: ResourceRef, op: string) =>
        resource.kind === definition.kind && resource.id === definition.id && op === 'execute'
        || resource.kind === 'secret' && resource.id === storage.secretRef!.id && resource.version === storage.secretRef!.revision && op === 'use';
      const result = await runs.submit(s, i, { definition, runtime: await databaseRuntimeRef(s,w), inputs: [], parameters, budget: budget(kind) }, { key: `external-volume-${randomUUID()}`, requestId: ctx.requestId, definitionOwner: 'external-volumes', platformGrant });
      if (!result.ok) throw result.refusal;
      const id = randomUUID();
      await s.query(`INSERT INTO dados.external_volume_operations(tenant_id,workspace_id,operation_id,volume_id,location_id,credential_id,credential_revision,kind,path,request,principal,run_id,definition_digest,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14)`, [s.tenantId, w, id, volumeId, storage.locationId, storage.credentialId, storage.credentialRevision, kind, path, JSON.stringify({ config, continuationToken: body.continuationToken ?? null }), JSON.stringify(p), result.value.run.ref.id, contentDigest(definitionContent), now()]);
      await record(s, { principal: p, operation: `${operation}.submit`, resource: { kind: 'volume', id: volumeId }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { operation: id, run: result.value.run.ref.id, path, ...(bytes ? { size: bytes.length } : {}) } });
      const created = await view(s, w, (await externalVolumeOperationOfRun(s, w, result.value.run.ref.id))!);
      await finishIdempotent(s, p.subjectId, operation, key, d, created);
      return created;
    },
    async get(s: TenantSession, i: ResolvedIdentity, volumeId: string, id: string, ctx: Ctx): Promise<ExternalVolumeOperation | Denied> {
      const row = await mine(s, i, volumeId, id, ctx);
      return row instanceof Denied ? row : view(s, i.principal.workspaceId, row);
    },
    /** Bytes from downloaded file: only who asked once; the temporary exits the staging then. */
    async content(s: TenantSession, i: ResolvedIdentity, volumeId: string, id: string, ctx: Ctx): Promise<{ bytes: Buffer; sha256: string; path: string } | Denied> {
      const found = await mine(s, i, volumeId, id, ctx);
      if (found instanceof Denied) return found;
      const w = i.principal.workspaceId, operation = await view(s, w, found);
      const row = (await s.query<ExternalVolumeOperationRow>('SELECT * FROM dados.external_volume_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3 FOR UPDATE', [s.tenantId, w, id])).rows[0]!;
      const staged = row.report?.staged as { key: string | null; size: number; sha256: string } | null | undefined;
      if (operation.kind !== 'read' || operation.state !== 'succeeded' || !staged) return hidden();
      let bytes = Buffer.alloc(0);
      if (staged.key !== null) {
        if (!options.gateway) throw new Refusal(503, 'dependency_unavailable');
        bytes = Buffer.from(await options.gateway.readStaged({ key: staged.key, size: staged.size, sha256: staged.sha256 }));
      }
      await s.query("UPDATE dados.external_volume_operations SET report=jsonb_set(report,'{staged}','null'::jsonb) WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3", [s.tenantId, w, id]);
      if (staged.key !== null) await options.gateway!.discardStaging(stagingScope(s, w, id)).catch(() => 0);
      await record(s, { principal: i.principal, operation: 'external-volume.file.read', resource: { kind: 'volume', id: volumeId }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { operation: id, path: row.path, size: bytes.length } });
      return { bytes, sha256: staged.sha256, path: row.path };
    },
    /** Called by the dispatcher before the execution commit: confers the function report against the recorded operation and saves only what is worth. */
    async acceptResult(s: TenantSession, w: string, runId: string, attemptId: string, spec: ExecutionSpec, value: unknown): Promise<boolean> {
      const row = await externalVolumeOperationOfRun(s, w, runId);
      if (!row) return false;
      if (row.definition_digest !== spec.definitionDigest) throw new Refusal(403, 'forbidden');
      const report = value as Record<string, any>, config = row.request.config as Record<string, any>;
      if (!report || typeof report !== 'object' || !outcomes.includes(report.outcome)) throw new Refusal(400, 'invalid_schema');
      const keys = Object.keys(report).sort().join(), stored: Record<string, unknown> = { outcome: report.outcome };
      if (report.outcome === 'ok') {
        if (row.kind === 'list') {
          const listing = report.listing, prefix = String(config.prefix);
          if (keys !== 'listing,outcome' || !listing || listing.prefix !== prefix || !Array.isArray(listing.folders) || !Array.isArray(listing.files)) throw new Refusal(400, 'invalid_schema');
          // Only what is below the requested path, in paths relative to volume; what is out of volume never returns.
          const base = row.path ? `${row.path}/` : '', strip = (key: unknown) => typeof key === 'string' && key.startsWith(prefix) && key.length > prefix.length ? base + key.slice(prefix.length) : null;
          const folders = listing.folders.map((f: unknown) => strip(f)).filter((f: string | null): f is string => f !== null).map((f: string) => f.replace(/\/+$/, '')).filter((f: string) => f && !f.split('/').some(part => !part || part === '.' || part === '..'));
          const files = listing.files.map((f: any) => ({ path: strip(f?.key), name: typeof f?.name === 'string' ? f.name : '', size: f?.size, lastModified: f?.lastModified ?? null })).filter((f: any) => f.path !== null && !f.path.endsWith('/') && !f.path.split('/').some((part: string) => !part || part === '.' || part === '..'));
          stored.listing = { path: row.path, folders, files, nextToken: listing.nextToken ?? null };
        } else if (row.kind === 'read') {
          if (keys !== 'content,object,outcome' || typeof report.content !== 'string' || report.object?.key !== config.key) throw new Refusal(400, 'invalid_schema');
          const bytes = Buffer.from(report.content, 'base64');
          if (bytes.length > EXTERNAL_VOLUME_MAX_READ || bytes.length !== report.object.size || sha256(bytes) !== report.object.sha256) throw new Refusal(400, 'invalid_schema');
          let staged: { key: string | null; size: number; sha256: string } = { key: null, size: 0, sha256: report.object.sha256 };
          if (bytes.length > 0) {
            if (!options.gateway) throw new Refusal(503, 'dependency_unavailable');
            const object = await options.gateway.putStaged(stagingScope(s, w, row.operation_id), 'file', bytes, report.object.sha256);
            staged = { key: object.key, size: object.size, sha256: object.sha256 };
          }
          stored.file = { path: row.path, size: bytes.length, sha256: report.object.sha256 };
          stored.staged = staged;
        } else if (row.kind === 'write') {
          if (keys !== 'outcome,stored' || report.stored?.key !== config.key || report.stored.size !== config.size || report.stored.sha256 !== config.sha256) throw new Refusal(400, 'invalid_schema');
          stored.file = { path: row.path, size: config.size, sha256: config.sha256 };
        } else if (row.kind === 'create_directory') {
          if (keys !== 'created,outcome' || report.created?.key !== config.key) throw new Refusal(400, 'invalid_schema');
        } else if (keys !== 'outcome,removed' || report.removed?.key !== config.key) throw new Refusal(400, 'invalid_schema');
      } else if (keys !== 'outcome') throw new Refusal(400, 'invalid_schema');
      const run = await selectRun(s, w, runId);
      if (!run || run.state !== 'running' || !(await selectAttempts(s, w, runId)).some(a => a.attempt_id === attemptId && a.fencing_token === run.fencing_counter && a.state === 'running')) throw new Refusal(409, 'fence_stale');
      if (canonical(row.request.config) !== canonical(JSON.parse(String(spec.parameters.config && 'value' in spec.parameters.config ? spec.parameters.config.value : 'null')))) throw new Refusal(403, 'forbidden');
      await s.query('UPDATE dados.external_volume_operations SET report=$4::jsonb, report_attempt_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, w, row.operation_id, JSON.stringify(stored), attemptId]);
      if (report.outcome === 'ok' && writesVolume(row.kind)) await record(s, { principal: row.principal, operation: row.kind === 'create_directory' ? 'external-volume.directory.create' : row.kind === 'delete_directory' ? 'external-volume.directory.delete' : `external-volume.file.${row.kind}`, resource: { kind: 'volume', id: row.volume_id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: `extvol-${attemptId}`, payload: { operation: row.operation_id, path: row.path } });
      return true;
    },
  };
}
export type ExternalVolumeFiles = ReturnType<typeof createExternalVolumeFiles>;
