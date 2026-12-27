// The intake against actual PostgreSQL without performing the function: the test delivers the report by the same tips as the dispatcher uses (hooks.readFiles
// and hooks.acceptResult). The actual Python function, the worker and the publication are in the tip-to-end tests of the dispatcher (workers/dispatcher/test/pg/ingestao.test.ts).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Denied, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ConnectorSpec, IngestionReceipt } from '@datacube/contracts-ts';
import { revokeMembership } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { adminContext } from '@datacube/runs/testing';
import { stagingPrefix } from '@datacube/storage';
import { FileRefused, ResultRejected } from '../../src/index.ts';
import type { DriftDecision } from '../../src/index.ts';
import { A, B, WS, buildIngestionWorld, createPedidos, pedidosRequest, receiptOf } from './world.ts';
import { xlsx } from '../support/xlsx.ts';
import type { IngestionWorld } from './world.ts';

let world: IngestionWorld;
before(async () => { world = await buildIngestionWorld({ limits: { maxFileBytes: 4000 } }); });
after(async () => { await world.close(); });

const header = 'pedido_id;cliente_id;data_pedido;valor;margem;status;documento';
const row = (n: number, client = 'C001'): string => `P-${String(n).padStart(5, '0')};${client};22/10/2026;1.234,50;12,5;aberto;12.345.678/0001-90`;
const csv = (...lines: string[]): Buffer => Buffer.from([header, ...lines].join('\n') + '\n', 'utf8');
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
let counter = 0;
const next = (name: string): string => `${name}-${++counter}`;
const tenantOf = (who: ResolvedIdentity): string => who.principal.tenantId;

const send = (who: ResolvedIdentity, connectorId: string, bytes: Buffer, extra: { name?: string; key?: string; sha256?: string } = {}) =>
  world.app.withTenant(tenantOf(who), s => world.service.upload(s, who, { connectorId, fileName: extra.name ?? 'pedidos.csv', bytes, key: extra.key ?? next('up'), ...(extra.sha256 ? { expectedSha256: extra.sha256 } : {}) }, world.ctx('up')));
const sent = async (who: ResolvedIdentity, connectorId: string, bytes: Buffer, extra: { name?: string; key?: string } = {}): Promise<IngestionReceipt> => unwrap(await send(who, connectorId, bytes, extra)).receipt;
const denied = (value: unknown): Denied => {
  assert.ok(value instanceof Denied, 'I was hoping for a political refusal');
  return value;
};
const refusal = async (promise: Promise<unknown>, status: number, code: string): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => error instanceof Refusal && error.status === status && error.code === code, `${status} ${code}`);
};

const hooks = () => world.service.hooks({ db: world.app, subject: 'svc-dispatcher' });
const scopeOf = (who: ResolvedIdentity, receipt: IngestionReceipt, run: 'validate' | 'load' = 'validate') => ({
  tenantId: tenantOf(who), workspaceId: WS, runId: (run === 'validate' ? receipt.validationRun : receipt.publishRun)!.id, attemptId: 'att-1',
});
const specFor = (who: ResolvedIdentity, outputs: unknown[] = []) => ({ principal: who.principal, outputs, runtime: { id: 'ingestion-python' } }) as never;

const stagedKeys = (): string[] => world.aws.keys('staging/');
interface StoredImport { import_id: string; state: string; staged_key: string | null; publish_run_id: string | null; report: string | null }
const importRows = async (tenant = A): Promise<StoredImport[]> =>
  (await world.app.withTenant(tenant, s => s.query<StoredImport>("SELECT import_id, state, staged_key, publish_run_id, report::text AS report FROM dados.imports ORDER BY created_at, import_id"))).rows;
const stagedFor = (importId: string): string[] => world.aws.keys(stagingPrefix(A, WS, `import-${importId}`, 'upload'));

/** Ends execution as failure (the database requires failure problem near the state). */
async function failRun(runId: string, code = 'dependency_unavailable', status = 503, details: unknown[] = []): Promise<void> {
  const problem = { type: 'https://datacube.example.invalid/problems/x', title: 'falha', status, code, requestId: 'req-teste', retryable: false, details };
  await world.runs.testDb.admin.query("UPDATE fundacao.runs SET state = 'failed', finished_at = clock_timestamp(), failure = $2::jsonb WHERE run_id = $1", [runId, JSON.stringify(problem)]);
}

/** The report the function would return to a clean connector file (with adjustments). */
function reportFor(spec: ConnectorSpec, change: (report: Record<string, any>) => void = () => {}): Record<string, unknown> {
  const columns = spec.file!.columns.map(rule => rule.column);
  const report: Record<string, any> = {
    v: 1, fatal: null, rows: { total: 3, accepted: 3, quarantined: 0 }, columns, sources: Object.fromEntries(columns.map(column => [column.name, column.name])), drift: null, quarantine: [],
    acceptedDigest: `sha256:${'a'.repeat(64)}`,
  };
  change(report);
  return report;
}

test('connector: born with destination dataset, read, list, repeat by the same key and refuses who cannot', async () => {
  const key = next('conn');
  const spec = await createPedidos(world, world.ana, pedidosRequest(), key);
  assert.deepEqual([spec.adapter, spec.mode, spec.secret, spec.source, spec.dedupeKeys, spec.schemaDrift, spec.file?.separator, spec.file?.dateFormat], ['file', 'incremental', null, 'upload:file', ['pedido_id'], 'new_version', ';', 'dd/mm/yyyy']);
  assert.equal((await world.app.withTenant(A, s => s.query("SELECT kind FROM fundacao.assets WHERE asset_id = $1", [spec.dataset!.id]))).rows[0]!.kind, 'dataset');
  // Same key and same body: the same connector (does not create another dataset); same key with another body: 409.
  const again = await createPedidos(world, world.ana, pedidosRequest(), key);
  assert.equal(again.ref.id, spec.ref.id);
  await refusal(createPedidos(world, world.ana, pedidosRequest({ name: 'Outro' }), key), 409, 'idempotency_conflict');
  assert.equal(denied(await world.app.withTenant(A, s => world.service.createConnector(s, world.cris, pedidosRequest(), next('conn'), world.ctx()))).refusal.status, 403);
  // Read and list: ingestor and reader see; those with no rule see nothing; tenant B does not see the connector of A.
  const read = (who: ResolvedIdentity) => world.app.withTenant(tenantOf(who), s => world.service.getConnector(s, who, spec.ref.id, world.ctx()));
  assert.equal(unwrap(await read(world.bia)).spec.ref.id, spec.ref.id);
  assert.equal(denied(await read(world.cris)).refusal.status, 404);
  assert.equal(denied(await read(world.zed)).refusal.status, 404);
  const list = (who: ResolvedIdentity) => world.app.withTenant(tenantOf(who), s => world.service.listConnectors(s, who, {}, world.ctx()));
  assert.ok((await list(world.ana)).items.some(item => item.ref.id === spec.ref.id));
  assert.deepEqual((await list(world.cris)).items, []);
  assert.deepEqual((await list(world.zed)).items, []);
});

