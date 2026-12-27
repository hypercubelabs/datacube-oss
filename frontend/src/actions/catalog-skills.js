// Catalog › Create › Create skill and the Skills type of a schema (DAT-248, R5F). A skill lives in a schema (catalog.schema.name) as a folder of
// text files with a SKILL.md; the folder is read in the browser and goes in the request itself, in one step.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {esc, focus} from '../core/utils.js';
import {phrase, t, intlLocale} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {catalogApi} from '../services/catalog-api.js';
import {skillsApi, skillBody, skillError, skillFilesFromPicked, SKILL_LIMITS} from '../services/catalog-skills-api.js';
import {personLabel} from '../services/people.js';
import {spinner} from '../shell/skeletons.js';
import {sortObjects} from '../components/catalog-object.js';

const dialog = () => S.ui.overlay?.type === 'volumeSkillCreate' ? S.ui.overlay : null;
const list = () => S.ui.schemaSkills ||= {key: null, status: 'idle', items: [], error: null};
const when = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
const options = (items, current) => items.map(v => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('');
const label = key => esc(t('catalogSkills.' + key));

/** Create skill: Catalog and Schema (the open schema comes chosen), Name, the skill folder (with SKILL.md) and Comment. */
export function catalogSkillDialog(o) {
  const d = o.draft, off = o.busy ? 'disabled' : '';
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog" role="dialog" aria-modal="true" aria-labelledby="skill-title"><header><h2 id="skill-title">${label('title')}</h2><button type="button" class="icon-btn" data-a="catalogSkillClose" aria-label="${label('close')}" ${off}>×</button></header><form data-submit="catalogSkillSubmit">`
    + `<label class="form-field">${label('catalog')}<select name="catalog" data-in="catalogSkillDraft" ${off}>${options(o.catalogs, d.catalog)}</select></label>`
    + `<label class="form-field">${label('schema')}<select name="schema" data-in="catalogSkillDraft" ${o.busy || o.schemasLoading ? 'disabled' : ''}>${options(o.schemas, d.schema)}</select></label>`
    + `<label class="form-field">${label('name')}<input name="name" data-in="catalogSkillDraft" data-focus="skill-name" value="${esc(d.name)}" required maxlength="63" autocomplete="off" spellcheck="false" ${off}></label>`
    + `<label class="form-field">${label('folder')}<input type="file" name="folder" webkitdirectory multiple data-in="catalogSkillFolder" ${off}></label><p class="catalog-form-help">${o.files.length ? esc(t('catalogSkills.picked', {count: o.files.length})) : label('folderHelp')}</p>`
    + `<label class="form-field">${label('comment')}<textarea name="comment" rows="3" maxlength="1024" data-in="catalogSkillDraft" ${off}>${esc(d.comment)}</textarea></label>`
    + `${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="catalogSkillClose" ${off}>${label('cancel')}</button><button class="btn primary" type="submit" ${o.busy || o.schemasLoading || !d.catalog || !d.schema ? 'disabled' : ''}>${o.busy ? spinner() : ''}${label('create')}</button></footer></form></section></div>`;
}
async function loadSkillSchemas(o, catalog) {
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
export async function openSkillCreate(el) {
  const state = S.ui.catalog, object = state?.object, context = object?.type === 'Schema' ? {catalog: object.catalog, schema: object.name} : null;
  const catalogs = (state?.catalogs || []).map(c => c.name);
  const catalog = context?.catalog ?? catalogs[0] ?? '';
  closeOverlay(); openOverlay('volumeSkillCreate', el);
  Object.assign(S.ui.overlay, {draft: {catalog, schema: context?.schema ?? '', name: '', comment: ''}, files: [], catalogs, schemas: context ? [context.schema] : [], error: null, busy: false, key: crypto.randomUUID()});
  renderOverlay();
  const o = S.ui.overlay;
  if (catalog && await loadSkillSchemas(o, catalog)) focus('[data-focus="skill-name"]');
  else if (!catalog && dialog() === o) focus('[data-focus="skill-name"]');
}
/** Reads the picked folder as text. A file that is not UTF-8 text stops the choice with a clear message. */
async function readFolder(fileList) {
  const picked = [];
  for (const file of [...fileList]) {
    if (file.size > SKILL_LIMITS.bytes) throw new Error(phrase('The skill folder can have up to 1 MB of text.'));
    const buffer = await file.arrayBuffer();
    let content;
    try { content = new TextDecoder('utf-8', {fatal: true}).decode(buffer); } catch { throw new Error(phrase`${file.name} is not a text file. Skills accept only UTF-8 text.`); }
    picked.push({path: file.webkitRelativePath || file.name, content});
  }
  return skillFilesFromPicked(picked);
}

async function load(object) {
  const l = list(), key = object.id;
  try { const items = await skillsApi.list({catalog: object.catalog || key.split('.')[0], schema: object.name}); if (l.key !== key) return; Object.assign(l, {status: 'ready', items}); }
  catch (error) { if (l.key !== key) return; Object.assign(l, {status: 'error', error: skillError(error)}); }
  render();
}
export const skillCount = object => { const l = list(); return l.key === object.id && l.status === 'ready' ? l.items.length : null; };
/** Skills type of the schema page: the skills of this schema the person can read. */
export function schemaSkills(object) {
  const l = list();
  if (l.key !== object.id || l.status === 'idle') { Object.assign(l, {key: object.id, status: 'loading', items: [], error: null}); queueMicrotask(() => load(object)); }
  if (l.status === 'loading') return `<p class="catalog-form-help" role="status">${label('loading')}</p>`;
  if (l.status === 'error') return `<div class="catalog-message" role="alert"><strong>${label('error')}</strong><p>${esc(l.error)}</p><button class="btn" data-a="catalogSkillsRetry">${label('tryAgain')}</button></div>`;
  const q = String(S.ui.catalog?.objectQuery || '').trim().toLowerCase(), rows = sortObjects(l.items.filter(s => !q || `${s.name} ${s.description || ''} ${s.comment || ''}`.toLowerCase().includes(q)), S.ui.catalog?.objectSort, {owner: s => personLabel(s.ownerSubjectId)});
  if (!rows.length) return `<div class="catalog-empty" role="status"><strong>${label(l.items.length ? 'noMatch' : 'empty')}</strong></div>`;
  const head = ['nameColumn', 'description', 'owner', 'updatedAt'].map(key => `<th scope="col">${label(key)}</th>`).join('');
  return `<table class="catalog-landing-table catalog-object-table has-extra"><caption class="sr-only">${esc(t('catalogSkills.caption', {name: object.name}))}</caption><thead><tr>${head}</tr></thead><tbody>${rows.map(s => `<tr><td>${esc(s.name)}</td><td>${esc(s.description || '—')}</td><td>${esc(personLabel(s.ownerSubjectId))}</td><td>${esc(when(s.updatedAt))}</td></tr>`).join('')}</tbody></table>`;
}

export const CSKA = {
  catalogSkillCreateOpen(el) { return openSkillCreate(el); },
  catalogSkillClose() { const o = dialog(); if (o && !o.busy) closeOverlay(); renderOverlay(); },
  catalogSkillsRetry() { const l = list(); if (l.key) { l.status = 'idle'; render(); } },
};
export const CSKI = {
  async catalogSkillDraft(el) {
    const o = dialog(); if (!o || o.busy) return;
    o.draft[el.name] = el.value;
    if (el.name === 'catalog') { o.draft.schema = ''; o.schemas = []; await loadSkillSchemas(o, el.value); }
  },
  async catalogSkillFolder(el) {
    const o = dialog(); if (!o || o.busy) return;
    try { o.files = await readFolder(el.files); o.error = null; } catch (error) { o.files = []; o.error = error.message; }
    renderOverlay();
  },
};
export const CSKS = {
  async catalogSkillSubmit() {
    const o = dialog(); if (!o || o.busy || o.schemasLoading) return;
    let body;
    try { body = skillBody({...o.draft, files: o.files}); } catch (error) { o.error = error.message; renderOverlay(); return; }
    o.busy = true; o.error = null; renderOverlay();
    try {
      const created = await skillsApi.create(body, o.key);
      closeOverlay(); renderOverlay();
      toast(t('catalogSkills.created', {name: created.fullName}));
      const l = list(); if (l.key === `${created.catalog}.${created.schema}`) { l.status = 'idle'; render(); }
    } catch (error) {
      if (dialog() !== o) return;
      o.busy = false; o.error = skillError(error); if (error?.status) o.key = crypto.randomUUID(); renderOverlay();
    }
  },
};
