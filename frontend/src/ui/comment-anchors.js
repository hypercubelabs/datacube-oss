// Comments and presence inside the code editors: yellow highlight of the commented text, the small bar that appears when
// text is selected, and the colored cursors of the other people who have the same query or notebook open.
import {phrase} from '../core/i18n.js';
import {onEditorReady} from './code-editor.js';
import {notebookComments} from '../services/notebook-collab.js';
import {liveRanges, forgetLive} from '../core/comment-anchor.js';
import {resources} from '../services/resources.js';
import {EU} from '../core/editor-state.js';
import {ic} from '../core/icons.js';

const handlers = {onComment: null, onGenie: null, onMention: null, onCommentCell: null};
export const setCommentHandlers = value => Object.assign(handlers, value);
const editors = new Map(); // editor key -> entry
let lastFocused = null, settleTimer = 0, remotePeers = new Map();
const split = key => { const at = key.lastIndexOf(':'); return [key.slice(0, at), key.slice(at + 1)]; };
const range = (monaco, model, start, end) => { const a = model.getPositionAt(start), b = model.getPositionAt(end); return new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column); };

function paint(entry) {
  const {editor, monaco, sessionId, cellId} = entry, model = editor.getModel();
  if (!model) return;
  const decorations = [], order = [], tracked = liveRanges(sessionId);
  const stick = monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges;
  for (const thread of notebookComments.threads(sessionId)) {
    if (thread.resolved || thread.orphan || thread.place?.state !== 'range' || thread.anchor.cellId !== cellId) continue;
    if (!tracked.has(thread.id)) tracked.set(thread.id, {cellId, start: thread.place.start, end: thread.place.end});
    const live = tracked.get(thread.id);
    decorations.push({range: range(monaco, model, live.start, live.end), options: {inlineClassName: 'comment-anchor', stickiness: stick}});
    order.push(thread.id);
  }
  const pending = EU.commentResource === sessionId ? EU.commentAnchor : null;
  if (pending && pending.cellId === cellId && pending.endOffset > pending.startOffset && EU.rightPanel === 'comments' && EU.commentCell !== undefined) {
    decorations.push({range: range(monaco, model, pending.startOffset, pending.endOffset), options: {inlineClassName: 'comment-anchor pending', stickiness: stick}});
    order.push('pending');
  }
  entry.threads.set(decorations);
  entry.order = order;
}

// Moves the saved offsets along with the text typed in the editor.
function follow(entry) {
  const model = entry.editor.getModel();
  if (!model) return;
  const tracked = liveRanges(entry.sessionId);
  entry.order.forEach((id, index) => {
    const found = entry.threads.getRange(index);
    if (!found) return;
    const start = model.getOffsetAt(found.getStartPosition()), end = model.getOffsetAt(found.getEndPosition());
    if (id === 'pending') { if (EU.commentResource === entry.sessionId && EU.commentAnchor) { EU.commentAnchor.startOffset = start; EU.commentAnchor.endOffset = end; EU.commentAnchor.quote = model.getValue().slice(start, end).slice(0, 500); } return; }
    tracked.set(id, {cellId: entry.cellId, start, end});
  });
}

function attach(key, editor, monaco) {
  const [sessionId, cellId] = split(key);
  const entry = {key, editor, monaco, sessionId, cellId, threads: editor.createDecorationsCollection([]), remote: editor.createDecorationsCollection([]), order: []};
  editors.set(key, entry);
  editor.onDidChangeModelContent(() => {
    follow(entry);
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => notebookComments.touch(sessionId), 300);
  });
  editor.onDidChangeCursorSelection(() => barSoon(entry));
  // DAT-146: Ctrl+Alt+M (AltGr+M on Windows) opens the comment, as in the reference. The action consumes the key, so it never type over the selection.
  editor.addAction({id: 'datacube.comment', label: phrase('Add comment'), keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyM], run: () => {
    const selection = editor.getSelection(), model = editor.getModel();
    if (!model || !resources.get(sessionId) || !notebookComments.canComment(sessionId)) return;
    if (selection && !selection.isEmpty()) handlers.onComment?.({sessionId, cellId, start: model.getOffsetAt(selection.getStartPosition()), end: model.getOffsetAt(selection.getEndPosition())});
    else handlers.onCommentCell?.({sessionId, cellId});
  }});
  editor.onDidFocusEditorText(() => { lastFocused = key; });
  editor.onDidBlurEditorText(() => setTimeout(() => { if (!bar?.matches(':hover')) hideBar(); }, 150));
  editor.onDidScrollChange(hideBar);
  editor.onDidDispose(() => { if (editors.get(key) === entry) editors.delete(key); hideBar(); });
  paint(entry);
  paintRemote(entry);
}
onEditorReady(attach);

export function refreshCommentMarks(sessionId) {
  for (const entry of editors.values()) if (!sessionId || entry.sessionId === sessionId) { if (!entry.editor.getModel()) continue; paint(entry); }
  markComposingCell();
}
export function dropCommentMarks(sessionId) { forgetLive(sessionId); }

