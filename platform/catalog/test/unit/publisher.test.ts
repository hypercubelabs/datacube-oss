// The fake publisher fulfills the publisher.ts contract: physical CAS, idempotent repetition and injectable failures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PublishConflict, PublisherUnavailable } from '../../src/index.ts';
import type { PublishRequest } from '../../src/index.ts';
import { FakeSnapshotPublisher } from '../../src/testing.ts';

const dataset = { tenantId: 'a', workspaceId: 'w', kind: 'dataset', id: 'ds', version: 'v1' };
const digestOf = (c: string) => `sha256:${c.repeat(64)}`;
const request = (expected: string | null, next: string, c = '1'): PublishRequest => ({ dataset, expectedSnapshotId: expected, newSnapshotId: next, metadataDigest: digestOf(c), runId: 'run', attemptId: 'att', fencingToken: 1 });

test('advances the pointer only when expected is the current', async () => {
  const publisher = new FakeSnapshotPublisher();
  assert.deepEqual(await publisher.publish(request(null, 's1')), { snapshotId: 's1', metadataDigest: digestOf('1'), alreadyPublished: false });
  assert.equal(publisher.current(dataset), 's1');
  await assert.rejects(publisher.publish(request(null, 's2', '2')), (error: unknown) => error instanceof PublishConflict && error.currentSnapshotId === 's1');
  assert.equal(publisher.current(dataset), 's1');
  assert.equal((await publisher.publish(request('s1', 's2', '2'))).alreadyPublished, false);
  assert.equal(publisher.calls.length, 3);
});

test('repeat the already made publication is idempotent; even snapshot with another digest is conflict', async () => {
  const publisher = new FakeSnapshotPublisher();
  await publisher.publish(request(null, 's1'));
  assert.equal((await publisher.publish(request(null, 's1'))).alreadyPublished, true);
  await assert.rejects(publisher.publish(request(null, 's1', '9')), PublishConflict);
});

test('injected failure is worth once and does not change the pointer; seed simulates another writer; tenants do not mix', async () => {
  const publisher = new FakeSnapshotPublisher();
  publisher.failNext();
  await assert.rejects(publisher.publish(request(null, 's1')), PublisherUnavailable);
  assert.equal(publisher.current(dataset), null);
  publisher.seed(dataset, 'externo', digestOf('e'));
  await assert.rejects(publisher.publish(request(null, 's1')), (error: unknown) => error instanceof PublishConflict && error.currentSnapshotId === 'externo');
  assert.equal(publisher.current({ ...dataset, tenantId: 'b' }), null);
});
