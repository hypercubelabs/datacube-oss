// Catalog > Clean Rooms (CAT-08, part 2): notebooks, versions, reviews, auto-approval, runs and output tables on the real API.
// The server decides who may do what (Run: the executable; Review: MODIFY); a 403 turns the page read-only. Runs that are issued or running
// are read again every 5 s: each read abortions the previous one, a late answer is dropped, and the loop ends when the state sets or the page is left.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {phrase, t} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {cleanRooms, NAME, MAX_CODE_BYTES, ACTIVE_RUN} from '../services/clean-rooms.js';
import {canAddNotebook, canReview, canRunVersion} from '../pages/clean-rooms-notebooks.js';
import {roomUi, act, dialog, current, submit, forbidden} from './catalog-clean-rooms-core.js';
import {mountEditor, setLanguage, synchronizeResourceModels, disposeCellEditor, disposeResourceEditors} from '../ui/code-editor.js';

export const POLL_MS = 5000, MAX_POLL_FAILS = 3;
let reqCtl = null, pollTimer = null, seq = 0;
const hashFor = (ui, params) => `#/catalog?cleanRoom=${encodeURIComponent(ui.id)}&${params}`;
const activeNames = ui => ui.room.collaborators.filter(c => c.state === 'active').map(c => c.alias);

// One gate per read: asking for a new one aborts the previous request and makes its answer stale.
function latest() {
  reqCtl?.abort(); reqCtl = new AbortController(); const n = ++seq, signal = reqCtl.signal;
  return {signal, ok: () => n === seq && !signal.aborted};
}
export function cancelNotebooks() { reqCtl?.abort(); reqCtl = null; clearTimeout(pollTimer); pollTimer = null; seq++; }
const here = ui => S.ui.cleanRoom === ui && S.ui.route === 'catalog';
const fail = (ui, error) => { if (forbidden(error)) ui.readOnly = true; };

