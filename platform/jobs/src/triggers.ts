// DAT-278 (JOB-04/05/06): Job triggers beyond cron. Everything goes through next_run_at, the same clock as the scheduler:
// interval (Periodic, from seconds to weeks), continuous (one execution after the other) and arrival of file in one volume.
import { Refusal, digest } from '@datacube/contracts-ts';
import type { JobCreateRequest, JobTrigger } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { findMemberships } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { nextOccurrenceInZone } from './timezone.ts';
import { startRun } from './execution.ts';
import { invalid } from './runtime.ts';
import type { Context, Runtime } from './runtime.ts';
import { resolveActor } from './settings.ts';
import type { JobRow } from './store.ts';

const UNIT_SECONDS = { seconds: 1, minutes: 60, hours: 3600, days: 86400, weeks: 604800 } as const;
/** The scheduler wakes up every 5 s; interval less than 10 s would not be fulfilled. */
export const MIN_PERIOD_SECONDS = 10;
/** File arrival: the volume is reread once per minute. */
export const FILE_CHECK_SECONDS = 60;
/** Continuous: After failure in a row, wait 30 seconds, 1 min, 2 min... until 1 h before the next execution. */
export const CONTINUOUS_BACKOFF = { firstSeconds: 30, maxSeconds: 3600 };

type Periodic = Extract<JobTrigger, { kind: 'periodic' }>;
export const periodSeconds = (trigger: Periodic) => trigger.interval * UNIT_SECONDS[trigger.unit];

/** First instant when the scheduler looks at the job, when creating, saving or resuming. Null: only manual. */
export function firstDue(definition: JobCreateRequest, now: Date): Date | null {
  if (definition.schedule) return nextOccurrenceInZone(definition.schedule.cron, now, definition.schedule.timezone);
  const trigger = definition.trigger;
  if (!trigger) return null;
  if (trigger.kind === 'periodic') return new Date(now.getTime() + periodSeconds(trigger) * 1000);
  return now;
}

/** Changing the definition does not mean resuming a job or advancing your watch. */
export function scheduleAfterUpdate(previous: Pick<JobRow, 'definition' | 'schedule_state' | 'next_run_at' | 'trigger_watermark'>, body: JobCreateRequest, now: Date) {
  if (!body.schedule && !body.trigger) return { state: 'none' as const, next: null, watermark: null, resetBackoff: true };
  if (previous.schedule_state === 'paused') return { state: 'paused' as const, next: null, watermark: previous.trigger_watermark ?? null, resetBackoff: false };
  const plan = (d: JobCreateRequest) => digest({ schedule: d.schedule ?? null, trigger: d.trigger ?? null });
  if (previous.schedule_state === 'active' && plan(previous.definition) === plan(body)) {
    return { state: 'active' as const, next: previous.next_run_at, watermark: previous.trigger_watermark ?? null, resetBackoff: false };
  }
  return { state: 'active' as const, next: firstDue(body, now), watermark: body.trigger?.kind === 'file_arrival' ? now : null, resetBackoff: true };
}

/** Refuses of the trigger itself: one type per job and the folder of the volume readable by the saver. */
export async function validateTrigger(rt: Runtime, s: TenantSession, i: ResolvedIdentity, b: JobCreateRequest, prior?: JobRow): Promise<Refusal | null> {
  const trigger = b.trigger;
  if (!trigger) return null;
  if (b.schedule) throw invalid('trigger');
  if (trigger.kind === 'periodic' && periodSeconds(trigger) < MIN_PERIOD_SECONDS) throw invalid('trigger.interval');
  if (trigger.kind === 'file_arrival' && !(prior && digest(trigger) === digest(prior.definition.trigger))) {
    if (!rt.volumes) return new Refusal(503, 'dependency_unavailable');
    try { await rt.volumes.arrival(s, i, trigger.url); }
    catch (error) { if (error instanceof Refusal) return error; throw error; }
  }
  return null;
}

async function runAsIdentity(rt: Runtime, s: TenantSession, job: JobRow): Promise<ResolvedIdentity | null> {
  const runAs = job.definition.runAs ?? job.owner_subject_id;
  const membership = (await findMemberships(s, runAs, job.workspace_id)).find(m => m.state === 'active');
  if (!membership) return null;
  return resolveActor(rt, s, job.workspace_id, { subjectId: runAs, subjectKind: membership.subjectKind, purpose: job.purpose });
}

/** Called by tick with job lock when next_run_at won. Returns the next instant and new file mark. */
export async function fireTrigger(rt: Runtime, s: TenantSession, job: JobRow, ctx: Context): Promise<{ next: Date; watermark?: Date }> {
  const trigger = job.definition.trigger!;
  const at = rt.now();
  if (trigger.kind === 'periodic') {
    // Delay only admits the latest occurrence of the grid; the next one remains in the same grid.
    const period = periodSeconds(trigger) * 1000, due = job.next_run_at!.getTime();
    const scheduled = new Date(due + Math.floor((at.getTime() - due) / period) * period);
    await startRun(rt, s, job, `periodic:${scheduled.toISOString()}`, job.revision, scheduled, ctx, {}, 'periodic');
    return { next: new Date(scheduled.getTime() + period) };
  }
  if (trigger.kind === 'continuous') {
    const live = Number((await s.query<{ n: string }>("SELECT count(*) AS n FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND state IN ('running','queued')",
      [s.tenantId, job.workspace_id, job.job_id])).rows[0]!.n);
    // With a live execution the job continues to win: the next tick checks out again.
    if (live) return { next: at };
    const recent = (await s.query<{ state: string; finished_at: Date | null }>(`SELECT state, finished_at FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND trigger='continuous'
      ORDER BY created_at DESC, run_id DESC LIMIT 8`, [s.tenantId, job.workspace_id, job.job_id])).rows;
    let failures = 0;
    for (const run of recent) { if (!['failed', 'timed_out'].includes(run.state)) break; failures++; }
    if (failures && recent[0]!.finished_at) {
      const wait = Math.min(CONTINUOUS_BACKOFF.firstSeconds * 2 ** (failures - 1), CONTINUOUS_BACKOFF.maxSeconds) * 1000;
      const retry = new Date(recent[0]!.finished_at.getTime() + wait);
      if (retry > at) return { next: retry };
    }
    await startRun(rt, s, job, `continuous:${at.toISOString()}`, job.revision, at, ctx, {}, 'continuous');
    return { next: at };
  }
  if (!rt.volumes) throw new Refusal(503, 'dependency_unavailable');
  const identity = await runAsIdentity(rt, s, job);
  if (!identity) throw new Refusal(404, 'not_found');
  const { newest } = await rt.volumes.arrival(s, identity, trigger.url);
  const mark = job.trigger_watermark ?? job.created_at;
  const later = (seconds: number) => new Date(at.getTime() + seconds * 1000);
  if (!newest || newest <= mark) return { next: later(FILE_CHECK_SECONDS) };
  // "Wait after last change": wait for the folder to stand still before firing.
  const quiet = trigger.waitAfterLastChangeSeconds;
  if (quiet && at.getTime() - newest.getTime() < quiet * 1000) return { next: new Date(newest.getTime() + quiet * 1000) };
  await startRun(rt, s, job, `file_arrival:${newest.toISOString()}`, job.revision, at, ctx, {}, 'file_arrival');
  return { next: later(Math.max(FILE_CHECK_SECONDS, trigger.minTimeBetweenTriggersSeconds ?? 0)), watermark: newest };
}
