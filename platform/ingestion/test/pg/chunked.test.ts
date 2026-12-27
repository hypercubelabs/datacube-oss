// Send in parts (Add data › Create table) against actual PostgreSQL and the fake S3: session, parts in order, completion by the path of normal submission,
// dropout, scan of abandoned sessions and who sees what. The Python function and the actual publication are in workers/dispatcher/test/pg/ingestao-grande.test.ts.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Denied, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { IngestionUpload } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { stagingPrefix } from '@datacube/storage';
import { CHUNK_BYTES, MAX_OPEN_UPLOADS, UPLOAD_TTL_MS } from '../../src/index.ts';
import { A, B, WS, buildIngestionWorld, createPedidos } from './world.ts';
import type { IngestionWorld } from './world.ts';

let world: IngestionWorld;
before(async () => { world = await buildIngestionWorld(); });
after(async () => { await world.close(); });

const header = 'pedido_id;cliente_id;data_pedido;valor;margem;status;documento';
/** Valid order CSV with `rows` lines (each ~70 bytes): 20 thousand lines give ~1,4 MB, three parts of 512 KiB. */
const csv = (rows: number, first = 1): Buffer => Buffer.from([header, ...Array.from({ length: rows }, (_, i) => `P-${String((first + i) % 100000).padStart(5, '0')};C001;22/10/2026;1.234,50;12,5;aberto;12.345.678/0001-90`)].join('\n') + '\n', 'utf8');
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
let counter = 0;
const key = (name: string): string => `${name}-${++counter}`;
const tenantOf = (who: ResolvedIdentity): string => who.principal.tenantId;
const refusal = async (promise: Promise<unknown>, status: number, code: string): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => error instanceof Refusal && error.status === status && error.code === code, `${status} ${code}`);
};
const denied = (value: unknown): Denied => { assert.ok(value instanceof Denied, 'I was hoping you\'d say no.'); return value; };

const open = (who: ResolvedIdentity, body: Record<string, unknown>, k = key('open')) => world.app.withTenant(tenantOf(who), s => world.service.createUpload(s, who, body, k, world.ctx('open')));
const opened = async (who: ResolvedIdentity, body: Record<string, unknown>): Promise<IngestionUpload> => unwrap(await open(who, body));
const put = (who: ResolvedIdentity, id: string, offset: number, bytes: Buffer, revision?: number) => world.app.withTenant(tenantOf(who), s => world.service.putChunk(s, who, id, offset, bytes, revision));
const complete = (who: ResolvedIdentity, id: string, revision?: number) => world.app.withTenant(tenantOf(who), s => world.service.completeUpload(s, who, id, revision, world.ctx('done')));
const read = (who: ResolvedIdentity, id: string) => world.app.withTenant(tenantOf(who), s => world.service.getUpload(s, who, id));
/** Sends the entire file as the screen sends: parts of 512 KiB, each with the revision returned by the previous one. */
async function sendAll(who: ResolvedIdentity, upload: IngestionUpload, bytes: Buffer): Promise<IngestionUpload> {
  let current = upload;
  for (let offset = current.receivedBytes; offset < bytes.length; offset = current.receivedBytes) current = unwrap(await put(who, current.ref.id, offset, bytes.subarray(offset, offset + CHUNK_BYTES), current.revision));
  return current;
}
const partsOf = (who: ResolvedIdentity, id: string): string[] => world.aws.keys(stagingPrefix(tenantOf(who), WS, `ingestion-upload-${id}`, 'parts'));

