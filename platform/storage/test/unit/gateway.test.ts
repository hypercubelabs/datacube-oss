// Gateway S3: record, read by track, list and delete; staging by run/attempt with checked checksum; disposal of attempt;
// temporary credentials attached to the table (inside reads, outside and written are denied, expired is denied).
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { REDACTED, clearRegisteredSecrets, redactText } from '@datacube/telemetry';
import { IntegrityError, StorageGateway } from '../../src/gateway.ts';
import { PolarisClient } from '../../src/iceberg.ts';
import { attemptPaths, stagingPrefix, summaryKeys, tableIdentifier } from '../../src/naming.ts';
import { S3Client, S3Error } from '../../src/s3.ts';
import { readSessionPolicy } from '../../src/credentials.ts';
import { sha256Hex } from '../../src/sigv4.ts';
import { StsError, assumeRole } from '../../src/sts.ts';
import { FakeAws } from '../support/fake-aws.ts';
import { FakePolaris } from '../support/fake-polaris.ts';
import { fillTemporaryRegistry } from '../support/registry.ts';
import { dataset,stage } from '../support/stage.ts';

async function world(t: TestContext) {
  const aws = new FakeAws();
  aws.addStatic('GATEWAYKEY', 'gateway-secret');
  const polaris = new FakePolaris();
  await Promise.all([aws.start(), polaris.start()]);
  t.after(() => Promise.all([aws.stop(), polaris.stop()]));
  const s3 = new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, retryDelayMs: 1 });
  const client = new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => polaris.credential });
  return { aws, polaris, s3, gateway: new StorageGateway({ s3, polaris: client }) };
}

test('S3: records with hash, reads by track, list with continuation, repeats 5xx and does not repeat 403', async t => {
  const { aws, s3 } = await world(t);
  const put = await s3.putObject('a/b/ç !.txt', Buffer.from('0123456789'));
  assert.equal(put.sha256, sha256Hex('0123456789'));
  assert.equal((await s3.headObject('a/b/ç !.txt'))?.metadata['dc-sha256'], put.sha256);
  assert.equal(Buffer.from((await s3.getRange('a/b/ç !.txt', 2, 4)).bytes).toString(), '234');
  assert.equal((await s3.getRange('a/b/ç !.txt', 50, 60)).bytes.length, 0);
  assert.equal(await s3.headObject('nao/existe'), null);
  aws.listPageSize = 2;
  for (const name of ['p/1', 'p/2', 'p/3', 'p/4', 'p/5']) await s3.putObject(name, Buffer.from(name));
  const listed: string[] = [];
  for await (const object of s3.listObjects('p/')) listed.push(object.key);
  assert.deepEqual(listed, ['p/1', 'p/2', 'p/3', 'p/4', 'p/5']);
  aws.failNext.push(500, 503);
  assert.equal(Buffer.from(await s3.getObject('p/3')).toString(), 'p/3');
  await assert.rejects(s3.deletePrefix('p'), RangeError);
  // Key with `..` would go to another object after URL normalization: it is never sent.
  await assert.rejects(s3.getObject('p/../a/b/x'), RangeError);
  await assert.rejects(s3.getObject('/p/1'), RangeError);
  assert.equal(await s3.deletePrefix('p/'), 5);
  const wrong = new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'outra' }, retryDelayMs: 1 });
  const before = aws.requests.length;
  await assert.rejects(wrong.getObject('a/b/ç !.txt'), (error: unknown) => error instanceof S3Error && error.status === 403 && !error.message.includes('outra'));
  assert.equal(aws.requests.length - before, 1);
});

test('staging by attempt: different hash not recorded; corrupted object at rest is caught at deep conference; discard clean prefix', async t => {
  const { aws, gateway } = await world(t);
  const scope = { tenantId: 'tenant-a', workspaceId: 'ws', runId: 'run-1', attemptId: 'a1' };
  const bytes = Buffer.from('saída do worker');
  await assert.rejects(gateway.putStaged(scope, 'out.bin', bytes, sha256Hex('outra coisa')), Refusal);
  assert.deepEqual(aws.keys(stagingPrefix('tenant-a', 'ws', 'run-1', 'a1')), []);
  const staged = await gateway.putStaged(scope, 'out.bin', bytes, sha256Hex(bytes));
  assert.equal(staged.key, `${stagingPrefix('tenant-a', 'ws', 'run-1', 'a1')}out.bin`);
  await gateway.verifyStaged([staged], { deep: true });
  assert.equal(Buffer.from(await gateway.readStaged(staged)).toString(), 'saída do worker');
  aws.corrupt(staged.key);
  await assert.rejects(gateway.verifyStaged([staged], { deep: true }), IntegrityError);
  await assert.rejects(gateway.readStaged(staged), IntegrityError);
  assert.equal(await gateway.discardStaging(scope), 1);
  assert.deepEqual(aws.keys('staging/'), []);
});

