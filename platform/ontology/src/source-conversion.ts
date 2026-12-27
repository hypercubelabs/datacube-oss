// DAT-248 (ONT-04): Base type of property coming from source. As in Foundry's Ontology Manager, the property may have a different base type
// than the column when conversion is secure: any simple value turns text, whole turns decimal or double, decimal turns double or other decimal,
// date turns date and time (meia-noite UTC), date and time turns date (the day in the spindle) or changes spindle. The rest is rejected in the
// definition (text does not turn number, decimal does not turn integer, rich type does not change). The projection converts each value; a value that does not fit in the new type
// (decimal greater than accuracy) refuses the line, and the version that requested the exchange is refused before publishing (types.ts).
import type { OntologyColumn, TypedValue } from '@datacube/contracts-ts';
import { sameOntologyShape } from './rich-columns.ts';

type ColumnShape = Pick<OntologyColumn, 'type'> & { timezone?: string };
const SIMPLE = new Set(['string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp']);
const TARGETS: Record<string, readonly string[]> = {
  string: ['string'],
  integer: ['string', 'decimal', 'double'],
  decimal: ['string', 'decimal', 'double'],
  double: ['string'],
  boolean: ['string'],
  date: ['string', 'timestamp'],
  timestamp: ['string', 'date', 'timestamp'],
};

/** The source column can turn the property (same shape, or safe conversion). */
export function convertibleSource(source: OntologyColumn, target: OntologyColumn): boolean {
  if (sameOntologyShape(source, target)) return true;
  return SIMPLE.has(source.type) && (TARGETS[source.type] ?? []).includes(target.type);
}

/** The property needs conversion (the shape differs from the column). */
export const needsConversion = (source: OntologyColumn, target: OntologyColumn): boolean => !sameOntologyShape(source, target);

/** Civil day of an instant in the given spindle (invalid fuso uses UTC). */
function dayIn(instant: string, timezone: string | undefined): string {
  if (!timezone || timezone === 'UTC') return instant.slice(0, 10);
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(instant));
    const part = (kind: string) => parts.find(p => p.type === kind)?.value ?? '';
    return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
  } catch {
    return instant.slice(0, 10);
  }
}

/**
 * * Converts a column value to the property type. Returns null when the value does not convert (projection refuses row). Null
 * value remains null; column with the same form returns the value itself.
 */
export function convertSourceValue(source: OntologyColumn, target: OntologyColumn, value: TypedValue): TypedValue | null {
  if (value.type === 'null' || !needsConversion(source, target)) return value;
  if (value.type !== source.type) return null;
  const to = target as ColumnShape;
  switch (target.type) {
    case 'string':
      if (value.type === 'boolean') return { type: 'string', value: value.value ? 'true' : 'false' };
      if (['integer', 'decimal', 'double', 'date', 'timestamp'].includes(value.type)) return { type: 'string', value: String(value.value) };
      return null;
    case 'decimal':
      return value.type === 'integer' || value.type === 'decimal' ? { type: 'decimal', value: value.value } : null;
    case 'double': {
      if (value.type !== 'integer' && value.type !== 'decimal') return null;
      const number = Number(value.value);
      return Number.isFinite(number) ? { type: 'double', value: String(number) } : null;
    }
    case 'date':
      return value.type === 'timestamp' ? { type: 'date', value: dayIn(value.value, (source as ColumnShape).timezone ?? value.timezone) } : null;
    case 'timestamp':
      if (value.type === 'date') return { type: 'timestamp', value: `${value.value}T00:00:00Z`, timezone: to.timezone ?? 'UTC' };
      if (value.type === 'timestamp') return { type: 'timestamp', value: value.value, timezone: to.timezone ?? value.timezone };
      return null;
    default:
      return null;
  }
}
