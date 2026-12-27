// Readings of public routes: run, try, engine capabilities and pool. All under policy (deny by default).
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { digest } from '@datacube/contracts-ts';
import { assertValid } from '@datacube/contracts-ts';
import type { Attempt, ComputePool, EngineAdapter, Run, RunPage } from '@datacube/contracts-ts';
import { authorize, canAccessRun } from './access.ts';
import { accept, refuse } from './deps.ts';
import type { Deps, Outcome, RequestContext } from './deps.ts';
import { collectPage, decodeCursor, pageLimit } from './pagination.ts';
import { getComputePool, getEngine } from './registry.ts';
import { attemptColumns, runColumns, selectAttempt, selectAttempts, selectRun, toAttempt, toRun } from './store.ts';
import type { AttemptRow, RunRow } from './store.ts';

export async function getRun(deps: Deps, session: TenantSession, identity: ResolvedIdentity, runId: string, ctx: RequestContext): Promise<Outcome<Run>> {
  const workspaceId = identity.principal.workspaceId;
  const row = await selectRun(session, workspaceId, runId);
  // It does not exist and "it is not yours" respond equal (404): the id of another user does not confirm anything.
  if (!row || !(await canAccessRun(deps, session, identity, row, 'read', ctx))) return refuse(404, 'not_found');
  return accept(toRun(session.tenantId, row, await selectAttempts(session, workspaceId, runId)));
}

/** Minimum cause for authorized coordinators, without confusing ease expiration with timeout. */
export async function getRunTimedOut(deps:Deps,s:TenantSession,i:ResolvedIdentity,id:string,c:RequestContext):Promise<Outcome<boolean>> {
  const found=await getRun(deps,s,i,id,c);
  if(!found.ok)return found;
  const attempts=await selectAttempts(s,i.principal.workspaceId,id);
  return accept(['failed','expired'].includes(found.value.state)&&attempts.at(-1)?.outcome==='timeout');
}

/** Attempt ETag: opaque, changes when any contract field changes. */
export const attemptEtag = (attempt: Attempt): string => `"${digest(attempt).slice(7, 31)}"`;

export async function getAttempt(deps: Deps, session: TenantSession, identity: ResolvedIdentity, runId: string, attemptId: string, ctx: RequestContext): Promise<Outcome<Attempt>> {
  const workspaceId = identity.principal.workspaceId;
  const row = await selectRun(session, workspaceId, runId);
  if (!row || !(await canAccessRun(deps, session, identity, row, 'read', ctx))) return refuse(404, 'not_found');
  const attempt = await selectAttempt(session, workspaceId, runId, attemptId);
  return attempt ? accept(toAttempt(attempt)) : refuse(404, 'not_found');
}

export async function getEngineCapabilities(deps: Deps, session: TenantSession, identity: ResolvedIdentity, engineId: string, ctx: RequestContext): Promise<Outcome<{ engine: EngineAdapter; revision: number }>> {
  const record = await getEngine(session, identity.principal.workspaceId, engineId);
  if (!record) return refuse(404, 'not_found');
  if (!(await authorize(deps, session, identity, record.engine.ref, 'read', ctx))) return refuse(403, 'forbidden');
  return accept({ engine: record.engine, revision: record.revision });
}

export async function getPool(deps: Deps, session: TenantSession, identity: ResolvedIdentity, poolId: string, ctx: RequestContext): Promise<Outcome<{ pool: ComputePool; revision: number }>> {
  const record = await getComputePool(session, identity.principal.workspaceId, poolId,deps.now());
  if (!record) return refuse(404, 'not_found');
  if (!(await authorize(deps, session, identity, record.pool.ref, 'read', ctx))) return refuse(404, 'not_found');
  return accept(record);
}

/**
 * * GET /v1/runs: executions of the session workspace that a person can read (owner, or `read` policy rule), most recent first. Each item is the same Run of GET by id. The
 * cursor is only one position (creation, id); visibility is decided on each page. Optional filter by status. Reads by the same connection with identity (RLS is valid).
 */
export async function listRuns(deps: Deps, session: TenantSession, identity: ResolvedIdentity, query: { status?: string; limit?: number; cursor?: string; computePoolId?: string }, ctx: RequestContext): Promise<RunPage> {
  const workspaceId = identity.principal.workspaceId;
  const limit = pageLimit(query.limit);
  // The Compute cursor uses the Date accuracy (milisseconds), also in the draws.
  const created = query.computePoolId === undefined ? 'created_at' : "date_trunc('milliseconds', created_at)";
  const { accepted, next } = await collectPage<RunRow>(
    limit, query.cursor === undefined ? null : decodeCursor(query.cursor),
    async (after, size) => (await session.query<RunRow>(
      `SELECT ${runColumns} FROM fundacao.runs WHERE tenant_id = $1 AND workspace_id = $2 AND ($6::text IS NULL OR state = $6)
          AND ($7::text IS NULL OR pool_id = $7)
          AND ($3::timestamptz IS NULL OR (${created}, run_id) < ($3, $4))
        ORDER BY ${created} DESC, run_id DESC LIMIT $5`,
      [session.tenantId, workspaceId, after?.createdAt ?? null, after?.id ?? null, size, query.status ?? null, query.computePoolId ?? null])).rows,
    row => ({ createdAt: row.created_at, id: row.run_id }),
    row => canAccessRun(deps, session, identity, row, 'read', ctx),
  );
  const attempts = new Map<string, AttemptRow[]>();
  if (accepted.length > 0) {
    const { rows } = await session.query<AttemptRow>(
      `SELECT ${attemptColumns} FROM fundacao.run_attempts WHERE tenant_id = $1 AND workspace_id = $2 AND run_id = ANY($3::text[]) ORDER BY run_id, number`,
      [session.tenantId, workspaceId, accepted.map(row => row.run_id)]);
    for (const attempt of rows) attempts.set(attempt.run_id, [...(attempts.get(attempt.run_id) ?? []), attempt]);
  }
  return assertValid<RunPage>('RunPage', { items: accepted.map(row => toRun(session.tenantId, row, attempts.get(row.run_id) ?? [])), nextCursor: next });
}