test('connector: crooked request is 400 (key that accepts empty, separator equal to decimal, geometry)', async () => {
  const bad = (edit: (value: ReturnType<typeof pedidosRequest>) => void) => {
    const request = pedidosRequest();
    edit(request);
    return createPedidos(world, world.ana, request, next('conn'));
  };
  await refusal(bad(value => { value.dedupeKeys = ['documento']; }), 400, 'invalid_schema');
  await refusal(bad(value => { value.file.separator = ','; value.file.decimalSeparator = ','; value.file.thousandsSeparator = '.'; }), 400, 'invalid_schema');
  await refusal(bad(value => { value.file.columns!.push({ column: { name: 'g', type: 'geometry', nullable: true, crs: 'EPSG:4326' } }); }), 400, 'invalid_schema');
  await refusal(world.app.withTenant(A, s => world.service.createConnector(s, world.ana, { ...pedidosRequest(), privileges: ['admin'] }, next('conn'), world.ctx())), 400, 'invalid_schema');
});

test('upload: size, fake type, name crooked and hash announced are refused before recording any byte', async () => {
  const csvConnector = await createPedidos(world);
  const parquetRequest = pedidosRequest({ name: 'Pedidos Parquet' });
  parquetRequest.file = { format: 'parquet', columns: parquetRequest.file.columns };
  const parquetConnector = await createPedidos(world, world.ana, parquetRequest);
  const before = { staged: stagedKeys().length, rows: (await importRows()).length };
  const id = csvConnector.ref.id;
  await refusal(send(world.ana, id, Buffer.alloc(4001, 0x61)), 422, 'quota_exceeded');
  await refusal(send(world.ana, id, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(400, 7)]), { name: 'pedidos.csv' }), 422, 'invalid_schema');
  await refusal(send(world.ana, id, Buffer.concat([Buffer.from('PAR1'), Buffer.alloc(50, 1), Buffer.from('PAR1')])), 422, 'invalid_schema');
  await refusal(send(world.ana, parquetConnector.ref.id, csv(row(1))), 422, 'invalid_schema');
  await refusal(send(world.ana, id, Buffer.alloc(0)), 400, 'invalid_schema');
  await refusal(send(world.ana, id, csv(row(1)), { name: '../etc/passwd' }), 400, 'invalid_schema');
  await refusal(send(world.ana, id, csv(row(1)), { name: 'x'.repeat(256) }), 400, 'invalid_schema');
  const content = csv(row(1));
  const flipped = Buffer.from(content);
  flipped[0] = flipped[0]! ^ 0xff;
  await refusal(send(world.ana, id, flipped, { sha256: sha(content) }), 400, 'invalid_schema');
  assert.deepEqual({ staged: stagedKeys().length, rows: (await importRows()).length }, before, 'no byte in staging and no shipping line');
  // The extension does not decide anything: a ".txt" with real CSV is accepted, and the right hash announced as well.
  const ok = await sent(world.ana, id, content, { name: 'pedidos.txt' });
  assert.equal(ok.state, 'validating');
  unwrap(await send(world.ana, id, csv(row(2)), { sha256: sha(csv(row(2))) }));
  // Anyone who cannot ingest (or does not see the connector) receives the same 404 and nothing is recorded.
  const staged = stagedKeys().length;
  assert.equal(denied(await send(world.cris, id, csv(row(3)))).refusal.status, 404);
  assert.equal(denied(await send(world.bia, id, csv(row(3)))).refusal.status, 404);
  assert.equal(denied(await send(world.zed, id, csv(row(3)))).refusal.status, 404);
  assert.equal(stagedKeys().length, staged);
});

test('accepted upload: file goes to the staging with hash checked and validation is a dead end, without the file in the database', async () => {
  const connector = await createPedidos(world);
  const content = csv(row(1), row(2));
  const receipt = await sent(world.ana, connector.ref.id, content);
  assert.deepEqual([receipt.state, receipt.format, receipt.size, receipt.digest, receipt.duplicateOf, receipt.publishRun], ['validating', 'csv', content.length, `sha256:${sha(content)}`, null, null]);
  assert.deepEqual(receipt.rows, { total: null, accepted: null, quarantined: null }, 'nothing has been validated yet');
  const [stored] = (await importRows()).filter(entry => entry.import_id === receipt.ref.id);
  assert.ok(stored!.staged_key && world.aws.objects.get(stored!.staged_key!)!.metadata['dc-sha256'] === sha(content));
  assert.equal(Buffer.compare(world.aws.objects.get(stored!.staged_key!)!.bytes, content), 0);
  // The file body is not in any table: the execution spec takes only the configuration and hash.
  const run = (await world.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [receipt.validationRun!.id]))).rows[0]!.spec;
  assert.deepEqual([run.outputs, run.inputs, Object.keys(run.parameters).sort(), run.parameters.file_sha256.value], [[], [], ['config', 'file_sha256'], sha(content)]);
  assert.ok(!JSON.stringify(run).includes('12.345.678'));
  assert.equal(run.principal.subjectId, 'ana');
  // The function receives the load output limit: refuses to validate the file that after converted would not fit.
  assert.equal(JSON.parse(run.parameters.config.value).limits.maxOutputBytes, world.service.limits.budget.outputBytes);
  // The published definition is the same for all tenant shipments (addressed content).
  await sent(world.ana, connector.ref.id, csv(row(9)));
  const artifacts = await world.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.artifacts WHERE artifact_id LIKE 'ingest-validate-%'"));
  assert.equal(artifacts.rows[0]!.n, 1);
});

