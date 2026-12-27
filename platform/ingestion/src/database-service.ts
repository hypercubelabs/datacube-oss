import { compareWatermarks } from './database-watermark.ts';
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, hidden, unwrap, beginIdempotent, finishIdempotent, schemaResourceId } from '@datacube/catalog';
import { Refusal, assertValid, digest, canonical, isValid } from '@datacube/contracts-ts';
import type { DatabaseConnectionRequest, DatabaseConnectionUpdateRequest, DatabaseConnectionPasswordRequest, DatabaseConnection, SecretRef, DatabaseIngestionRequest, DatabaseOperation, DatabaseSourceTable, ExecutionSpec, LogicalColumn, Principal, Problem, TypedValue, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, decideCatalogAndAudit, publishPolicy, currentPolicyVersion, ensureOwnerRead } from '@datacube/policy';
import { selectRun, selectAttempts, terminalRunStates, contentDigest, databaseRuntimeRef } from '@datacube/runs';
import { expandResult } from '@datacube/queries';
import { catalogExecutionPolicyVersion } from '@datacube/policy';
import { executionIdentity } from './runtime.ts';
import { ResultRejected } from './hooks.ts';
import { signCursor, verifyCursor } from '../../search/src/index.ts';
import { validatedRequest } from './model.ts';
import type { IngestionServiceOptions } from './service.ts';
import type { IngestionContext } from './runtime.ts';
import { isSaasDriver, resolveDestination, saasDestination, snowflakeHost } from './database-egress.ts';
import type { DatabaseDestination } from './database-egress.ts';
import { databaseDefinition, ensureDatabaseDefinition } from './database-definition.ts';
import { isVendorDriver, vendorDriverStatus, vendorWorkerConfig } from './database-vendor-drivers.ts';
/** What the service needs from the vault (platform/secrets): record the password entered, revoke the changed review and know if the reference still exists. */
export interface PasswordVault {
    readonly isOpen: boolean;
    put(session: TenantSession, ctx: { actor: Principal; requestId: string }, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
    revoke(session: TenantSession, ctx: { actor: Principal; requestId: string }, workspaceId: string, ref: SecretRef): Promise<boolean>;
    exists?(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<boolean>;
}
/** Connection as it is stored: the password is always a reference to the vault, never the text; host and port always solved (derived in SaaS drivers). */
export type StoredConnectionSpec = Omit<DatabaseConnectionRequest, 'password' | 'host' | 'port'> & { host: string; port: number; password: SecretRef };
const GCP_PROJECT = /^([a-z0-9][a-z0-9.-]{0,62}:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const invalidField = (field: string, message: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }], { errorClass: 'invalid_parameter', message });
/**
 * Derive SaaS endpoints on the server (DAT-248, slice 6). Snowflake uses `account.snowflakecomputing.com`
 * with the account identifier. BigQuery uses Google's fixed host and the project specified in `database`.
 * Other drivers require host and port in the request.
 */
export function normalizeConnectionRequest(input: DatabaseConnectionRequest): Omit<DatabaseConnectionRequest, 'host' | 'port'> & { host: string; port: number } {
    if (input.driver === 'snowflake') {
        const host = snowflakeHost(input.account ?? '');
        if (!host) throw invalidField('account', '[ACCOUNT_INVALID] Use the Snowflake account identifier (for example myorg-myaccount or xy12345.us-east-1).');
        return { ...input, host, port: 443 };
    }
    if (input.driver === 'bigquery') {
        if (!GCP_PROJECT.test(input.database)) throw invalidField('database', '[PROJECT_INVALID] Use the Google Cloud project id (lowercase letters, digits and hyphens).');
        return { ...input, host: 'bigquery.googleapis.com', port: 443 };
    }
    if (input.host === undefined || input.port === undefined || input.username === undefined) throw new Refusal(400, 'invalid_schema', [{ field: 'host', reason: 'required' }]);
    return { ...input, host: input.host, port: input.port };
}
/**
 * * Typed form of credentials, checked in memory before going to the vault (never recorded, registered or returned): pair of keys requires a
 * PEM of passwordless private key; BigQuery requires the Google service account JSON file pointing to the fixed token emitter. Password has no shape.
 */
export function assertCredentialShape(auth: DatabaseConnectionRequest['auth'], text: string): void {
    if (auth === 'key_pair') {
        if (!/-----BEGIN (RSA |EC )?PRIVATE KEY-----[\s\S]+-----END (RSA |EC )?PRIVATE KEY-----\s*$/.test(text) || /ENCRYPTED PRIVATE KEY/.test(text))
            throw invalidField('password', '[CREDENTIAL_INVALID] Expected an unencrypted PEM private key (-----BEGIN PRIVATE KEY-----) for key pair authentication.');
        return;
    }
    if (auth === 'service_account_json') {
        let info: unknown;
        try { info = JSON.parse(text); } catch { info = null; }
        const key = info && typeof info === 'object' ? info as Record<string, unknown> : null;
        if (!key || key.type !== 'service_account' || typeof key.client_email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(key.client_email) || typeof key.private_key !== 'string' || !key.private_key.includes('PRIVATE KEY') || key.token_uri !== 'https://oauth2.googleapis.com/token')
            throw invalidField('password', '[CREDENTIAL_INVALID] Expected a Google service account JSON key (type service_account with client_email, private_key and token_uri).');
    }
}
/** Destination of a saved connection: derived from the driver in SaaS; administrative list or public IP in the others. undefined = destination_not_approved. */
export function connectionDestination(options: Pick<DatabaseOptions, 'destinations' | 'testLoopback'>, spec: Pick<StoredConnectionSpec, 'driver' | 'host' | 'port'>): DatabaseDestination | undefined {
    if (isSaasDriver(spec.driver)) return saasDestination(spec.driver, spec.host);
    const destination = resolveDestination(options.destinations, spec.host, spec.port, { testLoopback: options.testLoopback });
    // Teradata (CON-03): The driver only crosses the gateway by HTTPS/TLS (https_proxy); destination without TLS (internal network without encryption) does not serve it.
    return spec.driver === 'teradata' && destination?.tls !== true ? undefined : destination;
}
/** Base configuration that the worker receives (without secret: only the password id in the vault). In SaaS it takes account, warehouse, scroll and type of credentials. */
export function databaseWorkerConfig(spec: StoredConnectionSpec, destination: DatabaseDestination): Record<string, unknown> {
    const base: Record<string, unknown> = { driver: spec.driver, host: spec.host, port: spec.port, database: spec.database, username: spec.username ?? '', passwordId: spec.password.id, tls: destination.tls };
    if (isSaasDriver(spec.driver)) Object.assign(base, { auth: spec.auth, account: spec.account ?? null, warehouse: spec.warehouse ?? null, role: spec.role ?? null });
    return base;
}
/** The reason the administrator reads when the driver that Hypercube does not redistribute (Teradata) is not installed or changed. No folder path exits. */
export const driverNotInstalled = (driver: string): Refusal => new Refusal(422, 'capability_unsupported', [{ field: 'driver', reason: 'unsupported' }], { errorClass: 'invalid_parameter', message: `[DRIVER_NOT_INSTALLED] The ${driver} driver is licensed by its vendor and is not part of the Datacube runtime. An administrator must install it (connectors/database/install_vendor_driver.py) before this connection can be used.` });
/** Worker configuration of a connection: the unsecreted base and, on the drivers of the supplier, the installed version and the SHA-256 of each file (of the fixed list). Without the driver, 422 before any run. */
export function databaseWorkerConfigFor(options: Pick<DatabaseOptions, 'vendorDriversDir'>, spec: StoredConnectionSpec, destination: DatabaseDestination): Record<string, unknown> {
    const base = databaseWorkerConfig(spec, destination);
    if (!isVendorDriver(spec.driver)) return base;
    const status = vendorDriverStatus(options.vendorDriversDir, spec.driver);
    if (status.state !== 'installed' || status.version === null) throw driverNotInstalled(spec.driver);
    return { ...base, vendor: vendorWorkerConfig(spec.driver, status.version) };
}
/** Class of failure the worker returns (only the name, never the provider message) → Closed code of operation; the rest is execution_failed. */
const workerFailureCodes: Record<string, NonNullable<DatabaseOperation['failureCode']>> = { CredentialMissing: 'credential_missing', CredentialRejected: 'credential_rejected', AccountNotFound: 'account_not_found', EgressDenied: 'egress_denied', ProviderUnreachable: 'provider_unreachable', DriverUnavailable: 'driver_unavailable', DatabaseNotFound: 'database_not_found', TlsFailed: 'tls_failed', TlsRequired: 'tls_required', RowsLimit: 'rows_limit' };
export function databaseFailureCode(failure: Problem | null | undefined): NonNullable<DatabaseOperation['failureCode']> {
    const name = /^The function raised ([A-Za-z]+)\.$/.exec(failure?.message ?? '')?.[1];
    return name !== undefined && Object.hasOwn(workerFailureCodes, name) ? workerFailureCodes[name]! : 'execution_failed';
}
export interface DatabaseOptions extends Pick<IngestionServiceOptions, 'catalog' | 'runs' | 'policy' | 'now'> {
    destinations: readonly DatabaseDestination[];
    enabled: boolean;
    /** Drivers folder installed by the administrator (DATACUBE_DATABASE_VENDOR_DRIVERS): Teradata. Without it, these drivers are unavailable with the motive. */
    vendorDriversDir?: string;
    /** Only tests (NODE_ENV=test, DATACUBE_MANAGED_EGRESS_TEST_LOOPBACK=on): accepts 127.0.0.1 as the destination of the disposable database, outside the administrative list. */
    testLoopback?: boolean;
    /** Safe deposit box to record the password entered (POST and PUT password). Without it, only SecretRef; password in text answers 503. */
    secrets?: PasswordVault;
}
/** Secret id that the server saves to the connection password (a revision by exchange). */
export const connectionSecretId = (connectionId: string) => `dbconn-${connectionId}`;
export interface DatabaseConnectionRow {
    connection_id: string;
    spec: StoredConnectionSpec;
    owner_subject_id: string;
    revision: number;
    created_at: Date;
}
export interface DatabaseOperationRow {
    /** Line Workspace: the connection (the federated query of another workspace records the operation in the catalog's original workspace). */
    workspace_id: string;
    operation_id: string;
    connection_id: string;
    connection_revision: number;
    kind: 'test' | 'ingestion' | 'federated-query';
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
export const databaseRef = (s: TenantSession, w: string, kind: string, id: string, version = '1') => ({ tenantId: s.tenantId, workspaceId: w, kind, id, version });
export async function databaseConnectionRow(s: TenantSession, w: string, id: string) { return (await s.query<DatabaseConnectionRow>('SELECT * FROM dados.database_connections WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3', [s.tenantId, w, id])).rows[0] ?? null; }
export async function databaseOperationOfRun(s: TenantSession, w: string, run: string) {
    const own = (await s.query<DatabaseOperationRow>('SELECT * FROM dados.database_operations WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3', [s.tenantId, w, run])).rows[0];
    if (own) return own;
    // Federated query of a linked workspace (DAT-248, CON-05): run runs in the workspace of whom query and operation lives in the connection; run id is unique in the tenant.
    return (await s.query<DatabaseOperationRow>("SELECT * FROM dados.database_operations WHERE tenant_id=$1 AND run_id=$2 AND kind='federated-query'", [s.tenantId, run])).rows[0] ?? null;
}
const view = (s: TenantSession, w: string, row: DatabaseConnectionRow): DatabaseConnection => assertValid('DatabaseConnection', { ref: databaseRef(s, w, 'database-connection', row.connection_id, String(row.revision)), ...row.spec, ownerSubjectId: row.owner_subject_id, revision: row.revision, createdAt: row.created_at.toISOString() });
export function createDatabaseService(options: DatabaseOptions) {
    const now = options.now ?? (() => new Date()), { catalog, runs, policy } = options;
    async function access(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: IngestionContext) { const { decision } = await decideAndAudit(s, i, { resource: databaseRef(s, i.principal.workspaceId, 'connector', id), operation, purpose: i.principal.purpose }, ctx, { ...policy, now }); return decision; }
    async function requireConnection(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext, op = 'read') {
        const row = await databaseConnectionRow(s, i.principal.workspaceId, id);
        if (!row || !(await access(s, i, id, 'read', ctx)).allow)
            return hidden();
        if (op !== 'read' && !(await access(s, i, id, op, ctx)).allow)
            return hidden();
        return row;
    }
    async function operationView(s: TenantSession, w: string, row: DatabaseOperationRow): Promise<DatabaseOperation> {
        const run = await selectRun(s, w, row.run_id);
        let state: DatabaseOperation['state'] = 'queued', snapshot: SnapshotRef | null = null;
        let failureCode: DatabaseOperation['failureCode'] = null;
        if (run && terminalRunStates.has(run.state)) {
            state = run.state === 'succeeded' ? 'succeeded' : 'failed';
            failureCode = state === 'failed' ? databaseFailureCode(run.failure) : null;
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
        return assertValid('DatabaseOperation', { ref: databaseRef(s, w, 'database-ingestion', row.operation_id), connection: databaseRef(s, w, 'database-connection', row.connection_id, String(row.connection_revision)), kind: row.kind, state, run: databaseRef(s, w, 'run', row.run_id), revision: 1, target: row.dataset_id ? databaseRef(s, w, 'dataset', row.dataset_id) : null, snapshot, watermark: state === 'succeeded' ? row.report?.watermark ?? null : null, rows: state === 'succeeded' ? row.report?.rows ?? null : null, failureCode, createdAt: row.created_at.toISOString() });
    }
    async function discovery(s: TenantSession, w: string, row: DatabaseConnectionRow) {
        const found = (await s.query<DatabaseOperationRow>("SELECT * FROM dados.database_operations WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3 AND connection_revision=$4 AND kind='test' ORDER BY sequence DESC LIMIT 1", [s.tenantId, w, row.connection_id, row.revision])).rows[0];
        if (!found || (await operationView(s, w, found)).state !== 'succeeded')
            throw new Refusal(409, 'invalid_transition', [{ field: 'connection.test', reason: 'required' }]);
        return { operation: found.operation_id, tables: found.report!.tables as DatabaseSourceTable[] };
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
    /**
     * Federated query results (DAT-248, CON-05). The worker returns a CompactResult with planned columns
     * and rows of text, booleans or nulls. In the acceptance transaction, Catalog stores it in dados.results
     * as a derived result with no inputs, keyed by the run ID and readable only by the requester.
     * Recheck SELECT on the foreign table as the execution principal. If revoked, discard the result and fail the run.
     */
    async function acceptFederatedResult(s: TenantSession, w: string, runId: string, attemptId: string, row: DatabaseOperationRow, report: Record<string, unknown>) {
        const config = row.request.config as { columns: LogicalColumn[] }, table = row.request.table as { workspaceId: string; datasetId: string };
        // Wrong way of the result is function error (ResultRejected): run fails without another attempt; repeat would only run the same SELECT again on the client database.
        if (Object.keys(report).sort().join() !== 'columns,rows' || canonical(report.columns) !== canonical(config.columns))
            throw new ResultRejected();
        let expanded: ReturnType<typeof expandResult>;
        try { expanded = expandResult(report); }
        catch (error) { if (error instanceof Refusal) throw new ResultRejected(); throw error; }
        if (expanded.rows.length > 100000)
            throw new ResultRejected();
        const run = await selectRun(s, w, runId);
        if (!run || !(await selectAttempts(s, w, runId)).some(a => a.attempt_id === attemptId && a.fencing_token === run.fencing_counter && a.state === 'running') || run.state !== 'running')
            throw new Refusal(409, 'fence_stale');
        const identity = await executionIdentity(s, run.spec.principal, now());
        if (!identity)
            throw new Refusal(403, 'forbidden');
        const requestId = `federated-${attemptId}`;
        const { decision } = await decideCatalogAndAudit(s, identity, { resource: databaseRef(s, table.workspaceId, 'dataset', table.datasetId, 'current'), operation: 'read', purpose: identity.principal.purpose }, { requestId }, { ...policy, now });
        if (!decision.allow)
            throw new Refusal(403, 'forbidden');
        const policyVersion = await catalogExecutionPolicyVersion(s, identity, [], policy.versionKey);
        const stored = await catalog.storeDerivedResult(s, identity, { resultId: runId, run: databaseRef(s, w, 'run', runId), sources: [], schema: expanded.schema, rows: expanded.rows, policyVersion, ttlSeconds: 3600 }, { requestId });
        if (stored instanceof Denied)
            throw stored.refusal;
        await s.query('UPDATE dados.database_operations SET report=$4::jsonb,report_attempt_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, row.workspace_id, row.operation_id, JSON.stringify({ rows: expanded.rows.length }), attemptId]);
    }
    return {
        options, operationView,
        async create(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: IngestionContext) {
            const input = normalizeConnectionRequest(validatedRequest<DatabaseConnectionRequest>('DatabaseConnectionRequest', request)), p = i.principal, w = p.workspaceId;
            const plaintext = typeof input.password === 'string' ? input.password : null;
            const decision = await access(s, i, w, 'create', ctx);
            if (!decision.allow)
                return new Denied(403, 'forbidden');
            if (typeof input.password !== 'string' && (input.password.provider !== 'local' || input.password.id.startsWith('__') || input.password.id.startsWith('provider.')))
                throw new Refusal(400, 'invalid_schema');
            if (plaintext !== null && !options.secrets?.isOpen)
                throw new Refusal(503, 'dependency_unavailable');
            // Credential SaaS (private key PEM, JSON service account): only the form is checked in memory; the value goes straight to the vault.
            if (plaintext !== null) assertCredentialShape(input.auth, plaintext);
            // Password text never enters the idempotence digest, nor log, audit or error: only the tag from which it came in text.
            const body = { ...input, password: plaintext !== null ? { provider: 'local', id: '-', revision: '-' } : input.password } as StoredConnectionSpec;
            // Egress rule (DAT-248, slice 5): administrative list, or literal public IP with TLS; internal network, loopback and name off the list are refused before recording.
            // In SaaS (slice 6) the host is already derived from the driver and checked against its fixed domains.
            if (!connectionDestination(options, body))
                throw new Refusal(403, 'forbidden', [{ field: 'host', reason: 'denied' }], { errorClass: 'invalid_parameter', message: '[DESTINATION_NOT_APPROVED] The host is not an approved destination: use a public IP address with TLS or a destination the administrator listed in DATACUBE_DATABASE_DESTINATIONS.' });
            const d = digest({ workspaceId: w, body }), op = 'database.connection.create', started = await beginIdempotent<DatabaseConnection>(s, p.subjectId, op, key, d);
            if (started.replay) {
                const current = await requireConnection(s, i, started.replay.ref.id, ctx);
                return current instanceof Denied ? current : view(s, w, current);
            }
            const id = randomUUID();
            if (plaintext !== null)
                body.password = await storeConnectionPassword(s, p, w, id, '1', plaintext, ctx);
            await s.query('INSERT INTO dados.database_connections(tenant_id,workspace_id,connection_id,spec,owner_subject_id,created_at) VALUES($1,$2,$3,$4::jsonb,$5,$6)', [s.tenantId, w, id, JSON.stringify(body), p.subjectId, now()]);
            await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: `owner-db-${id}`, workspaceId: w, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'connector', id }, operations: ['read', 'execute'] });
            await record(s, { principal: p, operation: op, resource: { kind: 'database-connection', id }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, payload: { driver: body.driver, auth: body.auth ?? 'password', passwordStored: plaintext !== null } });
            const result = view(s, w, (await databaseConnectionRow(s, w, id))!);
            await finishIdempotent(s, p.subjectId, op, key, d, result);
            return result;
        },
        /** PUT /v1/database-connections/{id}/password: new password revision in the vault, in the same transaction; only the owner (or who has `write`) swaps, with If-Match of the connection. */
        async changePassword(s: TenantSession, i: ResolvedIdentity, id: string, request: unknown, revision: number, key: string, ctx: IngestionContext) {
            const body = validatedRequest<DatabaseConnectionPasswordRequest>('DatabaseConnectionPasswordRequest', request), p = i.principal, w = p.workspaceId;
            const row = await requireConnection(s, i, id, ctx);
            if (row instanceof Denied)
                return row;
            if (row.owner_subject_id !== p.subjectId && !(await access(s, i, id, 'write', ctx)).allow)
                return new Denied(403, 'forbidden');
            if (!options.secrets?.isOpen)
                throw new Refusal(503, 'dependency_unavailable');
            assertCredentialShape(row.spec.auth, body.password);
            const op = 'database.connection.password', d = digest({ workspaceId: w, id, revision }), started = await beginIdempotent<DatabaseConnection>(s, p.subjectId, op, key, d);
            if (started.replay)
                return started.replay;
            if (row.revision !== revision)
                throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
            const previous = row.spec.password, secretId = connectionSecretId(id);
            const managed = previous.provider === 'local' && previous.id === secretId;
            const next = managed && /^[0-9]{1,9}$/.test(previous.revision) ? String(Number(previous.revision) + 1) : '1';
            const ref = await storeConnectionPassword(s, p, w, id, managed ? next : '1', body.password, ctx);
            await s.query("UPDATE dados.database_connections SET spec=jsonb_set(spec,'{password}',$4::jsonb), revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3", [s.tenantId, w, id, JSON.stringify(ref)]);
            // The previous revision of a password saved by the server ceases to be valid (the exchange is rotation); user reference (SecretRef) is not ours to revoke.
            if (managed)
                await options.secrets.revoke(s, { actor: p, requestId: ctx.requestId }, w, previous);
            await record(s, { principal: p, operation: op, resource: { kind: 'database-connection', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { revision: revision + 1 } });
            const result = view(s, w, (await databaseConnectionRow(s, w, id))!);
            await finishIdempotent(s, p.subjectId, op, key, d, result);
            return result;
        },
        /**
         * * PATCH /v1/database-connections/{id}: edits name, host, port, database and user of classic databases (not SaaS). Password is optional: absent keeps current reference;
         * present becomes a new revision in the vault. Destination goes through the same rule of creation. The revision goes up, so the last test stops. Only the owner (or the
         * one with `write`) edits, with If-Match. The track takes the names of the changed fields and if the password has changed, never the values.
         */
        async update(s: TenantSession, i: ResolvedIdentity, id: string, request: unknown, revision: number, key: string, ctx: IngestionContext) {
            const input = validatedRequest<DatabaseConnectionUpdateRequest>('DatabaseConnectionUpdateRequest', request), p = i.principal, w = p.workspaceId;
            const row = await requireConnection(s, i, id, ctx);
            if (row instanceof Denied)
                return row;
            if (row.owner_subject_id !== p.subjectId && !(await access(s, i, id, 'write', ctx)).allow)
                return new Denied(403, 'forbidden');
            if (isSaasDriver(row.spec.driver))
                throw new Refusal(400, 'invalid_schema', [{ field: 'driver', reason: 'invalid' }]);
            const plaintext = input.password ?? null;
            if (plaintext !== null && !options.secrets?.isOpen)
                throw new Refusal(503, 'dependency_unavailable');
            const next = { ...row.spec, name: input.name, host: input.host, port: input.port, database: input.database, username: input.username } as StoredConnectionSpec;
            // The password saved never goes to another server or other user: switching host, port or user requires to re-report the password (other
            // than those who only have `write` in a shared connection would point the host to your server and receive the password in the login).
            if (plaintext === null && (row.spec.host !== next.host || row.spec.port !== next.port || row.spec.username !== next.username))
                throw new Refusal(400, 'invalid_schema', [{ field: 'password', reason: 'required' }], { errorClass: 'invalid_parameter', message: 'Enter the password again when you change the host, port or user of a connection.' });
            if (!connectionDestination(options, next))
                throw new Refusal(403, 'forbidden', [{ field: 'host', reason: 'denied' }], { errorClass: 'invalid_parameter', message: '[DESTINATION_NOT_APPROVED] The host is not an approved destination: use a public IP address with TLS or a destination the administrator listed in DATACUBE_DATABASE_DESTINATIONS.' });
            const op = 'database.connection.update', d = digest({ workspaceId: w, id, revision, name: input.name, host: input.host, port: input.port, database: input.database, username: input.username, passwordGiven: plaintext !== null }), started = await beginIdempotent<DatabaseConnection>(s, p.subjectId, op, key, d);
            if (started.replay)
                return started.replay;
            if (row.revision !== revision)
                throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
            const previous = row.spec.password, secretId = connectionSecretId(id), managed = previous.provider === 'local' && previous.id === secretId;
            if (plaintext !== null) {
                const version = managed && /^[0-9]{1,9}$/.test(previous.revision) ? String(Number(previous.revision) + 1) : '1';
                next.password = await storeConnectionPassword(s, p, w, id, managed ? version : '1', plaintext, ctx);
            }
            const changed = (['name', 'host', 'port', 'database', 'username'] as const).filter(field => row.spec[field] !== next[field]);
            await s.query('UPDATE dados.database_connections SET spec=$4::jsonb, revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3', [s.tenantId, w, id, JSON.stringify(next)]);
            if (plaintext !== null && managed)
                await options.secrets!.revoke(s, { actor: p, requestId: ctx.requestId }, w, previous);
            await record(s, { principal: p, operation: op, resource: { kind: 'database-connection', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { revision: revision + 1, changed, passwordChanged: plaintext !== null } });
            const result = view(s, w, (await databaseConnectionRow(s, w, id))!);
            await finishIdempotent(s, p.subjectId, op, key, d, result);
            return result;
        },
        async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) { const row = await requireConnection(s, i, id, ctx); return row instanceof Denied ? row : view(s, i.principal.workspaceId, row); },
        async list(s: TenantSession, i: ResolvedIdentity, query: {
            limit?: number;
            cursor?: string;
        }, ctx: IngestionContext) {
            const w = i.principal.workspaceId, rows = (await s.query<DatabaseConnectionRow>('SELECT * FROM dados.database_connections WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY connection_id LIMIT 10001', [s.tenantId, w])).rows;
            if (rows.length > 10000)
                throw new Refusal(422, 'quota_exceeded');
            const items: DatabaseConnection[] = [];
            for (const row of rows)
                if ((await access(s, i, row.connection_id, 'read', ctx)).allow)
                    items.push(view(s, w, row));
            return page(s, i, items, query, 'database-connections', '');
        },
        async schemas(s: TenantSession, i: ResolvedIdentity, id: string, query: {
            limit?: number;
            cursor?: string;
            schema?: string;
        }, ctx: IngestionContext) { const row = await requireConnection(s, i, id, ctx); if (row instanceof Denied)
            return row; const found = await discovery(s, i.principal.workspaceId, row); const items = query.schema === undefined ? [...new Set(found.tables.map(t => t.schema))].sort() : found.tables.filter(t => t.schema === query.schema); return page<string | DatabaseSourceTable>(s, i, items, query, `db-discovery:${id}:${found.operation}`, query.schema ?? ''); },
        async getOperation(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
            const row = (await s.query<DatabaseOperationRow>('SELECT * FROM dados.database_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, i.principal.workspaceId, id])).rows[0];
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
            const body = kind === 'test' ? validatedRequest<Record<string, never>>('DatabaseTestRequest', request) : validatedRequest<DatabaseIngestionRequest>('DatabaseIngestionRequest', request);
            const operation = `database.${kind}.submit`, d = digest({ workspaceId: w, id, revision, body }), started = await beginIdempotent<DatabaseOperation>(s, p.subjectId, operation, key, d);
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
            const destination = connectionDestination(options, row.spec);
            if (!options.enabled || !destination)
                throw new Refusal(503, 'dependency_unavailable');
            // Absent credentials (SecretRef revoked or missing): operation is not born; 422 credential_missing before any run (slice 6).
            if (options.secrets?.exists && !await options.secrets.exists(s, w, row.spec.password))
                throw new Refusal(422, 'credential_missing', [{ field: 'password', reason: 'required' }], { message: 'The connection has no usable credential: set it again.' });
            let createdDataset = false;
            let dataset: string | null = null, stream: string | null = null, watermark: TypedValue | null = null, columns: LogicalColumn[] = [];
            const config: Record<string, any> = { operation: kind, ...databaseWorkerConfigFor(options, row.spec, destination) };
            let output: Parameters<typeof databaseDefinition>[1];
            if (kind === 'ingestion') {
                const b = body as DatabaseIngestionRequest, found = await discovery(s, w, row), table = found.tables.find(t => t.schema === b.sourceSchema && t.name === b.sourceTable);
                if (!table)
                    throw new Refusal(404, 'not_found');
                columns = table.columns;
                if (b.watermarkColumn !== undefined || b.mode === 'incremental') {
                    const c = columns.find(c => c.name === b.watermarkColumn);
                    if (!c || c.nullable || !['integer', 'decimal', 'timestamp'].includes(c.type))
                        throw new Refusal(422, 'capability_unsupported', [{ field: 'watermarkColumn', reason: 'unsupported' }]);
                }
                // A destination and a stream in each transaction; competitors do not admit old bases.
                await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`database-target:${s.tenantId}:${w}:${canonical(b.target)}`]);
                const previous = (await s.query<DatabaseOperationRow>("SELECT * FROM dados.database_operations WHERE tenant_id=$1 AND workspace_id=$2 AND kind='ingestion' AND request->'target'=$3::jsonb ORDER BY sequence DESC", [s.tenantId, w, JSON.stringify(b.target)])).rows;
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
                    const { decision } = await decideAndAudit(s, i, { resource: databaseRef(s, w, 'schema', schemaResourceId(b.target.catalog, b.target.schema)), operation: 'create', purpose: p.purpose }, ctx, policy);
                    if (!decision.allow)
                        return new Denied(403, 'forbidden');
                    const asset = unwrap(await catalog.createAsset(s, i, { parent: null, kind: 'dataset', name: b.target.table, classification: 'internal' }, `database-dataset-${digest({ id, key }).slice(7, 39)}`, ctx));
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
            const content = databaseDefinition(row.spec.password, output), definition = await ensureDatabaseDefinition(s, p, ctx.requestId, content);
            const result = await runs.submit(s, i, { definition, runtime: await databaseRuntimeRef(s,w), inputs: [], parameters: { config: { type: 'string', value: JSON.stringify(config) } }, budget: { cpuMillis: 60000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 16 * 1024 ** 2, egressHosts: [], maxCalls: 0 } }, { key: `database-${randomUUID()}`, requestId: ctx.requestId });
            if (!result.ok)
                throw result.refusal;
            const opId = randomUUID();
            await s.query('INSERT INTO dados.database_operations(tenant_id,workspace_id,operation_id,connection_id,connection_revision,kind,request,principal,run_id,definition_digest,dataset_id,stream_key,prior_watermark,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13::jsonb,$14)', [s.tenantId, w, opId, id, revision, kind, JSON.stringify({ ...body, config }), JSON.stringify(p), result.value.run.ref.id, contentDigest(content), dataset, stream, JSON.stringify(watermark), now()]);
            await record(s, { principal: p, operation, resource: { kind: 'database-ingestion', id: opId }, decision: 'allowed', policyVersion: (await currentPolicyVersion(s, w, policy.versionKey)), requestId: ctx.requestId, payload: { connection: id, run: result.value.run.ref.id } });
            const created = await operationView(s, w, (await databaseOperationOfRun(s, w, result.value.run.ref.id))!);
            await finishIdempotent(s, p.subjectId, operation, key, d, created);
            return created;
        },
        async acceptResult(s: TenantSession, w: string, runId: string, attemptId: string, spec: ExecutionSpec, value: unknown) {
            const row = await databaseOperationOfRun(s, w, runId);
            if (!row)
                return;
            if (row.definition_digest !== spec.definitionDigest)
                throw new Refusal(403, 'forbidden');
            const report = value as Record<string, unknown>;
            if (!report || typeof report !== 'object')
                throw new Refusal(400, 'invalid_schema');
            if (row.kind === 'federated-query') {
                await acceptFederatedResult(s, w, runId, attemptId, row, report);
                return;
            }
            if (row.kind === 'test') {
                if (Object.keys(report).join() !== 'tables' || !Array.isArray(report.tables) || report.tables.length > 1000 || report.tables.some(t => !isValid('DatabaseSourceTable', t)))
                    throw new Refusal(400, 'invalid_schema');
            }
            else {
                if (Object.keys(report).sort().join() !== 'rows,watermark' || !Number.isSafeInteger(report.rows) || Number(report.rows) < 0 || Number(report.rows) > 500_000 || report.watermark !== null && !isValid('TypedValue', report.watermark))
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
            await s.query('UPDATE dados.database_operations SET report=$4::jsonb,report_attempt_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, w, row.operation_id, JSON.stringify(report), attemptId]);
        }
    };
}
export type DatabaseService = ReturnType<typeof createDatabaseService>;
