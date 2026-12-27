// Undo the snapshot that an attempt published without logical record (DAT-36): `main` returns to the parent by compare-and-swap, snapshot exits the table and only then does
// the gateway delete the files from the attempt. If `main` is no longer the orphan (someone has advanced), nothing is touched. The real Polaris runs the same in the armazenamento.yml job.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PublishConflict } from '@datacube/catalog';
import type { PublishRequest } from '@datacube/catalog';
import { StorageGateway } from '../../src/gateway.ts';
import { PolarisClient } from '../../src/iceberg.ts';
import { icebergSnapshotId, summaryKeys, tableIdentifier } from '../../src/naming.ts';
import { PolarisSnapshotPublisher } from '../../src/publisher.ts';
import { revertAttemptSnapshot } from '../../src/revert.ts';
import { S3Client } from '../../src/s3.ts';
import { FakeAws } from '../support/fake-aws.ts';
import { FakePolaris } from '../support/fake-polaris.ts';
import { dataset, stage } from '../support/stage.ts';

async function world(t: TestContext) {
  const aws = new FakeAws();
  aws.addStatic('GATEWAYKEY', 'gateway-secret');
  const polaris = new FakePolaris();
  await Promise.all([aws.start(), polaris.start()]);
  t.after(() => Promise.all([aws.stop(), polaris.stop()]));
  const ds = dataset();
  const identifier = tableIdentifier(ds);
  const table = polaris.createTable(identifier, `s3://datacube/warehouse/${identifier.namespace[0]}/${identifier.name}`);
  const s3 = new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, retryDelayMs: 1 });
  const client = new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => polaris.credential, timeoutMs: 2000 });
  const publisher = new PolarisSnapshotPublisher({ polaris: client, s3 });
  const gateway = new StorageGateway({ s3, polaris: client });
  const publish = async (runId: string, snapshotId: string, expected: string | null): Promise<PublishRequest> => {
    const descriptor = stage(aws, polaris, { dataset: ds, runId, attemptId: 'a1', snapshotId, expectedSnapshotId: expected });
    const request: PublishRequest = { dataset: ds, expectedSnapshotId: expected, newSnapshotId: snapshotId, metadataDigest: descriptor.digest, runId, attemptId: 'a1', fencingToken: 3 };
    await publisher.publish(request);
    return request;
  };
  return { aws, polaris, table, client, gateway, ds, publish };
}

test('main returns to its parent, removes the orphan snapshot and permits deletion of attempt files exactly once', async t => {
  const { table, client, gateway, ds, publish, aws } = await world(t);
  await publish('run-1', 's1', null);
  await publish('run-2', 's2', 's1');
  assert.equal(table.mainId, icebergSnapshotId('s2'));
  // Before undoing, the gateway refuses to delete: the table still lists a snapshot of the attempt.
  await assert.rejects(gateway.discardAttempt(ds, 'run-2', 'a1'), /has published a snapshot/);
  const reverted = await revertAttemptSnapshot(client, ds, 'run-2', 'a1');
  assert.deepEqual(reverted, { snapshotId: 's2', parentSnapshotId: 's1' });
  assert.equal(table.mainId, icebergSnapshotId('s1'));
  assert.deepEqual(table.snapshots.map(snapshot => snapshot.summary[summaryKeys.snapshotId]), ['s1']);
  const files = [...aws.objects.keys()].filter(key => key.includes('/runs/')).length;
  assert.ok((await gateway.discardAttempt(ds, 'run-2', 'a1')).deleted >= 3);
  assert.ok([...aws.objects.keys()].filter(key => key.includes('/runs/')).length < files);
  assert.equal(await revertAttemptSnapshot(client, ds, 'run-2', 'a1'), null, 'repeat: nothing to undo');
});

test('the first snapshot of the dataset: the ref main is removed and the table goes back to no snapshot', async t => {
  const { table, client, publish, ds } = await world(t);
  await publish('run-1', 's1', null);
  assert.deepEqual(await revertAttemptSnapshot(client, ds, 'run-1', 'a1'), { snapshotId: 's1', parentSnapshotId: null });
  assert.deepEqual([table.mainId, table.snapshots.length], [null, 0]);
  // Whoever comes after, re-publishes on the empty base.
  await publish('run-3', 's3', null);
  assert.equal(table.mainId, icebergSnapshotId('s3'));
});

test('if the main is no longer the orphan (another writer advanced) nothing is touched and the reversal refuses', async t => {
  const { table, client, publish, ds, polaris } = await world(t);
  await publish('run-1', 's1', null);
  await publish('run-2', 's2', 's1');
  await publish('run-3', 's3', 's2');
  const commits = polaris.commits.length;
  await assert.rejects(revertAttemptSnapshot(client, ds, 'run-2', 'a1'), (error: unknown) => error instanceof PublishConflict && error.currentSnapshotId === 's3');
  assert.equal(polaris.commits.length, commits, 'no commit has been sent');
  assert.deepEqual(table.snapshots.map(snapshot => snapshot.summary[summaryKeys.snapshotId]), ['s1', 's2', 's3']);
});

test('Polaris requirement protects the race: main changes between reading and commit back and nothing is undone', async t => {
  const { table, client, publish, ds, polaris } = await world(t);
  await publish('run-1', 's1', null);
  await publish('run-2', 's2', 's1');
  // It makes the commit come back after another writer: simulated moving the main right after reading the table.
  const originalCommit = client.commit.bind(client);
  let armed = true;
  client.commit = async (...args: Parameters<typeof originalCommit>) => {
    if (armed) {
      armed = false;
      await publish('run-9', 's9', 's2');
    }
    return originalCommit(...args);
  };
  await assert.rejects(revertAttemptSnapshot(client, ds, 'run-2', 'a1'), PublishConflict);
  assert.equal(table.mainId, icebergSnapshotId('s9'));
  assert.equal(table.snapshots.length, 3);
  assert.ok(polaris.commits.some(entry => !entry.applied), 'Polaris refused to commit back');
});

test('commit lost response back: table is reread and snapshot that disappeared counts as undone', async t => {
  const { table, client, publish, ds, polaris } = await world(t);
  await publish('run-1', 's1', null);
  await publish('run-2', 's2', 's1');
  polaris.faults.push({ kind: 'drop-response-after-commit' });
  assert.deepEqual(await revertAttemptSnapshot(client, ds, 'run-2', 'a1'), { snapshotId: 's2', parentSnapshotId: 's1' });
  assert.equal(table.mainId, icebergSnapshotId('s1'));
});
