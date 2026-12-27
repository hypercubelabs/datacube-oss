// Schedule of the editor (DAT-275, SQL-05; notebooks in R3G): the schedules of a saved query or of a notebook are jobs of the server,
// as in the reference product. The dialog lists those jobs (GET /v1/jobs), creates one (POST /v1/jobs), pauses or resumes it and deletes it.
// A query job runs the query task on the latest saved version; a notebook job runs the notebook task on the notebook's workspace path.
import {mutate} from '../real/api.js';
import {resources} from './resources.js';
import {jobsApi, jobRow} from './jobs-api.js';
import {queryScheduleRequest, notebookScheduleRequest} from './job-bodies.js';
import {workspaceApi} from './workspace-api.js';
import {phrase, t} from '../core/i18n.js';

const cache = new Map(), paths = new Map();
// What the editor session schedules: a saved query, or a notebook of the server. A want draft has no saved version yet.
const targetOf = id => {
  const remote = resources.get(id)?.remote;
  if (remote?.notebookId) return {kind: 'notebook', notebookId: remote.notebookId};
  if (remote?.queryId && remote.version) return {kind: 'query', remote};
  return null;
};
const unsaved = () => new Error(t('editor.scheduleUnsaved'));
// The notebook task names the notebook by its workspace path (GET /v1/assets/{id}), read again at each refresh because a rename or a move changes it.
async function notebookPath(notebookId) {
  const entry = await workspaceApi.entry(notebookId);
  if (!entry?.path?.startsWith('/')) throw new Error(t('editor.scheduleNoPath'));
  paths.set(notebookId, entry.path);
  return entry.path;
}
// The schedule in words: the cron and its time zone, or "Every N days/weeks" for the periodic trigger (R2A).
const summary = job => job.schedule ? t('sqlEditor.scheduleCronZone', {cron: job.schedule.cron, zone: job.schedule.timezone || 'UTC'})
  : t(job.trigger.unit === 'weeks' ? 'sqlEditor.scheduleWeeks' : 'sqlEditor.scheduleDays', {count: job.trigger.interval});
const item = job => ({id: job.id, name: job.name, enabled: job.scheduleState === 'active', summary: summary(job), job});
const timed = job => !!job.schedule || job.trigger?.kind === 'periodic' && ['days', 'weeks'].includes(job.trigger.unit);
const runsQuery = (job, queryId) => timed(job) && job.tasks.some(task => task.kind === 'query' && task.query?.id === queryId);
const runsNotebook = (job, path) => timed(job) && job.tasks.some(task => task.kind === 'notebook' && task.notebook?.source !== 'GIT' && task.notebook?.path === path);

export const querySchedules = {
  /** A saved query or a notebook of the server: its schedules are jobs. A query draft is saved first by the editor. */
  isRemote: id => !!targetOf(id),
  list: id => (cache.get(id) || []).map(entry => ({...entry})),
  async refresh(id) {
    const target = targetOf(id);
    if (!target) throw unsaved();
    const jobs = await jobsApi.list();
    const runs = target.kind === 'query' ? job => runsQuery(job, target.remote.queryId) : (path => job => runsNotebook(job, path))(await notebookPath(target.notebookId));
    const items = jobs.filter(runs).map(item);
    cache.set(id, items);
    return items;
  },
  /** The query job runs the latest saved version of the query; the notebook job runs the saved notebook at its path, as in the reference product. */
  async create(id, form, now = new Date()) {
    const target = targetOf(id);
    if (!target) throw unsaved();
    const body = target.kind === 'query' ? queryScheduleRequest(form, {query: target.remote.ref, now})
      : notebookScheduleRequest(form, {path: paths.get(target.notebookId) || await notebookPath(target.notebookId), now});
    const result = await mutate('/v1/jobs', body);
    const created = item(jobRow(result.body, result.etag));
    cache.set(id, [created, ...(cache.get(id) || []).filter(entry => entry.id !== created.id)]);
    return created;
  },
  async setEnabled(id, scheduleId, enabled) {
    const found = (cache.get(id) || []).find(entry => entry.id === scheduleId);
    if (!found) throw new Error(phrase('This schedule no longer exists'));
    const next = item(await jobsApi.setState(found.job, enabled ? 'resume' : 'pause'));
    cache.set(id, (cache.get(id) || []).map(entry => entry.id === scheduleId ? next : entry));
  },
  async remove(id, scheduleId) {
    const found = (cache.get(id) || []).find(entry => entry.id === scheduleId);
    if (!found) throw new Error(phrase('This schedule no longer exists'));
    await jobsApi.remove(found.job);
    cache.set(id, (cache.get(id) || []).filter(entry => entry.id !== scheduleId));
  },
};