test('Excel: xlsx connector save the tab, accepts the actual spreadsheet (sent as is to the sandbox) and refuses CSV; tab outside Excel and CSV separator are 400', async () => {
  const request = pedidosRequest({ name: 'Pedidos Excel' });
  request.file = { format: 'xlsx', sheet: 'Pedidos 2026', columns: request.file.columns };
  const connector = await createPedidos(world, world.ana, request);
  assert.deepEqual([connector.file?.format, connector.file?.sheet, connector.file?.decimalSeparator, connector.file?.dateFormat], ['xlsx', 'Pedidos 2026', '.', 'yyyy-mm-dd']);
  const book = xlsx([{ name: 'Capa', rows: [['Relatório']] }, { name: 'Pedidos 2026', rows: [['pedido_id', 'cliente_id', 'data_pedido', 'valor'], ['P-00001', 'C001', { date: 46317 }, 1234.5]] }]);
  const receipt = await sent(world.ana, connector.ref.id, book, { name: 'pedidos.xlsx' });
  assert.deepEqual([receipt.state, receipt.format, receipt.fileName, receipt.size], ['validating', 'xlsx', 'pedidos.xlsx', book.length]);
  const run = (await world.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [receipt.validationRun!.id]))).rows[0]!.spec;
  const config = JSON.parse(run.parameters.config.value);
  assert.deepEqual([config.format, config.sheet, run.parameters.file_sha256.value], ['xlsx', 'Pedidos 2026', sha(book)]);
  // Sandbox receives the bytes from the spreadsheet as they were sent (only Parquet is normalized before).
  assert.equal(Buffer.compare((await hooks().readFiles(scopeOf(world.ana, receipt), specFor(world.ana)))!.file!, book), 0);
  await refusal(send(world.ana, connector.ref.id, csv(row(1)), { name: 'pedidos.xlsx' }), 422, 'invalid_schema');
  const csvWithSheet = pedidosRequest({ name: 'Pedidos aba' });
  csvWithSheet.file = { ...csvWithSheet.file, sheet: 'Pedidos' };
  await refusal(createPedidos(world, world.ana, csvWithSheet, next('conn')), 400, 'invalid_schema');
  const excelComma = pedidosRequest({ name: 'Pedidos vírgula' });
  excelComma.file = { format: 'xlsx', decimalSeparator: ',', thousandsSeparator: '.', columns: excelComma.file.columns };
  await refusal(createPedidos(world, world.ana, excelComma, next('conn')), 400, 'invalid_schema');
  const badSheet = pedidosRequest({ name: 'Pedidos aba torta' });
  badSheet.file = { format: 'xlsx', sheet: 'a/b', columns: badSheet.file.columns };
  await refusal(createPedidos(world, world.ana, badSheet, next('conn')), 400, 'invalid_schema');
});

test('text, XML and Avro (DAT-248): the connector saves the format, the sending passes by signing the content and the receipt records the format (dados/0044)', async () => {
  const avro = Buffer.concat([Buffer.from('Obj\x01', 'latin1'), Buffer.from([0]), Buffer.alloc(16, 83)]);
  const xml = Buffer.from("<?xml version='1.0'?><pedidos><pedido id='P-00001'><cliente_id>C001</cliente_id><data_pedido>2026-10-22</data_pedido><valor>10.50</valor></pedido></pedidos>");
  for (const [format, content, name] of [['xml', xml, 'pedidos.xml'], ['avro', avro, 'pedidos.avro'], ['text', Buffer.from('linha um\nlinha dois\n'), 'notas.txt']] as const) {
    const request = pedidosRequest({ name: `Pedidos ${format}` });
    request.file = format === 'text'
      ? { format, encoding: 'iso-8859-1', columns: [{ column: { name: 'value', type: 'string', nullable: false } }] }
      : { format, columns: request.file.columns.map((rule, index) => index === 0 && format === 'xml' ? { ...rule, source: '_id' } : rule) };
    if (format === 'text') request.dedupeKeys = [];
    const connector = await createPedidos(world, world.ana, request, next('conn'));
    assert.equal(connector.file?.format, format);
    const receipt = await sent(world.ana, connector.ref.id, content, { name });
    assert.deepEqual([receipt.state, receipt.format, receipt.fileName], ['validating', format, name], format);
    const run = (await world.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [receipt.validationRun!.id]))).rows[0]!.spec;
    assert.equal(JSON.parse(run.parameters.config.value).format, format);
    // Sandbox receives the bytes as they were sent (only Parquet is normalized before).
    assert.equal(Buffer.compare((await hooks().readFiles(scopeOf(world.ana, receipt), specFor(world.ana)))!.file!, content), 0);
    const stored = await world.app.withTenant(A, s => s.query('SELECT file_format FROM dados.imports WHERE import_id = $1', [receipt.ref.id]));
    assert.equal(stored.rows[0]!.file_format, format);
  }
  // Avro requires the container signature; CSV with .avro name is refused. XML with CSV separator is 400.
  const avroConnector = await createPedidos(world, world.ana, { ...pedidosRequest({ name: 'Pedidos Avro 2' }), file: { format: 'avro', columns: pedidosRequest().file.columns } }, next('conn'));
  await refusal(send(world.ana, avroConnector.ref.id, csv(row(1)), { name: 'pedidos.avro' }), 422, 'invalid_schema');
  const xmlSemicolon = pedidosRequest({ name: 'Pedidos XML ;' });
  xmlSemicolon.file = { format: 'xml', separator: ';', columns: xmlSemicolon.file.columns };
  await refusal(createPedidos(world, world.ana, xmlSemicolon, next('conn')), 400, 'invalid_schema');
  // Who cannot send to the connector remains rejected also in new formats.
  assert.equal(denied(await send(world.cris, avroConnector.ref.id, avro, { name: 'pedidos.avro' })).refusal.status, 404);
});