// Whole-cell comment being written: the cell gets an orange outline.
export function markComposingCell() {
  document.querySelectorAll('.notebook-cell.comment-target').forEach(node => node.classList.remove('comment-target'));
  const composing = EU.rightPanel === 'comments' && EU.commentCell && !EU.commentAnchor;
  if (composing) document.querySelector(`.notebook-cell[data-cell="${CSS.escape(EU.commentCell)}"]`)?.classList.add('comment-target');
}

// ---- the selection bar ----
let bar = null, barTimer = 0, barContext = null;
function hideBar() { clearTimeout(barTimer); bar?.remove(); bar = null; barContext = null; }
function barSoon(entry) {
  clearTimeout(barTimer);
  const selection = entry.editor.getSelection();
  if (!selection || selection.isEmpty() || !(entry.editor.hasTextFocus() || entry.editor.getDomNode()?.contains(document.activeElement))) { hideBar(); return; }
  barTimer = setTimeout(() => show(entry), 250);
}
function show(entry) {
  const {editor, sessionId, cellId} = entry, selection = editor.getSelection(), model = editor.getModel();
  // DAT-150: new query is not yet in the resources; the bar appears anyway (only the balloon is disabled).
  if (!selection || selection.isEmpty() || !model) { hideBar(); return; }
  // DAT-146: The mini bar appears whenever there is selection; the balloon is disabled until the query is saved (like the toolbar button).
  const canComment = notebookComments.canComment(sessionId);
  const spot = editor.getScrolledVisiblePosition(selection.getStartPosition()) || editor.getScrolledVisiblePosition(selection.getEndPosition()) || {left: 8, top: 36};
  const box = editor.getDomNode().getBoundingClientRect(), notebook = resources.get(sessionId)?.type === 'Notebook';
  barContext = {sessionId, cellId, start: model.getOffsetAt(selection.getStartPosition()), end: model.getOffsetAt(selection.getEndPosition())};
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'selection-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', phrase('Selection actions'));
    bar.addEventListener('mousedown', event => event.preventDefault());
    bar.addEventListener('click', event => {
      const button = event.target.closest('[data-bar]');
      if (!button || !barContext) return;
      const context = barContext;
      hideBar();
      ({genie: handlers.onGenie, comment: handlers.onComment, mention: handlers.onMention})[button.dataset.bar]?.(context);
    });
    document.body.append(bar);
  }
  bar.innerHTML = `<button type="button" data-bar="genie" aria-label="${phrase`Ask Tess Code`}" title="Tess Code">${ic('Tess Code')}</button><button type="button" data-bar="comment" aria-label="${phrase`Add comment`}" ${canComment ? '' : 'disabled'} title="${canComment ? phrase('Add comment') : phrase('Save the query to add comments')}">${ic('comment')}</button>${notebook ? `<button type="button" data-bar="mention" aria-label="${phrase`Mention someone`}" title="${phrase`Mention`}">@</button>` : ''}`;
  bar.style.left = `${Math.max(4, Math.min(window.innerWidth - 120, box.left + spot.left))}px`;
  bar.style.top = `${Math.max(4, box.top + spot.top - 36)}px`;
}

// ---- other people's cursors ----
const COLORS = 6;
const colorOf = subject => { let sum = 0; for (const char of String(subject)) sum = (sum + char.charCodeAt(0)) % 997; return sum % COLORS; };
export const peerColor = colorOf;
function paintRemote(entry) {
  const model = entry.editor.getModel();
  if (!model) return;
  const decorations = [], size = model.getValueLength();
  for (const peer of remotePeers.get(entry.sessionId) || []) {
    const cursor = peer.cursor;
    if (!cursor || cursor.cellId !== entry.cellId) continue;
    const at = Math.min(size, Math.max(0, cursor.offset)), color = `remote-color-${colorOf(peer.subjectId)}`;
    const end = Number.isInteger(cursor.endOffset) ? Math.min(size, Math.max(0, cursor.endOffset)) : at;
    if (end !== at) decorations.push({range: range(entry.monaco, model, Math.min(at, end), Math.max(at, end)), options: {inlineClassName: `remote-selection ${color}`}});
    decorations.push({range: range(entry.monaco, model, at, at), options: {beforeContentClassName: `remote-cursor ${color}`, stickiness: entry.monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges, hoverMessage: {value: peer.label}}});
  }
  entry.remote.set(decorations);
}
export function setRemotePeers(sessionId, peers) {
  remotePeers.set(sessionId, peers);
  for (const entry of editors.values()) if (entry.sessionId === sessionId) paintRemote(entry);
}
// Where my own cursor is (the focused editor, else the last one used): sent with each heartbeat.
export function ownCursor(sessionId) {
  const entry = [...editors.values()].find(value => value.sessionId === sessionId && value.editor.hasTextFocus()) || editors.get(lastFocused);
  if (!entry || entry.sessionId !== sessionId) return null;
  const model = entry.editor.getModel(), selection = entry.editor.getSelection();
  if (!model || !selection) return null;
  const offset = model.getOffsetAt(selection.getPosition()), start = model.getOffsetAt(selection.getStartPosition()), end = model.getOffsetAt(selection.getEndPosition());
  return start === end ? {cellId: entry.cellId, offset} : {cellId: entry.cellId, offset: start, endOffset: end};
}
export function selectionFor(sessionId, cellId) {
  const entry = editors.get(`${sessionId}:${cellId}`);
  return entry ? {editor: entry.editor} : null;
}
