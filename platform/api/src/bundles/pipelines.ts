// Code of a bundle pipeline (DAT-248, WSP-02: resources.pipelines.<key>.libraries) as Datacube's ETL pipeline tables.
// Each file is a table, such as the Datacube pipeline editor and Data Flows Declarative Pipelines:
// - .sql with a SELECT (table takes the file name) or CREATE [OR REFRESH] MATERIALIZED VIEW <name> [(columns and types)] SELECT ...;
// - .py with a @dp.table (or @dlt.table) function that returns the rows and declares the columns in schema="col TIPO, ...".
// The tables read that are not from the pipeline saw entries (the newest snapshot, followLatest); the ones from the pipeline, dependsOn. The columns of a
// .sql without a list of columns come from the tables read (copied column takes the type of origin, * expands) and the rest is string, as in Detect columns.
import type { DeclarativeSource, LogicalColumn, SnapshotRef } from '@datacube/contracts-ts';
import { problem } from './config.ts';

export interface PipelineFile { path: string; content: string }
export interface InputTable { snapshot: SnapshotRef; columns: LogicalColumn[] }
type Column = { name: string; type: string; nullable: boolean; precision?: number; scale?: number; timezone?: string };
interface Parsed { name: string; language: 'sql' | 'python'; code: string; columns: Column[] | null; file: string }

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const TYPES: Record<string, string> = { STRING: 'string', VARCHAR: 'string', CHAR: 'string', INT: 'integer', INTEGER: 'integer', BIGINT: 'integer', LONG: 'integer', SMALLINT: 'integer', SHORT: 'integer', TINYINT: 'integer', BYTE: 'integer',
  BOOLEAN: 'boolean', BOOL: 'boolean', DATE: 'date', TIMESTAMP: 'timestamp', TIMESTAMP_LTZ: 'timestamp', BINARY: 'binary', DECIMAL: 'decimal', DEC: 'decimal', NUMERIC: 'decimal' };
// SQL without comments and quotation marks texts (a FROM within them is not table).
const bare = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''");
const splitTop = (text: string) => { const parts: string[] = []; let depth = 0, cur = ''; for (const ch of text) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch; } parts.push(cur); return parts.map(p => p.trim()).filter(Boolean); };
const fail = (file: string, message: string) => problem('libraries', message, file);

/** "TIPO col, ..." (DDL of reference) in the logical columns of Datacube. */
export function columnsOf(ddl: string, file: string): Column[] {
  const out: Column[] = [];
  for (const part of splitTop(ddl)) {
    if (/^(CONSTRAINT|PRIMARY|FOREIGN)\b/i.test(part)) throw fail(file, `expectations and constraints (${part.split(/\s+/).slice(0, 2).join(' ')}) are not available in ETL pipelines here.`);
    const m = /^`?([A-Za-z_][A-Za-z0-9_]*)`?\s+([A-Za-z_]+)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?\s*(NOT\s+NULL)?\s*(?:COMMENT\s+'(?:[^']|'')*')?\s*$/i.exec(part);
    if (!m) throw fail(file, `the column "${part}" must be written as name TYPE (for example amount DECIMAL(18,2)).`);
    const raw = m[2]!.toUpperCase(), type = TYPES[raw];
    if (!type) throw fail(file, `the column ${m[1]} has type ${raw}, which ETL pipelines here do not have (use STRING, BIGINT, DECIMAL(p,s), BOOLEAN, DATE, TIMESTAMP or BINARY).`);
    const column: Column = { name: m[1]!, type, nullable: !m[5] };
    if (type === 'decimal') {
      const precision = m[3] ? Number(m[3]) : 10, scale = m[4] ? Number(m[4]) : 0;
      if (precision < 1 || precision > 18 || scale > precision) throw fail(file, `the column ${m[1]}: DECIMAL(p,s) has p from 1 to 18 and s from 0 to p here.`);
      Object.assign(column, { precision, scale });
    }
    if (type === 'timestamp') column.timezone = 'UTC';
    if (out.some(c => c.name.toLowerCase() === column.name.toLowerCase())) throw fail(file, `the column ${column.name} appears twice.`);
    out.push(column);
  }
  if (!out.length) throw fail(file, 'the list of columns is empty.');
  return out;
}

