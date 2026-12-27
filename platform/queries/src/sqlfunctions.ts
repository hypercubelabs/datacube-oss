// Catalog functions called in common queries (DAT-102b): `catalog.schema.fn(args)` becomes the expression of the function, embedded in the text that DuckDB executes
// (the function grammar is closed: no table, subconsultation or effect). Callers need EXECUTE; without access and nonexistent make the same mistake.
// In the reference product a function is resolved in the EXECUTION, with which it executes: the text saves the call; the dispatcher exchanges by the expression of the current version (SQL) or registers the UDF (Python).
import { Refusal } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import { evaluatePolicyExpression, functionPythonMessage, parsePolicyExpression } from '@datacube/catalog';
import type { CallableFunction, Expression } from '@datacube/catalog';
import { tokenize } from './sqlnames.ts';

export interface FunctionCall { start: number; end: number; parts: string[]; args: Array<{ start: number; end: number }> }
export interface CallerScope { subject: string; groups: readonly string[] }
export type FunctionLookup = (fullName: string) => Promise<CallableFunction | null>;
const sqlType: Record<string, string> = { string: 'VARCHAR', integer: 'BIGINT', decimal: 'DECIMAL(38,10)', double: 'DOUBLE', boolean: 'BOOLEAN', date: 'DATE', timestamp: 'TIMESTAMP' };
const userCalls = new Set(['current_user', 'session_user', 'is_member', 'is_account_group_member']);

export const routineNotFound = (name: string): string => '[ROUTINE_NOT_FOUND] The routine ' + name.split('.').map(p => '`' + p + '`').join('.') + ' cannot be found. Verify the spelling and correctness of the schema and catalog.';
export const routineRefusal = (name: string, afterSave = false): Refusal => afterSave
  ? new Refusal(403, 'forbidden', [], { errorClass: 'catalog', message: 'UC_DEPENDENCY_DOES_NOT_EXIST: ' + routineNotFound(name) })
  : new Refusal(404, 'not_found', [], { errorClass: 'catalog', message: routineNotFound(name) });

/** Calls `a.b(...)` and `a.b.c(...)` (outside FROM/JOIN, where they would be table functions). */
export function findFunctionCalls(sql: string): FunctionCall[] {
  const tokens = tokenize(sql);
  const word = (at: number, value: string) => tokens[at]?.type === 'word' && tokens[at]!.value.toUpperCase() === value;
  const calls: FunctionCall[] = [];
  for (let k = 0; k < tokens.length; k += 1) {
    const first = tokens[k]!;
    if (first.type !== 'word' && first.type !== 'id') continue;
    if (tokens[k - 1]?.value === '.' && tokens[k - 1]?.type === 'p') continue;
    const before = tokens[k - 1];
    if (before?.type === 'word' && ['FROM', 'JOIN'].includes(before.value.toUpperCase())) continue;
    // The name in CREATE [OR REPLACE] FUNCTION is a statement, not a call to an existing function.
    const declaration = word(k - 1, 'FUNCTION') ? word(k - 2, 'CREATE') ? k - 2 : word(k - 4, 'CREATE') && word(k - 3, 'OR') && word(k - 2, 'REPLACE') ? k - 4 : -1 : -1;
    if (declaration >= 0 && (declaration === 0 || tokens[declaration - 1]?.type === 'p' && tokens[declaration - 1]!.value === ';')) continue;
    const parts = [first.type === 'word' ? first.value.toLowerCase() : first.value];
    let at = k + 1;
    while (tokens[at]?.value === '.' && tokens[at]?.type === 'p' && (tokens[at + 1]?.type === 'word' || tokens[at + 1]?.type === 'id')) {
      parts.push(tokens[at + 1]!.type === 'word' ? tokens[at + 1]!.value.toLowerCase() : tokens[at + 1]!.value); at += 2;
    }
    if (parts.length < 2 || parts.length > 3 || tokens[at]?.value !== '(' || tokens[at]?.type !== 'p') continue;
    let depth = 0, close = -1;
    const args: Array<{ start: number; end: number }> = [];
    let argStart = tokens[at]!.end;
    for (let j = at; j < tokens.length; j += 1) {
      const t = tokens[j]!;
      if (t.type !== 'p') continue;
      if (t.value === '(') depth += 1;
      else if (t.value === ')') { depth -= 1; if (depth === 0) { close = j; args.push({ start: argStart, end: t.start }); break; } }
      else if (t.value === ',' && depth === 1) { args.push({ start: argStart, end: t.start }); argStart = t.end; }
    }
    if (close < 0) continue;
    calls.push({ start: first.start, end: tokens[close]!.end, parts, args });
  }
  return calls;
}

