import { assertValid } from '@datacube/contracts-ts';
import type { Job, JobCreateRequest, JobRun, ResourceRef } from '@datacube/contracts-ts';
import type { Actor } from './settings.ts';
import type { TenantSession } from '@datacube/db';
import { activeContext } from './run-context.ts';
import type { RepairContext } from './run-context.ts';

export interface JobRow {
  workspace_id: string; job_id: string; owner_subject_id: string; owner_kind: 'human' | 'service'; purpose: string;
  run_as_author:Actor; notification_author:Actor; definition: JobCreateRequest; schedule_state: Job['scheduleState']; next_run_at: Date | null; revision: number; created_at: Date; tombstoned_at: Date | null;
  /** File arrival trigger: Only files changed after this instant fire. */
  trigger_watermark?: Date | null;
}
export interface RunRow {
  workspace_id: string; job_id: string; run_id: string; occurrence: string; expected_revision: number;
  trigger: JobRun['trigger']; scheduled_for: Date | null; state: JobRun['state']; tasks: JobRun['tasks']; definition: JobCreateRequest;
  run_as:string; run_as_kind:'human'|'service'; purpose:string; run_as_author:Actor; notification_author:Actor; started_at:Date|null;
  request_digest?:string|null; repair_number?:number; repair_context?:RepairContext|null; cycle_started_at?:Date|null;
  /** emails: the e-mails of the event (R2A, SQL-05), sent together; their delivery is in deliverries['email']. */
  events:Record<string,JobEvent>;
  stop_reason:'timeout'|'policy_revoked'|null;
  failure_code: JobRun['failureCode']; cancel_requested_at: Date | null; created_at: Date; finished_at: Date | null;
}
export const jobColumns = 'workspace_id, job_id, owner_subject_id, owner_kind, purpose, definition, schedule_state, next_run_at, revision, created_at, tombstoned_at, run_as_author, notification_author, trigger_watermark';
export const runColumns = 'workspace_id, job_id, run_id, occurrence, expected_revision, trigger, scheduled_for, state, tasks, definition, failure_code, cancel_requested_at, created_at, finished_at, run_as, run_as_kind, purpose, run_as_author, notification_author, started_at, events, stop_reason, request_digest, repair_number, repair_context, cycle_started_at';
export const ref = (session: TenantSession, ws: string, kind: string, id: string): ResourceRef => ({ tenantId: session.tenantId, workspaceId: ws, kind, id, version: '1' });
export function jobView(session: TenantSession, row: JobRow): Job {
  return assertValid('Job', { ref: ref(session, row.workspace_id, 'job', row.job_id), ...row.definition, ownerSubjectId: row.owner_subject_id,
    scheduleState: row.schedule_state, nextRunAt: row.next_run_at?.toISOString() ?? null, revision: row.revision, createdAt: row.created_at.toISOString() });
}
export function runView(session: TenantSession, row: RunRow): JobRun {
  const active=activeContext(row);
  return assertValid('JobRun', { ref: ref(session, row.workspace_id, 'job-run', row.run_id), job: ref(session, row.workspace_id, 'job', row.job_id),
    jobRevision:row.repair_context?.jobRevision??row.expected_revision,
    runAs:active.run_as,repairCount:row.repair_number??0,startedAt:row.started_at?.toISOString()??null,parameters:Object.fromEntries((active.definition.parameters??[]).map(p=>[p.name,p.default])), trigger: row.trigger, scheduledFor: row.scheduled_for?.toISOString() ?? null, state: row.cancel_requested_at && row.state === 'running' ? 'cancel_requested' : row.state, tasks: row.tasks, failureCode: row.failure_code, cancelRequestedAt: row.cancel_requested_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(), finishedAt: row.finished_at?.toISOString() ?? null });
}
export async function loadJob(session: TenantSession, ws: string, id: string, lock = false): Promise<JobRow | null> {
  return (await session.query<JobRow>(`SELECT ${jobColumns} FROM jobs.jobs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, ws, id])).rows[0] ?? null;
}
export type JobEvent = {name:string;state:string;at:string;destinations:string[];emails?:string[];deliveries:Record<string,string>;author?:Actor};
/** Event with some unmade shipment: destination without delivery or e-mails without delivery. */
export const eventPending = (e: JobEvent) => e.destinations.some(d => !e.deliveries[d]) || !!e.emails?.length && !e.deliveries.email;
export async function saveRun(session: TenantSession, row: RunRow): Promise<void> {
  await session.query('UPDATE jobs.job_runs SET tasks=$4, state=$5, failure_code=$6, cancel_requested_at=$7, finished_at=$8,started_at=$9,events=$10,stop_reason=$11,notification_pending=($12 OR EXISTS(SELECT 1 FROM jobs.task_attempts a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.run_id=$3 AND a.notification_pending)),cycle_started_at=$13 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',
    [session.tenantId, row.workspace_id, row.run_id, JSON.stringify(row.tasks), row.state, row.failure_code, row.cancel_requested_at, row.finished_at,row.started_at,JSON.stringify(row.events),row.stop_reason,Object.values(row.events).some(eventPending),row.cycle_started_at??null]);
}
