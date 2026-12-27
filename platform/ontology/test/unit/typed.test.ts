// Typed values that enter objects and queries: what PostgreSQL does not convert is refused in the input.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { TypedValue,OntologyColumn } from '@datacube/contracts-ts';
import { acceptsValue, comparable, isFilterable, keyOf } from '../../src/typed.ts';

const column = (type: 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'timestamp' | 'binary', nullable = false) => ({ type, nullable });

test('acceptsValue: column type, null only in an annutable column, and content that PostgreSQL converts', () => {
  assert.ok(acceptsValue(column('string'), { type: 'string', value: 'x' }));
  assert.ok(!acceptsValue(column('string'), { type: 'string', value: 'a\u0000b' }));
  assert.ok(!acceptsValue(column('string'), { type: 'integer', value: '1' }));
  assert.ok(acceptsValue(column('string', true), { type: 'null', value: null }));
  assert.ok(!acceptsValue(column('string'), { type: 'null', value: null }));
  assert.ok(acceptsValue(column('integer'), { type: 'integer', value: '-12' }));
  assert.ok(!acceptsValue(column('integer'), { type: 'integer', value: '1'.repeat(41) }));
  assert.ok(!acceptsValue(column('integer'), { type: 'integer', value: '1.5' }));
  assert.ok(acceptsValue(column('decimal'), { type: 'decimal', value: '-0.5' }));
  assert.ok(!acceptsValue(column('decimal'), { type: 'decimal', value: '1e3' }));
  assert.ok(acceptsValue(column('date'), { type: 'date', value: '2024-02-29' }));
  for (const value of ['2026-02-29', '2026-02-30', '0000-01-01', '2026-13-01', '10000-01-01', 'ontem']) assert.ok(!acceptsValue(column('date'), { type: 'date', value }), value);
  assert.ok(acceptsValue(column('timestamp'), { type: 'timestamp', value: '2026-09-15T10:00:00Z', timezone: 'UTC' }));
  assert.ok(!acceptsValue(column('timestamp'), { type: 'timestamp', value: '2026-09-15T25:00:00Z', timezone: 'UTC' }));
  assert.ok(acceptsValue(column('boolean'), { type: 'boolean', value: false }));
  // Binary and geometry do not filter or order: they do not enter objects.
  assert.ok(!acceptsValue(column('binary'), { type: 'binary', encoding: 'base64', value: 'AAAA' }));
  // It's not TypedValue: refused before anything else.
  for (const value of [null, undefined, 'x', 1, {}, { type: 'string' }, { type: 'string', value: 1 }, { type: 'string', value: 'x', extra: 1 }]) assert.ok(!acceptsValue(column('string', true), value), JSON.stringify(value));
});

test('compareable returns the text that SQL compares, and isFilterable lists the six types', () => {
  assert.equal(comparable({ type: 'boolean', value: true }), 'true');
  assert.equal(comparable({ type: 'integer', value: '7' }), '7');
  assert.equal(comparable({ type: 'decimal', value: '1.50' }), '1.50');
  assert.throws(() => comparable({ type: 'null', value: null }), RangeError);
  for (const type of ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp']) assert.ok(isFilterable(type), type);
  for (const type of ['binary', 'geometry', 'null', 'object']) assert.ok(!isFilterable(type), type);
});

test('keyOf: string only or integer, not empty, up to 512 characters, without NUL', () => {
  assert.equal(keyOf({ type: 'string', value: 'PED-1' }), 'PED-1');
  assert.equal(keyOf({ type: 'integer', value: '42' }), '42');
  const invalid: Array<TypedValue | undefined> = [undefined, { type: 'null', value: null }, { type: 'string', value: '' }, { type: 'string', value: 'a\u0000' }, { type: 'string', value: 'x'.repeat(513) }, { type: 'decimal', value: '1.5' }];
  for (const value of invalid) assert.equal(keyOf(value), null);
  assert.equal(keyOf({ type: 'string', value: 'x'.repeat(512) }), 'x'.repeat(512));
});

test('acceptsValue: structure, array, WKT and volume reference do not accept false shape or scope', () => {
  const struct = { name: 'address', type: 'struct' as const, nullable: false, fields: [{ name: 'city', type: { type: 'string' as const }, nullable: false }] };
  assert.ok(acceptsValue(struct, { type: 'struct', value: { city: { type: 'string', value: 'Recife' } } }));
  assert.ok(!acceptsValue(struct, { type: 'struct', value: { city: { type: 'null', value: null } } }));
  const array = { name: 'tags', type: 'array' as const, nullable: true, elementType: { type: 'string' as const } };
  assert.ok(acceptsValue(array, { type: 'array', value: [{ type: 'string', value: 'archive' }] }));
  assert.ok(!acceptsValue(array, { type: 'array', value: [{ type: 'integer', value: '1' }] }));
  const area:OntologyColumn={ name: 'area', type: 'geometry', nullable: false, crs: 'EPSG:4326' };
  assert.ok(acceptsValue(area, { type: 'geometry', encoding: 'wkt', crs: 'EPSG:4326', value: 'POINT (0 0)' }));
  assert.ok(!acceptsValue(area, { type: 'geometry', encoding: 'wkt', crs: 'EPSG:4326', value: 'POINT nope' }));
  assert.ok(acceptsValue(area,{type:'geometry',encoding:'wkt',crs:'EPSG:4326',value:'POLYGON ((0 0, 1 0, 1 1, 0 0))'}));
  for(const value of ['POINT(foo 1 2)','POINT(181 90)','POLYGON ((0 0, 1 0, 1 1, 0 1))'])assert.ok(!acceptsValue(area,{type:'geometry',encoding:'wkt',crs:'EPSG:4326',value}));
  const media = { name: 'photo', type: 'media' as const, nullable: true, allowedVolumeIds: [{ tenantId: 'tenant-a', workspaceId: 'ws-a', kind: 'volume', id: 'media', version: '1' }] };
  const reference = { type: 'media' as const, value: { volume: { tenantId: 'tenant-a', workspaceId: 'ws-a', kind: 'volume', id: 'media', version: '1' }, path: 'items/photo.png', revision: 1,digest:`sha256:${'a'.repeat(64)}` } };
  assert.ok(acceptsValue(media, reference));
  assert.ok(!acceptsValue(media, { ...reference, value: { ...reference.value, volume: { ...reference.value.volume, workspaceId: 'other' } } }));
});
