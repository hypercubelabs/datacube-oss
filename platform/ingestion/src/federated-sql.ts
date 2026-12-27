// Pushdown of the federated query (DAT-248, CON-05, Warehouse Federation). SQL editor sends the text of the person; the server only accepts
// a single SELECT over a foreign table and translates it, by the driver dialect, to the SELECT that the database worker executes: projection,
// filter (=, <>, <, <=, >, >=, IS [NOT] NULL, [NOT] IN, [NOT] LIKE, AND, OR, NOT, parentheses), ORDER BY and LIMIT are pushed to the
// external database; text values go in bind, number and boolean validated by form; identifiers always come out quoted. What won't fit
// in this subset (join, aggregation, subconsultation, function, expression) is refused with 422 `capability_unsupported`, never executed "in part".
// DuckDB does not participate: sandbox has no network; the database worker is the only output (connectors/database/README.md).
import { Refusal } from '@datacube/contracts-ts';
import type { LogicalColumn } from '@datacube/contracts-ts';

export const FEDERATED_MAX_ROWS = 100000;
/** Output column name = the LogicalColumn.name standard of the contract: which does not fit in it is refused before any SELECT in the external database. */
const OUTPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const STATEMENT_VERBS = new Set(['select', 'insert', 'update', 'delete', 'merge', 'create', 'drop', 'alter', 'truncate', 'replace', 'copy', 'grant', 'revoke', 'values', 'explain', 'describe', 'show', 'set', 'use']);
// Snowflake and BigQuery (slice 6): Snowflake quotes with double quotes and receives bind `?` (paramstyle qmark, bind on server); BigQuery cites with crash
// (GoogleSQL) and receives `%s`, which the client's DB-API converts into Query Typed Positional Parameters. Both LIMIT is going to the end.
export type FederatedDriver = 'postgresql' | 'mysql' | 'sqlserver' | 'oracle' | 'redshift' | 'synapse' | 'snowflake' | 'bigquery' | 'teradata';

interface Token { type: 'word' | 'id' | 'str' | 'num' | 'p'; value: string; start: number }

export interface FederatedPlan {
  /** Columns of the result, in the order of projection (exit name = aliases or column name). */
  columns: LogicalColumn[];
  /** Columns of the table that the projection reads in order (to mount the SELECT). */
  projection: Array<{ source: string; output: string }>;
  where: Predicate | null;
  orderBy: Array<{ column: string; direction: 'ASC' | 'DESC' }>;
  /** LIMIT requested by the person (already limited to the limit) or null = without LIMIT in the text (the limit + 1 is pushed to detect excess). */
  limit: number | null;
}

export type Literal = { kind: 'string'; value: string } | { kind: 'number'; text: string } | { kind: 'boolean'; value: boolean } | { kind: 'null' };
export type Predicate =
  | { op: 'and' | 'or'; items: Predicate[] }
  | { op: 'not'; item: Predicate }
  | { op: 'compare'; column: string; comparator: '=' | '<>' | '<' | '<=' | '>' | '>='; value: Literal }
  | { op: 'null'; column: string; negate: boolean }
  | { op: 'in'; column: string; negate: boolean; values: Literal[] }
  | { op: 'like'; column: string; negate: boolean; pattern: string };

const unsupported = (reason: string): Refusal => new Refusal(422, 'capability_unsupported', [{ field: 'body.sql', reason: 'unsupported' }], { errorClass: 'unsupported_statement', message: `[FOREIGN_TABLE_QUERY_UNSUPPORTED] Warehouse Federation runs a single SELECT over one foreign table with projection, filter, ORDER BY and LIMIT pushed down to the source. ${reason}` });
const KEYWORDS = new Set(['select', 'from', 'where', 'and', 'or', 'not', 'in', 'is', 'null', 'like', 'order', 'by', 'asc', 'desc', 'limit', 'as', 'true', 'false', 'distinct', 'join', 'inner', 'left', 'right', 'full', 'cross', 'outer', 'natural', 'on', 'using', 'group', 'having', 'union', 'except', 'intersect', 'offset', 'fetch', 'with', 'window', 'qualify']);