test('Three-part file: session, parts in order, completion turns normal upload with the same bytes and parts exit from staging', async () => {
  const connector = await createPedidos(world);
  const bytes = csv(20_000);
  assert.ok(bytes.length > 2 * CHUNK_BYTES && bytes.length < 3 * CHUNK_BYTES);
  const upload = await opened(world.ana, { connector: connector.ref.id, name: 'pedidos.csv', size: bytes.length, sha256: sha(bytes) });
  assert.deepEqual([upload.state, upload.receivedBytes, upload.chunkBytes, upload.maxBytes, upload.ingestion], ['open', 0, CHUNK_BYTES, 16 * 1024 ** 2, null]);
  const sent = await sendAll(world.ana, upload, bytes);
  assert.equal(sent.receivedBytes, bytes.length);
  assert.equal(partsOf(world.ana, upload.ref.id).length, 3);
  const { receipt, created } = unwrap(await complete(world.ana, upload.ref.id, sent.revision));
  assert.deepEqual([receipt.state, receipt.size, receipt.digest, receipt.fileName, created], ['validating', bytes.length, `sha256:${sha(bytes)}`, 'pedidos.csv', true]);
  // The upload file in the staging is the mounted file, byte a byte; the parts have been deleted.
  const staged = (await world.app.withTenant(A, s => s.query<{ staged_key: string }>('SELECT staged_key FROM dados.imports WHERE import_id = $1', [receipt.ref.id]))).rows[0]!.staged_key;
  assert.equal(sha(Buffer.from(await world.gateway.readStaged({ key: staged, size: bytes.length, sha256: sha(bytes) }))), sha(bytes));
  assert.deepEqual(partsOf(world.ana, upload.ref.id), []);
  const done = unwrap(await read(world.ana, upload.ref.id));
  assert.deepEqual([done.state, done.ingestion?.id], ['completed', receipt.ref.id]);
  // Finishing again returns the same shipment (the answer was lost, for example); nothing new is created.
  const again = unwrap(await complete(world.ana, upload.ref.id));
  assert.deepEqual([again.receipt.ref.id, again.created], [receipt.ref.id, false]);
  assert.equal((await world.app.withTenant(A, s => s.query('SELECT 1 FROM dados.imports WHERE connector_id = $1', [connector.ref.id]))).rowCount, 1);
  // The same opening key with the same request returns the same session; with another request is 409.
  const k = key('same');
  const first = await opened(world.ana, { connector: connector.ref.id, name: 'b.csv', size: 10 });
  void first;
  const one = unwrap(await open(world.ana, { connector: connector.ref.id, name: 'c.csv', size: 10 }, k));
  const two = unwrap(await open(world.ana, { connector: connector.ref.id, name: 'c.csv', size: 10 }, k));
  assert.equal(two.ref.id, one.ref.id);
  await refusal(open(world.ana, { connector: connector.ref.id, name: 'd.csv', size: 10 }, k), 409, 'idempotency_conflict');
});

test('order and review: part out of place, old revision, wrong size and completion before the end are refused without spoiling what has arrived', async () => {
  const connector = await createPedidos(world);
  const bytes = csv(20_000, 30_000);
  const upload = await opened(world.ana, { connector: connector.ref.id, name: 'pedidos.csv', size: bytes.length });
  await refusal(put(world.ana, upload.ref.id, CHUNK_BYTES, bytes.subarray(CHUNK_BYTES, 2 * CHUNK_BYTES)), 409, 'invalid_transition');
  await refusal(put(world.ana, upload.ref.id, 0, bytes.subarray(0, 1000)), 400, 'invalid_schema');
  await refusal(put(world.ana, upload.ref.id, 0, Buffer.alloc(CHUNK_BYTES + 1)), 400, 'invalid_schema');
  const first = unwrap(await put(world.ana, upload.ref.id, 0, bytes.subarray(0, CHUNK_BYTES), upload.revision));
  // The same part again (lost response): shift is over, 409; who sends rereads the session and continues from receivedBytes.
  await refusal(put(world.ana, upload.ref.id, 0, bytes.subarray(0, CHUNK_BYTES)), 409, 'invalid_transition');
  await refusal(put(world.ana, upload.ref.id, CHUNK_BYTES, bytes.subarray(CHUNK_BYTES, 2 * CHUNK_BYTES), upload.revision), 409, 'revision_conflict');
  await refusal(complete(world.ana, upload.ref.id), 409, 'invalid_transition');
  assert.equal(unwrap(await read(world.ana, upload.ref.id)).receivedBytes, first.receivedBytes);
  const sent = await sendAll(world.ana, first, bytes);
  assert.equal(unwrap(await complete(world.ana, upload.ref.id, sent.revision)).receipt.state, 'validating');
  await refusal(put(world.ana, upload.ref.id, 0, bytes.subarray(0, CHUNK_BYTES)), 409, 'invalid_transition');
});

