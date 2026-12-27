import test from 'node:test';
import assert from 'node:assert/strict';
import { geometryBounds } from '../../src/analysis-geometry.ts';

test('WKT WGS84 has predictable envelope; invalid coordinates and unsupported CRS/formas fail closed', () => {
  assert.deepEqual(geometryBounds('POINT (10 20)'), { west: 10, east: 10, south: 20, north: 20 });
  for (const raw of ['POLYGON ((0 0, 10 0, 10 10, 0 0))', 'POINT (0 0), (10 10)', 'POINT (181 0)', 'POINT (0 NaN)', 'POINT (0 0 1)', 'SRID=3857;POINT (0 0)', 'GEOMETRYCOLLECTION EMPTY']) assert.throws(() => geometryBounds(raw));
});
