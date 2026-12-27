// DAT-281 (VDP-01): Visual data prep › New › Import file › As source, as in the reference: each chosen file (CSV, JSON or Excel) becomes
// a Source of the new preparation. No the reference product the file goes to a volume and Source reads the file; in Datacube Source reads tables
// from the catalog, then each file passes through the same upload of Create table (previously from columns in browser, connector, part
// submission and validation of all lines on server) and becomes a table in workspace.default (file name; used name wins suffix in the
// The preparation is created only after all tables have been published, with a Source for each one.
import {ingestionApi, FILE_FORMATS, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_TEXT} from './ingestion-api.js';
import {t} from '../core/i18n.js';

export const SOURCE_FILE_LIMIT = 10;
export const SOURCE_FORMATS = Object.freeze(['csv', 'json', 'xlsx']);
export const SOURCE_ACCEPT = '.csv,.tsv,.json,.jsonl,.ndjson,.xlsx,.xlsm,text/csv,text/tab-separated-values,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PUBLISHED = new Set(['published', 'duplicate']);
const STOPPED = new Set(['rejected', 'failed', 'discarded', 'drift_pending']);
const POLL_MS = 1500, POLL_LIMIT = 240;

/** Table name requested for file: name without extension, in lowercase, only letters, digits and _. */
export const sourceTableName = fileName => String(fileName).replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+/, '').slice(0, 63) || 'uploaded_table';

/** File format for upload; refuses with reason what As source does not accept (PDF, old Excel, others). */
export function sourceFile(file) {
  const ext = String(file?.name || '').split('.').at(-1).toLowerCase();
  if (ext === 'pdf') throw new Error(t('visualPrep.sources.pdf', {file: file.name}));
  if (ext === 'xls') throw new Error(t('ingestion.xlsNotSupported'));
  const format = FILE_FORMATS[ext];
  if (!SOURCE_FORMATS.includes(format)) throw new Error(t('visualPrep.sources.type', {file: file.name}));
  if (!file.size) throw new Error(t('ingestion.fileEmpty'));
  if (file.size > UPLOAD_LIMIT_BYTES) throw new Error(t('ingestion.fileTooLarge', {limit: UPLOAD_LIMIT_TEXT}));
  const named = ext === 'ndjson' ? new File([file], file.name.replace(/\.ndjson$/i, '.jsonl')) : file;
  return {file: named, format, delimiter: ext === 'tsv' ? '\t' : ','};
}

/** New preparation document: one Source per table, one below the other. */
export function sourcesDocument(tables) {
  return {nodes: tables.map((table, index) => ({id: `source_${index + 1}`, type: 'source', name: table.split('.').pop().slice(0, 128), position: {x: 40, y: 40 + index * 120}, config: {sample: table}})), edges: []};
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); }, {once: true});
});

/** Prior to the columns of a file (the server checks all lines again on upload). */
async function previewColumns({file, format, delimiter}, signal) {
  const options = {inferTypes: true, delimiter, decimal: '.'};
  if (format === 'xlsx') {
    const book = await ingestionApi.previewWorkbook(file, null, options, signal);
    if (book.empty) throw new Error(t('ingestion.sheetEmpty'));
    return {columns: book.columns, sheet: book.sheet};
  }
  return {columns: (await ingestionApi.preview(file, options, signal)).columns, sheet: null};
}

/** Sends each file as a new table and waits for publication. Returns the full table names in the order of files. */
export async function importSourceFiles(list, {signal, onProgress = () => {}} = {}) {
  const files = Array.from(list || []);
  if (!files.length) return [];
  if (files.length > SOURCE_FILE_LIMIT) throw new Error(t('visualPrep.sources.tooMany', {count: SOURCE_FILE_LIMIT}));
  // Everything is checked before the first upload: format, size and columns of each file.
  const prepared = [];
  for (const file of files) {
    const item = sourceFile(file);
    const {columns, sheet} = await previewColumns(item, signal);
    if (!columns.length) throw new Error(t('visualPrep.sources.noColumns', {file: file.name}));
    prepared.push({...item, columns, sheet, name: sourceTableName(file.name)});
  }
  const tables = [];
  for (const [index, item] of prepared.entries()) {
    signal?.throwIfAborted();
    onProgress({file: item.file.name, index: index + 1, total: prepared.length});
    // Undesired on request, the server uses workspace.default and suffixes the name already used (pedidos_2), as in the Create table without choice.
    const {destination: _chosen, ...spec} = ingestionApi.connectorSpec({name: item.name, classification: 'internal', drift: 'reject', format: item.format, delimiter: item.delimiter, decimal: '.', columns: item.columns, catalog: 'workspace', schema: 'default', sheet: item.sheet});
    const connector = await ingestionApi.createConnector(spec);
    const d = connector.destination;
    if (!d?.catalog || !d?.schema || !d?.table) throw new Error(t('visualPrep.sources.failed', {file: item.file.name, reason: t('visualPrep.sources.noTable')}));
    let receipt = (await ingestionApi.upload(connector, item.file)).value;
    for (let polls = 0; !PUBLISHED.has(receipt.state); polls++) {
      if (STOPPED.has(receipt.state)) throw new Error(t('visualPrep.sources.failed', {file: item.file.name, reason: receipt.note || receipt.reason || receipt.state}));
      if (polls >= POLL_LIMIT) throw new Error(t('visualPrep.sources.slow', {file: item.file.name}));
      await wait(POLL_MS, signal);
      receipt = (await ingestionApi.receipt(receipt.ref.id, signal)).value;
    }
    tables.push(`${d.catalog}.${d.schema}.${d.table}`);
  }
  return tables;
}
