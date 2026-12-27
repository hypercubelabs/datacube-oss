// Settings › Checkpoints: rules and the record of justifications. The gate shown before protected data is in src/components/checkpoint-gate.js.
import {phrase} from '../core/i18n.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {checkpointsApi, checkpointError} from '../services/checkpoints-api.js';
import {srState, loadSettingsReal} from './settings-real.js';

async function run(job, done) {
  const u = srState(); if (u.busy) return;
  u.busy = true; u.error = null; render();
  try { await job(u); if (done) toast(done); } catch (error) { u.error = checkpointError(error); }
  u.busy = false; render();
}
const text = (form, name) => String(new FormData(form).get(name) || '').trim();
const reload = () => loadSettingsReal({quiet: true});
export const CKA = {
  checkpointRuleDelete(el) { return run(async () => { await checkpointsApi.deleteRule(el.dataset.id); await reload(); }, phrase('Rule removed')); },
  checkpointLogMore() {
    return run(async u => { const d = u.data, more = await checkpointsApi.log(d.filters, d.log.nextCursor); d.log = {items: [...d.log.items, ...more.items], nextCursor: more.nextCursor}; });
  },
};
export const CKS = {
  checkpointRuleSave(form) {
    const promptType = text(form, 'promptType');
    const reasons = promptType === 'reasons' ? text(form, 'reasons').split('\n').map(r => r.trim()).filter(Boolean) : [];
    const scopeKind = text(form, 'scopeKind'), scopeId = text(form, scopeKind === 'marking' ? 'markingId' : 'scopeName');
    if (!scopeId) { const u = srState(); u.error = scopeKind === 'marking' ? phrase('Choose a marking.') : phrase('Enter the dataset or object type.'); render(); return; }
    const rule = {scopeKind, scopeId, action: text(form, 'action'), promptType, reasons, validityMinutes: Number(text(form, 'validityMinutes'))};
    return run(async () => { await checkpointsApi.saveRule(rule); await reload(); }, phrase('Rule saved'));
  },
  checkpointLogFilter(form) {
    const filters = {subject: text(form, 'subject'), action: text(form, 'action')};
    return run(async u => { u.data.filters = filters; u.data.log = await checkpointsApi.log(filters); });
  },
};
