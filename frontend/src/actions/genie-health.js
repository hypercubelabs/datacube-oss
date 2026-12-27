// DAT-178 T6: actions of Monitor and Benchmark of a Tess Agent, on the real API. Running benchmarks costs model calls, so it only runs on a click.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {phrase, t} from '../core/i18n.js';
import {newHealthState, isRunning} from '../components/genie-health.js';
import {agentHealthApi} from '../services/agent-health-api.js';
import {errorText, MAX_CASES_PER_RUN} from '../services/agent-health-bodies.js';

const room = () => { const u = S.ui.genieAgents; if (!u?.selected) throw Error(phrase('This Tess Agent is unavailable.')); if (u.healthFor !== u.selected.id) { u.healthFor = u.selected.id; u.health = newHealthState(); u.roomView = 'chat'; } return u; };
const live = (u, id) => S.ui.genieAgents === u && u.selected?.id === id;
let poll = null, seq = 0;

async function loadHealth(u) {
  const h = u.health, id = u.selected.id, mine = ++seq;
  h.loading = true; h.error = null; render();
  try {
    const data = await agentHealthApi.health(id, {range: h.range, rating: h.rating, status: h.status});
    if (mine !== seq || !live(u, id)) return;
    h.data = data; h.forbidden = false;
  } catch (error) {
    if (mine !== seq || !live(u, id)) return;
    if (error?.status === 403) h.forbidden = true; else h.error = errorText(error);
  }
  h.loading = false; render();
}
async function loadBench(u, {quiet = false} = {}) {
  const h = u.health, id = u.selected.id;
  if (!quiet) { h.benchLoading = true; h.benchError = null; render(); }
  try {
    const data = await agentHealthApi.benchmarks(id);
    if (!live(u, id)) return;
    h.bench = data; h.forbidden = false; h.benchError = null;
  } catch (error) {
    if (!live(u, id)) return;
    if (error?.status === 403) h.forbidden = true; else h.benchError = errorText(error);
  }
  h.benchLoading = false; render();
  keepPolling(u);
}
/** While an execution is running, look again every few seconds; stops by itself when it finishes or the person leaves the tab. */
function keepPolling(u) {
  clearTimeout(poll); poll = null;
  if (!isRunning(u.health) || u.roomView !== 'benchmark') return;
  poll = setTimeout(() => { if (live(u, u.selected?.id) && u.roomView === 'benchmark') void loadBench(u, {quiet: true}); }, 3000);
}
const enter = u => { clearTimeout(poll); if (u.roomView === 'monitor') void loadHealth(u); else if (u.roomView === 'benchmark') void loadBench(u); };

async function addFrom(u, work) {
  const h = u.health;
  if (h.busy) return;
  h.busy = true; render();
  try { await work(); toast(t('health.addedToast')); }
  catch (error) { h.error = errorText(error); h.benchError = errorText(error); toast(errorText(error), true); }
  h.busy = false; render();
}
async function runCases(u, ids) {
  const h = u.health, id = u.selected.id;
  if (h.busy || isRunning(h)) return;
  h.busy = true; h.notice = null; render();
  try {
    await agentHealthApi.run(id, ids);
    h.selected = {};
    h.notice = t('health.runStarted');
    await loadBench(u, {quiet: true});
  } catch (error) { h.benchError = errorText(error); toast(errorText(error), true); }
  h.busy = false; render();
}

export const GHA = {
  genieRoomView(el) { const u = room(); u.roomView = el.dataset.value; u.roomPanel = null; render(); enter(u); },
  ghRetry() { enter(room()); },
  async ghOpen(el) {
    const u = room(), h = u.health, id = el.dataset.id;
    if (h.open === id) { h.open = null; render(); return; }
    h.open = id; h.detail = null; h.detailError = null; render();
    try { const detail = await agentHealthApi.detail(u.selected.id, id); if (h.open === id) h.detail = detail; }
    catch (error) { if (h.open === id) h.detailError = errorText(error); }
    render();
  },
  ghClose() { room().health.open = null; render(); },
  ghToBenchmark(el) {
    const u = room(), h = u.health, conversation = el.dataset.conversation, message = el.dataset.message;
    void addFrom(u, async () => { await agentHealthApi.addFromRating(u.selected.id, conversation, message); h.added[message] = true; if (h.detail) h.detail.addedFromDetail = true; await loadBench(u, {quiet: true}); });
  },
  ghRunAll() { const u = room(); void runCases(u, null); },
  ghRunSelected() { const u = room(), h = u.health, ids = (h.bench?.cases ?? []).filter(c => h.selected[c.id]).map(c => c.id); if (ids.length > MAX_CASES_PER_RUN) { toast(t('health.tooMany', {max: MAX_CASES_PER_RUN}), true); return; } void runCases(u, ids); },
  ghAddCase() { const h = room().health; h.form = {question: '', expected: '', busy: false}; render(); },
  ghFormCancel() { room().health.form = null; render(); },
  ghSave() {
    const u = room(), h = u.health, f = h.form; if (!f || f.busy) return;
    if (!f.question.trim()) { toast(t('health.needQuestion'), true); return; }
    f.busy = true;
    void addFrom(u, async () => { try { await agentHealthApi.addManual(u.selected.id, f); h.form = null; await loadBench(u, {quiet: true}); } finally { f.busy = false; } });
  },
};
// Change/input handlers (selects, checkboxes, text fields) and form submit.
export const GHI = {
  ghRange(el) { const u = room(); u.health.range = el.value; void loadHealth(u); },
  ghRating(el) { const u = room(); u.health.rating = el.value; void loadHealth(u); },
  ghStatus(el) { const u = room(); u.health.status = el.value; void loadHealth(u); },
  ghPick(el) { const h = room().health; h.selected[el.dataset.id] = el.checked; render(); },
  ghField(el) { const h = room().health; if (h.form) h.form[el.dataset.field] = el.value; },
};
export const GHS = {ghSave: GHA.ghSave};
