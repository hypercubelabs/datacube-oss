// Tess inside notebook cells (Ctrl + I): the prompt box of the cell, the suggestion shown in the editor (green) until it is accepted or
// rejected, and the first-cell prompt of an empty notebook. Generation uses the real Tess API.
import {phrase} from '../core/i18n.js';
import {EU} from '../core/editor-state.js';
import {nbt, pk, pendingOf} from '../core/notebook-tess-state.js';
import {authoring} from '../services/authoring.js';
import {tessApi, KINDS} from '../services/tess-api.js';
import {tessStatus} from '../services/tess-status.js';
import {datasetRefs} from '../services/tess-context.js';
import {editorFor, replaceEditorText, setLanguage, synchronizeResourceModels} from '../ui/code-editor.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {focus} from '../core/utils.js';
import {ROTATING, rotating} from '../components/notebook-tess.js';

const decorations = new Map();
let controller;
const session = id => { const value = id && authoring.get(id); return value?.resource.type === 'Notebook' ? value : null; };
const paneId = el => el?.closest?.('[data-resource-id]')?.dataset.resourceId || EU.focusedId || EU.activeId;
const cellOf = (id, cellId) => authoring.cells(id).find(cell => cell.id === cellId);
const keyOf = (id, cellId) => `${id}:${cellId}`;
const clearMark = key => { decorations.get(key)?.clear(); decorations.delete(key); };
const focusInput = () => { const go = () => focus('[data-focus="nbt-input"]'); go(); requestAnimationFrame(go); setTimeout(go, 80); };
const syncBox = (el, draft) => { const button = el.closest('.nbt-box')?.querySelector('[data-nbt-generate]'); if (button) button.disabled = !draft.trim(); };
const target = el => [paneId(el), el?.closest?.('[data-cell]')?.dataset.cell];

// Opens the box of a cell (Ctrl + I, the Tess icon of the cell, "generate" of the placeholder, the divider's Tess button).
export function nbtOpen(id, cellId, draft = '') {
  const s = session(id), t = nbt();
  if (!s || !cellOf(id, cellId)) return false;
  if (!s.canEdit) { toast(phrase('You cannot edit this notebook'), true); return false; }
  if (tessStatus.isOff()) { toast(phrase('Tess is turned off'), true); return false; }
  if (t.busy) { toast(phrase('Wait for Tess to finish or stop it first')); return false; }
  if (cellOf(id, cellId).collapsed) authoring.patchCell(id, cellId, {collapsed: false});
  Object.assign(t, {at: pk(id, cellId), draft, error: '', hi: -1, menu: false}); s.activeCell = cellId;
  render(); focusInput(); return true;
}

async function generate(id, cellId, prompt) {
  const t = nbt(), s = session(id), cell = cellOf(id, cellId);
  if (!s || !cell || !prompt.trim() || t.busy) return;
  if (tessStatus.isOff() && await tessStatus.refresh({force: true}) === 'off') { t.error = KINDS.unavailable; render(); focusInput(); return; }
  const key = keyOf(id, cellId), editor = editorFor(key), current = String(editor?.getValue() ?? cell.content ?? '');
  controller?.abort(); const mine = controller = new AbortController();
  if (t.hist.at(-1) !== prompt) t.hist.push(prompt);
  Object.assign(t, {at: pk(id, cellId), draft: prompt, busy: true, error: '', hi: -1}); render(); focusInput();
  try {
    const datasets = await datasetRefs({sql: current, signal: mine.signal});
    const selectedLanguage = String(cell.language || authoring.defaultLanguage(id)).toLowerCase();
    if (!['python', 'sql'].includes(selectedLanguage)) throw new Error(phrase('Select a code language for this cell.'));
    const neighbors = authoring.cells(id).slice(0, authoring.cells(id).findIndex(c => c.id === cellId)).filter(c => ['python', 'sql'].includes(String(c.language).toLowerCase())).slice(-8).map(c => ({language: c.language.toLowerCase(), source: c.content}));
    const response = await tessApi.generateNotebook({prompt, language: selectedLanguage, cellSource: current, neighbors, datasets}, {signal: mine.signal});
    if (mine.signal.aborted) return;
    const code = String(response?.payload?.code || '').trim();
    if (!code || response.payload.language !== selectedLanguage) throw new Error(phrase('Tess did not return code for the selected cell language. Try again.'));
    const language = selectedLanguage === 'python' ? phrase('Python') : 'SQL';
    t.pending[pk(id, cellId)] = {prompt, before: {content: current, language: cell.language}, content: code, language};
    if (!replaceEditorText(key, code)) { delete t.pending[pk(id, cellId)]; throw new Error(phrase('The editor is read-only.')); }
    await setLanguage(key, language);
    const range = editor?.getModel()?.getFullModelRange();
    if (editor && range) decorations.set(key, editor.createDecorationsCollection([{range, options: {isWholeLine: true, className: 'nbt-added-line'}}]));
    t.error = '';
  } catch (error) {
    if (mine.signal.aborted || error?.name === 'AbortError') return;
    t.error = error.message || KINDS[error.kind] || phrase('Tess could not answer. Try again.');
  } finally {
    if (controller === mine) { t.busy = false; controller = null; render(); focusInput(); tessStatus.refresh({force: !!t.error}).catch(() => {}); }
  }
}