// ---- Loading ----
export async function loadTab(ui) {
  const gate = latest(); clearTimeout(pollTimer); Object.assign(ui, {pollFails: 0, pollStopped: false, pollError: null});
  if (!ui.room.active) return;
  if (ui.tab === 'Notebooks') await loadNotebooks(ui, gate);
  else if (ui.tab === 'Runs') await (ui.runId ? loadRun(ui, ui.runId, gate) : loadRuns(ui, gate));
}
async function loadNotebooks(ui, gate) {
  Object.assign(ui, {nbStatus: 'loading', autoStatus: 'loading', nbError: null}); render();
  const [list, auto] = await Promise.allSettled([cleanRooms.notebooks(ui.id, {signal: gate.signal}), cleanRooms.autoApproval(ui.id, {signal: gate.signal})]);
  if (!gate.ok() || !here(ui)) return;
  if (list.status === 'fulfilled') Object.assign(ui, {notebooks: list.value, nbStatus: 'ready'}); else { Object.assign(ui, {nbStatus: 'error', nbError: list.reason.message}); fail(ui, list.reason); }
  if (auto.status === 'fulfilled') Object.assign(ui, {auto: auto.value, autoStatus: 'ready'}); else Object.assign(ui, {auto: null, autoStatus: 'error'});
  render();
  if (ui.notebookId) await loadNotebook(ui, ui.notebookId, gate);
}
const editorId = (ui, nb) => `cleanroom:${ui.id}:${nb.id}`;
function fillNotebook(ui, nb, notebook, etag, versions, keepDraft = null) {
  const v = notebook.version;
  Object.assign(nb, {status: 'ready', data: notebook, etag, versions, viewNo: null, comment: '', draft: keepDraft || {language: v.language, content: v.content, executorAlias: v.executorAlias}});
  synchronizeResourceModels(editorId(ui, nb), [{id: 'code', content: nb.draft.content, language: nb.draft.language}]);
}
async function loadNotebook(ui, id, gate) {
  disposeResourceEditors(editorId(ui, {id}));
  const nb = ui.nb = {id, status: 'loading', sub: S.ui.params?.nbTab || 'Code'}; render();
  try {
    const [{notebook, etag}, versions] = await Promise.all([cleanRooms.notebook(ui.id, id, {signal: gate.signal}), cleanRooms.versions(ui.id, id, {signal: gate.signal})]);
    if (!gate.ok() || ui.nb !== nb) return;
    fillNotebook(ui, nb, notebook, etag, versions);
  } catch (error) { if (!gate.ok() || ui.nb !== nb) return; Object.assign(nb, {status: 'error', error: error.message}); fail(ui, error); }
  render();
}
function schedule(ui, delay = POLL_MS) {
  clearTimeout(pollTimer); const generation = seq;
  pollTimer = setTimeout(() => {
    pollTimer = null; if (generation !== seq || !here(ui)) return;
    const gate = latest();
    void (ui.runId ? loadRun(ui, ui.runId, gate, true) : loadRuns(ui, gate, true));
  }, delay);
}
// A failed background read: 403 / 404 stop for good and say why (403 also turns the page read-only); any other error backs off
// (10 s, 20 s) and stops after MAX_POLL_FAILS in a row, leaving the message and a Retry button.
function pollFailed(ui, error) {
  fail(ui, error);
  ui.pollError = error?.message || t('cleanRooms.loadFailed');
  if ([403, 404].includes(error?.status)) { ui.pollStopped = false; render(); return; }
  ui.pollFails = (ui.pollFails || 0) + 1;
  if (ui.pollFails >= MAX_POLL_FAILS) { ui.pollStopped = true; render(); return; }
  render(); schedule(ui, POLL_MS * 2 ** ui.pollFails);
}
const pollOk = ui => { ui.pollFails = 0; ui.pollStopped = false; ui.pollError = null; };
async function loadRuns(ui, gate, quiet = false) {
  if (!quiet) { Object.assign(ui, {runsStatus: 'loading', runsError: null}); render(); }
  try { ui.runs = await cleanRooms.runs(ui.id, {signal: gate.signal}); ui.runsStatus = 'ready'; pollOk(ui); }
  catch (error) {
    if (!gate.ok() || !here(ui)) return;
    if (quiet) { pollFailed(ui, error); return; }
    Object.assign(ui, {runsStatus: 'error', runsError: error.message}); fail(ui, error); render(); return;
  }
  if (!gate.ok() || !here(ui)) return;
  render();
  if ((ui.runs || []).some(r => ACTIVE_RUN.has(r.state))) schedule(ui);
}
async function loadRun(ui, id, gate, quiet = false) {
  if (!quiet || !ui.run || ui.run.id !== id) { ui.run = {id, status: 'loading'}; quiet = false; render(); }
  let data;
  try { data = await cleanRooms.getRun(ui.id, id, {signal: gate.signal}); }
  catch (error) {
    if (!gate.ok() || !here(ui)) return;
    if (quiet) { pollFailed(ui, error); return; }
    Object.assign(ui.run, {status: 'error', error: error.message}); fail(ui, error); render(); return;
  }
  if (!gate.ok() || !here(ui)) return;
  pollOk(ui);
  const run = ui.run; run.status = 'ready'; run.data = data; render();
  if (ACTIVE_RUN.has(data.state)) { schedule(ui); return; }
  if (data.state === 'succeeded' && !run.final) await loadFinal(ui, run, gate);
}
// Once the run succeeded: the SQL preview (only the executor) and the output tables (executor and owner). A 403 or 404 means "not yours to see".
async function loadFinal(ui, run, gate) {
  run.final = true;
  // The room already says who may see what: the executable reads the SQL result and the tables, the owner only the tables, any else else nothing (no request at all).
  const executor = run.data.executorAlias === ui.room.me?.alias, owner = !!ui.room.isOwner;
  Object.assign(run, {resultStatus: executor ? 'loading' : 'hidden', outputsStatus: executor || owner ? 'loading' : 'hidden'}); render();
  if (!executor && !owner) return;
  const [result, outs] = await Promise.allSettled([executor ? cleanRooms.runResult(ui.id, run.id, {signal: gate.signal}) : Promise.reject(Object.assign(new Error(''), {status: 403})), cleanRooms.outputs(ui.id, run.id, {signal: gate.signal})]);
  if (!gate.ok() || ui.run !== run || !here(ui)) return;
  const settle = (outcome, key, status, put) => {
    if (outcome.status === 'fulfilled') { put(outcome.value); run[status] = 'ready'; return; }
    run[status] = 'hidden'; if (![403, 404].includes(outcome.reason?.status)) ui.error = outcome.reason?.message || null;
  };
  settle(result, 'result', 'resultStatus', value => { run.result = value; });
  settle(outs, 'outputs', 'outputsStatus', value => { run.outputs = value; });
  render();
}

