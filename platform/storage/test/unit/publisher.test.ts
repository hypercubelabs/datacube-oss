// Publisher on the REST catalog (false, in process): publish, repeat (idempotent), two writers with the same base, lost
// commit response (thinks exactly a snapshot) and file or descriptor that does not confer. The Polaris and the SeaweedFS
// actually run the same scenarios in the IC (armazenamento.yml).
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { clearRegisteredSecrets } from '@datacube/telemetry';
import { readFileSync } from 'node:fs';
import { PublishConflict, PublisherUnavailable } from '@datacube/catalog';
import type { PublishRequest } from '@datacube/catalog';
import { PolarisClient } from '../../src/iceberg.ts';
import { DescriptorError, maxStagedFiles, parseDescriptor } from '../../src/descriptor.ts';
import { ByteBudget } from '../../src/budget.ts';
import { attemptPaths, expectedTableKey, icebergSnapshotId, keyOfLocation, summaryKeys, tableIdentifier, tableKeyOf } from '../../src/naming.ts';
import { PolarisSnapshotPublisher, defaultVerifyBudgetBytes } from '../../src/publisher.ts';
import { S3Client } from '../../src/s3.ts';
import type { StageDescriptor } from '../../src/descriptor.ts';
import { FakeAws } from '../support/fake-aws.ts';
import { FakePolaris } from '../support/fake-polaris.ts';
import { fillTemporaryRegistry } from '../support/registry.ts';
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
  const publisher = new PolarisSnapshotPublisher({ polaris: client, s3, commitAttempts: 3 });
  const prepare = (runId: string, snapshotId: string, expected: string | null, data?: string): { descriptor: StageDescriptor; request: PublishRequest } => {
    const descriptor = stage(aws, polaris, { dataset: ds, runId, attemptId: 'a1', snapshotId, expectedSnapshotId: expected, ...(data ? { data } : {}) });
    return { descriptor, request: { dataset: ds, expectedSnapshotId: expected, newSnapshotId: snapshotId, metadataDigest: descriptor.digest, runId, attemptId: 'a1', fencingToken: 7 } };
  };
  return { aws, polaris, table, publisher, prepare };
}

test('publishes snapshot: ref main advances, the logical guard id summary, digest and fencing; repeat is idempotent', async t => {
  const { polaris, table, publisher, prepare } = await world(t);
  const first = prepare('run-1', 'snap-primeiro', null);
  const result = await publisher.publish(first.request);
  assert.deepEqual(result, { snapshotId: 'snap-primeiro', metadataDigest: first.descriptor.digest, alreadyPublished: false });
  assert.equal(table.mainId, icebergSnapshotId('snap-primeiro'));
  const summary = table.snapshots[0]!.summary;
  assert.equal(summary[summaryKeys.snapshotId], 'snap-primeiro');
  assert.equal(summary[summaryKeys.metadataDigest], first.descriptor.digest);
  assert.equal(summary['datacube.fencing-token'], '7');
  // The same call again (lost response between the publication and the COMMIT of the database): nothing changes.
  assert.equal((await publisher.publish(first.request)).alreadyPublished, true);
  assert.equal(polaris.commits.length, 1);
  // Numeric id is as it is; text turns the deterministic id.
  assert.equal(icebergSnapshotId('8123456789'), '8123456789');
  assert.match(icebergSnapshotId('snap-primeiro'), /^[1-9][0-9]{0,15}$/);
});

test('two writers on the same basis: one wins, the other receives conflict and remakes over the new snapshot, without loss or duplication', async t => {
  const { table, publisher, prepare } = await world(t);
  await publisher.publish(prepare('run-0', 's1', null).request);
  const a = prepare('run-a', 's2a', 's1', 'linhas de A');
  const b = prepare('run-b', 's2b', 's1', 'linhas de B');
  assert.equal((await publisher.publish(a.request)).alreadyPublished, false);
  await assert.rejects(publisher.publish(b.request), (error: unknown) => error instanceof PublishConflict && error.currentSnapshotId === 's2a');
  assert.equal(table.mainId, icebergSnapshotId('s2a'));
  // Whoever lost is preparing again, now on s2a, and publishing.
  const again = prepare('run-b', 's3b', 's2a', 'linhas de B');
  await publisher.publish(again.request);
  assert.deepEqual(table.snapshots.map(snapshot => snapshot.summary[summaryKeys.snapshotId]), ['s1', 's2a', 's3b']);
  assert.equal(table.snapshots.filter(snapshot => snapshot.summary[summaryKeys.snapshotId] === 's3b').length, 1);
  assert.equal(table.snapshots[2]!.parentId, icebergSnapshotId('s2a'));
});