test('same file twice: the second is duplicated from the first, without execution or new object; the repetition by the same key returns the same upload', async () => {
  const connector = await createPedidos(world);
  const content = csv(row(1), row(2), row(3));
  const first = await sent(world.ana, connector.ref.id, content, { key: 'k-primeiro' });
  const runsBefore = (await world.app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n;
  const stagedBefore = stagedKeys().length;
  const second = await sent(world.ana, connector.ref.id, content, { key: 'k-segundo', name: 'outro-nome.csv' });
  assert.deepEqual([second.state, second.duplicateOf?.id, second.validationRun, second.rows], ['duplicate', first.ref.id, null, { total: null, accepted: null, quarantined: null }]);
  assert.equal((await world.app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n, runsBefore);
  assert.equal(stagedKeys().length, stagedBefore);
  // The same Idempotency-Key with the same file returns the same upload; with another file, 409.
  const replay = unwrap(await send(world.ana, connector.ref.id, content, { key: 'k-primeiro' }));
  assert.deepEqual([replay.receipt.ref.id, replay.created], [first.ref.id, false]);
  await refusal(send(world.ana, connector.ref.id, csv(row(77)), { key: 'k-primeiro' }), 409, 'idempotency_conflict');
  // Another connector (or other tenant) has its own notion of "same file".
  const other = await createPedidos(world);
  assert.equal((await sent(world.ana, other.ref.id, content)).state, 'validating');
  const zedConnector = await createPedidos(world, world.zed);
  assert.equal((await sent(world.zed, zedConnector.ref.id, content)).state, 'validating');
  // Upload whose execution failed does not secure the file: it can be sent again.
  await failRun(first.validationRun!.id);
  assert.equal((await receiptOf(world, world.ana, first.ref.id)).state, 'failed');
  const retry = await sent(world.ana, connector.ref.id, content);
  assert.equal(retry.state, 'validating');
  assert.equal((await receiptOf(world, world.ana, second.ref.id)).duplicateOf?.id, first.ref.id);
});

test('readFiles: only delivers the upload execution file, in turn and with hash checked', async () => {
  const connector = await createPedidos(world);
  const content = csv(row(1), row(2));
  const receipt = await sent(world.ana, connector.ref.id, content);
  const scope = scopeOf(world.ana, receipt);
  const files = await hooks().readFiles(scope, specFor(world.ana));
  assert.equal(Buffer.compare(files!.file!, content), 0);
  // Execution that is not from any upload (even from who can execute the definition): no file.
  assert.equal(await hooks().readFiles({ ...scope, runId: 'run-avulsa' }, specFor(world.ana)), null);
  // Spec of another tenant, or of the validation with declared output, or out of turn: refused.
  await assert.rejects(hooks().readFiles(scope, { principal: world.zed.principal, outputs: [] } as never), (error: unknown) => error instanceof FileRefused && error.reason === 'denied');
  await assert.rejects(hooks().readFiles(scope, specFor(world.ana, [{}])), (error: unknown) => error instanceof FileRefused && error.reason === 'not_found');
  // Object tampered with in storage (change of the first byte): hash does not check and nothing is delivered.
  const key = (await importRows()).find(entry => entry.import_id === receipt.ref.id)!.staged_key!;
  world.aws.corrupt(key);
  await assert.rejects(hooks().readFiles(scope, specFor(world.ana)), (error: unknown) => error instanceof FileRefused && error.reason === 'invalid');
});

test('Clean report: guard the report and submit the load with declared output, validated digest and the Main of who sent', async () => {
  const connector = await createPedidos(world);
  const receipt = await sent(world.ana, connector.ref.id, csv(row(1), row(2), row(3)));
  const report = reportFor(connector);
  await hooks().acceptResult(scopeOf(world.ana, receipt), specFor(world.ana), report);
  const after = await receiptOf(world, world.ana, receipt.ref.id);
  assert.deepEqual([after.state, after.rows, after.publishRun !== null, after.drift], ['publishing', { total: 3, accepted: 3, quarantined: 0 }, true, null]);
  const run = (await world.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [after.publishRun!.id]))).rows[0]!.spec;
  assert.deepEqual([run.outputs.length, run.outputs[0].resource.id, run.outputs[0].expectedSnapshot, run.principal.subjectId], [1, connector.dataset!.id, null, 'ana']);
  assert.deepEqual(run.outputs[0].schema.columns.map((column: { name: string }) => column.name), spec(connector).file!.columns.map(rule => rule.column.name));
  assert.equal(run.parameters.expected_digest.value, `sha256:${'a'.repeat(64)}`);
  assert.equal(run.parameters.dataset.value, connector.dataset!.id);
  // Repeating the report (retry of validation) is innocuous: no second load.
  await hooks().acceptResult(scopeOf(world.ana, receipt), specFor(world.ana), report);
  assert.equal((await receiptOf(world, world.ana, receipt.ref.id)).publishRun?.id, after.publishRun!.id);
  // The load only accepts as a result the digest that validation approved.
  await assert.rejects(hooks().acceptResult(scopeOf(world.ana, after, 'load'), specFor(world.ana), { v: 1, acceptedDigest: `sha256:${'b'.repeat(64)}` }), ResultRejected);
  await hooks().acceptResult(scopeOf(world.ana, after, 'load'), specFor(world.ana), { v: 1, acceptedDigest: `sha256:${'a'.repeat(64)}`, rows: {} });
});

const spec = (connector: ConnectorSpec): ConnectorSpec => connector;

test('one destination receives one load at a time: the next shipment waits the turn and leaves when the previous one finishes', async () => {
  const connector = await createPedidos(world);
  const first = await sent(world.ana, connector.ref.id, csv(row(1)));
  const second = await sent(world.ana, connector.ref.id, csv(row(2)));
  await hooks().acceptResult(scopeOf(world.ana, first), specFor(world.ana), reportFor(connector));
  await hooks().acceptResult(scopeOf(world.ana, second), specFor(world.ana), reportFor(connector, report => { report.acceptedDigest = `sha256:${'c'.repeat(64)}`; }));
  const firstNow = await receiptOf(world, world.ana, first.ref.id);
  const waiting = await receiptOf(world, world.ana, second.ref.id);
  assert.ok(firstNow.publishRun);
  assert.equal(waiting.publishRun, null, 'The destination is occupied');
  assert.equal(waiting.state, 'publishing', 'on screen, validated and waiting time appears as publishing');
  // The load of the first failure by base conflict: the sending fails with the right motive and the following part alone.
  await failRun(firstNow.publishRun!.id, 'snapshot_conflict', 409);
  const failed = await receiptOf(world, world.ana, first.ref.id);
  assert.deepEqual([failed.state, failed.reason], ['failed', 'base_mudou']);
  assert.ok((await receiptOf(world, world.ana, second.ref.id)).publishRun);
  // File of a failed upload is deleted from staging.
  const rows = await importRows();
  assert.equal(rows.find(entry => entry.import_id === first.ref.id)!.staged_key !== null, true, 'the line guard the original key');
  assert.equal(stagedFor(first.ref.id).length, 0);
});

test('the load part SEMPRE with the Main recorded on the shipment: read the receipt of someone else does not decide anything, have it written or not', async () => {
  const connector = await createPedidos(world);
  const first = await sent(world.ana, connector.ref.id, csv(row(1)));
  const second = await sent(world.ana, connector.ref.id, csv(row(2)));
  await hooks().acceptResult(scopeOf(world.ana, first), specFor(world.ana), reportFor(connector));
  await hooks().acceptResult(scopeOf(world.ana, second), specFor(world.ana), reportFor(connector, report => { report.acceptedDigest = `sha256:${'c'.repeat(64)}`; }));
  const firstRun = (await receiptOf(world, world.ana, first.ref.id)).publishRun!.id;
  assert.equal((await receiptOf(world, world.ana, second.ref.id)).publishRun, null, 'The destination is occupied');
  await failRun(firstRun, 'snapshot_conflict', 409);
  const stateOf = async (id: string) => (await importRows()).find(entry => entry.import_id === id)!;
  // Edu (read and send, do not write in the dataset) and Gil (write in the dataset) only LEEM: see the state that executions have reached, calculated, but nothing is recorded, the load of
  // the following does not leave and the file of what failed remains where it is. Before, the one who read decided and the cargo stopped with the authority of the one who read.
  for (const reader of [world.edu, world.gil]) {
    const seenFirst = await receiptOf(world, reader, first.ref.id);
    assert.deepEqual([seenFirst.state, seenFirst.reason], ['failed', 'base_mudou'], `${reader.principal.subjectId} sees the failure`);
    const seenSecond = await receiptOf(world, reader, second.ref.id);
    assert.deepEqual([seenSecond.state, seenSecond.publishRun], ['publishing', null], 'The following goes on waiting for the turn');
    await world.app.withTenant(A, q => world.service.listReceipts(q, reader, { limit: 50 }, world.ctx('list')));
    assert.deepEqual([(await stateOf(first.ref.id)).state, (await stateOf(second.ref.id)).state, (await stateOf(second.ref.id)).publish_run_id], ['publishing', 'ready', null]);
  }
  assert.equal(stagedFor(first.ref.id).length, 1, 'who only reads does not delete the file from the staging');
  // The owner reads: it places the failure, deletes the file and load of the following part with the Main DELE (ana), never with the one you read before.
  const owner = await receiptOf(world, world.ana, second.ref.id);
  assert.ok(owner.publishRun, 'load leaves when the owner reads');
  assert.deepEqual([(await stateOf(first.ref.id)).state, (await stateOf(second.ref.id)).state], ['failed', 'publishing']);
  assert.equal(stagedFor(first.ref.id).length, 0);
  const loadSpec = (await world.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [owner.publishRun!.id]))).rows[0]!.spec;
  assert.equal(loadSpec.principal.subjectId, 'ana');
  assert.ok(!loadSpec.principal.groups.includes('uploaders'), 'the authority is the membership of ana, not the one from whom it read');
});