// Accept: the suggestion (with what the person edited in it) becomes the cell and is saved like any edit.
export function nbtAccept(id, cellId) {
  const t = nbt(), p = pendingOf(id, cellId);
  if (!p) return false;
  const key = keyOf(id, cellId), value = String(editorFor(key)?.getValue() ?? p.content);
  clearMark(key); delete t.pending[pk(id, cellId)];
  if (t.at === pk(id, cellId)) Object.assign(t, {at: null, menu: false, draft: ''});
  try { authoring.patchCell(id, cellId, {content: value, language: p.language}); authoring.save(id, {version: false}); synchronizeResourceModels(id, authoring.cells(id)); }
  catch (error) { toast(error.message, true); }
  render(); return true;
}
function reject(id, cellId) {
  const t = nbt(), p = pendingOf(id, cellId);
  if (!p) return;
  const key = keyOf(id, cellId);
  replaceEditorText(key, p.before.content); setLanguage(key, p.before.language); // the editor change is ignored while the suggestion is pending
  clearMark(key); delete t.pending[pk(id, cellId)];
  if (t.at === pk(id, cellId)) Object.assign(t, {at: null, menu: false, draft: '', error: ''});
  render();
}
function cancel() { const t = nbt(); if (t.busy) { controller?.abort(); controller = null; t.busy = false; } Object.assign(t, {at: null, error: '', menu: false}); render(); }
async function acceptRun(id, cellId) { if (!nbtAccept(id, cellId)) return; const {E} = await import('./editor.js'); E.editorRunCell({dataset: {cell: cellId}}); }

export const NTA = {
  nbtOpen(el) { nbtOpen(paneId(el), el.dataset.cell || el.closest('[data-cell]')?.dataset.cell); },
  nbtNew(el) {
    const id = paneId(el), s = session(id);
    if (!s || !s.canEdit) { toast(phrase('You cannot edit this notebook'), true); return; }
    if (tessStatus.isOff()) { toast(phrase('Tess is turned off'), true); return; }
    const added = authoring.insertCell(id, el.dataset.cell, authoring.defaultLanguage(id)); authoring.save(id, {version: false}); nbtOpen(id, added);
  },
  nbtGenerate(el) { const [id, cellId] = target(el); generate(id, cellId, nbt().draft); },
  nbtStop() { controller?.abort(); controller = null; const t = nbt(); t.busy = false; t.error = ''; render(); focusInput(); },
  nbtCancel() { cancel(); },
  nbtReject(el) { const [id, cellId] = target(el); reject(id, cellId); },
  nbtAccept(el) { const [id, cellId] = target(el); nbtAccept(id, cellId); },
  nbtAcceptRun(el) { const [id, cellId] = target(el); return acceptRun(id, cellId); },
  nbtAcceptMenu() { const t = nbt(); t.menu = !t.menu; render(); },
  nbtAcceptAll(el) { const id = paneId(el); for (const cell of authoring.cells(id)) nbtAccept(id, cell.id); },
  nbtRejectAll(el) { const id = paneId(el); for (const cell of authoring.cells(id)) reject(id, cell.id); },
  nbtWide() { EU.wide = !EU.wide; render(); },
};
export const NTI = {
  nbtDraft(el) { const t = nbt(); if (t.busy || pendingOf(...target(el))) return; t.draft = el.value; t.hi = -1; syncBox(el, el.value); },
  nbtHomeDraft(el) { const button = el.closest('form')?.querySelector('button[type=submit]'); if (button) button.disabled = !el.value.trim(); },
};
export const NTS = {
  // The line of an empty notebook: the prompt goes to the first empty cell and is generated right away.
  async nbtHomeSend(form) {
    const prompt = String(new FormData(form).get('prompt') || '').trim(), id = paneId(form), s = session(id);
    if (!prompt || !s) return;
    const cells = authoring.cells(id), cell = cells.find(c => !String(c.content || '').trim() && c.language !== 'Markdown') || cells[0];
    if (!nbtOpen(id, cell.id, prompt)) return;
    await generate(id, cell.id, prompt);
  },
};

// Keys of the box: Enter generates or accepts (Ctrl + Enter accepts and runs), Esc stops, rejects or closes, the arrows walk the history.
document.addEventListener('keydown', event => {
  const el = event.target;
  if (!el?.matches?.('[data-focus="nbt-input"]') || event.isComposing) return;
  const t = nbt(), [id, cellId] = target(el), p = pendingOf(id, cellId);
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (t.busy) NTA.nbtStop(); else if (p) reject(id, cellId); else cancel(); return; }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault(); event.stopPropagation();
    if (t.busy) return;
    if (p) { if (event.ctrlKey || event.metaKey) acceptRun(id, cellId); else nbtAccept(id, cellId); return; }
    generate(id, cellId, el.value); return;
  }
  if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !p && !t.busy && t.hist.length) {
    event.preventDefault();
    t.hi = event.key === 'ArrowUp' ? (t.hi < 0 ? t.hist.length - 1 : Math.max(0, t.hi - 1)) : (t.hi < 0 ? -1 : t.hi + 1 >= t.hist.length ? -1 : t.hi + 1);
    el.value = t.draft = t.hi < 0 ? '' : t.hist[t.hi]; syncBox(el, el.value);
  }
}, true);
setInterval(() => { const el = document.querySelector('[data-nbt-rot]'); if (!el) return; rotating.index = (rotating.index + 1) % ROTATING.length; el.textContent = ROTATING[rotating.index]; }, 3000);
