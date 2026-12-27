// Repair run (J-C) of a job run with failed tasks: re-runs the failed tasks, or the ones chosen, in the same run, with optional parameter overrides.
// Opened from the details of a run (Runs page) and from the Runs tab of a job; the dialog has its own state, so it works on both pages.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {jobsApi} from '../services/jobs-api.js';
import {parameterRows} from '../services/job-bodies.js';
import {keyValueRows} from '../components/key-value-rows.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {renderOverlay, render} from '../shell/render.js';
import {esc, focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';

const ACTIONS = {add: 'runRepairAddParameter', remove: 'runRepairRemoveParameter', input: 'runRepairParameter'};
const state = () => S.ui.runRepair;
const FAILED = new Set(['failed', 'timed_out', 'canceled', 'expired']);

export function runRepairDialog(o) {
  const u = state();
  if (!u) return '';
  const busy = u.saving ? 'disabled' : '';
  let body;
  if (u.status === 'loading') body = `<p role="status">${phrase`Loading the tasks of this run…`}</p>`;
  else if (u.status === 'error') body = `<p class="job-detail-error" role="alert">${esc(u.error)}</p>`;
  else body = `<p class="job-detail-note">${phrase`Repair runs the failed tasks, and the tasks that depend on them, again in this run with the current configuration of the job. Tasks start from the beginning.`}</p>${u.error ? `<p class="job-detail-error" role="alert">${esc(u.error)}</p>` : ''}<div class="job-detail-radios" role="radiogroup" aria-label="${phrase`Tasks to repair`}"><label class="job-detail-check"><input type="radio" name="mode" value="failed" ${u.mode === 'failed' ? 'checked' : ''} data-in="runRepairMode"><span>${phrase`Failed tasks`}</span></label><label class="job-detail-check"><input type="radio" name="mode" value="selected" ${u.mode === 'selected' ? 'checked' : ''} data-in="runRepairMode"><span>${phrase`Choose tasks`}</span></label></div>${u.mode === 'selected' ? `<div class="job-detail-run-tasks">${u.tasks.map((t, i) => `<label class="job-detail-check"><input type="checkbox" name="task${i}" ${t.checked ? 'checked' : ''} data-in="runRepairTask" data-index="${i}"><span>${esc(t.id)}${t.state ? ` <small>(${esc(t.state)})</small>` : ''}</span></label>`).join('')}</div>` : ''}<h3>${phrase`Parameters`}</h3>${keyValueRows(u.rows, 'repair', {disabled: u.saving, addLabel: phrase('Add parameter'), actions: ACTIONS})}`;
  return `<div class="modal-wrap" data-modal-root><section class="modal job-dlg" role="dialog" aria-modal="true" aria-labelledby="run-repair-title"><form class="job-detail-card" data-submit="runRepairSave"><header><h2 id="run-repair-title">${phrase`Repair run`}</h2></header>${body}<footer><button type="button" class="btn" data-a="runRepairClose" ${busy}>${phrase`Cancel`}</button><button class="btn primary" type="submit" ${busy || u.status !== 'success' ? 'disabled' : ''}>${u.saving ? phrase('Repairing…') : phrase('Repair run')}</button></footer></form></section></div>`;
}

async function open(el) {
  const jobId = el.dataset.job, runId = el.dataset.run;
  if (!jobId || !runId) return;
  const u = S.ui.runRepair = {jobId, runId, status: 'loading', mode: 'failed', tasks: [], rows: [], saving: false, error: null};
  openOverlay('jobDetailRepair', el);
  renderOverlay();
  try {
    const [job, runs] = await Promise.all([jobsApi.get(jobId), jobsApi.runs(jobId).catch(() => [])]);
    if (state() !== u) return;
    const run = runs.find(r => r.id === runId), states = new Map((run?.tasks || []).map(t => [t.id ?? t.taskKey ?? t.key, t.state ?? t.status]));
    u.tasks = job.tasks.map(t => ({id: t.id, state: states.get(t.id) || '', checked: FAILED.has(states.get(t.id))}));
    u.rows = parameterRows(job.config?.parameters);
    u.status = 'success';
  } catch (error) {
    if (state() !== u) return;
    u.status = 'error'; u.error = error.message;
  }
  renderOverlay();
}
function close() {
  if (state()?.saving) return;
  const opener = closeOverlay();
  S.ui.runRepair = null;
  renderOverlay();
  focus(opener);
}
const rowsOf = () => state()?.rows;
export const RR = {
  runRepairOpen: open,
  runRepairClose: close,
  runRepairAddParameter() { const u = state(); if (!u || u.saving) return; u.rows.push({key: '', value: ''}); renderOverlay(); },
  runRepairRemoveParameter(el) { const u = state(), i = Number(el.dataset.index); if (!u || u.saving || !u.rows[i]) return; u.rows.splice(i, 1); renderOverlay(); },
};
export const RRI = {
  runRepairMode(el) { const u = state(); if (!u) return; u.mode = el.value === 'selected' ? 'selected' : 'failed'; renderOverlay(); },
  runRepairTask(el) { const u = state(), t = u?.tasks[Number(el.dataset.index)]; if (t) t.checked = el.checked; },
  runRepairParameter(el) { const row = rowsOf()?.[Number(el.dataset.index)]; if (row && ['key', 'value'].includes(el.dataset.field)) row[el.dataset.field] = el.value; },
};
export const RRS = {
  async runRepairSave() {
    const u = state(); if (!u || u.saving || u.status !== 'success') return;
    u.saving = true; u.error = null; renderOverlay();
    try {
      const tasks = u.mode === 'failed' ? 'failed' : u.tasks.filter(t => t.checked).map(t => t.id);
      const fresh = await jobsApi.get(u.jobId);
      await jobsApi.repair(fresh, u.runId, {tasks, parameters: u.rows});
      u.saving = false; close(); toast(phrase('Repair started'));
      window.dispatchEvent(new Event('job-run-repaired'));
      render();
    } catch (error) {
      u.saving = false;
      u.error = error.status === 404 || error.status === 501 ? phrase('Repairing a run is not available on the server yet.') : error.status === 409 || error.status === 412 ? phrase('This job changed somewhere else. Close the dialog and try again.') : error.message;
      renderOverlay();
    }
  },
};
