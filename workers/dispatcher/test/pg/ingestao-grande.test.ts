// Large catalog file by screen (DAT-249): a CSV collection of almost 16 MiB (the shipping limit) enters parts of 512 KiB, turns the normal shipment and is validated,
// loaded and published from tip to tip by the truth function (connectors/file/ingest.py) in the worker.py truth, with the limits STANDARD of ingestion.
// With DATACUBE_TEST_PYTHON_IMAGE (the image of runtime) the worker runs with production limits: 256 MiB memory and 16 MiB tmpfs for the Parquet load.
// CSV is generated here, in memory (synthetic data collection, with no client; no large file goes to the repository.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Denied, unwrap } from '../../../../platform/catalog/src/index.ts';
import { Refusal } from '../../../../platform/contracts-ts/src/index.ts';
import type { ConnectorRequest, ConnectorSpec, IngestionReceipt, IngestionUpload } from '../../../../platform/contracts-ts/src/generated/types.ts';
import type { ResolvedIdentity } from '../../../../platform/identity/src/index.ts';
import { grantMembership } from '../../../../platform/identity/src/index.ts';
import { CHUNK_BYTES } from '../../../../platform/ingestion/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { adminContext } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { fakeBackend } from '../support/fake-backend.ts';
import { pythonSandbox } from '../support/ingestao.ts';
import { A, WS, buildTableWorld } from '../support/tabelas.ts';
import type { TableWorld } from '../support/tabelas.ts';

const sandbox = pythonSandbox();
const skip = sandbox === null ? 'sem Python neste ambiente (DATACUBE_PYTHON ou DATACUBE_TEST_PYTHON_IMAGE)' : false;
const MAX = 16 * 1024 ** 2;
const COLUMNS = ['id', 'tombo', 'tipo', 'titulo', 'autor', 'ano', 'data_registro', 'local', 'descricao', 'dimensoes', 'valor_seguro'];
const acervoRequest = (): ConnectorRequest => ({
  name: 'Acervo', adapter: 'file', classification: 'internal', dedupeKeys: ['tombo'], schemaDrift: 'reject',
  file: {
    format: 'csv', encoding: 'utf-8', separator: ';', decimalSeparator: ',', thousandsSeparator: '', dateFormat: 'dd/mm/yyyy',
    columns: [
      { column: { name: 'id', type: 'integer', nullable: false } },
      { column: { name: 'tombo', type: 'string', nullable: false }, pattern: '^FES-[0-9]{7}$' },
      { column: { name: 'tipo', type: 'string', nullable: false }, allowed: ['livro', 'fotografia', 'planta', 'objeto'] },
      { column: { name: 'titulo', type: 'string', nullable: false } },
      { column: { name: 'autor', type: 'string', nullable: true } },
      { column: { name: 'ano', type: 'integer', nullable: true } },
      { column: { name: 'data_registro', type: 'date', nullable: true } },
      { column: { name: 'local', type: 'string', nullable: true } },
      { column: { name: 'descricao', type: 'string', nullable: true } },
      { column: { name: 'dimensoes', type: 'string', nullable: true } },
      { column: { name: 'valor_seguro', type: 'decimal', nullable: true, precision: 12, scale: 2 } },
    ],
  },
});

