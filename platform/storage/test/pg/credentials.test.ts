// Temporary reading credentials: only go for full reading and allowed AGORA; it is stuck to the table and wins within the deadline.
// Who has only part of the columns, line filter, no rule or column does not receive credential (and STS is not even called).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Denied } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { clearRegisteredSecrets } from '@datacube/telemetry';
import { keyOfLocation, tableIdentifier } from '../../src/naming.ts';
import { S3Client, S3Error } from '../../src/s3.ts';
import type { ReadCredential } from '../../src/credentials.ts';
import { fillTemporaryRegistry } from '../support/registry.ts';
import { A, WS, buildWorld, ctx, human, refusalOf } from './world.ts';
import type { World } from './world.ts';

let w: World;
let tableKey: string;

const issue = (who: string) => w.run(session => w.issuer.issueRead(session, human(who), w.datasetId, ctx));
const readerOf = (credential: ReadCredential) => new S3Client({ endpoint: credential.endpoint, bucket: credential.bucket, credentials: { accessKeyId: credential.accessKeyId, secretAccessKey: credential.secretAccessKey, sessionToken: credential.sessionToken }, retryDelayMs: 1 });

before(async () => {
  w = await buildWorld();
  tableKey = keyOfLocation(w.polaris.table(tableIdentifier({ tenantId: A, workspaceId: WS, id: w.datasetId })).location, 'datacube');
  const rule = (subject: string, columns: string[], digest: string | null = null) => w.rule({ policyId: `r-${subject}`, subject: { kind: 'human', id: subject }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: columns, rowFilterDigest: digest });
  await rule('dan', ['id', 'region', 'amount', 'secret']);
  await rule('bia', ['id', 'amount']);
  await rule('ana', ['id', 'region', 'amount', 'secret'], w.filters.brOnly);
  await rule('sem', []);
  w.aws.put(`${tableKey}/data/a.parquet`, 'dentro');
  w.aws.put('warehouse/outra-tabela/data/b.parquet', 'fora');
});
after(async () => { await w.close(); });

test('integral reading receives credential attached to the table: reads inside, does not read outside, does not write and wins within the deadline; the issue is on the track', async () => {
  w.aws.stsMaxSeconds = 20;
  const credential = await issue('dan');
  assert.ok(!(credential instanceof Denied));
  assert.equal(credential.prefix, tableKey);
  assert.ok(Date.parse(credential.expiresAt) - Date.now() <= 21_000);
  const call = w.aws.stsCalls.at(-1)!;
  assert.equal(call.roleArn, 'arn:aws:iam::000000000000:role/DatacubeReader');
  assert.deepEqual(call.policy.Statement.flatMap(statement => statement.Action), ['s3:GetObject']);
  const reader = readerOf(credential);
  assert.equal(Buffer.from(await reader.getObject(`${tableKey}/data/a.parquet`)).toString(), 'dentro');
  await assert.rejects(reader.getObject('warehouse/outra-tabela/data/b.parquet'), (error: unknown) => error instanceof S3Error && error.status === 403);
  await assert.rejects(reader.putObject(`${tableKey}/data/x.parquet`, Buffer.from('x')), (error: unknown) => error instanceof S3Error && error.status === 403);
  w.aws.now = () => Date.now() + 30_000;
  await assert.rejects(reader.getObject(`${tableKey}/data/a.parquet`), (error: unknown) => error instanceof S3Error && error.status === 403);
  w.aws.now = () => Date.now();
  const audited = await w.run(session => session.query<{ operation: string; decision: string }>("SELECT operation, decision FROM fundacao.audit WHERE operation = 'storage.credential.issue'"));
  assert.deepEqual(audited.rows, [{ operation: 'storage.credential.issue', decision: 'allowed' }]);
});

test('part of the columns, line filter, no rule or column: no credential and STS is not called', async () => {
  const calls = w.aws.stsCalls.length;
  for (const [who, status] of [['bia', 403], ['ana', 403], ['sem', 403], ['estranho', 404]] as const) {
    const refusal = await refusalOf(issue(who));
    assert.equal(refusal.status, status, who);
  }
  assert.equal(w.aws.stsCalls.length, calls);
});

test('STS that returns life larger than requested: the credentials are not delivered', async () => {
  w.aws.stsForceSeconds = 7200;
  await assert.rejects(issue('dan'), (error: unknown) => error instanceof Refusal && error.status === 503);
  w.aws.stsForceSeconds = null;
  assert.ok(!((await issue('dan')) instanceof Denied));
});

test('deleted dataset (tombstone) does not receive credential or serves page: 404, without touching STS or object', async () => {
  await w.rule({ policyId: 'admins-delete', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['delete'] });
  assert.ok(!((await issue('dan')) instanceof Denied), 'before deleting the passerbook');
  const gone = await w.run(async session => w.catalog.tombstoneAsset(session, human('admin', ['admins']), w.datasetId, 'user_request', ctx));
  assert.ok(!(gone instanceof Denied));
  const calls = w.aws.stsCalls.length;
  const requests = w.aws.requests.length;
  assert.equal((await refusalOf(issue('dan'))).status, 404);
  const page = await refusalOf(w.run(session => w.reader.readPage(session, human('dan'), { datasetId: w.datasetId, resultId: w.resultId }, {}, ctx)));
  assert.equal(page.status, 404);
  assert.equal(w.aws.stsCalls.length, calls);
  assert.equal(w.aws.requests.length, requests);
});

test('location of table outside warehouse/<namespace>/<table> (namespace level or other table) does not become credential and STS is not called', async () => {
  const w2 = await buildWorld();
  try {
    await w2.rule({ policyId: 'r-dan', subject: { kind: 'human', id: 'dan' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'region', 'amount', 'secret'] });
    const table = w2.polaris.table(tableIdentifier({ tenantId: A, workspaceId: WS, id: w2.datasetId }));
    const original = table.location;
    const namespaceLevel = original.slice(0, original.lastIndexOf('/'));
    for (const wrong of [namespaceLevel, `${original}2`, 's3://datacube/warehouse']) {
      table.location = wrong;
      await assert.rejects(w2.run(session => w2.issuer.issueRead(session, human('dan'), w2.datasetId, ctx)), (error: unknown) => error instanceof Refusal && error.status === 503, wrong);
    }
    assert.equal(w2.aws.stsCalls.length, 0);
    table.location = original;
    assert.ok(!((await w2.run(session => w2.issuer.issueRead(session, human('dan'), w2.datasetId, ctx))) instanceof Denied));
  } finally {
    await w2.close();
  }
});

test('full writing record: no credentials are issued (503) and the STS is not even called; with space reissues', async () => {
  // World itself: the file already had the dataset deleted by a previous test.
  const w2 = await buildWorld();
  try {
    await w2.rule({ policyId: 'r-dan', subject: { kind: 'human', id: 'dan' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'region', 'amount', 'secret'] });
    const issue2 = () => w2.run(session => w2.issuer.issueRead(session, human('dan'), w2.datasetId, ctx));
    fillTemporaryRegistry();
    try {
      await assert.rejects(issue2(), (error: unknown) => error instanceof Refusal && error.status === 503);
      assert.equal(w2.aws.stsCalls.length, 0, 'STS not called');
    } finally {
      clearRegisteredSecrets();
    }
    assert.ok(!((await issue2()) instanceof Denied));
    assert.equal(w2.aws.stsCalls.length, 1);
  } finally {
    await w2.close();
  }
});
