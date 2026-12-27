// ETL pipelines through the real API (contract: DeclarativePipelineRequest, DeclarativePipeline, DeclarativeUpdateRequest,
// DeclarativeUpdate, DeclarativeEvent, DeclarativeGraph). A pipeline is a set of SQL or Python sources; each source materializes a table.
// The server runs updates; this file only builds bodies, reads pages and follows an update until it ends.
import {phrase} from '../core/i18n.js';
import {request, change, pagePath, segment} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';

export const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
export const COLUMN_TYPES = ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp', 'binary'];
export const RUNTIME_ID = 'python-3.12';
// The profile of the compact Python compute pool (platform/runs, compactPoolBudget): 2 minutes, 256 MiB and up to 16 MiB of output, the same
// ceiling as a file upload. inputBytes only bounds the run parameters; input tables are read by the platform, not sent as parameters.
export const DEFAULT_BUDGET = Object.freeze({cpuMillis: 60000, memoryBytes: 268435456, timeoutSeconds: 120, inputBytes: 1048576, outputBytes: 16777216, egressHosts: [], maxCalls: 0});
const FINAL = ['completed', 'failed', 'canceled'];
export const updateEnded = update => FINAL.includes(update?.state);

export const runtimeRef = (who = sessionInfo.get()) => ({tenantId: who.tenantId, workspaceId: who.workspaceId, kind: 'runtime', id: RUNTIME_ID, version: '1'});

