// LogicalSchema: Structural validation and compatible evolution between two versions of a dataset.
// Compatible: New column ANULABLE, column that goes from mandatory to annulable, decimal with greater precision and
// the same scale. All the rest (remove, rename, change type, scale, timezone or CRS, make a column mandatory,
// add mandatory column) requires a new version of the dataset with consumer analysis (semantics.md) and is
// refused with Problem 422 `capability_unsupported`. Rename appears as removal + addition: it is also refused.
import { Refusal, assertValid, ContractViolation } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema } from '@datacube/contracts-ts';

export type SchemaChangeKind = 'added' | 'removed' | 'type_changed' | 'scale_changed' | 'precision_narrowed' | 'timezone_changed' | 'crs_changed' | 'nullability_tightened' | 'added_required' | 'widened' | 'relaxed' | 'schema_version_reused';

export interface SchemaChange {
  column: string;
  kind: SchemaChangeKind;
  compatible: boolean;
}

export interface SchemaEvolution {
  compatible: boolean;
  changes: SchemaChange[];
}

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

/** Validates LogicalSchema against contract and semantic rules (single names; scale no greater than accuracy). */
export function assertLogicalSchema(value: unknown, field = 'schema'): LogicalSchema {
  let schema: LogicalSchema;
  try {
    schema = assertValid<LogicalSchema>('LogicalSchema', value as LogicalSchema);
  } catch (error) {
    if (error instanceof ContractViolation) throw invalid(field);
    throw error;
  }
  const names = new Set<string>();
  for (const column of schema.columns) {
    if (names.has(column.name)) throw invalid(field);
    names.add(column.name);
    if (column.type === 'decimal' && (column.scale ?? 0) > (column.precision ?? 0)) throw invalid(field);
  }
  return schema;
}

function compareColumn(before: LogicalColumn, after: LogicalColumn): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const name = before.name;
  if (before.type !== after.type) return [{ column: name, kind: 'type_changed', compatible: false }];
  if (before.type === 'decimal') {
    if ((before.scale ?? 0) !== (after.scale ?? 0)) changes.push({ column: name, kind: 'scale_changed', compatible: false });
    else if ((after.precision ?? 0) < (before.precision ?? 0)) changes.push({ column: name, kind: 'precision_narrowed', compatible: false });
    else if ((after.precision ?? 0) > (before.precision ?? 0)) changes.push({ column: name, kind: 'widened', compatible: true });
  }
  if (before.type === 'timestamp' && before.timezone !== after.timezone) changes.push({ column: name, kind: 'timezone_changed', compatible: false });
  if (before.type === 'geometry' && before.crs !== after.crs) changes.push({ column: name, kind: 'crs_changed', compatible: false });
  if (before.nullable && !after.nullable) changes.push({ column: name, kind: 'nullability_tightened', compatible: false });
  if (!before.nullable && after.nullable) changes.push({ column: name, kind: 'relaxed', compatible: true });
  return changes;
}

/** Compares the previous version (null in the first snapshot) with the new one. Do not launch: returns the changes and the verdict. */
export function evolveSchema(previous: LogicalSchema | null, next: LogicalSchema): SchemaEvolution {
  if (previous === null) return { compatible: true, changes: [] };
  const changes: SchemaChange[] = [];
  const after = new Map(next.columns.map(column => [column.name, column]));
  for (const before of previous.columns) {
    const column = after.get(before.name);
    if (!column) changes.push({ column: before.name, kind: 'removed', compatible: false });
    else changes.push(...compareColumn(before, column));
  }
  const known = new Set(previous.columns.map(column => column.name));
  for (const column of next.columns) {
    if (known.has(column.name)) continue;
    changes.push(column.nullable ? { column: column.name, kind: 'added', compatible: true } : { column: column.name, kind: 'added_required', compatible: false });
  }
  // The label of the schema version identifies an immutable definition: changing the definition requires another label.
  if (changes.length > 0 && previous.schemaVersion === next.schemaVersion) changes.push({ column: '*', kind: 'schema_version_reused', compatible: false });
  return { compatible: changes.every(change => change.compatible), changes };
}

/** Refuses evolution incompatible with 422; column names do not come out in details (field only). */
export function assertCompatibleEvolution(previous: LogicalSchema | null, next: LogicalSchema): SchemaEvolution {
  const evolution = evolveSchema(previous, next);
  if (!evolution.compatible) throw new Refusal(422, 'capability_unsupported', [{ field: 'schema', reason: 'unsupported' }]);
  return evolution;
}
