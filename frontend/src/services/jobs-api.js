import {phrase} from '../core/i18n.js';
import {personLabel,loadPeople} from './people.js';
// Jobs through the real API: list, detail, create, run now, run history, pause and summarize. No edit or delete exist.
import {request, mutate, pagePath, segment} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';
import {jobRequest, commandBody, jobUpdateRequest, runBody, repairBody, cloneRequest, pipelineScheduleRequest, visualPrepScheduleRequest, JOB_CONFIG_KEYS} from './job-bodies.js';

const quoted = revision => `"${revision}"`;
const owner = id => personLabel(id);
export const jobRow = (job, etag = null) => {
  if (!job?.ref?.id || !Array.isArray(job.tasks)) throw new Error(phrase('The server returned an incompatible job.'));
  return {
    id: job.ref.id, ref: job.ref, etag: etag || quoted(job.revision), name: job.name, type: 'Job', ownerId: job.ownerSubjectId, owner: owner(job.ownerSubjectId),
    description: job.description ?? null, tags: job.tags ?? [], tasks: job.tasks, schedule: job.schedule ?? null, trigger: job.trigger ?? null, scheduleState: job.scheduleState, nextRunAt: job.nextRunAt ?? null, revision: job.revision, createdAt: job.createdAt ?? null,
    // Settings of the job panel (J-A): kept as the server sent them, absent while the server does not return them yet.
    config: Object.fromEntries(JOB_CONFIG_KEYS.filter(key => job[key] !== undefined && job[key] !== null).map(key => [key, job[key]])),
  };
};
export const runRow = run => {
  if (!run?.ref?.id) throw new Error(phrase('The server returned an incompatible job run.'));
  return {id: run.ref.id, ref: run.ref, trigger: run.trigger, scheduledFor: run.scheduledFor ?? null, status: run.state, tasks: Array.isArray(run.tasks) ? run.tasks : [], errorCode: run.failureCode ?? run.errorCode ?? '', createdAt: run.createdAt, finishedAt: run.finishedAt ?? null, cancelRequestedAt: run.cancelRequestedAt ?? null, runAs: run.runAs ?? null, parameters: run.parameters ?? null, raw: run};
};
const page = (body, map) => {
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return {items: body.items.map(map), nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
};
export const jobsApi = {
  async list({signal} = {}) {
    const items = [];
    let cursor;
    for (let n = 0; n < 5; n++) { const next = page((await request(pagePath('/v1/jobs', cursor, 100), {signal})).body, row => jobRow(row)); items.push(...next.items); cursor = next.nextCursor; if (!cursor) break; }
    return items;
  },
  async get(id, signal) { const found = await request(`/v1/jobs/${segment(id)}`, {signal}); return jobRow(found.body, found.etag); },
  async runs(id, signal) { return page((await request(pagePath(`/v1/jobs/${segment(id)}/runs`, null, 50), {signal})).body, runRow).items; },
  // Saved queries with their full reference (the task needs tenant, workspace and the numeric version).
  async queries(signal) {
    const items = [];
    let cursor;
    for (let n = 0; n < 5; n++) {
      const body = (await request(pagePath('/v1/queries', cursor, 100), {signal})).body;
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible query page.'));
      for (const q of body.items) if (q?.ref?.id && /^[1-9][0-9]{0,8}$/.test(String(q.ref.version))) items.push({id: q.ref.id, name: q.name || q.ref.id, ref: q.ref});
      cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null; if (!cursor) break;
    }
    return items;
  },
  // Clone: the job read just before (tasks, trigger and settings) created again under a new name.
  async clone(job, name) { const result = await mutate('/v1/jobs', cloneRequest(job, name)); return jobRow(result.body, result.etag); },
  // Schedule of an ETL pipeline: a job that runs the pipeline on the trigger chosen in the editor.
  async schedulePipeline(form) { const result = await mutate('/v1/jobs', pipelineScheduleRequest(form)); return jobRow(result.body, result.etag); },
  async scheduleVisualPrep(form) { const result = await mutate('/v1/jobs', visualPrepScheduleRequest(form)); return jobRow(result.body, result.etag); },
  async create(form) { const result = await mutate('/v1/jobs', jobRequest(form)); return jobRow(result.body, result.etag); },
  // If-Match "revision" and Idempotency-Key; 409 means someone else changed the job.
  // options (J-C): parameters of this run only and onlyTasks (Run task, Run now with different settings).
  async run(job, options = null) { const result = await mutate(`/v1/jobs/${segment(job.id)}/runs`, options ? runBody(options) : commandBody(), {etag: job.etag || quoted(job.revision)}); return runRow(result.body); },
  // Repair run (J-C): re-runs the failed tasks ('failed') or the chosen ones in the same run.
  async repair(job, runId, options) { const result = await mutate(`/v1/jobs/${segment(job.id)}/runs/${segment(runId)}/repair`, repairBody(options), {etag: job.etag || quoted(job.revision)}); return runRow(result.body); },
  // Edit (PUT with the whole job), delete (200 with the tombstone) and cancel of a run (If-Match is the revision of the job).
  async update(job, patch) { const result = await request(`/v1/jobs/${segment(job.id)}`, {method: 'PUT', body: jobUpdateRequest(job, patch), etag: job.etag || quoted(job.revision), key: crypto.randomUUID()}); return jobRow(result.body, result.etag); },
  async remove(job) { await request(`/v1/jobs/${segment(job.id)}`, {method: 'DELETE', etag: job.etag || quoted(job.revision), key: crypto.randomUUID()}); },
  async cancelRun(job, runId) { const result = await mutate(`/v1/jobs/${segment(job.id)}/runs/${segment(runId)}/cancel`, commandBody(), {etag: job.etag || quoted(job.revision)}); return runRow(result.body); },
  async setState(job, action) { const result = await mutate(`/v1/jobs/${segment(job.id)}/${action}`, commandBody(), {etag: job.etag || quoted(job.revision)}); return jobRow(result.body, result.etag); },
};
