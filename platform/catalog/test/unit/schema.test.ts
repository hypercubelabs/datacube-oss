// LogicalSchema compatible evolution: new annulable column passes; remove, rename and change type are refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema } from '@datacube/contracts-ts';
import { assertCompatibleEvolution, assertLogicalSchema, evolveSchema } from '../../src/index.ts';

const id: LogicalColumn = { name: 'id', type: 'integer', nullable: false };
const amount: LogicalColumn = { name: 'amount', type: 'decimal', nullable: false, precision: 10, scale: 2 };
const note: LogicalColumn = { name: 'note', type: 'string', nullable: true };
const schema = (columns: LogicalColumn[], schemaVersion = 'v1'): LogicalSchema => ({ columns, schemaVersion });
const base = schema([id, amount]);
const kinds = (previous: LogicalSchema | null, next: LogicalSchema) => evolveSchema(previous, next).changes.map(change => `${change.column}:${change.kind}`);

test('first snapshot: any valid schema serves', () => {
  assert.deepEqual(evolveSchema(null, base), { compatible: true, changes: [] });
});

test('New column ANULABLE is compatible (with new version label of schema)', () => {
  const next = schema([id, amount, note], 'v2');
  assert.deepEqual(evolveSchema(base, next), { compatible: true, changes: [{ column: 'note', kind: 'added', compatible: true }] });
  assert.doesNotThrow(() => assertCompatibleEvolution(base, next));
});

test('new column mandatory, removal, renaming and type change are incompatible', () => {
  assert.deepEqual(kinds(base, schema([id, amount, { name: 'x', type: 'string', nullable: false }], 'v2')), ['x:added_required']);
  assert.deepEqual(kinds(base, schema([id], 'v2')), ['amount:removed']);
  assert.deepEqual(kinds(base, schema([id, { ...amount, name: 'valor' }], 'v2')), ['amount:removed', 'valor:added_required']);
  assert.deepEqual(kinds(base, schema([{ ...id, type: 'string' }, amount], 'v2')), ['id:type_changed']);
  for (const next of [schema([id], 'v2'), schema([{ ...id, type: 'string' }, amount], 'v2')]) {
    assert.throws(() => assertCompatibleEvolution(base, next), (error: unknown) => error instanceof Refusal && error.status === 422 && error.code === 'capability_unsupported' && error.details[0]?.field === 'schema');
  }
});

test('decimal: increase accuracy with the same scale is compatible; narrow or change the scale not', () => {
  assert.deepEqual(kinds(base, schema([id, { ...amount, precision: 12 }], 'v2')), ['amount:widened']);
  assert.deepEqual(kinds(base, schema([id, { ...amount, precision: 8 }], 'v2')), ['amount:precision_narrowed']);
  assert.deepEqual(kinds(base, schema([id, { ...amount, scale: 3 }], 'v2')), ['amount:scale_changed']);
});

test('unencumberability: relax passes, tighten no; timezone and CRS do not change', () => {
  assert.deepEqual(kinds(base, schema([{ ...id, nullable: true }, amount], 'v2')), ['id:relaxed']);
  assert.deepEqual(kinds(schema([note]), schema([{ ...note, nullable: false }], 'v2')), ['note:nullability_tightened']);
  const ts: LogicalColumn = { name: 'at', type: 'timestamp', nullable: true, timezone: 'UTC' };
  assert.deepEqual(kinds(schema([ts]), schema([{ ...ts, timezone: 'America/Sao_Paulo' }], 'v2')), ['at:timezone_changed']);
  const geo: LogicalColumn = { name: 'g', type: 'geometry', nullable: true, crs: 'EPSG:4326' };
  assert.deepEqual(kinds(schema([geo]), schema([{ ...geo, crs: 'EPSG:3857' }], 'v2')), ['g:crs_changed']);
});

test('the schema version label cannot be reused when the definition changes', () => {
  assert.deepEqual(kinds(base, schema([id, amount, note], 'v1')), ['note:added', '*:schema_version_reused']);
  assert.throws(() => assertCompatibleEvolution(base, schema([id, amount, note], 'v1')), Refusal);
  // Same definition with another label, or the same label and the same definition, are harmless.
  assert.equal(evolveSchema(base, schema([id, amount], 'v2')).compatible, true);
  assert.equal(evolveSchema(base, schema([id, amount], 'v1')).compatible, true);
});

test('assertLogicalSchema refuses repeated name, scale greater than accuracy and format outside the contract', () => {
  for (const bad of [schema([id, id]), schema([{ name: 'd', type: 'decimal', nullable: false, precision: 2, scale: 3 }]), { columns: [], schemaVersion: 'v1' }, { columns: [{ name: 'x' }], schemaVersion: 'v1' }, null, 'texto']) {
    assert.throws(() => assertLogicalSchema(bad), (error: unknown) => error instanceof Refusal && error.status === 400, JSON.stringify(bad));
  }
  assert.deepEqual(assertLogicalSchema(base), base);
});
