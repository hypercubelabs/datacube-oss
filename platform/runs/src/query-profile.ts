// Query profile (DAT-275, SQL-24): the profile per operator that the DuckDB worker measured in the query execution.
// Recorded in the run commit (the same transaction in which it becomes succeeded) and read by Query History, only by those
// who requested the run, as the result lines (rowCount): the operator counts reflect what the policy of that person missed.
import { assertValid, isValid } from '@datacube/contracts-ts';
import type { QueryProfile } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';

/** The profile that came from the worker, conferred against the contract and the tree (each operator in his position, the parent before the child). What does not follow is not recorded. */
export function queryProfileOf(measured: unknown, runId: string, measuredAt: Date): QueryProfile | null {
  if (measured === null || typeof measured !== 'object' || Array.isArray(measured)) return null;
  const profile = { ...(measured as Record<string, unknown>), runId, measuredAt: measuredAt.toISOString() };
  if (!isValid('QueryProfile', profile)) return null;
  const operators = (profile as QueryProfile).operators;
  return operators.every((operator, index) => operator.id === index && (operator.parent === null || operator.parent < index)) ? profile as QueryProfile : null;
}

export async function storeQueryProfile(session: TenantSession, workspaceId: string, runId: string, attemptId: string, measured: unknown, now: Date): Promise<boolean> {
  const profile = queryProfileOf(measured, runId, now);
  // Profile out of contract does not overturn the commit: run follows without Query profile, as a run from before this measure.
  if (!profile) return false;
  await session.query(
    `INSERT INTO fundacao.run_profiles (tenant_id, workspace_id, run_id, attempt_id, profile) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [session.tenantId, workspaceId, runId, attemptId, profile]);
  return true;
}

const OWN = `FROM fundacao.run_profiles p JOIN fundacao.runs r ON r.tenant_id = p.tenant_id AND r.workspace_id = p.workspace_id AND r.run_id = p.run_id
  WHERE p.tenant_id = $1 AND p.workspace_id = $2 AND r.subject_id = $3`;

/** Which of these runs of the person have Query profile (one reading per page of the Query History). */
export async function ownQueryProfiles(session: TenantSession, workspaceId: string, subjectId: string, runIds: readonly string[]): Promise<Set<string>> {
  if (runIds.length === 0) return new Set();
  const { rows } = await session.query<{ run_id: string }>(`SELECT p.run_id ${OWN} AND p.run_id = ANY($4::text[])`, [session.tenantId, workspaceId, subjectId, [...new Set(runIds)]]);
  return new Set(rows.map(row => row.run_id));
}

/** The Query profile of a person run; null if there is no (run of another person, still running, result of the cache, failure or old run). */
export async function ownQueryProfile(session: TenantSession, workspaceId: string, subjectId: string, runId: string): Promise<QueryProfile | null> {
  const { rows } = await session.query<{ profile: QueryProfile }>(`SELECT p.profile ${OWN} AND p.run_id = $4`, [session.tenantId, workspaceId, subjectId, runId]);
  return rows[0] ? assertValid('QueryProfile', rows[0].profile) : null;
}
