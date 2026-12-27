import { createCustomConnectorGate } from './custom.ts';
import { createODataAuthorization,createODataPreparation } from './odata.ts';
import { createSecrets } from '../../../platform/secrets/src/index.ts';
// Preparation of database attempt: dispatcher authority, never job.
import { randomUUID } from 'node:crypto';
import { Refusal, canonical } from '../../../platform/contracts-ts/src/index.ts';
import type { ExecutionSpec } from '../../../platform/contracts-ts/src/index.ts';
import type { Database } from '../../../platform/db/src/index.ts';
import { decideAndAudit, decideCatalogAndAudit } from '../../../platform/policy/src/index.ts';
import type { DecideOptions } from '../../../platform/policy/src/index.ts';
import { getArtifactByDigest, selectRun, selectAttempts } from '../../../platform/runs/src/index.ts';
import { executionIdentity } from '../../../platform/ingestion/src/runtime.ts';
import { databaseConnectionRow, databaseOperationOfRun } from '../../../platform/ingestion/src/database-service.ts';
import { databaseDefinition, federatedDefinition } from '../../../platform/ingestion/src/database-definition.ts';
import type { SecretsService } from '../../../platform/secrets/src/index.ts';
import { DATABASE_CAPABILITY, DATABASE_CAPABILITY_POOL, SAAS_CAPABILITIES_PER_AUTHORITY, isPooledDriver, isSaasDriver, saasAuthorities, signDatabaseCapability } from '../../../platform/ingestion/src/database-egress.ts';
import type { DatabaseCapability, DatabaseDestination } from '../../../platform/ingestion/src/database-egress.ts';
import { connectionDestination } from '../../../platform/ingestion/src/database-service.ts';
import { createObjectStorageAuthorization, createObjectStoragePreparation } from './object-storage.ts';
interface Options {
    db: Database;
    policy: DecideOptions;
    capabilityKey: Uint8Array;
    destinations: readonly DatabaseDestination[];
    subject: string;
    customEnabled?: boolean;
    /** Only tests (NODE_ENV=test): 127.0.0.1 as the destination of the disposable database, the same key as #790. */
    testLoopback?: boolean;
    /** Installation safe: opens the foreign catalog credential in the original workspace for the attempt (federate consultation). */
    secrets?: SecretsService;
    now?: () => Date;
}
/** Federal consultation: the foreign table recorded in the operation (ORIGEM workspace of the catalog, where the connection and the credentials live). */
const federatedTable = (op: { kind: string; request: Record<string, any> }): { workspaceId: string; datasetId: string } | null => {
    if (op.kind !== 'federated-query') return null;
    const table = op.request.table;
    return table && typeof table.workspaceId === 'string' && typeof table.datasetId === 'string' ? { workspaceId: table.workspaceId, datasetId: table.datasetId } : null;
};
export function createDatabaseCapabilityAuthorization(options: Options) {
    const now = options.now ?? (() => new Date()), secretMetadata = createSecrets({ keyring: null }), objectStorage = createObjectStorageAuthorization(options), odata = createODataAuthorization(options);
    const custom = createCustomConnectorGate(options);
    // `managed` capacity of a run without database operation is the managed connector rest (custom-python, slice 3): it goes to the custom gate.
    const database = (cap: DatabaseCapability): Promise<boolean | null> => options.db.withTenant(cap.tenantId, async (s) => {
        if (cap.expiresAt <= now().getTime())
            return false;
        const op = await databaseOperationOfRun(s, cap.workspaceId, cap.runId);
        if (!op)
            return null;
        const run = await selectRun(s, cap.workspaceId, cap.runId);
        if (!run || op.connection_id !== cap.connectionId || run.state !== 'running' || run.engine_id !== 'database-python' || Number(run.fencing_counter) !== cap.fencingToken)
            return false;
        const attempt = (await selectAttempts(s, cap.workspaceId, cap.runId)).find(a => a.attempt_id === cap.attemptId);
        if (!attempt || attempt.state !== 'running' || Number(attempt.fencing_token) !== cap.fencingToken || attempt.expires_at <= now() || attempt.deadline_at <= now())
            return false;
        const table = federatedTable(op), connectionWorkspace = table?.workspaceId ?? cap.workspaceId;
        if (op.kind === 'federated-query' && !table)
            return false;
        const connection = await databaseConnectionRow(s, connectionWorkspace, cap.connectionId), identity = await executionIdentity(s, run.spec.principal, now());
        if (!connection || !identity || connection.revision !== op.connection_revision || op.definition_digest !== run.spec.definitionDigest || canonical(run.spec.secrets) !== canonical(table ? [] : [connection.spec.password]))
            return false;
        // SaaS (slice 6): `managed` capacity with TLS, only for driver authorities (the connection host and, in BigQuery, Google's token emitter).
        // Databases: capacity without type, exactly the host and connection port.
        if (isSaasDriver(connection.spec.driver)) {
            if (cap.kind !== 'managed' || cap.tls !== true || !saasAuthorities(connection.spec.driver, connection.spec.host).some(a => a.host === cap.host && a.port === cap.port))
                return false;
        }
        else if (cap.kind !== undefined || connection.spec.host !== cap.host || connection.spec.port !== cap.port)
            return false;
        const destination = connectionDestination({ destinations: options.destinations, ...(options.testLoopback !== undefined ? { testLoopback: options.testLoopback } : {}) }, connection.spec);
        if (!destination || op.request.config.tls !== destination.tls)
            return false;
        if (run.spec.parameters.config?.type !== 'string' || canonical(JSON.parse(run.spec.parameters.config.value)) !== canonical(op.request.config))
            return false;
        const artifact = await getArtifactByDigest(s, cap.workspaceId, op.definition_digest);
        const output = run.spec.outputs[0];
        if (run.spec.outputs.length > (op.kind === 'ingestion' ? 1 : 0) || op.kind === 'ingestion' && (!output || output.resource.id !== op.dataset_id))
            return false;
        const expected = table ? federatedDefinition() : databaseDefinition(connection.spec.password, output ? { dataset: output.resource.id, schema: output.schema, operation: output.operation ?? 'append' } : undefined);
        if (artifact?.content !== expected || !await secretMetadata.exists(s, connectionWorkspace, connection.spec.password))
            return false;
        // Federal consultation (DAT-248, CON-05): who authorizes the connection credential is the foreign catalog, not a rule of the person about the secret or connection:
        // the person needs SELECT (read) in the foreign table, rechecked here, to each CONNECT; revoked in the middle = without new connection.
        if (table) {
            if (op.request.config?.passwordId !== connection.spec.password.id)
                return false;
            // Catalogue decision (link to the workspace of whom you consult with the original catalogue + grants), the same as that of Catalog Explorer.
            const { decision } = await decideCatalogAndAudit(s, identity, { resource: { tenantId: cap.tenantId, workspaceId: table.workspaceId, kind: 'dataset', id: table.datasetId, version: 'current' }, operation: 'read', purpose: identity.principal.purpose }, { requestId: `database-gate-${cap.attemptId}` }, { ...options.policy, now });
            return decision.allow;
        }
        const secretDecision = await decideAndAudit(s, identity, { resource: { tenantId: cap.tenantId, workspaceId: cap.workspaceId, kind: 'secret', id: connection.spec.password.id, version: connection.spec.password.revision }, operation: 'use', purpose: identity.principal.purpose }, { requestId: `database-gate-${cap.attemptId}` }, { ...options.policy, now });
        if (!secretDecision.decision.allow)
            return false;
        for (const operation of ['read', 'execute']) {
            const { decision } = await decideAndAudit(s, identity, { resource: { tenantId: cap.tenantId, workspaceId: cap.workspaceId, kind: 'connector', id: cap.connectionId, version: String(connection.revision) }, operation, purpose: identity.principal.purpose }, { requestId: `database-gate-${cap.attemptId}` }, { ...options.policy, now });
            if (!decision.allow)
                return false;
        }
        return true;
    }, { subject: options.subject });
    return async (cap: DatabaseCapability): Promise<boolean> => {
        if (cap.kind === 'custom') return custom.check(cap);
        if (cap.kind === 'odata') return odata(cap);
        if (cap.kind === 'object-storage') return objectStorage(cap);
        const decided = await database(cap);
        if (decided === null) return cap.kind === 'managed' ? custom.check(cap) : false;
        return decided;
    };
}
export function createDatabaseSandboxPreparation(options: Options) {
    const now = options.now ?? (() => new Date()), authorize = createDatabaseCapabilityAuthorization(options), prepareObjectStorage = createObjectStoragePreparation(options), prepareOData = createODataPreparation(options);
    const custom = createCustomConnectorGate(options);
    return async (scope: {
        tenantId: string;
        workspaceId: string;
        runId: string;
        attemptId: string;
        fencingToken: number;
    }, spec: ExecutionSpec, secretValues: Record<string, string>): Promise<void> => {
        if (spec.runtime.id === 'custom-python') {
            await custom.prepare(scope,spec,secretValues);
            return;
        }
        if (spec.runtime.id !== 'database-python')
            return;
        if (await prepareOData(scope,spec,secretValues)) return;
        if (await prepareObjectStorage(scope, spec, secretValues))
            return;
        const op = await options.db.withTenant(scope.tenantId, s => databaseOperationOfRun(s, scope.workspaceId, scope.runId), { subject: options.subject });
        if (!op || spec.definitionDigest !== op.definition_digest || spec.principal.tenantId !== scope.tenantId || spec.principal.workspaceId !== scope.workspaceId)
            throw new Refusal(403, 'forbidden');
        const issued = now().getTime(), saas = isSaasDriver(op.request.config.driver), pooled = isPooledDriver(op.request.config.driver);
        const capability: DatabaseCapability = { v: 1, ...(saas ? { kind: 'managed' as const, tls: true } : {}), ...scope, connectionId: op.connection_id, host: op.request.config.host, port: op.request.config.port, expiresAt: issued + 60000, nonce: randomUUID() };
        if (!await authorize(capability))
            throw new Refusal(403, 'forbidden');
        // SaaS (slice 6): the driver speaks HTTPS by a CONNECT loopback proxy inside the worker; each link spends a `managed` (single nonce) capability, by
        // driver authority (Snowflake: the account host; BigQuery: the API and token emitter). The gateway solves and checks the IP for each CONNECT.
        // Teradata (CON-03): the same batch, but of database capabilities (without type) for the host:porta of the connection, which the administrative list or public IP approved.
        if (pooled) {
            const pool: Record<string, string[]> = {}, authorities = saas ? saasAuthorities(op.request.config.driver, op.request.config.host) : [{ host: capability.host, port: capability.port }];
            for (const authority of authorities)
                pool[`${authority.host}:${authority.port}`] = Array.from({ length: SAAS_CAPABILITIES_PER_AUTHORITY }, () => signDatabaseCapability(options.capabilityKey, { ...capability, host: authority.host, port: authority.port, nonce: randomUUID() }, issued));
            secretValues[DATABASE_CAPABILITY_POOL] = JSON.stringify(pool);
        }
        // Federal consultation: only after authorization (link and SELECT from whom you consult) the catalog connection credentials are opened, in the ORIGEM
        // workspace of the catalog, for this attempt; the person never receives rule on the secret. No safe, attempted fail closed.
        const table = federatedTable(op);
        if (table) {
            const got = await options.db.withTenant(scope.tenantId, async (s) => {
                const connection = await databaseConnectionRow(s, table.workspaceId, op.connection_id);
                if (!connection || !options.secrets) return null;
                return { id: connection.spec.password.id, opened: await options.secrets.openForAttempt(s, spec.principal, `database-gate-${scope.attemptId}`, connection.spec.password, scope, table.workspaceId) };
            }, { subject: options.subject });
            if (!got || !got.opened.granted)
                throw new Refusal(403, 'forbidden');
            secretValues[got.id] = got.opened.value.toString('utf8');
        }
        // Database: the unique capacity of the driver tunnel; SaaS and Teradata only receive the batch (the HTTPS driver does not use the direct tunnel).
        if (!pooled) secretValues[DATABASE_CAPABILITY] = signDatabaseCapability(options.capabilityKey, capability, now().getTime());
    };
}
