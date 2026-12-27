import { compareWatermarks } from './database-watermark.ts';
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, hidden, unwrap, beginIdempotent, finishIdempotent, schemaResourceId } from '@datacube/catalog';
import { Refusal, assertValid, digest, canonical, isValid } from '@datacube/contracts-ts';
import type { ODataConnectionRequest, ODataConnectionPasswordRequest, ODataConnection, SecretRef, ODataIngestionRequest, ODataOperation, ODataSourceTable, ExecutionSpec, LogicalColumn, Principal, TypedValue, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, publishPolicy, currentPolicyVersion, ensureOwnerRead } from '@datacube/policy';
import { selectRun, selectAttempts, terminalRunStates, contentDigest, databaseRuntimeRef } from '@datacube/runs';
import { signCursor, verifyCursor } from '../../search/src/index.ts';
import { validatedRequest } from './model.ts';
import type { IngestionServiceOptions } from './service.ts';
import type { IngestionContext } from './runtime.ts';
import { destinationFor } from './database-egress.ts';
import type { DatabaseDestination } from './database-egress.ts';
import { odataDefinition, ensureODataDefinition } from './odata-definition.ts';
/** What the service needs from the vault (platform/secrets): record the password entered and revoke the changed review. */
export interface PasswordVault {
    readonly isOpen: boolean;
    put(session: TenantSession, ctx: { actor: Principal; requestId: string }, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
    revoke(session: TenantSession, ctx: { actor: Principal; requestId: string }, workspaceId: string, ref: SecretRef): Promise<boolean>;
}
/** Connection as it is stored: the password is always a reference to the vault, never the text. */
export type StoredConnectionSpec = Omit<ODataConnectionRequest, 'password'> & { password: SecretRef };
export interface ODataOptions extends Pick<IngestionServiceOptions, 'catalog' | 'runs' | 'policy' | 'now'> {
    destinations: readonly DatabaseDestination[];
    enabled: boolean;
    /** Safe deposit box to record the password entered (POST and PUT password). Without it, only SecretRef; password in text answers 503. */
    secrets?: PasswordVault;
}
/** Secret id that the server saves to the connection password (a revision by exchange). */
export const connectionSecretId = (connectionId: string) => `odataconn-${connectionId}`;
export interface ODataConnectionRow {
    connection_id: string;
    spec: StoredConnectionSpec;
    owner_subject_id: string;
    revision: number;
    created_at: Date;
}
export interface ODataOperationRow {
    operation_id: string;
    connection_id: string;
    connection_revision: number;
    kind: 'test' | 'ingestion';
    request: Record<string, any>;
    principal: Principal;
    run_id: string;
    definition_digest: string;
    dataset_id: string | null;
    stream_key: string | null;
    prior_watermark: TypedValue | null;
    report: Record<string, any> | null;
    report_attempt_id: string | null;
    created_at: Date;
}
export const odataRef = (s: TenantSession, w: string, kind: string, id: string, version = '1') => ({ tenantId: s.tenantId, workspaceId: w, kind, id, version });
export async function odataConnectionRow(s: TenantSession, w: string, id: string) { return (await s.query<ODataConnectionRow>('SELECT * FROM dados.odata_connections WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3', [s.tenantId, w, id])).rows[0] ?? null; }
export async function odataOperationOfRun(s: TenantSession, w: string, run: string) { return (await s.query<ODataOperationRow>('SELECT * FROM dados.odata_operations WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3', [s.tenantId, w, run])).rows[0] ?? null; }
const view = (s: TenantSession, w: string, row: ODataConnectionRow): ODataConnection => assertValid('ODataConnection', { ref: odataRef(s, w, 'odata-connection', row.connection_id, String(row.revision)), ...row.spec, ownerSubjectId: row.owner_subject_id, revision: row.revision, createdAt: row.created_at.toISOString() });
export function createODataService(options: ODataOptions) {
    const now = options.now ?? (() => new Date()), { catalog, runs, policy } = options;
    async function access(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: IngestionContext) { const { decision } = await decideAndAudit(s, i, { resource: odataRef(s, i.principal.workspaceId, 'connector', id), operation, purpose: i.principal.purpose }, ctx, { ...policy, now }); return decision; }
    async function requireConnection(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext, op = 'read') {
        const row = await odataConnectionRow(s, i.principal.workspaceId, id);
        if (!row || !(await access(s, i, id, 'read', ctx)).allow)
            return hidden();
        if (op !== 'read' && !(await access(s, i, id, op, ctx)).allow)
            return hidden();
        return row;
    }
    async function operationView(s: TenantSession, w: string, row: ODataOperationRow): Promise<ODataOperation> {
        const run = await selectRun(s, w, row.run_id);
        let state: ODataOperation['state'] = 'queued', snapshot: SnapshotRef | null = null;
        let failureCode: ODataOperation['failureCode'] = null;
        if (run && terminalRunStates.has(run.state)) {
            state = run.state === 'succeeded' ? 'succeeded' : 'failed';
            failureCode = state === 'failed' ? 'execution_failed' : null;
            if (state === 'succeeded' && row.dataset_id) {
                const receipt = await catalog.receiptOfRun(s, w, row.dataset_id, row.run_id);
                snapshot = receipt?.outputs[0] ?? null;
                if (!snapshot || receipt?.attemptId !== row.report_attempt_id) {
                    state = 'failed';
                    failureCode = 'snapshot_unconfirmed';
                    snapshot = null;
                }
            }
            if (state === 'succeeded' && (!row.report || run.receipt?.attemptId !== row.report_attempt_id)) {
                state = 'failed';
                failureCode = 'snapshot_unconfirmed';
                snapshot = null;
            }
        }
        else if (run && !['accepted', 'queued'].includes(run.state))
            state = 'running';
        return assertValid('ODataOperation', { ref: odataRef(s, w, 'odata-ingestion', row.operation_id), connection: odataRef(s, w, 'odata-connection', row.connection_id, String(row.connection_revision)), kind: row.kind, state, run: odataRef(s, w, 'run', row.run_id), revision: 1, target: row.dataset_id ? odataRef(s, w, 'dataset', row.dataset_id) : null, snapshot, watermark: state === 'succeeded' ? row.report?.watermark ?? null : null, rows: state === 'succeeded' ? row.report?.rows ?? null : null, failureCode, createdAt: row.created_at.toISOString() });
    }
    async function discovery(s: TenantSession, w: string, row: ODataConnectionRow) {
        const found = (await s.query<ODataOperationRow>("SELECT * FROM dados.odata_operations WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3 AND connection_revision=$4 AND kind='test' ORDER BY sequence DESC LIMIT 1", [s.tenantId, w, row.connection_id, row.revision])).rows[0];
        if (!found || (await operationView(s, w, found)).state !== 'succeeded')
            throw new Refusal(409, 'invalid_transition', [{ field: 'connection.test', reason: 'required' }]);
        return { operation: found.operation_id, tables: found.report!.tables as ODataSourceTable[] };
    }
    async function page<T>(s: TenantSession, i: ResolvedIdentity, items: T[], query: {
        limit?: number;
        cursor?: string;
    }, resource: string, filter: string) {
        const limit = query.limit ?? 50;
        if (!Number.isInteger(limit) || limit < 1 || limit > 100)
            throw new Refusal(400, 'invalid_schema');
        const binding = { t: s.tenantId, w: i.principal.workspaceId, u: i.principal.subjectId, p: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), r: resource, f: filter };
        const offset = query.cursor ? verifyCursor(policy.versionKey, 'workspace-cursor', query.cursor, binding, now().getTime()) : 0;
        return { items: items.slice(offset, offset + limit), nextCursor: items.length > offset + limit ? signCursor(policy.versionKey, 'workspace-cursor', binding, offset + limit, now().getTime() + 600000) : null };
    }
    /** Saves the password entered into the vault and gives the connection owner the use (`use`) of exactly that secret; it returns only the reference. */
    async function storeConnectionPassword(s: TenantSession, p: Principal, w: string, connectionId: string, revision: string, password: string, ctx: IngestionContext): Promise<SecretRef> {
        const vault = options.secrets;
        if (!vault?.isOpen)
            throw new Refusal(503, 'dependency_unavailable');
        const id = connectionSecretId(connectionId);
        const ref = await vault.put(s, { actor: p, requestId: ctx.requestId }, { workspaceId: w, id, revision, value: password });
        if (revision === '1')
            await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: `owner-secret-${connectionId}`, workspaceId: w, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'secret', id }, operations: ['use'] });
        return ref;
    }
    return {
        options, operationView,
        async create(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: IngestionContext) {
            const input = validatedRequest<ODataConnectionRequest>('ODataConnectionRequest', request), p = i.principal, w = p.workspaceId;
            let decodedPath: string;
            try { decodedPath=decodeURIComponent(input.path); } catch { throw new Refusal(400,'invalid_schema'); }
            if (!/^\/(?!\/)[A-Za-z0-9_./~%!-]*$/.test(input.path) || decodedPath.split('/').some(part => part === '.' || part === '..') || /[?#\\\x00-\x1f]/.test(decodedPath)) throw new Refusal(400, 'invalid_schema');
            const plaintext = typeof input.password === 'string' ? input.password : null;
            const decision = await access(s, i, w, 'create', ctx);
            if (!decision.allow)
                return new Denied(403, 'forbidden');
            if (typeof input.password !== 'string' && (input.password.provider !== 'local' || input.password.id.startsWith('__') || input.password.id.startsWith('provider.')))
                throw new Refusal(400, 'invalid_schema');
            if (plaintext !== null && !options.secrets?.isOpen)
                throw new Refusal(503, 'dependency_unavailable');
            // Password text never enters the idempotence digest, nor log, audit or error: only the tag from which it came in text.
            const body = { ...input, password: plaintext !== null ? { provider: 'local', id: '-', revision: '-' } : input.password } as StoredConnectionSpec;
            if (destinationFor(options.destinations, body.host, body.port)?.tls !== body.tls)
                throw new Refusal(403, 'forbidden', [{ field: 'host', reason: 'denied' }]);
            const d = digest({ workspaceId: w, body }), op = 'odata.connection.create', started = await beginIdempotent<ODataConnection>(s, p.subjectId, op, key, d);
            if (started.replay) {
                const current = await requireConnection(s, i, started.replay.ref.id, ctx);
                return current instanceof Denied ? current : view(s, w, current);
            }
            const id = randomUUID();
            if (plaintext !== null)
                body.password = await storeConnectionPassword(s, p, w, id, '1', plaintext, ctx);
            await s.query('INSERT INTO dados.odata_connections(tenant_id,workspace_id,connection_id,spec,owner_subject_id,created_at) VALUES($1,$2,$3,$4::jsonb,$5,$6)', [s.tenantId, w, id, JSON.stringify(body), p.subjectId, now()]);
            await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: `owner-db-${id}`, workspaceId: w, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'connector', id }, operations: ['read', 'execute'] });
            await record(s, { principal: p, operation: op, resource: { kind: 'odata-connection', id }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, payload: { protocol: 'odata', passwordStored: plaintext !== null } });
            const result = view(s, w, (await odataConnectionRow(s, w, id))!);
            await finishIdempotent(s, p.subjectId, op, key, d, result);
            return result;
        },
        /** PUT /v1/odata-connections/{id}/password: new password revision in the vault, in the same transaction; only the owner (or who has `write`) swaps, with If-Match of the connection. */
        async changePassword(s: TenantSession, i: ResolvedIdentity, id: string, request: unknown, revision: number, key: string, ctx: IngestionContext) {
            const body = validatedRequest<ODataConnectionPasswordRequest>('ODataConnectionPasswordRequest', request), p = i.principal, w = p.workspaceId;
            const row = await requireConnection(s, i, id, ctx);
            if (row instanceof Denied)
                return row;
            if (row.owner_subject_id !== p.subjectId && !(await access(s, i, id, 'write', ctx)).allow)
                return new Denied(403, 'forbidden');
            if (!options.secrets?.isOpen)
                throw new Refusal(503, 'dependency_unavailable');
            const op = 'odata.connection.password', d = digest({ workspaceId: w, id, revision }), started = await beginIdempotent<ODataConnection>(s, p.subjectId, op, key, d);
            if (started.replay)
                return started.replay;
            if (row.revision !== revision)
                throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
            const previous = row.spec.password, secretId = connectionSecretId(id);
            const managed = previous.provider === 'local' && previous.id === secretId;
            const next = managed && /^[0-9]{1,9}$/.test(previous.revision) ? String(Number(previous.revision) + 1) : '1';
            const ref = await storeConnectionPassword(s, p, w, id, managed ? next : '1', body.password, ctx);
            await s.query("UPDATE dados.odata_connections SET spec=jsonb_set(spec,'{password}',$4::jsonb), revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3", [s.tenantId, w, id, JSON.stringify(ref)]);
            // The previous revision of a password saved by the server ceases to be valid (the exchange is rotation); user reference (SecretRef) is not ours to revoke.
            if (managed)
                await options.secrets.revoke(s, { actor: p, requestId: ctx.requestId }, w, previous);
            await record(s, { principal: p, operation: op, resource: { kind: 'odata-connection', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { revision: revision + 1 } });
            const result = view(s, w, (await odataConnectionRow(s, w, id))!);
            await finishIdempotent(s, p.subjectId, op, key, d, result);
            return result;
        },
        async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) { const row = await requireConnection(s, i, id, ctx); return row instanceof Denied ? row : view(s, i.principal.workspaceId, row); },
        async list(s: TenantSession, i: ResolvedIdentity, query: {
            limit?: number;
            cursor?: string;
        }, ctx: IngestionContext) {
            const w = i.principal.workspaceId, rows = (await s.query<ODataConnectionRow>('SELECT * FROM dados.odata_connections WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY connection_id LIMIT 10001', [s.tenantId, w])).rows;
            if (rows.length > 10000)
                throw new Refusal(422, 'quota_exceeded');
            const items: ODataConnection[] = [];
            for (const row of rows)
                if ((await access(s, i, row.connection_id, 'read', ctx)).allow)
                    items.push(view(s, w, row));
            return page(s, i, items, query, 'odata-connections', '');
        },
        async schemas(s: TenantSession, i: ResolvedIdentity, id: string, query: {
            limit?: number;
            cursor?: string;
            schema?: string;
        }, ctx: IngestionContext) { const row = await requireConnection(s, i, id, ctx); if (row instanceof Denied)
            return row; const found = await discovery(s, i.principal.workspaceId, row); const items = query.schema === undefined ? [...new Set(found.tables.map(t => t.schema))].sort() : found.tables.filter(t => t.schema === query.schema); return page<string | ODataSourceTable>(s, i, items, query, `db-discovery:${id}:${found.operation}`, query.schema ?? ''); },
        async getOperation(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
            const row = (await s.query<ODataOperationRow>('SELECT * FROM dados.odata_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, i.principal.workspaceId, id])).rows[0];
            if (!row)
                return hidden();
            const connection = await requireConnection(s, i, row.connection_id, ctx);
            if (connection instanceof Denied)
                return connection;
            if (row.dataset_id) {
                const allowed = await catalog.getAsset(s, i, row.dataset_id, ctx);
                if (allowed instanceof Denied)
                    return allowed;
            }
            const runAccess = await runs.getRun(s, i, row.run_id, ctx);
            if (!runAccess.ok)
                return hidden();
            const result = await operationView(s, i.principal.workspaceId, row);
            if (row.dataset_id && result.state === 'succeeded') {
                const access = await catalog.datasetAccess(s, i, row.dataset_id, ctx);
                if (access instanceof Denied || !access.unrestricted)
                    return hidden();
            }
            return result;
        },
        async submit(s: TenantSession, i: ResolvedIdentity, id: string, kind: 'test' | 'ingestion', request: unknown, key: string, revision: number, ctx: IngestionContext) {
            const row = await requireConnection(s, i, id, ctx, 'execute');
            if (row instanceof Denied)
                return row;
            const p = i.principal, w = p.workspaceId;
            if (row.revision !== revision)
                throw new Refusal(409, 'revision_conflict');
            const body = kind === 'test' ? validatedRequest<Record<string, never>>('ODataTestRequest', request) : validatedRequest<ODataIngestionRequest>('ODataIngestionRequest', request);
            const operation = `odata.${kind}.submit`, d = digest({ workspaceId: w, id, revision, body }), started = await beginIdempotent<ODataOperation>(s, p.subjectId, operation, key, d);
            if (started.replay) {
                if (!(await runs.getRun(s, i, started.replay.run.id, ctx)).ok)
                    return hidden();
                if (started.replay.target) {
                    const allowed = await catalog.getAsset(s, i, started.replay.target.id, ctx);
                    if (allowed instanceof Denied)
                        return allowed;
                }
                return started.replay;
            }
            const destination = destinationFor(options.destinations, row.spec.host, row.spec.port);
            if (!options.enabled || !destination || destination.tls !== row.spec.tls)
                throw new Refusal(503, 'dependency_unavailable');
            let createdDataset = false;
            let dataset: string | null = null, stream: string | null = null, watermark: TypedValue | null = null, columns: LogicalColumn[] = [];
            const config: Record<string, any> = { operation: kind, host: row.spec.host, port: row.spec.port, path: row.spec.path, username: row.spec.username, passwordId: row.spec.password.id, tls: destination.tls };
            let output: Parameters<typeof odataDefinition>[1];
            if (kind === 'ingestion') {
                const b = body as ODataIngestionRequest, found = await discovery(s, w, row), table = found.tables.find(t => t.schema === b.sourceSchema && t.name === b.sourceTable);
                if (!table)
                    throw new Refusal(404, 'not_found');
                columns = table.columns;
                if (b.watermarkColumn !== undefined || b.mode === 'incremental') {
                    const c = columns.find(c => c.name === b.watermarkColumn);
                    if (!c || c.nullable || !['integer', 'decimal', 'timestamp'].includes(c.type))
                        throw new Refusal(422, 'capability_unsupported', [{ field: 'watermarkColumn', reason: 'unsupported' }]);
                }
                // A destination and a stream in each transaction; competitors do not admit old bases.
                await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`odata-target:${s.tenantId}:${w}:${canonical(b.target)}`]);
                const previous = (await s.query<ODataOperationRow>("SELECT * FROM dados.odata_operations WHERE tenant_id=$1 AND workspace_id=$2 AND kind='ingestion' AND request->'target'=$3::jsonb ORDER BY sequence DESC", [s.tenantId, w, JSON.stringify(b.target)])).rows;
                for (const prior of previous) {
                    const status = await operationView(s, w, prior);
                    if (['queued', 'running'].includes(status.state))
                        throw new Refusal(409, 'invalid_transition');
                }
                stream = digest({ connection: id, sourceSchema: b.sourceSchema, sourceTable: b.sourceTable, target: b.target, watermarkColumn: b.watermarkColumn ?? null });
                const prior = previous.find(prior => prior.stream_key === stream);
                const latestSuccess = [];
                for (const item of previous) {
                    const status = await operationView(s, w, item);
                    if (status.state === 'succeeded') {
                        latestSuccess.push({ item, status });
                        break;
                    }
                }
                if (b.mode === 'incremental' && latestSuccess.length && latestSuccess[0]!.item.stream_key !== stream)
                    throw new Refusal(409, 'revision_conflict', [{ field: 'watermark', reason: 'conflict' }]);
                if (b.mode === 'incremental' && prior) {
                    for (const previousRow of previous.filter(prior => prior.stream_key === stream)) {
                        const status = await operationView(s, w, previousRow);
                        if (status.state === 'succeeded') {
                            watermark = status.watermark;
                            break;
                        }
                    }
                }
                if (await catalog.tableExists(s, w, b.target))
                    dataset = unwrap(await catalog.tableDataset(s, i, b.target, b.mode === 'full' ? 'replace_snapshot' : 'write', ctx)).datasetId;
                else {
                    if (!await catalog.schemaExists(s, w, b.target.catalog, b.target.schema))
                        throw new Refusal(404, 'not_found');
                    const { decision } = await decideAndAudit(s, i, { resource: odataRef(s, w, 'schema', schemaResourceId(b.target.catalog, b.target.schema)), operation: 'create', purpose: p.purpose }, ctx, policy);
                    if (!decision.allow)
                        return new Denied(403, 'forbidden');
                    const asset = unwrap(await catalog.createAsset(s, i, { parent: null, kind: 'dataset', name: b.target.table, classification: 'internal' }, `odata-dataset-${digest({ id, key }).slice(7, 39)}`, ctx));
                    dataset = asset.ref.id;
                    createdDataset = true;
                    await catalog.registerTable(s, w, { ...b.target, datasetId: dataset, createdBy: p.subjectId, now: now(),ownershipActor:p,requestId:ctx.requestId });
                }
                if (createdDataset)
                    await ensureOwnerRead(s, { actor: p, requestId: ctx.requestId }, { workspaceId: w, datasetId: dataset, subject: { kind: p.subjectKind, id: p.subjectId }, columns: columns.map(c => c.name) });
                const head = await catalog.datasetHeadDetail(s, w, dataset);
                if (head && canonical(head.schema.columns) !== canonical(columns))
                    throw new Refusal(409, 'revision_conflict', [{ field: 'schema', reason: 'conflict' }]);
                if (b.mode === 'incremental' && head) {
                    const latest = latestSuccess[0];
                    if (!latest || !latest.status.watermark && latest.status.rows !== 0 || latest.status.snapshot?.snapshotId !== head.snapshot.snapshotId)
                        throw new Refusal(409, 'revision_conflict', [{ field: 'watermark', reason: 'conflict' }]);
                }
                output = { dataset, schema: { columns, schemaVersion: head?.schema.schemaVersion ?? '1.0' }, operation: b.mode === 'full' ? 'replace_snapshot' : 'append' };
                Object.assign(config, b, { dataset, columns, watermark });
            }
            const content = odataDefinition(row.spec.password, output), definition = await ensureODataDefinition(s, p, ctx.requestId, content);
            const result = await runs.submit(s, i, { definition, runtime: await databaseRuntimeRef(s,w), inputs: [], parameters: { config: { type: 'string', value: JSON.stringify(config) } }, budget: { cpuMillis: 30000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 } }, { key: `odata-${randomUUID()}`, requestId: ctx.requestId });
            if (!result.ok)
                throw result.refusal;
            const opId = randomUUID();
            await s.query('INSERT INTO dados.odata_operations(tenant_id,workspace_id,operation_id,connection_id,connection_revision,kind,request,principal,run_id,definition_digest,dataset_id,stream_key,prior_watermark,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13::jsonb,$14)', [s.tenantId, w, opId, id, revision, kind, JSON.stringify({ ...body, config }), JSON.stringify(p), result.value.run.ref.id, contentDigest(content), dataset, stream, JSON.stringify(watermark), now()]);
            await record(s, { principal: p, operation, resource: { kind: 'odata-ingestion', id: opId }, decision: 'allowed', policyVersion: (await currentPolicyVersion(s, w, policy.versionKey)), requestId: ctx.requestId, payload: { connection: id, run: result.value.run.ref.id } });
            const created = await operationView(s, w, (await odataOperationOfRun(s, w, result.value.run.ref.id))!);
            await finishIdempotent(s, p.subjectId, operation, key, d, created);
            return created;
        },
        async acceptResult(s: TenantSession, w: string, runId: string, attemptId: string, spec: ExecutionSpec, value: unknown) {
            const row = await odataOperationOfRun(s, w, runId);
            if (!row)
                return;
            if (row.definition_digest !== spec.definitionDigest)
                throw new Refusal(403, 'forbidden');
            const report = value as Record<string, unknown>;
            if (!report || typeof report !== 'object')
                throw new Refusal(400, 'invalid_schema');
            if (row.kind === 'test') {
                if (Object.keys(report).join() !== 'tables' || !Array.isArray(report.tables) || report.tables.length > 1000 || report.tables.some(t => !isValid('ODataSourceTable', t)))
                    throw new Refusal(400, 'invalid_schema');
            }
            else {
                if (Object.keys(report).sort().join() !== 'rows,watermark' || !Number.isSafeInteger(report.rows) || Number(report.rows) < 0 || Number(report.rows) > 100000 || report.watermark !== null && !isValid('TypedValue', report.watermark))
                    throw new Refusal(400, 'invalid_schema');
            }
            if (row.kind === 'ingestion') {
                const config = row.request.config;
                const c = (config.columns as LogicalColumn[]).find(c => c.name === config.watermarkColumn);
                if (c) {
                    if (!report.watermark || typeof report.watermark !== 'object' || (report.watermark as TypedValue).type !== c.type) {
                        if (Number(report.rows) !== 0 || row.prior_watermark !== null)
                            throw new Refusal(400, 'invalid_schema');
                    }
                    else if (row.prior_watermark) {
                        const comparison = compareWatermarks(report.watermark as TypedValue, row.prior_watermark);
                        if (comparison < 0 || Number(report.rows) > 0 && config.mode === 'incremental' && comparison <= 0)
                            throw new Refusal(409, 'revision_conflict');
                    }
                }
                else if (report.watermark !== null)
                    throw new Refusal(400, 'invalid_schema');
            }
            const run = await selectRun(s, w, runId);
            if (!run || !(await selectAttempts(s, w, runId)).some(a => a.attempt_id === attemptId && a.fencing_token === run.fencing_counter && a.state === 'running') || run.state !== 'running')
                throw new Refusal(409, 'fence_stale');
            await s.query('UPDATE dados.odata_operations SET report=$4::jsonb,report_attempt_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, w, row.operation_id, JSON.stringify(report), attemptId]);
        }
    };
}
export type ODataService = ReturnType<typeof createODataService>;