test('lost commit response: the publisher reads the table and finds exactly a snapshot without repeating the commit', async t => {
  const { polaris, table, publisher, prepare } = await world(t);
  const { request, descriptor } = prepare('run-1', 'snap-perdido', null);
  polaris.faults.push({ kind: 'drop-response-after-commit' });
  const result = await publisher.publish(request);
  assert.equal(result.alreadyPublished, true);
  assert.equal(polaris.commits.filter(commit => commit.applied).length, 1);
  const found = table.snapshots.filter(snapshot => snapshot.summary[summaryKeys.snapshotId] === 'snap-perdido');
  assert.equal(found.length, 1);
  assert.equal(found[0]!.summary[summaryKeys.metadataDigest], descriptor.digest);
});

test('commit that did not arrive (503 before recording) is repeated safely; 503 always turns PublisherUnavailable and nothing changes', async t => {
  const { polaris, table, publisher, prepare } = await world(t);
  const first = prepare('run-1', 's1', null);
  polaris.faults.push({ kind: 'status-before-commit', status: 503 });
  assert.equal((await publisher.publish(first.request)).alreadyPublished, false);
  assert.equal(table.snapshots.length, 1);
  const second = prepare('run-2', 's2', 's1');
  for (let i = 0; i < 3; i += 1) polaris.faults.push({ kind: 'status-before-commit', status: 503 });
  await assert.rejects(publisher.publish(second.request), PublisherUnavailable);
  assert.equal(table.mainId, icebergSnapshotId('s1'));
});

test('corrupted file, adulterated descriptor, missing descriptor or other commit: PublisherUnavailable and table does not change', async t => {
  const { aws, polaris, table, publisher, prepare } = await world(t);
  const good = prepare('run-1', 's1', null);
  aws.corrupt([...aws.objects.keys()].find(key => key.endsWith('part-0.parquet'))!);
  await assert.rejects(publisher.publish(good.request), PublisherUnavailable);

  const tampered = prepare('run-2', 's2', null);
  const key = [...aws.objects.keys()].find(candidate => candidate.endsWith('/run_2d2/a1/stage.json') || candidate.includes('runs/run_2d2/a1/stage.json'))!;
  const parsed = JSON.parse(aws.objects.get(key)!.bytes.toString('utf8')) as StageDescriptor;
  parsed.content.snapshot.manifestList = `s3://datacube/outra-tabela/metadata/x.avro`;
  aws.put(key, JSON.stringify(parsed));
  await assert.rejects(publisher.publish(tampered.request), PublisherUnavailable);

  const wrongDigest = prepare('run-3', 's3', null);
  await assert.rejects(publisher.publish({ ...wrongDigest.request, metadataDigest: `sha256:${'0'.repeat(64)}` }), PublisherUnavailable);
  await assert.rejects(publisher.publish({ ...wrongDigest.request, attemptId: 'sem-preparo' }), PublisherUnavailable);
  assert.equal(table.snapshots.length, 0);
  assert.equal(polaris.commits.length, 0);
});

test('the different physical pointer than expected is conflict even before reading the descriptor; nonexistent table is unavailable.', async t => {
  const { polaris, publisher, prepare } = await world(t);
  await publisher.publish(prepare('run-1', 's1', null).request);
  const stale = prepare('run-2', 's2', null);
  await assert.rejects(publisher.publish(stale.request), (error: unknown) => error instanceof PublishConflict && error.currentSnapshotId === 's1');
  polaris.tables.clear();
  await assert.rejects(publisher.publish(stale.request), PublisherUnavailable);
});

test('schema evolution in the same commit: add-schema + set-current-schema(-1) with current schema requirement', async t => {
  const { polaris, table, publisher, aws } = await world(t);
  const ds = dataset();
  const descriptor = stage(aws, polaris, { dataset: ds, runId: 'run-1', attemptId: 'a1', snapshotId: 's1', expectedSnapshotId: null, schemaUpdate: { schema: { type: 'struct', 'schema-id': 1, fields: [{ id: 1, name: 'id', type: 'long', required: true }] }, lastColumnId: 1 } });
  await publisher.publish({ dataset: ds, expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: descriptor.digest, runId: 'run-1', attemptId: 'a1', fencingToken: 1 });
  assert.equal(table.currentSchemaId, 1);
  const sent = polaris.commits[0]!;
  assert.deepEqual((sent.requirements as Array<{ type: string }>).map(requirement => requirement.type), ['assert-table-uuid', 'assert-ref-snapshot-id', 'assert-current-schema-id']);
  assert.deepEqual((sent.updates as Array<{ action: string }>).map(update => update.action), ['add-schema', 'set-current-schema', 'add-snapshot', 'set-snapshot-ref']);
});