export function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i += 1; continue; }
    if (c === '/' && sql[i + 1] === '*') { const end = sql.indexOf('*/', i + 2); if (end < 0) throw unsupported('Unterminated comment.'); i = end + 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1, value = '';
      for (;;) {
        if (j >= sql.length) throw unsupported('Unterminated literal.');
        if (sql[j] === c) { if (sql[j + 1] === c) { value += c; j += 2; continue; } break; }
        value += sql[j]; j += 1;
      }
      tokens.push({ type: c === "'" ? 'str' : 'id', value, start: i });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c) || c === '.' && /[0-9]/.test(sql[i + 1] ?? '')) {
      const m = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?|^[0-9]+\.?/.exec(sql.slice(i))!;
      tokens.push({ type: 'num', value: m[0], start: i });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i))!;
      tokens.push({ type: 'word', value: m[0], start: i });
      i += m[0].length;
      continue;
    }
    const two = sql.slice(i, i + 2);
    if (['<>', '!=', '<=', '>='].includes(two)) { tokens.push({ type: 'p', value: two === '!=' ? '<>' : two, start: i }); i += 2; continue; }
    if ('(),.=<>*;'.includes(c)) { tokens.push({ type: 'p', value: c, start: i }); i += 1; continue; }
    throw unsupported(`Unexpected character "${c}".`);
  }
  return tokens;
}

class Parser {
  private pos = 0;
  private readonly tokens: Token[];
  private readonly table: { parts: string[]; columns: LogicalColumn[] };
  /** In fact, after FROM (or null): only he and the name of the table qualify columns. */
  private alias: { value: string; quoted: boolean } | null = null;
  private aliasKnown = false;
  constructor(tokens: Token[], table: { parts: string[]; columns: LogicalColumn[] }) { this.tokens = tokens; this.table = table; }
  private peek(offset = 0): Token | undefined { return this.tokens[this.pos + offset]; }
  private isWord(word: string, offset = 0): boolean { const t = this.peek(offset); return t?.type === 'word' && t.value.toLowerCase() === word; }
  private isP(value: string, offset = 0): boolean { const t = this.peek(offset); return t?.type === 'p' && t.value === value; }
  private next(): Token { const t = this.tokens[this.pos]; if (!t) throw unsupported('Unexpected end of statement.'); this.pos += 1; return t; }
  private expectWord(word: string): void { if (!this.isWord(word)) throw unsupported(`Expected ${word.toUpperCase()}.`); this.pos += 1; }
  private expectP(value: string): void { if (!this.isP(value)) throw unsupported(`Expected "${value}".`); this.pos += 1; }

  parse(): FederatedPlan {
    this.expectWord('select');
    if (this.isWord('distinct')) throw unsupported('DISTINCT is not pushed down.');
    const projection: Array<{ source: string; output: string }> = [];
    if (this.isP('*')) { this.pos += 1; for (const c of this.table.columns) projection.push({ source: c.name, output: c.name }); }
    else {
      for (;;) {
        const column = this.columnRef();
        let output = column;
        if (this.isWord('as')) { this.pos += 1; output = this.identifier('alias'); }
        else if (this.peek()?.type === 'id' || this.peek()?.type === 'word' && !KEYWORDS.has(this.peek()!.value.toLowerCase())) output = this.identifier('alias');
        if (!OUTPUT_NAME.test(output)) throw unsupported(`Output column name "${output}" is not valid: use letters, digits, _ . : or -, up to 128 characters.`);
        projection.push({ source: column, output });
        if (!this.isP(',')) break;
        this.pos += 1;
      }
    }
    if (new Set(projection.map(p => p.output.toLowerCase())).size !== projection.length) throw unsupported('Each output column needs a distinct name.');
    this.expectWord('from');
    this.tableRef();
    // The references of the projection were read before FROM: their qualifier is now conferred, with the alias declared.
    for (const q of this.pendingQualifiers) this.checkQualifier(q);
    this.pendingQualifiers = [];
    let where: Predicate | null = null;
    if (this.isWord('where')) { this.pos += 1; where = this.orExpr(); }
    const orderBy: FederatedPlan['orderBy'] = [];
    if (this.isWord('order')) {
      this.pos += 1; this.expectWord('by');
      for (;;) {
        const column = this.columnRef();
        let direction: 'ASC' | 'DESC' = 'ASC';
        if (this.isWord('asc')) this.pos += 1; else if (this.isWord('desc')) { this.pos += 1; direction = 'DESC'; }
        orderBy.push({ column, direction });
        if (!this.isP(',')) break;
        this.pos += 1;
      }
    }
    let limit: number | null = null;
    if (this.isWord('limit')) {
      this.pos += 1;
      const t = this.next();
      if (t.type !== 'num' || !/^[0-9]{1,9}$/.test(t.value)) throw unsupported('LIMIT takes a whole number.');
      limit = Math.min(Number(t.value), FEDERATED_MAX_ROWS);
    }
    if (this.isP(';')) this.pos += 1;
    if (this.pos !== this.tokens.length) throw unsupported(`Unexpected "${this.peek()!.value}" after the statement.`);
    const byName = new Map(this.table.columns.map(c => [c.name, c] as const));
    const columns: LogicalColumn[] = projection.map(p => ({ ...byName.get(p.source)!, name: p.output }));
    return { columns, projection, where, orderBy, limit };
  }