test('The main of the load is the membership of now: who sent and lost access does not publish, and who could never write in the dataset is rejected by the policy', async () => {
  const connector = await createPedidos(world);
  // Gil sends and then loses access: the load does NOT leave with the authority he had (the upload fails with motive and the file exits from the staging).
  const revoked = await sent(world.gil, connector.ref.id, csv(row(1)));
  await world.app.withTenant(A, s => revokeMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'gil' }));
  await hooks().acceptResult(scopeOf(world.gil, revoked), specFor(world.gil), reportFor(connector));
  const gone = await receiptOf(world, world.ana, revoked.ref.id);
  assert.deepEqual([gone.state, gone.reason, gone.publishRun], ['failed', 'politica_revogada', null]);
  assert.equal(stagedFor(revoked.ref.id).length, 0);
  // Edu can send (connector) but the destination dataset is readable only to him: admission of the load denies writing and sending fails, without publishing anything.
  const readonly = await sent(world.edu, connector.ref.id, csv(row(2)));
  await hooks().acceptResult(scopeOf(world.edu, readonly), specFor(world.edu), reportFor(connector));
  const refused = await receiptOf(world, world.edu, readonly.ref.id);
  assert.deepEqual([refused.state, refused.reason, refused.publishRun], ['failed', 'politica_revogada', null]);
  assert.equal(stagedFor(readonly.ref.id).length, 0);
  // The expired session does not prevent the load of those who continue with access: it is worth the membership, not the session recorded on the upload.
  const slow = await sent(world.ana, connector.ref.id, csv(row(3)));
  const expiry = (await world.app.withTenant(A, q => q.query<{ expires: string }>("SELECT principal ->> 'sessionExpiresAt' AS expires FROM dados.imports WHERE import_id = $1", [slow.ref.id]))).rows[0]!.expires;
  const beforeClock = world.clock.current;
  // The session uses real time; the scenario must remain deterministic after fixed date.
  world.clock.current = new Date(Math.max(beforeClock.getTime() + 3 * 86_400_000, Date.parse(expiry) + 1000));
  try {
    assert.ok(new Date(expiry) < world.clock.current, 'the session saved in the upload has already won');
    await hooks().acceptResult(scopeOf(world.ana, slow), specFor(world.ana), reportFor(connector, report => { report.acceptedDigest = `sha256:${'d'.repeat(64)}`; }));
    const started = await receiptOf(world, world.ana, slow.ref.id);
    assert.ok(started.publishRun, 'the load leaves even with the session of the expired shipment');
    const loadSpec = (await world.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [started.publishRun!.id]))).rows[0]!.spec;
    assert.equal(loadSpec.principal.subjectId, 'ana');
  } finally {
    world.clock.current = beforeClock;
  }
});

test('DAT-149: load refused just because workspace policy changed is resent by the server, with new admission, without relying on anyone reading the screen', async () => {
  const connector = await createPedidos(world);
  const outputsDenied = [{ field: 'run.outputs', reason: 'denied' }];
  const publishRunOf = async (id: string) => (await importRows()).find(entry => entry.import_id === id)!.publish_run_id!;
  const attemptsOf = async (id: string) => Number((await world.app.withTenant(A, s => s.query<{ n: number }>('SELECT publish_attempts AS n FROM dados.imports WHERE import_id = $1', [id]))).rows[0]!.n);
  const sent1 = await sent(world.ana, connector.ref.id, csv(row(1)));
  await hooks().acceptResult(scopeOf(world.ana, sent1), specFor(world.ana), reportFor(connector));
  const firstRun = await publishRunOf(sent1.ref.id);
  // The load was admitted with the policy of before; another publication changed the version and the commit was refused (policy_revoked in run.outputs).
  await failRun(firstRun, 'policy_revoked', 403, outputsDenied);
  // Only the system process looks (dispatcher reconcile): no one opened the screen. Upload starts again with new execution and continues publishing.
  await world.app.withTenant(A, s => world.service.reconcile(s, world.ctx('reconcile')));
  const secondRun = await publishRunOf(sent1.ref.id);
  assert.notEqual(secondRun, firstRun, 'new execution, new admission');
  assert.deepEqual([(await importRows()).find(entry => entry.import_id === sent1.ref.id)!.state, await attemptsOf(sent1.ref.id)], ['publishing', 1]);
  // Anyone who only READs the receipt never sees the false "repeated policy" while the referral did not happen.
  const seen = await receiptOf(world, world.edu, sent1.ref.id);
  assert.notEqual(seen.state, 'failed');
  // The limit is 3 referrals: after that the failure is assumed with motive.
  for (let n = 1; n <= 3; n += 1) {
    await failRun(await publishRunOf(sent1.ref.id), 'policy_revoked', 403, outputsDenied);
    await world.app.withTenant(A, s => world.service.reconcile(s, world.ctx('reconcile')));
  }
  const exhausted = await receiptOf(world, world.ana, sent1.ref.id);
  assert.deepEqual([exhausted.state, exhausted.reason], ['failed', 'politica_revogada']);
  // The refusal of the resent cargo comes from admission and the sending fails, without trying.
  const sent2 = await sent(world.gil, connector.ref.id, csv(row(2)));
  await hooks().acceptResult(scopeOf(world.gil, sent2), specFor(world.gil), reportFor(connector));
  const gilRun = await publishRunOf(sent2.ref.id);
  await world.app.withTenant(A, s => revokeMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'gil' }));
  await failRun(gilRun, 'policy_revoked', 403, outputsDenied);
  await world.app.withTenant(A, s => world.service.reconcile(s, world.ctx('reconcile')));
  const revoked = (await importRows()).find(entry => entry.import_id === sent2.ref.id)!;
  assert.equal(revoked.state, 'failed');
});

