// Tess drawer (Home "Ask", Code mode and the "Ask Tess" links): a question to Tess, answered with the real API (POST /v1/tess/sql/generate).
// Without a table in the question Tess answers from what it knows and says so; it never invents rows.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {renderOverlay} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {tessApi} from '../services/tess-api.js';
import {answerExtras} from '../services/tess-answer.js';
import {tessStatus} from '../services/tess-status.js';
import {focus} from '../core/utils.js';

// A question that is not a query comes back with the placeholder comment; it is not shown as code.
export const realSql = sql => typeof sql === 'string' && sql.trim() && !/^-- ?sem consulta$/i.test(sql.trim()) ? sql : '';
export const tessDrawerState = () => S.ui.tessDrawer ||= {messages: [], busy: false, draft: ''};
let controller;
export async function tessDrawerSend(prompt) {
  const u = tessDrawerState(), text = String(prompt || '').trim();
  if (!text || u.busy) return;
  if (tessStatus.isOff() && await tessStatus.refresh({force: true}) === 'off') { renderOverlay(); toast(phrase('Tess is turned off'), true); return; }
  controller?.abort(); const mine = controller = new AbortController();
  u.messages.push({role: 'user', text}); u.busy = true; u.draft = ''; renderOverlay();
  try {
    const response = await tessApi.generateSql({prompt: text, datasets: [], execute: true}, {signal: mine.signal});
    const extras = await answerExtras(response, mine.signal);
    if (mine.signal.aborted) return;
    u.messages.push({role: 'tess', text: response.payload.explanation || response.answer, ...(realSql(response.payload.sql) ? {sql: response.payload.sql} : {}), ...extras, routing: response.routing});
  } catch (error) {
    if (mine.signal.aborted || error?.name === 'AbortError') return;
    u.messages.push({role: 'tess', error: error.message});
  }
  u.busy = false; renderOverlay(); focus('#genie-query');
}
export const THA = {
  tessDrawerClear() { Object.assign(tessDrawerState(), {messages: [], draft: ''}); renderOverlay(); },
  async tessDrawerCopy(el) {
    const m = tessDrawerState().messages[Number(el.dataset.index)];
    if (m?.sql) { try { await navigator.clipboard.writeText(m.sql); toast(phrase('Copied')); } catch { toast(phrase('Select the query and copy it'), true); } }
  },
};
export const THI = {tessDrawerDraft(el) { tessDrawerState().draft = el.value; }};
export const THS = {tessAsk(form) { return tessDrawerSend(new FormData(form).get('prompt')); }};