  private pendingQualifiers: Token[] = [];
  /** `s.id`: the qualifier must be the alias declared in FROM or the name of the table; undeclared aliases is refused. */
  private checkQualifier(q: Token): void {
    const tableName = this.table.parts[this.table.parts.length - 1]!;
    const matchesTable = q.type === 'id' ? q.value === tableName : q.value.toLowerCase() === tableName;
    const matchesAlias = this.alias !== null && (q.type === 'id' || this.alias.quoted ? q.value === this.alias.value : q.value.toLowerCase() === this.alias.value.toLowerCase());
    if (!matchesTable && !matchesAlias) throw unsupported(`Qualifier "${q.value}" is not the foreign table nor its alias.`);
  }
  private identifier(what: string): string {
    const t = this.next();
    if (t.type === 'id') return t.value;
    if (t.type === 'word' && !KEYWORDS.has(t.value.toLowerCase())) return t.value;
    throw unsupported(`Expected a ${what}.`);
  }

  /** Table column (`col`, `t.col`, `"Col"`): No home quotes without case distinction; the name returned is that of the discovered column. */
  private columnRef(): string {
    const start = this.pos;
    const parts: Token[] = [this.next()];
    while (this.isP('.')) { this.pos += 1; parts.push(this.next()); }
    const last = parts[parts.length - 1]!;
    if (last.type === 'word' && KEYWORDS.has(last.value.toLowerCase()) || last.type !== 'word' && last.type !== 'id') { this.pos = start; throw unsupported(`Only plain column references are pushed down (found "${last.value}").`); }
    if (parts.length > 2) throw unsupported('Qualify columns with the table alias only.');
    if (parts.length === 2) { const q = parts[0]!; if (q.type !== 'word' && q.type !== 'id') throw unsupported(`Qualifier "${q.value}" is not valid.`); if (this.aliasKnown) this.checkQualifier(q); else this.pendingQualifiers.push(q); }
    const quoted = last.type === 'id';
    const matches = this.table.columns.filter(c => quoted ? c.name === last.value : c.name.toLowerCase() === last.value.toLowerCase());
    if (matches.length === 0) throw unsupported(`Column "${last.value}" does not exist in the foreign table.`);
    if (matches.length > 1) throw unsupported(`Column "${last.value}" is ambiguous; quote it.`);
    return matches[0]!.name;
  }

  private tableRef(): void {
    const parts: Token[] = [this.next()];
    while (this.isP('.')) { this.pos += 1; parts.push(this.next()); }
    if (parts.some(p => p.type !== 'word' && p.type !== 'id')) throw unsupported('Expected the foreign table name after FROM.');
    const names = parts.map(p => p.type === 'id' ? p.value : p.value.toLowerCase());
    const expected = this.table.parts.slice(this.table.parts.length - names.length);
    if (names.length > 3 || names.join('.') !== expected.join('.')) throw unsupported('The statement must read exactly the resolved foreign table.');
    if (this.isWord('as')) { this.pos += 1; const t = this.peek()!; this.alias = { value: this.identifier('alias'), quoted: t.type === 'id' }; }
    else if (this.peek()?.type === 'id' || this.peek()?.type === 'word' && !KEYWORDS.has(this.peek()!.value.toLowerCase())) { const t = this.peek()!; this.alias = { value: this.identifier('alias'), quoted: t.type === 'id' }; }
    this.aliasKnown = true;
    if (this.isP(',') || this.isWord('join') || this.isWord('inner') || this.isWord('left') || this.isWord('right') || this.isWord('cross')) throw unsupported('Joins are not pushed down; query one foreign table at a time.');
  }

