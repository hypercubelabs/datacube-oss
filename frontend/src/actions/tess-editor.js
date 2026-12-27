// Tess in the SQL Editor: write a query from a description, explain it, fix its error (POST /v1/tess/sql/*).
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {EU} from '../core/editor-state.js';
import {authoring} from '../services/authoring.js';
import {tessApi} from '../services/tess-api.js';
import {answerExtras} from '../services/tess-answer.js';
import {tessStatus} from '../services/tess-status.js';
import {datasetRefs} from '../services/tess-context.js';
import {selectedText, insertEditorText, replaceEditorText} from '../ui/code-editor.js';
import {renderOverlay} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {focus} from '../core/utils.js';

export const tessState = () => EU.tess ||= {resourceId: null, messages: [], busy: false, draft: '', unavailable: false, stage: 0};
const session = () => { const id = EU.focusedId || EU.activeId, value = id && authoring.get(id); return value?.resource.type === 'Query' ? value : null; };
const keyOf = value => `${value.id}:${value.resource.primaryCellId}`;
// What the person is working on: the selection, or the whole query.
const sqlOf = value => String(selectedText(keyOf(value)) || '').trim();
const errorOf = value => { const out = value.outputs?.[value.resource.primaryCellId]; return out?.status === 'error' && !out.stopped ? out.message : null; };
export const tessPanelState = () => { const u = tessState(), value = session(); if (value && u.resourceId !== value.id) Object.assign(u, {resourceId: value.id, messages: [], busy: false, draft: ''}); return {...u, hasError: !!(value && errorOf(value))}; };

let controller;
async function run(label, fn) {
  const u = tessState(), value = session();
  if (!value || u.busy) return;
  if (tessStatus.isOff() && await tessStatus.refresh({force: true}) === 'off') { toast(phrase('Tess is turned off'), true); renderOverlay(); return; }
  controller?.abort(); const mine = controller = new AbortController();
  if (label) u.messages.push({role: 'user', text: label});
  u.busy = true; u.stage = 1; EU.rightPanel = 'genie'; renderOverlay();
  try {
    const response = await fn(value, mine.signal, stage => { if (!mine.signal.aborted) { u.stage = stage; renderOverlay(); } });
    if (mine.signal.aborted || u.resourceId !== value.id) return;
    const extras = await answerExtras(response, mine.signal);
    if (mine.signal.aborted || u.resourceId !== value.id) return;
    const {payload} = response, usage = response.usage?.outputTokens != null ? phrase`${response.usage.inputTokens ?? '—'} tokens in, ${response.usage.outputTokens} out` : '';
    u.messages.push({role: 'tess', text: payload.explanation || response.answer, ...(payload.sql ? {sql: payload.sql} : {}), ...extras, usage, routing: response.routing});
    u.unavailable = false;
  } catch (error) {
    if (mine.signal.aborted || error?.name === 'AbortError') return;
    u.messages.push({role: 'tess', error: error.message, kind: error.kind});
    u.unavailable = !!error.unavailable;
  }
  u.busy = false; renderOverlay(); tessStatus.refresh({force: !!u.unavailable}).then(() => renderOverlay()); focus('[data-focus="tess-prompt"]');
}

export const TEA = {
  editorTessOpen() { EU.rightPanel = 'genie'; renderOverlay(); focus('[data-focus="tess-prompt"]'); },
  editorTessClear() { Object.assign(tessState(), {messages: [], unavailable: false}); renderOverlay(); },
  editorTessExplain() {
    const value = session(); if (!value) return;
    const sql = sqlOf(value);
    if (!sql) { toast(phrase('Write a query first'), true); return; }
    return run(phrase('Explain this query'), async (v, signal, stage) => { const datasets = await datasetRefs({sql, signal}); stage(2); return tessApi.explainSql({sql, datasets}, {signal}); });
  },
  editorTessFix() {
    const value = session(); if (!value) return;
    const error = errorOf(value), sql = sqlOf(value);
    if (!error || !sql) { toast(phrase('There is no error to fix'), true); return; }
    return run(phrase('Fix the error of this query'), async (v, signal, stage) => { const datasets = await datasetRefs({sql, signal}); stage(2); return tessApi.fixSql({sql, error, datasets}, {signal}); });
  },
  async editorTessApply(el) {
    const value = session(), m = tessState().messages[Number(el.dataset.index)];
    if (!value || !m?.sql) return;
    const ok = el.dataset.value === 'insert' ? await insertEditorText(keyOf(value), m.sql) : replaceEditorText(keyOf(value), m.sql);
    toast(ok ? (el.dataset.value === 'insert' ? phrase('Inserted into the query') : phrase('Query replaced; undo brings the old one back')) : phrase('The editor is read-only'), !ok);
  },
  async editorTessCopy(el) {
    const m = tessState().messages[Number(el.dataset.index)];
    if (m?.sql) { try { await navigator.clipboard.writeText(m.sql); toast(phrase('Copied')); } catch { toast(phrase('Select the query and copy it'), true); } }
  },
};
export const TEI = { editorTessDraft(el) { tessState().draft = el.value; } };
export const TES = {
  editorTessSend(form) {
    const prompt = String(new FormData(form).get('prompt') || '').trim();
    if (!prompt) return;
    tessState().draft = '';
    return run(prompt, async (v, signal, stage) => { const datasets = await datasetRefs({sql: sqlOf(v), signal}); stage(2); return tessApi.generateSql({prompt, datasets, execute: true}, {signal}); });
  },
};
void S;
