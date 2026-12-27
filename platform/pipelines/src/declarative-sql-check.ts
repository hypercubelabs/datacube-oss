// SQL of a ETL pipeline file (release port). Two pieces:
//  - Names: the file can quote the table by short name (input alias) or by the name of two or three parts, as in the reference. SQLite
//    runner does not know catalog or schema, so the text that executes changes each alias-qualified name (`"fes_acervo"`); the saved text does not change.
//  - conference when saving and starting: each qualified name must be a declared entry (the same dataset) or a file from the pipeline itself
//    declared in dependsOn; one instruction only; only the functions that the runner allows; columns equal to those declared and compatible types. Node
//    SQLite (node:sqlite) only PREPARA instruction on empty tables with schema of entries: no data is read here.
// Every refusal is 422 invalid_schema with the English phrase (the screen shows `message`), without line value.
import { DatabaseSync, constants } from 'node:sqlite';
import { Denied } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { DeclarativePipelineRequest, DeclarativeSource, LogicalColumn, LogicalSchema } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { findTableReferences, tokenize } from '@datacube/queries/sqlnames';
import type { Runtime, Context } from './runtime.ts';

/** The functions that the runner (declarative-sql.py) authorizes; the test checks that the two lists are equal. */
export const sqlFunctions = ['abs', 'avg', 'coalesce', 'count', 'iif', 'ifnull', 'length', 'lower', 'ltrim', 'max', 'min', 'nullif', 'replace', 'round', 'rtrim', 'substr', 'substring', 'sum', 'total', 'trim', 'typeof', 'upper'] as const;
const allowed = new Set<string>(sqlFunctions);
/** Storage class in SQLite of each logical type that the runner reads or records. */
export const storage: Partial<Record<LogicalColumn['type'], 'INTEGER' | 'TEXT' | 'BLOB' | 'REAL'>> = { integer: 'INTEGER', boolean: 'INTEGER', string: 'TEXT', date: 'TEXT', timestamp: 'TEXT', binary: 'BLOB', decimal: 'REAL' };
/** Classes that each type of output accepts from SQLite (decimal accepts whole). */
const accepts: Partial<Record<LogicalColumn['type'], string[]>> = { integer: ['INTEGER'], boolean: ['INTEGER'], string: ['TEXT'], date: ['TEXT'], timestamp: ['TEXT'], binary: ['BLOB'], decimal: ['INTEGER', 'REAL'] };

export const typeText = (c: Pick<LogicalColumn, 'type' | 'precision' | 'scale'>): string => c.type === 'decimal' ? `decimal(${c.precision},${c.scale})` : c.type;
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const refuse = (message: string, field = 'sources.sql'): Refusal => new Refusal(422, 'invalid_schema', [{ field, reason: 'invalid' }], { message: message.slice(0, 500) });

interface Qualified { parts: string[]; start: number; end: number; name: { catalog: string; schema: string; table: string } }
/** References of two or three parts, already with complete catalogue and schema (two parts: pipeline catalogue). */
function qualified(sql: string, catalog: string): Qualified[] {
  const result: Qualified[] = [];
  for (const ref of findTableReferences(sql)) {
    if (ref.parts.length < 2) continue;
    if (ref.parts.length > 3) throw refuse(`Table name ${ref.parts.join('.')} has more than three parts.`);
    const [c, s, t] = ref.parts.length === 3 ? ref.parts : [catalog, ...ref.parts];
    result.push({ parts: ref.parts, start: ref.start, end: ref.end, name: { catalog: c!, schema: s!, table: t! } });
  }
  return result;
}

/** The text that SQLite executes: each qualified name turns the alias (the last part). The conference ensures that the alias is the same table. */
export function executableSql(sql: string, catalog: string): string {
  let result = sql;
  for (const ref of qualified(sql, catalog).sort((a, b) => b.start - a.start)) result = `${result.slice(0, ref.start)}${quote(ref.name.table)}${result.slice(ref.end)}`;
  return result;
}

/** More than one instruction (the SQLite of Node would prepare only the first and ignore the rest). */
function multipleStatements(sql: string): boolean {
  const tokens = tokenize(sql);
  const end = tokens.findIndex(t => t.type === 'p' && t.value === ';');
  return end >= 0 && tokens.slice(end + 1).some(t => !(t.type === 'p' && t.value === ';'));
}

export interface CheckedInput { alias: string; schema: LogicalSchema }