  private orExpr(): Predicate {
    const items = [this.andExpr()];
    while (this.isWord('or')) { this.pos += 1; items.push(this.andExpr()); }
    return items.length === 1 ? items[0]! : { op: 'or', items };
  }
  private andExpr(): Predicate {
    const items = [this.notExpr()];
    while (this.isWord('and')) { this.pos += 1; items.push(this.notExpr()); }
    return items.length === 1 ? items[0]! : { op: 'and', items };
  }
  private notExpr(): Predicate {
    if (this.isWord('not')) { this.pos += 1; return { op: 'not', item: this.notExpr() }; }
    if (this.isP('(')) { this.pos += 1; const inner = this.orExpr(); this.expectP(')'); return inner; }
    return this.comparison();
  }
  private literal(): Literal {
    const t = this.next();
    if (t.type === 'str') return { kind: 'string', value: t.value };
    if (t.type === 'num') { if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(t.value) || t.value.length > 40) throw unsupported(`Number "${t.value}" is not supported.`); return { kind: 'number', text: t.value }; }
    if (t.type === 'p' && t.value === '-' ) throw unsupported('Negative literals are not supported.');
    if (t.type === 'word') {
      const w = t.value.toLowerCase();
      if (w === 'true' || w === 'false') return { kind: 'boolean', value: w === 'true' };
      if (w === 'null') return { kind: 'null' };
    }
    throw unsupported(`Expected a literal value, found "${t.value}".`);
  }
  private comparison(): Predicate {
    // literal op column (e.g.: 10 < id) turns inverted literal op column.
    const t = this.peek();
    if (t && (t.type === 'str' || t.type === 'num' || t.type === 'word' && ['true', 'false', 'null'].includes(t.value.toLowerCase()))) {
      const value = this.literal();
      const op = this.next();
      const flipped: Record<string, '=' | '<>' | '<' | '<=' | '>' | '>='> = { '=': '=', '<>': '<>', '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
      if (op.type !== 'p' || !(op.value in flipped) || value.kind === 'null') throw unsupported('Compare a column with a literal.');
      return { op: 'compare', column: this.columnRef(), comparator: flipped[op.value]!, value };
    }
    const column = this.columnRef();
    if (this.isWord('is')) {
      this.pos += 1;
      let negate = false;
      if (this.isWord('not')) { this.pos += 1; negate = true; }
      this.expectWord('null');
      return { op: 'null', column, negate };
    }
    let negate = false;
    if (this.isWord('not')) { this.pos += 1; negate = true; }
    if (this.isWord('in')) {
      this.pos += 1; this.expectP('(');
      const values: Literal[] = [];
      for (;;) { const v = this.literal(); if (v.kind === 'null') throw unsupported('NULL inside IN is not supported.'); values.push(v); if (!this.isP(',')) break; this.pos += 1; }
      this.expectP(')');
      if (values.length > 1000) throw unsupported('IN lists are limited to 1000 values.');
      return { op: 'in', column, negate, values };
    }
    if (this.isWord('like')) {
      this.pos += 1;
      const v = this.literal();
      if (v.kind !== 'string') throw unsupported('LIKE takes a text pattern.');
      return { op: 'like', column, negate, pattern: v.value };
    }
    if (negate) throw unsupported('NOT applies to IN, LIKE or a parenthesized condition.');
    const op = this.next();
    if (op.type !== 'p' || !['=', '<>', '<', '<=', '>', '>='].includes(op.value)) throw unsupported(`Operator "${op.value}" is not pushed down.`);
    const value = this.literal();
    if (value.kind === 'null') throw unsupported('Use IS NULL to compare with NULL.');
    return { op: 'compare', column, comparator: op.value as '=' | '<>' | '<' | '<=' | '>' | '>=', value };
  }
}

/** Analyze the text of the person as a single SELECT on the solved foreign table (`parts` = [catalog, schema, table]). */
export function parseFederatedSelect(sql: string, table: { parts: string[]; columns: LogicalColumn[] }): FederatedPlan {
  if (sql.length > 65536) throw unsupported('The statement is too long.');
  const tokens = tokenize(sql);
  if (!tokens.length) throw unsupported('Empty statement.');
  return new Parser(tokens, table).parse();
}