/** Synthetic collection catalogue (`;` separator, dd/mm/aaaa dates, decimal comma, accents), deterministic, with the highest number of lines that fits in `limit` bytes. */
function acervo(limit: number): { bytes: Buffer; rows: number } {
  let seed = 7;
  const next = (n: number): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed % n; };
  const words = 'acervo fundação energia saneamento usina hidrelétrica represa turbina gerador linha transmissão subestação bairro cidade estrada ferrovia operário engenheiro fotografia negativo vidro albumina planta projeto corte elevação memorial relatório companhia luz força água esgoto reservatório canal comporta barragem eclusa vapor iluminação bonde'.split(' ');
  const places = ['São Paulo', 'Cubatão', 'Jundiaí', 'Itapetininga', 'Salesópolis', 'Rio Claro', 'Piracicaba', 'Campinas', 'Sorocaba', 'Taubaté'];
  const authors = ['Fotógrafo não identificado', 'Engenharia da usina', 'Arquivo técnico', ''];
  const types = ['livro', 'fotografia', 'planta', 'objeto'];
  const text = (min: number, max: number): string => Array.from({ length: min + next(max - min + 1) }, () => words[next(words.length)]).join(' ');
  const two = (n: number): string => String(n).padStart(2, '0');
  const lines = [COLUMNS.join(';')];
  let size = Buffer.byteLength(lines[0]!) + 1;
  for (let id = 1; ; id += 1) {
    const line = [id, `FES-${String(id).padStart(7, '0')}`, types[next(4)], `"${text(4, 12)}"`, authors[next(4)], 1880 + next(126), `${two(1 + next(28))}/${two(1 + next(12))}/${1950 + next(75)}`,
      places[next(places.length)], `"${text(20, 60)}"`, `${5 + next(116)} x ${5 + next(116)} cm`, `${10 + next(99_990)},${two(next(100))}`].join(';');
    const add = Buffer.byteLength(line) + 1;
    if (size + add > limit) break;
    lines.push(line);
    size += add;
  }
  return { bytes: Buffer.from(lines.join('\n') + '\n', 'utf8'), rows: lines.length - 1 };
}

let world: TableWorld;
let ana: ResolvedIdentity;
before(async () => {
  if (!sandbox) return;
  // Limits STANDARD of intake (nothing overwritten): what is worth here is what is worth in the installation.
  world = await buildTableWorld(await fakeBackend(), { ingestion: {}, sandbox });
  await world.app.withTenant(A, async s => {
    const actor = adminContext(A, WS);
    const rule = (policyId: string, kind: string, operations: string[], columns?: string[]) =>
      publishPolicy(s, actor, { policyId, workspaceId: WS, subject: { kind: 'group', id: 'ingestors' }, resource: { kind }, operations, ...(columns ? { allowedColumns: columns } : {}) });
    await grantMembership(s, actor, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['ingestors'] });
    await rule('ingestors-connector', 'connector', ['create', 'read', 'ingest']);
    await rule('ingestors-dataset', 'dataset', ['create', 'read', 'write'], COLUMNS);
    await rule('ingestors-pipeline', 'pipeline', ['execute']);
    await rule('ingestors-pool', 'compute_pool', ['read', 'execute']);
    await rule('ingestors-schema', 'schema', ['read']);
  });
  ana = identityOf(A, 'ana', { groups: ['ingestors'] });
});
after(async () => { await world?.close(); });

let keys = 0;
const key = (name: string): string => `${name}-${++keys}-${randomBytes(3).toString('hex')}`;
const ctx = (name: string) => ({ requestId: `${name}-${randomBytes(3).toString('hex')}` });
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const read = (id: string): Promise<IngestionReceipt> => world.app.withTenant(A, async s => unwrap(await world.ingestion!.getReceipt(s, ana, id, ctx('get'))));
const settled = new Set<IngestionReceipt['state']>(['published', 'failed', 'rejected', 'drift_pending', 'discarded', 'duplicate']);
async function drive(id: string): Promise<IngestionReceipt> {
  for (let round = 0; round < 40; round += 1) {
    await world.dispatcher.tick();
    await world.dispatcher.idle();
    const receipt = await read(id);
    if (settled.has(receipt.state)) return receipt;
  }
  throw new Error(`${id} upload not finished: ${JSON.stringify(await read(id))}`);
}

