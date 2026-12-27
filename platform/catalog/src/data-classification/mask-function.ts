// System mask function equivalent to system.data_classification.mask_value of the reference, for the "New policy" of the classification.
// Text -> sha256 in hexadecimal; boolean -> false; integer -> 0; decimal -> 0; floating point -> 0.0; date -> 1970-01-01;
// timestamp -> 1970-01-01 00:00:00 UTC; the other types (binary, geometry) -> NULL.
import type { TypedValue } from '@datacube/contracts-ts';
import type { SqlPolicyFunction } from '../data-policies.ts';
import { parsePolicyExpression, type Expression } from '../policy-expression.ts';

export const systemMaskFunctionName = 'system.data_classification.mask_value';
export const systemMaskFunction: Omit<SqlPolicyFunction, 'ref'> & { ref: { kind: 'function'; id: string; version: string } } = {
  ref: { kind: 'function', id: systemMaskFunctionName, version: '1' },
  parameters: ['value'], expression: 'value', returnType: 'string', digest: 'sha256:' + '0'.repeat(63) + '1',
};
const literal = (value: TypedValue): Expression => ({ kind: 'literal', value });
/** Column-type mask expression, mounted as already typed node (textual language has no date literals and timestamp). */
export function maskExpressionFor(type: string): Expression {
  switch (type) {
    case 'string': return parsePolicyExpression('sha256(value)');
    case 'boolean': return literal({ type: 'boolean', value: false });
    case 'integer': return literal({ type: 'integer', value: '0' });
    case 'decimal': return literal({ type: 'decimal', value: '0' });
    case 'double': return literal({ type: 'double', value: '0.0' });
    case 'date': return literal({ type: 'date', value: '1970-01-01' });
    case 'timestamp': return literal({ type: 'timestamp', value: '1970-01-01T00:00:00.000000Z', timezone: 'UTC' });
    default: return literal({ type: 'null', value: null });
  }
}
export const isSystemMask = (id: string | undefined): boolean => id === systemMaskFunctionName;

/** System function line for GET/LIST of /v1/functions (catalog system, schema data_classification); anyone with access to the catalog to run. */
export const systemMaskCatalogFunction = {
  name: systemMaskFunctionName, catalog: 'system', schema: 'data_classification', comment: 'Masks a classified column: sha256 for text, 0 for numbers, false for booleans, 1970-01-01 for dates; other types become NULL.',
  parameters: [{ name: 'value', type: 'string' as const }], returnType: 'string' as const, language: 'sql' as const, body: 'sha256(value)', deterministic: true,
  owner: null, revision: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};
export const isSystemFunctionSpace = (catalog: string, schema: string): boolean => catalog === 'system' && schema === 'data_classification';
