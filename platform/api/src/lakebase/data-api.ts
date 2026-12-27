// Datacube Database Data API (DAT-248, CMP-05): PostgREST read subset. Here only the query string is interpreted; schema names, table and
// column are checked in the project database catalog (host.ts) and values always travel as parameters.
export const DATA_API_MAX_LIMIT = 1000;
export const DATA_API_DEFAULT_LIMIT = 100;
export const FILTER_OPS = ['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'like', 'ilike', 'is', 'in'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export type DataApiFilter = { column: string; op: FilterOp; value: string | null | boolean | string[] };
export type DataApiOrder = { column: string; direction: 'asc' | 'desc'; nulls: 'first' | 'last' | null };
export interface DataApiQuery { select: string[] | null; order: DataApiOrder[]; filters: DataApiFilter[]; limit: number; offset: number }
/** Refusal of a malformed (400) or non-existent name (400/404) cheese. */
export class DataApiRefusal extends Error {
  readonly status: 400 | 404;
  constructor(status: 400 | 404, message: string) { super(message); this.status = status; }
}
const RESERVED = new Set(['select', 'order', 'limit', 'offset']);
const MAX_FILTERS = 20, MAX_SELECT = 100, MAX_ORDER = 10, MAX_IN = 200;
const bad = (message: string): never => { throw new DataApiRefusal(400, message); };
const last = (value: string | string[] | undefined): string | undefined => Array.isArray(value) ? value[value.length - 1] : value;
const nat = (name: string, raw: string | undefined, fallback: number, max: number): number => {
  if (raw === undefined) return fallback;
  if (!/^[0-9]{1,9}$/.test(raw)) return bad(`"${name}" must be a non-negative integer.`);
  const n = Number(raw);
  if (n > max) return bad(`"${name}" cannot be greater than ${max}.`);
  return n;
};
/** Column names: text between double quotation marks ("a,b") or simple; the rest of the list separates by comma. */
function splitList(text: string, what: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i <= text.length) {
    let item = '';
    if (text[i] === '"') {
      i++;
      for (;;) {
        if (i >= text.length) return bad(`${what}: unterminated quote.`);
        if (text.charCodeAt(i) === 92 && i + 1 < text.length) { item += text[i + 1]; i += 2; continue; }
        if (text[i] === '"') { i++; break; }
        item += text[i++];
      }
      if (i < text.length && text[i] !== ',') return bad(`${what}: unexpected text after a quote.`);
    } else {
      while (i < text.length && text[i] !== ',') item += text[i++];
    }
    out.push(item);
    i++;
  }
  return out;
}
export function parseDataApiQuery(query: Record<string, string | string[] | undefined>): DataApiQuery {
  const limit = nat('limit', last(query.limit), DATA_API_DEFAULT_LIMIT, DATA_API_MAX_LIMIT);
  if (limit < 1) bad('"limit" must be at least 1.');
  const offset = nat('offset', last(query.offset), 0, 1_000_000_000);
  let select: string[] | null = null;
  const rawSelect = last(query.select);
  if (rawSelect !== undefined && rawSelect !== '*') {
    select = [...new Set(splitList(rawSelect, 'select'))];
    if (!select.length || select.some(c => !c)) bad('"select" must list column names or *.');
    if (select.length > MAX_SELECT) bad(`"select" can list at most ${MAX_SELECT} columns.`);
  }
  const order: DataApiOrder[] = [];
  const rawOrder = last(query.order);
  if (rawOrder !== undefined) {
    for (const item of splitList(rawOrder, 'order')) {
      const m = /^(.+?)(?:\.(asc|desc))?(?:\.(nullsfirst|nullslast))?$/s.exec(item);
      if (!m || !m[1]) { bad('"order" items look like column.asc or column.desc.'); continue; }
      order.push({ column: m[1], direction: m[2] === 'desc' ? 'desc' : 'asc', nulls: m[3] === 'nullsfirst' ? 'first' : m[3] === 'nullslast' ? 'last' : null });
    }
    if (order.length > MAX_ORDER) bad(`"order" can have at most ${MAX_ORDER} items.`);
  }
  const filters: DataApiFilter[] = [];
  for (const [column, raw] of Object.entries(query)) {
    if (RESERVED.has(column) || raw === undefined) continue;
    for (const text of Array.isArray(raw) ? raw : [raw]) {
      const dot = text.indexOf('.');
      const op = dot < 0 ? '' : text.slice(0, dot), value = dot < 0 ? '' : text.slice(dot + 1);
      if (!(FILTER_OPS as readonly string[]).includes(op)) { bad(`Filter on "${column}": use column=operator.value with operator one of ${FILTER_OPS.join(', ')}.`); continue; }
      if (op === 'is') {
        if (value === 'null') filters.push({ column, op: 'is', value: null });
        else if (value === 'true' || value === 'false') filters.push({ column, op: 'is', value: value === 'true' });
        else bad(`Filter on "${column}": "is" accepts null, true or false.`);
      } else if (op === 'in') {
        if (!value.startsWith('(') || !value.endsWith(')')) { bad(`Filter on "${column}": "in" looks like in.(a,b,c).`); continue; }
        const inner = value.slice(1, -1);
        const values = inner === '' ? [] : splitList(inner, `Filter on "${column}"`);
        if (values.length > MAX_IN) bad(`Filter on "${column}": "in" accepts at most ${MAX_IN} values.`);
        filters.push({ column, op: 'in', value: values });
      } else filters.push({ column, op: op as FilterOp, value: op === 'like' || op === 'ilike' ? value.replaceAll('*', '%') : value });
    }
  }
  if (filters.length > MAX_FILTERS) bad(`At most ${MAX_FILTERS} filters per request.`);
  return { select, order, filters, limit, offset };
}