const literalSql = (v: TypedValue): string => v.type === 'null' ? 'NULL' : v.type === 'string' || v.type === 'date' || v.type === 'timestamp' ? "'" + String(v.value).replaceAll("'", "''") + "'" : v.type === 'boolean' ? (v.value ? 'TRUE' : 'FALSE') : String(v.value);
const invalid = () => new Refusal(422, 'capability_unsupported', [{ field: 'sql', reason: 'unsupported' }]);

/** Expression of the function in DuckDB SQL, with each parameter exchanged by the argument (converted to the declared type). */
export function inlineExpression(node: Expression, args: Record<string, { sql: string; type: string }>, caller: CallerScope): string {
  const go = (e: Expression): string => inlineExpression(e, args, caller);
  if (node.kind === 'literal') return literalSql(node.value);
  if (node.kind === 'name') { const a = args[node.name]; if (!a) throw invalid(); return `CAST((${a.sql}) AS ${sqlType[a.type] ?? 'VARCHAR'})`; }
  if (node.kind === 'not') return `(NOT ${go(node.value)})`;
  if (node.kind === 'binary') {
    if (node.op === 'is_null' || node.op === 'is_not_null') return `(${go(node.left)} IS ${node.op === 'is_not_null' ? 'NOT ' : ''}NULL)`;
    const op = node.op === 'and' || node.op === 'or' ? node.op.toUpperCase() : ['=', '<>', '!=', '<', '>', '<=', '>='].includes(node.op) ? node.op : null;
    if (!op) throw invalid();
    return `(${go(node.left)} ${op} ${go(node.right)})`;
  }
  if (node.kind === 'case') return `(CASE ${node.branches.map(b => `WHEN ${go(b.when)} THEN ${go(b.then)}`).join(' ')} ELSE ${go(node.otherwise)} END)`;
  if (userCalls.has(node.name) || node.name === 'has_tag' || node.name === 'has_tag_value') return literalSql(evaluatePolicyExpression(node, { values: {}, subject: caller.subject, groups: caller.groups, tags: new Map() }));
  const a = node.args.map(go);
  if (['sha256', 'lower', 'upper', 'length', 'coalesce', 'nullif', 'concat', 'left', 'right'].includes(node.name)) return `${node.name}(${a.join(', ')})`;
  if (node.name === 'substr' || node.name === 'substring') return `substr(${a.join(', ')})`;
  throw invalid();
}

/** `style: 'pandas'` (DAT-110, PARAMETER STYLE PANDAS of reference): the body is a module and the HANDLER receives lots as pandas.Series. */
export interface Udf { name: string; argNames: string[]; params: string[]; returns: string; source: string; style?: 'pandas'; handler?: string; fullName?: string }
const pythonType: Record<string, string> = { string: 'VARCHAR', integer: 'BIGINT', decimal: 'DECIMAL(38,10)', double: 'DOUBLE', boolean: 'BOOLEAN', date: 'DATE', timestamp: 'TIMESTAMP' };
/** DAT-156: the declared SQL type (INT = INTEGER, DECIMAL(10,2)) wins the contract type; the recorded function before (without `sqlType`) follows with BIGINT and DECIMAL(38,10). */
const pythonSqlType = (type: string, sqlType?: string): string => sqlType !== undefined && /^(INTEGER|BIGINT|SMALLINT|DECIMAL\([0-9]{1,2},[0-9]{1,2}\))$/.test(sqlType) ? sqlType : pythonType[type] ?? 'VARCHAR';
const maxUdfSource = 16_000;

const expandOne = (fn: CallableFunction, argTexts: string[], caller: CallerScope): string => {
  if (argTexts.length !== fn.parameters.length) throw new Refusal(400, 'invalid_schema', [{ field: 'sql', reason: 'invalid' }], { errorClass: 'parse', message: `[WRONG_NUM_ARGS] The ${fn.name} requires ${fn.parameters.length} parameters but the actual number is ${argTexts.length}.` });
  const ast = parsePolicyExpression(fn.expression);
  const args = Object.fromEntries(fn.parameters.map((p, n) => [p.name, { sql: argTexts[n]!, type: p.type }]));
  return `CAST(${inlineExpression(ast, args, caller)} AS ${sqlType[fn.returnType] ?? 'VARCHAR'})`;
};

/**
 * * Before saving: every three-part call needs to exist and have EXECUTE (other than ROUTINE_NOT_FOUND). Two-part call that is function of the catalog becomes
 * the full name in the text; the text continues with the call (the exchange for expression is execution, with whom it executes).
 */
export async function validateFunctionCalls(sql: string, lookup: FunctionLookup, defaults: { catalog: string }): Promise<string> {
  let result = sql;
  for (const call of [...findFunctionCalls(sql)].sort((a, b) => b.start - a.start)) {
    const full = call.parts.length === 3 ? call.parts.join('.') : `${defaults.catalog}.${call.parts.join('.')}`;
    const fn = await lookup(full);
    if (!fn) { if (call.parts.length === 3) throw routineRefusal(full); continue; }
    if (call.parts.length === 2) result = result.slice(0, call.start) + full + result.slice(call.start + call.parts.join('.').length);
  }
  return result;
}

