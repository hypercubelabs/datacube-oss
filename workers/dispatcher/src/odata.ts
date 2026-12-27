import { createSecrets } from '../../../platform/secrets/src/index.ts';
// OData Preparation: single nonce capabilities issued by the dispatcher, never by the job.
import { randomUUID } from 'node:crypto';
import { Refusal, canonical } from '../../../platform/contracts-ts/src/index.ts';
import type { ExecutionSpec } from '../../../platform/contracts-ts/src/index.ts';
import type { Database } from '../../../platform/db/src/index.ts';
import { decideAndAudit } from '../../../platform/policy/src/index.ts';
import type { DecideOptions } from '../../../platform/policy/src/index.ts';
import { getArtifactByDigest, selectRun, selectAttempts } from '../../../platform/runs/src/index.ts';
import { executionIdentity } from '../../../platform/ingestion/src/runtime.ts';
import { odataConnectionRow, odataOperationOfRun } from '../../../platform/ingestion/src/odata-service.ts';
import { odataDefinition } from '../../../platform/ingestion/src/odata-definition.ts';
import { destinationFor, signDatabaseCapability } from '../../../platform/ingestion/src/database-egress.ts';
import type { DatabaseCapability, DatabaseDestination } from '../../../platform/ingestion/src/database-egress.ts';
interface Options {
    db: Database;
    policy: DecideOptions;
    capabilityKey: Uint8Array;
    destinations: readonly DatabaseDestination[];
    subject: string;
    now?: () => Date;
}
export function createODataAuthorization(options: Options) {
    const now = options.now ?? (() => new Date()), secretMetadata = createSecrets({ keyring: null });
    return async (cap: DatabaseCapability): Promise<boolean> => cap.kind !== 'odata' ? false : options.db.withTenant(cap.tenantId, async (s) => {
        if (cap.expiresAt <= now().getTime())
            return false;
        const op = await odataOperationOfRun(s, cap.workspaceId, cap.runId), run = await selectRun(s, cap.workspaceId, cap.runId);
        if (!op || !run || op.connection_id !== cap.connectionId || run.state !== 'running' || run.engine_id !== 'database-python' || Number(run.fencing_counter) !== cap.fencingToken)
            return false;
        const attempt = (await selectAttempts(s, cap.workspaceId, cap.runId)).find(a => a.attempt_id === cap.attemptId);
        if (!attempt || attempt.state !== 'running' || Number(attempt.fencing_token) !== cap.fencingToken || attempt.expires_at <= now() || attempt.deadline_at <= now())
            return false;
        const connection = await odataConnectionRow(s, cap.workspaceId, cap.connectionId), identity = await executionIdentity(s, run.spec.principal, now());
        if (!connection || !identity || connection.revision !== op.connection_revision || connection.spec.host !== cap.host || connection.spec.port !== cap.port || op.definition_digest !== run.spec.definitionDigest || canonical(run.spec.secrets) !== canonical([connection.spec.password]))
            return false;
        const destination = destinationFor(options.destinations, cap.host, cap.port);
        if (!destination || op.request.config.tls !== destination.tls)
            return false;
        if (run.spec.parameters.config?.type !== 'string' || canonical(JSON.parse(run.spec.parameters.config.value)) !== canonical(op.request.config))
            return false;
        const artifact = await getArtifactByDigest(s, cap.workspaceId, op.definition_digest);
        const output = run.spec.outputs[0];
        if (run.spec.outputs.length > (op.kind === 'test' ? 0 : 1) || op.kind === 'ingestion' && (!output || output.resource.id !== op.dataset_id))
            return false;
        const expected = odataDefinition(connection.spec.password, output ? { dataset: output.resource.id, schema: output.schema, operation: output.operation ?? 'append' } : undefined);
        if (artifact?.content !== expected || !await secretMetadata.exists(s, cap.workspaceId, connection.spec.password))
            return false;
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
}
export function createODataPreparation(options: Options) {
    const now = options.now ?? (() => new Date()), authorize = createODataAuthorization(options);
    return async (scope: {
        tenantId: string;
        workspaceId: string;
        runId: string;
        attemptId: string;
        fencingToken: number;
    }, spec: ExecutionSpec, secretValues: Record<string, string>): Promise<boolean> => {
        if (spec.runtime.id !== 'database-python') return false;
        const op = await options.db.withTenant(scope.tenantId, s => odataOperationOfRun(s, scope.workspaceId, scope.runId), { subject: options.subject });
        if (!op) return false;
        if (spec.definitionDigest !== op.definition_digest || spec.principal.tenantId !== scope.tenantId || spec.principal.workspaceId !== scope.workspaceId)
            throw new Refusal(403, 'forbidden');
        const capability: DatabaseCapability = { v: 1, kind: 'odata', ...scope, connectionId: op.connection_id, host: op.request.config.host, port: op.request.config.port, expiresAt: now().getTime() + 60000, nonce: randomUUID() };
        if (!await authorize(capability))
            throw new Refusal(403, 'forbidden');
        secretValues.__odata_egress = JSON.stringify(Array.from({length:258},()=>signDatabaseCapability(options.capabilityKey,{...capability,nonce:randomUUID()},now().getTime())));
        return true;
    };
}