test('refusals before receiving bytes: size above limit, connector from those who cannot, session of another person and other tenant', async () => {
  const connector = await createPedidos(world);
  await refusal(open(world.ana, { connector: connector.ref.id, name: 'grande.csv', size: 16 * 1024 ** 2 + 1 }), 400, 'invalid_schema');
  const small = await buildIngestionWorld({ limits: { maxFileBytes: 1_000_000 } });
  try {
    const c = await createPedidos(small);
    await assert.rejects(small.app.withTenant(A, s => small.service.createUpload(s, small.ana, { connector: c.ref.id, name: 'x.csv', size: 1_000_001 }, 'k1', small.ctx())),
      (error: unknown) => error instanceof Refusal && error.status === 422 && error.code === 'quota_exceeded');
  } finally { await small.close(); }
  assert.equal(denied(await open(world.cris, { connector: connector.ref.id, name: 'x.csv', size: 10 })).refusal.status, 404);
  assert.equal(denied(await open(world.ana, { connector: 'nao-existe', name: 'x.csv', size: 10 })).refusal.status, 404);
  await refusal(open(world.ana, { connector: connector.ref.id, name: 'a/b.csv', size: 10 }), 400, 'invalid_schema');
  const upload = await opened(world.ana, { connector: connector.ref.id, name: 'x.csv', size: 10 });
  // Only the opener sees the session (the others receive 404, as a nonexistent resource).
  assert.equal(denied(await read(world.bia, upload.ref.id)).refusal.status, 404);
  assert.equal(denied(await put(world.bia, upload.ref.id, 0, Buffer.from('0123456789'))).refusal.status, 404);
  assert.equal(denied(await world.app.withTenant(B, s => world.service.getUpload(s, world.zed, upload.ref.id))).refusal.status, 404);
});

test('hash announced different from the mounted file: completion refuses and nothing turns to upload', async () => {
  const connector = await createPedidos(world);
  const bytes = csv(100, 50_000);
  const upload = await opened(world.ana, { connector: connector.ref.id, name: 'pedidos.csv', size: bytes.length, sha256: 'b'.repeat(64) });
  const sent = await sendAll(world.ana, upload, bytes);
  await refusal(complete(world.ana, upload.ref.id, sent.revision), 400, 'invalid_schema');
  assert.equal((await world.app.withTenant(A, s => s.query('SELECT 1 FROM dados.imports WHERE connector_id = $1', [connector.ref.id]))).rowCount, 0);
  assert.equal(unwrap(await read(world.ana, upload.ref.id)).state, 'open');
});

test('dropout deletes the parts; abandoned session wins and scanning deletes the parts; session limit open per person', async () => {
  const connector = await createPedidos(world);
  const bytes = csv(10_000, 60_000);
  const upload = await opened(world.ana, { connector: connector.ref.id, name: 'pedidos.csv', size: bytes.length });
  const part = unwrap(await put(world.ana, upload.ref.id, 0, bytes.subarray(0, CHUNK_BYTES)));
  assert.equal(partsOf(world.ana, upload.ref.id).length, 1);
  const aborted = unwrap(await world.app.withTenant(A, s => world.service.abortUpload(s, world.ana, upload.ref.id)));
  assert.equal(aborted.state, 'aborted');
  assert.deepEqual(partsOf(world.ana, upload.ref.id), []);
  assert.equal(unwrap(await world.app.withTenant(A, s => world.service.abortUpload(s, world.ana, upload.ref.id))).state, 'aborted');
  await refusal(put(world.ana, upload.ref.id, part.receivedBytes, bytes.subarray(CHUNK_BYTES, 2 * CHUNK_BYTES)), 409, 'invalid_transition');

  const left = await opened(world.ana, { connector: connector.ref.id, name: 'esquecido.csv', size: bytes.length });
  unwrap(await put(world.ana, left.ref.id, 0, bytes.subarray(0, CHUNK_BYTES)));
  world.clock.current = new Date(world.clock.current.getTime() + UPLOAD_TTL_MS + 1000);
  try {
    await refusal(put(world.ana, left.ref.id, CHUNK_BYTES, bytes.subarray(CHUNK_BYTES, 2 * CHUNK_BYTES)), 409, 'invalid_transition');
    const swept = await world.app.withTenant(A, s => world.service.reconcile(s, { requestId: 'sweep' }));
    assert.ok(swept >= 1);
    assert.deepEqual([unwrap(await read(world.ana, left.ref.id)).state, partsOf(world.ana, left.ref.id)], ['expired', []]);
    // Open and valid: maximum MAX_OPEN_UPLOADS per person.
    for (let i = 0; i < MAX_OPEN_UPLOADS; i++) await opened(world.ana, { connector: connector.ref.id, name: `f${i}.csv`, size: 10 });
    await refusal(open(world.ana, { connector: connector.ref.id, name: 'mais.csv', size: 10 }), 429, 'quota_exceeded');
  } finally {
    world.clock.current = new Date(world.clock.current.getTime() + UPLOAD_TTL_MS + 1000);
    await world.app.withTenant(A, s => world.service.reconcile(s, { requestId: 'sweep-fim' }));
  }
});