/** Prepares the instruction on empty tables and gives columns and types. Pure (without platform bench), for direct testing. */
export function checkSql(source: Pick<DeclarativeSource, 'name' | 'sql' | 'outputSchema'>, catalog: string, tables: CheckedInput[]): void {
  const file = `${source.name}.sql`;
  const sql = source.sql ?? '';
  if (multipleStatements(sql)) throw refuse(`${file} must contain a single SELECT statement.`);
  const db = new DatabaseSync(':memory:');
  try {
    for (const table of tables) {
      const unsupported = table.schema.columns.filter(c => !storage[c.type]);
      if (unsupported.length) throw refuse(`Table ${table.alias} has columns of a type ETL pipeline SQL cannot read: ${unsupported.map(c => `${c.name} (${c.type})`).join(', ')}.`, 'sources.inputs');
      db.exec(`CREATE TABLE ${quote(table.alias)} (${table.schema.columns.map(c => `${quote(c.name)} ${storage[c.type]}`).join(',')}) STRICT`);
    }
    const names = new Set(tables.map(t => t.alias));
    db.setAuthorizer((action, a, b) => {
      if (action === constants.SQLITE_SELECT || action === constants.SQLITE_RECURSIVE) return constants.SQLITE_OK;
      if (action === constants.SQLITE_READ && (names.has(a ?? '') || a === '')) return constants.SQLITE_OK;
      if (action === constants.SQLITE_FUNCTION && allowed.has(String(b ?? '').toLowerCase())) return constants.SQLITE_OK;
      return constants.SQLITE_DENY;
    });
    let columns: Array<{ name: string; table: string | null; column: string | null }>;
    try {
      columns = db.prepare(executableSql(sql, catalog)).columns();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (text.startsWith('not authorized to use function:')) throw refuse(`${file} uses function ${text.split(':')[1]!.trim()}, which ETL pipeline SQL does not allow. Allowed functions: ${sqlFunctions.join(', ')}.`);
      if (text === 'not authorized') throw refuse(`${file} may only read its input tables with SELECT.`);
      const missing = /^no such table: (.+)$/.exec(text);
      if (missing) throw refuse(`${file} reads table ${missing[1]}, which is not one of its inputs. Use the table's full name (catalog.schema.table) or the name of another file in this pipeline.`);
      throw refuse(`${file}: ${text}.`);
    }
    const declared = source.outputSchema.columns;
    if (columns.map(c => c.name).join('\0') !== declared.map(c => c.name).join('\0')) {
      throw refuse(`${file} returns columns (${columns.map(c => c.name).join(', ')}), but the declared columns are (${declared.map(c => c.name).join(', ')}). Use the same names in the same order (AS renames a column).`, 'sources.outputSchema');
    }
    // Direct copied column of an entry: the type of origin must fit in the declared (if not every non-zero line would fail in execution).
    columns.forEach((column, index) => {
      if (!column.table || !column.column) return;
      const origin = tables.find(t => t.alias === column.table)?.schema.columns.find(c => c.name.toLowerCase() === column.column!.toLowerCase());
      const target = declared[index]!;
      if (origin && !accepts[target.type]?.includes(storage[origin.type]!)) {
        throw refuse(`${file}: column ${target.name} comes from ${column.table}.${origin.name} (${typeText(origin)}), but is declared ${typeText(target)}.`, 'sources.outputSchema');
      }
    });
  } finally {
    db.close();
  }
}