/**
 * Resolve the catalog runtime (`name@version`) for Python UDFs before submission (DAT-110).
 * Return null when the query calls none. Reject mixed runtimes with 422 because the whole query uses one runtime.
 * The server selects the engine.
 */
export async function pythonUdfRuntime(sql: string, lookup: FunctionLookup): Promise<string | null> {
  const found = new Set<string>();
  for (const call of findFunctionCalls(sql)) {
    if (call.parts.length !== 3) continue;
    const fn = await lookup(call.parts.join('.'));
    if (fn?.language === 'python') found.add(fn.runtime ?? '');
  }
  if (found.size > 1 || found.has('')) throw new Refusal(422, 'capability_unsupported', [{ field: 'sql', reason: 'unsupported' }], { errorClass: 'unsupported_statement', message: 'All Python UDFs called by one query must use the same environment version.' });
  return found.size ? [...found][0]! : null;
}

/**
 * * Execution (dispatcher): Exchange each call for the expression of the ATUAL version of the function, with the user and groups of QUEM EXECUTA; Python turns UDF registered in the DuckDB of the sandbox.
 * UDF Python only runs on the runtime engine in which it was recorded (`pythonRuntime`, the `environment` of the adapter: DuckDB with numpy and pandas); on another engine, or on the before
 * duckdb, responds 422 as before.
 */
export async function expandFunctionCalls(sql: string, lookup: FunctionLookup, caller: CallerScope, options: { pythonUdfs?: boolean; pythonRuntime?: string } = {}): Promise<{ sql: string; udfs: Udf[] }> {
  const udfs: Udf[] = [];
  const udfNames = new Map<string, string>();
  let result = sql;
  for (const call of [...findFunctionCalls(sql)].sort((a, b) => b.start - a.start)) {
    if (call.parts.length !== 3) continue;
    const full = call.parts.join('.');
    const fn = await lookup(full);
    if (!fn) throw routineRefusal(full, true);
    // Recalculate positions in the current text (internal calls, later, have already been changed).
    const current = findFunctionCalls(result).find(c => c.start === call.start && c.parts.join('.') === full);
    if (!current) continue;
    if (fn.language === 'python') {
      if (!options.pythonUdfs || options.pythonRuntime !== undefined && fn.runtime !== options.pythonRuntime) throw new Refusal(422, 'capability_unsupported', [{ field: 'sql', reason: 'unsupported' }], { errorClass: 'unsupported_statement', message: functionPythonMessage });
      if (current.args.filter(a => result.slice(a.start, a.end).trim() !== '').length !== fn.parameters.length) throw new Refusal(400, 'invalid_schema', [{ field: 'sql', reason: 'invalid' }], { errorClass: 'parse', message: `[WRONG_NUM_ARGS] The ${fn.name} requires ${fn.parameters.length} parameters.` });
      if (fn.expression.length > maxUdfSource || udfs.length >= 20 && !udfNames.has(full)) throw new Refusal(422, 'capability_unsupported', [{ field: 'sql', reason: 'unsupported' }]);
      let name = udfNames.get(full);
      if (!name) { name = `dc_udf_${udfs.length + 1}`; udfNames.set(full, name); udfs.push({ name, argNames: fn.parameters.map(p => p.name), params: fn.parameters.map(p => pythonSqlType(p.type, p.sqlType)), returns: pythonSqlType(fn.returnType, fn.returnSqlType), source: fn.expression, fullName: full.toLowerCase(), ...(fn.parameterStyle === 'pandas' && fn.handler ? { style: 'pandas' as const, handler: fn.handler } : {}) }); }
      result = result.slice(0, current.start) + name + result.slice(current.start + full.length);
      continue;
    }
    const argTexts = current.args.map(a => result.slice(a.start, a.end).trim());
    if (argTexts.length === 1 && argTexts[0] === '') argTexts.pop();
    result = result.slice(0, current.start) + expandOne(fn, argTexts, caller) + result.slice(current.end);
  }
  return { sql: result, udfs };
}

/** Admission of execution: each function cited still exists and who performs has EXECUTE (other than UC_DEPENDENCY_DOES_NOT_EXIST, as the reference for deleted dependency). */
export async function revalidateDependencies(sql: string, lookup: FunctionLookup): Promise<Refusal | null> {
  for (const call of findFunctionCalls(sql)) {
    if (call.parts.length !== 3) continue;
    const full = call.parts.join('.');
    if (!await lookup(full)) return routineRefusal(full, true);
  }
  return null;
}
