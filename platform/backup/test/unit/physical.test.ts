// The physical storage of the actual (Polaris and S3 fake storage package) in reconciliation: the table informs parent and attempt of each snapshot and
// orphan commit (one snapshot ahead of logic, with run and attempt) is undone by the DAT-36 reverse, The Polaris actually runs on the backup.yml job.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { PublishRequest } from '@datacube/catalog';
import { PolarisClient, PolarisSnapshotPublisher, S3Client, tableIdentifier } from '@datacube/storage';
import { storagePhysical } from '../../src/physical.ts';
import { reconcile } from '../../src/reconcile.ts';
import { FakeAws } from '../../../storage/test/support/fake-aws.ts';
import { FakePolaris } from '../../../storage/test/support/fake-polaris.ts';
import { dataset, stage } from '../../../storage/test/support/stage.ts';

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
  const publish = async (runId: string, snapshotId: string, expected: string | null): Promise<void> => {
    const descriptor = stage(aws, polaris, { dataset: ds, runId, attemptId: 'a1', snapshotId, expectedSnapshotId: expected });
    const request: PublishRequest = { dataset: ds, expectedSnapshotId: expected, newSnapshotId: snapshotId, metadataDigest: descriptor.digest, runId, attemptId: 'a1', fencingToken: 3 };
    await publisher.publish(request);
  };
  const key = { tenantId: ds.tenantId, workspaceId: ds.workspaceId, id: ds.id };
  return { table, physical: storagePhysical({ polaris: client, s3 }), publish, key };
}

test('the physical table informs the parent and the attempt of each snapshot.', async t => {
  const { physical, publish, key } = await world(t);
  await publish('run-1', 's1', null);
  await publish('run-2', 's2', 's1');
  const table = (await physical.table(key))!;
  assert.equal(table.mainLogicalId, 's2');
  assert.deepEqual(table.snapshots, [
    { logicalId: 's1', parentLogicalId: null, runId: 'run-1', attemptId: 'a1' },
    { logicalId: 's2', parentLogicalId: 's1', runId: 'run-2', attemptId: 'a1' },
  ]);
});

test('the orphan commit (a snapshot ahead of logic, with run and attempt) is undone by storage reverse; the logical is back to main', async t => {
  const { table, physical, publish, key } = await world(t);
  await publish('run-1', 's1', null);
  await publish('run-2', 's2', 's1');
  // The database only knows the s1: s2 was accepted by Polaris and the process fell before COMMIT.
  const report = await reconcile({ live: [{ ...key, snapshotId: 's1' }], deleted: [], physical });
  assert.equal(report.blocking, 0);
  assert.deepEqual(report.reverted, [{ tenantId: key.tenantId, workspaceId: key.workspaceId, datasetId: key.id, snapshotId: 's2', runId: 'run-2', attemptId: 'a1', restoredSnapshotId: 's1' }]);
  assert.equal(table.snapshots.length, 1);
  assert.equal(table.mainId, table.snapshots[0]!.id);
  assert.equal((await physical.table(key))!.mainLogicalId, 's1');
  // Repeating does nothing.
  assert.deepEqual((await reconcile({ live: [{ ...key, snapshotId: 's1' }], deleted: [], physical })).reverted, []);
});

test('two snapshots ahead of logic remain blocking and Polaris is not played', async t => {
  const { table, physical, publish, key } = await world(t);
  await publish('run-1', 's1', null);
  await publish('run-2', 's2', 's1');
  await publish('run-3', 's3', 's2');
  const report = await reconcile({ live: [{ ...key, snapshotId: 's1' }], deleted: [], physical });
  assert.equal(report.blocking, 1);
  assert.match(report.findings[0]!.detail, /há 2 snapshots à frente do lógico \(s3, s2\)/);
  assert.equal(table.snapshots.length, 3);
});
