// Derived properties: a FECHADO set of deterministic functions (without free expression, without user code). The contract only saves
// the expression digest (`expressionDigest`); the definition stays in the type. Derivada is recomputed by projection and each
// operational writing, and never accepts writing (see protocols.ts).
import { digest } from '@datacube/contracts-ts';
import type { LogicalColumn, TypedValue } from '@datacube/contracts-ts';

export const derivationFunctions = ['days_between', 'is_after'] as const;
export type DerivationFunction = (typeof derivationFunctions)[number];

export interface Derivation {
  function: DerivationFunction;
  /** The two operands, property names of the same type (never another derivative). */
  arguments: readonly [string, string];
}

/** Logical type of the result of each function. */
export const derivationResult: Record<DerivationFunction, LogicalColumn['type']> = { days_between: 'integer', is_after: 'boolean' };
/** Guys who operate on them can have it. */
export const derivationOperands: ReadonlySet<string> = new Set(['date', 'timestamp']);

export const expressionDigestOf = (derivation: Derivation): string => digest({ function: derivation.function, arguments: derivation.arguments });

export const nullValue: TypedValue = { type: 'null', value: null };

function instant(value: TypedValue | undefined): number | null {
  if (!value || (value.type !== 'date' && value.type !== 'timestamp')) return null;
  const parsed = Date.parse(value.value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Calculates the derivative over the already known properties. Operating absent or null gives null (never zero or false). */
export function derive(derivation: Derivation, properties: Record<string, TypedValue>): TypedValue {
  const a = instant(properties[derivation.arguments[0]]);
  const b = instant(properties[derivation.arguments[1]]);
  if (a === null || b === null) return nullValue;
  if (derivation.function === 'days_between') return { type: 'integer', value: String(Math.trunc((b - a) / 86_400_000)) };
  return { type: 'boolean', value: a > b };
}
