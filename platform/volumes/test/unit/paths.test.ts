import { adminOperations } from '../../../installation/src/first-admin.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertVolumePath, maxFileBytes, maxPartBytes, maxParts, volumeObjectKey, uploadPartKey } from '../../src/index.ts';
import { operationsFor, levelFor } from '@datacube/policy';

test('traversal refusal path, separators and double decoding; physical key includes tenant and attempt', () => {
  for (const path of ['', '/', '../a', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'a/', '%2e%2e/a', 'a\0b', 'x'.repeat(1025)]) assert.throws(() => assertVolumePath(path));
  assert.equal(assertVolumePath('dados/arquivo.csv'), 'dados/arquivo.csv');
  const key = volumeObjectKey('tenant-a','ws','volume','upload','attempt');
  assert.notEqual(key, volumeObjectKey('tenant-b','ws','volume','upload','attempt'));
  assert.notEqual(key, volumeObjectKey('tenant-a','ws','volume','upload','attempt2'));
  assert.throws(() => volumeObjectKey('../tenant','ws','volume','upload','attempt'));
  assert.throws(() => uploadPartKey('tenant','ws','volume','upload',17,'attempt'));
  assert.equal(maxParts * maxPartBytes, maxFileBytes);
});

test('volume levels are different from SELECT/MODIFY levels', () => {
  assert.deepEqual(operationsFor('volume','READ VOLUME'), ['read']);
  assert.deepEqual(operationsFor('volume','WRITE VOLUME'), ['write']);
  assert.equal(levelFor('volume',['write']), 'WRITE VOLUME');
  assert.throws(() => operationsFor('dataset','READ VOLUME'));
  assert.throws(() => operationsFor('volume','SELECT'));
  assert.deepEqual(operationsFor('schema','CREATE VOLUME'), ['create_volume']);
  assert.ok(operationsFor('catalog','ALL PRIVILEGES').includes('create_volume'));
  assert.ok(adminOperations('schema').includes('create_volume'));
  assert.ok(adminOperations('catalog').includes('create_volume'));
  assert.ok(!adminOperations('dataset').includes('create_volume'));
});
