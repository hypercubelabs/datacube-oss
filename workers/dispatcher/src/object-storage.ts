// Preparation and authorization of Object storage (DAT-145) attempts: dispatcher authority, never job. Same database.ts design, but the destination is
// the connection server (confirmed live against what is recorded), not an administrative list.
import { randomUUID } from 'node:crypto';
import { Refusal, canonical } from '../../../platform/contracts-ts/src/index.ts';
import { Denied } from '../../../platform/catalog/src/index.ts';
import type { ExecutionSpec } from '../../../platform/contracts-ts/src/index.ts';
import type { Database } from '../../../platform/db/src/index.ts';
import { decideAndAudit } from '../../../platform/policy/src/index.ts';
import type { DecideOptions } from '../../../platform/policy/src/index.ts';
import { createSecrets } from '../../../platform/secrets/src/index.ts';
import { getArtifactByDigest, selectRun, selectAttempts } from '../../../platform/runs/src/index.ts';
import { executionIdentity } from '../../../platform/ingestion/src/runtime.ts';
import { objectStorageConnectionRow, objectStorageOperationOfRun } from '../../../platform/ingestion/src/object-storage-service.ts';
import { objectStorageDefinition } from '../../../platform/ingestion/src/object-storage-definition.ts';
import { connectHost, parseEndpoint } from '../../../platform/ingestion/src/object-storage-egress.ts';
import { DATABASE_CAPABILITY, signDatabaseCapability } from '../../../platform/ingestion/src/database-egress.ts';
import { externalVolumeOperationOfRun, externalVolumeDefinition, volumeFunctionConfig, writesVolume } from '../../../platform/ingestion/src/external-volume-files.ts';
import type { ExternalVolumeOperationRow } from '../../../platform/ingestion/src/external-volume-files.ts';
import { externalVolumeStorage } from '../../../platform/catalog/src/index.ts';
import { externalVolumeAccess } from '../../../platform/volumes/src/index.ts';
import type { TenantSession } from '../../../platform/db/src/index.ts';
import type { DatabaseCapability } from '../../../platform/ingestion/src/database-egress.ts';
interface Options {
    db: Database;
    policy: DecideOptions;
    capabilityKey: Uint8Array;
    subject: string;
    now?: () => Date;
}
export function createObjectStorageAuthorization(options: Options) {
    const now = options.now ?? (() => new Date()), secretMetadata = createSecrets({ keyring: null });
    /**
     * *DAT-264 (CAT-26): External volume file. Capacity takes volume instead of connection. Everything is checked again, live: the execution and the attempt, who
     * requested (membership reread) with READ VOLUME (WRITE VOLUME to send and delete), the volume still in the same location, the location recordable
     * when it is written, the credential in the same review, the exact configuration reassembled here and the server of the credentials with the same TLS.
     */
    async function volume(s: TenantSession, cap: DatabaseCapability, op: ExternalVolumeOperationRow): Promise<boolean> {
        const run = await selectRun(s, cap.workspaceId, cap.runId);
        if (!run || op.volume_id !== cap.connectionId || run.state !== 'running' || run.engine_id !== 'database-python' || Number(run.fencing_counter) !== cap.fencingToken)
            return false;
        const attempt = (await selectAttempts(s, cap.workspaceId, cap.runId)).find(a => a.attempt_id === cap.attemptId);
        if (!attempt || attempt.state !== 'running' || Number(attempt.fencing_token) !== cap.fencingToken || attempt.expires_at <= now() || attempt.deadline_at <= now())
            return false;
        const identity = await executionIdentity(s, run.spec.principal, now());
        if (!identity || op.definition_digest !== run.spec.definitionDigest || run.spec.outputs.length !== 0)
            return false;
        // Send, delete and create or delete folder (R4D) request WRITE VOLUME and writeable location.
        const write = writesVolume(op.kind);
        const access = await externalVolumeAccess(s, identity, op.volume_id, write, { requestId: `extvol-gate-${cap.attemptId}` }, { ...options.policy, now });
        if (!access || access instanceof Denied || access.locationId !== op.location_id)
            return false;
        const storage = await externalVolumeStorage(s, cap.workspaceId, op.location_id);
        if (!storage || storage.credentialId !== op.credential_id || storage.credentialRevision !== op.credential_revision || !storage.secretRef || write && storage.readOnly || canonical(run.spec.secrets) !== canonical([storage.secretRef]))
            return false;
        let expected: Record<string, unknown>;
        try {
            const config = op.request.config as Record<string, any>;
            expected = volumeFunctionConfig(storage, access.storageLocation, op.kind, op.path, { token: op.request.continuationToken ?? null, ...(op.kind === 'write' ? { size: config.size, sha256: config.sha256, parts: config.parts } : {}) });
        }
        catch {
            return false;
        }
        if (canonical(expected) !== canonical(op.request.config) || run.spec.parameters.config?.type !== 'string' || canonical(JSON.parse(run.spec.parameters.config.value)) !== canonical(expected))
            return false;
        const endpoint = parseEndpoint(storage.endpoint!);
        if (!endpoint || cap.host !== expected.connectHost || cap.port !== endpoint.port || cap.tls !== endpoint.tls)
            return false;
        const artifact = await getArtifactByDigest(s, cap.workspaceId, op.definition_digest);
        return artifact?.content === externalVolumeDefinition(storage.secretRef) && await secretMetadata.exists(s, cap.workspaceId, storage.secretRef);
    }
    return async (cap: DatabaseCapability): Promise<boolean> => options.db.withTenant(cap.tenantId, async (s) => {
        if (cap.kind !== 'object-storage' || cap.expiresAt <= now().getTime())
            return false;
        const volumeOp = await externalVolumeOperationOfRun(s, cap.workspaceId, cap.runId);
        if (volumeOp)
            return volume(s, cap, volumeOp);
        const op = await objectStorageOperationOfRun(s, cap.workspaceId, cap.runId), run = await selectRun(s, cap.workspaceId, cap.runId);
        if (!op || !run || op.connection_id !== cap.connectionId || run.state !== 'running' || run.engine_id !== 'database-python' || Number(run.fencing_counter) !== cap.fencingToken)
            return false;
        const attempt = (await selectAttempts(s, cap.workspaceId, cap.runId)).find(a => a.attempt_id === cap.attemptId);
        if (!attempt || attempt.state !== 'running' || Number(attempt.fencing_token) !== cap.fencingToken || attempt.expires_at <= now() || attempt.deadline_at <= now())
            return false;
        const connection = await objectStorageConnectionRow(s, cap.workspaceId, cap.connectionId), identity = await executionIdentity(s, run.spec.principal, now());
        if (!connection || !identity || connection.revision !== op.connection_revision || op.definition_digest !== run.spec.definitionDigest || canonical(run.spec.secrets) !== canonical([connection.spec.secretAccessKey]))
            return false;
        // The only destination released is the connection DESTA server, with the same TLS.
        const endpoint = parseEndpoint(connection.spec.endpoint);
        if (!endpoint || cap.host !== connectHost(endpoint, connection.spec.bucket, connection.spec.pathStyle) || cap.port !== endpoint.port || cap.tls !== endpoint.tls)
            return false;
        if (run.spec.parameters.config?.type !== 'string' || canonical(JSON.parse(run.spec.parameters.config.value)) !== canonical(op.request.config) || op.request.config.tls !== endpoint.tls || op.request.config.connectHost !== cap.host)
            return false;
        if (run.spec.outputs.length !== 0)
            return false;
        const artifact = await getArtifactByDigest(s, cap.workspaceId, op.definition_digest);
        if (artifact?.content !== objectStorageDefinition(connection.spec.secretAccessKey) || !await secretMetadata.exists(s, cap.workspaceId, connection.spec.secretAccessKey))
            return false;
        const secretDecision = await decideAndAudit(s, identity, { resource: { tenantId: cap.tenantId, workspaceId: cap.workspaceId, kind: 'secret', id: connection.spec.secretAccessKey.id, version: connection.spec.secretAccessKey.revision }, operation: 'use', purpose: identity.principal.purpose }, { requestId: `object-storage-gate-${cap.attemptId}` }, { ...options.policy, now });
        if (!secretDecision.decision.allow)
            return false;
        for (const operation of ['read', 'execute']) {
            const { decision } = await decideAndAudit(s, identity, { resource: { tenantId: cap.tenantId, workspaceId: cap.workspaceId, kind: 'connector', id: cap.connectionId, version: String(connection.revision) }, operation, purpose: identity.principal.purpose }, { requestId: `object-storage-gate-${cap.attemptId}` }, { ...options.policy, now });
            if (!decision.allow)
                return false;
        }
        return true;
    }, { subject: options.subject });
}
/** Returns true if the attempt was of Object storage (and then the capacity has already been put into the secrets). */
export function createObjectStoragePreparation(options: Options) {
    const now = options.now ?? (() => new Date()), authorize = createObjectStorageAuthorization(options);
    return async (scope: { tenantId: string; workspaceId: string; runId: string; attemptId: string; fencingToken: number }, spec: ExecutionSpec, secretValues: Record<string, string>): Promise<boolean> => {
        const found = await options.db.withTenant(scope.tenantId, async s => { const volumeOp = await externalVolumeOperationOfRun(s, scope.workspaceId, scope.runId); if (volumeOp) return { target: volumeOp.volume_id, digest: volumeOp.definition_digest, cfg: volumeOp.request.config as Record<string, any> }; const op = await objectStorageOperationOfRun(s, scope.workspaceId, scope.runId); return op ? { target: op.connection_id, digest: op.definition_digest, cfg: op.request.config as Record<string, any> } : null; }, { subject: options.subject });
        if (!found)
            return false;
        if (spec.definitionDigest !== found.digest || spec.principal.tenantId !== scope.tenantId || spec.principal.workspaceId !== scope.workspaceId)
            throw new Refusal(403, 'forbidden');
        const cfg = found.cfg, capability: DatabaseCapability = { v: 1, ...scope, connectionId: found.target, host: cfg.connectHost, port: cfg.port, expiresAt: now().getTime() + 60000, nonce: randomUUID(), kind: 'object-storage', tls: cfg.tls };
        if (!await authorize(capability))
            throw new Refusal(403, 'forbidden');
        secretValues[DATABASE_CAPABILITY] = signDatabaseCapability(options.capabilityKey, capability, now().getTime());
        return true;
    };
}