// ---- Click actions ----
const autoDefaults = ui => ({authorAlias: ui.auto?.authorAlias || '', runnerAlias: ui.auto?.runnerAlias || activeNames(ui)[0] || ''});
export const NBA = {
  cleanRoomNotebookAddOpen(el) {
    const ui = roomUi(); if (!ui || !canAddNotebook(ui)) return;
    const options = activeNames(ui);
    disposeCellEditor('cleanroom:new', 'code');
    dialog('cleanRoomNotebook', el, {name: '', language: 'sql', content: '', executorAlias: ui.room.me?.alias || options[0] || '', options, roomId: ui.id}); focus('input[name=name]');
  },
  cleanRoomPollRetry() { const ui = roomUi(); if (ui) void loadTab(ui); },
  cleanRoomVersionView(el) { const nb = roomUi()?.nb; if (!nb) return; nb.viewNo = Number(el.dataset.no); render(); },
  cleanRoomVersionAsk(el) {
    const ui = roomUi(), nb = ui?.nb; if (!nb || nb.status !== 'ready' || !canReview(ui)) return;
    const v = nb.data.version, d = nb.draft, problem = codeProblem(d.content);
    if (problem) { ui.error = problem; return render(); }
    if (d.content === v.content && d.language === v.language && d.executorAlias === v.executorAlias) { ui.error = t('cleanRooms.err.unchanged'); return render(); }
    ui.error = null; dialog('cleanRoomConfirm', el, {kind: 'newVersion', name: nb.data.name});
  },
  cleanRoomNotebookRemoveAsk(el) { const nb = roomUi()?.nb; if (nb?.status === 'ready') dialog('cleanRoomConfirm', el, {kind: 'removeNotebook', name: nb.data.name}); },
  cleanRoomRunCancelAsk(el) { const run = roomUi()?.run; if (run?.status === 'ready') dialog('cleanRoomConfirm', el, {kind: 'cancelRun', name: run.data.notebookName}); },
  async cleanRoomRun() {
    const ui = roomUi(), nb = ui?.nb; if (!nb || nb.status !== 'ready' || !canRunVersion(ui, nb.data.version)) return;
    let made;
    await act(ui, async () => { made = await cleanRooms.run(ui.id, nb.data.id, nb.data.version.versionNo); }, () => { toast(t('cleanRooms.runStarted')); location.hash = hashFor(ui, 'tab=Runs&run=' + encodeURIComponent(made.id)); });
  },
  async cleanRoomReview(el) {
    const ui = roomUi(), nb = ui?.nb; if (!nb || nb.status !== 'ready' || !canReview(ui)) return;
    const decision = el.dataset.decision === 'reject' ? 'reject' : 'approve', comment = String(nb.comment || '').trim();
    if (decision === 'reject' && !comment) { ui.error = t('cleanRooms.err.rejectComment'); return render(); }
    await act(ui, async () => {
      await cleanRooms.review(ui.id, nb.data.id, nb.data.version.versionNo, {decision, comment});
      const [{notebook, etag}, versions] = await Promise.all([cleanRooms.notebook(ui.id, nb.data.id), cleanRooms.versions(ui.id, nb.data.id)]);
      fillNotebook(ui, nb, notebook, etag, versions, nb.draft);
    }, () => toast(t(decision === 'approve' ? 'cleanRooms.approved' : 'cleanRooms.rejected')));
  },
  async cleanRoomAutoSave() {
    const ui = roomUi(); if (!ui || !ui.room.canManage) return;
    const draft = {...autoDefaults(ui), ...(ui.autoDraft || {})};
    if (!draft.runnerAlias) { ui.error = t('cleanRooms.err.runner'); return render(); }
    await act(ui, async () => { ui.auto = await cleanRooms.setAutoApproval(ui.id, draft); ui.autoDraft = null; }, () => toast(t('cleanRooms.autoSaved')));
  },
  async cleanRoomAutoRemove() {
    const ui = roomUi(); if (!ui || !ui.room.canManage || !ui.auto) return;
    await act(ui, async () => { await cleanRooms.removeAutoApproval(ui.id); ui.auto = null; ui.autoDraft = null; }, () => toast(t('cleanRooms.autoRemoved')));
  },
  async cleanRoomOutputPreview(el) {
    const ui = roomUi(), run = ui?.run; if (!run || run.status !== 'ready') return;
    const name = el.dataset.name, preview = run.preview = {name, status: 'loading'}; render();
    try { const data = await cleanRooms.outputRows(ui.id, run.id, name); if (run.preview !== preview) return; Object.assign(preview, {status: 'ready', data}); }
    catch (error) { if (run.preview !== preview) return; Object.assign(preview, {status: 'error', error: error.message}); fail(ui, error); }
    if (S.ui.cleanRoom === ui) render();
  },
};

// ---- Input actions (typing never re-renders, so the caret stays) ----
export const NBI = {
  cleanRoomNbDraft(el) { const nb = S.ui.cleanRoom?.nb; if (nb?.draft) { nb.draft[el.dataset.field] = el.value; if (el.dataset.field === 'language') void setLanguage(editorId(S.ui.cleanRoom, nb) + ':code', el.value).catch(() => {}); if (S.ui.cleanRoom.error) S.ui.cleanRoom.error = null; } },
  cleanRoomReviewDraft(el) { const nb = S.ui.cleanRoom?.nb; if (nb) nb.comment = el.value; },
  cleanRoomAutoDraft(el) { const ui = S.ui.cleanRoom; if (ui?.room) ui.autoDraft = {...autoDefaults(ui), ...(ui.autoDraft || {}), [el.dataset.field]: el.value}; },
};

