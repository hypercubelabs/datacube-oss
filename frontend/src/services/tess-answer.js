// What a Tess answer shows besides its text (Tess style): the tables it used (chips) and, when the question asked for numbers, the
// result of the query Tess wrote. Both are read through the person's own session: names come from the catalog the person can list and the
// rows from GET /v1/results/{run}; nothing here widens what the person can read.
import {phrase} from '../core/i18n.js';
import {catalogApi} from './catalog-api.js';
import {runsApi, FINAL_STATES} from './runs-api.js';
import {runFailureText} from '../real/run-errors.js';

const MAX_ROWS = 20, MAX_COLUMNS = 12, WAIT_MS = 45000;
let cache = {at: 0, map: null};
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Cancelled', 'AbortError')); }, {once: true});
});

// dataset id -> catalog.schema.table, for the tables the person can list (cached for a minute).
async function datasetNames(signal) {
  if (cache.map && Date.now() - cache.at < 60000) return cache.map;
  const map = new Map();
  for (const catalog of await catalogApi.listCatalogs({signal})) {
    for (const schema of await catalogApi.listSchemas(catalog.name, signal)) {
      for (const table of await catalogApi.listTables(catalog.name, schema.name, signal)) if (table.datasetId) map.set(table.datasetId, table.id);
    }
  }
  cache = {at: Date.now(), map};
  return map;
}

// The tables a response used, as chips: [{id, name}]. Without a name the chip shows a short id.
export async function sourceChips(sources, signal) {
  const datasets = (Array.isArray(sources) ? sources : []).filter(source => source?.kind === 'dataset' && source.resource?.id);
  if (!datasets.length) return [];
  let names = new Map();
  try { names = await datasetNames(signal); } catch (error) { if (error?.name === 'AbortError') throw error; }
  const seen = new Set();
  return datasets.filter(source => !seen.has(source.resource.id) && seen.add(source.resource.id)).map(source => ({id: source.resource.id, name: names.get(source.resource.id) || phrase`table ${source.resource.id.slice(0, 8)}`}));
}

const cell = value => value && typeof value === 'object' && 'type' in value && 'value' in value ? (value.type === 'null' ? null : value.value) : value;
// The result of the run Tess started: waits for it and reads the first rows. A failure returns {error} and never hides the answer.
export async function runTable(run, signal) {
  if (!run?.id) return null;
  try {
    let current = (await runsApi.get(run.id, signal)).run;
    const started = Date.now();
    while (!FINAL_STATES.includes(current.state)) {
      if (Date.now() - started > WAIT_MS) return {error: phrase('The query is still running. Open it in Runs to follow it.')};
      await wait(1000, signal);
      current = (await runsApi.get(run.id, signal)).run;
    }
    if (current.state !== 'succeeded') return {error: runFailureText(current, 'query')};
    const page = await runsApi.result(run.id);
    const columns = page.schema.columns.slice(0, MAX_COLUMNS).map(column => column.name);
    return {columns, rows: page.rows.slice(0, MAX_ROWS).map(row => row.slice(0, MAX_COLUMNS).map(cell)), more: page.rows.length > MAX_ROWS || Boolean(page.page?.nextCursor), runId: run.id};
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return {error: phrase('The result could not be read.')};
  }
}

// Both extras of one response, ready for a message: {sources, table?, resultError?}. Never throws except on cancel.
export async function answerExtras(response, signal) {
  const [sources, result] = await Promise.all([sourceChips(response.sources, signal), runTable(response.run, signal)]);
  return {sources, ...(result && !result.error ? {table: result} : {}), ...(result?.error ? {resultError: result.error} : {})};
}
