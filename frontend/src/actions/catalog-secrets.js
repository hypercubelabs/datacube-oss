// Catalog › Create › Create a secret and the Secrets type of a schema (DAT-248, CAT-02 and CAT-21). The secret lives in a schema; its value is
// typed once in the dialog, goes to the vault of the server and is never shown again (the list shows name, owner, date and comment).
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {esc, focus} from '../core/utils.js';
import {t, intlLocale} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {catalogApi} from '../services/catalog-api.js';
import {catalogSecretsApi, secretBody, secretError} from '../services/catalog-secrets-api.js';
import {personLabel} from '../services/people.js';
import {spinner} from '../shell/skeletons.js';
import {sortObjects} from '../components/catalog-object.js';

const dialog = () => S.ui.overlay?.type === 'catalogSecretCreate' ? S.ui.overlay : null;
const list = () => S.ui.schemaSecrets ||= {key: null, status: 'idle', items: [], error: null};
const when = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
const options = (items, current) => items.map(v => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('');
const label = key => esc(t('catalogSecrets.' + key));

/** Create a new secret: Catalog and Schema (the open schema comes chosen), Name, Secret value and Comment. */
export function catalogSecretDialog(o) {
  const d = o.draft, off = o.busy ? 'disabled' : '';
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog" role="dialog" aria-modal="true" aria-labelledby="secret-title"><header><h2 id="secret-title">${label('title')}</h2><button type="button" class="icon-btn" data-a="catalogSecretClose" aria-label="${label('close')}" ${off}>×</button></header><form data-submit="catalogSecretSubmit">`
    + `<label class="form-field">${label('catalog')}<select name="catalog" data-in="catalogSecretDraft" ${off}>${options(o.catalogs, d.catalog)}</select></label>`
    + `<label class="form-field">${label('schema')}<select name="schema" data-in="catalogSecretDraft" ${o.busy || o.schemasLoading ? 'disabled' : ''}>${options(o.schemas, d.schema)}</select></label>`
    + `<label class="form-field">${label('name')}<input name="name" data-in="catalogSecretDraft" data-focus="secret-name" value="${esc(d.name)}" required maxlength="63" autocomplete="off" spellcheck="false" ${off}></label>`
    + `<label class="form-field">${label('value')}<input name="value" type="password" data-in="catalogSecretDraft" value="${esc(d.value)}" required maxlength="65536" autocomplete="new-password" spellcheck="false" ${off}></label><p class="catalog-form-help">${label('valueHelp')}</p>`
    + `<label class="form-field">${label('comment')}<textarea name="comment" rows="3" maxlength="1024" data-in="catalogSecretDraft" ${off}>${esc(d.comment)}</textarea></label>`
    + `${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="catalogSecretClose" ${off}>${label('cancel')}</button><button class="btn primary" type="submit" ${o.busy || o.schemasLoading || !d.catalog || !d.schema ? 'disabled' : ''}>${o.busy ? spinner() : ''}${label('create')}</button></footer></form></section></div>`;
}
async function loadSecretSchemas(o, catalog) {
  const epoch = o.schemasEpoch = (o.schemasEpoch || 0) + 1;
  const current = () => dialog() === o && o.schemasEpoch === epoch && o.draft.catalog === catalog;
  o.schemasLoading = true; o.error = null; renderOverlay();
  try {
    const schemas = (await catalogApi.listSchemas(catalog)).map(s => s.name);
    if (!current()) return false;
    o.schemas = schemas;
    if (!schemas.includes(o.draft.schema)) o.draft.schema = schemas[0] ?? '';
    return true;
  } catch (error) {
    if (current()) { o.schemas = []; o.draft.schema = ''; o.error = error.message; }
    return false;
  } finally {
    if (current()) { o.schemasLoading = false; renderOverlay(); }
  }
}
export async function openSecretCreate(el) {
  const state = S.ui.catalog, object = state?.object, context = object?.type === 'Schema' ? {catalog: object.catalog, schema: object.name} : null;
  const catalogs = (state?.catalogs || []).map(c => c.name);
  const catalog = context?.catalog ?? catalogs[0] ?? '';
  closeOverlay(); openOverlay('catalogSecretCreate', el);
  Object.assign(S.ui.overlay, {draft: {catalog, schema: context?.schema ?? '', name: '', value: '', comment: ''}, catalogs, schemas: context ? [context.schema] : [], error: null, busy: false, key: crypto.randomUUID()});
  renderOverlay();
  const o = S.ui.overlay;
  if (catalog && await loadSecretSchemas(o, catalog)) focus('[data-focus="secret-name"]');
  else if (!catalog && dialog() === o) focus('[data-focus="secret-name"]');
}

async function load(object) {
  const l = list(), key = object.id;
  try { const items = await catalogSecretsApi.list(object.catalog || key.split('.')[0], object.name); if (l.key !== key) return; Object.assign(l, {status: 'ready', items}); }
  catch (error) { if (l.key !== key) return; Object.assign(l, {status: 'error', error: secretError(error)}); }
  render();
}
export const secretCount = object => { const l = list(); return l.key === object.id && l.status === 'ready' ? l.items.length : null; };
/** Secrets type of the schema page: the secrets of this schema the person can read. */
export function schemaSecrets(object) {
  const l = list();
  if (l.key !== object.id || l.status === 'idle') { Object.assign(l, {key: object.id, status: 'loading', items: [], error: null}); queueMicrotask(() => load(object)); }
  if (l.status === 'loading') return `<p class="catalog-form-help" role="status">${label('loading')}</p>`;
  if (l.status === 'error') return `<div class="catalog-message" role="alert"><strong>${label('error')}</strong><p>${esc(l.error)}</p><button class="btn" data-a="catalogSecretsRetry">${label('tryAgain')}</button></div>`;
  const q = String(S.ui.catalog?.objectQuery || '').trim().toLowerCase(), rows = sortObjects(l.items.filter(s => !q || `${s.name} ${s.comment || ''}`.toLowerCase().includes(q)), S.ui.catalog?.objectSort, {owner: s => personLabel(s.ownerSubjectId), popularity: () => null});
  if (!rows.length) return `<div class="catalog-empty" role="status"><strong>${label(l.items.length ? 'noMatch' : 'empty')}</strong></div>`;
  const head = ['name', 'owner', 'createdAt', 'comment'].map(key => `<th scope="col">${label(key === 'name' ? 'nameColumn' : key)}</th>`).join('');
  return `<table class="catalog-landing-table catalog-object-table has-extra"><caption class="sr-only">${esc(t('catalogSecrets.caption', {name: object.name}))}</caption><thead><tr>${head}</tr></thead><tbody>${rows.map(s => `<tr><td>${esc(s.name)}</td><td>${esc(personLabel(s.ownerSubjectId))}</td><td>${esc(when(s.createdAt))}</td><td>${esc(s.comment || '—')}</td></tr>`).join('')}</tbody></table>`;
}

export const CSEA = {
  catalogSecretCreateOpen(el) { return openSecretCreate(el); },
  catalogSecretClose() { const o = dialog(); if (o && !o.busy) closeOverlay(); renderOverlay(); },
  catalogSecretsRetry() { const l = list(); if (l.key) { l.status = 'idle'; render(); } },
};
export const CSEI = {
  async catalogSecretDraft(el) {
    const o = dialog(); if (!o || o.busy) return;
    o.draft[el.name] = el.value;
    if (el.name === 'catalog') {
      o.draft.schema = ''; o.schemas = [];
      await loadSecretSchemas(o, el.value);
    }
  },
};
export const CSES = {
  async catalogSecretSubmit() {
    const o = dialog(); if (!o || o.busy || o.schemasLoading) return;
    let body;
    try { body = secretBody(o.draft); } catch (error) { o.error = error.message; renderOverlay(); return; }
    o.busy = true; o.error = null; renderOverlay();
    try {
      const created = await catalogSecretsApi.create(body, o.key);
      closeOverlay(); renderOverlay();
      toast(t('catalogSecrets.created', {name: created.fullName}));
      const l = list(); if (l.key === `${created.catalog}.${created.schema}`) { l.status = 'idle'; render(); }
    } catch (error) {
      if (dialog() !== o) return;
      o.busy = false; o.error = secretError(error); if (error?.status) o.key = crypto.randomUUID(); renderOverlay();
    }
  },
};
