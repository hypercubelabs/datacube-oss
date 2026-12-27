// "Object storage" source of Create or modify table: a saved (or new) connection, browse folders and files of the bucket, choose files of the upload formats.
import {esc} from '../core/utils.js';
import {spinner} from '../shell/skeletons.js';
import {formatBytes} from '../services/volumes-api.js';
import {FILE_TYPE, SCHEDULES, MAX_FILES} from '../services/object-storage.js';
import {phrase, t} from '../core/i18n.js';
// Generic bucket icon.
export const BUCKET_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="4" rx="5.5" ry="2"/><path d="M2.5 4l1.2 8.1c.1.9 2.1 1.9 4.3 1.9s4.2-1 4.3-1.9L13.5 4"/></svg>';
const field = (name, label, value, extra = '') => `<label class="form-field">${label}<input name="${name}" data-in="ingestionOsField" value="${esc(value ?? '')}" ${extra}></label>`;
function newConnection(o) {
  const f = o.form;
  return `<div class="ingestion-os-form" style="display:grid;gap:12px;max-width:520px">
${field('name', phrase('Connection name*'), f.name, 'maxlength="256" autocomplete="off"')}
${field('endpoint', 'Endpoint*', f.endpoint, 'placeholder="https://s3.us-east-1.amazonaws.com" autocomplete="off" spellcheck="false"')}
${field('region', 'Region*', f.region, 'placeholder="us-east-1" autocomplete="off" spellcheck="false"')}
${field('bucket', 'Bucket*', f.bucket, 'autocomplete="off" spellcheck="false"')}
${field('accessKeyId', phrase('Access key*'), f.accessKeyId, 'autocomplete="off" spellcheck="false"')}
<label class="form-field">${phrase`Secret key`}*<input name="secretAccessKey" type="password" data-in="ingestionOsField" value="${esc(f.secretAccessKey ?? '')}" autocomplete="new-password" spellcheck="false" maxlength="4096"></label>
<label class="ingestion-os-check"><input type="checkbox" name="pathStyle" data-in="ingestionOsField" ${f.pathStyle ? 'checked' : ''}> ${phrase`Use path-style addresses (needed by MinIO and some other servers)`}</label>
<p class="catalog-form-help">${phrase`Works with Amazon S3, Cloudflare R2, MinIO, Google Cloud Storage (interoperability keys), Backblaze B2 and Wasabi. The secret key is stored encrypted and never shown again.`}</p>
<div class="ingestion-os-actions" style="display:flex;gap:8px;justify-content:flex-end"><button class="btn" type="button" data-a="ingestionOsCancelNew">${phrase`Cancel`}</button><button class="btn primary" type="button" data-a="ingestionOsCreate" ${o.busy ? 'disabled' : ''}>${o.busy ? spinner('inline') : ''} ${phrase`Save and test`}</button></div></div>`;
}
function browser(o) {
  const l = o.listing, parts = o.prefix ? o.prefix.replace(/\/$/, '').split('/') : [];
  const crumbs = `<nav class="volume-path" aria-label="${phrase`Path in the bucket`}" style="margin:8px 0"><button class="text-link" data-a="ingestionOsDir" data-prefix="">${esc(o.connection.bucket)}</button>${parts.map((part, i) => ` / <button class="text-link" data-a="ingestionOsDir" data-prefix="${esc(parts.slice(0, i + 1).join('/') + '/')}">${esc(part)}</button>`).join('')}</nav>`;
  if (o.status === 'loading' && !l) return `${crumbs}<p role="status">${spinner('inline')} ${esc(o.note || phrase('Loading...'))}</p>`;
  const folders = (l?.folders ?? []).map(p => `<tr><td><button class="text-link" data-a="ingestionOsDir" data-prefix="${esc(p)}">${esc(p.slice(o.prefix.length))}</button></td><td>—</td></tr>`).join('');
  const picked = new Set(o.sel && o.sel.prefix === null ? o.sel.keys : []);
  const files = (l?.files ?? []).map(e => { const ok = FILE_TYPE.test(e.name); return `<tr><td style="width:32px"><input type="checkbox" data-a="ingestionOsToggle" data-key="${esc(e.key)}" aria-label="${phrase`Select ${esc(e.name)}`}" ${picked.has(e.key) ? 'checked' : ''} ${ok ? '' : `disabled title="${esc(t('ingestion.formatNotSupported'))}"`}></td><td>${esc(e.name)}</td><td>${esc(formatBytes(e.size))}</td></tr>`; }).join('');
  const usable = (l?.files ?? []).some(e => FILE_TYPE.test(e.name));
  const tools = `<div class="ingestion-os-tools" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0"><button class="btn" data-a="ingestionOsAll" ${usable ? '' : 'disabled'}>${phrase`Select all files here`}</button><button class="btn" data-a="ingestionOsFolder">${phrase`Use this whole folder`}</button>${o.sel ? `<span role="status">${o.sel.prefix !== null ? phrase`Folder: ${esc(o.sel.prefix || o.connection.bucket)} and everything under it` : phrase`${o.sel.keys.length} file${o.sel.keys.length === 1 ? '' : 's'} selected`}</span><button class="btn primary" data-a="ingestionOsUse">${phrase`Continue`}</button><button class="text-link" data-a="ingestionOsClearSel">${phrase`Clear`}</button>` : `<span class="catalog-form-help">${phrase`Tick one or more files, or use the whole folder. All of them become one table, so they need the same columns.`}</span>`}</div>`;
  const more = l?.nextToken ? `<button class="btn" data-a="ingestionOsMore" ${o.status === 'loading' ? 'disabled' : ''}>${phrase`Load more`}</button>` : '';
  return `${crumbs}${tools}${folders || files ? `<table class="catalog-landing-table"><thead><tr><th scope="col"></th><th scope="col">${phrase`Name`}</th><th scope="col">${phrase`Size`}</th></tr></thead><tbody>${folders.replace(/<tr><td>/g, '<tr><td></td><td>')}${files}</tbody></table>` : `<p class="catalog-form-help">${phrase`This folder is empty.`}</p>`}${more}${o.status === 'loading' ? `<p role="status">${spinner('inline')} ${esc(o.note || phrase('Loading...'))}</p>` : ''}`;
}
export function objectStorageSource(u) {
  const o = u.os || {status: 'idle', connections: [], connection: null, mode: 'pick', form: {}, prefix: '', listing: null};
  const options = `<option value="">${o.connections.length ? phrase('Select a connection') : phrase('No connections yet')}</option>${o.connections.map(c => `<option value="${esc(c.id)}" ${o.connection?.id === c.id ? 'selected' : ''}>${esc(c.name)} (${esc(c.bucket)})</option>`).join('')}`;
  const head = o.mode === 'new' ? '' : `<div class="ingestion-os-bar" style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;margin-bottom:12px"><label class="form-field">${phrase`Connection`}<select data-in="ingestionOsConnection" aria-label="${phrase`Connection`}">${options}</select></label>${o.connection ? `<button class="btn" data-a="ingestionOsTest" ${o.testing ? 'disabled' : ''}>${o.testing ? phrase('Testing...') : phrase('Test connection')}</button>` : ''}<button class="btn" data-a="ingestionOsNew">${phrase`New connection`}</button></div>${o.tested && o.connection ? `<p class="${o.tested.ok ? 'catalog-form-help' : 'form-error'}" role="${o.tested.ok ? 'status' : 'alert'}">${esc(o.tested.text)}</p>` : ''}`;
  const body = o.mode === 'new' ? newConnection(o) : o.connection ? browser(o) : o.status === 'loading' ? `<p role="status">${spinner('inline')} ${phrase`Loading...`}</p>` : `<p class="catalog-form-help">${phrase`Choose a connection, or create one, to see the files of its bucket.`}</p>`;
  return `<div class="ingestion-file-drop ingestion-os-source" style="text-align:left;padding:16px;display:block">${head}${o.error ? `<div class="form-error" role="alert">${esc(o.error)}</div>` : ''}${body}<p class="ingestion-file-foot">${esc(t('ingestion.objectFoot', {max: MAX_FILES}))}</p></div>`;
}

