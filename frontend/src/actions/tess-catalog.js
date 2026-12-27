// Tess in the Catalog: "AI generate" of a table description or a column comment (POST /v1/tess/catalog/describe) and the
// question about the sample data (POST /v1/tess/catalog/ask, on the sample's result). Tess only suggests; saving is the person's.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {tessApi} from '../services/tess-api.js';
import {CA} from './catalog.js';

const table = () => S.ui.catalog?.table || null;
const form = () => S.ui.overlay?.type === 'catalogMetadataForm' ? S.ui.overlay : null;

async function fill() {
  const o = form(), t = table();
  if (!o || !t?.datasetRef || o.tess?.status === 'loading' || !['description', 'column'].includes(o.mode)) return;
  o.tess = {status: 'loading'}; renderOverlay();
  try {
    const response = await tessApi.describe({dataset: t.datasetRef, columns: o.mode === 'column' ? [o.column] : undefined});
    if (form() !== o) return;
    if (o.mode === 'description') o.draft.description = response.payload.description;
    else {
      const column = response.payload.columns.find(item => item.name === o.column);
      if (!column) throw new Error(phrase('Tess had nothing to say about this column.'));
      o.draft.comment = column.description;
    }
    o.tess = {status: 'done'};
  } catch (error) { if (form() !== o) return; o.tess = {status: 'error', message: error.message}; }
  renderOverlay();
}

export const TCA = {
  catalogTessFill: fill,
  async catalogTessDescribe(el) { CA.catalogEditDescription(el); return fill(); },
  catalogTessChip(el) { return ask(el.dataset.value); },
};
export const TCS = {
  catalogTessAsk(formEl) { return ask(String(new FormData(formEl).get('question') || '')); },
};
async function ask(question) {
  const state = S.ui.catalog, t = table(), ui = state?.tableUi;
  if (!t?.datasetRef || !state.preview?.runId || !ui || ui.tess?.status === 'loading') return;
  const text = question.trim(); if (!text) return;
  ui.tess = {status: 'loading', question: text}; render();
  try {
    const response = await tessApi.askSample({dataset: t.datasetRef, resultId: state.preview.runId, prompt: text});
    if (S.ui.catalog.table?.id !== t.id) return;
    ui.tess = {status: 'done', question: text, answer: response.payload.explanation || response.answer};
  } catch (error) { if (S.ui.catalog.table?.id !== t.id) return; ui.tess = {status: 'error', question: text, message: error.message}; toast(error.message, true); }
  render();
}
