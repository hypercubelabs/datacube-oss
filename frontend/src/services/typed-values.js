// Typed values of the v1 contract (TypedValue), built from what a person types and read back to text. Pure, so a test can validate them.
import {phrase} from '../core/i18n.js';
export const FILTER_TYPES = Object.freeze(['string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = text => DATE.test(text) && !Number.isNaN(Date.parse(text + 'T00:00:00Z')) && new Date(text + 'T00:00:00Z').toISOString().slice(0, 10) === text;
const LABEL = {string: 'text', integer: phrase('a whole number'), decimal: 'a number', double: 'a number', boolean: phrase('true or false'), date: 'a date (YYYY-MM-DD)', timestamp: phrase('a date and time (YYYY-MM-DD HH:MM)')};
export const typeLabel = type => LABEL[type] ?? type;
// Text typed by a person -> TypedValue. Timestamps are read and kept in UTC.
export function toTyped(type, text) {
  const raw = String(text ?? ''), value = raw.trim(), fail = () => { throw new Error(phrase`Enter ${typeLabel(type)}.`); };
  if (type === 'string') return {type, value: raw};
  if (type === 'integer') { if (!/^-?(0|[1-9][0-9]*)$/.test(value)) fail(); return {type, value}; }
  if (type === 'decimal') { if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value) || value.length > 128) fail(); return {type, value}; }
  if (type === 'double') { if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(value) || value.length > 32 || !Number.isFinite(Number(value))) fail(); return {type, value}; }
  if (type === 'boolean') { if (value !== 'true' && value !== 'false') fail(); return {type, value: value === 'true'}; }
  if (type === 'date') { if (!validDate(value)) fail(); return {type, value}; }
  if (type === 'timestamp') {
    const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
    if (!match || !validDate(match[1]) || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4] ?? 0) > 59) fail();
    return {type, value: `${match[1]}T${match[2]}:${match[3]}:${match[4] ?? '00'}Z`, timezone: 'UTC'};
  }
  throw new Error(phrase('This type is not available.'));
}
// TypedValue -> text for an input.
export function fromTyped(typed) {
  if (!typed || typed.type === 'null' || typed.value === null || typed.value === undefined) return '';
  if (typed.type === 'timestamp') return String(typed.value).replace('T', ' ').replace(/(:\d{2})?Z$/, '').slice(0, 16);
  return String(typed.value);
}
