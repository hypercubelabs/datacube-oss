// Comparison of line filter cells: by type value, not by text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { comparable } from '../../src/reader.ts';

test('whole, decimal and instant compare by the value: "07" = "7", "10.50" = "10.5", different zones of the same instant', () => {
  assert.equal(comparable({ type: 'integer', value: '07' }), comparable({ type: 'integer', value: '7' }));
  assert.equal(comparable({ type: 'integer', value: '-0' }), comparable({ type: 'integer', value: '0' }));
  assert.notEqual(comparable({ type: 'integer', value: '7' }), comparable({ type: 'integer', value: '8' }));
  assert.equal(comparable({ type: 'integer', value: 'sete' }), null);
  assert.equal(comparable({ type: 'decimal', value: '10.50' }), comparable({ type: 'decimal', value: '10.5' }));
  assert.equal(comparable({ type: 'decimal', value: '10.00' }), comparable({ type: 'decimal', value: '10' }));
  assert.equal(comparable({ type: 'timestamp', value: '2026-10-21T12:00:00Z', timezone: 'UTC' }), comparable({ type: 'timestamp', value: '2026-10-21T09:00:00-03:00', timezone: 'UTC' }));
  assert.equal(comparable({ type: 'null', value: null }), null);
});
