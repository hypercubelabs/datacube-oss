// Proof with the Polaris and the real SeaweedFS (Job armazenamento.yml, in a container on the internal Compose network).
//   1. create, attach and read (Iceberg v2: PyIceberg records, the publisher publishes, the adapter reads, time travel);
//   2. two appends of the same base: one wins, the other receives conflict and remakes, without loss or duplication;
//   3. Lost commit response (proxy that discards the answer after Polaris save) finds exactly a snapshot;
//   4. end-to-end logic catalog (Snapshot commit publishes in Polaris; old base is 409);
//   5. SHA-256-staging conferred by SeaweedFS and disposal of unpublished attempt;
//   6. Temporary credentials via STS: attached to the table, read only, expired is denied;
//   7. Reading per page: revocation in the middle of reading = no new page.
// Without DATACUBE_POLARIS_ENDPOINT (outside the job) the tests are skipped.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { Denied, PublishConflict } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ResourceRef } from '@datacube/contracts-ts';
import { readPolarisCredential } from '../../src/config.ts';
import { PolarisClient } from '../../src/iceberg.ts';
import { attemptPaths, icebergSnapshotId, keyOfLocation, summaryKeys, tableIdentifier } from '../../src/naming.ts';
import { PolarisSnapshotPublisher } from '../../src/publisher.ts';
import type { ResultHeader } from '../../src/reader.ts';
import { S3Client, S3Error } from '../../src/s3.ts';
import { sha256Hex } from '../../src/sigv4.ts';
import { A, WS, buildRealWorld, ctx, human, python, row, scanIds, schema, stage } from './world.ts';
import type { RealWorld } from './world.ts';

const skip = !process.env.DATACUBE_POLARIS_ENDPOINT && 'sem Polaris e SeaweedFS (rode pelo job armazenamento.yml)';
const timeout = 300_000;
let w: RealWorld;
/** Dataset of the logical catalog with confirmed snapshot (test 4), reused by the accreditation and reading tests per page. */
let committed = '';

const ref = (id: string): ResourceRef => ({ tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'r1' });
const request = (datasetId: string, spec: { runId: string; next: string; expected: string | null; metadataDigest: string }) => ({
  dataset: ref(datasetId), expectedSnapshotId: spec.expected, newSnapshotId: spec.next, metadataDigest: spec.metadataDigest, runId: spec.runId, attemptId: 'a1', fencingToken: 1,
});
const tableOf = (datasetId: string) => w.polaris.loadTable(tableIdentifier({ tenantId: A, workspaceId: WS, id: datasetId }));
const logicalIds = async (datasetId: string) => (await tableOf(datasetId))!.snapshots.map(snapshot => snapshot.summary[summaryKeys.snapshotId]);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

before(async () => { if (!skip) w = await buildRealWorld(); });
after(async () => { if (w) await w.close(); });

test('create, attach and read: PyIceberg save, the publisher publishes, the adapter reads; time travel; repeat is idempotent', { skip, timeout }, async () => {
  const ds = await w.dataset('criar-anexar-ler');
  const first = await stage(ds, { runId: 'run-1', snapshotId: 'snap-1', expected: null, rows: [row(1), row(2, 'oi'), row(3)] });
  const request1 = request(ds, { runId: 'run-1', next: 'snap-1', expected: null, metadataDigest: first.metadataDigest });
  assert.equal((await w.publisher.publish(request1)).alreadyPublished, false);
  assert.equal((await w.publisher.publish(request1)).alreadyPublished, true, 'lost response between the publication and the COMMIT of the database: the retry confirms the pointer');
  const table = (await tableOf(ds))!;
  assert.equal(table.mainSnapshotId, icebergSnapshotId('snap-1'));
  assert.equal(table.snapshots[0]!.summary[summaryKeys.metadataDigest], first.metadataDigest);
  assert.deepEqual(await scanIds(ds), ['1', '2', '3']);

  const second = await stage(ds, { runId: 'run-2', snapshotId: 'snap-2', expected: 'snap-1', rows: [row(4), row(5)] });
  await w.publisher.publish(request(ds, { runId: 'run-2', next: 'snap-2', expected: 'snap-1', metadataDigest: second.metadataDigest }));
  assert.deepEqual(await scanIds(ds), ['1', '2', '3', '4', '5']);
  assert.deepEqual(await scanIds(ds, 'snap-1'), ['1', '2', '3'], 'the previous snapshot keeps the content (time travel)');
  // After the pointer walked, repeating the first commit is conflict (the basis is no longer expected), never "ever published".
  await assert.rejects(w.publisher.publish(request1), (error: unknown) => error instanceof PublishConflict && error.currentSnapshotId === 'snap-2');
});

