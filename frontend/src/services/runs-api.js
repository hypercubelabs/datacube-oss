// Runs through the real API. Pages are flat cursor pages, newest first; items are the Run resource.
import {request, mutate, pagePath, segment} from '../real/api.js';
import {phrase, t} from '../core/i18n.js';

export const RUN_STATES = Object.freeze(['accepted', 'queued', 'preparing', 'running', 'committing', 'succeeded', 'succeeded_with_failures', 'cancel_requested', 'failed', 'skipped', 'timed_out', 'canceled', 'expired']);
export const FINAL_STATES = Object.freeze(['succeeded', 'succeeded_with_failures', 'failed', 'skipped', 'timed_out', 'canceled', 'expired']);
const LAUNCHED = {manual: phrase('Manually'), scheduled: phrase('By scheduler'), cron: phrase('By scheduler'), api: phrase('Via API'), continuous: phrase('Continuous'), file_arrival: phrase('File arrival'), retry: phrase('Retry')};
const paramText = value => Array.isArray(value) ? value.map(p => `${p.name ?? p.key}=${p.value ?? p.default ?? ''}`).join(', ') : value && typeof value === 'object' ? Object.entries(value).map(([k, v]) => `${k}=${v?.value ?? v}`).join(', ') : '';
// What a query or notebook run (Run) executed, from the server's definitionKind (DAT-248, navigation M3).
const DEFINITION_KIND = {query: 'runs.kind.query', notebook: 'runs.kind.notebook', function: 'runs.kind.function', pipeline: 'runs.kind.pipeline', app: 'runs.kind.app', action: 'runs.kind.action', agent: 'runs.kind.agent', model: 'runs.kind.model'};
const definitionLabel = kind => DEFINITION_KIND[kind] ? t(DEFINITION_KIND[kind]) : String(kind).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
// One row of the Runs list (J-D). The server sends the job or pipeline name and id, its type, the run-as person, how it was launched, the
// end time, the error code and the parameters; a field the server does not send yet shows as a dash.
export function runView(run) {
  const started = run.startedAt ?? run.createdAt, ended = run.finishedAt ?? run.endedAt ?? null, ms = ended ? Date.parse(ended) - Date.parse(started) : null;
  const kind = String(run.type ?? run.assetType ?? run.job?.kind ?? (run.pipelineId || run.pipeline ? 'pipeline' : run.jobId || run.job ? 'job' : '')).toLowerCase();
  return {
    id: run.ref.id, state: run.state, startTime: started, endTime: ended, name: run.jobName ?? run.job?.name ?? run.name ?? '', jobId: run.jobId ?? run.job?.id ?? run.job?.ref?.id ?? '',
    type: kind === 'job' ? phrase('Job') : kind ? (kind === 'pipeline' ? phrase('Pipeline') : String(run.type ?? run.assetType)) : run.definitionKind ? definitionLabel(run.definitionKind) : '', runAs: run.runAsName ?? run.runAs?.displayName ?? (typeof run.runAs === 'string' ? run.runAs : ''),
    launched: LAUNCHED[run.trigger] ?? '', duration: Number.isFinite(ms) ? ms : null, errorCode: run.errorCode ?? run.failure?.code ?? '', parameters: paramText(run.parameters),
  };
}
// A job or pipeline run (WorkflowRun) as opposed to a query run (Run): it has tasks, not attempts or a result of its own.
export const isWorkflowRun = run => run?.type === 'job' || run?.type === 'pipeline';
export const stateLabel = state => phrase(String(state).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()));
const checkRun = run => {
  if (!run || !run.ref?.id || typeof run.state !== 'string' || !Array.isArray(run.attemptIds) || typeof run.createdAt !== 'string') throw new Error(phrase('The server returned an incompatible run.'));
  return run;
};

export const runsApi = {
  // filters (J-D): name, runAs, type ('job'|'pipeline'), pipelineType, errorCode, runId and the from/to window (local date-time text) go to the server (runListQuery).
  // serverFiltered is false only when the server refused them (400) and the page came back with status alone: the screen then filters locally.
  async list({cursor, status, limit = 25, signal, filters = {}} = {}) {
    let base = pagePath('/v1/runs', cursor, limit), path;
    if (status) base += `&status=${encodeURIComponent(status)}`;
    path = base;
    for (const key of ['name', 'runAs', 'type', 'pipelineType', 'errorCode', 'runId']) if (filters[key]) path += `&${key}=${encodeURIComponent(filters[key])}`;
    for (const [key, param] of [['start', 'from'], ['end', 'to']]) { const t = Date.parse(filters[key]); if (Number.isFinite(t)) path += `&${param}=${encodeURIComponent(new Date(t).toISOString())}`; }
    // Server without new filters (J-D) refuses the request: repeats only with status and page; screen filters the rest locally.
    let body, serverFiltered = true;
    try { body = (await request(path, {signal})).body; }
    catch (error) { if (path === base || error?.status !== 400) throw error; serverFiltered = false; body = (await request(base, {signal})).body; }
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible run page.'));
    return {items: body.items.map(checkRun), nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null, serverFiltered};
  },

  async get(id, signal) { const found = await request(`/v1/runs/${segment(id)}`, {signal}); return {run: checkRun(found.body), etag: found.etag}; },
  async cancel(run, etag) {
    if (!etag) throw new Error(phrase('Refresh the run to obtain its revision.'));
    const result = await mutate(`/v1/runs/${segment(run.ref.id)}/cancel`, {reason: 'user', expectedRevision: run.revision}, {etag});
    return {run: checkRun(result.body), etag: result.etag};
  },
  async attempt(run, attemptId) { return (await request(`/v1/runs/${segment(run.ref.id)}/attempts/${segment(attemptId)}`)).body; },
  async result(id, cursor, signal) { return (await request(pagePath(`/v1/results/${segment(id)}`, cursor), {signal})).body; },
};
