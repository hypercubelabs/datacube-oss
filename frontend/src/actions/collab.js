// Comments, presence and saved-text sync of the open query or notebook (the glue between the panel, the editors and the server).
import {phrase} from '../core/i18n.js';
import {EU} from '../core/editor-state.js';
import {S} from '../core/store.js';
import {renderOverlay, render} from '../shell/render.js';
import {focus, esc} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {authoring} from '../services/authoring.js';
import {resources} from '../services/resources.js';
import {notebookComments} from '../services/notebook-collab.js';
import {collabApi} from '../services/collab-api.js';
import {editorRemote} from '../services/editor-remote.js';
import {loadPeople, personLabel} from '../services/people.js';
import {sessionInfo} from '../core/session-info.js';
import {refreshCommentMarks, setCommentHandlers, setRemotePeers, ownCursor, peerColor, markComposingCell} from '../ui/comment-anchors.js';
import {synchronizeResourceModels} from '../ui/code-editor.js';
import {nbtOpen} from './notebook-tess.js';

const TICK = 3000, PEER_SECONDS = 10;
// DAT-146: the tab id survives when reloading (sessionStorage is per tab), so the old session is overwritten instead of appearing as "another tab".
const tab = (() => {
  try { const saved = sessionStorage.getItem('datacube.presence.tab'); if (saved) return saved; } catch { /* no storage */ }
  const fresh = Math.random().toString(36).slice(2, 10);
  try { sessionStorage.setItem('datacube.presence.tab', fresh); } catch { /* no storage */ }
  return fresh;
})();
const friendly = error => error?.message || phrase('Something went wrong. Try again.');

export function openCommentComposer(id, {cell = null, anchor = null, draft = ''} = {}) {
  EU.replyTo = null; EU.rightPanel = 'comments'; EU.commentTab = 'open';
  if (!anchor && resources.get(id)?.remote?.fileId) anchor = notebookComments.anchorFor(id, cell || 'primary', null);
  EU.commentResource = id; EU.commentCell = anchor?.cellId ?? cell; EU.commentAnchor = anchor; EU.commentDraft = draft; EU.mention = null;
  renderOverlay(); refreshCommentMarks(id); markComposingCell(); focus('.comment-composer textarea');
  loadComments(id);
}
export function loadComments(id) {
  if (!id || !notebookComments.remote(id)) return;
  loadPeople().then(() => notebookComments.refresh(id)).catch(error => toast(friendly(error), true));
}
export {refreshCommentMarks};

// ---- @ suggestions in the comment box ----
const endOfBox = () => { const box = document.querySelector('.comment-composer textarea'); if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } };
export function commentInput(el) {
  EU.commentDraft = el.value;
  // DAT-143: no reliable cursor position (0 with text, or missing), the end of the text is worth: the newly typed @ always opens the list.
  const caret = el.selectionStart > 0 ? el.selectionStart : el.value.length;
  const found = /(^|\s)@([^\s@]*)$/.exec(el.value.slice(0, caret));
  const next = found ? {query: found[2].toLowerCase()} : null;
  if ((next?.query ?? null) !== (EU.mention?.query ?? null)) { EU.mention = next; renderOverlay(); endOfBox(); }
}
export function pickMention(label) {
  EU.commentDraft = (EU.commentDraft || '').replace(/(^|\s)@[^\s@]*$/, `$1@${label} `);
  EU.mention = null; renderOverlay(); endOfBox();
}

// ---- who is here ----
const peers = new Map(); // sessionId -> [{subjectId, label, lastSeenAt, cursor}] (everyone, me included)
const initial = label => (String(label || '?')[0] || '?').toUpperCase();
// DAT-143: "(you)" only in the tab itself; the same person in another tab appears as another presence.
// Like the reference product: your own avatar is not shown while you are alone; other people (or the same person in another tab) are.
const avatars = (list, me) => list.filter(peer => !peer.self).map(peer => `<span class="presence-avatar presence-color-${peerColor(peer.subjectId)}" data-brand-skip title="${esc(peer.label)}${peer.self ? phrase(' (you)') : peer.subjectId === me ? phrase(' (you, another tab)') : ''}" aria-label="${phrase`${esc(peer.label)} is here`}">${esc(initial(peer.label))}</span>`).join('');
function paintPresence(id) {
  const html = avatars(peers.get(id) || [], sessionInfo.get().subjectId);
  for (const node of document.querySelectorAll(`[data-presence="${CSS.escape(id)}"]`)) node.innerHTML = html;
}
function paintCounts(id) {
  const open = notebookComments.counts(id).open;
  for (const node of document.querySelectorAll(`[data-collab-count="${CSS.escape(id)}"]`)) node.textContent = node.dataset.style === 'bracket' ? (open ? ` (${open})` : '') : (open ? String(open) : '');
}