test('attempt disposal: deletes what has not been published and refuses to delete what has been', async t => {
  const { aws, polaris, gateway } = await world(t);
  const ds = dataset();
  const identifier = tableIdentifier(ds);
  const location = `s3://datacube/warehouse/${identifier.namespace[0]}/${identifier.name}`;
  const table = polaris.createTable(identifier, location);
  const key = location.replace('s3://datacube/', '');
  const orphan = attemptPaths(key, 'run-x', 'a1');
  const kept = attemptPaths(key, 'run-y', 'a1');
  for (const path of [`${orphan.data}p.parquet`, orphan.descriptor, `${kept.data}p.parquet`]) aws.put(path, 'x');
  // Polaris informing OUTRA folder similar name table (d-sales2 instead of d-sales): the discard refuses instead of deleting there.
  table.location = `${location}2`;
  await assert.rejects(gateway.discardAttempt(ds, 'run-x', 'a1'), RangeError);
  table.location = location;
  assert.equal(aws.keys(key).length, 3);
  assert.deepEqual(await gateway.discardAttempt(ds, 'run-x', 'a1'), { deleted: 2 });
  assert.deepEqual(aws.keys(key).length, 1);
  table.snapshots.push({ id: '5', parentId: null, sequenceNumber: 1, timestampMs: 1, manifestList: 'x', schemaId: 0, summary: { operation: 'append', [summaryKeys.runId]: 'run-y', [summaryKeys.attemptId]: 'a1' } });
  await assert.rejects(gateway.discardAttempt(ds, 'run-y', 'a1'), IntegrityError);
  assert.equal(aws.keys(key).length, 1);
});

test('descriptor recovery preserves identity of the snapshot, tenant and bytes attempted and rejected',async t=>{
  const {aws,polaris,gateway}=await world(t),ds=dataset();
  const identifier=tableIdentifier(ds),location=`s3://datacube/warehouse/${identifier.namespace[0]}/${identifier.name}`;
  polaris.createTable(identifier,location);
  assert.equal(await gateway.readAttemptDescriptor(ds,'wb-run','a1','wb-s1',null),null);
  const descriptor=stage(aws,polaris,{dataset:ds,runId:'wb-run',attemptId:'a1',snapshotId:'wb-s1',expectedSnapshotId:null,operation:'replace_snapshot'});
  assert.equal(await gateway.readAttemptDescriptor(ds,'wb-run','a1','wb-s1',null),descriptor.digest);
  await assert.rejects(gateway.readAttemptDescriptor(ds,'wb-run','a1','another-snapshot',null));
  assert.equal(await gateway.readAttemptDescriptor({...ds,tenantId:'other-tenant'},'wb-run','a1','wb-s1',null),null);
  const paths=attemptPaths(location.replace('s3://datacube/',''),'wb-run','a1');
  aws.corrupt(paths.descriptor);
  await assert.rejects(gateway.readAttemptDescriptor(ds,'wb-run','a1','wb-s1',null));
});

test('temporary STS credentials: attached to the table prefix, read only, expires on time and never worth more than the request', async t => {
  const { aws, s3 } = await world(t);
  const prefix = 'warehouse/t-tenant_2da-w-ws/d-sales';
  await s3.putObject(`${prefix}/data/a.parquet`, Buffer.from('dentro'));
  await s3.putObject('warehouse/t-tenant_2da-w-ws/d-outra/data/b.parquet', Buffer.from('fora'));
  const policy = readSessionPolicy('datacube', prefix) as { Statement: Array<{ Action: string[]; Resource: string[] }> };
  assert.deepEqual(policy.Statement.flatMap(statement => statement.Action), ['s3:GetObject']);
  assert.deepEqual(policy.Statement[0]!.Resource, [`arn:aws:s3:::datacube/${prefix}/*`]);
  assert.throws(() => readSessionPolicy('datacube', 'warehouse/*'), RangeError);
  assert.throws(() => readSessionPolicy('datacube', 'warehouse/../outro'), RangeError);

  aws.stsMaxSeconds = 20;
  const temporary = await assumeRole({ endpoint: aws.url, credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, roleArn: 'arn:aws:iam::000000000000:role/DatacubeReader', sessionName: 'dc-teste', durationSeconds: 900, policy });
  assert.ok(temporary.expiration.getTime() - Date.now() <= 21_000, 'server reduces requested life');
  const reader = new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: temporary, retryDelayMs: 1 });
  assert.equal(Buffer.from(await reader.getObject(`${prefix}/data/a.parquet`)).toString(), 'dentro');
  // No listing: Iceberg's reader receives the manifesto paths.
  await assert.rejects(reader.listObjects(`${prefix}/`).next(), (error: unknown) => error instanceof S3Error && error.status === 403);
  await assert.rejects(reader.getObject('warehouse/t-tenant_2da-w-ws/d-outra/data/b.parquet'), (error: unknown) => error instanceof S3Error && error.status === 403);
  await assert.rejects(reader.putObject(`${prefix}/data/novo.parquet`, Buffer.from('x')), (error: unknown) => error instanceof S3Error && error.status === 403);
  // The server clock is over time.
  aws.now = () => Date.now() + 25_000;
  await assert.rejects(reader.getObject(`${prefix}/data/a.parquet`), (error: unknown) => error instanceof S3Error && error.status === 403);
});

test('full writing record: the STS does not deliver credential that the wording would not recognize (closed failure)', async t => {
  const { aws } = await world(t);
  const policy = readSessionPolicy('datacube', 'warehouse/t-tenant_2da-w-ws/d-sales');
  const assume = () => assumeRole({ endpoint: aws.url, credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, roleArn: 'arn:aws:iam::000000000000:role/DatacubeReader', sessionName: 'dc-teste', durationSeconds: 900, policy });
  fillTemporaryRegistry();
  try {
    await assert.rejects(assume(), (error: unknown) => error instanceof StsError && error.code === 'RedactionRegistryFull');
  } finally {
    clearRegisteredSecrets();
  }
  const temporary = await assume();
  assert.ok(temporary.sessionToken.length > 0);
  // And the pass is written in the logs.
  assert.equal(redactText(`s ${temporary.secretAccessKey} e`), `s ${REDACTED} e`);
  clearRegisteredSecrets();
});