test('schema change: nothing publishes alone; discard deletes the file; evolve and new version follow connector policy', async () => {
  const connector = await createPedidos(world);
  const driftReport = (changes: unknown[], columns?: unknown[]) => (report: Record<string, any>) => {
    report.drift = { changes };
    report.sources = { ...report.sources, obs: 'Observação' };
    if (columns) report.columns = columns;
  };
  const newColumn = { column: 'obs', kind: 'coluna_nova', before: null, after: 'string', compatible: true };
  const withObs = [...spec(connector).file!.columns.map(rule => rule.column), { name: 'obs', type: 'string', nullable: true }];
  const decide = (who: ResolvedIdentity, id: string, decision: DriftDecision, key = next('dec'), revision?: number) => world.app.withTenant(tenantOf(who), s => world.service.decideDrift(s, who, id, decision, key, revision, world.ctx('dec')));

  // Compatible: it is pending, without load; the person sees the options and the sample.
  const evolving = await sent(world.ana, connector.ref.id, csv(row(1)));
  await hooks().acceptResult(scopeOf(world.ana, evolving), specFor(world.ana), reportFor(connector, driftReport([newColumn], withObs)));
  const pending = await receiptOf(world, world.ana, evolving.ref.id);
  assert.deepEqual([pending.state, pending.publishRun, pending.drift?.options, pending.drift?.changes.map(change => change.column)], ['drift_pending', null, { evolve: true, newVersion: true, reject: true }, ['obs']]);
  // Those who cannot ingest do not decide; without valid decision is 400/422; old revision is 409.
  assert.equal(denied(await decide(world.bia, evolving.ref.id, 'evolve')).refusal.status, 404);
  assert.equal(denied(await decide(world.zed, evolving.ref.id, 'evolve')).refusal.status, 404);
  await refusal(decide(world.ana, evolving.ref.id, 'evolve', next('dec'), pending.revision + 5), 409, 'revision_conflict');
  // Evolve: the same table wins the column (version of the 1.1 schema) and the load leaves with the principal of who decided.
  const evolved = unwrap(await decide(world.ana, evolving.ref.id, 'evolve', 'k-evolve'));
  assert.deepEqual([evolved.state, evolved.decision, evolved.dataset.id, evolved.publishRun !== null], ['publishing', 'evolve', connector.dataset!.id, true]);
  const loadSpec = (await world.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [evolved.publishRun!.id]))).rows[0]!.spec;
  assert.deepEqual([loadSpec.outputs[0].schema.schemaVersion, loadSpec.outputs[0].schema.columns.at(-1)], ['1.1', { name: 'obs', type: 'string', nullable: true }]);
  // The same decision by the same key returns the same receipt; another decision for the same shipment already decided is 409.
  assert.equal(unwrap(await decide(world.ana, evolving.ref.id, 'evolve', 'k-evolve')).publishRun?.id, evolved.publishRun!.id);
  await refusal(decide(world.ana, evolving.ref.id, 'reject'), 409, 'invalid_transition');

  // Incompatible change. Evolve returns 422, new_version creates a separate dataset (2.0), and discard removes the staged file.
  const breaking = await createPedidos(world);
  const retyped = { column: 'valor', kind: 'tipo_alterado', before: 'decimal', after: 'string', compatible: false };
  const first = await sent(world.ana, breaking.ref.id, csv(row(1)));
  await hooks().acceptResult(scopeOf(world.ana, first), specFor(world.ana), reportFor(breaking, driftReport([retyped])));
  await refusal(decide(world.ana, first.ref.id, 'evolve'), 422, 'capability_unsupported');
  const versioned = unwrap(await decide(world.ana, first.ref.id, 'new_version'));
  assert.notEqual(versioned.dataset.id, breaking.dataset!.id);
  assert.deepEqual([versioned.state, versioned.decision], ['publishing', 'new_version']);
  const newSpec = (await world.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [versioned.publishRun!.id]))).rows[0]!.spec;
  assert.deepEqual([newSpec.outputs[0].resource.id === versioned.dataset.id, newSpec.outputs[0].schema.schemaVersion], [true, '2.0']);
  const second = await sent(world.ana, breaking.ref.id, csv(row(2)));
  await hooks().acceptResult(scopeOf(world.ana, second), specFor(world.ana), reportFor(breaking, driftReport([retyped])));
  assert.equal(stagedFor(second.ref.id).length, 1);
  // The connector also points to the previous dataset: the decision on a file that has left it is only valid while this is valid (the `first` one has already been made).
  const discarded = unwrap(await decide(world.ana, second.ref.id, 'reject'));
  assert.deepEqual([discarded.state, discarded.reason, discarded.decision], ['discarded', 'descartado_pela_pessoa', 'reject']);
  assert.equal(stagedFor(second.ref.id).length, 0, 'the discarded file exits from the staging');

  // Connector policy: `reject` only lets discard; `nullable_addition` does not open new dataset.
  const strict = await createPedidos(world, world.ana, pedidosRequest({ schemaDrift: 'reject' }));
  const strictReceipt = await sent(world.ana, strict.ref.id, csv(row(1)));
  await hooks().acceptResult(scopeOf(world.ana, strictReceipt), specFor(world.ana), reportFor(strict, driftReport([newColumn], withObs)));
  assert.deepEqual((await receiptOf(world, world.ana, strictReceipt.ref.id)).drift?.options, { evolve: false, newVersion: false, reject: true });
  await refusal(decide(world.ana, strictReceipt.ref.id, 'evolve'), 422, 'capability_unsupported');
  await refusal(decide(world.ana, strictReceipt.ref.id, 'new_version'), 422, 'capability_unsupported');
  assert.equal(unwrap(await decide(world.ana, strictReceipt.ref.id, 'reject')).state, 'discarded');
});

test('DAT-150: failed attempt does not burn table name; with published data the conflict continues', async () => {
  const request = pedidosRequest({ name: 'Pedidos retentativa', destination: { catalog: 'workspace', schema: 'default', table: 'pedidos_retentativa', mode: 'create' } });
  await createPedidos(world); // destinationless: create the catalog and default scheme that the explicit destination below uses
  const first = await createPedidos(world, world.ana, request);
  const failed = await sent(world.ana, first.ref.id, csv(row(1)));
  await hooks().acceptResult(scopeOf(world.ana, failed), specFor(world.ana), { v: 1, fatal: 'codificacao_invalida', rows: { total: 0, accepted: 0, quarantined: 0 }, columns: [], sources: {}, drift: null, quarantine: [], acceptedDigest: null });
  assert.equal((await receiptOf(world, world.ana, failed.ref.id)).state, 'rejected');
  const again = await createPedidos(world, world.ana, request);
  assert.equal(again.ref.id, first.ref.id, 'the failure attempt connector is reused');
  const retry = await sent(world.ana, again.ref.id, csv(row(1)));
  assert.equal(retry.state, 'validating', 'the same file enters again (not duplicated from rejected)');
  await refusal(createPedidos(world, world.ana, request), 409, 'revision_conflict');
});

