// Ingestion through the real API. Bytes, validation, dedupe and publication belong to the server;
// this module only builds requests and checks response shapes. No local copy of any business state.
import {request, mutate, pagePath, segment} from '../real/api.js';
import {parseFiles} from './ingestion-files.js';
import {readWorkbook} from './xlsx-preview.js';
import {FORMAT_READERS} from './file-formats-preview.js';
import {destinationFields, TABLE_NAME} from './catalog-api.js';
import {phrase, t, formatNumber} from '../core/i18n.js';

// File limit on screen: the same as the worker that validates and loads (16 MiB input; platform/ingestion/src/model.ts). The file goes to the server in parts of
// 512 KiB (the gateway refuses body above 1 MiB), like the regions of the map; the server mounts, checks the SHA-256 and does the usual upload.
export const UPLOAD_LIMIT_BYTES = 16 * 1024 * 1024;
export const UPLOAD_CHUNK_BYTES = 524288;
// Lines per file: the same server limit (platform/ingestion/src/model.ts, maxRows). In one line formats per record the screen counts before sending (DAT-334).
export const UPLOAD_LIMIT_ROWS = 100000;
export const uploadRowsText = () => formatNumber(UPLOAD_LIMIT_ROWS);
/** Data lines from a CSV, text or JSON Lines, counted as the server (blank line does not count; the CSV header does not count). Null when only the server can count. */
export async function countRows(file, format) {
  if (!['csv', 'text', 'json'].includes(format)) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const start = bytes[0] === 0xef && bytes[1] === 0xbb ? 3 : 0;
  let rows = 0, filled = false, first = 0;
  for (let i = start; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === 10) { if (filled) rows++; filled = false; }
    else if (byte > 32) { filled = true; first ||= byte; }
  }
  if (filled) rows++;
  if (format === 'json' && first === 91) return null;
  return format === 'csv' ? Math.max(0, rows - 1) : rows;
}
export async function refuseTooManyRows(file, format) {
  const rows = await countRows(file, format);
  if (rows > UPLOAD_LIMIT_ROWS) throw new Error(t('ingestion.tooManyRows', {rows: formatNumber(rows), limit: uploadRowsText()}));
}
export const UPLOAD_LIMIT_TEXT = `${UPLOAD_LIMIT_BYTES / 1048576} MB`;
// Previa: only the beginning of the file (up to 1 MiB and 1000 lines, cut at the end of a line) proposes names and types of columns; the server validates all rows.
const PREVIEW_HEAD_BYTES = 1048576, PREVIEW_HEAD_ROWS = 1000;
async function previewHead(file) {
  const bytes = new Uint8Array(await file.slice(0, PREVIEW_HEAD_BYTES).arrayBuffer()), cut = file.size > bytes.length;
  // JSON array: closed after the PREVIEW_HEAD_ROWS number object or the last integer object of the beginning (the array lines are flat objects).
  const array = /^\s*\[/.test(new TextDecoder().decode(bytes.subarray(0, 64))), stop = array ? 125 : 10;
  // CSV and JSON Lines: up to PREVIEW_HEAD_ROWS lines after header, always ending at the end of a line.
  let end = cut ? bytes.lastIndexOf(stop) + 1 : bytes.length;
  for (let i = 0, seen = 0; i < end; i++) if (bytes[i] === stop && ++seen === PREVIEW_HEAD_ROWS + (array ? 0 : 1)) { end = i + 1; break; }
  if (end === file.size) return file;
  return new File(array ? [bytes.subarray(0, end), new Uint8Array([93])] : [bytes.subarray(0, end)], file.name);
}
const CELL_FORMATS = new Set(['xlsx', 'text', 'xml', 'avro']);
// Contract column name (LogicalColumn): letter or digit at the beginning, then letters, digits and _ . : - (up to 128).
const COLUMN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const columnName = (header, index) => COLUMN_NAME.test(header) ? header : String(header).replace(/[^A-Za-z0-9_.:-]+/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 128) || `column_${index + 1}`;
// Create or modify table formats, the same as the reference (CSV, TSV, JSON, Avro, Parquet, text, XML and Excel): extension -> connector format.
export const FILE_FORMATS = Object.freeze({csv: 'csv', tsv: 'csv', tab: 'csv', json: 'json', jsonl: 'json', ndjson: 'json', parquet: 'parquet', xlsx: 'xlsx', xlsm: 'xlsx', txt: 'text', xml: 'xml', avro: 'avro'});
export const OTHER_FORMATS = new Set(['text', 'xml', 'avro']);
export const FORMAT_NAMES = Object.freeze({csv: 'CSV', json: 'JSON', parquet: 'Parquet', xlsx: phrase('Excel'), text: phrase('Text'), xml: 'XML', avro: 'Avro'});
// The `accept` of the reference file selector (.xls enters and receives the message to save as .xlsx); .ndjson remains accepted as JSON Lines.
export const FILE_ACCEPT = '.csv,.tsv,.tab,.json,.jsonl,.ndjson,.avro,.parquet,.txt,.xml,.xlsx,.xls,.xlsm,text/csv,application/csv,text/x-csv,application/x-csv,text/comma-separated-values,text/x-comma-separated-values,text/tab-separated-values,application/json,text/plain,application/xml,text/xml,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel';
const hex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
export const API_TYPES = Object.freeze(['string', 'integer', 'decimal', 'date', 'boolean']);
export const CLASSIFICATIONS = Object.freeze([['internal', phrase('Internal')], ['restricted', phrase('Restricted')], ['public', phrase('Public')]]);
export const DRIFT_POLICIES = Object.freeze([['reject', phrase('Reject changes')], ['nullable_addition', phrase('Allow nullable additions')], ['new_version', phrase('Allow a new version')]]);

const page = (value, what) => {
  if (!value || !Array.isArray(value.items)) throw new Error(phrase`The server returned an incompatible ${what} page.`);
  return {items: value.items, nextCursor: typeof value.nextCursor === 'string' ? value.nextCursor : null};
};
// Scale comes from the digits written in the file (125.50 has scale 2), never from converted numbers.
export const textScale = (rows, name) => {
  let scale = 0;
  for (const row of rows) { const text = String(row[name] ?? ''); const at = text.indexOf('.'); if (at >= 0) scale = Math.max(scale, text.length - at - 1); }
  return Math.min(scale, 18);
};
const toApiType = (type, name, rows) => {
  if (type === 'BIGINT') return {type: 'integer'};
  if (type === 'DOUBLE') {
    return {type: 'decimal', precision: 18, scale: textScale(rows, name)};
  }
  if (type === 'DATE') return {type: 'date'};
  if (type === 'BOOLEAN') return {type: 'boolean'};
  return {type: 'string'};
};

export const ingestionApi = {
  async connector(id) { return (await request(`/v1/connectors/${segment(id)}`)).body; },
  async connectors(cursor,{archived=false}={}) { return page((await request(pagePath('/v1/connectors', cursor, 50)+(archived?'&archived=true':''))).body, 'connector'); },
  async start(connector) { return (await mutate(`/v1/connectors/${segment(connector.ref.id)}/start`, {}, {etag:`"${connector.ref.version}"`})).body; },
  async restartObjects(connector) {
    return (await mutate(`/v1/connectors/${segment(connector.ref.id)}/start-objects`, {}, {etag:`"${connector.ref.version}"`})).body ?? null;
  },
  async lifecycle(connector,archived){return (await mutate(`/v1/connectors/${segment(connector.ref.id)}/lifecycle`,{archived},{etag:`"${connector.ref.version}"`})).body;},
  async receipts(cursor) { return page((await request(pagePath('/v1/ingestions', cursor, 20))).body, 'upload'); },
  async receipt(id, signal) { const found = await request(`/v1/ingestions/${segment(id)}`, {signal}); return {value: found.body, etag: found.etag}; },
  // Reads a local CSV only to propose column names and types; the server validates every row again.
  async preview(file, options, signal) {
    const parsed = await parseFiles([await previewHead(file)], {header: true, delimiter: options.delimiter || ',', inferTypes: options.inferTypes !== false, multiline: false, mergeSchema: false}, signal);
    // Scale and preview come from the file text, not from converted numbers (125.50 stays 125.50).
    // The proposed name follows the contract (LogicalColumn); the file header goes in `source` (XML has _attribute and _VALUE, CSV may have space).
    const rows = parsed.rawRows, columns = parsed.columns.map((column, index) => ({name: columnName(column.name, index), source: column.name, type: column.type, ...toApiType(column.type, column.name, rows), key: false}));
    return {files: parsed.files, totalRows: parsed.totalRows, rows: rows.slice(0, 50).map(row => Object.fromEntries(columns.map(c => [c.name, row[c.source] ?? null]))), columns};
  },
  // Excel (.xlsx): the chosen tab (or the first one) turns CSV text into the browser only for the previous one; the server reads the spreadsheet again, whole, in the sandbox.
  async previewWorkbook(file, sheet, options, signal) {
    const book = await readWorkbook(file, {sheet, maxRows: PREVIEW_HEAD_ROWS});
    signal?.throwIfAborted();
    if (!book.csv) return {sheets: book.sheets, sheet: book.sheet, empty: true};
    const preview = await this.preview(new File([book.csv], 'sheet.csv'), {...options, delimiter: ','}, signal);
    return {...preview, sheets: book.sheets, sheet: book.sheet};
  },
  // Text, XML and Avro (DAT-248): the beginning of the file turns CSV text into the browser only for the preview, such as Excel; the server reads the entire file again
  // in the sandbox. Avro with codec that the browser does not open (bzip2, xz, zstandard) brings only columns and types of scheme.
  async previewFormat(file, format, options, signal) {
    const table = await FORMAT_READERS[format](file, {maxRows: PREVIEW_HEAD_ROWS});
    signal?.throwIfAborted();
    const preview = await this.preview(new File([table.csv], 'preview.csv'), {...options, delimiter: ','}, signal);
    if (table.rows || !table.columns) return preview;
    return {...preview, schemaOnly: true, columns: table.columns.map((column, index) => ({...column, name: columnName(column.name, index), source: column.name, key: false}))};
  },
  connectorSpec({name, classification, drift, format, delimiter, decimal, columns, catalog, schema, mode = 'create', sheet = null}) {
    const keys = columns.filter(column => column.key).map(column => column.name.trim());
    if (!name.trim()) throw new Error(phrase('Enter a table name.'));
    if (!columns.length) throw new Error(phrase('Declare at least one column.'));
    if (!catalog || !schema) throw new Error(phrase('Choose a catalog and a schema.'));
    if (!TABLE_NAME.test(name.trim())) throw new Error(phrase('Table names use lowercase letters, digits and underscores (up to 63 characters).'));
    return {
      name: name.trim(), ...destinationFields({catalog, schema, table: name.trim(), mode}), adapter: 'file', classification, ...(keys.length ? {dedupeKeys: keys} : {}), schemaDrift: drift,
      // Excel, text, XML and Avro: the cell already comes with decimal point and AAAA-MM-DD date; CSV separators stay in the patterns (the server refuses others)
      // and the Excel tab goes together. CSV and JSON take the selected separator and decimal (TSV is the CSV with tab).
      file: {format, encoding: 'utf-8', separator: CELL_FORMATS.has(format) ? ',' : delimiter, decimalSeparator: CELL_FORMATS.has(format) ? '.' : decimal, thousandsSeparator: '', dateFormat: 'yyyy-mm-dd', multilineFields: false, ...(format === 'xlsx' && sheet ? {sheet} : {}),
        // Column renamed in the previous (or with contract-adjusted name) continues reading the original file header (`source`).
        columns: columns.map(column => ({column: {name: column.name.trim(), type: column.type, nullable: !column.key && !column.required, ...(column.type === 'decimal' ? {precision: Number(column.precision), scale: Number(column.scale)} : {})}, ...(column.source && column.source !== column.name.trim() ? {source: column.source} : {})}))},
    };
  },
  async createConnector(spec, {fresh = false} = {}) { return (await mutate('/v1/connectors', spec, {fresh})).body; },
  // Open the upload session, send 512 KiB parts in order using the previous revision and complete the upload. After a disconnect or ordering or revision conflict
  // (409), read the session again and resume at the server offset. Returns the receipt of the shipment, like the shipping at once.
  async upload(connector, file, onProgress = () => {}) {
    if (!connector?.ref?.id) throw new Error(phrase('Choose a table before uploading.'));
    if (file.size > UPLOAD_LIMIT_BYTES) throw new Error(t('ingestion.fileTooLarge', {limit: UPLOAD_LIMIT_TEXT}));
    if (!file.size) throw new Error(t('ingestion.fileEmpty'));
    if (!connector.file?.multilineFields) await refuseTooManyRows(file, connector.file?.format);
    const sha256 = hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
    let session = (await mutate('/v1/ingestion-uploads', {connector: connector.ref.id, name: file.name, size: file.size, sha256}, {fingerprint: sha256})).body;
    const path = `/v1/ingestion-uploads/${segment(session.ref.id)}`;
    onProgress(session.receivedBytes, file.size);
    for (let failures = 0; session.receivedBytes < file.size;) {
      const offset = session.receivedBytes;
      try {
        session = (await request(`${path}/chunks/${offset}`, {method: 'PUT', body: file.slice(offset, offset + UPLOAD_CHUNK_BYTES), etag: `"${session.revision}"`, timeout: 120000})).body;
        failures = 0;
      } catch (error) {
        if (++failures > 3 || (error.status && ![409, 503].includes(error.status))) throw error;
        session = (await request(path)).body;
        if (session.state !== 'open') throw new Error(t('ingestion.uploadInterrupted'));
      }
      onProgress(session.receivedBytes, file.size);
    }
    const result = await mutate(`${path}/complete`, undefined, {etag: `"${session.revision}"`, fingerprint: sha256});
    return {value: result.body, etag: result.etag};
  },
  async decide(receipt, etag, decision) {
    if (!etag) throw new Error(phrase('Refresh the upload to obtain its revision.'));
    const result = await mutate(`/v1/ingestions/${segment(receipt.ref.id)}/drift-decision`, {decision}, {etag});
    return {value: result.body, etag: result.etag};
  },
};
