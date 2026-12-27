import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareWatermarks } from '../../src/database-watermark.ts';
test('watermark inteiro/decimal/timestamp maintains precision and refusal type change', () => {
    assert.equal(compareWatermarks({ type: 'integer', value: '9007199254740993' }, { type: 'integer', value: '9007199254740992' }), 1);
    assert.equal(compareWatermarks({ type: 'decimal', value: '12.00' }, { type: 'decimal', value: '12.0' }), 0);
    assert.equal(compareWatermarks({ type: 'timestamp', value: '2026-10-23T12:00:00.000002Z', timezone: 'UTC' }, { type: 'timestamp', value: '2026-10-23T12:00:00.000001Z', timezone: 'UTC' }), 1);
    assert.throws(() => compareWatermarks({ type: 'integer', value: '2' }, { type: 'decimal', value: '2.0' }));
});
