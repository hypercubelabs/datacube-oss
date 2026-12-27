import {cliText} from './strings.ts';
import { readFileSync } from 'node:fs';
import type { Ctx } from './types.ts';

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export interface Column<T> {
  header: string;
  get: (row: T) => unknown;
}

const show = (value: unknown): string => {
  if (value === undefined || value === null || value === '') return '-';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

/** Simple table: capital header, aligned columns, two space columns between them. */
export function renderTable<T>(rows: readonly T[], columns: readonly Column<T>[]): string {
  const cells = rows.map(r => columns.map(c => show(c.get(r))));
  const widths = columns.map((c, i) => Math.max(c.header.length, ...cells.map(row => row[i]!.length)));
  const line = (values: string[]) => values.map((v, i) => (i === values.length - 1 ? v : v.padEnd(widths[i]!))).join('  ').trimEnd();
  return [line(columns.map(c => c.header.toUpperCase())), ...cells.map(line)].join('\n');
}

/** Object as pairs "field value"; nested values come out in compact JSON. */
export function renderObject(obj: Record<string, unknown>): string {
  const keys = Object.keys(obj);
  const width = Math.max(0, ...keys.map(k => k.length));
  return keys.map(k => `${k.padEnd(width)}  ${show(obj[k])}`).join('\n');
}

export const printJson = (ctx: Ctx, value: unknown): void => ctx.out.stdout(`${JSON.stringify(value, null, 2)}\n`);

/** List: JSON (array) with `-o json`, table in text. */
export function printList<T>(ctx: Ctx, rows: readonly T[], columns: readonly Column<T>[]): void {
  if (ctx.globals.output === 'json') return printJson(ctx, rows);
  ctx.out.stdout(rows.length ? `${renderTable(rows, columns)}\n` : cliText.empty2);
}

/** Print an object as JSON with `-o json` or as field/value pairs in text mode. If supplied, `fields` selects and orders the fields. */
export function printObject(ctx: Ctx, obj: unknown, fields?: readonly (string | [string, (o: any) => unknown])[]): void {
  if (ctx.globals.output === 'json') return printJson(ctx, obj);
  const o = (obj ?? {}) as Record<string, unknown>;
  const flat: Record<string, unknown> = {};
  if (fields) for (const f of fields) typeof f === 'string' ? (flat[f] = o[f]) : (flat[f[0]] = f[1](o));
  else Object.assign(flat, o);
  ctx.out.stdout(`${renderObject(flat)}\n`);
}

const camel = (k: string): string => k.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
/** User defined values: inside keys are not touched. */
const OPAQUE_KEYS = new Set(['parameters', 'parameterDefaults', 'parameter_defaults']);

/** Convert snake_case keys (Databricks names) to camelCase (Datacube API names), at any depth. */
export function camelizeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelizeKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [camel(k), OPAQUE_KEYS.has(k) ? v : camelizeKeys(v)]));
  }
  return value;
}

/**
 * * `--json '<json>'` or `--json @arquivo.json`, as in Databricks. By default snake_case keys have seen camelCase
 * (catalog_name turns catalogName); `camelize: false` delivers the raw body (api command).
 */
export function readJsonFlag(value: string | boolean | (string | boolean)[] | undefined, options: { camelize?: boolean } = {}): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new UsageError(cliText.jsonRequiresAValueJsonOrFile);
  let text = value;
  if (value.startsWith('@')) {
    try {
      text = readFileSync(value.slice(1), 'utf8');
    } catch (e) {
      throw new UsageError(`${cliText.couldNotRead}${value.slice(1)}: ${(e as Error).message}`);
    }
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(cliText.expectedAJsonObject);
    return (options.camelize === false ? parsed : camelizeKeys(parsed)) as Record<string, unknown>;
  } catch (e) {
    throw new UsageError(`${cliText.invalidJson}${(e as Error).message}`);
  }
}

/** Duration in seconds (`90`) or with unit (`30s`, `5m`, `2h`); returns milliseconds. */
export function parseDuration(text: string | undefined, fallbackMs: number): number {
  if (text === undefined) return fallbackMs;
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(text.trim());
  if (!m) throw new UsageError(`${cliText.invalidDuration}${text}${cliText.use9030s5mOr2h}`);
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[2] ?? 's']!;
  return Math.round(Number(m[1]) * unit);
}

export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Read the requested limit (`--limit`) for SDK. */
export function limitOptions(ctx: Ctx): { limit?: number; maxItems?: number } {
  const raw = str(ctx.flags.limit);
  if (raw === undefined) return {};
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(cliText.limitMustBeAnIntegerGreaterThan);
  return { limit: n, maxItems: n };
}

export const limitOption = { type: 'string', description: cliText.maximumNumberOfItemsToList } as const;
export const jsonOption = { type: 'string', description: cliText.jsonBodyJsonOrFileJson } as const;
