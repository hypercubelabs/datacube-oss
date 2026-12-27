import {standardModal} from '../components/modal-standard.js';
// Volumes: create, browse, upload (in parts, with progress), download, delete, and the dialogs of the volume page.
import {catalogSkillDialog} from './catalog-skills.js';
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus, esc} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {spinner} from '../shell/skeletons.js';
import {catalogApi} from '../services/catalog-api.js';
import {volumesApi, entryPath, formatBytes, volumeError, externalUrl, MAX_FILE_BYTES, EXTERNAL_MAX_WRITE} from '../services/volumes-api.js';
import {locationsApi} from '../services/external-data-api.js';
import {volumeHref} from '../components/catalog-volume.js';
import {ingestionState, prepareFiles} from './ingestion.js';
import {phrase, t} from '../core/i18n.js';
import {accountFeatures} from '../services/account-features-api.js';

export const volumeHash = (id, params) => volumeHref(id, params);
const ui = () => S.ui.catalog?.volumeUi;
const here = id => S.ui.route === 'catalog' && S.ui.params?.volume === id;
const dialog = () => S.ui.overlay?.type?.startsWith('volume') ? S.ui.overlay : null;
let listing;

export async function loadVolumeEntries({reset = false} = {}) {
  const u = ui(); if (!u?.volume) return;
  listing?.abort(); const controller = listing = new AbortController();
  const id = u.volume.id, path = u.path, cursor = reset ? undefined : u.nextCursor;
  if (reset) Object.assign(u, {status: 'loading', entries: [], nextCursor: null, error: null}); render();
  // The download button depends on the account switch (Feature enablement): reads the current value and redesigns it.
  if (reset) { const before = accountFeatures.isOff('volume_download'); void accountFeatures.refresh().then(() => { if (accountFeatures.isOff('volume_download') !== before && ui() === u) render(); }); }
  try {
    // CAT-26: an external volume lists its bucket path through an operation of the S3 function (READ VOLUME).
    const page = u.volume.external ? await volumesApi.externalEntries(u.volume.volumeId, path, {cursor, signal: controller.signal}) : await volumesApi.entries(u.volume.volumeId, path, {cursor, signal: controller.signal});
    if (controller.signal.aborted || !here(id) || ui() !== u) return;
    u.entries = reset ? page.items : [...u.entries, ...page.items]; u.nextCursor = page.nextCursor; u.status = 'success';
  } catch (error) {
    if (controller.signal.aborted || !here(id)) return;
    u.status = 'error'; u.error = volumeError(error);
  }
  render();
}