const loops = new Map();
const target = id => { const meta = resources.get(id)?.remote; return meta?.notebookId ? {kind: 'notebook', id: meta.notebookId} : meta?.queryId && meta.version ? {kind: 'query', id: meta.queryId} : null; };
const open = id => S.ui.route === 'editor' && [EU.activeId, EU.splitId].includes(id);
async function tick(id, count) {
  const to = target(id), me = sessionInfo.get().subjectId;
  if (!to) {
    if (resources.get(id)?.remote?.fileId && EU.rightPanel === 'comments' && count % 2 === 1) await notebookComments.refresh(id);
    return;
  }
  const own = ownCursor(id);
  const items = await collabApi.beat(to.kind, to.id, own ? {...own, tab} : null, undefined, tab);
  await loadPeople();
  const isSelf = item => item.subjectId === me && item.sessionId === tab;
  const mine = items.find(isSelf), now = mine ? Date.parse(mine.lastSeenAt) : Math.max(0, ...items.map(item => Date.parse(item.lastSeenAt)));
  const alive = items.filter(item => isSelf(item) || now - Date.parse(item.lastSeenAt) <= PEER_SECONDS * 1000);
  peers.set(id, alive.map(item => ({subjectId: item.subjectId, label: personLabel(item.subjectId), lastSeenAt: item.lastSeenAt, cursor: item.cursor ?? null, self: isSelf(item)})));
  paintPresence(id);
  // The colored cursors of the others; the same person in another tab counts as another cursor (never my own tab).
  setRemotePeers(id, alive.filter(item => item.cursor && !isSelf(item)).map(item => ({subjectId: item.subjectId, label: personLabel(item.subjectId), cursor: item.cursor})));
  // Comments and saved text of the others, every other beat.
  if (count % 2 === 1) {
    await notebookComments.refresh(id).catch(() => {});
    await syncSaved(id).catch(() => {});
  }
}
// A newer saved query of someone else else places mine while I have no unsaved changes.
async function syncSaved(id) {
  const session = authoring.get(id);
  if(!session||session.resource.type!=='Query'||session.dirty||session.run||resources.get(id)?.remote?.contextDirty)return;
  const baseline=session.sourceSignature,etag=resources.get(id)?.remote?.etag,context=JSON.stringify(resources.get(id)?.remote?.context),sql=await editorRemote.refresh(id);
  if(sql===null)return;const current=authoring.get(id);if(current!==session||session.dirty||session.run||session.sourceSignature!==baseline||resources.get(id)?.remote?.etag!==etag||resources.get(id)?.remote?.contextDirty||JSON.stringify(resources.get(id)?.remote?.context)!==context)return;
  editorRemote.adopt(id,sql.saved,sql.etag);authoring.patch(id,sql.document); synchronizeResourceModels(id, authoring.cells(id)); authoring.save(id, {version: false}); render();
}
// Called after every render: keeps one loop per open saved query or notebook.
export function collabAfterRender() {
  if (S.ui.route !== 'editor') return;
  for (const id of new Set([EU.activeId, EU.splitId].filter(Boolean))) {
    if (notebookComments.canComment(id) && !loops.has(id)) {
      let count = 0, busy = false;
      const timer = setInterval(async () => {
        if (!open(id)) { clearInterval(timer); loops.delete(id); peers.delete(id); notebookComments.forget(id); return; }
        if (busy || document.hidden) return;
        busy = true;
        try { await tick(id, count++); } catch { /* the next beat tries again */ } finally { busy = false; }
      }, TICK);
      loops.set(id, timer);
      loadComments(id);
      tick(id, 0).catch(() => {});
    }
    if (target(id) || notebookComments.canComment(id)) { notebookComments.reconcile(id); refreshCommentMarks(id); paintCounts(id); paintPresence(id); }
  }
}

// What the selection bar does, and what happens when the comments change.
export function bindCollab() {
  setCommentHandlers({
    onCommentCell: ctx => openCommentComposer(ctx.sessionId, {cell: ctx.cellId}),
    onComment: ctx => openCommentComposer(ctx.sessionId, {anchor: notebookComments.anchorFor(ctx.sessionId, ctx.cellId, {start: ctx.start, end: ctx.end})}),
    onMention: ctx => openCommentComposer(ctx.sessionId, {anchor: notebookComments.anchorFor(ctx.sessionId, ctx.cellId, {start: ctx.start, end: ctx.end}), draft: '@'}),
    onGenie: ctx => { if (resources.get(ctx.sessionId)?.type === 'Query') { EU.rightPanel = 'genie'; renderOverlay(); } else nbtOpen(ctx.sessionId, ctx.cellId); },
  });
  notebookComments.subscribe(id => {
    paintCounts(id); refreshCommentMarks(id);
    const typing = document.activeElement?.closest?.('.editor-drawer') && document.activeElement.tagName === 'TEXTAREA';
    if (EU.rightPanel === 'comments' && S.ui.route === 'editor' && !typing) renderOverlay();
  });
}