// SQL without comments and string literals, so a FROM inside them is not read as a table.
const bareSql = sql => String(sql).replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''");
// Names of the WITH ... AS (...) blocks: they are not tables.
const cteNames = sql => new Set([...bareSql(sql).matchAll(/(?:\bwith\b(?:\s+recursive\b)?|,)\s*([A-Za-z_]\w*)\s+as\s*\(/gi)].map(match => match[1].toLowerCase()));
// Table names after FROM and JOIN, as written: `t`, `schema.t` or `catalog.schema.t`.
export const tableRefs = sql => {
  const ctes = cteNames(sql);
  return [...new Set([...bareSql(sql).matchAll(/\b(?:from|join)\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,2})/gi)].map(match => match[1]).filter(ref => ref.includes('.') || !ctes.has(ref.toLowerCase())))];
};
// Full name of a reference: one part is in the pipeline's catalog and schema, two parts in its catalog (as the server reads it).
export const qualifiedName = (ref, catalog, schema) => { const parts = ref.split('.'); return (parts.length === 3 ? parts : parts.length === 2 ? [catalog, ...parts] : [catalog, schema, ...parts]).join('.'); };
// The file of this pipeline that a reference names, by short or full name (null when it is another table).
export const ownFile = (ref, names, catalog, schema) => { const full = qualifiedName(ref, catalog, schema).toLowerCase(); return names.find(name => `${catalog}.${schema}.${name}`.toLowerCase() === full) ?? null; };
// Python file (JOB-19), as in Data Flows Declarative Pipelines: the tables it reads are the literal names in dp.read("...") (or dlt.read).
export const pythonRefs = code => [...new Set([...String(code).replace(/#[^\n]*/g, ' ').matchAll(/\b(?:dp|dlt)\s*\.\s*read\s*\(\s*(?:name\s*=\s*)?(['"])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,2})\1\s*\)/g)].map(match => match[2]))];
export const isPython = source => source?.language === 'python';
// Name of the file as the editor shows it: the table name with the extension of its language.
export const fileOf = source => `${source.name}.${isPython(source) ? 'py' : 'sql'}`;
// Tables a file reads, by short or full name, in its language.
export const sourceRefs = source => isPython(source) ? pythonRefs(source.sql) : tableRefs(source.sql);
// The code a new file starts with: one SELECT, or one @dp.table function that returns its rows.
export const fileTemplate = (name, language) => language === 'python' ? `from pyspark import pipelines as dp\n\n\n@dp.table\ndef ${name}():\n    return [{"example": 1}]\n` : 'SELECT 1 AS example';
// Files of the same pipeline that a file reads.
export const dependsOn = (sql, names, self, catalog = 'workspace', schema = 'default', language = 'sql') => [...new Set((language === 'python' ? pythonRefs(sql) : tableRefs(sql)).map(ref => ownFile(ref, names, catalog, schema)).filter(name => name && name !== self))];
// Column names of the outermost SELECT list: "expr AS alias", or the bare column name. Types are chosen by the person.
// Items of the outermost SELECT list: a star (`*`, `t.*`) or an output column; a column that copies another (`x`, `t.x`, `x AS y`) keeps its name.
export function selectItems(sql) {
  const match = /\bselect\b(?:\s+distinct\b)?([\s\S]*?)(?:\bfrom\b|;|$)/i.exec(bareSql(sql));
  if (!match) return [];
  const parts = []; let depth = 0, current = '';
  for (const ch of match[1]) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(current); current = ''; } else current += ch; }
  parts.push(current);
  const items = [];
  for (const part of parts.map(p => p.trim()).filter(Boolean)) {
    const star = /^(?:([A-Za-z_]\w*)\.)?\*$/.exec(part);
    if (star) { items.push({star: true, table: star[1] ? star[1].toLowerCase() : null}); continue; }
    const alias = /^([\s\S]*?)\s+as\s+"?([A-Za-z_]\w*)"?\s*$/i.exec(part);
    const copied = /^(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)$/.exec(alias ? alias[1].trim() : part);
    if (alias) items.push({name: alias[2], column: copied?.[1] ?? null});
    else if (copied) items.push({name: copied[1], column: copied[1]});
  }
  return items;
}
export function columnsFromSql(sql) {
  const names = [];
  for (const item of selectItems(sql)) if (item.name && !names.includes(item.name)) names.push(item.name);
  return names.map(name => ({name, type: 'string', nullable: true}));
}
const withType = (name, from) => ({name, type: from.type, nullable: true, ...(from.type === 'decimal' ? {precision: from.precision, scale: from.scale} : {})});
// Output columns of a file, with types: a column copied from a table it reads takes that column's type, `*` expands to the table's columns,
// anything else keeps the type already written (or string). `tables` are [{names: [lowercase names the SQL uses], columns: LogicalColumn[]}].
export function detectColumns(sql, tables = [], previous = []) {
  const out = [], add = column => { if (!out.some(c => c.name === column.name)) out.push(column); };
  for (const item of selectItems(sql)) {
    if (item.star) { for (const table of item.table ? tables.filter(t => t.names.includes(item.table)) : tables) for (const column of table.columns) add(withType(column.name, column)); continue; }
    const matches = item.column ? tables.flatMap(t => t.columns.filter(c => c.name.toLowerCase() === item.column.toLowerCase())) : [];
    const kept = previous.find(c => c.name === item.name);
    add(matches.length && matches.every(c => typeText(c) === typeText(matches[0])) ? withType(item.name, matches[0]) : kept ? withType(item.name, kept) : {name: item.name, type: 'string', nullable: true});
  }
  return out;
}
export const typeText = column => column.type === 'decimal' ? `decimal(${column.precision ?? ''},${column.scale ?? ''})` : column.type;
export const TYPE_HINT = COLUMN_TYPES.map(type => type === 'decimal' ? 'decimal(p,s)' : type).join(', ');
export const columnsText = columns => columns.map(c => `${c.name} ${typeText(c)}`).join(', ');
// "name type" pairs separated by commas; decimal takes precision and scale: "peso_kg decimal(18,1)".
export function columnsFromText(text) {
  const parts = []; let depth = 0, current = '';
  for (const ch of String(text)) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(current); current = ''; } else current += ch; }
  parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean).map(part => {
    const match = /^(\S+)(?:\s+([A-Za-z]+)\s*(?:\(\s*(\d+)\s*,\s*(\d+)\s*\))?)?\s*$/.exec(part);
    if (!match) return {name: part.split(/\s+/)[0], type: part.split(/\s+/).slice(1).join(' ').toLowerCase(), nullable: true};
    const type = (match[2] ?? 'string').toLowerCase();
    return {name: match[1], type, nullable: true, ...(match[3] !== undefined ? {precision: Number(match[3]), scale: Number(match[4])} : {})};
  });
}
const logicalColumn = column => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(column.name ?? '')) throw new Error(phrase`"${column.name ?? ''}" is not a valid column name.`);
  if (!COLUMN_TYPES.includes(column.type)) throw new Error(phrase`Column ${column.name}: choose one of ${TYPE_HINT}.`);
  if (column.type === 'decimal' && !(Number.isInteger(column.precision) && Number.isInteger(column.scale) && column.precision >= 1 && column.precision <= 18 && column.scale >= 0 && column.scale <= column.precision)) throw new Error(phrase`Column ${column.name}: write decimal(p,s) with p from 1 to 18 and s from 0 to p, for example decimal(18,2).`);
  return {name: column.name, type: column.type, nullable: column.nullable !== false, ...(column.type === 'timestamp' ? {timezone: 'UTC'} : {}), ...(column.type === 'decimal' ? {precision: column.precision, scale: column.scale} : {})};
};
export function sourceBody(source, names, inputs = [], catalog = 'workspace', schema = 'default') {
  if (!NAME.test(source.name ?? '')) throw new Error(phrase('Name every file with letters, numbers and underscores (it becomes the table name).'));
  const code = String(source.sql ?? '').trim();
  const outputSchema = () => ({columns: source.columns.map(logicalColumn), schemaVersion: '1'});
  if (isPython(source)) {
    if (!code) throw new Error(phrase`File ${source.name}.py has no code. Define the table with @dp.table on a function that returns its rows.`);
    if (!source.columns?.length) throw new Error(phrase`File ${source.name}.py needs its output columns: write the columns the function returns.`);
    return {name: source.name, language: 'python', python: code, dependsOn: dependsOn(code, names, source.name, catalog, schema, 'python'), inputs, outputSchema: outputSchema()};
  }
  if (!code) throw new Error(phrase`File ${source.name} has no SQL.`);
  if (!source.columns?.length) throw new Error(phrase`File ${source.name} needs its output columns (use Detect columns).`);
  return {name: source.name, sql: code, dependsOn: dependsOn(code, names, source.name, catalog, schema), inputs, outputSchema: outputSchema()};
}
// compute: Settings > Compute (and Connect): serverless, or {kind: 'pool', poolId} of a compute pool.
// mode (JOB-22): triggered runs each table once per update; continuous keeps the update running and processes new data until Stop.
export function definitionBody({name, catalog, schema, mode, sources, compute, inputsOf = () => []}, principal) {
  const title = String(name ?? '').trim();
  if (!title || title.length > 200) throw new Error(phrase('Enter a pipeline name with up to 200 characters.'));
  if (!NAME.test(catalog ?? '') || !NAME.test(schema ?? '')) throw new Error(phrase('Catalog and schema use letters, numbers and underscores.'));
  if (!sources?.length || sources.length > 50) throw new Error(phrase('A pipeline has between 1 and 50 files.'));
  const names = sources.map(s => s.name);
  if (new Set(names).size !== names.length) throw new Error(phrase('Two files have the same name.'));
  return {name: title, catalog, schema, mode: mode === 'continuous' ? 'continuous' : 'triggered', dialect: 'sqlite', runtime: runtimeRef(principal), budget: {...DEFAULT_BUDGET, egressHosts: []}, sources: sources.map(source => sourceBody(source, names, inputsOf(source), catalog, schema)), ...(compute?.kind === 'pool' && compute.poolId ? {compute: {kind: 'pool', poolId: String(compute.poolId)}} : compute?.kind === 'serverless' ? {compute: {kind: 'serverless'}} : {})};
}
// Run pipeline (all tables), Run file and table selection (refreshSelection), Dry run (validateOnly: checks without writing).
export function updateBody(fullRefresh, {refreshSelection, validateOnly} = {}) {
  if (validateOnly) return {fullRefresh: false, validateOnly: true};
  const names = [...new Set((refreshSelection ?? []).map(String))];
  if (refreshSelection && !names.length) throw new Error(phrase('Select at least one table.'));
  return {fullRefresh: !!fullRefresh, ...(names.length ? {refreshSelection: names} : {})};
}

