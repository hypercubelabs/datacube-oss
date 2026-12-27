import { isCivilDate, isUtcTimestamp } from '@datacube/catalog';
import { isValid, Refusal } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema, TypedValue } from '@datacube/contracts-ts';

export const zerobusBodyLimit = 256 * 1024;
const maxRows = 500;
const numericToken = Symbol('zerobus-number');
type NumericToken = { [numericToken]: string };
type JsonReviver = (key: string, value: unknown, context?: { source?: string }) => unknown;
const parseJson = JSON.parse as (text: string, reviver: JsonReviver) => unknown;
const invalid = () => new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);

/** Expand JSON numeric exponents without rounding a decimal or integer through a JS Number. */
function fixedNumber(text: string): string {
  const parts = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
  if (!parts) throw invalid();
  const [, sign, integral, fractional = '', exponent = '0'] = parts;
  const shift = Number(exponent);
  if (integral!.length + fractional.length > 80 || !Number.isInteger(shift) || Math.abs(shift) > 80) throw invalid();
  const digits = integral + fractional;
  const point = integral!.length + shift;
  const padded = digits.padStart(digits.length + Math.max(0, -point), '0').padEnd(Math.max(point, digits.length), '0');
  const whole = padded.slice(0, Math.max(0, point)).replace(/^0+(?=\d)/, '') || '0';
  const fraction = padded.slice(Math.max(0, point)).replace(/0+$/, '');
  return (whole === '0' && !fraction ? '' : sign) + whole + (fraction ? '.' + fraction : '');
}

function convert(column: LogicalColumn, raw: unknown): TypedValue {
  if (raw === null || raw === undefined) {
    if (!column.nullable) throw invalid();
    return { type: 'null', value: null };
  }
  const type = column.type;
  const token = typeof raw === 'object' && numericToken in raw ? (raw as NumericToken)[numericToken] : undefined;
  let value: TypedValue;
  switch (type) {
    case 'string':
      if (typeof raw !== 'string' || raw.includes('\u0000')) throw invalid();
      value = { type, value: raw };
      break;
    case 'boolean':
      if (typeof raw !== 'boolean') throw invalid();
      value = { type, value: raw };
      break;
    case 'integer': {
      if (token === undefined && typeof raw !== 'string') throw invalid();
      const text = fixedNumber(token ?? raw as string);
      if (text.includes('.') || BigInt(text) < -(1n << 63n) || BigInt(text) >= 1n << 63n) throw invalid();
      value = { type, value: text };
      break;
    }
    case 'decimal': {
      if (token === undefined && typeof raw !== 'string') throw invalid();
      const text = fixedNumber(token ?? raw as string);
      const [integer, fraction = ''] = text.replace(/^-/, '').split('.');
      const scale = column.scale ?? 0;
      if ((integer === '0' ? 0 : integer!.length) > (column.precision ?? 0) - scale || fraction.length > scale) throw invalid();
      value = { type, value: text };
      break;
    }
    case 'date':
      if (typeof raw !== 'string' || !isCivilDate(raw)) throw invalid();
      value = { type, value: raw };
      break;
    case 'timestamp':
      if (typeof raw !== 'string' || !isUtcTimestamp(raw) || /\.\d{7,}Z$/.test(raw) || !column.timezone) throw invalid();
      value = { type, value: raw, timezone: column.timezone };
      break;
    case 'binary':
      if (typeof raw !== 'string' || Buffer.from(raw, 'base64').toString('base64') !== raw) throw invalid();
      value = { type, encoding: 'base64', value: raw };
      break;
    case 'double':
    case 'geometry':
      throw new Refusal(422, 'capability_unsupported');
  }
  if (!isValid('TypedValue', value)) throw invalid();
  return value;
}

export function zerobusRows(bytes: Buffer, schema: LogicalSchema): TypedValue[][] {
  if (!bytes.length || bytes.length > zerobusBodyLimit) throw invalid();
  if (schema.columns.some(column => column.type === 'geometry' || column.type === 'double' ||
      column.type === 'timestamp' && column.timezone !== 'UTC' ||
      column.type === 'decimal' && (column.precision ?? 0) > 18)) throw new Refusal(422,'capability_unsupported');
  let batch: unknown;
  try {
    batch = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value, context) => {
      if (typeof value !== 'number') return value;
      if (!context?.source) throw invalid();
      return { [numericToken]: context.source };
    });
  } catch {
    throw invalid();
  }
  if (!Array.isArray(batch) || !batch.length || batch.length > maxRows) throw invalid();
  const names = new Set(schema.columns.map(column => column.name));
  return batch.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row) || numericToken in row ||
        Object.keys(row).some(name => !names.has(name))) throw invalid();
    return schema.columns.map(column => convert(column, Object.hasOwn(row, column.name) ? row[column.name] : undefined));
  });
}
