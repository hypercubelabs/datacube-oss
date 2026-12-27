import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../src/core/browser-crypto.js', import.meta.url), 'utf8');

test('Private HTTP generates UUID v4 with 16 bytes provided by browser', () => {
  const crypto = {getRandomValues(bytes) {
    assert.equal(bytes.length, 16);
    return bytes.fill(0xff);
  }};
  runInNewContext(source, {crypto});
  assert.equal(crypto.randomUUID(), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
});

test('prefers native browser implementation when available', () => {
  const randomUUID = () => 'nativo';
  const crypto = {randomUUID, getRandomValues() { assert.fail(); }};
  runInNewContext(source, {crypto});
  assert.equal(crypto.randomUUID, randomUUID);
});