const frame = (title, body, o) => standardModal({id:'volume-dialog-title',title,body,className:'catalog-create-dialog',closeAction:'volumeClose',closeDisabled:!!o.busy});
const footer = (o, label, {disabled = false} = {}) => `${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="volumeClose" ${o.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.busy || disabled ? 'disabled' : ''} ${o.busy ? 'aria-busy="true"' : ''}>${o.busy ? spinner() : ''}${esc(o.busy ? phrase('Working…') : label)}</button></footer>`;
const options = (items, current) => items.map(v => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('');

function createDialog(o) {
  const d = o.draft;
  return frame(phrase('Create a new volume'), `<form data-submit="volumeCreateSubmit"><p>${phrase`Volumes govern access to non-tabular data. Files in a managed volume are stored and governed by Datacube.`}</p>
<label class="form-field">${phrase`Catalog`}<select name="catalog" data-in="volumeCreateDraft" aria-label="${phrase`Catalog`}">${options(o.catalogs, d.catalog)}</select></label>
<label class="form-field">${phrase`Schema`}<select name="schema" data-in="volumeCreateDraft" aria-label="${phrase`Schema`}">${options(o.schemas, d.schema)}</select></label>
<label class="form-field">${phrase`Volume name`}*<input name="name" data-in="volumeCreateDraft" data-focus="volume-name" value="${esc(d.name)}" required maxlength="63" aria-label="${phrase`Volume name`}" autocomplete="off"></label>
<fieldset class="catalog-database-type"><legend>${phrase`Volume type`}</legend><label><input type="radio" name="volumeType" value="MANAGED" data-in="volumeCreateDraft" ${d.volumeType !== 'EXTERNAL' ? 'checked' : ''}> ${phrase`Managed volume`}</label> <label><input type="radio" name="volumeType" value="EXTERNAL" data-in="volumeCreateDraft" ${d.volumeType === 'EXTERNAL' ? 'checked' : ''}> ${phrase`External volume`}</label></fieldset>${d.volumeType === 'EXTERNAL' ? externalFields(o) : ''}
<label class="form-field">${phrase`Comment`}<textarea name="comment" rows="3" maxlength="1000" data-in="volumeCreateDraft" aria-label="${phrase`Comment`}">${esc(d.comment)}</textarea></label>${footer(o, phrase('Create'), {disabled: !d.catalog || !d.schema || d.volumeType === 'EXTERNAL' && !d.location})}</form>`, o);
}
// CAT-26: external volume. The external location list is the one the person can see; the server checks CREATE EXTERNAL VOLUME (use) on it.
function externalFields(o) {
  const d = o.draft, list = o.locations;
  if (!list || list.status === 'loading') return `<p class="catalog-form-help" role="status">${spinner('inline')} ${esc(t('externalStorage.loading'))}</p>`;
  if (list.status === 'error') return `<div class="form-error" role="alert">${esc(list.error)}</div>`;
  if (!list.items.length) return `<p class="catalog-form-help">${esc(t('externalStorage.none'))}</p>`;
  const location = list.items.find(l => l.name === d.location);
  let preview = '';
  try { preview = location ? externalUrl(location, d.subpath) : ''; } catch { preview = ''; }
  return `<label class="form-field">${esc(t('externalStorage.location'))}*<select name="location" data-in="volumeCreateDraft" aria-label="${esc(t('externalStorage.location'))}" required><option value="">${esc(t('externalStorage.chooseLocation'))}</option>${list.items.map(l => `<option value="${esc(l.name)}" ${l.name === d.location ? 'selected' : ''}>${esc(l.name)} (${esc(l.url)})</option>`).join('')}</select></label>
<label class="form-field">${esc(t('externalStorage.path'))}<input name="subpath" data-in="volumeCreateDraft" value="${esc(d.subpath || '')}" maxlength="900" placeholder="sub/path" aria-label="${esc(t('externalStorage.path'))}" autocomplete="off"></label>${preview ? `<p class="catalog-form-help"><code>${esc(preview)}</code></p>` : ''}<p class="catalog-form-help">${esc(t('externalStorage.volumeNote'))}</p>`;
}
function mkdirDialog(o) {
  return frame(phrase('Create directory'), `<form data-submit="volumeMkdirSubmit"><label class="form-field">${phrase`Directory name`}*<input name="name" data-in="volumeMkdirDraft" data-focus="volume-dir-name" value="${esc(o.name)}" required maxlength="255" aria-label="${phrase`Directory name`}" autocomplete="off"></label><p class="catalog-form-help">${phrase`In`} ${esc('/' + [o.volume.name, o.parent].filter(Boolean).join('/'))}</p>${o.volume.external ? `<p class="catalog-form-help">${esc(t('externalStorage.folderHelp'))}</p>` : ''}${footer(o, phrase('Create'))}</form>`, o);
}
const statusText = f => f.status === 'done' ? phrase('Uploaded') : f.status === 'error' ? esc(f.error) : f.status === 'uploading' ? `${Math.round(f.sent / Math.max(1, f.size) * 100)}%` : formatBytes(f.size);
// "Upload files to volume" of Data Ingestion (DAT-248, ING-03): the same shipment, with the choice of destination volume before (catalogue, schema, volume).
const pickSelect = (o, key, label, values) => `<label class="form-field">${esc(label)}<select name="${key}" data-in="volumeUploadPick" aria-label="${esc(label)}" ${o.busy || o.pick.status === 'loading' ? 'disabled' : ''}><option value="">${esc(t('ingestion.volumeChoose'))}</option>${options(values, o.pick[key])}</select></label>`;
const destinationPicker = o => !o.pick ? '' : `${pickSelect(o, 'catalog', t('ingestion.volumeCatalog'), o.pick.catalogs)}${pickSelect(o, 'schema', t('ingestion.volumeSchema'), o.pick.schemas)}${pickSelect(o, 'volume', t('ingestion.volumeName'), o.pick.rows.map(r => r.name))}${o.pick.status === 'loading' ? `<p class="catalog-form-help" role="status">${esc(t('ingestion.volumeLoading'))}</p>` : o.pick.catalogs.length && o.pick.schema && !o.pick.rows.length && o.pick.status !== 'loading' ? `<p class="catalog-form-help">${esc(t('ingestion.volumeNone'))}</p>` : ''}`;
const destinationText = o => o.volume ? '/Volumes/' + [o.volume.catalog, o.volume.schema, o.volume.name].join('/') + (o.parent ? '/' + o.parent : '') : t('ingestion.volumeChooseFirst');
function uploadDialog(o) {
  const done = o.files.length > 0 && o.files.every(f => f.status === 'done');
  const list = o.files.map(f => `<li class="volume-upload-row"><span class="volume-upload-name">${esc(f.name)}</span><span class="volume-upload-status" role="status">${f.status === 'error' ? `<span class="form-error">${statusText(f)}</span>` : statusText(f)}</span><progress max="${Math.max(1, f.size)}" value="${f.status === 'done' ? Math.max(1, f.size) : f.sent}" style="grid-column:1/3;width:100%" aria-label="${phrase`Progress of ${esc(f.name)}`}"></progress></li>`).join('');
  return frame(o.pick ? t('ingestion.volumeUploadTitle') : phrase('Upload files to this volume'), `<form class="volume-upload-form" data-submit="volumeUploadSubmit">${destinationPicker(o)}<p class="catalog-form-help volume-upload-destination">${phrase`Destination:`} <code>${esc(destinationText(o))}</code></p>
<label class="volume-drop" data-volume-drop>${phrase`Drop files here or`} <span class="text-link">${phrase`browse`}</span><input type="file" multiple data-in="volumeFiles" aria-label="${phrase`Choose files`}" style="position:absolute;opacity:0;width:1px;height:1px" ${o.busy ? 'disabled' : ''}></label>
<p class="catalog-form-help">${o.volume?.external ? esc(t('externalStorage.uploadHelp')) : phrase('Up to 16 MiB per file and 256 MiB per volume. Files are sent in parts of 1 MiB.')}</p><ul class="volume-upload-files">${list}</ul>
${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="${o.busy ? 'volumeUploadStop' : 'volumeClose'}">${done ? phrase('Close') : o.busy ? phrase('Stop') : phrase('Cancel')}</button><button class="btn primary" type="submit" ${o.busy || !o.volume || !o.files.some(f => f.status === 'ready' || f.status === 'error') ? 'disabled' : ''}>${o.busy ? spinner() : ''}${phrase`Upload`}</button></footer></form>`, o);
}
function deleteDialog(o) {
  const t = o.target, what = t.kind === 'volume' ? phrase`volume ${t.name}` : t.kind === 'directory' ? phrase`directory ${t.name}` : phrase`file ${t.name}`;
  return frame(phrase`Delete ${t.kind === 'volume' ? 'volume' : t.kind === 'directory' ? phrase('directory') : phrase('file')}?`, `<form data-submit="volumeDeleteSubmit"><p>${t.kind === 'volume' ? `${phrase`This permanently deletes the volume`} <strong>${esc(t.name)}</strong> ${phrase`and every file in it. This cannot be undone.`}` : t.kind === 'directory' ? `${phrase`Delete the empty directory`} <strong>${esc(t.name)}</strong>${phrase`? A directory with files cannot be deleted.`}` : `${phrase`Delete`} <strong>${esc(t.name)}</strong>${phrase`? This cannot be undone.`}`}</p>${footer(o, phrase('Delete'))}</form>`, o).replace('aria-labelledby="volume-dialog-title"', `aria-labelledby="volume-dialog-title" aria-label="${phrase`Delete ${esc(what)}`}"`);
}
export function volumesOverlay(o) {
  if (o.type === 'volumeActions') return `<div class="popover" role="menu" data-pop-root tabindex="-1"><button class="menu-item" role="menuitem" data-a="volumeDeleteVolumeAsk">${phrase`Delete`}</button><button class="menu-item" role="menuitem" data-a="catalogRenameOpen" data-target="volume">${phrase`Rename`}</button><button class="menu-item" role="menuitem" data-a="catalogOwnerOpen" data-target="volume">${phrase`Change owner`}</button></div>`;
  if (o.type === 'volumeSkillCreate') return catalogSkillDialog(o);
  if (o.type === 'volumeCreate') return createDialog(o);
  if (o.type === 'volumeMkdir') return mkdirDialog(o);
  if (o.type === 'volumeUpload') return uploadDialog(o);
  if (o.type === 'volumeDelete') return deleteDialog(o);
  return '';
}

let uploadControl;
const closeDialog = () => { const opener = closeOverlay(); renderOverlay(); focus(opener); };

export async function openVolumeCreate(el) {
  const state = S.ui.catalog, object = state?.object, context = object?.type === 'Schema' ? {catalog: object.catalog, schema: object.name} : null;
  const catalogs = state.catalogs.map(c => c.name);
  const catalog = context?.catalog ?? (catalogs.includes('workspace') ? 'workspace' : catalogs[0] ?? '');
  openOverlay('volumeCreate', el);
  Object.assign(S.ui.overlay, {draft: {catalog, schema: context?.schema ?? '', name: '', comment: '', volumeType: 'MANAGED', location: '', subpath: ''}, catalogs, schemas: context ? [context.schema] : [], locations: null, error: null, busy: false});
  renderOverlay();
  const o = S.ui.overlay;
  try {
    const schemas = (await catalogApi.listSchemas(catalog)).map(s => s.name);
    if (S.ui.overlay !== o) return;
    o.schemas = schemas; if (!schemas.includes(o.draft.schema)) o.draft.schema = schemas.includes('default') ? 'default' : schemas[0] ?? '';
  } catch (error) { if (S.ui.overlay === o) o.error = error.message; }
  if (S.ui.overlay === o) { renderOverlay(); focus('[data-focus="volume-name"]'); }
}

// Opens uploading via Data Ingestion: starts in the workspace catalog and default scheme when they exist (such as Create or modify table).
async function pickLoad(o, level) {
  const p = o.pick; p.status = 'loading'; o.error = null; renderOverlay();
  try {
    if (level <= 0) p.catalogs = (await catalogApi.listCatalogs()).map(c => c.name);
    if (level <= 1) p.schemas = p.catalog ? (await catalogApi.listSchemas(p.catalog)).map(s => s.name) : [];
    if (level <= 2) p.rows = p.catalog && p.schema ? await volumesApi.list(p.catalog, p.schema) : [];
  } catch (error) { o.error = volumeError(error); }
  p.status = 'idle'; o.volume = p.rows.find(r => r.name === p.volume) ?? null;
  if (S.ui.overlay === o) renderOverlay();
}
export async function openVolumeUploadFromIngestion(el) {
  openOverlay('volumeUpload', el);
  const o = S.ui.overlay;
  Object.assign(o, {volume: null, parent: '', files: [], error: null, busy: false, pick: {status: 'loading', catalogs: [], schemas: [], rows: [], catalog: '', schema: '', volume: ''}});
  await pickLoad(o, 0); if (S.ui.overlay !== o) return;
  const p = o.pick; p.catalog = p.catalogs.includes('workspace') ? 'workspace' : p.catalogs[0] ?? '';
  await pickLoad(o, 1); if (S.ui.overlay !== o) return;
  p.schema = p.schemas.includes('default') ? 'default' : p.schemas[0] ?? '';
  await pickLoad(o, 2);
}
export const VA = {
  volumeCreateOpen(el) { return openVolumeCreate(el); },
  volumeClose() { const o = dialog(); if (o?.busy && o.type !== 'volumeUpload') return; uploadControl?.abort(); closeDialog(); },
  volumeReload() { return loadVolumeEntries({reset: true}); },
  volumeMore() { return loadVolumeEntries(); },
  volumeOpenDir(el, event) { if (event && (event.ctrlKey || event.metaKey || event.shiftKey || event.button > 0)) return; event?.preventDefault(); location.hash = volumeHash(ui().volume.id, {path: el.dataset.path}); },
  async volumeDownload(el) {
    if (accountFeatures.isOff('volume_download')) { toast(t('acc.features.downloadOff'), true); return; }
    const u = ui(), link = document.createElement('a');
    if (u.volume.external) {
      // CAT-26: the file is read from the bucket by an operation (up to 8 MiB) and handed to the browser once.
      if (el.getAttribute('aria-busy') === 'true') return;
      el.setAttribute('aria-busy', 'true'); el.disabled = true;
      try {
        const {blob, filename} = await volumesApi.externalRead(u.volume.volumeId, el.dataset.path);
        const url = URL.createObjectURL(blob);
        link.href = url; link.download = filename; link.rel = 'noopener';
        document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (error) { toast(volumeError(error), true); }
      finally { el.removeAttribute('aria-busy'); el.disabled = false; }
      return;
    }
    link.href = volumesApi.fileUrl(u.volume.volumeId, el.dataset.path); link.download = el.dataset.path.split('/').pop(); link.rel = 'noopener';
    document.body.append(link); link.click(); link.remove();
  },
  volumeMkdirOpen(el) { const u = ui(); openOverlay('volumeMkdir', el); Object.assign(S.ui.overlay, {volume: u.volume, parent: u.path, name: '', error: null, busy: false}); renderOverlay(); focus('[data-focus="volume-dir-name"]'); },
  volumeUploadOpen(el) { const u = ui(); openOverlay('volumeUpload', el); Object.assign(S.ui.overlay, {volume: u.volume, parent: u.path, files: [], error: null, busy: false}); renderOverlay(); },
  volumeUploadStop() { uploadControl?.abort(); },
  volumeDeleteAsk(el) { const u = ui(); openOverlay('volumeDelete', el); Object.assign(S.ui.overlay, {target: {kind: el.dataset.kind, path: el.dataset.path, name: el.dataset.path.split('/').pop()}, volume: u.volume, error: null, busy: false}); renderOverlay(); },
  volumeDeleteVolumeAsk(el) { const u = ui(); const opener = S.ui.overlay?.opener; openOverlay('volumeDelete', el); if (opener) S.ui.overlay.opener = opener; Object.assign(S.ui.overlay, {target: {kind: 'volume', name: u.volume.name}, volume: u.volume, error: null, busy: false}); renderOverlay(); },
};
export const VI = {
  async volumeUploadPick(el) {
    const o = dialog(); if (o?.type !== 'volumeUpload' || !o.pick || o.busy) return;
    const level = {catalog: 1, schema: 2, volume: 3}[el.name]; if (!level) return;
    o.pick[el.name] = el.value;
    if (level < 3) o.pick.volume = ''; if (level < 2) { o.pick.schema = ''; o.pick.rows = []; }
    if (level === 3) { o.volume = o.pick.rows.find(r => r.name === el.value) ?? null; o.files = o.files.filter(f => f.status !== 'done'); renderOverlay(); return; }
    o.volume = null; await pickLoad(o, level);
  },
  volumeFilter(el) { const u = ui(); if (!u) return; u.query = el.value; const pos = el.selectionStart; render(); const input = document.querySelector('[data-in="volumeFilter"]'); input?.focus(); try { input?.setSelectionRange(pos, pos); } catch { /* no career */ } },
  volumeMkdirDraft(el) { const o = dialog(); if (o?.type === 'volumeMkdir') o.name = el.value; },
  async volumeCreateDraft(el) {
    const o = dialog(); if (o?.type !== 'volumeCreate' || o.busy) return;
    o.draft[el.name] = el.value;
    if (el.name === 'volumeType' || el.name === 'location') renderOverlay();
    if (el.name === 'volumeType' && el.value === 'EXTERNAL' && !o.locations) {
      o.locations = {status: 'loading', items: []}; renderOverlay();
      try { o.locations = {status: 'ready', items: await locationsApi.list()}; } catch (error) { o.locations = {status: 'error', items: [], error: error.message}; }
      if (S.ui.overlay === o) renderOverlay();
    }
    if (el.name === 'catalog') {
      o.draft.schema = ''; o.schemas = []; renderOverlay();
      try { o.schemas = (await catalogApi.listSchemas(el.value)).map(s => s.name); o.draft.schema = o.schemas.includes('default') ? 'default' : o.schemas[0] ?? ''; o.error = null; } catch (error) { o.error = error.message; }
      if (S.ui.overlay === o) renderOverlay();
    }
  },
  volumeFiles(el) {
    const o = dialog(); if (o?.type !== 'volumeUpload' || o.busy) return;
    addFiles(o, [...el.files]); el.value = '';
  },
};
// The limit per file: 16 MiB in a managed volume, 512 KiB in an external volume (the input ceiling of one run, CAT-26).
const limitOf = volume => volume?.external ? EXTERNAL_MAX_WRITE : MAX_FILE_BYTES;
const tooBigText = volume => volume?.external ? t('externalStorage.tooBig') : phrase('Over the 16 MiB limit per file.');
function addFiles(o, list) {
  for (const file of list) {
    if (o.files.some(f => f.name === file.name && f.status !== 'done')) continue;
    const tooBig = file.size > limitOf(o.volume);
    o.files.push({file, name: file.name, size: file.size, sent: 0, status: tooBig ? 'error' : 'ready', error: tooBig ? tooBigText(o.volume) : null});
  }
  o.error = null; renderOverlay();
}
document.addEventListener('dragover', event => { if (event.target.closest?.('[data-volume-drop]')) event.preventDefault(); });
document.addEventListener('drop', event => {
  if (!event.target.closest?.('[data-volume-drop]')) return;
  event.preventDefault(); const o = dialog(); if (o?.type === 'volumeUpload' && !o.busy) addFiles(o, [...(event.dataTransfer?.files ?? [])]);
});

const refreshTree = (schemaId, mutate) => { const c = S.ui.catalog, rows = c.children[schemaId]; if (rows) c.children[schemaId] = mutate(rows); if (c.object?.id === schemaId) c.objectChildren = mutate(c.objectChildren || []); };

export const VS = {
  async volumeCreateSubmit() {
    const o = dialog(); if (o?.type !== 'volumeCreate' || o.busy) return;
    o.busy = true; o.error = null; renderOverlay();
    try {
      const d = o.draft, location = d.volumeType === 'EXTERNAL' ? o.locations?.items.find(l => l.name === d.location) ?? null : null;
      const row = await volumesApi.create(d.catalog, d.schema, {name: d.name, comment: d.comment, volumeType: d.volumeType, location, subpath: d.subpath});
      const schemaId = `${row.catalog}.${row.schema}`;
      refreshTree(schemaId, rows => [...rows.filter(r => r.id !== row.id), row]);
      closeOverlay(); S.ui.catalog.expanded.add(schemaId); toast(phrase`Volume ${row.name} created`); location.hash = volumeHash(row.id);
    } catch (error) { o.busy = false; o.error = volumeError(error); renderOverlay(); }
  },
  async volumeMkdirSubmit() {
    const o = dialog(); if (o?.type !== 'volumeMkdir' || o.busy) return;
    o.busy = true; o.error = null; renderOverlay();
    try {
      const path = entryPath(o.parent, o.name);
      // CAT-26 (R4D): an external volume writes the directory in the bucket (its marker) through an operation of the S3 function.
      if (o.volume.external) await volumesApi.externalMakeDirectory(o.volume.volumeId, path);
      else await volumesApi.makeDirectory(o.volume.volumeId, path);
      closeOverlay(); toast(phrase('Directory created')); await loadVolumeEntries({reset: true});
    } catch (error) { o.busy = false; o.error = volumeError(error); renderOverlay(); }
  },
  async volumeDeleteSubmit() {
    const o = dialog(); if (o?.type !== 'volumeDelete' || o.busy) return;
    o.busy = true; o.error = null; renderOverlay();
    try {
      if (o.target.kind === 'volume') {
        await volumesApi.remove(o.volume.volumeId);
        const schemaId = `${o.volume.catalog}.${o.volume.schema}`;
        refreshTree(schemaId, rows => rows.filter(r => r.id !== o.volume.id));
        closeOverlay(); toast(phrase`Volume ${o.volume.name} deleted`); location.hash = `#/catalog?schema=${encodeURIComponent(schemaId)}`;
      } else {
        if (o.volume.external) await (o.target.kind === 'directory' ? volumesApi.externalRemoveDirectory : volumesApi.externalRemove).call(volumesApi, o.volume.volumeId, o.target.path);
        else await volumesApi.removeEntry(o.volume.volumeId, o.target.path);
        closeOverlay(); toast(phrase`${o.target.name} deleted`); await loadVolumeEntries({reset: true});
      }
    } catch (error) { o.busy = false; o.error = volumeError(error); renderOverlay(); }
  },
  async volumeUploadSubmit() {
    const o = dialog(); if (o?.type !== 'volumeUpload' || o.busy || !o.volume) return;
    const limit = limitOf(o.volume), todo = o.files.filter(f => (f.status === 'ready' || f.status === 'error') && f.size <= limit);
    for (const f of o.files) if (f.status === 'ready' && f.size > limit) Object.assign(f, {status: 'error', error: tooBigText(o.volume)});
    if (!todo.length) return;
    o.busy = true; o.error = null; const control = uploadControl = new AbortController(); renderOverlay();
    for (const f of todo) {
      if (control.signal.aborted) break;
      Object.assign(f, {status: 'uploading', sent: 0, error: null}); renderOverlay();
      try {
        const send = o.volume.external ? volumesApi.externalUpload : volumesApi.upload;
        await send.call(volumesApi, o.volume.volumeId, {file: f.file, path: entryPath(o.parent, f.name), signal: control.signal, onProgress: sent => { f.sent = sent; if (S.ui.overlay === o) renderOverlay(); }});
        f.status = 'done';
      } catch (error) { f.status = 'error'; f.error = control.signal.aborted ? phrase('Stopped.') : volumeError(error); }
      if (S.ui.overlay === o) renderOverlay();
    }
    o.busy = false; uploadControl = null;
    if (S.ui.overlay === o) renderOverlay();
    if (here(o.volume.id)) await loadVolumeEntries({reset: true});
  },
};

// ---- "Volume" source of Data Ingestion (Create or modify table) ----
const source = () => { const u = ingestionState(); return u.vol ||= {status: 'idle', catalogs: [], schemas: [], volumes: [], entries: [], path: '', catalog: '', schema: '', volume: '', rows: []}; };
const names = rows => rows.map(r => r.name);
async function sourceLoad(level) {
  const v = source();
  v.error = null; v.status = 'loading'; render();
  try {
    if (level <= 0) v.catalogs = names(await catalogApi.listCatalogs());
    if (level <= 1) { v.schemas = v.catalog ? names(await catalogApi.listSchemas(v.catalog)) : []; }
    if (level <= 2) { v.rows = v.catalog && v.schema ? await volumesApi.list(v.catalog, v.schema) : []; v.volumes = names(v.rows); }
    if (level <= 3) { const row = v.rows.find(r => r.name === v.volume); v.entries = row ? (row.external ? await volumesApi.externalEntries(row.volumeId, v.path) : await volumesApi.entries(row.volumeId, v.path)).items : []; }
  } catch (error) { v.error = volumeError(error); }
  v.status = 'idle'; render();
}
export async function loadVolumeSource() {
  const v = source();
  if (!v.catalogs.length) { await sourceLoad(0); if (!v.catalog) { v.catalog = v.catalogs.includes('workspace') ? 'workspace' : v.catalogs[0] ?? ''; await sourceLoad(1); if (!v.schema) { v.schema = v.schemas.includes('default') ? 'default' : v.schemas[0] ?? ''; await sourceLoad(2); } } }
}
Object.assign(VI, {
  async ingestionVolumeSelect(el) {
    const v = source(), level = {catalog: 1, schema: 2, volume: 3}[el.name]; if (!level) return;
    v[el.name] = el.value; v.path = '';
    if (level < 3) v.volume = ''; if (level < 2) v.schema = ''; if (level < 3) v.entries = [];
    await sourceLoad(level);
  },
});
Object.assign(VA, {
  ingestionVolumeDir(el) { const v = source(); v.path = el.dataset.path; return sourceLoad(3); },
  async ingestionVolumePick(el) {
    const v = source(), row = v.rows.find(r => r.name === v.volume); if (!row) return;
    v.status = 'loading'; v.error = null; render();
    try {
      let blob;
      if (row.external) blob = (await volumesApi.externalRead(row.volumeId, el.dataset.path)).blob;
      else {
        const response = await fetch(volumesApi.fileUrl(row.volumeId, el.dataset.path), {credentials: 'same-origin', cache: 'no-store'});
        if (!response.ok) throw new Error(phrase('The file could not be read from the volume.'));
        blob = await response.blob();
      }
      v.status = 'idle';
      await prepareFiles([new File([blob], el.dataset.path.split('/').pop(), {type: blob.type})]);
    } catch (error) { v.status = 'idle'; v.error = volumeError(error); render(); }
  },
});
