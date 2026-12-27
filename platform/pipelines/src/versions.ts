import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import {bindPipelineRuntimes} from './runtimes.ts';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { PipelineVersion } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { accept, refuse } from '@datacube/runs';
import type { Outcome } from '@datacube/runs';
import { invalid, validateDraft } from './dag.ts';
import { audit, executable, pipelineAccess } from './runtime.ts';
import type { Context, Runtime } from './runtime.ts';
import { loadVersion, lockPipeline, nextRevision, versionColumns, versionNumber, versionView } from './store.ts';
import type { VersionRow } from './store.ts';

export function requireRevision(actual: number, expected: number): void {
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  if (expected !== actual) throw new Refusal(409, 'revision_conflict');
}

/** Create v1 (without If-Match) or the next version (If-Match of the last draft/published). Do not copy execution status. */
export async function createVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, value: unknown, expected: number | null, key: string, ctx: Context): Promise<Outcome<PipelineVersion>> {
  const ws = identity.principal.workspaceId;
  const draft = validateDraft(value, session.tenantId, ws);
  const decision = await pipelineAccess(rt, session, identity, draft.pipelineId, 'write', ctx);
  if (!decision.ok) return decision;
  const payload = digest({ ws, draft, expected });
  const operation = 'pipeline.version.create';
  const replay = await beginIdempotent<PipelineVersion>(session, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) return accept(replay.replay);
  await lockPipeline(session, ws, draft.pipelineId);
  const current = await loadVersion(session, ws, draft.pipelineId);
  if (expected === null ? current !== null : current === null) throw new Refusal(409, 'revision_conflict');
  if (current && expected !== null) requireRevision(current.revision, expected);
  const number = (current?.version_no ?? 0) + 1;
  // Global review by pipeline: an old etag of v1 never married by accident with v2.
  const revision = await nextRevision(session, ws, draft.pipelineId);
  const { rows } = await session.query<VersionRow>(`INSERT INTO transformacao.pipelines
    (tenant_id, workspace_id, pipeline_id, version_no, revision, definition, definition_digest, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${versionColumns}`, [session.tenantId, ws, draft.pipelineId, number, revision, JSON.stringify(draft), digest(draft), identity.principal.subjectId]);
  const result = versionView(session, ws, rows[0]!);
  await bindPipelineRuntimes(session,ws,draft.pipelineId,`v${number}-r${revision}`,[draft.runtime,...draft.steps.flatMap(step=>step.runtime?[step.runtime]:[])]);
  await audit(rt, session, identity, draft.pipelineId, operation, decision.value.policyVersion, ctx, { version: number, digest: result.digest });
  await finishIdempotent(session, identity.principal.subjectId, operation, key, payload, result);
  return accept(result);
}

export async function changeVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, label: string, value: unknown, expected: number, key: string, publish: boolean, ctx: Context): Promise<Outcome<PipelineVersion>> {
  const ws = identity.principal.workspaceId;
  const number = versionNumber(label);
  if (number === null) return refuse(404, 'not_found');
  const decision = await pipelineAccess(rt, session, identity, id, publish ? 'publish' : 'write', ctx);
  if (!decision.ok) return decision;
  const draft = publish ? null : validateDraft(value, session.tenantId, ws);
  if (draft && draft.pipelineId !== id) throw invalid('pipelineId');
  const operation = publish ? 'pipeline.version.publish' : 'pipeline.version.edit';
  const payload = digest({ ws, id, label, draft, expected });
  const replay = await beginIdempotent<PipelineVersion>(session, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) return accept(replay.replay);
  await lockPipeline(session, ws, id);
  const row = await loadVersion(session, ws, id, number);
  if (!row) return refuse(404, 'not_found');
  requireRevision(row.revision, expected);
  if (row.state !== 'draft') return refuse(409, 'invalid_transition');
  if (publish) {
    const ready = await executable(rt, session, identity, row.definition, ctx);
    if (!ready.ok) return ready;
  }
  const definition = draft ?? row.definition;
  const revision = await nextRevision(session, ws, id);
  await bindPipelineRuntimes(session,ws,id,`v${number}-r${revision}`,[definition.runtime,...definition.steps.flatMap(step=>step.runtime?[step.runtime]:[])]);
  const { rows } = await session.query<VersionRow>(`UPDATE transformacao.pipelines
    SET state = $5, definition = $6, definition_digest = $7, revision = $8
    WHERE tenant_id = $1 AND workspace_id = $2 AND pipeline_id = $3 AND version_no = $4 RETURNING ${versionColumns}`,
    [session.tenantId, ws, id, number, publish ? 'published' : 'draft', JSON.stringify(definition), digest(definition), revision]);
  const result = versionView(session, ws, rows[0]!);
  await audit(rt, session, identity, id, operation, decision.value.policyVersion, ctx, { version: number, digest: result.digest });
  await finishIdempotent(session, identity.principal.subjectId, operation, key, payload, result);
  return accept(result);
}

export async function readVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, label: string, ctx: Context): Promise<Outcome<PipelineVersion>> {
  const ws = identity.principal.workspaceId;
  const number = versionNumber(label);
  if (number === null) return refuse(404, 'not_found');
  const decision = await pipelineAccess(rt, session, identity, id, 'read', ctx);
  if (!decision.ok) return decision;
  const row = await loadVersion(session, ws, id, number);
  return row ? accept(versionView(session, ws, row)) : refuse(404, 'not_found');
}
