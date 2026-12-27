import { randomUUID } from 'node:crypto';
import { canonical, Refusal } from '../../../platform/contracts-ts/src/index.ts';
import type { ExecutionSpec } from '../../../platform/contracts-ts/src/index.ts';
import type { Database, TenantSession } from '../../../platform/db/src/index.ts';
import { createSecrets } from '../../../platform/secrets/src/index.ts';
import { decideAndAudit } from '../../../platform/policy/src/index.ts';
import type { DecideOptions } from '../../../platform/policy/src/index.ts';
import { contentDigest, getArtifactByDigest, selectAttempts, selectRun } from '../../../platform/runs/src/index.ts';
import { executionIdentity } from '../../../platform/ingestion/src/runtime.ts';
import { customDefinition } from '../../../platform/ingestion/src/custom-definition.ts';
import { customConnectionRow, customConnectorRow, customOperationOfRun, customSecretRefs } from '../../../platform/ingestion/src/custom-store.ts';
import { destinationFor, signDatabaseCapability } from '../../../platform/ingestion/src/database-egress.ts';
import { managedHostAllowed } from '../../../platform/ingestion/src/managed-egress.ts';
import { managedDestination, managedRuntimeConfig, managedSpecOf } from '../../../platform/ingestion/src/managed-rest.ts';
import type { DatabaseCapability, DatabaseDestination } from '../../../platform/ingestion/src/database-egress.ts';

type Scope = Pick<DatabaseCapability, 'tenantId' | 'workspaceId' | 'runId' | 'attemptId' | 'fencingToken'>;
interface Options {
  db: Database;
  policy: DecideOptions;
  capabilityKey: Uint8Array;
  destinations: readonly DatabaseDestination[];
  subject: string;
  customEnabled?: boolean;
  now?: () => Date;
}

export function createCustomConnectorGate(options: Options) {
  const now = options.now ?? (() => new Date());
  const secretMetadata = createSecrets({ keyring: null });
  async function authorize(session: TenantSession, scope: Scope) {
    if(options.customEnabled!==true)return null;
    const { workspaceId, runId, attemptId, fencingToken } = scope;
    const operation = await customOperationOfRun(session, workspaceId, runId);
    const run = await selectRun(session, workspaceId, runId);
    if (!operation || !run || run.state !== 'running' || run.engine_id !== 'custom-python' ||
        run.spec.runtime.id !== 'custom-python' || Number(run.fencing_counter) !== fencingToken ||
        run.spec.definitionDigest !== operation.definition_digest) return null;
    const attempt = (await selectAttempts(session, workspaceId, runId)).find(row => row.attempt_id === attemptId);
    if (!attempt || attempt.state !== 'running' || Number(attempt.fencing_token) !== fencingToken ||
        attempt.expires_at <= now() || attempt.deadline_at <= now()) return null;
    const connection = await customConnectionRow(session, workspaceId, operation.connection_id);
    if (!connection || connection.revision !== operation.connection_revision) return null;
    const declaration = await customConnectorRow(session, workspaceId, connection.connector_id);
    if (!declaration || declaration.source_digest !== operation.source_digest || contentDigest(declaration.source) !== operation.source_digest) return null;
    const identity = await executionIdentity(session, run.spec.principal, now());
    if (!identity || canonical(operation.principal) !== canonical(run.spec.principal)) return null;
    const secrets = customSecretRefs(connection);
    if (canonical(secrets) !== canonical(run.spec.secrets)) return null;
    const supplied = run.spec.parameters.config, source = run.spec.parameters.source;
    if (source?.type !== 'string' || source.value !== declaration.source || supplied?.type !== 'string' ||
        supplied.value !== canonical(operation.config) || canonical(connection.destination) !== canonical(operation.config.destination)) return null;
    const managed = managedSpecOf(declaration);
    if (managed) {
      // Managed rest (DAT-248, slice 3): destination and configuration of runtime reassembled from the spec and checked against what operation and run charge;
      // The host must be in the domain of spec and TLS is mandatory.
      let expectedDestination: unknown, expectedConfig: unknown;
      try { expectedDestination = managedDestination(managed, connection.options); expectedConfig = managedRuntimeConfig(managed, connection.options); } catch { return null; }
      if (!connection.destination || !connection.destination.tls || canonical(connection.destination) !== canonical(expectedDestination) ||
          canonical(operation.config.managed ?? null) !== canonical(expectedConfig) || !managedHostAllowed(managed.egress.domains, connection.destination.host)) return null;
    } else if (operation.config.managed !== undefined ||
        connection.destination && destinationFor(options.destinations, connection.destination.host, connection.destination.port)?.tls !== connection.destination.tls) return null;
    const output = run.spec.outputs[0];
    if (operation.kind === 'ingest' ? run.spec.outputs.length !== 1 || output?.resource.id !== operation.dataset_id : run.spec.outputs.length !== 0) return null;
    const artifact = await getArtifactByDigest(session, workspaceId, operation.definition_digest);
    const expected = customDefinition(secrets, output ? { dataset: output.resource.id, schema: output.schema, operation: output.operation ?? 'append' } : undefined);
    if (artifact?.content !== expected) return null;
    const ctx = { requestId: `custom-gate-${attemptId}` };
    const permits = async (kind: string, id: string, version: string, operation: string) =>
      (await decideAndAudit(session, identity, {
        resource: { tenantId: session.tenantId, workspaceId, kind, id, version },
        operation, purpose: identity.principal.purpose,
      }, ctx, { ...options.policy, now })).decision.allow;
    for (const action of ['read', 'execute']) {
      if (!await permits('connector', connection.connection_id, String(connection.revision), action)) return null;
    }
    if (!await permits('custom-connector', declaration.connector_id, '1', 'read')) return null;
    for (const secret of secrets) {
      if (!await secretMetadata.exists(session, workspaceId, secret) || !await permits('secret', secret.id, secret.revision, 'use')) return null;
    }
    return { connection, spec: run.spec, managed: managed !== null };
  }

  return {
    async check(capability: DatabaseCapability) {
      if (capability.kind !== 'custom' && capability.kind !== 'managed' || capability.expiresAt <= now().getTime()) return false;
      const allowed = await options.db.withTenant(capability.tenantId, s => authorize(s, capability), { subject: options.subject });
      const destination = allowed?.connection.destination;
      return Boolean(destination && allowed && allowed.connection.connection_id === capability.connectionId &&
        destination.host === capability.host && destination.port === capability.port &&
        (capability.kind === 'managed') === allowed.managed && (capability.kind !== 'managed' || capability.tls === true));
    },
    async prepare(scope: Scope, spec: ExecutionSpec, secretValues: Record<string, string>) {
      const allowed = await options.db.withTenant(scope.tenantId, s => authorize(s, scope), { subject: options.subject });
      if (!allowed || canonical(spec) !== canonical(allowed.spec)) throw new Refusal(403, 'forbidden');
      const destination = allowed.connection.destination;
      if (!destination) return;
      const issued = now().getTime();
      const capability: DatabaseCapability = {
        v: 1, kind: allowed.managed ? 'managed' : 'custom', ...(allowed.managed ? { tls: true } : {}), ...scope, connectionId: allowed.connection.connection_id,
        host: destination.host, port: destination.port, expiresAt: issued + 60_000, nonce: '',
      };
      secretValues.__custom_egress = JSON.stringify(Array.from({ length: 128 }, () =>
        signDatabaseCapability(options.capabilityKey, { ...capability, nonce: randomUUID() }, issued)));
    },
  };
}
