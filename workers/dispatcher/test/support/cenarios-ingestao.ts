// Scenarios of the end-to-end INGESTAN (DAT-38): the production code (ingestion service, catalog, execution service, gateway, Polaris publisher, dispatcher) with the real
// function (connectors/file/ingest.py) in the worker.py truth. The same scenarios run in two modes, changing only the `Backend`:
//   - Fake (test/pg/ingestao.test.ts, PC): S3 and Polaris fake in process and `stage` of PyArrow as a stuntman;
//   - real (test/integration/ingestao.test.ts, only in the armazenamento.yml job): SeaweedFS, Polaris, PyIceberg and PyArrow actually, and the Parquet sent.
// You need Python (DATACUBE_PYTHON) or the runtime image (DATACUBE_TEST_PYTHON_IMAGE, a disposable container per run; without them, jump.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { Denied, registerRowFilter, unwrap } from '../../../../platform/catalog/src/index.ts';
import type { IngestionReceipt } from '../../../../platform/contracts-ts/src/generated/types.ts';
import type { ResolvedIdentity } from '../../../../platform/identity/src/index.ts';
import { grantMembership } from '../../../../platform/identity/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { adminContext } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { pedidosColumns, pedidosRequest } from '../../../../platform/ingestion/test/pg/world.ts';
import { safe } from '../../../../platform/storage/src/index.ts';
import { pythonSandbox } from './ingestao.ts';
import { createIngestionWorker } from '../../../../platform/ingestion/src/index.ts';
import { createEventScanner } from '../../../../platform/runs/src/index.ts';
import { A, buildTableWorld } from './tabelas.ts';
import { minioTarget, readObject } from '../../../../platform/ingestion/test/support/object-storage-world.ts';
import type { ParquetRowsFn } from '../../../../platform/ingestion/src/index.ts';
import type { Backend, TableWorld } from './tabelas.ts';

export interface IngestionScenarioOptions {
  mode: 'fake' | 'real';
  build: () => Promise<Backend>;
  /** Parquet normalizer (only in real mode: accurate PyArrow). */
  parquetRows?: ParquetRowsFn;
  /** Reason to skip everything (e.g. without the storage stack). */
  skip?: string | false;
  timeout?: number;
}

