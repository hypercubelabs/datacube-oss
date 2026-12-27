// AIM-02: Document Parsing of Volume files (such as ai_parse_document reference). Screen of the "Document Parsing" card of the agent builder.
// Controls use data-dp-a / data-dp-in, treated by src/actions/document-parsing-live.js (self-reader, off the global maps).
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {glyph} from '../core/dc-icons.js';
import {spinner} from '../shell/skeletons.js';
import {formatBytes} from '../services/volumes-api.js';
import '../styles/pages/aiml-agents.css';

export const dpText = Object.freeze({
  title: phrase('Document Parsing'), back: phrase('Back to Agents'),
  lead: phrase('Select documents in a Datacube Catalog volume. Each page or element becomes a row in a table, with text, Markdown and the element type.'),
  size: phrase('Size'), pathLabel: phrase('Path in the volume'), source: phrase('Source volume'), catalog: phrase('Catalog'), schema: phrase('Schema'), volume: phrase('Volume'), files: phrase('Files'), noFiles: phrase('This folder has no PDF, DOCX, PNG or JPG files.'),
  formats: phrase('Select up to 50 PDF, DOCX, PNG or JPG files. Maximum size per file is 16 MiB. PDFs can have up to 20 pages.'), selected: n => phrase`${n} selected`, output: phrase('Output table'), table: phrase('Table name'),
  exists: phrase('If the table exists'), create: phrase('Create new (fails if it exists)'), append: phrase('Add rows to the existing table'), replace: phrase('Replace the table'),
  mode: phrase('Text extraction'), auto: phrase('Automatic (embedded text, OCR when a page has none)'), ocr: phrase('Always use OCR'), language: phrase('Document language'), run: phrase('Run'), running: phrase('Starting…'),
  result: phrase('Result'), status: {queued: phrase('Waiting to start'), running: phrase('Parsing documents'), failed: phrase('Failed')},
  fileState: {parsed: phrase('Parsed'), partial: phrase('Partial'), failed: phrase('Failed'), empty: phrase('No text found')},
  written: phrase('Table written'),
  review: (count, total) => phrase`Manual review required (${count}/${total}). Check failed, partial or empty results before using the table.`,
  pageNotice: phrase('Review PDF page numbers against the originals. Pages without recognized text may be missing from the table.'),
  ocrNotice: phrase('OCR can misread characters. Check identifiers, numbers and dates against the original documents.'),
  col: {path: phrase('File'), state: phrase('Status'), elements: phrase('Elements'), error: phrase('Error')},
  jobError: {denied: phrase('You are not allowed to read the files or to write the output table.'), destination_unavailable: phrase('The output table could not be created. Choose another table name or mode.'), unavailable: phrase('The parsing runtime is not available.'), failed: phrase('Parsing failed. Try again.')},
  fileError: {denied: phrase('File not found or access denied'), not_found: phrase('File not found'), too_large: phrase('Larger than 16 MiB'), unsupported: phrase('Unsupported or corrupted document'), limit: phrase('Exceeds the size, page or text limits'), timeout: phrase('Timed out'), unavailable: phrase('Runtime not available'), ocr_unavailable: phrase('OCR not available in this installation'), failed: phrase('Parsing failed')},
  incomplete: {'time budget exceeded': phrase('Partial result: time budget exceeded'), 'text limit exceeded': phrase('Partial result: text limit exceeded')},
  import: {validating: phrase('Writing the table…'), ready: phrase('Writing the table…'), publishing: phrase('Writing the table…'), published: phrase('Table ready'), rejected: phrase('The table was rejected'), failed: phrase('The table could not be written'), drift_pending: phrase('The table schema differs from the existing table'), duplicate: phrase('Same content already written'), discarded: phrase('Discarded')},
});
const t = dpText;
const options = (items, current, label) => `<option value="">${esc(label)}</option>${items.map(v => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;
const button = (label, a, extra = '') => `<button type="button" class="btn" data-dp-a="${a}" ${extra}>${label}</button>`;
export const isParseable = name => /\.(pdf|docx|png|jpe?g)$/i.test(String(name));
const FINAL_IMPORT = ['published', 'rejected', 'failed', 'drift_pending', 'duplicate', 'discarded'];

function select(name, label, items, current, disabled) {
  return `<label class="form-field">${label}<select class="gwk-input" aria-label="${label}" data-dp-in="${name}" ${disabled ? 'disabled' : ''}>${options(items, current, phrase`Select ${label.toLowerCase()}`)}</select></label>`;
}
function browser(s) {
  if (s.loading) return `<p role="status">${spinner('inline')} ${phrase`Loading…`}</p>`;
  if (!s.volume) return '';
  const parts = s.path ? s.path.split('/') : [];
  const crumbs = `<nav class="volume-path" aria-label="${t.pathLabel}"><button type="button" class="text-link" data-dp-a="dir" data-path="">${esc(s.volume)}</button>${parts.map((part, i) => ` / <button type="button" class="text-link" data-dp-a="dir" data-path="${esc(parts.slice(0, i + 1).join('/'))}">${esc(part)}</button>`).join('')}</nav>`;
  const rows = s.entries.filter(e => e.kind === 'directory' || isParseable(e.name)).map(e => e.kind === 'directory'
    ? `<tr><td colspan="2"><button type="button" class="text-link" data-dp-a="dir" data-path="${esc(e.path)}">${esc(e.name)}/</button></td></tr>`
    : `<tr><td><label><input type="checkbox" data-dp-in="file" data-path="${esc(e.path)}" ${s.picked.includes(e.path) ? 'checked' : ''} ${s.picked.length >= 50 && !s.picked.includes(e.path) ? 'disabled' : ''}> ${esc(e.name)}</label></td><td>${e.sizeBytes == null ? '' : esc(formatBytes(e.sizeBytes))}</td></tr>`).join('');
  return `${crumbs}${rows ? `<table class="catalog-landing-table"><thead><tr><th scope="col">${t.files}</th><th scope="col">${t.size}</th></tr></thead><tbody>${rows}</tbody></table>` : `<p>${t.noFiles}</p>`}<p class="aad-progress">${t.formats} ${t.selected(s.picked.length)}.</p>`;
}
// The table maintains a warning line even when the file has no text.
const fileState = f => f.state === 'parsed' && f.elements === 0 ? 'empty' : f.state;
function result(s) {
  const j = s.job;
  if (!j) return '';
  const imp = s.importState, failed = j.state === 'failed', done = j.state === 'succeeded' && imp === 'published';
  const affected = j.files.filter(f => fileState(f) !== 'parsed').length;
  // The contract informs how many elements were read, but not how many pages were in the PDF.
  const checkPages = ['published', 'duplicate'].includes(imp) && j.files.some(f => /\.pdf$/i.test(f.path) && f.elements > 0);
  const review = affected ? `<p role="alert"><strong>${esc(t.review(affected, j.files.length))}</strong></p>` : '';
  let status = t.status[j.state];
  if (failed) status = t.jobError[j.error] || t.status.failed;
  if (j.state === 'succeeded') status = done && (affected || checkPages) ? t.written : (t.import[imp] || t.import.validating);
  const dest = `${j.destination.catalog}.${j.destination.schema}.${j.destination.table}`;
  const rows = j.files.map(f => `<tr><td>${esc(f.path)}</td><td>${esc(t.fileState[fileState(f)])}</td><td>${f.elements}</td><td>${esc(f.error ? (t.fileError[f.error] || f.error) : f.incomplete ? (t.incomplete[f.incomplete] || f.incomplete) : '')}</td></tr>`).join('');
  const busy = !failed && !(j.state === 'succeeded' && FINAL_IMPORT.includes(imp));
  return `<div class="aad-data" role="status"><h2>${glyph('feature')}<span>${t.result}</span></h2><p>${busy ? spinner('inline') + ' ' : ''}${esc(status)}</p>${review}${checkPages ? `<p>${esc(t.pageNotice)}</p>` : ''}${j.files.length ? `<table class="catalog-landing-table"><thead><tr><th scope="col">${t.col.path}</th><th scope="col">${t.col.state}</th><th scope="col">${t.col.elements}</th><th scope="col">${t.col.error}</th></tr></thead><tbody>${rows}</tbody></table>` : ''}${done ? `<p>${phrase`${j.rows} rows in`} <a href="#/catalog?table=${encodeURIComponent(dest)}&amp;tab=Overview">${esc(dest)}</a></p>` : ''}</div>`;
}
export function renderDocumentParsing(s) {
  const frozen = s.busy;
  const valid = s.volume && s.picked.length && s.outCatalog && s.outSchema && /^[a-z][a-z0-9_]{0,62}$/.test(s.table);
  const mode = (name, label, items, current) => `<label class="form-field">${label}<select class="gwk-input" aria-label="${label}" data-dp-in="${name}" ${frozen ? 'disabled' : ''}>${items.map(([v, l]) => `<option value="${v}" ${current === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  return `<div data-document-parsing-live><section class="aad-create" aria-busy="${!!frozen}"><header class="aad-create-head"><a class="aad-back" href="#/agents" aria-label="${t.back}">${glyph('chev-left')}</a><span class="aad-agent-icon" role="img" aria-label="${t.title}">${glyph('detail')}</span><h1>${t.title}</h1></header>
<div class="aad-create-body"><div class="aad-data"><h2>${glyph('feature')}<span>${t.source}</span></h2><p>${t.lead}</p>
${select('catalog', t.catalog, s.catalogs, s.catalog, frozen)}${select('schema', t.schema, s.schemas, s.schema, frozen)}${select('volume', t.volume, s.volumes, s.volume, frozen)}${browser(s)}</div>
<div class="aad-data"><h2>${glyph('table')}<span>${t.output}</span></h2>
${select('outCatalog', t.catalog, s.catalogs, s.outCatalog, frozen)}${select('outSchema', t.schema, s.outSchemas, s.outSchema, frozen)}
<label class="form-field">${t.table}<input class="gwk-input" aria-label="${t.table}" data-dp-in="table" maxlength="63" value="${esc(s.table)}" placeholder="parsed_documents" ${frozen ? 'disabled' : ''}></label>
${mode('tableMode', t.exists, [['create', t.create], ['use_existing', t.append], ['replace', t.replace]], s.tableMode)}
${mode('mode', t.mode, [['auto', t.auto], ['ocr', t.ocr]], s.mode)}
${mode('language', t.language, [['auto', phrase('Automatic')], ['pt', phrase('Portuguese')], ['en', phrase('English')]], s.language)}
<p>${t.ocrNotice}</p>
${button(frozen ? t.running : phrase('Run'), 'run', valid && !frozen ? '' : 'disabled')}${s.error ? `<p role="alert">${esc(s.error)}</p>` : ''}</div>${result(s)}</div></section></div>`;
}
