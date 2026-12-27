// DAT-179 T7: Platform configuration (Account Console > Settings), on the real API (/v1/platform-config).
// For the installation administrator, not the workspace admin (the server answers 403 and the page says so). A value from the .env file wins and locks the field;
// secrets are never shown (only "Configured"); every change is a version with source, who and when; each field says whether it needs a reload or a restart;
// secrets can be rotated, revoked and rolled back. Platform settings are kept apart from the models and APIs people configure on the AI/ML screens (Serving).
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {GROUPS as GROUP_IDS, markRevoked, stamp} from '../services/platform-config-bodies.js';

export const GROUPS = GROUP_IDS.map(id => ({id, title: 'pc.group.' + id, hint: 'pc.group.' + id + '.hint'}));
export const newPlatformState = () => ({loading: true, forbidden: false, error: null, fields: [], names: {}, dialog: null, notice: null, busy: false});
export const fieldOf = (state, key) => state.fields.find(f => f.key === key);
const who = (state, id) => state.names[id] || id || '—';
export const pending = state => {
  const list = state.fields.filter(f => f.pendingApply);
  return {reload: list.filter(f => f.pendingAction === 'reload'), restart: list.filter(f => f.pendingAction === 'restart')};
};

const chip = (text, cls = '') => `<span class="ac-chip ${cls}">${esc(text)}</span>`;
// What is worth when the field is empty: only the text of the default behavior, never a server value.
export const defaultNote = f => f.key.startsWith('tess.model.') ? t('pc.usingDefaultModel') : t('pc.usingDefault');
const notSet = f => `<em>${esc(t('pc.notSet'))}</em> <small class="pc-default">${esc(defaultNote(f))}</small>`;
function valueCell(f) {
  if (f.kind === 'secret') return f.secretConfigured ? `<span class="pc-secret">••••••••</span> ${chip(t('pc.configured'))}` : notSet(f);
  return f.value ? `<code>${esc(f.value)}</code>` : notSet(f);
}
function sourceCell(f) {
  if (f.origin === 'env') return `${chip(t('pc.sourceEnv'), 'pc-env')}<small class="pc-env-name" title="${esc(t('pc.lockedBy', {name: f.envName}))}">${esc(f.envName)}</small>`;
  return f.origin ? chip(t('pc.sourceAdmin')) : '—';
}
function actionsCell(f, busy) {
  const lock = f.locked ? ` disabled title="${esc(t('pc.lockedBy', {name: f.envName}))}"` : busy ? ' disabled' : '';
  const btn = (label, a) => `<button type="button" class="ac-btn" data-a="${a}" data-value="${esc(f.key)}"${lock}>${esc(label)}</button>`;
  const hist = `<button type="button" class="ac-btn" data-a="pcHistory" data-value="${esc(f.key)}"${f.version ? '' : ' disabled'}>${esc(t('pc.history'))}</button>`;
  if (f.kind === 'secret') return (f.secretConfigured ? btn(t('pc.rotate'), 'pcEdit') + btn(t('pc.revoke'), 'pcRevoke') : btn(t('pc.set'), 'pcEdit')) + hist;
  return btn(t('pc.edit'), 'pcEdit') + (f.value ? btn(t('pc.clear'), 'pcRevoke') : '') + hist;
}
/** The dialog is drawn by the console next to the other dialogs, outside the inert page (an inert page cannot take focus or keys). */
export function renderPlatformConfigDialog(state) {
  return state ? dialog(state) : '';
}
function dialog(state) {
  const d = state.dialog;
  if (!d) return '';
  const f = fieldOf(state, d.key);
  if (!f) return '';
  const errorLine = (extra = '') => d.error ? `<p class="pc-error" role="alert">${esc(t('pc.error.' + d.error))}${extra}</p>` : '';
  if (d.kind === 'history') {
    const items = d.items ? markRevoked(d.items, f.secretConfigured) : null;
    const rows = (items || []).map(h => `<tr><td>v${h.version}</td><td>${esc(t(h.action === 'revoke' && f.kind !== 'secret' ? 'pc.action.clear' : 'pc.action.' + h.action))}</td><td>${h.secretConfigured ? esc(t(h.revoked ? 'pc.secretRevoked' : 'pc.configured')) : h.value ? `<code>${esc(h.value)}</code>` : '—'}</td><td>${esc(h.origin === 'env' ? t('pc.sourceEnv') : t('pc.sourceAdmin'))}</td><td>${esc(who(state, h.actor))}</td><td>${esc(stamp(h.at))}</td><td>${h.version < f.version && !f.locked ? `<button type="button" class="ac-btn" data-a="pcRollback" data-value="${esc(d.key)}" data-version="${h.version}"${state.busy ? ' disabled' : ''}>${esc(t('pc.rollbackTo'))}</button>` : ''}</td></tr>`).join('');
    const table = items ? `<table class="ac-table pc-history"><thead><tr><th>${esc(t('pc.version'))}</th><th>${esc(t('pc.change'))}</th><th>${esc(t('pc.value'))}</th><th>${esc(t('pc.source'))}</th><th>${esc(t('pc.by'))}</th><th>${esc(t('pc.at'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="ac-description" role="status">${esc(t('pc.loading'))}</p>`;
    return `<div class="ac-dialog-scrim"><section class="ac-dialog ac-dialog-wide" role="dialog" aria-modal="true" aria-labelledby="pc-dialog-title" data-ac-dialog><header><h2 id="pc-dialog-title">${esc(t('pc.historyTitle', {field: f.label}))}</h2><button type="button" class="ac-icon" data-a="pcClose" aria-label="${esc(t('pc.close'))}">×</button></header><div class="pc-dialog-body">${errorLine()}<p class="ac-description">${esc(t('pc.historyHint'))}</p>${table}</div><footer><button type="button" class="ac-btn ac-primary" data-a="pcClose">${esc(t('pc.close'))}</button></footer></section></div>`;
  }
  const secret = f.kind === 'secret';
  const title = d.kind === 'revoke' ? t(secret ? 'pc.revokeTitle' : 'pc.clearTitle', {field: f.label}) : secret ? t(f.secretConfigured ? 'pc.rotateTitle' : 'pc.setTitle', {field: f.label}) : t('pc.editTitle', {field: f.label});
  const body = d.kind === 'revoke' ? `<p>${esc(t(secret ? 'pc.revokeBody' : 'pc.clearBody'))}</p>`
    : `<label class="ac-field"><span>${esc(f.label)}</span><input type="${secret ? 'password' : 'text'}" name="pcValue-${esc(d.key)}" data-key="${esc(d.key)}" value="${esc(d.draft ?? (secret ? '' : f.value ?? ''))}" autocomplete="${secret ? 'new-password' : 'off'}" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-in="pcDraft" data-focus="pc-input"></label><p class="ac-description">${esc(t(secret ? 'pc.secretHint' : 'pc.valueHint'))} ${esc(t('pc.applyHint.' + f.apply))}</p>`;
  const conflict = d.error === 'conflict' ? ` <button type="button" class="ac-link" data-a="pcReload" data-value="${esc(d.key)}">${esc(t('pc.reloadField'))}</button>` : '';
  return `<div class="ac-dialog-scrim"><section class="ac-dialog" role="dialog" aria-modal="true" aria-labelledby="pc-dialog-title" data-ac-dialog><header><h2 id="pc-dialog-title">${esc(title)}</h2><button type="button" class="ac-icon" data-a="pcClose" aria-label="${esc(t('pc.close'))}">×</button></header><div class="pc-dialog-body">${errorLine(conflict)}${body}<p class="pc-version">${esc(t('pc.editingVersion', {version: d.expected}))}</p></div><footer><button type="button" class="ac-btn" data-a="pcClose">${esc(t('pc.cancel'))}</button><button type="button" class="ac-btn ac-primary ${d.kind === 'revoke' ? 'ac-danger' : ''}" data-a="pcSave"${state.busy ? ' disabled' : ''}>${esc(d.kind === 'revoke' ? t(secret ? 'pc.revoke' : 'pc.clear') : t('pc.save'))}</button></footer></section></div>`;
}
export function renderPlatformConfig(value) {
  const state = value || newPlatformState();
  if (state.forbidden) return `<div class="pc"><section class="pc-blocked" role="alert"><h2>${esc(t('pc.blockedTitle'))}</h2><p>${esc(t('pc.blockedBody'))}</p></section></div>`;
  if (state.loading && !state.fields.length) return `<div class="pc"><p class="ac-description" role="status">${esc(t('pc.loading'))}</p></div>`;
  if (state.error && !state.fields.length) return `<div class="pc"><p class="pc-error" role="alert">${esc(state.error)}</p><p><button type="button" class="ac-btn" data-a="pcRefresh">${esc(t('pc.refresh'))}</button></p></div>`;
  const p = pending(state);
  const banner = p.reload.length + p.restart.length ? `<section class="pc-pending" role="status"><strong>${esc(t('pc.pendingTitle'))}</strong> ${esc(t('pc.pendingBody', {reload: p.reload.length, restart: p.restart.length}))}<span class="pc-pending-actions"><button type="button" class="ac-btn" data-a="pcRefresh">${esc(t('pc.refresh'))}</button></span></section>` : '';
  const sections = GROUPS.map(g => {
    const rows = state.fields.filter(f => f.group === g.id).map(f => `<tr data-field="${esc(f.key)}"><th scope="row">${esc(f.label)}</th><td>${valueCell(f)}</td><td>${sourceCell(f)}</td><td>${f.version ? `v${f.version}` : '—'}<small class="pc-who">${f.updatedBy ? esc(t('pc.updatedBy', {by: who(state, f.updatedBy), at: stamp(f.updatedAt)})) : ''}</small></td><td>${chip(t('pc.apply.' + f.apply), f.apply === 'restart' ? 'pc-restart' : '')}${f.pendingApply ? `<small class="pc-wait">${esc(t('pc.waiting'))}</small>` : ''}</td><td class="pc-actions">${actionsCell(f, state.busy)}</td></tr>`).join('');
    const locked = state.fields.some(f => f.group === g.id && f.locked);
    return `<section class="pc-group" data-group="${g.id}"><h2>${esc(t(g.title))}</h2><p class="ac-description">${esc(t(g.hint))}</p>${locked ? `<p class="pc-envnote">${esc(t('pc.envNote'))}</p>` : ''}<div class="ac-table-scroll"><table class="ac-table"><thead><tr><th>${esc(t('pc.field'))}</th><th>${esc(t('pc.value'))}</th><th>${esc(t('pc.source'))}</th><th>${esc(t('pc.version'))}</th><th>${esc(t('pc.apply'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }).join('');
  const serving = `<section class="pc-group"><h2>${esc(t('pc.servingTitle'))}</h2><p class="ac-description">${esc(t('pc.servingBody'))}</p></section>`;
  const err = state.error ? `<p class="pc-error" role="alert">${esc(state.error)}</p>` : '';
  return `<div class="pc"><p class="ac-description">${esc(t('pc.intro'))}</p>${err}${state.notice ? `<p class="pc-notice" role="status">${esc(state.notice)}</p>` : ''}${banner}${sections}${serving}</div>`;
}