test('two appends of the same base: one wins, the other receives conflict and remakes, without loss or duplication', { skip, timeout }, async () => {
  const ds = await w.dataset('dois-appends');
  const base = await stage(ds, { runId: 'run-0', snapshotId: 'base', expected: null, rows: [row(1)] });
  await w.publisher.publish(request(ds, { runId: 'run-0', next: 'base', expected: null, metadataDigest: base.metadataDigest }));
  // The two prepare on the same basis before any publication.
  const a = await stage(ds, { runId: 'run-a', snapshotId: 'vence', expected: 'base', rows: [row(10)] });
  const b = await stage(ds, { runId: 'run-b', snapshotId: 'perde', expected: 'base', rows: [row(11)] });
  assert.equal((await w.publisher.publish(request(ds, { runId: 'run-a', next: 'vence', expected: 'base', metadataDigest: a.metadataDigest }))).alreadyPublished, false);
  await assert.rejects(w.publisher.publish(request(ds, { runId: 'run-b', next: 'perde', expected: 'base', metadataDigest: b.metadataDigest })), (error: unknown) => error instanceof PublishConflict && error.currentSnapshotId === 'vence');
  assert.deepEqual(await scanIds(ds), ['1', '10'], 'The loser left no line');
  // Whoever lost remakes about the new snapshot (another attempt) and publishes.
  const again = await stage(ds, { runId: 'run-b2', snapshotId: 'refeito', expected: 'vence', rows: [row(11)] });
  await w.publisher.publish(request(ds, { runId: 'run-b2', next: 'refeito', expected: 'vence', metadataDigest: again.metadataDigest }));
  assert.deepEqual(await scanIds(ds), ['1', '10', '11'], 'no loss and no duplication');
  assert.deepEqual(await logicalIds(ds), ['base', 'vence', 'refeito']);
  // The attempt you lost didn't publish anything: discarding is safe, and what you published doesn't rule out.
  assert.ok((await w.gateway.discardAttempt(ref(ds), 'run-b', 'a1')).deleted >= 3);
  await assert.rejects(w.gateway.discardAttempt(ref(ds), 'run-a', 'a1'), /já publicou/);
  assert.deepEqual(await scanIds(ds), ['1', '10', '11']);
});

