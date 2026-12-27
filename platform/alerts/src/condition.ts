import { digest, Refusal } from '@datacube/contracts-ts';
import type { AlertCondition, LogicalSchema, TypedValue } from '@datacube/contracts-ts';

type Aggregation = NonNullable<AlertCondition['aggregation']>;
export type EmptyResultState = 'ok' | 'triggered' | 'error';
/** Result lines (all pages read) and schema; evaluation never saves values, only the digest of the value evaluated. */
export interface ResultRows { schema: LogicalSchema; rows: TypedValue[][] }
export interface Evaluation { status: 'ok' | 'triggered'; triggered: boolean; valueDigest: string | null; value: TypedValue | null; threshold: TypedValue | null }

const invalid = () => new Refusal(422, 'capability_unsupported', [{ field: 'condition', reason: 'unsupported' }]);
const ORDERED = ['>', '<', '>=', '<='];
const NUMERIC_ONLY: Aggregation[] = ['sum', 'avg', 'median', 'min', 'max', 'stddev'];
const UNCOMPARABLE = ['binary', 'geometry', 'timestamp', 'null', 'struct', 'array', 'media', 'attachment'];
const isNull = (value: TypedValue | null | undefined) => !value || value.type === 'null';
type Num = { coefficient: bigint; scale: number } | { float: number };
function numeric(value: TypedValue): Num | null {
  if (value.type === 'double') { const n = Number(value.value); if (!Number.isFinite(n)) throw invalid(); return { float: n }; }
  if (value.type !== 'integer' && value.type !== 'decimal') return null;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.value);
  if (!match || value.value.length > 128) throw invalid();
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  return { coefficient: BigInt(`${match[1]}${match[2]}${fraction}`), scale: fraction.length };
}
const asFloat = (n: Num) => 'float' in n ? n.float : Number(n.coefficient) / 10 ** n.scale;
function compareNum(a: Num, b: Num): number {
  if ('float' in a || 'float' in b) { const x = asFloat(a), y = asFloat(b); return x < y ? -1 : x > y ? 1 : 0; }
  const scale = Math.max(a.scale, b.scale);
  const x = a.coefficient * 10n ** BigInt(scale - a.scale), y = b.coefficient * 10n ** BigInt(scale - b.scale);
  return x < y ? -1 : x > y ? 1 : 0;
}
function exactValue(coefficient: bigint, scale: number): TypedValue {
  const negative = coefficient < 0n, digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, '0');
  const sign = negative ? '-' : '';
  return scale ? { type: 'decimal', value: `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}` } : { type: 'integer', value: `${sign}${digits}` };
}
const double = (n: number): TypedValue => { if (!Number.isFinite(n)) throw invalid(); return { type: 'double', value: String(n) }; };
function fingerprint(value: TypedValue): string {
  const n = isNull(value) ? null : numeric(value);
  return digest(n && !('float' in n) ? { coefficient: n.coefficient.toString(), scale: n.scale } : value);
}

/** Refusal condition that the evaluator does not know how to decide: absent value, type without order to > >= <=, or fixed limit and column of limit together. */
export function validateCondition(condition: AlertCondition): void {
  const { operator, value, threshold } = condition;
  if (operator === 'changed' || operator === 'is_null' || operator === 'is_not_null') { if (value !== null || threshold) throw invalid(); return; }
  if (threshold) { if (value !== null) throw invalid(); return; }
  if (value === null || UNCOMPARABLE.includes(value.type)) throw invalid();
  if (ORDERED.includes(operator) && !numeric(value)) throw invalid();
}

