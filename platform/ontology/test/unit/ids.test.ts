// Deterministic deterministic ontology identifiers: it is in them that the projection idempotence is supported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { objectIdOf, parseTypeVersion, relationIdOf, revisionLabel, typeIdPattern, typeOfObjectId, typeVersionLabel } from '../../src/index.ts';

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

test('objectIdOf: Simple key gets literal; anyone else turns hash, and the two formats never collide', () => {
  assert.equal(objectIdOf('order', 'PED-1001'), 'order:PED-1001');
  assert.equal(objectIdOf('order', '42'), 'order:42');
  const hashed = objectIdOf('order', 'pedido com espaço/barra');
  assert.match(hashed, /^order::[0-9a-f]{40}$/);
  assert.equal(objectIdOf('order', 'pedido com espaço/barra'), hashed);
  assert.notEqual(objectIdOf('order', 'a b'), objectIdOf('order', 'a c'));
  // The literal key never starts with dois-pontos, so it doesn't mimic the hash shape.
  assert.match(objectIdOf('order', ':x'), /^order::[0-9a-f]{40}$/);
  assert.notEqual(objectIdOf('order', `:${'0'.repeat(40)}`), objectIdOf('order', '0'.repeat(40)));
  // Too long a key, which starts with a symbol or has accent: hash. Everything fits the identifier of the contract.
  for (const key of ['x'.repeat(91), '.oculto', 'ação', '日本', '-começa', ' ', 'a'.repeat(512)]) {
    const id = objectIdOf('customer', key);
    assert.match(id, identifier, key);
    assert.match(id, /^customer::[0-9a-f]{40}$/, key);
  }
  assert.match(objectIdOf('x'.repeat(32), 'y'.repeat(90)), identifier);
  assert.ok(objectIdOf('x'.repeat(32), 'y'.repeat(90)).length <= 128);
});

test('objects of different types with the same key are different objects', () => {
  assert.notEqual(objectIdOf('customer', 'C-1'), objectIdOf('supplier', 'C-1'));
});

test('typeOfObjectId returns the type and refuses what has no object form', () => {
  assert.equal(typeOfObjectId('order:PED-1'), 'order');
  assert.equal(typeOfObjectId('order::abc'), 'order');
  for (const id of ['', 'order', ':x', '1order:x', 'ord.er:x', `${'x'.repeat(33)}:y`]) assert.equal(typeOfObjectId(id), null, id);
  for (const type of ['order', 'Order_1', 'a-b', 'a'.repeat(32)]) assert.match(type, typeIdPattern);
  for (const type of ['1a', 'a.b', 'a:b', '', 'a'.repeat(33), 'a b']) assert.doesNotMatch(type, typeIdPattern);
});

test('relationIdOf is deterministic and depends on the type of the relationship, origin and target', () => {
  const id = relationIdOf('customerId', 'order:PED-1', 'customer:C-1');
  assert.match(id, /^rel-[0-9a-f]{40}$/);
  assert.match(id, identifier);
  assert.equal(relationIdOf('customerId', 'order:PED-1', 'customer:C-1'), id);
  assert.notEqual(relationIdOf('supplierId', 'order:PED-1', 'customer:C-1'), id);
  assert.notEqual(relationIdOf('customerId', 'order:PED-2', 'customer:C-1'), id);
  assert.notEqual(relationIdOf('customerId', 'order:PED-1', 'customer:C-2'), id);
  // The separator prevents (a, bc) and (ab, c) from matching.
  assert.notEqual(relationIdOf('r', 'a', 'bc'), relationIdOf('r', 'ab', 'c'));
});

test('Type and object revision labels', () => {
  assert.equal(typeVersionLabel(3), 'v3');
  assert.equal(revisionLabel(4), 'r4');
  assert.equal(parseTypeVersion('v12'), 12);
  for (const label of ['v0', 'v', 'v01', 'r1', 'V1', 'v1.5', 'v1000000000', '', 'latest']) assert.equal(parseTypeVersion(label), null, label);
});