test('Lost commit response: Polaris records, the answer goes away, and reconciliation finds exactly a snapshot', { skip, timeout }, async () => {
  const ds = await w.dataset('resposta-perdida');
  const base = await stage(ds, { runId: 'run-0', snapshotId: 'base', expected: null, rows: [row(1)] });
  await w.publisher.publish(request(ds, { runId: 'run-0', next: 'base', expected: null, metadataDigest: base.metadataDigest }));
  const next = await stage(ds, { runId: 'run-1', snapshotId: 'perdido', expected: 'base', rows: [row(2)] });

  // HTTP proxy up to the actual Polaris that discards the PRIMEIRO commit response (after Polaris has responded 200), as in F0.
  const upstream = process.env.DATACUBE_POLARIS_ENDPOINT!;
  let dropped = 0;
  const proxy: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => void (async () => {
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !['host', 'connection', 'content-length', 'accept-encoding'].includes(name)).map(([name, value]) => [name, String(value)]));
      const body = Buffer.concat(chunks);
      const response = await fetch(`${upstream}${req.url}`, { method: req.method, headers, ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body }) });
      const payload = Buffer.from(await response.arrayBuffer());
      if (req.method === 'POST' && /\/tables\/[^/]+$/.test(req.url ?? '') && response.status === 200 && dropped === 0) {
        dropped += 1;
        req.socket.destroy();
        return;
      }
      res.writeHead(response.status, { 'content-type': response.headers.get('content-type') ?? 'application/json', 'content-length': String(payload.length) });
      res.end(payload);
    })().catch(() => req.socket.destroy()));
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const address = proxy.address();
    const lossy = new PolarisSnapshotPublisher({
      polaris: new PolarisClient({ endpoint: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`, catalog: 'datacube', credential: () => readPolarisCredential(process.env.DATACUBE_POLARIS_CREDENTIAL_FILE!) }),
      s3: w.s3,
    });
    const result = await lossy.publish(request(ds, { runId: 'run-1', next: 'perdido', expected: 'base', metadataDigest: next.metadataDigest }));
    assert.equal(dropped, 1, 'commit response was even discarded');
    assert.equal(result.alreadyPublished, true, 'commit had valid: the pointer was already in the new snapshot');
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
  assert.equal((await logicalIds(ds)).filter(id => id === 'perdido').length, 1, 'exactly a snapshot with logical id');
  assert.deepEqual(await scanIds(ds), ['1', '2'], 'one line only, without duplicate');
});

test('end-to-end logical catalog: the snapshot commit publishes in Polaris; old base and repeated key', { skip, timeout }, async () => {
  committed = await w.dataset('catalogo-ponta-a-ponta');
  const first = await stage(committed, { runId: 'run-1', snapshotId: 'cat-1', expected: null, rows: [row(1), row(2), row(3), row(4)] });
  const receipt = await w.commit(committed, { expected: null, next: 'cat-1', metadataDigest: first.metadataDigest, runId: 'run-1', attemptId: 'a1' });
  assert.equal((await tableOf(committed))!.mainSnapshotId, icebergSnapshotId('cat-1'));
  assert.deepEqual(await w.commit(committed, { expected: null, next: 'cat-1', metadataDigest: first.metadataDigest, runId: 'run-1', attemptId: 'a1' }), receipt, 'the same key returns the same receipt');
  const stale = await stage(committed, { runId: 'run-2', snapshotId: 'cat-2', expected: null, rows: [row(9)] }).catch(error => error as Error);
  // Prepare on null basis after commit is already rejected by the adapter itself (the base is not expected)...
  assert.ok(stale instanceof Error && /base_mismatch/.test(stale.message));
  // ...and the logical catalog refuses the 409 old-based commit without touching the Polaris.
  await assert.rejects(w.commit(committed, { expected: null, next: 'cat-9', metadataDigest: first.metadataDigest, runId: 'run-9', attemptId: 'a1', key: 'outra-chave' }), (error: unknown) => error instanceof Refusal && error.status === 409);
  assert.deepEqual(await logicalIds(committed), ['cat-1']);
});

test('timing: hash checked on recording (SeaweedFS relique); wrong hash announced does not record; attempt discard', { skip, timeout }, async () => {
  const scope = { tenantId: A, workspaceId: WS, runId: 'run-staging', attemptId: 'a1' };
  const bytes = Buffer.from('saída do worker');
  const staged = await w.gateway.putStaged(scope, 'out.bin', bytes, sha256Hex(bytes));
  const head = await w.s3.headObject(staged.key);
  assert.equal(head?.size, bytes.length);
  // Hash metadata usually comes back from SeaweedFS; if it doesn't come back, the deep conference (reread and recalculate) has already been worth the recording.
  if (head?.metadata['dc-sha256'] !== undefined) assert.equal(head.metadata['dc-sha256'], staged.sha256);
  await w.gateway.verifyStaged([staged], { deep: true });
  await assert.rejects(w.gateway.putStaged(scope, 'ruim.bin', bytes, sha256Hex('outra coisa')), Refusal);
  assert.equal(await w.s3.headObject(`${staged.key.replace('out.bin', 'ruim.bin')}`), null);
  assert.equal(await w.gateway.discardStaging(scope), 1);
  assert.equal(await w.s3.headObject(staged.key), null);
});

test('temporary credentials via STS: attached to the table, read only, short life; outside the table, writing and expired are denied', { skip, timeout }, async () => {
  const other = await w.dataset('outra-tabela');
  const otherStage = await stage(other, { runId: 'run-1', snapshotId: 'o-1', expected: null, rows: [row(7)] });
  await w.publisher.publish(request(other, { runId: 'run-1', next: 'o-1', expected: null, metadataDigest: otherStage.metadataDigest }));
  await w.rule({ policyId: 'r-dan', subject: { kind: 'human', id: 'dan' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'amount', 'at', 'note'] });
  await w.rule({ policyId: 'r-bia', subject: { kind: 'human', id: 'bia' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id'] });

  const issued = await w.run(session => w.issuer.issueRead(session, human('dan'), committed, ctx));
  assert.ok(!(issued instanceof Denied));
  // The job fixes the STS limit to 60 s (DATACUBE_EXPECT_STS_MAX_SECONDS); without it it is worth the installation standard (15 min).
  const maxSeconds = Number(process.env.DATACUBE_EXPECT_STS_MAX_SECONDS ?? 900);
  const lifetimeMs = Date.parse(issued.expiresAt) - Date.now();
  assert.ok(lifetimeMs > 0 && lifetimeMs <= (maxSeconds + 5) * 1000, `short life (${lifetimeMs} ms for a ${maxSeconds} roof s)`);
  const temporary = new S3Client({ endpoint: issued.endpoint, bucket: issued.bucket, credentials: { accessKeyId: issued.accessKeyId, secretAccessKey: issued.secretAccessKey, sessionToken: issued.sessionToken }, retries: 0 });
  let data = '';
  for await (const object of w.s3.listObjects(`${issued.prefix}/data/`)) if (object.key.endsWith('.parquet')) data = object.key;
  assert.ok(data, 'the table has data file');
  assert.ok((await temporary.getObject(data)).length > 0, 'the credentials reads files from the table itself');

  const foreign = (await tableOf(other))!;
  let foreignKey = '';
  for await (const object of w.s3.listObjects(`${keyOfLocation(foreign.location, 'datacube')}/data/`)) foreignKey = object.key;
  assert.ok(foreignKey, 'the other table has data file');
  const denied = (promise: Promise<unknown>) => assert.rejects(promise, (error: unknown) => error instanceof S3Error && error.status === 403);
  await denied(temporary.getObject(foreignKey));
  await assert.rejects(temporary.listObjects(`${issued.prefix}/`).next(), (error: unknown) => error instanceof S3Error && error.status === 403, 'sem listagem');
  await denied(temporary.putObject(`${issued.prefix}/data/intruso.parquet`, Buffer.from('x')));
  await denied(temporary.putObject('warehouse/fora-da-tabela.txt', Buffer.from('x')));

  // Anyone who does not read everything (just a column) or has no rule does not receive gross credentials.
  const partial = await w.run(session => w.issuer.issueRead(session, human('bia'), committed, ctx));
  assert.ok(partial instanceof Denied && partial.refusal.status === 403);
  const stranger = await w.run(session => w.issuer.issueRead(session, human('estranho'), committed, ctx));
  assert.ok(stranger instanceof Denied && stranger.refusal.status === 404);

  // Win: STS of SeaweedFS refuses after the deadline (job fixes life in 60 s).
  await sleep(Math.max(0, Date.parse(issued.expiresAt) - Date.now()) + 4_000);
  await denied(temporary.getObject(data));
});

test('page-by-page reading with the revalidated policy: revoked in the middle, no new page and no access to storage', { skip, timeout }, async () => {
  await w.rule({ policyId: 'r-leitor', subject: { kind: 'human', id: 'leitor' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'amount', 'at', 'note'] });
  // Materialized result: the adapter reads the snapshot, the gateway records the NDJSON with the hash checked.
  const scanned = await python('scan', { dataset: ref(committed), schema, snapshotId: 'cat-1' });
  assert.equal(scanned.code, 0, scanned.stderr);
  const access = await w.run(session => w.catalog.datasetAccess(session, human('leitor'), committed, ctx));
  assert.ok(!(access instanceof Denied));
  const header: ResultHeader = { format: 'datacube.result.v1', run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-q', version: 'v1' }, snapshot: access.snapshot, schema, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  await w.gateway.putResult(A, WS, 'resultado-1', header, Buffer.from(scanned.stdout));

  const read = (cursor?: string) => w.run(session => w.reader.readPage(session, human('leitor'), { datasetId: committed, resultId: 'resultado-1' }, { ...(cursor ? { cursor } : {}), limit: 2 }, ctx));
  const first = await read();
  assert.ok(!(first instanceof Denied));
  assert.equal(first.rows.length, 2);
  assert.ok(first.page.nextCursor);
  assert.ok(w.s3.ranges > 0);

  await w.rule({ policyId: 'r-leitor', subject: { kind: 'human', id: 'leitor' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id'], expiresAt: new Date(Date.now() - 60_000) });
  const before = w.s3.ranges;
  const second = await read(first.page.nextCursor!);
  assert.ok(second instanceof Denied && second.refusal.status === 404, 'the next page is denied');
  assert.equal(w.s3.ranges, before, 'no track reading in storage after revocation');
});