// Shown once the first file is previewed: what will be read and, for a folder, whether to read it again on a schedule.
export function objectSelectionBar(u) {
  const sel = u.os?.sel; if (!sel) return '';
  const what = sel.prefix !== null ? `${phrase`Everything under`} <strong>${esc(sel.prefix || u.os.connection.bucket)}</strong> (${phrase`the table follows the columns of the first file)`}` : `<strong>${sel.keys.length}</strong> ${phrase`file${sel.keys.length === 1 ? '' : 's'} from`} <strong>${esc(u.os.connection.bucket)}</strong>`;
  const schedule = sel.prefix !== null ? `<label class="form-field" style="max-width:260px">${phrase`Read this folder`}<select data-in="ingestionOsSchedule" aria-label="${phrase`Read schedule`}">${SCHEDULES.map(([v, t]) => `<option value="${v}" ${u.os.schedule === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label><p class="catalog-form-help">${phrase`Later reads only take files that are new or changed since the last one.`}</p>` : '';
  return `<div class="ingestion-os-selection" style="margin:12px 0"><p>${what}${phrase`. The server reads them from the bucket; only the start of the first file is shown below.`}</p>${schedule}</div>`;
}
const STATE_TEXT = {reading: phrase('Reading the files'), checking: phrase('Checking the files'), publishing: phrase('Publishing'), done: phrase('Done'), refused: phrase('Nothing was loaded'), failed: phrase('Stopped')};
const FILE_TEXT = {pending: phrase('Waiting'), reading: phrase('Reading'), read: phrase('Read'), skipped: phrase('Already read'), failed: phrase('Failed'), refused: phrase('Refused')};
const INGEST_TEXT = {validating: phrase('Checking'), drift_pending: phrase('Different columns'), publishing: phrase('Publishing'), published: phrase('Published'), duplicate: phrase('Same file already loaded'), discarded: phrase('Not loaded'), rejected: phrase('Refused'), failed: phrase('Failed')};
export function objectBatchPanel(u) {
  const b = u.os?.batch; if (!b) return '';
  const p = b.progress, pct = p.bytesTotal ? Math.min(100, Math.round(p.bytesRead * 100 / p.bytesTotal)) : (b.state === 'done' ? 100 : 0);
  const rows = b.files.map(f => `<tr><td>${esc(f.key)}</td><td>${f.size === null ? '—' : esc(formatBytes(f.size))}</td><td>${esc(FILE_TEXT[f.state] ?? f.state)}${f.ingestionState ? ` · ${esc(INGEST_TEXT[f.ingestionState] ?? f.ingestionState)}` : ''}${f.detail ? ` — ${esc(f.detail)}` : ''}</td></tr>`).join('');
  const refusal = b.refusal ? `<div class="form-error" role="alert"><p>${esc(b.refusal.message)}</p>${b.refusal.files.length ? `<ul>${b.refusal.files.map(f => `<li><strong>${esc(f.key)}</strong> ${esc(f.detail)}</li>`).join('')}</ul>` : ''}</div>` : '';
  const running = ['reading', 'checking', 'publishing'].includes(b.state);
  return `<section class="ingestion-result ingestion-os-batch" role="status" aria-live="polite"><header><h2>${esc(STATE_TEXT[b.state] ?? b.state)}</h2>${running ? spinner('inline') : ''}</header>
<progress value="${pct}" max="100" aria-label="${phrase`Bytes read`}" style="width:100%"></progress>
<p>${phrase`${p.filesRead} of ${p.filesTotal} file${p.filesTotal === 1 ? '' : 's'} read · ${esc(formatBytes(p.bytesRead))} of ${esc(formatBytes(p.bytesTotal))}`}${p.filesSkipped ? phrase` · ${p.filesSkipped} already read before` : ''}${p.filesFailed ? phrase` · ${p.filesFailed} failed` : ''}</p>
${refusal}${rows ? `<table class="catalog-landing-table"><thead><tr><th scope="col">${phrase`File`}</th><th scope="col">${phrase`Size`}</th><th scope="col">${phrase`Status`}</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
${u.os.scheduled ? `<p class="catalog-form-help">${phrase`This folder will be read again ${esc((SCHEDULES.find(([v]) => v === u.os.scheduled) ?? ['', ''])[1].toLowerCase())}, taking only new or changed files.`}</p>` : ''}
<div class="ingestion-os-actions" style="display:flex;gap:8px;margin-top:8px">${b.state === 'done' ? `<button class="btn primary" data-a="ingestionOsOpenTable">${phrase`Open table`}</button>` : ''}<button class="btn" data-a="ingestionOsSelectionClear">${phrase`Dismiss`}</button></div></section>`;
}
