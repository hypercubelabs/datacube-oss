// Physical names and id mapping: the same vectors are read by Python (adapters/engines/iceberg-publisher) side tests, so
// the two implementations agree byte a byte. Injectivity: different ids never give the same name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digest } from '@datacube/contracts-ts';
import { parseDescriptor } from '../../src/descriptor.ts';
import { attemptPaths, icebergSnapshotId, maxIcebergSnapshotId, safe, tableIdentifier } from '../../src/naming.ts';

interface Vectors {
  safe: Array<{ input: string; expected: string }>;
  tableIdentifier: Array<{ input: { tenantId: string; workspaceId: string; id: string }; expected: { namespace: string[]; name: string } }>;
  icebergSnapshotId: Array<{ input: string; expected: string }>;
  attemptPaths: Array<{ input: { tableKey: string; runId: string; attemptId: string }; expected: { data: string; metadata: string; descriptor: string } }>;
  digest: Array<{ input: unknown; expected: string }>;
}

const vectors = JSON.parse(readFileSync(new URL('../../../../adapters/engines/iceberg-publisher/tests/vectors/naming.json', import.meta.url), 'utf8')) as Vectors;

test('vectors shared with Python side: names, table, snapshot physical id, attempt and digest paths', () => {
  for (const { input, expected } of vectors.safe) assert.equal(safe(input), expected);
  for (const { input, expected } of vectors.tableIdentifier) assert.deepEqual(tableIdentifier(input), expected);
  for (const { input, expected } of vectors.icebergSnapshotId) assert.equal(icebergSnapshotId(input), expected);
  for (const { input, expected } of vectors.attemptPaths) assert.deepEqual(attemptPaths(input.tableKey, input.runId, input.attemptId), expected);
  for (const { input, expected } of vectors.digest) assert.equal(digest(input), expected);
});

test('physical id is always a positive integer below 2^53 and mapping does not collide in large sample.', () => {
  const seen = new Map<string, string>();
  for (let i = 0; i < 20_000; i += 1) {
    const logical = `snap-${i}-${i * 7919}`;
    const physical = icebergSnapshotId(logical);
    assert.ok(BigInt(physical) >= 1n && BigInt(physical) <= maxIcebergSnapshotId);
    assert.equal(seen.get(physical), undefined);
    seen.set(physical, logical);
  }
  assert.equal(icebergSnapshotId('42'), '42');
  assert.notEqual(icebergSnapshotId('042'), '42');
});

test('safe is injective and only produces [a-z0-9_]; tenant, workspace and similar dataset do not share the same table', () => {
  assert.match(safe('Aç-1_x.Y'), /^[a-z0-9_]+$/);
  const names = new Set(['a', 'A', 'a_', 'a-', 'a.', '_a', 'a_5f', 'a__'].map(safe));
  assert.equal(names.size, 8);
  const one = tableIdentifier({ tenantId: 'a-w-b', workspaceId: 'c', id: 'd' });
  const two = tableIdentifier({ tenantId: 'a', workspaceId: 'b-w-c', id: 'd' });
  assert.notDeepEqual(one, two);
});

test('the descriptor that Python engine records is accepted by the publisher analyzer and the digest confers (parity between languages)', () => {
  const bytes = readFileSync(new URL('../../../../adapters/engines/iceberg-publisher/tests/vectors/descriptor-sample.json', import.meta.url));
  const descriptor = parseDescriptor(bytes);
  assert.equal(digest(descriptor.content), descriptor.digest);
  assert.equal(descriptor.content.snapshot.id, icebergSnapshotId(descriptor.content.snapshotId));
  assert.equal(descriptor.content.dataset.id, 'sales');
  assert.ok(descriptor.content.files.length >= 3);
});