// Server definition -> what the editor draws.
export const draftFrom = pipeline => ({
  id: pipeline.id, name: pipeline.definition.name, catalog: pipeline.definition.catalog, schema: pipeline.definition.schema, mode: pipeline.definition.mode, compute: pipeline.definition.compute ?? {kind: 'serverless'},
  sources: pipeline.definition.sources.map(source => ({id: source.name, name: source.name, ...(source.language === 'python' ? {language: 'python', sql: source.python} : {sql: source.sql}), columns: source.outputSchema.columns.map(c => ({name: c.name, type: c.type, nullable: c.nullable, ...(c.type === 'decimal' ? {precision: c.precision, scale: c.scale} : {})})), inputs: source.inputs})),
});
const stateLabels = {validated: phrase('Validated'), pending: phrase('Waiting'), running: phrase('Running'), completed: phrase('Completed'), skipped: phrase('Skipped'), failed: phrase('Failed'), canceled: phrase('Canceled'), stopping: phrase('Stopping')};
export const stateLabel = state => stateLabels[state] ?? String(state);
const strategyLabels = {recompute_replace: phrase('Recomputed table'), unchanged_skip: phrase('Unchanged, skipped'), lifecycle: phrase('Update'), not_selected: phrase('Not selected, kept'), validate: phrase('Validated, nothing written'), new_data: phrase('New data in an input table')};
export const strategyLabel = value => strategyLabels[value] ?? String(value);
export const duration = ms => !Number.isFinite(ms) ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