// Pipeline Python file (DAT-248, JOB-19), as in Data Flows Declarative Pipelines: tables read are literal names in dp.read(...") (or dlt.read);
// the @dp.table function with the filename defines the table. The runner (declarative-python.py) only reaches the declared entries.
const PYTHON_READ = /\b(?:dp|dlt)\s*\.\s*read\s*\(\s*(?:name\s*=\s*)?(['"])([^'"\n]{1,400})\1\s*\)/g;
interface PythonReference { parts: string[]; name: Qualified['name'] | null }
/** Names that the file reads with dp.read(..."): the two or three parts already with complete catalog and schema (as in SQL); the short is without `name`. */
export function pythonReferences(code: string, file: string, catalog: string): PythonReference[] {
  const result: PythonReference[] = [];
  for (const match of code.matchAll(PYTHON_READ)) {
    const parts = match[2]!.trim().replace(/`/g, '').split('.').map(part => part.trim());
    if (parts.some(part => !/^[A-Za-z_][A-Za-z0-9_]{0,254}$/.test(part))) throw refuse(`${file} reads table ${match[2]}, which is not a valid table name.`, 'sources.python');
    if (parts.length > 3) throw refuse(`Table name ${parts.join('.')} has more than three parts.`, 'sources.python');
    if (parts.length === 1) { result.push({ parts, name: null }); continue; }
    const [c, s, t] = parts.length === 3 ? parts.map(p => p.toLowerCase()) : [catalog.toLowerCase(), ...parts.map(p => p.toLowerCase())];
    result.push({ parts, name: { catalog: c!, schema: s!, table: t! } });
  }
  return result;
}
/** What you can check without running: the table is set with @dp.table in a function with the file name and the file does not use Spark. */
export function checkPython(source: Pick<DeclarativeSource, 'name' | 'python'>, file = `${source.name}.py`): void {
  const code = source.python ?? '';
  if (/\bspark\s*\.\s*(?:read|table|sql|createDataFrame)\b/.test(code)) throw refuse(`${file} uses spark, which ETL pipelines here do not have. Read tables with dp.read("catalog.schema.table") and return the rows (a list of dicts or a pandas DataFrame).`, 'sources.python');
  if (!/@\s*(?:dp|dlt)\s*\.\s*(?:table|materialized_view)\b/.test(code)) throw refuse(`${file} must define the table ${source.name} with @dp.table on a function that returns its rows.`, 'sources.python');
  const name = source.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`\\bdef\\s+${name}\\s*\\(|\\bname\\s*=\\s*(['"])${name}\\1`, 'i').test(code)) throw refuse(`${file} must define the table ${source.name}: name the @dp.table function ${source.name}, or pass name="${source.name}".`, 'sources.python');
}

/**
 * * Complete conference of a file: qualified names against entries (the same dataset, catalog) and against the files of the pipeline, then
 * `checkSql`. `inputs` are the already solved entries (snapshot scheme) and `dependencies` are the declared schemas of the read files.
 */
export async function checkSource(rt: Runtime, s: TenantSession, i: ResolvedIdentity, definition: Pick<DeclarativePipelineRequest, 'catalog' | 'schema' | 'sources'>, source: DeclarativeSource, inputs: Array<CheckedInput & { dataset: string }>, c: Context): Promise<void> {
  const python = source.language === 'python';
  const file = `${source.name}.${python ? 'py' : 'sql'}`;
  const own = new Map(definition.sources.map(item => [item.name.toLowerCase(), item]));
  const seen = new Set<string>();
  const references = python ? pythonReferences(source.python ?? '', file, definition.catalog) : qualified(source.sql ?? '', definition.catalog);
  for (const ref of references) {
    if (!ref.name) continue;
    const { catalog, schema, table } = ref.name;
    const full = `${catalog}.${schema}.${table}`;
    if (seen.has(full)) continue;
    seen.add(full);
    const sibling = catalog === definition.catalog.toLowerCase() && schema === definition.schema.toLowerCase() ? own.get(table.toLowerCase()) : undefined;
    if (sibling) {
      if (sibling.name === source.name) throw refuse(`${file} reads ${full}, the table it creates itself.`);
      if (!source.dependsOn.some(name => name.toLowerCase() === table.toLowerCase())) throw refuse(`${file} reads ${full}, which another file of this pipeline creates, but does not list it as a dependency. Save the pipeline again.`, 'sources.dependsOn');
      continue;
    }
    const input = inputs.find(item => item.alias.toLowerCase() === table.toLowerCase());
    if (!input) throw refuse(`${file} reads ${full}, which is not one of its inputs. Save the pipeline again so the table is added.`, 'sources.inputs');
    const found = await rt.catalog.tableAccess(s, i, { catalog, schema, table }, c);
    if (found instanceof Denied) throw refuse(`${file} reads ${full}, which was not found or which you cannot read.`, 'sources.inputs');
    if (found.datasetId !== input.dataset) throw refuse(`${file} reads ${full}, but the pipeline was saved with another table under that name (it was dropped or replaced). Save the pipeline again.`, 'sources.inputs');
  }
  if (python) {
    // Short name in dp.read: another pipeline file (declared in dependsOn) or alias of an input.
    for (const ref of references) {
      if (ref.name) continue;
      const short = ref.parts[0]!.toLowerCase();
      if (short === source.name.toLowerCase()) throw refuse(`${file} reads ${ref.parts[0]}, the table it creates itself.`, 'sources.python');
      if (own.has(short) && !source.dependsOn.some(name => name.toLowerCase() === short)) throw refuse(`${file} reads ${ref.parts[0]}, which another file of this pipeline creates, but does not list it as a dependency. Save the pipeline again.`, 'sources.dependsOn');
      if (!own.has(short) && !inputs.some(item => item.alias.toLowerCase() === short)) throw refuse(`${file} reads ${ref.parts[0]}, which is not one of its inputs. Use the table's full name (catalog.schema.table) or the name of another file in this pipeline.`, 'sources.inputs');
    }
    checkPython(source, file);
    return;
  }
  const dependencies = source.dependsOn.map(name => ({ alias: name, schema: own.get(name.toLowerCase())!.outputSchema }));
  checkSql(source, definition.catalog, [...inputs.map(({ alias, schema }) => ({ alias, schema })), ...dependencies]);
}