/** A file from the source directory: the table it defines. */
export function parseFile(f: PipelineFile, catalog: string, schema: string): Parsed {
  const base = f.path.split('/').pop()!, ext = /\.(sql|py)$/i.exec(base)?.[1]?.toLowerCase();
  if (!ext) throw fail(f.path, 'pipeline source files are .sql or .py here.');
  const own = (qualified: string) => {
    const parts = qualified.split('.'), name = parts.pop()!;
    if (parts.length && parts.join('.').toLowerCase() !== (parts.length === 2 ? `${catalog}.${schema}` : schema).toLowerCase()) throw fail(f.path, `${qualified} is outside ${catalog}.${schema}; the tables of this pipeline are written there.`);
    return name;
  };
  const fromFile = () => { const name = base.replace(/\.(sql|py)$/i, ''); if (!NAME.test(name)) throw fail(f.path, `name the file with letters, numbers and underscores (it becomes the table ${catalog}.${schema}.<file name>).`); return name; };
  if (ext === 'py') {
    const code = f.content;
    const tables = [...code.matchAll(/@\s*(?:dp|dlt)\s*\.\s*(?:table|materialized_view)\b(\s*\(([^)]*)\))?\s*\n\s*def\s+([A-Za-z_]\w*)/g)];
    if (/@\s*(?:dp|dlt)\s*\.\s*(?:view|temporary_view|append_flow|create_streaming_table)\b/.test(code)) throw fail(f.path, 'only @dp.table (materialized views) is available in ETL pipelines here.');
    if (tables.length !== 1) throw fail(f.path, 'each .py file defines one table here: one function with @dp.table.');
    const args = tables[0]![2] ?? '', named = /\bname\s*=\s*(['"])([A-Za-z_][\w.]*)\1/.exec(args)?.[2], ddl = /\bschema\s*=\s*(['"])([^'"]*)\1/.exec(args)?.[2];
    if (ddl === undefined) throw fail(f.path, `the table needs its output columns here: pass schema="name TYPE, ..." to @dp.table.`);
    const name = named ? own(named) : tables[0]![3]!;
    if (!NAME.test(name)) throw fail(f.path, `the table name ${name} has letters, numbers and underscores.`);
    return { name, language: 'python', code, columns: columnsOf(ddl, f.path), file: f.path };
  }
  const text = f.content.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*/, '').trim().replace(/;\s*$/, '');
  if (bare(text).includes(';')) throw fail(f.path, 'each .sql file has one statement here (one table per file).');
  const create = /^CREATE\s+(?:OR\s+REFRESH\s+)?(?:(PRIVATE|TEMPORARY)\s+)?(MATERIALIZED\s+VIEW|LIVE\s+TABLE|STREAMING\s+(?:LIVE\s+)?TABLE|(?:LIVE\s+)?VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([A-Za-z_][\w]*(?:\.[A-Za-z_]\w*){0,2})`?\s*/i.exec(text);
  if (!create) {
    if (!/^(SELECT|WITH)\b/i.test(text)) throw fail(f.path, 'a .sql file is one SELECT or CREATE MATERIALIZED VIEW <name> AS SELECT ... here.');
    return { name: fromFile(), language: 'sql', code: text, columns: null, file: f.path };
  }
  const kind = create[2]!.toUpperCase().replace(/\s+/g, ' ');
  if (kind.startsWith('STREAMING')) throw fail(f.path, 'streaming tables are not available in ETL pipelines here; use CREATE MATERIALIZED VIEW <name> AS SELECT ...');
  if (kind.endsWith('VIEW') && kind !== 'MATERIALIZED VIEW' || create[1]) throw fail(f.path, 'views and temporary tables are not available in ETL pipelines here; use CREATE MATERIALIZED VIEW <name> AS SELECT ...');
  let rest = text.slice(create[0].length), columns: Column[] | null = null;
  if (rest.startsWith('(')) {
    let depth = 0, end = -1;
    for (let k = 0; k < rest.length; k++) { if (rest[k] === '(') depth++; if (rest[k] === ')' && --depth === 0) { end = k; break; } }
    if (end < 0) throw fail(f.path, 'the list of columns is not closed.');
    columns = columnsOf(rest.slice(1, end), f.path); rest = rest.slice(end + 1).trim();
  }
  rest = rest.replace(/^COMMENT\s+'(?:[^']|'')*'\s*/i, '');
  if (/^(TBLPROPERTIES|PARTITIONED|CLUSTER|LOCATION|USING|ROW\s+FILTER|MASK)\b/i.test(rest)) throw fail(f.path, `${rest.split(/\s+/)[0]!.toUpperCase()} is not available in ETL pipelines here.`);
  const select = /^AS\s+([\s\S]+)$/i.exec(rest)?.[1]?.trim();
  if (!select || !/^(SELECT|WITH)\b/i.test(select)) throw fail(f.path, 'write CREATE MATERIALIZED VIEW <name> AS SELECT ...');
  const name = own(create[3]!);
  if (!NAME.test(name)) throw fail(f.path, `the table name ${name} has letters, numbers and underscores.`);
  return { name, language: 'sql', code: select, columns, file: f.path };
}

const cteNames = (sql: string) => new Set([...bare(sql).matchAll(/(?:\bwith\b(?:\s+recursive\b)?|,)\s*([A-Za-z_]\w*)\s+as\s*\(/gi)].map(m => m[1]!.toLowerCase()));
/** Tables after FROM and JOIN, as written (t, schema.t or catalog.schema.t). */
export function tableRefs(sql: string): string[] {
  const ctes = cteNames(sql);
  return [...new Set([...bare(sql).matchAll(/\b(?:from|join)\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,2})/gi)].map(m => m[1]!).filter(ref => ref.includes('.') || !ctes.has(ref.toLowerCase())))];
}
const pythonRefs = (code: string) => [...new Set([...code.replace(/#[^\n]*/g, ' ').matchAll(/\b(?:dp|dlt)\s*\.\s*read\s*\(\s*(?:name\s*=\s*)?(['"])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,2})\1\s*\)/g)].map(m => m[2]!))];
const qualified = (ref: string, catalog: string, schema: string) => { const p = ref.split('.'); return (p.length === 3 ? p : p.length === 2 ? [catalog, ...p] : [catalog, schema, ...p]).join('.'); };
/** Items of the SELECT from outside: * (or t.*) or an output column, with the source column when it is copy. */
function selectItems(sql: string): { star?: boolean; table?: string | null; name?: string; column?: string | null }[] {
  const m = /\bselect\b(?:\s+distinct\b)?([\s\S]*?)(?:\bfrom\b|;|$)/i.exec(bare(sql));
  if (!m) return [];
  return splitTop(m[1]!).map(part => {
    const star = /^(?:([A-Za-z_]\w*)\.)?\*$/.exec(part);
    if (star) return { star: true, table: star[1] ? star[1].toLowerCase() : null };
    const alias = /^([\s\S]*?)\s+as\s+[`"]?([A-Za-z_]\w*)[`"]?\s*$/i.exec(part);
    const copied = /^(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)$/.exec(alias ? alias[1]!.trim() : part);
    return alias ? { name: alias[2]!, column: copied?.[1] ?? null } : copied ? { name: copied[1]!, column: copied[1]! } : {};
  }).filter(item => item.star || item.name);
}
const typeText = (c: Column) => c.type === 'decimal' ? `decimal(${c.precision},${c.scale})` : c.type;
const typed = (name: string, from: Column): Column => ({ name, type: from.type, nullable: true, ...(from.type === 'decimal' ? { precision: from.precision!, scale: from.scale! } : {}), ...(from.type === 'timestamp' ? { timezone: 'UTC' } : {}) });
function detect(sql: string, tables: { names: string[]; columns: Column[] }[], file: string): Column[] {
  const out: Column[] = [], add = (c: Column) => { if (!out.some(o => o.name.toLowerCase() === c.name.toLowerCase())) out.push(c); };
  for (const item of selectItems(sql)) {
    if (item.star) { for (const t of item.table ? tables.filter(t => t.names.includes(item.table!)) : tables) for (const c of t.columns) add(typed(c.name, c)); continue; }
    const matches = item.column ? tables.flatMap(t => t.columns.filter(c => c.name.toLowerCase() === item.column!.toLowerCase())) : [];
    add(matches.length && matches.every(c => typeText(c) === typeText(matches[0]!)) ? typed(item.name!, matches[0]!) : { name: item.name!, type: 'string', nullable: true });
  }
  if (!out.length) throw fail(file, 'no output columns were found in the SELECT list; name each column (expression AS name) or list the columns in CREATE MATERIALIZED VIEW <name> (name TYPE, ...).');
  return out;
}

