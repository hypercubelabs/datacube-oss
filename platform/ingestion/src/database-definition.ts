// Private source and manifesto: Gateway authorization compares exactly this content.
import type { Principal, ResourceRef, LogicalSchema, SecretRef } from '@datacube/contracts-ts';
import { contentDigest, getArtifact, registerArtifact } from '@datacube/runs';
import type { TenantSession } from '@datacube/db';
import { databaseFunctionSource } from './generated/database-source.ts';
export function databaseDefinition(password: SecretRef, output?: {
    dataset: string;
    schema: LogicalSchema;
    operation: 'append' | 'replace_snapshot';
}): string {
    return JSON.stringify({ language: 'python', entrypoint: 'main', source: databaseFunctionSource, secrets: [password], ...(output ? { outputs: [output] } : {}) });
}
/**
 * * Federated consultation (DAT-248, CON-05): the same function without a stated secret. The password for the foreign catalog connection lives in the catalog's
 * original workspace and is opened by the dispatcher (secrets.openForAttempt) after the gateway checked link and SELECT of whom it consults: neither the admission
 * nor the Run Secret Solver (presiding to the workspace of whom you consult) touch it.
 */
export function federatedDefinition(): string {
    return JSON.stringify({ language: 'python', entrypoint: 'main', source: databaseFunctionSource, secrets: [] });
}
/** `prefix` 'fcat' is the definition of the federated query (internal door of the foreign catalog in runs/submit.ts); the content is the same as the database function. */
export async function ensureDatabaseDefinition(session: TenantSession, actor: Principal, requestId: string, content: string, prefix: 'database' | 'fcat' = 'database'): Promise<ResourceRef> {
    const digest = contentDigest(content), id = `${prefix}-${digest.slice(7, 31)}`, ref = { tenantId: session.tenantId, workspaceId: actor.workspaceId, kind: 'pipeline', id, version: '1' };
    await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`database-definition:${session.tenantId}:${actor.workspaceId}:${id}`]);
    const prior = await getArtifact(session, actor.workspaceId, 'pipeline', id, '1');
    if (!prior)
        await registerArtifact(session, { actor, requestId, owner: 'ingestion' }, { content, manifest: { ref: { ...ref, kind: 'artifact' }, kind: 'pipeline', semver: '1.0.0', state: 'published', digest, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [], sbomDigest: digest, provenanceDigest: digest, signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' } } });
    else if (prior.content !== content || prior.manifest.digest !== digest)
        throw new Error('divergent definition');
    return ref;
}