test('publish budget: S3 slow bursts the deadline and the call in progress is cut by what\'s left of it; nothing reaches Polaris', async t => {
  const { aws, polaris, publisher, prepare } = await world(t);
  const slow = new PolarisSnapshotPublisher({
    polaris: new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => polaris.credential, timeoutMs: 2000 }),
    s3: new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, retries: 0, timeoutMs: 10_000 }),
    timeoutMs: 500,
  });
  const { request } = prepare('run-1', 's1', null);
  aws.delayMs = 3000;
  const started = Date.now();
  await assert.rejects(slow.publish(request), PublisherUnavailable);
  // The limit of each call is what remains of the budget (500 ms), not the client's 10 s or the server's 3 s.
  assert.ok(Date.now() - started < 1500, `demorou ${Date.now() - started} ms`);
  assert.equal(polaris.commits.length, 0);
  aws.delayMs = 0;
  assert.equal((await publisher.publish(request)).alreadyPublished, false);
});

test('attempt file limit: above 256 the descriptor is refused before any conference', async () => {
  const sample = JSON.parse(readFileSync(new URL('../../../../adapters/engines/iceberg-publisher/tests/vectors/descriptor-sample.json', import.meta.url), 'utf8')) as StageDescriptor;
  const file = sample.content.files[0]!;
  sample.content.files = Array.from({ length: maxStagedFiles }, () => file);
  assert.doesNotThrow(() => parseDescriptor(Buffer.from(JSON.stringify(sample))));
  sample.content.files = Array.from({ length: maxStagedFiles + 1 }, () => file);
  assert.throws(() => parseDescriptor(Buffer.from(JSON.stringify(sample))), DescriptorError);
  assert.equal(maxStagedFiles, 256);
});

test('the table folder is the derivative of the dataset: d-sales2 is not d-sales, and warehouse or namespace alone are rejected', () => {
  const dataset = { tenantId: 'tenant-a', workspaceId: 'ws', id: 'sales' };
  const base = 's3://datacube/warehouse/t-tenant_2da-w-ws';
  assert.equal(tableKeyOf(`${base}/d-sales`, 'datacube', dataset), 'warehouse/t-tenant_2da-w-ws/d-sales');
  assert.equal(tableKeyOf(`${base}/d-sales/`, 'datacube', dataset), 'warehouse/t-tenant_2da-w-ws/d-sales');
  for (const wrong of [`${base}/d-sales2`, `${base}/d-sales2/data`, base, 's3://datacube/warehouse', 's3://datacube', `s3://datacube/warehouse/t-outro-w-ws/d-sales`, `s3://outro-bucket/warehouse/t-tenant_2da-w-ws/d-sales`]) {
    assert.throws(() => tableKeyOf(wrong, 'datacube', dataset), RangeError, wrong);
  }
  assert.equal(expectedTableKey(dataset), 'warehouse/t-tenant_2da-w-ws/d-sales');
});

test('the same physical id with other logical id (forced collision number x hash) or other run/attempt is PublishConflict, never "ever published"', async t => {
  const { publisher, prepare } = await world(t);
  const first = prepare('run-1', 'snap-primeiro', null);
  await publisher.publish(first.request);
  // Numerical logic id that is exactly the physical id of the above text: same physical id, other logical id.
  const collidingId = icebergSnapshotId('snap-primeiro');
  await assert.rejects(publisher.publish({ ...first.request, newSnapshotId: collidingId }), (error: unknown) => error instanceof PublishConflict && error.currentSnapshotId === 'snap-primeiro');
  // Same logical id and digest, but from another run or attempt: the summary of the published snapshot says it was another commit.
  await assert.rejects(publisher.publish({ ...first.request, runId: 'outro-run' }), PublishConflict);
  await assert.rejects(publisher.publish({ ...first.request, attemptId: 'a2' }), PublishConflict);
  assert.equal((await publisher.publish(first.request)).alreadyPublished, true);
});