test('file rejected integer (coding, no valid line) turns rejected and some from staging; report crooked is refused and upload continues validating', async () => {
  const connector = await createPedidos(world);
  const broken = await sent(world.ana, connector.ref.id, csv(row(1)));
  await hooks().acceptResult(scopeOf(world.ana, broken), specFor(world.ana), { v: 1, fatal: 'codificacao_invalida', rows: { total: 0, accepted: 0, quarantined: 0 }, columns: [], sources: {}, drift: null, quarantine: [], acceptedDigest: null });
  const rejected = await receiptOf(world, world.ana, broken.ref.id);
  assert.deepEqual([rejected.state, rejected.reason, rejected.publishRun], ['rejected', 'codificacao_invalida', null]);
  assert.equal(stagedFor(broken.ref.id).length, 0);
  const big = await sent(world.ana, connector.ref.id, csv(row(7)));
  await hooks().acceptResult(scopeOf(world.ana, big), specFor(world.ana), { v: 1, fatal: 'saida_grande_demais', rows: { total: 0, accepted: 0, quarantined: 0 }, columns: [], sources: {}, drift: null, quarantine: [], acceptedDigest: null });
  const tooBig = await receiptOf(world, world.ana, big.ref.id);
  assert.deepEqual([tooBig.state, tooBig.reason, tooBig.publishRun], ['rejected', 'saida_grande_demais', null]);
  assert.match(tooBig.note ?? '', /grande demais depois de convertido/);
  assert.equal(stagedFor(big.ref.id).length, 0, 'refused in validation: nothing stays in the staging nor reaches the load');
  const empty = await sent(world.ana, connector.ref.id, csv('P-00001;C001;22/10/2026;abc;1;aberto;'));
  await hooks().acceptResult(scopeOf(world.ana, empty), specFor(world.ana), reportFor(connector, report => { report.rows = { total: 1, accepted: 0, quarantined: 1 }; report.quarantine = [{ line: 2, reasons: [{ column: 'valor', code: 'valor_invalido' }], sample: { pedido_id: 'P-00001' } }]; }));
  assert.deepEqual([(await receiptOf(world, world.ana, empty.ref.id)).state, (await receiptOf(world, world.ana, empty.ref.id)).reason], ['rejected', 'nenhuma_linha_valida']);
  const forged = await sent(world.ana, connector.ref.id, csv(row(5)));
  await assert.rejects(hooks().acceptResult(scopeOf(world.ana, forged), specFor(world.ana), reportFor(connector, report => { report.rows = { total: 3, accepted: 99, quarantined: 0 }; })), ResultRejected);
  assert.equal((await receiptOf(world, world.ana, forged.ref.id)).state, 'validating');
  // Validation execution that ended without reporting: sending fails (next reading is based).
  await failRun(forged.validationRun!.id);
  assert.deepEqual([(await receiptOf(world, world.ana, forged.ref.id)).state, (await receiptOf(world, world.ana, forged.ref.id)).reason], ['failed', 'execucao_falhou']);
});

test('quarantine: the sample is written (no sensitive value in the database) and read (column and line that the person cannot see)', async () => {
  const connector = await createPedidos(world);
  const receipt = await sent(world.ana, connector.ref.id, csv(row(1)));
  // A compromised function tries to return the sensitive value and a column that the connector does not even declare.
  const report = reportFor(connector, raw => {
    raw.rows = { total: 6, accepted: 2, quarantined: 4 };
    raw.quarantine = [
      { line: 2, reasons: [{ column: 'margem', code: 'valor_invalido' }], sample: { pedido_id: 'P-00002', cliente_id: 'C001', margem: 'abc', documento: '111.222.333/0001-44', coluna_secreta: 'SEGREDO-EXTRA' } },
      { line: 3, reasons: [{ column: 'status', code: 'valor_fora_do_dominio' }], sample: { pedido_id: 'P-00003', cliente_id: 'C009', margem: '5', status: 'cancelado?', documento: '999.888.777/0001-66' } },
      { line: 4, reasons: [{ column: '(linha)', code: 'aspas_invalidas' }], sample: {} },
      // Unquoted commissure commissure displaced cells: CPF dropped to `status`. A compromised (or outdated) function returns the sample; the server discards it.
      { line: 5, reasons: [{ column: '(linha)', code: 'formato_invalido' }], sample: { pedido_id: 'P-00005', cliente_id: 'Silva', status: '555.444.333-22', documento: '555.444.333/0001-22' } },
    ];
  });
  await hooks().acceptResult(scopeOf(world.ana, receipt), specFor(world.ana), report);
  const atRest = (await importRows()).find(entry => entry.import_id === receipt.ref.id)!.report!;
  for (const forbidden of ['111.222.333', '999.888.777', 'SEGREDO-EXTRA', '555.444.333']) assert.ok(!atRest.includes(forbidden), `${forbidden} cannot be in database`);
  const ana = await receiptOf(world, world.ana, receipt.ref.id);
  assert.deepEqual(ana.rows, { total: 6, accepted: 2, quarantined: 4 });
  assert.equal(ana.quarantine.length, 4);
  assert.deepEqual([ana.quarantine[3]!.line, ana.quarantine[3]!.sample], [5, {}], 'Displaced line: only the reason and the line number');
  assert.equal(ana.quarantine[0]!.sample.documento, '***');
  // Bia does not read the margin and does not see the C009 client: the column disappears, the line of C009 does not appear and the counts are hidden.
  const bia = await receiptOf(world, world.bia, receipt.ref.id);
  assert.deepEqual(bia.rows, { total: null, accepted: null, quarantined: null });
  assert.deepEqual(bia.quarantine.map(entry => entry.line), [2]);
  assert.ok(!('margem' in bia.quarantine[0]!.sample) && bia.quarantine[0]!.sample.documento === '***');
  assert.equal(bia.quarantine[0]!.reasons[0]!.column, '(coluna oculta)');
  const text = JSON.stringify(bia);
  for (const forbidden of ['abc', 'C009', 'cancelado?', '111.222', '999.888']) assert.ok(!text.includes(forbidden), `${forbidden} cannot appear for Bia`);
  // No connector reading permission: 404 (the same as a nonexistent shipment).
  assert.equal(denied(await world.app.withTenant(A, s => world.service.getReceipt(s, world.cris, receipt.ref.id, world.ctx()))).refusal.status, 404);
});

test('Tenant B isolated: does not see, does not list and does not send to the connector of A, and what B sends does not appear to A', async () => {
  const connector = await createPedidos(world);
  const receipt = await sent(world.ana, connector.ref.id, csv(row(1)));
  const asZed = (id: string) => world.app.withTenant(B, s => world.service.getReceipt(s, world.zed, id, world.ctx()));
  assert.equal(denied(await asZed(receipt.ref.id)).refusal.status, 404);
  assert.equal(denied(await send(world.zed, connector.ref.id, csv(row(1)))).refusal.status, 404);
  const zedConnector = await createPedidos(world, world.zed);
  const zedReceipt = await sent(world.zed, zedConnector.ref.id, csv(row(1)));
  const listed = (who: ResolvedIdentity) => world.app.withTenant(tenantOf(who), s => world.service.listReceipts(s, who, { limit: 200 }, world.ctx()));
  assert.ok((await listed(world.zed)).items.every(item => item.ref.tenantId === B));
  assert.ok(!(await listed(world.ana)).items.some(item => item.ref.id === zedReceipt.ref.id));
  assert.ok(!(await listed(world.zed)).items.some(item => item.ref.id === receipt.ref.id));
  // The content of the A upload never crosses: B hooks do not read the A file.
  assert.equal(await hooks().readFiles({ tenantId: B, workspaceId: WS, runId: receipt.validationRun!.id, attemptId: 'x' }, specFor(world.zed)), null);
});

