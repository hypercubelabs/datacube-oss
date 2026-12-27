// "Volume" source of Create or modify table: pick a catalog, schema and volume, browse its directories and choose one file of the upload formats.
import {esc} from '../core/utils.js';
import {spinner} from '../shell/skeletons.js';
import {formatBytes} from '../services/volumes-api.js';
import {UPLOAD_LIMIT_TEXT, FILE_FORMATS} from '../services/ingestion-api.js';
import {phrase, t} from '../core/i18n.js';
const options = (items, current, label) => `<option value="">${esc(label)}</option>${items.map(v => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;
export function volumeSource(u) {
  const v = u.vol || {status: 'idle', catalogs: [], schemas: [], volumes: [], entries: [], path: ''};
  const select = (name, label, items, current) => `<label class="form-field">${label}<select name="${name}" data-in="ingestionVolumeSelect" aria-label="${label}">${options(items, current, phrase`Select ${label.toLowerCase()}`)}</select></label>`;
  const parts = v.path ? v.path.split('/') : [];
  const crumbs = v.volume ? `<nav class="volume-path" aria-label="${phrase`Path in the volume`}" style="margin:8px 0"><button class="text-link" data-a="ingestionVolumeDir" data-path="">${esc(v.volume)}</button>${parts.map((part, i) => ` / <button class="text-link" data-a="ingestionVolumeDir" data-path="${esc(parts.slice(0, i + 1).join('/'))}">${esc(part)}</button>`).join('')}</nav>` : '';
  const rows = v.entries.map(e => {
    // Same upload formats (DAT-265): the volume file follows the path of sending.
    const dir = e.kind === 'directory', ok = dir || Object.hasOwn(FILE_FORMATS, String(e.name).split('.').at(-1).toLowerCase());
    return `<tr><td>${dir ? `<button class="text-link" data-a="ingestionVolumeDir" data-path="${esc(e.path)}">${esc(e.name)}/</button>` : `<button class="text-link" data-a="ingestionVolumePick" data-path="${esc(e.path)}" ${ok ? '' : `disabled title="${esc(t('ingestion.formatNotSupported'))}"`}>${esc(e.name)}</button>`}</td><td>${dir ? '—' : esc(formatBytes(e.sizeBytes))}</td></tr>`;
  }).join('');
  const body = v.status === 'loading' ? `<p role="status">${spinner('inline')} ${phrase`Loading…`}</p>` : v.volume ? (rows ? `<table class="catalog-landing-table"><thead><tr><th scope="col">${phrase`Name`}</th><th scope="col">${phrase`Size`}</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="catalog-form-help">${phrase`This directory is empty.`}</p>`) : `<p class="catalog-form-help">${phrase`Choose a volume to see its files.`}</p>`;
  return `<div class="ingestion-file-drop ingestion-volume-source" style="text-align:left;padding:16px">${select('catalog', phrase('Catalog'), v.catalogs, v.catalog)}${select('schema', phrase('Schema'), v.schemas, v.schema)}${select('volume', phrase('Volume'), v.volumes, v.volume)}${crumbs}${v.error ? `<div class="form-error" role="alert">${esc(v.error)}</div>` : ''}${body}<p class="ingestion-file-foot">${esc(t('ingestion.volumeLimit', {limit: UPLOAD_LIMIT_TEXT}))}</p></div>`;
}