test('bytes in flight: large files checked together never pass from the limit, and what does not fit on the limit only has the size checked', async t => {
  const { aws, polaris } = await world(t);
  const ds = dataset();
  const budget = 100_000;
  const big = (name: string, size: number, fill: number) => ({ name, bytes: Buffer.alloc(size, fill) });
  const files = [big('a.parquet', 40_000, 1), big('b.parquet', 40_000, 2), big('c.parquet', 40_000, 3), big('d.parquet', 40_000, 4), big('e.parquet', 40_000, 5), big('f.parquet', 40_000, 6)];
  const sizes = new Map<string, number>();
  const fetched: string[] = [];
  // It spies on the readings of data files: it sums up, at every instant, the size of those being read (and stored in memory).
  class Spy extends S3Client {
    inFlight = 0;
    peak = 0;
    override async getObject(key: string, options?: { deadline?: number }): Promise<Uint8Array> {
      const size = sizes.get(key);
      if (size === undefined) return super.getObject(key, options);
      fetched.push(key);
      this.inFlight += size;
      this.peak = Math.max(this.peak, this.inFlight);
      try {
        return await super.getObject(key, options);
      } finally {
        this.inFlight -= size;
      }
    }
  }
  const spyOf = (verifyBudgetBytes: number) => {
    const s3 = new Spy({ endpoint: aws.url, bucket: 'datacube', credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, retryDelayMs: 1 });
    const polarisClient = new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => polaris.credential, timeoutMs: 2000 });
    return { s3, publisher: new PolarisSnapshotPublisher({ polaris: polarisClient, s3, verifyBudgetBytes }) };
  };
  const prepare = (runId: string, snapshotId: string, expected: string | null, extraFiles: Array<{ name: string; bytes: Buffer }>) => {
    const descriptor = stage(aws, polaris, { dataset: ds, runId, attemptId: 'a1', snapshotId, expectedSnapshotId: expected, extraFiles });
    const tableKey = keyOfLocation(polaris.table(tableIdentifier(ds)).location, aws.bucket);
    for (const extra of extraFiles) sizes.set(`${attemptPaths(tableKey, runId, 'a1').data}${extra.name}`, extra.bytes.length);
    return { descriptor, request: { dataset: ds, expectedSnapshotId: expected, newSnapshotId: snapshotId, metadataDigest: descriptor.digest, runId, attemptId: 'a1', fencingToken: 1 } as PublishRequest };
  };
  aws.delayMs = 40; // readings really overlap

  // Control: with a loose limit the same scenario passes from the limit of 100,000 (without this the test would prove nothing).
  const control = spyOf(10_000_000);
  const first = prepare('run-ctl', 's-ctl', null, files);
  await control.publisher.publish(first.request);
  assert.ok(control.s3.peak > budget, `The peak was just ${control.s3.peak}`);

  // With the limit of 100 000: at most two files of 40 000 together, and yet there is competition.
  fetched.length = 0;
  const limited = spyOf(budget);
  const second = prepare('run-lim', 's-lim', 's-ctl', [...files, big('enorme.parquet', 150_000, 9)]);
  await limited.publisher.publish(second.request);
  assert.ok(limited.s3.peak <= budget, `${limited.s3.peak} peak passed from the ${budget} ceiling`);
  assert.ok(limited.s3.peak >= 80_000, `${limited.s3.peak} peak: no competition`);
  assert.equal(limited.s3.inFlight, 0);
  // The file larger than the limit is never read (only size is checked); the others, all.
  assert.ok(!fetched.some(key => key.endsWith('enorme.parquet')));
  assert.equal(fetched.filter(key => key.endsWith('.parquet') && !key.endsWith('part-0.parquet')).length, files.length);
  assert.equal(polaris.table(tableIdentifier(ds)).snapshots.length, 2);
});

test('ByteBudget: reserve respects the limit, who does not fit wait, release is idempotent and request above the limit is error', async () => {
  const budget = new ByteBudget(100);
  const a = await budget.acquire(60);
  const order: string[] = [];
  const waiting = budget.acquire(60).then(release => { order.push('segundo'); return release; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(order, [], '60 + 60 > 100: espera');
  assert.equal(budget.used, 60);
  a();
  a(); // twice release does not double return
  const b = await waiting;
  assert.deepEqual(order, ['segundo']);
  assert.equal(budget.used, 60);
  b();
  assert.equal(budget.used, 0);
  assert.equal(budget.peak, 60);
  await assert.rejects(budget.acquire(101), RangeError);
  assert.throws(() => new ByteBudget(0), RangeError);
  assert.equal(defaultVerifyBudgetBytes, 32 * 1024 * 1024);
});

test('full writing record: Polaris token is not used (closed failure), publish is unavailable and no commit exits', async t => {
  const { polaris, publisher, prepare } = await world(t);
  const { request } = prepare('run-1', 's1', null);
  fillTemporaryRegistry();
  try {
    await assert.rejects(publisher.publish(request), PublisherUnavailable);
    assert.equal(polaris.commits.length, 0);
  } finally {
    clearRegisteredSecrets();
  }
  assert.equal((await publisher.publish(request)).alreadyPublished, false);
});