// ---- Submit actions ----
function codeProblem(content) {
  const text = String(content ?? '');
  if (!text.trim()) return t('cleanRooms.err.code');
  if (text.includes('\0')) return t('cleanRooms.err.nul');
  if (new TextEncoder().encode(text).length > MAX_CODE_BYTES) return t('cleanRooms.err.codeSize');
  return '';
}
export const NBS = {
  async cleanRoomNotebookSave() {
    const o = S.ui.overlay?.type === 'cleanRoomNotebook' ? S.ui.overlay : null; if (!o || o.saving) return;
    const name = String(o.name ?? '').trim();
    const problem = !NAME.test(name) ? t('cleanRooms.err.name') : !['sql', 'python'].includes(o.language) ? t('cleanRooms.err.language') : !o.options.includes(o.executorAlias) ? t('cleanRooms.err.executor') : codeProblem(o.content);
    if (problem) { o.error = problem; return renderOverlay(); }
    await submit(o, async () => {
      const {notebook} = await cleanRooms.addNotebook(o.roomId, {name, language: o.language, content: o.content, executorAlias: o.executorAlias});
      if (current() !== o) return;
      closeOverlay(); renderOverlay(); toast(t('cleanRooms.notebookAdded'));
      location.hash = `#/catalog?cleanRoom=${encodeURIComponent(o.roomId)}&tab=Notebooks&notebook=${encodeURIComponent(notebook.id)}`;
    });
  },
};

// Delete notebook, new version and Cancel run share the one confirmation dialog of part 1.
export const isNotebookKind = kind => kind === 'removeNotebook' || kind === 'newVersion' || kind === 'cancelRun';
export async function confirmNotebook(o, ui) {
  await submit(o, async () => {
    const nb = ui.nb;
    if (o.kind === 'removeNotebook') {
      await cleanRooms.removeNotebook(ui.id, nb.data.id, nb.etag);
      if (current() !== o) return;
      closeOverlay(); renderOverlay(); toast(t('cleanRooms.notebookRemoved')); location.hash = hashFor(ui, 'tab=Notebooks');
    } else if (o.kind === 'newVersion') {
      const made = await cleanRooms.newVersion(ui.id, nb.data.id, nb.etag, nb.draft);
      const versions = await cleanRooms.versions(ui.id, nb.data.id).catch(() => nb.versions);
      if (current() !== o) return;
      fillNotebook(ui, nb, made.notebook, made.etag, versions); closeOverlay(); renderOverlay(); render(); toast(t('cleanRooms.versionCreated'));
    } else {
      // The poll in flight must not overwrite what Cancel stores: abort it, drop the timer and make any late answer stale.
      reqCtl?.abort(); reqCtl = null; clearTimeout(pollTimer); pollTimer = null; seq++;
      let data;
      try { data = await cleanRooms.cancelRun(ui.id, ui.run.id); }
      catch (error) { if (ACTIVE_RUN.has(ui.run?.data?.state) && here(ui)) schedule(ui); throw error; }
      if (current() !== o) return;
      ui.run.data = data; if (ACTIVE_RUN.has(data.state) && here(ui)) schedule(ui); closeOverlay(); renderOverlay(); render(); toast(t('cleanRooms.runCanceled'));
    }
  });
}

export const dialogLanguage = value => { void setLanguage('cleanroom:new:code', value).catch(() => {}); };

// ---- Code editor (the project's Monaco editor, mounted after each render on the placeholders the pages draw) ----
// Only the draft of someone who may change code (page) and the Add notebook dialog get an editor; other collaborators' code stays a text block.
export function hydrateCleanRoomEditors() {
  for (const host of document.querySelectorAll('[data-cr-editor]')) {
    const kind = host.dataset.crEditor, ui = S.ui.cleanRoom, o = S.ui.overlay?.type === 'cleanRoomNotebook' ? S.ui.overlay : null;
    const target = () => kind === 'dialog' ? (S.ui.overlay?.type === 'cleanRoomNotebook' ? S.ui.overlay : null) : S.ui.cleanRoom?.nb?.draft;
    const source = kind === 'dialog' ? o : ui?.nb?.draft; if (!source) continue;
    const key = kind === 'dialog' ? 'cleanroom:new:code' : editorId(ui, ui.nb) + ':code', busy = kind === 'dialog' ? !!o.saving : !!ui.busy;
    void mountEditor(host, {key, value: source.content, language: source.language === 'python' ? phrase('Python') : 'SQL', editorOptions: {readOnly: busy, fontSize: 13, lineHeight: 20, lineNumbers: 'on', quickSuggestions: false},
      onChange: value => { const draft = target(); if (!draft) return; draft.content = value; const owner = kind === 'dialog' ? draft : S.ui.cleanRoom; if (owner.error) owner.error = null; },
    }).catch(() => {});
  }
}
