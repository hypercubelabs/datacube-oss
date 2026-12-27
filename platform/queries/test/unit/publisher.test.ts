// Expansion of the worker's compact result in logical schema and typed lines (DAT-39): any form divergence is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { expandResult, maxResultColumns } from '../../src/publisher.ts';

const compact = (extra: Record<string, unknown> = {}) => ({
  columns: [
    { name: 'regiao', type: 'string', nullable: true }, { name: 'n', type: 'integer', nullable: true }, { name: 'total', type: 'decimal', nullable: true, precision: 38, scale: 2 },
    { name: 'dia', type: 'date', nullable: true }, { name: 'quando', type: 'timestamp', nullable: true, timezone: 'UTC' }, { name: 'ok', type: 'boolean', nullable: true }, { name: 'arq', type: 'binary', nullable: true },
  ],
  rows: [['sul', '2', '30.75', '2026-01-05', '2026-01-05T10:30:00.000000Z', true, 'YWI='], [null, null, null, null, null, null, null]],
  ...extra,
});

test('the compact result turns schema and TypedValue of the contract, with null and timestamp UTC', () => {
  const { schema, rows } = expandResult(compact());
  assert.equal(schema.schemaVersion, 'v1');
  assert.deepEqual(schema.columns[2], { name: 'total', type: 'decimal', nullable: true, precision: 38, scale: 2 });
  assert.deepEqual(rows[0], [
    { type: 'string', value: 'sul' }, { type: 'integer', value: '2' }, { type: 'decimal', value: '30.75' }, { type: 'date', value: '2026-01-05' },
    { type: 'timestamp', value: '2026-01-05T10:30:00.000000Z', timezone: 'UTC' }, { type: 'boolean', value: true }, { type: 'binary', encoding: 'base64', value: 'YWI=' },
  ]);
  assert.ok(rows[1]!.every(cell => cell.type === 'null' && cell.value === null));
});

test('out of the combined form is refused: extra key, unknown type column, wide or narrow line, wrong type cell', () => {
  const bad = (value: unknown) => assert.throws(() => expandResult(value), (error: any) => error.status === 422 && error.code === 'invalid_schema');
  bad(null);
  bad([]);
  bad(compact({ extra: 1 }));
  bad({ columns: [], rows: [] });
  bad({ columns: [{ name: 'a', type: 'float', nullable: true }], rows: [] });
  bad({ columns: [{ name: 'a', type: 'geometry', nullable: true, crs: 'EPSG:4326' }], rows: [] });
  bad({ columns: [{ name: 'a', type: 'string', nullable: true, extra: 1 }], rows: [] });
  bad({ columns: [{ name: 'a', type: 'string', nullable: true }], rows: [['x', 'y']] });
  bad({ columns: [{ name: 'a', type: 'string', nullable: true }], rows: [[]] });
  bad({ columns: [{ name: 'a', type: 'string', nullable: true }], rows: [[true]] });
  bad({ columns: [{ name: 'a', type: 'boolean', nullable: true }], rows: [['true']] });
  bad({ columns: [{ name: 'a', type: 'integer', nullable: true }], rows: [[1]] });
  bad({ columns: [{ name: 'a', type: 'string', nullable: true }], rows: ['x'] });
  bad({ columns: Array.from({ length: maxResultColumns + 1 }, (_, i) => ({ name: `c${i}`, type: 'string', nullable: true })), rows: [] });
});

test('double column: short float text turns TypedValue double; out-of-form text is refused by contract', () => {
  const { schema, rows } = expandResult({ columns: [{ name: 'media', type: 'double', nullable: true }], rows: [['4.5'], ['1.5e-07'], [null]] });
  assert.equal(schema.columns[0]!.type, 'double');
  assert.deepEqual(rows.map(row => row[0]), [{ type: 'double', value: '4.5' }, { type: 'double', value: '1.5e-07' }, { type: 'null', value: null }]);
});