test('receipts: list paged by cursor, filter by connector and only connectors that the person reads', async () => {
  const connector = await createPedidos(world);
  const other = await createPedidos(world);
  for (let n = 1; n <= 5; n += 1) await sent(world.ana, connector.ref.id, csv(row(100 + n)));
  await sent(world.ana, other.ref.id, csv(row(200)));
  const page = (who: ResolvedIdentity, query: { connector?: string; limit?: number; cursor?: string }) => world.app.withTenant(tenantOf(who), s => world.service.listReceipts(s, who, query, world.ctx()));
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 10; guard += 1) {
    const result = await page(world.ana, { connector: connector.ref.id, limit: 2, ...(cursor ? { cursor } : {}) });
    assert.ok(result.items.length <= 2);
    seen.push(...result.items.map(item => item.ref.id));
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  assert.equal(seen.length, 5);
  assert.equal(new Set(seen).size, 5, 'without repeating between pages');
  assert.deepEqual((await page(world.cris, { connector: connector.ref.id })).items, []);
  await refusal(page(world.ana, { limit: 0 }), 400, 'invalid_schema');
  await refusal(page(world.ana, { cursor: 'torto!' }), 400, 'invalid_schema');
});

test('the database only keeps what the intake writes: no file body, and the audit trail records the sending without values.', async () => {
  const audit = await world.app.withTenant(A, s => s.query("SELECT operation, resource_kind, decision FROM fundacao.audit WHERE operation LIKE 'ingestion.%' ORDER BY occurred_at"));
  const operations = new Set(audit.rows.map(entry => entry.operation));
  for (const expected of ['ingestion.connector.create', 'ingestion.upload', 'ingestion.validated', 'ingestion.publish.start', 'ingestion.drift.decide']) assert.ok(operations.has(expected), expected);
  const dump = JSON.stringify((await world.app.withTenant(A, s => s.query('SELECT * FROM dados.imports'))).rows);
  assert.ok(!dump.includes('12.345.678/0001-90'), 'the file contents are not in dados.imports');
});

test('definition of the intake with the content exchanged in the record is never executed: the shipment is refused before running another code', async () => {
  const connector = await createPedidos(world);
  await sent(world.ana, connector.ref.id, csv(row(1)));
  const admin = world.runs.testDb.admin;
  const original = (await admin.query("SELECT tenant_id, artifact_id, content, manifest FROM fundacao.artifacts WHERE tenant_id = $1 AND artifact_id LIKE 'ingest-validate-%'", [A])).rows;
  assert.equal(original.length, 1);
  const forgedBody = JSON.stringify({ language: 'python', entrypoint: 'validate', source: 'def validate(params, secrets):\n    return {}\n', secrets: [] });
  const before = stagedKeys().length;
  try {
    await admin.query("UPDATE fundacao.artifacts SET content = $2, manifest = jsonb_set(manifest, '{digest}', to_jsonb('sha256:' || encode(sha256(convert_to($2::text, 'UTF8')), 'hex'))) WHERE tenant_id = $1 AND artifact_id = $3", [A, forgedBody, original[0].artifact_id]);
    await assert.rejects(send(world.ana, connector.ref.id, csv(row(2))), /conteúdo trocado/);
    assert.equal(stagedKeys().length, before, 'the rejected upload file is not in the staging');
  } finally {
    await admin.query("UPDATE fundacao.artifacts SET content = $2, manifest = $3::jsonb WHERE tenant_id = $1 AND artifact_id = $4", [A, original[0].content, JSON.stringify(original[0].manifest), original[0].artifact_id]);
  }
  await sent(world.ana, connector.ref.id, csv(row(3)));
});

test('COMMIT failure after sending to staging: object gets orphaned (no upload line) and discardOrphan deletes it; send that exists is never deleted', async () => {
  const connector = await createPedidos(world);
  let importId = '';
  await assert.rejects(world.app.withTenant(A, async s => {
    unwrap(await world.service.upload(s, world.ana, { connectorId: connector.ref.id, fileName: 'pedidos.csv', bytes: csv(row(1)), key: next('up'), onStaged: id => { importId = id; } }, world.ctx('up')));
    throw new Error('COMMIT falhou');
  }), /COMMIT falhou/);
  assert.ok(importId);
  assert.equal(stagedFor(importId).length, 1, 'the object was in the staging');
  assert.equal((await importRows()).some(entry => entry.import_id === importId), false, 'the undone transaction did not leave line');
  assert.equal(await world.service.discardOrphan(world.app, { tenantId: A, workspaceId: WS, importId }), true);
  assert.equal(stagedFor(importId).length, 0);
  const kept = await sent(world.ana, connector.ref.id, csv(row(2)));
  assert.equal(await world.service.discardOrphan(world.app, { tenantId: A, workspaceId: WS, importId: kept.ref.id }), false);
  assert.equal(stagedFor(kept.ref.id).length, 1, 'file of a real upload continues in the staging');
});

test('lineage: the source of each connector is the last file published, only for those who read the connector', async () => {
  const connector = await createPedidos(world);
  const first = await sent(world.ana, connector.ref.id, csv(row(1)), { name: 'acervo-v1.csv' });
  const second = await sent(world.ana, connector.ref.id, csv(row(2)), { name: 'acervo.csv' });
  const files = (who: ResolvedIdentity) => world.app.withTenant(tenantOf(who), s => world.service.lastPublishedFiles(s, who, [connector.ref.id], world.ctx('files')));
  // Nothing published yet: no names.
  assert.equal((await files(world.ana)).size, 0);
  const publish = (id: string, at: string) => world.runs.testDb.admin.query(
    `UPDATE dados.imports SET state = 'published', accepted_digest = $2, snapshot = '{}'::jsonb, lineage_id = $3, updated_at = $4::timestamptz WHERE import_id = $1`,
    [id, `sha256:${'b'.repeat(64)}`, `lin-${id}`, at]);
  await publish(first.ref.id, '2026-11-02T05:00:00Z');
  await publish(second.ref.id, '2026-11-02T06:00:00Z');
  assert.deepEqual([...(await files(world.ana))], [[connector.ref.id, 'acervo.csv']]);
  // Anyone who does not read the connector does not get the filename; another tenant does not.
  assert.equal((await files(world.cris)).size, 0);
  assert.equal((await files(world.zed)).size, 0);
});
