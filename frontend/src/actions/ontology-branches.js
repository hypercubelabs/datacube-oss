// DAT-131: ontology branches. Loads the branches and the review of one proposal, and runs every action on the real API:
// create, switch, discard, update to the current Main, open the proposal, comment, review, preview objects and merge.
import {S} from '../core/store.js';
import {BR} from '../core/ontology-branch-strings.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {branchApi, activeBranch, setActiveBranch} from '../services/ontology-branches-api.js';
import {createBody, rebaseBody, reviewBody, isLive} from '../services/ontology-branches-bodies.js';
import {openForm, openConfirm} from './dx-dialog.js';
import {ensureTypes} from './ontology.js';

const friendly = (error, fallback = BR.fail) => error?.serverMessage || error?.message || fallback;
const goto = hash => { location.hash = hash.replace(/^#/, ''); };
export const brState = () => (S.ui.br ||= {list: {status: 'idle', items: [], error: ''}, filter: '', review: null, loaded: false});
const review = () => brState().review;
let controller;

/** Loads the branches once per visit; a branch that was merged or discarded elsewhere is dropped from this tab. */
export async function ensureBranches(force = false) {
  const u = brState();
  if (u.list.status === 'loading' || (u.loaded && !force)) return;
  u.list = {...u.list, status: 'loading', error: ''};
  try {
    const items = [];
    let cursor = '';
    for (let n = 0; n < 5; n++) { const page = await branchApi.list({cursor}); items.push(...page.items); cursor = page.nextCursor || ''; if (!cursor) break; }
    u.list = {status: 'ready', items, error: ''}; u.loaded = true;
    const current = activeBranch();
    if (current && !items.some(b => b.ref.id === current && isLive(b.state))) { setActiveBranch(null); await ensureTypes(new AbortController().signal); }
  } catch (error) { u.list = {status: 'error', items: [], error: friendly(error, BR.loadFail)}; }
  render();
}
export const branchOf = id => brState().list.items.find(b => b.ref.id === id) || null;
export const currentBranch = () => (activeBranch() ? branchOf(activeBranch()) : null);

export async function loadProposal() {
  const id = (S.ui.params || {}).b;
  controller?.abort(); controller = new AbortController();
  const signal = controller.signal;
  const prior = review();
  const keep = prior?.id === id ? prior : null;
  brState().review = {id, status: keep ? 'refreshing' : 'loading', error: '', branch: keep?.branch ?? null, diff: keep?.diff ?? null, activity: keep?.activity ?? [], preview: keep?.preview ?? {}, choices: keep?.choices ?? {}, form: keep?.form ?? {title: '', summary: '', message: '', comment: ''}, busy: false, note: null, open: keep?.open ?? {}};
  render();
  try {
    const [branch, diff, activity] = await Promise.all([branchApi.get(id, signal), branchApi.diff(id, signal), branchApi.activity(id, signal)]);
    if (signal.aborted) return;
    const r = review();
    Object.assign(r, {status: 'ready', branch, diff, activity: activity.items});
    if (!r.form.title) r.form.title = branch.proposal?.title || branch.name;
  } catch (error) { if (signal.aborted) return; Object.assign(review(), {status: 'error', error: [403, 404].includes(error?.status) ? BR.notAllowed : friendly(error, BR.loadFail)}); }
  render();
}
const reload = async note => { await ensureBranches(true); await loadProposal(); if (note) { const r = review(); if (r) r.note = note; render(); } };
async function guarded(work, ok) {
  const r = review();
  if (!r || r.busy) return;
  r.busy = true; r.note = null; render();
  try { await work(); if (ok) toast(ok); await reload(ok ? {ok: true, text: ok} : null); }
  catch (error) {
    const stale = error?.status === 409 || error?.status === 412;
    await reload({ok: false, text: stale && !error.serverMessage ? BR.stale : friendly(error)});
  }
  const again = review(); if (again) again.busy = false; render();
}

export const BRA = {
  dxBranchNew() {
    openForm({title: BR.newTitle, note: BR.newNote, vals: {name: '', desc: ''}, fields: [{key: 'name', label: BR.nameL, req: true, ph: BR.namePh}, {key: 'desc', label: BR.descL}], label: BR.create, run(v) {
      let body;
      try { body = createBody(v.name, v.desc); } catch { return v.name.trim().toLowerCase() === 'main' ? BR.reserved : BR.nameRequired; }
      return (async () => {
        try {
          const made = await branchApi.create(body);
          setActiveBranch(made.ref.id); await ensureBranches(true); await ensureTypes(new AbortController().signal);
          toast(BR.created(made.name)); render();
        } catch (error) { return friendly(error); }
      })();
    }});
  },
  dxBranchDiscard(el) {
    const id = el?.dataset?.id || activeBranch(), b = branchOf(id);
    if (!b || !isLive(b.state)) return;
    openConfirm({title: BR.discardTitle, text: BR.discardText(b.name), label: BR.discard, run() {
      return (async () => {
        try {
          await branchApi.discard(id);
          if (activeBranch() === id) setActiveBranch(null);
          await ensureBranches(true); await ensureTypes(new AbortController().signal);
          toast(BR.discarded(b.name));
          if ((S.ui.params || {}).view === 'proposal') goto('#/ontology?view=proposals'); else render();
        } catch (error) { return friendly(error); }
      })();
    }});
  },
  dxBranchOpen(el) { goto(`#/ontology?view=proposal&b=${encodeURIComponent(el.dataset.id)}`); },
  dxBranchUse(el) { setActiveBranch(el.dataset.id); toast(BR.switched(branchOf(el.dataset.id)?.name || '')); ensureTypes(new AbortController().signal).then(() => { goto('#/ontology'); render(); }); },
  brFilter(el) { brState().filter = el.dataset.value; render(); },
  brRetry() { return ensureBranches(true); },
  brRefresh() { return loadProposal(); },
  brAutoApproval(el) {
    const r = review();
    if (!r?.branch?.canManageAutoApproval) return;
    const body = {autoApproveProposals: !!el.checked, expectedRevision: r.branch.revision};
    return guarded(() => branchApi.settings(r.id, body), BR.autoApprovalSaved);
  },
  brOpenToggle(el) { const r = review(); if (r) { const k = el.dataset.key; r.open[k] = !r.open[k]; render(); } },
  brRevert(el) { return guarded(() => branchApi.revert(review().id, el.dataset.kind, el.dataset.rid), BR.reverted); },
  brRebase() { const r = review(); return guarded(() => branchApi.rebase(r.id, rebaseBody(r.diff, r.choices)), BR.updated); },
  brPropose() {
    const r = review(), title = r.form.title.trim();
    if (!title) { r.note = {ok: false, text: BR.titlePh}; render(); return; }
    if (!r.branch.changes.length) { r.note = {ok: false, text: BR.needsChanges}; render(); return; }
    if (r.branch.conflictCount) { r.note = {ok: false, text: BR.conflictBlocks}; render(); return; }
    return guarded(() => branchApi.propose(r.id, r.form.summary.trim() ? {title: title.slice(0, 120), description: r.form.summary.trim().slice(0, 2000)} : {title: title.slice(0, 120)}), BR.proposalOpened);
  },
  brApprove() { const r = review(); return guarded(() => branchApi.review(r.id, reviewBody('approve', r.form.message)), BR.approved); },
  brAskChanges() { const r = review(); return guarded(() => branchApi.review(r.id, reviewBody('request-changes', r.form.message)), BR.changesAsked); },
  brComment(el) {
    const r = review(), text = r.form.comment.trim();
    if (!text) return;
    const body = el?.dataset?.kind ? {message: text, resourceKind: el.dataset.kind, resourceId: el.dataset.rid} : {message: text};
    return guarded(async () => { await branchApi.comment(r.id, body); r.form.comment = ''; }, BR.commentSent);
  },
  async brPreview(el) {
    const r = review(), typeId = el.dataset.rid;
    if (!r || !typeId) return;
    r.preview[typeId] = {status: 'loading'}; render();
    try { r.preview[typeId] = {status: 'ready', data: await branchApi.preview(r.id, {typeId, limit: 10})}; }
    catch (error) { r.preview[typeId] = {status: 'error', error: error?.status === 403 ? BR.notAllowed : friendly(error, BR.previewFail)}; }
    render();
  },
  brMerge() {
    const r = review(), name = r.branch.name, n = r.branch.changes.length;
    openConfirm({title: BR.mergeTitle, text: BR.mergeText(name, n), label: BR.merge, danger: false, run() {
      return (async () => {
        try {
          await branchApi.merge(r.id);
          if (activeBranch() === r.id) setActiveBranch(null);
          await ensureTypes(new AbortController().signal);
          toast(BR.merged(name)); await reload({ok: true, text: BR.merged(name)});
        } catch (error) { await reload({ok: false, text: error?.status === 409 || error?.status === 400 ? BR.mergeFail : friendly(error)}); }
      })();
    }});
  },
};
export const BRI = {
  brChoice(el) { const r = review(); if (r) { r.choices[el.dataset.key] = el.value; } },
  brTitle(el) { const r = review(); if (r) r.form.title = el.value.slice(0, 120); },
  brSummary(el) { const r = review(); if (r) r.form.summary = el.value.slice(0, 2000); },
  brMessage(el) { const r = review(); if (r) r.form.message = el.value.slice(0, 2000); },
  brCommentText(el) { const r = review(); if (r) r.form.comment = el.value.slice(0, 2000); },
  async dxBranchSel(el) {
    const id = el.value === 'main' ? null : el.value;
    setActiveBranch(id);
    toast(id ? BR.switched(branchOf(id)?.name || '') : BR.onMain);
    await ensureTypes(new AbortController().signal);
    render();
  },
};
