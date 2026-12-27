// Private source and manifesto: Gateway authorization compares exactly this content.
import type { Principal, ResourceRef, LogicalSchema, SecretRef } from '@datacube/contracts-ts';
import { contentDigest, getArtifact, registerArtifact } from '@datacube/runs';
import type { TenantSession } from '@datacube/db';
import { odataFunctionSource } from './generated/odata-source.ts';
export function odataDefinition(password: SecretRef, output?: {
    dataset: string;
    schema: LogicalSchema;
    operation: 'append' | 'replace_snapshot';
}): string {
    return JSON.stringify({ language: 'python', entrypoint: 'main', source: odataFunctionSource, secrets: [password], ...(output ? { outputs: [output] } : {}) });
}
export async function ensureODataDefinition(session: TenantSession, actor: Principal, requestId: string, content: string): Promise<ResourceRef> {
    const digest = contentDigest(content), id = `odata-${digest.slice(7, 31)}`, ref = { tenantId: session.tenantId, workspaceId: actor.workspaceId, kind: 'pipeline', id, version: '1' };
    await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`odata-definition:${session.tenantId}:${actor.workspaceId}:${id}`]);
    const prior = await getArtifact(session, actor.workspaceId, 'pipeline', id, '1');
    if (!prior)
        await registerArtifact(session, { actor, requestId, owner: 'ingestion' }, { content, manifest: { ref: { ...ref, kind: 'artifact' }, kind: 'pipeline', semver: '1.0.0', state: 'published', digest, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [], sbomDigest: digest, provenanceDigest: digest, signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' } } });
    else if (prior.content !== content || prior.manifest.digest !== digest)
        throw new Error('divergent definition');
    return ref;
}
