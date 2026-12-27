// Published definitions of intake: the same function (connectors/file/ingest.py, embedded in generated/function-source.ts) with two entry points.
//   dead end validate: only returns report (nothing is published);
//   load with one output: the destination dataset with the candidate schema; publishes by way of DAT-36 (saging, schema conferred, CAS and lineage).
// They are immutable artifacts and addressed by the content: the id carries the beginning of the digest, so the same function with the same destination is the same artifact.
import { createHash } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import type { ArtifactManifest, LogicalSchema, Principal, ResourceRef } from '@datacube/contracts-ts';
import { contentDigest, getArtifact, registerArtifact } from '@datacube/runs';
import { fileFunctionSource } from './generated/function-source.ts';

/** Type of artifact of the intake definitions: the step of a data pipeline. */
export const definitionKind = 'pipeline';

interface DefinitionInput {
  prefix: 'ingest-validate' | 'ingest-load' | 'zerobus-load';
  entrypoint: 'validate' | 'load' | 'load_zerobus';
  outputs?: Array<{ dataset: string; schema: LogicalSchema; operation?: 'replace_snapshot' }>;
}

export const definitionBody = (input: Pick<DefinitionInput, 'entrypoint' | 'outputs'>): string =>
  JSON.stringify({ language: 'python', entrypoint: input.entrypoint, source: fileFunctionSource, secrets: [], ...(input.outputs ? { outputs: input.outputs } : {}) });

function manifestFor(ref: ResourceRef, digest: string): ArtifactManifest {
  return {
    ref: { ...ref, kind: 'artifact' }, kind: definitionKind, semver: '1.0.0', state: 'published', digest, schemaVersion: '1',
    apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [],
    sbomDigest: digest, provenanceDigest: digest,
    // The signature of the artifacts is from another task (the record does not check it): this is a marker, not a signature.
    signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' },
  };
}

/** Ensures the artifact (published the first time, reuse later) and returns the reference to ExecutionRequest. */
export async function ensureDefinition(session: TenantSession, actor: Principal, requestId: string, input: DefinitionInput): Promise<ResourceRef> {
  const content = definitionBody(input);
  const digest = contentDigest(content);
  const id = `${input.prefix}-${digest.slice(7, 31)}`;
  const ref: ResourceRef = { tenantId: session.tenantId, workspaceId: actor.workspaceId, kind: definitionKind, id, version: '1' };
  // Two requests publishing the same definition at the same time: the second wait the first (the primary key would refuse repeated).
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ingestion-definition\n${session.tenantId}\n${actor.workspaceId}\n${id}`]);
  const existing = await getArtifact(session, actor.workspaceId, definitionKind, id, '1');
  if (!existing) {
    await registerArtifact(session, { actor, requestId, owner: 'ingestion' }, { manifest: manifestFor(ref, digest), content });
  } else if (existing.manifest.digest !== digest || existing.content !== content) {
    // The id is the beginning of content digest: an artifact with this id and other content is not ours (never runs).
    throw new Error('definition of ingestion with exchanged content');
  }
  return ref;
}

/** Short and stable id of a list of columns (for log names and tests). */
export const shortDigest = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 12);