/**
 * * Pipeline tables (DeclarativeSource) from the files. table() reads an outside table by full name (null: does not exist or is not
 * readable by the person who implements).
 */
export async function pipelineSources(files: PipelineFile[], catalog: string, schema: string, table: (full: string) => Promise<InputTable | null>): Promise<DeclarativeSource[]> {
  if (!files.length) throw problem('libraries', 'the pipeline has no .sql or .py file in its libraries.');
  if (files.length > 50) throw problem('libraries', 'a pipeline has up to 50 files here.');
  const parsed = files.map(f => parseFile(f, catalog, schema));
  const names = new Map<string, Parsed>();
  for (const p of parsed) { const other = names.get(p.name.toLowerCase()); if (other) throw fail(p.file, `the table ${p.name} is also defined in ${other.file}.`); names.set(p.name.toLowerCase(), p); }
  const full = (name: string) => `${catalog}.${schema}.${name}`.toLowerCase();
  const plan = new Map<string, { deps: string[]; inputs: { alias: string; snapshot: SnapshotRef; followLatest: boolean }[]; tables: { names: string[]; columns: Column[] }[] }>();
  for (const p of parsed) {
    const deps: string[] = [], inputs: { alias: string; snapshot: SnapshotRef; followLatest: boolean }[] = [], tables: { names: string[]; columns: Column[] }[] = [];
    for (const ref of p.language === 'python' ? pythonRefs(p.code) : tableRefs(p.code)) {
      const q = qualified(ref, catalog, schema), mine = parsed.find(o => full(o.name) === q.toLowerCase());
      if (mine) { if (mine !== p && !deps.includes(mine.name)) deps.push(mine.name); continue; }
      const found = await table(q);
      if (!found) throw fail(p.file, `it reads ${q}, which was not found or which you cannot read.`);
      if (!found.snapshot?.snapshotId) throw fail(p.file, `it reads ${q}, which has no data yet.`);
      const alias = q.split('.').pop()!, prior = inputs.find(i => i.alias.toLowerCase() === alias.toLowerCase());
      if (prior && prior.snapshot.resource.id !== found.snapshot.resource.id) throw fail(p.file, `it reads two tables named ${alias}. Read only one of them in this file.`);
      if (!prior) { inputs.push({ alias, snapshot: found.snapshot, followLatest: true }); tables.push({ names: [alias.toLowerCase(), ref.toLowerCase()], columns: found.columns as Column[] }); }
    }
    plan.set(p.name, { deps, inputs, tables });
  }
  // Columns: declared ones; those of a SELECT come from the tables read, the first pipeline solved (in the order of dependencies).
  const columns = new Map<string, Column[]>(parsed.filter(p => p.columns).map(p => [p.name, p.columns!]));
  for (let round = 0; round <= parsed.length && columns.size < parsed.length; round++) for (const p of parsed) {
    if (columns.has(p.name)) continue;
    const step = plan.get(p.name)!;
    if (round < parsed.length && step.deps.some(d => !columns.has(d))) continue;
    columns.set(p.name, detect(p.code, [...step.tables, ...step.deps.filter(d => columns.has(d)).map(d => ({ names: [d.toLowerCase()], columns: columns.get(d)! }))], p.file));
  }
  return parsed.map(p => {
    const step = plan.get(p.name)!, outputSchema = { schemaVersion: '1', columns: columns.get(p.name)! as LogicalColumn[] };
    return (p.language === 'python'
      ? { name: p.name, language: 'python', python: p.code, dependsOn: step.deps, inputs: step.inputs, outputSchema }
      : { name: p.name, sql: p.code, dependsOn: step.deps, inputs: step.inputs, outputSchema }) as DeclarativeSource;
  });
}
