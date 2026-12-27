// Object storage (DAT-145): compatible S3 connections and their operations (test, listing, reading of a file). The API never opens network: each operation is an execution
// of the function embedded in the isolated host, with signed capacity for the DESTA server connection (see database-egress.ts). The read file goes to the staging and
// exits by GET .../content for the same route of dispatch today (previously, validation, quarantine, publication, receipt).
import { createHash, randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, hidden, beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { ExecutionSpec, ObjectStorageConnection, ObjectStorageConnectionRequest, ObjectStorageOperation, Principal, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, publishPolicy, currentPolicyVersion } from '@datacube/policy';
import { selectRun, selectAttempts, terminalRunStates, contentDigest, databaseRuntimeRef } from '@datacube/runs';
import type { StorageGateway } from '@datacube/storage';
import { signCursor, verifyCursor } from '../../search/src/index.ts';
import { validatedRequest } from './model.ts';
import type { IngestionContext } from './runtime.ts';
import type { PasswordVault, DatabaseOptions } from './database-service.ts';
import { databaseRef } from './database-service.ts';
import { objectStorageDefinition, ensureObjectStorageDefinition } from './object-storage-definition.ts';
import { parseEndpoint, isBucketName, connectHost } from './object-storage-egress.ts';
/**
 * * More content that interactive screen operations (`fetch`) bring from the bucket to the browser: only the beginning of the file, to propose the columns (512 KiB). The entire
 * file is read by the server in direct reading (object-storage-batch.ts), with the `objectStorageMaxBytes` limit (16 MiB), and never goes through the browser.
 */
export const OBJECT_STORAGE_MAX_BYTES = 512 * 1024;
export type StoredObjectStorageSpec = Omit<ObjectStorageConnectionRequest, 'secretAccessKey'> & { secretAccessKey: SecretRef; pathStyle: boolean };
export interface ObjectStorageOptions extends Pick<DatabaseOptions, 'catalog' | 'runs' | 'policy' | 'now' | 'enabled'> {
    secrets?: PasswordVault;
    gateway?: StorageGateway;
}
export interface ObjectStorageConnectionRow {
    connection_id: string;
    spec: StoredObjectStorageSpec;
    owner_subject_id: string;
    revision: number;
    created_at: Date;
}
export interface ObjectStorageOperationRow {
    operation_id: string;
    connection_id: string;
    connection_revision: number;
    kind: 'test' | 'list' | 'fetch' | 'enumerate' | 'pull';
    request: Record<string, any>;
    principal: Principal;
    run_id: string;
    definition_digest: string;
    report: Record<string, any> | null;
    report_attempt_id: string | null;
    created_at: Date;
}
export const objectStorageSecretId = (connectionId: string) => `osconn-${connectionId}`;
export async function objectStorageConnectionRow(s: TenantSession, w: string, id: string) { return (await s.query<ObjectStorageConnectionRow>('SELECT * FROM dados.object_storage_connections WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3', [s.tenantId, w, id])).rows[0] ?? null; }
export async function objectStorageOperationOfRun(s: TenantSession, w: string, run: string) { return (await s.query<ObjectStorageOperationRow>('SELECT * FROM dados.object_storage_operations WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3', [s.tenantId, w, run])).rows[0] ?? null; }
const outcomes = ['ok', 'access_denied', 'bucket_not_found', 'endpoint_unreachable', 'tls_failed', 'bad_response', 'not_found', 'too_large', 'unsupported_format'];
const view = (s: TenantSession, w: string, row: ObjectStorageConnectionRow): ObjectStorageConnection => assertValid('ObjectStorageConnection', { ref: databaseRef(s, w, 'object-storage-connection', row.connection_id, String(row.revision)), ...row.spec, ownerSubjectId: row.owner_subject_id, revision: row.revision, createdAt: row.created_at.toISOString() });
/** Configuration that the function receives: mounted only here, never coming from the call body. */
export function functionConfig(spec: StoredObjectStorageSpec, kind: string, extra: Record<string, unknown> = {}) {
    const endpoint = parseEndpoint(spec.endpoint);
    if (!endpoint)
        throw new Refusal(422, 'capability_unsupported', [{ field: 'endpoint', reason: 'invalid' }]);
    return { operation: kind, connectHost: connectHost(endpoint, spec.bucket, spec.pathStyle), port: endpoint.port, tls: endpoint.tls, region: spec.region, bucket: spec.bucket, accessKeyId: spec.accessKeyId, secretId: spec.secretAccessKey.id, pathStyle: spec.pathStyle, maxBytes: OBJECT_STORAGE_MAX_BYTES, ...extra };
}
export function createObjectStorageService(options: ObjectStorageOptions) {
    const now = options.now ?? (() => new Date()), { catalog, runs, policy } = options;
    void catalog;
    async function access(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: IngestionContext) { const { decision } = await decideAndAudit(s, i, { resource: databaseRef(s, i.principal.workspaceId, 'connector', id), operation, purpose: i.principal.purpose }, ctx, { ...policy, now }); return decision; }
    async function requireConnection(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext, op = 'read') {
        const row = await objectStorageConnectionRow(s, i.principal.workspaceId, id);
        if (!row || !(await access(s, i, id, 'read', ctx)).allow)
            return hidden();
        if (op !== 'read' && !(await access(s, i, id, op, ctx)).allow)
            return hidden();
        return row;
    }
    async function operationView(s: TenantSession, w: string, row: ObjectStorageOperationRow): Promise<ObjectStorageOperation> {
        const run = await selectRun(s, w, row.run_id);
        let state: ObjectStorageOperation['state'] = 'queued', outcome: ObjectStorageOperation['outcome'] = null;
        if (run && terminalRunStates.has(run.state)) {
            state = run.state === 'succeeded' ? 'succeeded' : 'failed';
            if (state === 'succeeded') {
                if (!row.report || run.receipt?.attemptId !== row.report_attempt_id)
                    state = 'failed';
                else {
                    outcome = row.report.outcome as ObjectStorageOperation['outcome'];
                    if (outcome !== 'ok')
                        state = 'failed';
                }
            }
            else
                // DAT-150: The execution did not return a result (insulated machine failure, gateway or time out): it did not reach the server, it is not his strange response.
                outcome = 'endpoint_unreachable';
        }
        else if (run && !['accepted', 'queued'].includes(run.state))
            state = 'running';
        const ok = state === 'succeeded' ? row.report : null;
        return assertValid('ObjectStorageOperation', { ref: databaseRef(s, w, 'object-storage-operation', row.operation_id), connection: databaseRef(s, w, 'object-storage-connection', row.connection_id, String(row.connection_revision)), kind: row.kind as 'test' | 'list' | 'fetch', state, run: databaseRef(s, w, 'run', row.run_id), revision: 1, outcome, listing: ok?.listing ?? null, fetched: ok?.fetched ?? null, createdAt: row.created_at.toISOString() });
    }
    async function storeSecret(s: TenantSession, p: Principal, w: string, connectionId: string, text: string, ctx: IngestionContext): Promise<SecretRef> {
        const vault = options.secrets;
        if (!vault?.isOpen)
            throw new Refusal(503, 'dependency_unavailable');
        const id = objectStorageSecretId(connectionId), ref = await vault.put(s, { actor: p, requestId: ctx.requestId }, { workspaceId: w, id, revision: '1', value: text });
        await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: `owner-secret-${connectionId}`, workspaceId: w, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'secret', id }, operations: ['use'] });
        return ref;
    }
    return {
        options, operationView, requireConnection, access,
        async create(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: IngestionContext) {
            const input = validatedRequest<ObjectStorageConnectionRequest>('ObjectStorageConnectionRequest', request), p = i.principal, w = p.workspaceId;
            const plaintext = typeof input.secretAccessKey === 'string' ? input.secretAccessKey : null;
            const decision = await access(s, i, w, 'create', ctx);
            if (!decision.allow)
                return new Denied(403, 'forbidden');
            if (typeof input.secretAccessKey !== 'string' && (input.secretAccessKey.provider !== 'local' || input.secretAccessKey.id.startsWith('__') || input.secretAccessKey.id.startsWith('provider.')))
                throw new Refusal(400, 'invalid_schema');
            if (plaintext !== null && !options.secrets?.isOpen)
                throw new Refusal(503, 'dependency_unavailable');
            if (!parseEndpoint(input.endpoint) || !isBucketName(input.bucket))
                throw new Refusal(400, 'invalid_schema', [{ field: 'endpoint', reason: 'invalid' }]);
            // The secret text never enters the idempotence digest, in log, audit or error.
            const body = { ...input, pathStyle: input.pathStyle ?? false, secretAccessKey: plaintext !== null ? { provider: 'local', id: '-', revision: '-' } : input.secretAccessKey } as StoredObjectStorageSpec;
            const d = digest({ workspaceId: w, body }), op = 'object-storage.connection.create', started = await beginIdempotent<ObjectStorageConnection>(s, p.subjectId, op, key, d);
            if (started.replay) {
                const current = await requireConnection(s, i, started.replay.ref.id, ctx);
                return current instanceof Denied ? current : view(s, w, current);
            }
            const id = randomUUID();
            if (plaintext !== null)
                body.secretAccessKey = await storeSecret(s, p, w, id, plaintext, ctx);
            await s.query('INSERT INTO dados.object_storage_connections(tenant_id,workspace_id,connection_id,spec,owner_subject_id,created_at) VALUES($1,$2,$3,$4::jsonb,$5,$6)', [s.tenantId, w, id, JSON.stringify(body), p.subjectId, now()]);
            await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: `owner-os-${id}`, workspaceId: w, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'connector', id }, operations: ['read', 'execute'] });
            await record(s, { principal: p, operation: op, resource: { kind: 'object-storage-connection', id }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, payload: { bucket: body.bucket, secretStored: plaintext !== null } });
            const result = view(s, w, (await objectStorageConnectionRow(s, w, id))!);
            await finishIdempotent(s, p.subjectId, op, key, d, result);
            return result;
        },
        async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) { const row = await requireConnection(s, i, id, ctx); return row instanceof Denied ? row : view(s, i.principal.workspaceId, row); },
        async list(s: TenantSession, i: ResolvedIdentity, query: { limit?: number; cursor?: string }, ctx: IngestionContext) {
            const w = i.principal.workspaceId, rows = (await s.query<ObjectStorageConnectionRow>('SELECT * FROM dados.object_storage_connections WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at DESC, connection_id LIMIT 10001', [s.tenantId, w])).rows;
            if (rows.length > 10000)
                throw new Refusal(422, 'quota_exceeded');
            const items: ObjectStorageConnection[] = [];
            for (const row of rows)
                if ((await access(s, i, row.connection_id, 'read', ctx)).allow)
                    items.push(view(s, w, row));
            const limit = query.limit ?? 50;
            if (!Number.isInteger(limit) || limit < 1 || limit > 100)
                throw new Refusal(400, 'invalid_schema');
            const binding = { t: s.tenantId, w, u: i.principal.subjectId, p: await currentPolicyVersion(s, w, policy.versionKey), r: 'object-storage-connections', f: '' };
            const offset = query.cursor ? verifyCursor(policy.versionKey, 'workspace-cursor', query.cursor, binding, now().getTime()) : 0;
            return { items: items.slice(offset, offset + limit), nextCursor: items.length > offset + limit ? signCursor(policy.versionKey, 'workspace-cursor', binding, offset + limit, now().getTime() + 600000) : null };
        },
        async getOperation(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
            const row = (await s.query<ObjectStorageOperationRow>('SELECT * FROM dados.object_storage_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, i.principal.workspaceId, id])).rows[0];
            if (!row || row.kind === 'enumerate' || row.kind === 'pull')
                return hidden();
            const connection = await requireConnection(s, i, row.connection_id, ctx);
            if (connection instanceof Denied)
                return connection;
            // The listing and file are from whom you requested; another person with access to the connection sees only that there is the operation, never the result.
            if (row.principal.subjectId !== i.principal.subjectId)
                return hidden();
            if (!(await runs.getRun(s, i, row.run_id, ctx)).ok)
                return hidden();
            return operationView(s, i.principal.workspaceId, row);
        },
        /** Bytes from the read file, for normal upload. Only those who asked once; the temporary file exits the staging then. */
        async content(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
            const found = await this.getOperation(s, i, id, ctx);
            if (found instanceof Denied)
                return found;
            const w = i.principal.workspaceId, row = (await s.query<ObjectStorageOperationRow>('SELECT * FROM dados.object_storage_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3 FOR UPDATE', [s.tenantId, w, id])).rows[0]!;
            const staged = row.report?.staged as { key: string; size: number; sha256: string } | null | undefined;
            if (found.kind !== 'fetch' || found.state !== 'succeeded' || !staged || !options.gateway)
                return hidden();
            const bytes = Buffer.from(await options.gateway.readStaged(staged));
            await s.query("UPDATE dados.object_storage_operations SET report=jsonb_set(report,'{staged}','null'::jsonb) WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3", [s.tenantId, w, id]);
            await options.gateway.discardStaging({ tenantId: s.tenantId, workspaceId: w, runId: `objfetch-${id}`, attemptId: 'fetch' }).catch(() => 0);
            await record(s, { principal: i.principal, operation: 'object-storage.content.read', resource: { kind: 'object-storage-operation', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { size: bytes.length } });
            return { bytes, sha256: staged.sha256 };
        },
        async submit(s: TenantSession, i: ResolvedIdentity, id: string, kind: 'test' | 'list' | 'fetch', request: unknown, key: string, revision: number, ctx: IngestionContext) {
            const row = await requireConnection(s, i, id, ctx, 'execute');
            if (row instanceof Denied)
                return row;
            const p = i.principal, w = p.workspaceId;
            if (row.revision !== revision)
                throw new Refusal(409, 'revision_conflict');
            const body = validatedRequest<{ prefix?: string; continuationToken?: string; key?: string; head?: boolean }>(kind === 'test' ? 'ObjectStorageTestRequest' : kind === 'list' ? 'ObjectStorageListRequest' : 'ObjectStorageFetchRequest', request);
            const operation = `object-storage.${kind}.submit`, d = digest({ workspaceId: w, id, revision, body }), started = await beginIdempotent<ObjectStorageOperation>(s, p.subjectId, operation, key, d);
            if (started.replay) {
                if (!(await runs.getRun(s, i, started.replay.run.id, ctx)).ok)
                    return hidden();
                return started.replay;
            }
            if (!options.enabled)
                throw new Refusal(503, 'dependency_unavailable');
            const config = functionConfig(row.spec, kind, kind === 'list' ? { prefix: body.prefix ?? '', token: body.continuationToken ?? null } : kind === 'fetch' ? { key: body.key, ...(body.head ? { head: true } : {}) } : {});
            const content = objectStorageDefinition(row.spec.secretAccessKey), definition = await ensureObjectStorageDefinition(s, p, ctx.requestId, content);
            const result = await runs.submit(s, i, { definition, runtime: await databaseRuntimeRef(s,w), inputs: [], parameters: { config: { type: 'string', value: JSON.stringify(config) } }, budget: { cpuMillis: 30000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 } }, { key: `object-storage-${randomUUID()}`, requestId: ctx.requestId });
            if (!result.ok)
                throw result.refusal;
            const opId = randomUUID();
            await s.query('INSERT INTO dados.object_storage_operations(tenant_id,workspace_id,operation_id,connection_id,connection_revision,kind,request,principal,run_id,definition_digest,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11)', [s.tenantId, w, opId, id, revision, kind, JSON.stringify({ ...body, config }), JSON.stringify(p), result.value.run.ref.id, contentDigest(content), now()]);
            await record(s, { principal: p, operation, resource: { kind: 'object-storage-operation', id: opId }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { connection: id, run: result.value.run.ref.id } });
            const created = await operationView(s, w, (await objectStorageOperationOfRun(s, w, result.value.run.ref.id))!);
            await finishIdempotent(s, p.subjectId, operation, key, d, created);
            return created;
        },
        /** Called by the dispatcher before the execution commit: check the report, save the file in the staging and keep only the metadata. */
        async acceptResult(s: TenantSession, w: string, runId: string, attemptId: string, spec: ExecutionSpec, value: unknown) {
            const row = await objectStorageOperationOfRun(s, w, runId);
            if (!row)
                return false;
            if (row.definition_digest !== spec.definitionDigest)
                throw new Refusal(403, 'forbidden');
            const report = value as Record<string, any>;
            if (!report || typeof report !== 'object' || !outcomes.includes(report.outcome))
                throw new Refusal(400, 'invalid_schema');
            const keys = Object.keys(report).sort().join();
            const stored: Record<string, unknown> = { outcome: report.outcome };
            if (report.outcome === 'ok') {
                if (row.kind === 'test') {
                    if (keys !== 'outcome')
                        throw new Refusal(400, 'invalid_schema');
                }
                else if (row.kind === 'list') {
                    if (keys !== 'listing,outcome' || !isValid('ObjectStorageListing', report.listing))
                        throw new Refusal(400, 'invalid_schema');
                    stored.listing = report.listing;
                }
                else {
                    if (keys !== 'content,fetched,outcome' || !isValid('ObjectStorageFetched', report.fetched) || typeof report.content !== 'string' || report.fetched.key !== row.request.key)
                        throw new Refusal(400, 'invalid_schema');
                    const bytes = Buffer.from(report.content, 'base64');
                    if (bytes.length === 0 || bytes.length > OBJECT_STORAGE_MAX_BYTES || bytes.length !== report.fetched.size || createHash('sha256').update(bytes).digest('hex') !== report.fetched.sha256 || !options.gateway)
                        throw new Refusal(400, 'invalid_schema');
                    const object = await options.gateway.putStaged({ tenantId: s.tenantId, workspaceId: w, runId: `objfetch-${row.operation_id}`, attemptId: 'fetch' }, 'file', bytes, report.fetched.sha256);
                    stored.fetched = report.fetched;
                    stored.staged = { key: object.key, size: object.size, sha256: object.sha256 };
                }
            }
            else if (keys !== 'outcome')
                throw new Refusal(400, 'invalid_schema');
            const run = await selectRun(s, w, runId);
            if (!run || !(await selectAttempts(s, w, runId)).some(a => a.attempt_id === attemptId && a.fencing_token === run.fencing_counter && a.state === 'running') || run.state !== 'running')
                throw new Refusal(409, 'fence_stale');
            await s.query('UPDATE dados.object_storage_operations SET report=$4::jsonb,report_attempt_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, w, row.operation_id, JSON.stringify(stored), attemptId]);
            return true;
        },
    };
}
export type ObjectStorageService = ReturnType<typeof createObjectStorageService>;
