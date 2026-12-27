import type { LogicalSchema, Principal, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { contentDigest, getArtifact, registerArtifact } from '@datacube/runs';
import { customFunctionSource } from './generated/custom-source.ts';

export interface CustomOutput {
  dataset: string;
  schema: LogicalSchema;
  operation: 'append' | 'replace_snapshot';
}

export function customDefinition(secrets: readonly SecretRef[], output?: CustomOutput): string {
  return JSON.stringify({
    language: 'python', entrypoint: 'main', source: customFunctionSource, secrets,
    ...(output ? { outputs: [output] } : {}),
  });
}

export async function ensureCustomDefinition(
  session: TenantSession, actor: Principal, requestId: string, content: string,
) {
  const digest = contentDigest(content);
  const ref = { tenantId: session.tenantId, workspaceId: actor.workspaceId, kind: 'pipeline', id: 'custom-' + digest.slice(7, 39), version: '1' };
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`custom-definition:${session.tenantId}:${actor.workspaceId}:${ref.id}`]);
  const existing = await getArtifact(session, actor.workspaceId, 'pipeline', ref.id, ref.version);
  if (existing) {
    if (existing.content !== content || existing.manifest.digest !== digest) throw new Error('Definition Custom Connector Diverging');
    return ref;
  }
  await registerArtifact(session, { actor, requestId, owner: 'ingestion' }, {
    content, manifest: {
      ref: { ...ref, kind: 'artifact' }, kind: 'pipeline', semver: '1.0.0', state: 'published', digest, schemaVersion: '1',
      apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' },
      dependencies: [], permissions: [], sbomDigest: digest, provenanceDigest: digest,
      signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' },
    },
  });
  return ref;
}