/** The value of the aggregated column on all rows ("First row" is the first). Nulls are outside the aggregates, as in SQL. */
export function aggregate(result: ResultRows, column: string, aggregation: Aggregation = 'first'): TypedValue | null {
  const index = result.schema.columns.findIndex(c => c.name === column);
  if (index < 0) throw invalid();
  const all = result.rows.map(row => row[index]);
  if (all.some(v => v === undefined)) throw invalid();
  if (aggregation === 'first') return all[0] ?? null;
  const values = (all as TypedValue[]).filter(v => !isNull(v));
  if (aggregation === 'count') return { type: 'integer', value: String(values.length) };
  if (aggregation === 'count_distinct') return { type: 'integer', value: String(new Set(values.map(fingerprint)).size) };
  if (!NUMERIC_ONLY.includes(aggregation)) throw invalid();
  const nums = values.map(v => { const n = numeric(v); if (!n) throw invalid(); return n; });
  if (!nums.length) return null;
  if (aggregation === 'min' || aggregation === 'max') {
    let best = 0;
    for (let i = 1; i < nums.length; i++) { const c = compareNum(nums[i]!, nums[best]!); if (aggregation === 'min' ? c < 0 : c > 0) best = i; }
    return values[best]!;
  }
  if (aggregation === 'sum') {
    if (nums.some(n => 'float' in n)) return double(nums.reduce((a, n) => a + asFloat(n), 0));
    const exact = nums as { coefficient: bigint; scale: number }[], scale = Math.max(...exact.map(n => n.scale));
    return exactValue(exact.reduce((a, n) => a + n.coefficient * 10n ** BigInt(scale - n.scale), 0n), scale);
  }
  const floats = nums.map(asFloat);
  if (aggregation === 'avg') return double(floats.reduce((a, b) => a + b, 0) / floats.length);
  if (aggregation === 'median') { const s = [...floats].sort((a, b) => a - b), m = s.length >> 1; return double(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2); }
  // sample stddev (n-1), such as Spark SQL stddev; with one line there is only no deviation.
  if (floats.length < 2) return null;
  const mean = floats.reduce((a, b) => a + b, 0) / floats.length;
  return double(Math.sqrt(floats.reduce((a, b) => a + (b - mean) ** 2, 0) / (floats.length - 1)));
}

function compare(operator: AlertCondition['operator'], left: TypedValue | null, right: TypedValue | null): boolean {
  // Null value does not satisfy order comparison or equality, as in SQL; "is NULL" and "is not NULL" are the operators for it.
  if (isNull(left) || isNull(right)) return operator === '!=' && isNull(left) !== isNull(right);
  const a = numeric(left!), b = numeric(right!);
  let comparison: number;
  if (a && b) comparison = compareNum(a, b);
  else {
    if (ORDERED.includes(operator) || left!.type !== right!.type) throw invalid();
    comparison = digest(left) === digest(right) ? 0 : 1;
  }
  switch (operator) {
    case '>': return comparison > 0;
    case '<': return comparison < 0;
    case '>=': return comparison >= 0;
    case '<=': return comparison <= 0;
    case '=': return comparison === 0;
    case '!=': return comparison !== 0;
    default: throw invalid();
  }
}

/**
 * * Evaluates the condition over the result, such as the reference alert editor: aggregates the column (First row = first row), compares
 * it with the fixed value (Static Value) or the limit column aggregate and applies the empty result status (without
 * it, empty result is error). `changed` compares the digest of the value with that of the previous evaluation; the first form the reference.
 */
export function evaluate(condition: AlertCondition, result: ResultRows, previous: string | null, empty: EmptyResultState = 'error'): Evaluation {
  if (result.rows.length === 0) {
    if (empty === 'error') throw invalid();
    return { status: empty, triggered: empty === 'triggered', valueDigest: null, value: null, threshold: null };
  }
  const value = aggregate(result, condition.column, condition.aggregation ?? 'first');
  const valueDigest = fingerprint(value ?? { type: 'null', value: null });
  const done = (triggered: boolean, threshold: TypedValue | null = null): Evaluation => ({ status: triggered ? 'triggered' : 'ok', triggered, valueDigest, value, threshold });
  if (condition.operator === 'changed') return done(previous !== null && previous !== valueDigest);
  if (condition.operator === 'is_null') return done(isNull(value));
  if (condition.operator === 'is_not_null') return done(!isNull(value));
  const threshold = condition.threshold ? aggregate(result, condition.threshold.column, condition.threshold.aggregation ?? 'first') : condition.value;
  if (!condition.threshold && isNull(threshold)) throw invalid();
  return done(compare(condition.operator, value, threshold), threshold);
}