/** First word of the text: written (INSERT, UPDATE, DELETE, MERGE, CREATE, DROP, ALTER, TRUNCATE...) is refused before any analysis. */
export function statementVerb(sql: string): string {
  try {
    const tokens = tokenize(sql);
    const first = tokens[0];
    if (!first) return '';
    if (first.type !== 'word' || first.value.toLowerCase() !== 'with') return first.value.toLowerCase();
    // WITH ... : the verb is the first command word outside the brackets of the CTEs (WITH x as (...) DELETE ... is written).
    let depth = 0;
    for (const t of tokens.slice(1)) {
      if (t.type === 'p' && t.value === '(') depth += 1;
      else if (t.type === 'p' && t.value === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && t.type === 'word' && STATEMENT_VERBS.has(t.value.toLowerCase())) return t.value.toLowerCase();
    }
    return 'with';
  } catch { return ''; }
}
export const WRITE_VERBS = new Set(['insert', 'update', 'delete', 'merge', 'create', 'drop', 'alter', 'truncate', 'replace', 'copy', 'grant', 'revoke', 'optimize', 'vacuum', 'restore', 'msck', 'refresh', 'analyze', 'comment', 'set', 'use']);

export const quoteIdentifier = (value: string, driver: FederatedDriver): string => {
  // Control (line break, tab, NUL...) never enters a quoted identifier: in BigQuery the exhaust crash does not cover everything, and in others it only confuses the database log.
  if (!value || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) throw unsupported('Invalid identifier.');
  if (driver === 'bigquery') return '`' + value.replaceAll('\\', '\\\\').replaceAll('`', '\\`') + '`';
  const mark = driver === 'mysql' ? '`' : '"';
  return mark + value.replaceAll(mark, mark + mark) + mark;
};

/** Mount the SELECT of the driver dialect with the text values in bind (`%s`; `:n` in Oracle; `?` in Snowflake and Teradata, which also uses `TOP n` instead of LIMIT and 1/0 in Booleans). Validated numbers and booleans come out online. */
export function renderFederatedSql(plan: FederatedPlan, source: { schema: string; table: string }, driver: FederatedDriver): { sql: string; args: Array<string | number | boolean> } {
  const q = (name: string) => quoteIdentifier(name, driver);
  const family: FederatedDriver = driver === 'redshift' ? 'postgresql' : driver === 'synapse' ? 'sqlserver' : driver;
  const args: Array<string | number | boolean> = [];
  const bind = (value: string): string => { args.push(value); return family === 'oracle' ? `:${args.length}` : family === 'snowflake' || family === 'teradata' ? '?' : '%s'; };
  const literal = (value: Literal): string => {
    if (value.kind === 'string') return bind(value.value);
    if (value.kind === 'number') return value.text;
    if (value.kind === 'boolean') return family === 'sqlserver' || family === 'oracle' || family === 'teradata' ? (value.value ? '1' : '0') : value.value ? 'TRUE' : 'FALSE';
    return 'NULL';
  };
  const render = (p: Predicate): string => {
    switch (p.op) {
      case 'and': return '(' + p.items.map(render).join(' AND ') + ')';
      case 'or': return '(' + p.items.map(render).join(' OR ') + ')';
      case 'not': return '(NOT ' + render(p.item) + ')';
      case 'compare': return `${q(p.column)} ${p.comparator} ${literal(p.value)}`;
      case 'null': return `${q(p.column)} IS ${p.negate ? 'NOT ' : ''}NULL`;
      case 'in': return `${q(p.column)} ${p.negate ? 'NOT ' : ''}IN (${p.values.map(literal).join(', ')})`;
      case 'like': return `${q(p.column)} ${p.negate ? 'NOT ' : ''}LIKE ${bind(p.pattern)}`;
    }
  };
  const limit = plan.limit === null ? FEDERATED_MAX_ROWS + 1 : plan.limit;
  const projection = plan.projection.map(p => p.source === p.output ? q(p.source) : `${q(p.source)} AS ${q(p.output)}`).join(', ');
  let sql = `SELECT ${family === 'sqlserver' ? `TOP (${limit}) ` : family === 'teradata' ? `TOP ${limit} ` : ''}${projection} FROM ${q(source.schema)}.${q(source.table)}`;
  if (plan.where) sql += ' WHERE ' + render(plan.where);
  if (plan.orderBy.length) sql += ' ORDER BY ' + plan.orderBy.map(o => `${q(o.column)} ${o.direction}`).join(', ');
  if (family === 'oracle') sql += ` FETCH FIRST ${limit} ROWS ONLY`;
  else if (family !== 'sqlserver' && family !== 'teradata') sql += ` LIMIT ${limit}`;
  return { sql, args };
}