export function defineIngestionScenarios(options: IngestionScenarioOptions): void {
  const { mode } = options;
  const sandbox = pythonSandbox();
  const skip = options.skip || (sandbox === null ? 'sem Python neste ambiente (DATACUBE_PYTHON ou DATACUBE_TEST_PYTHON_IMAGE)' : false);
  const testOptions = { skip, ...(options.timeout ? { timeout: options.timeout } : {}) };
  const B = 'tenant-b';
  const WS = 'ws-1';
  let world: TableWorld;
  let ana: ResolvedIdentity;
  let bia: ResolvedIdentity;
  let zed: ResolvedIdentity;

  before(async () => {
    if (!sandbox || options.skip) return;
    world = await buildTableWorld(await options.build(), { ingestion: { limits: { maxLineChars: 600, maxFileBytes: 200_000 }, ...(options.parquetRows ? { parquetRows: options.parquetRows } : {}) }, sandbox });
    for (const tenant of [A, B]) {
      await world.app.withTenant(tenant, async s => {
        const actor = adminContext(tenant, WS);
        const rule = (policyId: string, group: string, kind: string, operations: string[], extra: { columns?: string[]; rowFilterDigest?: string } = {}) =>
          publishPolicy(s, actor, { policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations, ...(extra.columns ? { allowedColumns: extra.columns } : {}), ...(extra.rowFilterDigest ? { rowFilterDigest: extra.rowFilterDigest } : {}) });
        // The load is executed with the Main recorded on RELIDO shipment in membership.
      for (const [subject, groups] of [['ana', ['ingestors']], ['bia', ['readers']], ['zed', ['ingestors']]] as const) {
        await grantMembership(s, actor, { workspaceId: WS, subjectId: subject, subjectKind: 'human', groups: [...groups] });
      }
      const hide = await registerRowFilter(s, actor, { column: 'cliente_id', operator: 'not_in', values: [{ type: 'string', value: 'C009' }] });
        await rule('ingestors-connector', 'ingestors', 'connector', ['create', 'read', 'ingest']);
        await rule('ingestors-dataset', 'ingestors', 'dataset', ['create', 'read', 'write'], { columns: [...pedidosColumns, 'Observacao_do_Cliente', 'extra'] });
        await rule('ingestors-pipeline', 'ingestors', 'pipeline', ['execute']);
        await rule('ingestors-pool', 'ingestors', 'compute_pool', ['read', 'execute']);
        await rule('ingestors-schema', 'ingestors', 'schema', ['read']);
        await rule('readers-connector', 'readers', 'connector', ['read']);
        await rule('readers-dataset', 'readers', 'dataset', ['read'], { columns: ['pedido_id', 'cliente_id', 'data_pedido', 'valor', 'status', 'documento'], rowFilterDigest: hide.digest });
      });
    }
    ana = identityOf(A, 'ana', { groups: ['ingestors'] });
    bia = identityOf(A, 'bia', { groups: ['readers'] });
    zed = identityOf(B, 'zed', { groups: ['ingestors'] });
  });
  after(async () => { await world?.close(); });

  const HEADER = 'pedido_id;cliente_id;data_pedido;valor;margem;status;documento';
  const brl = (value: number): string => value.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const order = (n: number, edit: Partial<Record<'client' | 'valor' | 'margem' | 'doc' | 'date', string>> = {}): string =>
    `P-${String(n).padStart(5, '0')};${edit.client ?? `C${String((n % 12) + 1).padStart(3, '0')}`};${edit.date ?? '22/10/2026'};${edit.valor ?? brl(1000 + n * 17.35)};${edit.margem ?? '12,5'};aberto;${edit.doc ?? `${String(10000000 + n)}/0001-90`}`;
  const file = (lines: string[], header = HEADER): Buffer => Buffer.from([header, ...lines].join('\n') + '\n', 'utf8');
  const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
  const good = (count: number, first = 1): string[] => Array.from({ length: count }, (_, index) => order(first + index));

  let keys = 0;
  const nextKey = (name: string): string => `${name}-${++keys}-${randomBytes(3).toString('hex')}`;
  const tenantOf = (who: ResolvedIdentity): string => who.principal.tenantId;
  const ctx = (name = 'e2e') => ({ requestId: `${name}-${randomBytes(3).toString('hex')}` });

  const connector = (who = ana, request = pedidosRequest()) => world.app.withTenant(tenantOf(who), async s => unwrap(await world.ingestion!.createConnector(s, who, request, nextKey('conn'), ctx())));
  const upload = async (who: ResolvedIdentity, connectorId: string, bytes: Buffer, name = 'pedidos.csv'): Promise<IngestionReceipt> =>
    world.app.withTenant(tenantOf(who), async s => unwrap(await world.ingestion!.upload(s, who, { connectorId, fileName: name, bytes, key: nextKey('up') }, ctx('up')))).then(result => result.receipt);
  const read = (who: ResolvedIdentity, id: string): Promise<IngestionReceipt> => world.app.withTenant(tenantOf(who), async s => unwrap(await world.ingestion!.getReceipt(s, who, id, ctx('get'))));
  const decide = (who: ResolvedIdentity, id: string, decision: 'evolve' | 'new_version' | 'reject') =>
    world.app.withTenant(tenantOf(who), async s => unwrap(await world.ingestion!.decideDrift(s, who, id, decision, nextKey('dec'), undefined, ctx('dec'))));

  /** A real Parquet (PyArrow, with snappy and dictionary) with 21 requests, one of them with the repeated key. */
  const parquetPedidos = (): Promise<Buffer> => new Promise((resolve, reject) => {
    const script = [
      'import io, sys, datetime, decimal',
      'import pyarrow as pa, pyarrow.parquet as pq',
      'ids = ["P-%05d" % n for n in range(1, 21)] + ["P-00001"]',
      'n = len(ids)',
      'table = pa.table({',
      '  "pedido_id": pa.array(ids, pa.string()),',
      '  "cliente_id": pa.array(["C%03d" % (i % 12 + 1) for i in range(n)], pa.string()),',
      '  "data_pedido": pa.array([datetime.date(2026, 10, 22)] * n, pa.date32()),',
      '  "valor": pa.array([decimal.Decimal("1234.50")] * n, pa.decimal128(12, 2)),',
      '  "margem": pa.array([decimal.Decimal("12.50")] * n, pa.decimal128(5, 2)),',
      '  "status": pa.array(["aberto"] * n, pa.string()),',
      '  "documento": pa.array([None] * n, pa.string()),',
      '})',
      'sink = io.BytesIO()',
      'pq.write_table(table, sink, compression="snappy")',
      'sys.stdout.buffer.write(sink.getvalue())',
    ].join(String.fromCharCode(10));
    const child = spawn(process.env.DATACUBE_PYTHON ?? 'python', ['-c', script], { env: { ...process.env, PYTHONPATH: process.env.DATACUBE_PYDEPS ?? '' }, stdio: ['ignore', 'pipe', 'inherit'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`python left with ${code}`))));
  });

  const settled = new Set<IngestionReceipt['state']>(['published', 'failed', 'rejected', 'drift_pending', 'discarded', 'duplicate']);
  /** Rotate the dispatcher until the shipment reaches a state that does not depend on further execution. */
  async function drive(who: ResolvedIdentity, id: string, done: (receipt: IngestionReceipt) => boolean = receipt => settled.has(receipt.state)): Promise<IngestionReceipt> {
    for (let round = 0; round < 40; round += 1) {
      await world.dispatcher.tick();
      await world.dispatcher.idle();
      const receipt = await read(who, id);
      if (done(receipt)) return receipt;
    }
    throw new Error(`${id} upload not finished: ${JSON.stringify(await read(who, id))}`);
  }
  const datasetVersions = async (datasetId: string, tenant = A): Promise<number> => (await world.app.withTenant(tenant, s => s.query("SELECT count(*)::int AS n FROM dados.datasets WHERE dataset_id = $1", [datasetId]))).rows[0]!.n;
  const runCount = async (tenant = A): Promise<number> => (await world.app.withTenant(tenant, s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n;
  /** Storage keys under a prefix (the same S3 client serves the fake and the real SeaweedFS). */
  const keysUnder = async (prefix: string): Promise<string[]> => {
    const found: string[] = [];
    for await (const listed of world.backend.s3.listObjects(prefix)) found.push(listed.key);
    return found;
  };
  /** It adulteres the stored object by changing the PRIMEIRO byte (corruption at rest): the size remains the same, the hash does not. */
  const tamper = async (key: string): Promise<void> => {
    const bytes = Buffer.from(await world.backend.s3.getObject(key));
    bytes[0] = bytes[0]! ^ 0xff;
    await world.backend.s3.putObject(key, bytes);
  };
  const stagedObjectOf = async (importId: string): Promise<string> => (await world.app.withTenant(A, s => s.query<{ staged_key: string }>('SELECT staged_key FROM dados.imports WHERE import_id = $1', [importId]))).rows[0]!.staged_key;
  const terminalEvents = ['run.succeeded', 'run.failed', 'run.canceled', 'run.expired'] as const;
  const updates = () => {
    const scanner = createEventScanner({ connectionString: world.runs.testDb.systemUrl }, { eventTypes: terminalEvents });
    const errors: string[] = [];
    const worker = createIngestionWorker({ db: world.app, ingestion: world.ingestion!, tenants: () => scanner.tenants(), subject: 'svc-dispatcher', onError: code => errors.push(code) });
    return { worker, scanner, errors };
  };

  // Object storage (DAT-145): the read-in archive of the bucket by function of the isolated machine enters by the same sending (saging, validation, quarantine, publication, receipt).
  const minio = minioTarget();
  test('read file from Object storage (MinIO) follows the path of sending to published', { skip: skip || (!minio ? 'sem MinIO descartável (DATACUBE_TEST_MINIO_*)' : false), ...(options.timeout ? { timeout: options.timeout } : {}) }, async () => {
    const bytes = await readObject(process.env.DATACUBE_TEST_FUNCTION_PYTHON ?? 'python', minio!, 'exemplo/2026/pedidos.csv');
    const c = await connector();
    const done = await drive(ana, (await upload(ana, c.ref.id, bytes, 'pedidos.csv')).ref.id);
    assert.deepEqual([done.state, done.rows, done.format, done.datasetVersion], ['published', { total: 5, accepted: 5, quarantined: 0 }, 'csv', 'v1']);
    assert.equal((await upload(ana, c.ref.id, bytes, 'de-novo.csv')).state, 'duplicate');
  });

  test('publication is based on database without client read receipt', testOptions, async () => {
    const c = await connector();
    const sent = await upload(ana, c.ref.id, file(good(2)));
    // No getReceipt/listReceipts between dispatch and the ongoing conference.
    for (let round = 0; round < 5; round++) {
      await world.dispatcher.tick();
      await world.dispatcher.idle();
    }
    // Consumer started after the commit: finds old events and settles without any GET.
    const restarted = updates();
    try {
      assert.ok(await restarted.worker.tick() > 0);
      assert.deepEqual(restarted.errors, []);
      const stored = await world.app.withTenant(A, s => s.query('SELECT state, dataset_version, applied, revision FROM dados.imports WHERE import_id = $1', [sent.ref.id]));
      const { revision, ...receipt } = stored.rows[0]!;
      assert.deepEqual(receipt, { state: 'published', dataset_version: 'v1', applied: true });
      assert.equal(await restarted.worker.tick(), 0, 'redelivery does not reapply import');
      const replay = await world.app.withTenant(A, s => s.query('SELECT revision FROM dados.imports WHERE import_id = $1', [sent.ref.id]));
      assert.equal(replay.rows[0]!.revision, revision);
      const name = c.destination!;
      const table = await world.app.withTenant(A, async s => unwrap(await world.catalog.getTable(s, ana, name, ctx('table'))));
      assert.equal(table.dataset.id, c.dataset!.id);
      const tables = await world.app.withTenant(A, async s => unwrap(await world.catalog.listTables(s, ana, name.catalog, name.schema, { limit: 100 }, ctx('tables'))));
      assert.ok(tables.items.some(t => t.name === name.table), 'table available in the catalogue and ontology selector');
    } finally { await restarted.scanner.close(); }
    assert.equal(await datasetVersions(c.dataset!.id), 1);
  });

  test('cancelled publication relies failure and releases the next load without reading from the client', testOptions, async () => {
    const c = await connector();
    const first = await upload(ana, c.ref.id, file(good(2, 201)));
    const second = await upload(ana, c.ref.id, file(good(2, 301)));
    await world.dispatcher.tick();
    await world.dispatcher.idle();
    const pending = await world.app.withTenant(A, s => s.query('SELECT publish_run_id FROM dados.imports WHERE import_id = $1', [first.ref.id]));
    const runId = pending.rows[0]!.publish_run_id;
    assert.ok(runId);
    await world.app.withTenant(A, async s => {
      const run = await s.query('SELECT revision FROM fundacao.runs WHERE run_id = $1', [runId]);
      const revision = Number(run.rows[0]!.revision);
      const canceled = await world.runs.runs.cancel(s, ana, runId, { expectedRevision: revision, reason: 'user' }, { ...ctx('cancel'), key: nextKey('cancel'), ifMatch: revision });
      assert.ok(canceled.ok);
    });
    const consumer = updates();
    try {
      for (let round = 0; round < 5; round++) {
        await consumer.worker.tick();
        await world.dispatcher.tick();
        await world.dispatcher.idle();
      }
      assert.deepEqual(consumer.errors, []);
      const rows = await world.app.withTenant(A, s => s.query('SELECT import_id, state, reason FROM dados.imports WHERE import_id = ANY($1)', [[first.ref.id, second.ref.id]]));
      assert.equal(rows.rows.find(r => r.import_id === first.ref.id)!.state, 'failed');
      assert.equal(rows.rows.find(r => r.import_id === first.ref.id)!.reason, 'execucao_falhou');
      assert.equal(rows.rows.find(r => r.import_id === second.ref.id)!.state, 'published');
      await assert.rejects(world.backend.s3.getObject(await stagedObjectOf(first.ref.id)), 'staging da publicação cancelada foi removido');
      assert.equal(await datasetVersions(c.dataset!.id), 1);
    } finally { await consumer.scanner.close(); }
  });

  test('tip by tip: validated, loaded and published brazilian file; the lineage links file, run and snapshot', testOptions, async () => {
    const pedidos = await connector();
    const content = file(good(40));
    const sent = await upload(ana, pedidos.ref.id, content);
    assert.equal(sent.state, 'validating');
    const done = await drive(ana, sent.ref.id);
    assert.deepEqual([done.state, done.rows, done.datasetVersion, done.schemaVersion, done.drift, done.reason], ['published', { total: 40, accepted: 40, quarantined: 0 }, 'v1', '1.0', null, null]);
    assert.ok(done.snapshot && done.lineage && done.publishRun && done.validationRun);
    assert.equal(await datasetVersions(pedidos.dataset!.id), 1);
    // File -> run -> snapshot: the file digest is the parameter of both executions; the catalog's lineage event points to the load execution and the receipt snapshot.
    const runs = await world.app.withTenant(A, s => s.query<{ run_id: string; spec: any }>('SELECT run_id, spec FROM fundacao.runs WHERE run_id = ANY($1)', [[done.validationRun!.id, done.publishRun!.id]]));
    assert.equal(runs.rows.length, 2);
    for (const run of runs.rows) assert.equal(run.spec.parameters.file_sha256.value, sha(content));
    const lineage = await world.app.withTenant(A, async s => unwrap(await world.catalog.getLineage(s, ana, done.lineage!.id, ctx('lin'))));
    assert.deepEqual([lineage.run.id, lineage.outputs[0]!.snapshotId, lineage.outputs[0]!.digest], [done.publishRun!.id, done.snapshot!.snapshotId, done.snapshot!.digest]);
    assert.equal(done.digest, `sha256:${sha(content)}`);
    // The published file continues in the staging (is the source of the snapshot), with the hash checked.
    assert.equal(Buffer.compare(Buffer.from(await world.backend.s3.getObject(await stagedObjectOf(sent.ref.id))), content), 0);
    // The connector shows the last file accepted as offset.
    const spec = await world.app.withTenant(A, async s => unwrap(await world.ingestion!.getConnector(s, ana, pedidos.ref.id, ctx('get'))));
    assert.equal(spec.spec.offset, `sha256:${sha(content)}`);
  });

  test('same file twice = same dataset: the second is duplicated, does not create execution or version, and a different file turns the next version', testOptions, async () => {
    const pedidos = await connector();
    const content = file(good(25));
    const first = await drive(ana, (await upload(ana, pedidos.ref.id, content)).ref.id);
    assert.equal(first.state, 'published');
    const runsBefore = await runCount();
    const again = await upload(ana, pedidos.ref.id, content, 'renomeado.csv');
    assert.deepEqual([again.state, again.duplicateOf?.id], ['duplicate', first.ref.id]);
    assert.equal(await runCount(), runsBefore);
    await world.dispatcher.tick();
    await world.dispatcher.idle();
    assert.equal(await datasetVersions(pedidos.dataset!.id), 1, 'no duplicate fact');
    // Send again while the first valid AINDA is also the same shipment.
    const other = file(good(10, 500));
    const inFlight = await upload(ana, pedidos.ref.id, other);
    const second = await upload(ana, pedidos.ref.id, other);
    assert.deepEqual([second.state, second.duplicateOf?.id], ['duplicate', inFlight.ref.id]);
    const published = await drive(ana, inFlight.ref.id);
    assert.deepEqual([published.state, published.datasetVersion], ['published', 'v2']);
    assert.equal(await datasetVersions(pedidos.dataset!.id), 2);
  });

  test('file tampered in storage (first changed byte) never reaches the worker: sending fails and nothing is published', testOptions, async () => {
    const pedidos = await connector();
    const sent = await upload(ana, pedidos.ref.id, file(good(12)));
    await tamper(await stagedObjectOf(sent.ref.id));
    const seen = sandbox!.seen.length;
    const done = await drive(ana, sent.ref.id);
    assert.deepEqual([done.state, done.reason, done.publishRun], ['failed', 'execucao_falhou', null]);
    assert.equal(sandbox!.seen.length, seen, 'the worker was not even called');
    assert.equal(await datasetVersions(pedidos.dataset!.id), 0);
    // The corrupted file has left the staging; sending the right file again works (sends that failed not holding the digest).
    const retry = await drive(ana, (await upload(ana, pedidos.ref.id, file(good(12)))).ref.id);
    assert.equal(retry.state, 'published');
  });

  test('dead worker in the middle resumes partial no output: validation and load repeat in another attempt and there is only one snapshot', testOptions, async () => {
    const pedidos = await connector();
    const sent = await upload(ana, pedidos.ref.id, file(good(30)));
    sandbox!.next.push('killed'); // The 1st attempt at validation dies from outside
    const validated = await drive(ana, sent.ref.id, receipt => receipt.publishRun !== null);
    assert.equal(validated.state, 'publishing');
    sandbox!.next.push('killed'); // The 1st attempt of the load dies from outside
    const done = await drive(ana, sent.ref.id);
    assert.equal(done.state, 'published');
    const attempts = (await world.app.withTenant(A, s => s.query<{ run_id: string; attempt_id: string; outcome: string | null }>('SELECT run_id, attempt_id, outcome FROM fundacao.run_attempts WHERE run_id = ANY($1) ORDER BY started_at', [[done.validationRun!.id, done.publishRun!.id]]))).rows;
    assert.equal(attempts.filter(attempt => attempt.run_id === done.validationRun!.id).length, 2);
    assert.equal(attempts.filter(attempt => attempt.run_id === done.publishRun!.id).length, 2);
    assert.equal(await datasetVersions(pedidos.dataset!.id), 1);
    // Nothing from the dead attempt was left on the table: just the files of a cargo attempt.
    const runPath = `/runs/${safe(done.publishRun!.id)}/`;
    const tableKeys = (await keysUnder('warehouse/')).filter(key => key.includes(runPath));
    assert.ok(tableKeys.length > 0);
    assert.equal(new Set(tableKeys.map(key => key.split(runPath)[1]!.split('/')[0])).size, 1, 'only files of a cargo attempt');
    // And no trial staging: what the worker delivered was erased after the commit.
    assert.deepEqual(await keysUnder(`staging/${safe(A)}/${safe(WS)}/${safe(done.publishRun!.id)}/`), []);
  });

  test('Hostile CSV: Invalid encoding is refused, giant line and broken quotes go to quarantine, and API and worker continue standing', testOptions, async () => {
    const pedidos = await connector();
    const bad = file(good(5));
    bad[bad.length - 40] = 0xe9; // a byte Latin-1 released in a file declared as UTF-8
    const rejected = await drive(ana, (await upload(ana, pedidos.ref.id, bad, 'latin1.csv')).ref.id);
    assert.deepEqual([rejected.state, rejected.reason, rejected.publishRun], ['rejected', 'codificacao_invalida', null]);

    const giant = `P-09999;C001;22/10/2026;1,00;1;aberto;${'9'.repeat(5000)}`;
    const lines = [...good(30), giant, 'P-09998;"C001;22/10/2026;1,00;1;aberto;', order(31, { valor: 'abc' }), order(32, { date: '31/02/2026' }), order(33, { doc: '' })];
    const hostile = await drive(ana, (await upload(ana, pedidos.ref.id, file(lines))).ref.id);
    assert.deepEqual([hostile.state, hostile.rows], ['published', { total: 35, accepted: 31, quarantined: 4 }]);
    const codes = hostile.quarantine.map(entry => `${entry.line}:${entry.reasons[0]!.code}`);
    assert.deepEqual(codes, ['32:linha_grande_demais', '33:aspas_invalidas', '34:valor_invalido', '35:data_invalida']);
    // Brazilian separation and decimal came right: 1.234.50 became 1234.50 (the first 30 lines and the 33rd passed).
    assert.equal(await datasetVersions(pedidos.dataset!.id), 1);
    // After all this the API continues to respond and the worker continues to run.
    const after = await drive(ana, (await upload(ana, pedidos.ref.id, file(good(5, 900)))).ref.id);
    assert.equal(after.state, 'published');
  });

  test('quarantine without prohibited values: the function masks the sensitive, the database does not guard the value and the reader sees only what can', testOptions, async () => {
    const pedidos = await connector();
    const lines = [...good(24), order(25, { valor: 'xx', doc: '111.222.333/0001-44', client: 'C002' }), order(26, { margem: '999', doc: '999.888.777/0001-66', client: 'C009' })];
    const sent = await upload(ana, pedidos.ref.id, file(lines));
    const done = await drive(ana, sent.ref.id);
    assert.deepEqual([done.state, done.rows], ['published', { total: 26, accepted: 24, quarantined: 2 }]);
    const stored = (await world.app.withTenant(A, s => s.query<{ report: string }>('SELECT report::text AS report FROM dados.imports WHERE import_id = $1', [sent.ref.id]))).rows[0]!.report;
    for (const forbidden of ['111.222.333', '999.888.777']) assert.ok(!stored.includes(forbidden), `${forbidden} cannot be in database`);
    assert.equal(done.quarantine[0]!.sample.documento, '***');
    const asBia = await read(bia, sent.ref.id);
    assert.deepEqual(asBia.rows, { total: null, accepted: null, quarantined: null });
    // The C009 client line (file line 27) does not appear for it; C002's line (line 26) appears without the margin column and with the masked document.
    assert.deepEqual(asBia.quarantine.map(entry => entry.line), [26]);
    assert.deepEqual(Object.keys(asBia.quarantine[0]!.sample).sort(), ['cliente_id', 'data_pedido', 'documento', 'pedido_id', 'status', 'valor']);
    const text = JSON.stringify(asBia);
    for (const forbidden of ['C009', 'margem', '999.888', '111.222']) assert.ok(!text.includes(forbidden), `${forbidden} cannot appear for Bia`);
  });

  test('change of schema from end to end: nothing publishes alone; evolve adds the column to the same dataset and new version creates another dataset', testOptions, async () => {
    const pedidos = await connector();
    const base = await drive(ana, (await upload(ana, pedidos.ref.id, file(good(10)))).ref.id);
    assert.equal(base.state, 'published');
    // New column (compatible): the shipment is pending, no charge.
    const withObs = file(good(8, 100).map(line => `${line};observação livre`), `${HEADER};Observação do Cliente`);
    const pending = await drive(ana, (await upload(ana, pedidos.ref.id, withObs)).ref.id);
    assert.deepEqual([pending.state, pending.publishRun, pending.drift?.changes.map(change => `${change.column}:${change.kind}`)], ['drift_pending', null, ['Observacao_do_Cliente:coluna_nova']]);
    assert.equal(await datasetVersions(pedidos.dataset!.id), 1);
    const evolved = await drive(ana, (await decide(ana, pending.ref.id, 'evolve')).ref.id);
    assert.deepEqual([evolved.state, evolved.datasetVersion, evolved.schemaVersion, evolved.decision, evolved.dataset.id], ['published', 'v2', '1.1', 'evolve', pedidos.dataset!.id]);
    const version = await world.app.withTenant(A, async s => unwrap(await world.catalog.getDatasetVersion(s, ana, pedidos.dataset!.id, 'v2', ctx('ver'))));
    assert.ok(version.schema.columns.some(column => column.name === 'Observacao_do_Cliente' && column.nullable));
    // The connector has come to know the column (sensitive until someone says otherwise) and the next equal file is no longer change.
    const after = await world.app.withTenant(A, async s => unwrap(await world.ingestion!.getConnector(s, ana, pedidos.ref.id, ctx('get'))));
    const evolvedRule = after.spec.file!.columns.find(rule => rule.column.name === 'Observacao_do_Cliente');
    assert.deepEqual([evolvedRule?.sensitive, evolvedRule?.source, after.spec.ref.version], [true, 'Observação do Cliente', '2']);
    const again = await drive(ana, (await upload(ana, pedidos.ref.id, file(good(8, 200).map(line => `${line};outra`), `${HEADER};Observação do Cliente`))).ref.id);
    assert.deepEqual([again.state, again.datasetVersion], ['published', 'v3']);
    // When the value changes to text, the new version creates a separate dataset and leaves the previous dataset unchanged.
    const breaking = file(good(9, 300).map(line => line.replace(/;\d[\d.]*,\d\d;12,5;/, ';a combinar;12,5;')));
    const stuck = await drive(ana, (await upload(ana, pedidos.ref.id, breaking)).ref.id);
    assert.equal(stuck.state, 'drift_pending');
    assert.ok(stuck.drift && !stuck.drift.options.evolve);
    await assert.rejects(world.app.withTenant(A, async s => unwrap(await world.ingestion!.decideDrift(s, ana, stuck.ref.id, 'evolve', nextKey('dec'), undefined, ctx()))), /./);
    const versioned = await drive(ana, (await decide(ana, stuck.ref.id, 'new_version')).ref.id);
    assert.deepEqual([versioned.state, versioned.datasetVersion, versioned.schemaVersion], ['published', 'v1', '2.0']);
    assert.notEqual(versioned.dataset.id, pedidos.dataset!.id);
    assert.equal(await datasetVersions(pedidos.dataset!.id), 3);
    assert.equal(await datasetVersions(versioned.dataset.id), 1);
    const moved = await world.app.withTenant(A, async s => unwrap(await world.ingestion!.getConnector(s, ana, pedidos.ref.id, ctx('get'))));
    assert.equal(moved.spec.dataset!.id, versioned.dataset.id);
    // Discard: nothing publishes and the file quits staging.
    const toDiscard = await drive(ana, (await upload(ana, pedidos.ref.id, file(good(6, 700).map(line => `${line};x`), `${HEADER};extra`))).ref.id);
    assert.equal(toDiscard.state, 'drift_pending');
    const discarded = await decide(ana, toDiscard.ref.id, 'reject');
    assert.deepEqual([discarded.state, discarded.publishRun], ['discarded', null]);
  });

  test('Tenant B isolated from end to end: the same file publishes separately in each tenant and one does not see the receipt of the other', testOptions, async () => {
    const content = file(good(15, 2000));
    const mine = await connector(ana);
    const theirs = await connector(zed);
    const [a, b] = await Promise.all([upload(ana, mine.ref.id, content), upload(zed, theirs.ref.id, content)]);
    const consumer = updates();
    try {
      for (let round = 0; round < 8; round++) {
        await world.dispatcher.tick();
        await world.dispatcher.idle();
        await consumer.worker.tick();
      }
      assert.deepEqual(consumer.errors, []);
      for (const [tenant, sent] of [[A, a], [B, b]] as const) {
        const state = await world.app.withTenant(tenant, s => s.query('SELECT state FROM dados.imports WHERE import_id = $1', [sent.ref.id]));
        assert.equal(state.rows[0]!.state, 'published', 'sitting before reading the receipt');
      }
    } finally { await consumer.scanner.close(); }
    const doneA = await read(ana, a.ref.id);
    const doneB = await read(zed, b.ref.id);
    assert.deepEqual([doneA.state, doneB.state], ['published', 'published']);
    assert.notEqual(doneA.dataset.id, doneB.dataset.id);
    const asZed = await world.app.withTenant(B, s => world.ingestion!.getReceipt(s, zed, a.ref.id, ctx()));
    assert.ok(asZed instanceof Denied && asZed.refusal.status === 404);
    const asAna = await world.app.withTenant(A, s => world.ingestion!.getReceipt(s, ana, b.ref.id, ctx()));
    assert.ok(asAna instanceof Denied && asAna.refusal.status === 404);
    assert.equal(await datasetVersions(doneB.dataset.id, A), 0, 'Tenant A does not see dataset of B');
  });


  test('Parquet sent by one person (PyArrow, snappy and dictionary): standardized outside the sandbox, validated, with repeated key in quarantine and published; file that only looks like Parquet fails without publishing', { skip: skip || (mode !== 'real' ? 'o Parquet precisa do PyArrow (modo real)' : false), ...(options.timeout ? { timeout: options.timeout } : {}) }, async () => {
    const request = pedidosRequest({ name: 'Pedidos Parquet' });
    request.file = { format: 'parquet', columns: request.file.columns };
    const parquet = await connector(ana, request);
    const content = await parquetPedidos();
    const done = await drive(ana, (await upload(ana, parquet.ref.id, content, 'pedidos.parquet')).ref.id);
    assert.deepEqual([done.state, done.rows, done.format, done.datasetVersion], ['published', { total: 21, accepted: 20, quarantined: 1 }, 'parquet', 'v1']);
    assert.deepEqual(done.quarantine.map(entry => entry.reasons[0]!.code), ['chave_duplicada']);
    assert.equal(await datasetVersions(parquet.dataset!.id), 1);
    // Same content again: duplicate. Bytes that only start and end with PAR1: the server accepts the signature, the adapter refuses the file and nothing is published.
    assert.equal((await upload(ana, parquet.ref.id, content, 'de-novo.parquet')).state, 'duplicate');
    const fake = Buffer.concat([Buffer.from('PAR1'), randomBytes(200), Buffer.from('PAR1')]);
    const failed = await drive(ana, (await upload(ana, parquet.ref.id, fake, 'falso.parquet')).ref.id);
    assert.deepEqual([failed.state, failed.publishRun], ['failed', null]);
    assert.equal(await datasetVersions(parquet.dataset!.id), 1);
  });
}
