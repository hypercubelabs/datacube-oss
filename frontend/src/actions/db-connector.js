// PostgreSQL and MySQL ingestion wizard: nothing is simulated. The connection, its test, the discovered schemas and tables, and every
// ingestion are the server's; the screen asks, waits for the operation and shows what the server confirmed.
import {phrase} from '../core/i18n.js';
import {odataConnections} from '../services/odata-connections.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {catalogApi} from '../services/catalog-api.js';
import {databaseConnections as api, databaseDrivers, DRIVERS, operationEnded, connectorUnavailable, connectorError, ingestionBody, suggestedName, watermarkColumns} from '../services/database-connections.js';

const apiFor=u=>u.driver==='odata'?odataConnections:api;
let epoch = 0;
const active = () => S.ui.route === 'data-ingestion' && S.ui.ingestion?.view === 'database';
export const dbState = () => S.ui.dbc ||= {status: 'loading', step: 1};
const paint = () => { if (active()) render(); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const mine = u => (u.connections || []).filter(c => c.driver === u.driver);

export async function loadDbConnector(driver) {
  const version = ++epoch;
  const u = S.ui.dbc = {driver, status: 'loading', step: 1, connections: [], connection: null, test: {}, schemas: [], schema: '', tables: [], tablesStatus: 'idle', picked: {}, plan: {}, catalogs: [], destSchemas: [], dest: {catalog: '', schema: ''}, every: '', schedules: [], runs: [], error: null, dialog: null};
  paint();
  try {
    u.connections = (await apiFor(u).list()).filter(c => c.driver === driver); u.schedules = (await apiFor(u).schedules()).items; u.status = 'ready';
    // Vendor driver (Teradata): the card is unavailable, with the reason, until the administrator installs the driver. If the status cannot be read the server still refuses with the reason.
    if (DRIVERS[driver]?.vendor) u.driverStatus = (await databaseDrivers.list().catch(() => [])).find(item => item.driver === driver) ?? null;
  }
  catch (error) { if (version !== epoch) return; if (connectorUnavailable(error)) u.status = 'unavailable'; else Object.assign(u, {status: 'error', error: connectorError(error)}); }
  if (version === epoch) paint();
}
export const cancelDbConnector = () => { epoch++; };

async function follow(id, onChange) {
  const version = epoch, u=dbState();
  for (let n = 0; n < 120; n++) {
    const op = await apiFor(u).operation(id);
    if (version !== epoch) return op;
    onChange(op); paint();
    if (operationEnded(op)) return op;
    await wait(1500);
  }
  throw new Error(phrase('The operation is still running. Check again in a moment.'));
}
async function loadTables(u) {
  u.tablesStatus = 'loading'; u.tables = []; u.picked = {}; paint();
  try { u.tables = u.schema ? await apiFor(u).tables(u.connection.id, u.schema) : []; u.tablesStatus = 'ready'; u.error = null; }
  catch (error) { u.tablesStatus = 'error'; u.error = connectorError(error); }
  paint();
}
async function loadDestinations(u) {
  try { if (!u.catalogs.length) u.catalogs = (await catalogApi.listCatalogs()).map(c => c.name); if (!u.dest.catalog) u.dest.catalog = u.catalogs.includes('workspace') ? 'workspace' : u.catalogs[0] ?? ''; u.destSchemas = u.dest.catalog ? (await catalogApi.listSchemas(u.dest.catalog)).map(s => s.name) : []; if (!u.destSchemas.includes(u.dest.schema)) u.dest.schema = u.destSchemas.includes('default') ? 'default' : u.destSchemas[0] ?? ''; }
  catch (error) { u.error = connectorError(error); }
  paint();
}
const chosen = u => u.tables.filter(t => u.picked[t.name]);
const guard = fn => (...args) => { const u = dbState(); try { const value = fn(u, ...args); value?.catch?.(error => { u.error = connectorError(error); u.busy = false; paint(); }); return value; } catch (error) { u.error = error.message; paint(); } };

export const DBC = {
  dbcRetry: () => loadDbConnector(dbState().driver),
  dbcBack: guard(u => { u.error = null; u.step = Math.max(1, u.step - 1); paint(); }),
  // It returns to a stage already made by the lateral list; after the ingestion began, the steps are fixed.
  dbcGoto: guard((u, el) => { const n = Number(el.dataset.step); if (u.runs.length || !Number.isInteger(n) || n < 1 || n >= u.step) return; u.error = null; u.step = n; paint(); }),
  dbcNext: guard(async u => {
    u.error = null;
    if (u.step === 1) { if (u.test.state !== 'succeeded') return; u.step = 2; if (!u.schemas.length) u.schemas = await apiFor(u).schemas(u.connection.id); if (!u.schema) { u.schema = u.schemas.includes('public') ? 'public' : u.schemas[0] ?? ''; await loadTables(u); } paint(); return; }
    if (u.step === 2) { if (!chosen(u).length) return; u.step = 3; paint(); await loadDestinations(u); return; }
    if (u.step === 3) {
      for (const table of chosen(u)) { const plan = u.plan[table.name]; ingestionBody({schema: u.schema, table: table.name, target: {catalog: u.dest.catalog, schema: u.dest.schema, table: plan.target}, mode: plan.mode, watermarkColumn: plan.watermark}); }
      const names = chosen(u).map(t => u.plan[t.name].target); if (new Set(names).size !== names.length) throw new Error(phrase('Two tables have the same destination name.'));
      u.step = 4; paint();
    }
  }),
  dbcNewConnection: guard(u => { u.dialog = {busy: false, error: null, fields: {name: '', host: '', port: String(DRIVERS[u.driver].port), database: '', endpoint: '', username: '', password: '', account: '', warehouse: '', role: '', auth: u.driver === 'snowflake' ? 'key_pair' : u.driver === 'bigquery' ? 'service_account_json' : 'password'}}; paint(); focus('[name="name"]'); }),
  dbcEditConnection: guard(u => {
    const c = u.connection; if (!c) return;
    u.dialog = {busy: false, error: null, edit: c.id, fields: {name: c.name, host: c.host, port: String(c.port), database: c.database, endpoint: '', username: c.username, password: '', account: '', warehouse: '', role: '', auth: 'password'}}; paint(); focus('[name="name"]');
  }),
  dbcCloseDialog: guard(u => { if (u.dialog?.busy) return; u.dialog = null; paint(); }),
  dbcTest: guard(async u => {
    if (!u.connection) return;
    u.test = {state: 'queued'}; u.error = null; paint();
    const fresh = await apiFor(u).get(u.connection.id); u.connection = fresh;
    const started = await apiFor(u).test(fresh.id, fresh.etag);
    const op = await follow(started.ref.id, o => { u.test = {state: o.state, failureCode: o.failureCode}; });
    u.test = {state: op.state, failureCode: op.failureCode};
    if (op.state === 'succeeded') { u.schemas = []; u.schema = ''; u.tables = []; }
    paint();
  }),
  dbcRun: guard(async u => {
    if (u.runs.length) return; const list = chosen(u); u.error = null;
    u.runs = list.map(t => ({table: t.name, op: null, error: null})); paint();
    await Promise.all(list.map(async (t, index) => {
      const run = u.runs[index], plan = u.plan[t.name];
      try {
        const fresh = await apiFor(u).get(u.connection.id);
        const fields = {schema: u.schema, table: t.name, target: {catalog: u.dest.catalog, schema: u.dest.schema, table: plan.target}, mode: plan.mode, watermarkColumn: plan.watermark};
        let started;
        if(u.every){run.schedule=await apiFor(u).schedule(fresh,fields,u.every);u.schedules.push(run.schedule);started=await apiFor(u).operation(run.schedule.lastIngestion.id);}
        else started=await apiFor(u).ingest(u.connection.id,fields,fresh.etag);
        run.op = started; paint();
        run.op = await follow(started.ref.id, o => { run.op = o; });
      } catch (error) { run.error = connectorError(error); }
      paint();
    }));
    if (u.runs.every(r => r.op?.state === 'succeeded')) toast(phrase('Ingestion completed'));
  }),
  dbcScheduleState: guard(async(u,el)=>{
    if(u.scheduleBusy||!['pause','resume'].includes(el.dataset.action))return;
    u.scheduleBusy=true;paint();
    try {const current=await apiFor(u).getSchedule(el.dataset.id),next=await apiFor(u).setSchedule(current,el.dataset.action);u.schedules=u.schedules.map(s=>s.ref.id===next.ref.id?next:s);}
    finally {u.scheduleBusy=false;paint();}
  }),
};
export const DBCI = {
  dbcSchedule: guard((u,el)=>{if(['','15m','hourly','daily','weekly'].includes(el.value))u.every=el.value;}),
  dbcConnection: guard(async (u, el) => {
    const found = mine(u).find(c => c.id === el.value); u.test = {}; u.schemas = []; u.schema = ''; u.tables = []; u.picked = {}; u.plan = {}; u.error = null;
    u.connection = found ? await apiFor(u).get(found.id) : null; paint();
  }),
  // Door only accepts digits (up to 5): typed or pasted letter goes away on time.
  dbcDialogField(el) { const u = dbState(); if (!u.dialog) return; if (el.name === 'port') { const digits = el.value.replace(/\D/g, '').slice(0, 5); if (digits !== el.value) el.value = digits; } u.dialog.fields[el.name] = el.value; },
  // Switching Snowflake credentials type redesigns the field (hidden password ↔ private key in text) and discards what was typed before.
  dbcAuthField(el) { const u = dbState(); if (u.dialog) { u.dialog.fields.auth = el.value; u.dialog.fields.password = ''; paint(); } },
  dbcSchema: guard((u, el) => { u.schema = el.value; return loadTables(u); }),
  dbcPick: guard((u, el) => {
    const name = el.dataset.table, on = el.checked; u.picked[name] = on;
    if (on && !u.plan[name]) u.plan[name] = {target: suggestedName(name), mode: 'full', watermark: ''};
    paint();
  }),
  dbcPickAll: guard((u, el) => {
    for (const table of u.tables) { u.picked[table.name] = el.checked; if (el.checked && !u.plan[table.name]) u.plan[table.name] = {target: suggestedName(table.name), mode: 'full', watermark: ''}; }
    paint();
  }),
  dbcDest: guard(async (u, el) => { u.dest[el.name] = el.value; if (el.name === 'catalog') { u.dest.schema = ''; await loadDestinations(u); } }),
  dbcTarget: guard((u, el) => { u.plan[el.dataset.table].target = el.value; }),
  dbcMode: guard((u, el) => { const plan = u.plan[el.dataset.table], table = u.tables.find(t => t.name === el.dataset.table); plan.mode = el.value; plan.watermark = el.value === 'incremental' ? watermarkColumns(table)[0]?.name ?? '' : ''; paint(); }),
  dbcWatermark: guard((u, el) => { u.plan[el.dataset.table].watermark = el.value; }),
};
export const DBCS = {
  async dbcCreate() {
    const u = dbState(), d = u.dialog; if (!d || d.busy) return;
    d.busy = true; d.error = null; paint();
    try {
      const f = d.fields;
      if (d.edit) {
        // Edit: same dialog; a blank password keeps the saved one. Saving clears the previous test result, so Test connection is ready again.
        const saved = await apiFor(u).update(u.connections.find(c => c.id === d.edit) ?? u.connection, {name: f.name, host: f.host, port: f.port, database: f.database, username: f.username, password: f.password});
        f.password = '';
        u.connections = u.connections.map(c => c.id === saved.id ? saved : c); u.connection = saved; u.test = {}; u.dialog = null; toast(phrase('Connection saved')); paint();
        return;
      }
      const created = await apiFor(u).create({name: f.name, driver: u.driver, host: f.host, port: f.port, database: f.database, endpoint: f.endpoint, username: f.username, password: f.password, account: f.account, warehouse: f.warehouse, role: f.role, auth: f.auth});
      f.password = '';
      u.connections = [...u.connections.filter(c => c.id !== created.id), created]; u.connection = created; u.test = {}; u.dialog = null; toast(phrase('Connection created')); paint();
    } catch (error) { d.busy = false; d.error = error.message && !error.status ? error.message : connectorError(error); paint(); }
  },
};
