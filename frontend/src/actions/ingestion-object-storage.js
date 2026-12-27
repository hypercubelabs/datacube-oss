// "Object storage" source of Data Ingestion (Create or modify table): connections, browsing and choosing several files or a whole folder. The server reads
// every file straight from the bucket on the isolated execution machine and stores it itself: the browser only gets the start of the first file, for the
// preview of the columns, and then follows the progress of the read.
import {render} from '../shell/render.js';
import {objectStorage, objectStorageError, outcomeText, FILE_TYPE, MAX_FILES, formatOfName} from '../services/object-storage.js';
import {ingestionApi} from '../services/ingestion-api.js';
import {avroHead} from '../services/file-formats-preview.js';
import {phrase, t} from '../core/i18n.js';
import {ingestionState, prepareFiles} from './ingestion.js';

const blankForm = () => ({name: '', endpoint: '', region: 'us-east-1', bucket: '', accessKeyId: '', secretAccessKey: '', pathStyle: false});
const state = () => { const u = ingestionState(); return u.os ||= {status: 'idle', connections: [], connection: null, mode: 'pick', form: blankForm(), prefix: '', listing: null, error: null, busy: false, note: '', sel: null, schedule: '', batch: null}; };
let epoch = 0;
// When leaving or changing fonts, no selection, password typed or pending reading can be reused on the next upload.
export function cancelObjectStorage() { epoch++; clearTimeout(batchTimer); delete ingestionState().os; }
// Runs an operation on the isolated machine and returns it finished; a refusal of the bucket becomes a friendly sentence.
async function perform(start, note) {
  const o = state(); o.status = 'loading'; o.note = note; render();
  const op = await objectStorage.finish(await start());
  if (op.state !== 'succeeded') throw new Error(outcomeText(op));
  return op;
}
export async function loadObjectStorage() {
  const o = state(), version = ++epoch;
  o.status = 'loading'; o.note = phrase('Loading...'); o.error = null; render();
  try { const items = await objectStorage.list(); if (version !== epoch) return; o.connections = items; if (!items.length) o.mode = 'new'; }
  catch (error) { if (version !== epoch) return; o.error = objectStorageError(error); }
  o.status = 'idle'; render();
}
async function open(prefix, token) {
  const o = state(), version = ++epoch;
  o.error = null; if (!token) { o.prefix = prefix; o.listing = null; }
  try {
    const op = await perform(() => objectStorage.browse(o.connection, prefix, token), phrase('Reading the bucket on the isolated machine...'));
    if (version !== epoch) return;
    const next = op.listing;
    o.listing = token && o.listing ? {...next, folders: [...o.listing.folders, ...next.folders], files: [...o.listing.files, ...next.files]} : next;
  } catch (error) { if (version !== epoch) return; o.error = error.status ? objectStorageError(error) : error.message; }
  o.status = 'idle'; render();
}
export const IOSA = {
  ingestionOsNew() { const o = state(); o.mode = 'new'; o.error = null; o.form = blankForm(); render(); },
  ingestionOsCancelNew() { const o = state(); o.mode = 'pick'; o.error = null; render(); },
  async ingestionOsCreate() {
    const o = state(); if (o.busy) return;
    const version = ++epoch;
    o.busy = true; o.error = null; render();
    try {
      const connection = await objectStorage.create(o.form);
      if (version !== epoch) return;
      o.form = blankForm();
      o.connections = [connection, ...o.connections];
      await perform(() => objectStorage.test(connection), phrase('Testing the connection...'));
      if (version !== epoch) return;
      o.connection = connection; o.mode = 'pick'; o.busy = false;
      await open('');
      return;
    } catch (error) { if (version !== epoch) return; o.error = error.status ? objectStorageError(error) : error.message; }
    o.busy = false; o.status = 'idle'; render();
  },
  // Tests the connection chosen in the list (the same operation that runs when a connection is created).
  async ingestionOsTest() {
    const o = state(); if (!o.connection || o.testing) return;
    const connection = o.connection; o.testing = true; o.tested = null; render();
    try {
      const op = await objectStorage.finish(await objectStorage.test(connection));
      if (ingestionState().os !== o || o.connection !== connection) return;
      o.tested = op.state === 'succeeded' ? {ok: true, text: phrase('The connection works.')} : {ok: false, text: outcomeText(op)};
    } catch (error) { if (ingestionState().os !== o || o.connection !== connection) return; o.tested = {ok: false, text: error.status ? objectStorageError(error) : error.message}; }
    o.testing = false; render();
  },
  ingestionOsDir(el) { return open(el.dataset.prefix); },
  ingestionOsMore() { const o = state(); return open(o.prefix, o.listing?.nextToken); },
  // Selection: tick files in the listing (several files), or take the whole folder (everything under the prefix).
  ingestionOsToggle(el) {
    const o = state(), key = el.dataset.key, now = o.sel?.prefix === null && o.sel ? o.sel.keys : [];
    o.sel = {prefix: null, keys: now.includes(key) ? now.filter(k => k !== key) : [...now, key]};
    if (!o.sel.keys.length) o.sel = null;
    o.error = null; render();
  },
  ingestionOsAll() {
    const o = state(), keys = (o.listing?.files ?? []).filter(f => FILE_TYPE.test(f.name)).map(f => f.key);
    o.sel = keys.length ? {prefix: null, keys} : null; o.error = null; render();
  },
  ingestionOsFolder() { const o = state(); o.sel = {prefix: o.prefix, keys: []}; o.error = null; render(); },
  ingestionOsClearSel() { const o = state(); o.sel = null; o.error = null; render(); },
  async ingestionOsUse() {
    const o = state(), sel = o.sel; if (!sel) return;
    const candidates = sel.prefix === null ? sel.keys : (o.listing?.files ?? []).filter(f => FILE_TYPE.test(f.name)).map(f => f.key);
    if (!candidates.length) { o.error = t('ingestion.objectNoFiles'); render(); return; }
    if (sel.prefix === null && sel.keys.length > MAX_FILES) { o.error = phrase`Choose up to ${MAX_FILES} files at a time, or use the whole folder.`; render(); return; }
    // TSV is CSV with tabs: a .csv and a .tsv in one selection would need two separators, so they count as two types.
    const kinds = new Set(candidates.map(k => /\.(tsv|tab)$/i.test(k) ? 'tsv' : formatOfName(k)));
    if (kinds.size !== 1) { o.error = t('ingestion.objectOneType'); render(); return; }
    const key = candidates[0], name = key.split('/').pop(), version = ++epoch; o.error = null;
    try {
      if (formatOfName(name) === 'parquet') { const file = new File([], name); file.osManual = true; o.status = 'idle'; await prepareFiles([file], {manual: true}); return; }
      const op = await perform(() => objectStorage.fetch(o.connection, key, true), phrase('Reading the start of the first file...'));
      const blob = await objectStorage.content(op, name);
      if (version !== epoch) return;
      o.status = 'idle';
      // Only the start of the file came: line formats are cut at the last whole line, Avro at the last whole block, and XML keeps the records that
      // closed. A JSON array and an Excel workbook need the whole file, so their columns are declared by hand (the server reads the whole file).
      const format = formatOfName(name), lines = format === 'csv' || format === 'text' || (format === 'json' && !/\.json$/i.test(name));
      let file = blob, manual = false;
      if (op.fetched?.truncated) {
        if (lines) { const text = await blob.text(); file = new File([text.slice(0, Math.max(0, text.lastIndexOf('\n')))], name); }
        else if (format === 'avro') file = new File([avroHead(new Uint8Array(await blob.arrayBuffer()))], name);
        else manual = format !== 'xml';
      }
      await prepareFiles([file], {manual});
    } catch (error) { if (version !== epoch) return; o.status = 'idle'; o.error = error.status ? objectStorageError(error) : error.message; render(); }
  },
  ingestionOsSelectionClear() { const o = state(); o.sel = null; o.batch = null; render(); },
  async ingestionOsOpenTable() {
    const o = state(); if (!o.batch) return;
    try { const d = (await ingestionApi.connector(o.batch.connector.id)).destination; if (d?.table) location.hash = '#/catalog?table=' + encodeURIComponent(`${d.catalog}.${d.schema}.${d.table}`) + '&tab=Overview'; }
    catch (error) { o.error = error.message; render(); }
  },
};
let batchTimer, batchFailures = 0;
const active = () => typeof location !== 'undefined' && location.hash.startsWith('#/data-ingestion');
function watchBatch() {
  clearTimeout(batchTimer);
  const o = state(), b = o.batch;
  if (!b || ['done', 'refused', 'failed'].includes(b.state) || !active()) return;
  batchTimer = setTimeout(async () => {
    try { const next = await objectStorage.ingestion(b.ref.id); if (ingestionState().os !== o) return; batchFailures = 0; if (o.batch?.ref.id !== b.ref.id) return; o.batch = next; if (active()) render(); }
    catch (error) {
      if (ingestionState().os !== o || o.batch?.ref.id !== b.ref.id) return;
      if ([403,404].includes(error.status)) { o.batch=null; o.error=error.message; if(active())render(); return; }
      if (++batchFailures >= 8) { o.error=error.message; if(active())render(); return; }
    }
    watchBatch();
  }, 1200);
}
export async function loadObjectBatch(id,connectorId) {
  const o=state(),route=location.hash;
  const batch=await objectStorage.ingestion(id);
  if(ingestionState().os!==o||location.hash!==route)return;
  if(batch.connector.id!==connectorId)throw Error(t('ingestion.batchUnavailable'));
  o.batch=batch;o.error=null;batchFailures=0;
  watchBatch();
}
// Called by Create table when the files come from the bucket: the connector is already created; the server reads the files and the screen follows the progress.
export function hasObjectSelection() { const u = ingestionState(); return u.fileSource === 'object' && !!u.os?.connection && !!u.os?.sel; }
export async function startObjectIngestion(connector) {
  const o = state(), sel = o.sel;
  const body = sel.prefix !== null ? {connector: connector.ref.id, prefix: sel.prefix} : {connector: connector.ref.id, keys: sel.keys};
  const batch = await objectStorage.ingest(o.connection, body);
  if (ingestionState().os !== o) return batch;
  o.batch = batch; o.sel = null; batchFailures = 0;
  if (sel.prefix !== null && o.schedule) {
    try { await objectStorage.createSchedule({connection: o.connection.id, connector: connector.ref.id, prefix: sel.prefix, every: o.schedule}); o.scheduled = o.schedule; }
    catch (error) { o.error = phrase('The files are being read, but the schedule could not be saved: ') + (error.status ? objectStorageError(error) : error.message); }
  }
  watchBatch();
  return batch;
}
export const IOSI = {
  ingestionOsField(el) { const f = state().form; f[el.name] = el.type === 'checkbox' ? el.checked : el.value; },
  ingestionOsSchedule(el) { state().schedule = el.value; },
  async ingestionOsConnection(el) {
    epoch++;
    const o = state(); o.connection = o.connections.find(c => c.id === el.value) ?? null; o.testing = false; o.tested = null; o.listing = null; o.prefix = ''; o.error = null; o.sel = null;
    if (o.connection) await open(''); else render();
  },
};