/** Opens the session, sends the file in 512 KiB parts (each with revision returned by the previous one) and concludes: the receipt of normal shipment. */
async function sendInParts(bytes: Buffer, name: string): Promise<{ connector: ConnectorSpec; receipt: IngestionReceipt; parts: number }> {
  const connector = await world.app.withTenant(A, async s => unwrap(await world.ingestion!.createConnector(s, ana, acervoRequest(), key('conn'), ctx('conn'))));
  let upload: IngestionUpload = await world.app.withTenant(A, async s => unwrap(await world.ingestion!.createUpload(s, ana, { connector: connector.ref.id, name, size: bytes.length, sha256: sha(bytes) }, key('open'), ctx('open'))));
  assert.deepEqual([upload.maxBytes, upload.chunkBytes], [MAX, CHUNK_BYTES]);
  let parts = 0;
  for (let offset = 0; offset < bytes.length; offset = upload.receivedBytes, parts += 1) {
    upload = await world.app.withTenant(A, async s => unwrap(await world.ingestion!.putChunk(s, ana, upload.ref.id, offset, bytes.subarray(offset, offset + CHUNK_BYTES), upload.revision)));
  }
  const { receipt } = await world.app.withTenant(A, async s => unwrap(await world.ingestion!.completeUpload(s, ana, upload.ref.id, upload.revision, ctx('done'))));
  assert.deepEqual([receipt.state, receipt.size, receipt.digest], ['validating', bytes.length, `sha256:${sha(bytes)}`]);
  return { connector, receipt, parts };
}

test('15 MiB collection catalog (~31 thousand items): sent in 512 KiB parts, validated, loaded and published with the default limits', { skip, timeout: 600_000 }, async () => {
  const { bytes, rows } = acervo(15 * 1024 ** 2);
  assert.ok(bytes.length > 15 * 1024 ** 2 - 4096, `${bytes.length} bytes`);
  assert.ok(rows > 30_000 && rows < 100_000, `${rows} linhas (cabe em maxRows)`);
  const { connector, receipt, parts } = await sendInParts(bytes, 'acervo.csv');
  assert.equal(parts, 30);
  const done = await drive(receipt.ref.id);
  assert.equal(done.state, 'published', JSON.stringify({ state: done.state, reason: done.reason }));
  assert.deepEqual([done.rows, done.format, done.datasetVersion], [{ total: rows, accepted: rows, quarantined: 0 }, 'csv', 'v1']);
  assert.ok(done.snapshot?.snapshotId, 'snapshot publicado');
  // The created table is in the catalog (the screen is for it to navigate after the Create table).
  const table = await world.app.withTenant(A, async s => unwrap(await world.catalog.getTable(s, ana, connector.destination!, ctx('table'))));
  assert.equal(table.dataset.id, connector.dataset!.id);
});

// The second limit: the Parquet of the load (without compression) also needs to fit in 16 MiB. In a text catalog it gets ~3% larger than CSV (4
// bytes of text size, integers in 8 bytes), then a file leaning on 16 MiB is refused in VALIDATION, with motive, and nothing is loaded or published.
test('catalogue leaned on 16 MiB: accepted on upload, refused on validation because Parquet would not fit on output; nothing is published', { skip, timeout: 600_000 }, async () => {
  const { bytes } = acervo(MAX - 65_536);
  assert.ok(bytes.length > 16 * 1024 ** 2 - 70_000 && bytes.length <= MAX, `${bytes.length} bytes`);
  const { connector, receipt } = await sendInParts(bytes, 'acervo-cheio.csv');
  const done = await drive(receipt.ref.id);
  assert.deepEqual([done.state, done.reason, done.datasetVersion, done.snapshot], ['rejected', 'saida_grande_demais', null, null]);
  assert.equal(done.publishRun, null, 'no load was subjected');
  assert.ok(connector.dataset);
});

test('file above 16 MiB is refused when opening session before any byte', { skip }, async () => {
  const connector = await world.app.withTenant(A, async s => unwrap(await world.ingestion!.createConnector(s, ana, acervoRequest(), key('conn'), ctx('conn'))));
  const refused = await world.app.withTenant(A, async s => {
    try { return await world.ingestion!.createUpload(s, ana, { connector: connector.ref.id, name: 'acervo-30mb.csv', size: 30 * 1024 ** 2 }, key('open'), ctx('open')); }
    catch (error) { return error; }
  });
  const status = refused instanceof Refusal ? refused.status : refused instanceof Denied ? refused.refusal.status : null;
  assert.equal(status, 400);
});
