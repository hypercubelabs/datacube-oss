// Opaque Source (redactSnapshot): stable values for the same snapshot and the same key, derived from a target SUBCHAVE (like cursor), never from root key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import type { SnapshotRef } from '@datacube/contracts-ts';
import { redactSnapshot } from '../../src/model.ts';

const snapshot: SnapshotRef = { resource: { tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'orders', version: 'v3' }, snapshotId: 's2', digest: `sha256:${'a'.repeat(64)}` };

test('redactSnapshot: Stable for the same key and same snapshot, different with another key or other snapshot, with nothing of the original', () => {
  const key = randomBytes(32);
  const redacted = redactSnapshot(key, snapshot);
  assert.deepEqual(redactSnapshot(key, snapshot), redacted);
  assert.notDeepEqual(redactSnapshot(randomBytes(32), snapshot), redacted);
  assert.notEqual(redactSnapshot(key, { ...snapshot, snapshotId: 's3' }).snapshotId, redacted.snapshotId);
  assert.match(redacted.resource.id, /^ds-[0-9a-f]{24}$/);
  assert.match(redacted.snapshotId, /^sn-[0-9a-f]{24}$/);
  assert.match(redacted.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(redacted.resource.version, 'v0');
  assert.doesNotMatch(JSON.stringify(redacted), /orders|s2|aaaaaaaa/);
});

test('redactSnapshot: the value comes out of a subkey of the root key derived purpose, and the root key alone (with the old prefix) does not reproduce it', () => {
  const key = randomBytes(32);
  const purposeKey = createHmac('sha256', key).update('datacube/redacted-source').digest();
  const expected = (label: string, value: string): string => createHmac('sha256', purposeKey).update(`${label}\n${value}`).digest('hex');
  const redacted = redactSnapshot(key, snapshot);
  assert.equal(redacted.resource.id, `ds-${expected('dataset', 'orders').slice(0, 24)}`);
  assert.equal(redacted.snapshotId, `sn-${expected('snapshot', 's2').slice(0, 24)}`);
  assert.equal(redacted.digest, `sha256:${expected('digest', snapshot.digest)}`);
  const legacy = createHmac('sha256', key).update('datacube/redacted/dataset\norders').digest('hex').slice(0, 24);
  assert.notEqual(redacted.resource.id, `ds-${legacy}`);
  // Each purpose has its subkey: the same text with the cursor label does not give the same value.
  const cursorKey = createHmac('sha256', key).update('datacube/cursor/ontology-cursor').digest();
  assert.notEqual(createHmac('sha256', cursorKey).update('dataset\norders').digest('hex').slice(0, 24), expected('dataset', 'orders').slice(0, 24));
});
