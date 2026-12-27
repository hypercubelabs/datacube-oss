// Internal completion of a hit cache. It is not HTTP route and does not replace the worker commit.
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ExecutionSpec, ResourceRef } from '@datacube/contracts-ts';
import { digest } from '@datacube/contracts-ts';
import { accept, refuse } from './deps.ts';
import type { Deps, Outcome } from './deps.ts';
import type { SubmitContext, SubmitResult } from './submit.ts';
import { emit, runRef, selectAttempts, selectRun, toRun } from './store.ts';

export interface CachedOrigin { runId: string; expiresAt: string }

function sameExecutionIdentity(spec: ExecutionSpec, identity: ResolvedIdentity): boolean {
  const current = identity.principal;
  const saved = spec.principal;
  return saved.tenantId === current.tenantId && saved.workspaceId === current.workspaceId
    && saved.subjectId === current.subjectId && saved.subjectKind === current.subjectKind
    && saved.purpose === current.purpose && (saved.delegatedSubjectId ?? null) === (current.delegatedSubjectId ?? null)
    && JSON.stringify([...saved.groups].sort()) === JSON.stringify([...current.groups].sort())
    && (identity.delegate?.subjectId ?? null) === (saved.delegatedSubjectId ?? null);
}

/**
 * * Closes only one newly admitted run and still queued after the Catalog cloned
 * the result within the same transaction. `false` means safe miss: run gets queued.
 */
export async function completeCachedQuery(
  deps: Deps, session: TenantSession, identity: ResolvedIdentity, runId: string, expectedRevision: number,
  origin: CachedOrigin, clone: (newRun: ResourceRef, spec: ExecutionSpec) => Promise<boolean>, ctx: SubmitContext,
): Promise<Outcome<SubmitResult>> {
  const { principal } = identity;
  const now = deps.now();
  const expiresAt = new Date(origin.expiresAt);
  if (!Number.isFinite(expiresAt.getTime())) return refuse(409, 'invalid_transition');
  const row = await selectRun(session, principal.workspaceId, runId, true);
  if (!row || row.subject_id !== principal.subjectId || !sameExecutionIdentity(row.spec, identity)) return refuse(404, 'not_found');
  if (row.revision !== expectedRevision || row.state !== 'queued' || row.attempt_count !== 0 || row.engine_id === ''
    || row.spec.engineCapability !== 'duckdb' || row.spec.outputs.length !== 0) return refuse(409, 'invalid_transition');
  if (ctx.key !== row.spec.idempotencyKey) return refuse(409, 'idempotency_conflict');
  // The watch can move between lookup and completion. This is miss, no error in the
  // newly admitted query; the worker remains responsible for the calculation.
  if (expiresAt.getTime() - now.getTime() < 30_000) return accept({ run: toRun(session.tenantId, row, []), replay: false });

  // Origin is always materialized calculation, never another hit; it locks the line against
  // a concurrent change and keeps sujeito/workspace identical.
  const source = await selectRun(session, principal.workspaceId, origin.runId, true);
  if (!source || source.run_id === row.run_id || source.subject_id !== row.subject_id || source.state !== 'succeeded'
    || source.from_result_cache || source.spec.engineCapability !== 'duckdb' || !sameExecutionIdentity(source.spec, identity)) return refuse(409, 'invalid_transition');
  const semantics = (spec: ExecutionSpec) => digest({ definition: spec.definitionDigest, runtime: spec.runtimeDigest,
    engine: spec.engineCapability, inputs: spec.inputs, parameters: spec.parameters, budget: spec.budget });
  if (semantics(source.spec) !== semantics(row.spec)) return refuse(409, 'invalid_transition');
  if ((await selectAttempts(session, principal.workspaceId, row.run_id)).length !== 0) return refuse(409, 'invalid_transition');

  // The Catalog is the copy of the lines and revalidates fontes/politics. Failed or changed:
  // no transition is created and the dispatcher executes the miss normally.
  if (!await clone(runRef(session.tenantId, row), row.spec)) return accept({ run: toRun(session.tenantId, row, []), replay: false });
  const updated = await session.query<typeof row>(
    `UPDATE fundacao.runs
        SET state='succeeded', revision=revision+1, updated_at=$4, finished_at=$4,
            from_result_cache=true, cache_origin_run_id=$5, cache_expires_at=$6
      WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND state='queued' AND revision=$7
      RETURNING ${'run_id, workspace_id, state, revision, engine_id, pool_id, subject_id, spec, spec_digest, request_id, trace_id, attempt_count, fencing_counter, cancel_reason, failure, receipt, from_result_cache, cache_origin_run_id, cache_expires_at, created_at, queued_at, updated_at, finished_at'}`,
    [session.tenantId, principal.workspaceId, runId, now, source.run_id, expiresAt, expectedRevision],
  );
  const next = updated.rows[0];
  if (!next) return refuse(409, 'revision_conflict');
  await emit(session, next, ctx.requestId);
  await record(session, { principal, operation: 'run.cache_hit', resource: { kind: 'run', id: runId }, decision: 'allowed', policyVersion: NO_POLICY, requestId: ctx.requestId, ...(ctx.traceId ? { traceId: ctx.traceId } : {}), payload: { originRunId: source.run_id, expiresAt: expiresAt.toISOString() } });
  return accept({ run: toRun(session.tenantId, next, []), replay: false });
}