export const pipelineError = error => {
  // The server explains its refusals (which file, table or column, and why); that sentence is the message.
  if (error?.serverMessage) return error.serverMessage;
  if (error?.status === 422) return phrase('The server cannot run this definition: check the SQL (SQLite dialect, one SELECT per file), the column types and that no file reads a table it creates itself.');
  if (error?.status === 412 || error?.status === 409) return phrase('This pipeline changed or is already updating. Reload and try again.');
  const where = Array.isArray(error?.details) && error.details.length ? ' (' + error.details.map(item => `${item.field}: ${item.reason}`).join('; ') + ')' : '';
  return ([error?.status, error?.code, error?.message].filter(Boolean).join(' · ') + where) || phrase('The server did not confirm the action.');
};

const page = async (path, cursor, limit, signal, what) => {
  const body = (await request(pagePath(path, cursor, limit), {signal})).body;
  if (!body || !Array.isArray(body.items)) throw new Error(phrase`The server returned an incompatible ${what} page.`);
  return {items: body.items, nextCursor: body.nextCursor ?? null};
};
const base = id => `/v1/declarative-pipelines/${segment(id)}`;
export const declarativePipelines = {
  async list(signal) {
    const items = [];
    let cursor;
    for (let n = 0; n < 20; n++) { const result = await page('/v1/declarative-pipelines', cursor, 100, signal, 'pipeline'); items.push(...result.items); cursor = result.nextCursor; if (!cursor) break; }
    return items;
  },
  async get(id, signal) { const found = await request(base(id), {signal}); return {pipeline: found.body, etag: found.etag}; },
  async create(body) { const done = await change('/v1/declarative-pipelines', {body}); return {pipeline: done.body, etag: done.etag}; },
  async save(id, body, etag) { const done = await change(base(id), {method: 'PATCH', body, etag}); return {pipeline: done.body, etag: done.etag}; },
  async remove(id, etag) { await change(base(id), {method: 'DELETE', etag}); },
  async start(id, fullRefresh, etag, scope = {}) { const done = await change(`${base(id)}/updates`, {body: updateBody(fullRefresh, scope), etag}); return done.body; },
  async stop(id, updateId, etag) { const done = await change(`${base(id)}/updates/${segment(updateId)}/stop`, {body: {}, etag}); return done.body; },
  async updates(id, {cursor, limit = 20, signal} = {}) { return page(`${base(id)}/updates`, cursor, limit, signal, 'update'); },
  async update(id, updateId, signal) { const found = await request(`${base(id)}/updates/${segment(updateId)}`, {signal}); return {update: found.body, etag: found.etag}; },
  async events(id, {cursor, limit = 100, signal} = {}) { return page(`${base(id)}/events`, cursor, limit, signal, 'event'); },
  async graph(id, updateId, signal) {
    const query = updateId ? `?updateId=${encodeURIComponent(updateId)}` : '';
    const body = (await request(`${base(id)}/graph${query}`, {signal})).body;
    if (!body || !Array.isArray(body.nodes)) throw new Error(phrase('The server returned an incompatible graph.'));
    return body;
  },
};
