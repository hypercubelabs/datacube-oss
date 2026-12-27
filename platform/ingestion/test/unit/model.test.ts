// Standardization of connector request, limits, cursor and built-in function (the single source is connectors/file/ingest.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import type { ConnectorRequest } from '@datacube/contracts-ts';
import { bumpSchemaVersion, definitionBody, fileFunctionDigest, fileFunctionSource, limitsFromEnv, normalizeConnectorRequest, resolveLimits, workerConfig } from '../../src/index.ts';
import { collectPage, decodeCursor, encodeCursor } from '../../src/pagination.ts';
import { parsePythonFunction } from '@datacube/runs';
import { isPortablePattern, maxPatternChars } from '../../src/pattern.ts';

const request = (): ConnectorRequest => ({
  name: 'Pedidos', adapter: 'file', classification: 'internal', dedupeKeys: ['pedido_id'], schemaDrift: 'new_version',
  file: {
    format: 'csv', separator: ';', decimalSeparator: ',', thousandsSeparator: '.', dateFormat: 'dd/mm/yyyy',
    columns: [
      { column: { name: 'pedido_id', type: 'string', nullable: false }, source: 'Número do Pedido', pattern: '^P-[0-9]{5}$' },
      { column: { name: 'valor', type: 'decimal', nullable: false, precision: 12, scale: 2 }, min: '0' },
      { column: { name: 'documento', type: 'string', nullable: true }, sensitive: true },
    ],
  },
});

const invalid = (field: string) => (error: unknown) => error instanceof Refusal && error.status === 400 && error.details.some(detail => detail.field === field);

test('the connector receives the patterns (UTF-8, comma, point, without thousand, ISO) and the worker configuration brings the same function keys', () => {
  const minimal = request();
  minimal.file = { format: 'csv', columns: minimal.file.columns };
  const normalized = normalizeConnectorRequest(minimal);
  assert.deepEqual([normalized.params.encoding, normalized.params.separator, normalized.params.decimalSeparator, normalized.params.thousandsSeparator, normalized.params.dateFormat, normalized.params.multilineFields], ['utf-8', ',', '.', '', 'yyyy-mm-dd', false]);
  const config = workerConfig(normalized.params, normalized.dedupeKeys, resolveLimits());
  assert.deepEqual(Object.keys(config).sort(), ['columns', 'dateFormat', 'decimalSeparator', 'dedupeKeys', 'encoding', 'format', 'limits', 'multilineFields', 'separator', 'thousandsSeparator']);
  // The output limit travels to the function: it refuses to validate the file that after converted would not fit in the load.
  assert.equal((config.limits as Record<string, unknown>).maxOutputBytes, resolveLimits().budget.outputBytes);
});

test('column pattern: only the subset that JavaScript and Python understands equal; the rest is refused in the connector creation', () => {
  for (const good of ['^P-[0-9]{5}$', '^\\d{3}\\.\\d{3}\\.\\d{3}-\\d{2}$', '[A-Z]{2}\\d+', '^(a|b)+$', '^[^@ ]+@[^@ ]+$', '(?:ab){1,3}', '^\\w+\\s?\\w*$']) assert.equal(isPortablePattern(good), true, good);
  assert.equal(isPortablePattern('\\Bpalavra\\B'), true, 'the anchor out of class remains portable');
  const bad = ['', '(', '[a-', '[\\B]', '(?<=a)b', '(?<nome>a)', '(?i)abc', '(?=a)b', '(a)\\1', '\\p{L}', '\\Z', '\\h', '[[:alpha:]]', '(a+)+', '(a*)*', '(\\d+){2,}', 'a'.repeat(maxPatternChars + 1), 'a\u0000b'];
  for (const pattern of bad) assert.equal(isPortablePattern(pattern), false, JSON.stringify(pattern));
  assert.equal(isPortablePattern('a'.repeat(maxPatternChars)), true, 'on the roof of size still worth');
});

test('relations between fields that the schema JSON does not express are refused with the field, never the value', () => {
  const edits: Array<[string, (value: ConnectorRequest) => void]> = [
    ['body.file.thousandsSeparator', value => { value.file.thousandsSeparator = ','; value.file.decimalSeparator = ','; }],
    ['body.file.separator', value => { value.file.separator = ','; value.file.decimalSeparator = ','; value.file.thousandsSeparator = '.'; }],
    ['body.file.columns', value => { value.file.columns!.push(value.file.columns![0]!); }],
    ['body.file.columns', value => { value.file.columns![1] = { ...value.file.columns![1]!, source: 'NÚMERO DO PEDIDO' }; }],
    ['body.dedupeKeys', value => { value.dedupeKeys = ['inexistente']; }],
    ['body.dedupeKeys', value => { value.dedupeKeys = ['documento']; }],
    ['body.dedupeKeys', value => { value.dedupeKeys = ['pedido_id', 'pedido_id']; }],
    ['body.file.columns.0.pattern', value => { value.file.columns![0] = { ...value.file.columns![0]!, pattern: '(' }; }],
    ['body.file.columns.0.pattern', value => { value.file.columns![0] = { ...value.file.columns![0]!, pattern: '(?<=P)-' }; }],
    ['body.file.columns.0.pattern', value => { value.file.columns![0] = { ...value.file.columns![0]!, pattern: '(a+)+$' }; }],
    ['body.file.columns.2.column.type', value => { value.file.columns![2] = { column: { name: 'g', type: 'geometry', nullable: true, crs: 'EPSG:4326' } }; }],
    ['body.file.columns.2.column.type', value => { value.file.columns![2] = { column: { name: 'b', type: 'binary', nullable: true } }; }],
    ['body.file.columns.2.column.type', value => { value.file.columns![2] = { column: { name: 'd', type: 'double', nullable: true } }; }],
    ['body.file.columns.0.min', value => { value.file.columns![0] = { ...value.file.columns![0]!, min: '1' }; }],
    ['body.file.columns.1.column.precision', value => { value.file.columns![1] = { column: { name: 'valor', type: 'decimal', nullable: false, precision: 30, scale: 2 } }; }],
    ['body.file.columns.1.column.timezone', value => { value.file.columns![1] = { column: { name: 'quando', type: 'timestamp', nullable: false, timezone: 'America/Sao_Paulo' } }; }],
  ];
  for (const [field, edit] of edits) {
    const value = request();
    edit(value);
    assert.throws(() => normalizeConnectorRequest(value), invalid(field), field);
  }
  // The binary is accepted in Parquet (does not come from text).
  const parquet = request();
  parquet.file = { format: 'parquet', columns: [{ column: { name: 'pedido_id', type: 'string', nullable: false } }, { column: { name: 'blob', type: 'binary', nullable: true } }] };
  assert.equal(normalizeConnectorRequest(parquet).params.columns.length, 2);
});

test('limits: standards fit the exit limits of execution and absurd values are refused', () => {
  const limits = resolveLimits();
  assert.deepEqual([limits.maxFileBytes, limits.maxRows, limits.maxLineChars, limits.quarantineSample], [16 * 1024 ** 2, 100_000, 65_536, 50]);
  assert.equal(limits.budget.outputBytes, 16 * 1024 ** 2, 'the standard output limit is the pool and service limit (and the worker tmpfs)');
  assert.equal(limits.maxFileBytes, limits.budget.outputBytes, 'file and output stop on the same limit of the worker; what does not fit after converted is refused in validation');
  for (const bad of [{ maxFileBytes: 0 }, { maxFileBytes: 17 * 1024 ** 2 }, { maxRows: 300_000 }, { quarantineSample: 201 }, { maxLineChars: 2_000_000 }, { budget: { timeoutSeconds: 0 } }, { budget: { outputBytes: 17 * 1024 ** 2 } }]) {
    assert.throws(() => resolveLimits(bad as never), RangeError);
  }
});

test('Schema version: evolve up the smallest number, new version rises the largest and zeros the smallest', () => {
  assert.equal(bumpSchemaVersion('1.0', 'minor'), '1.1');
  assert.equal(bumpSchemaVersion('1.9', 'minor'), '1.10');
  assert.equal(bumpSchemaVersion('1.3', 'major'), '2.0');
  assert.equal(bumpSchemaVersion('torto', 'major'), '2.0');
});

test('cursor: round trip, and anything out of shape is 400', () => {
  const position = { createdAt: new Date('2026-10-22T12:00:00.123Z'), id: 'imp-1' };
  assert.deepEqual(decodeCursor(encodeCursor(position)), position);
  for (const cursor of ['', 'não base64!', Buffer.from('{}').toString('base64url'), Buffer.from('["2026-13-01T00:00:00Z","x"]').toString('base64url'), Buffer.from('["2026-10-22T12:00:00.000Z","a b"]').toString('base64url'), 'a'.repeat(600)]) {
    assert.throws(() => decodeCursor(cursor), Refusal, cursor.slice(0, 20));
  }
});

test('page: skip what politics hides without counting, and there is only next page if there is left line', async () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ createdAt: new Date(Date.UTC(2026, 9, 22, 12, 0, 10 - index)), id: `r${index}` }));
  const fetch = async (after: { createdAt: Date; id: string } | null, size: number) => rows.filter(row => after === null || row.createdAt < after.createdAt).slice(0, size);
  const page = await collectPage(3, null, fetch, row => row, async row => Number(row.id.slice(1)) % 2 === 0);
  assert.deepEqual(page.accepted.map(row => row.id), ['r0', 'r2', 'r4']);
  assert.ok(page.next);
  const second = await collectPage(3, decodeCursor(page.next!), fetch, row => row, async row => Number(row.id.slice(1)) % 2 === 0);
  assert.deepEqual(second.accepted.map(row => row.id), ['r6', 'r8']);
  assert.equal(second.next, null);
  const none = await collectPage(3, null, fetch, row => row, async () => false);
  assert.deepEqual([none.accepted.length, none.next], [0, null]);
});

test('the built-in function is exactly connectors/file/ingest.py (npm run generate) and the definitions pass through the engine profile.', () => {
  const source = readFileSync(new URL('../../../../connectors/file/ingest.py', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(fileFunctionSource, source, 'rode npm run generate --workspace @datacube/ingestion');
  assert.equal(fileFunctionDigest, `sha256:${createHash('sha256').update(source, 'utf8').digest('hex')}`);
  const validate = parsePythonFunction(definitionBody({ entrypoint: 'validate' }));
  assert.deepEqual([validate?.entrypoint, validate?.outputs.length, validate?.secrets.length], ['validate', 0, 0]);
  const load = parsePythonFunction(definitionBody({ entrypoint: 'load', outputs: [{ dataset: 'ds-1', schema: { schemaVersion: '1.0', columns: [{ name: 'pedido_id', type: 'string', nullable: false }] } }] }));
  assert.deepEqual([load?.entrypoint, load?.outputs.map(output => output.dataset)], ['load', ['ds-1']]);
  assert.ok(source.length < 262_144, 'fits the code limit of a definition');
});

test('limits by environment: API and dispatcher read the same variables; value that is not positive integer is climbing error', () => {
  assert.deepEqual(limitsFromEnv({}), {});
  const limits = limitsFromEnv({ DATACUBE_INGEST_MAX_FILE_BYTES: '5242880', DATACUBE_INGEST_MAX_ROWS: '50000', DATACUBE_INGEST_QUARANTINE_SAMPLE: '100', DATACUBE_INGEST_OUTPUT_BYTES: '4000000', DATACUBE_INGEST_TIMEOUT_SECONDS: '120' });
  assert.deepEqual([limits.maxFileBytes, limits.maxRows, limits.quarantineSample, limits.budget?.outputBytes, limits.budget?.timeoutSeconds], [5_242_880, 50_000, 100, 4_000_000, 120]);
  assert.equal(resolveLimits(limits).budget.memoryBytes, resolveLimits().budget.memoryBytes, 'what was not requested stays in the pattern');
  for (const bad of ['0', '-1', '1.5', 'abc', '1e6', '99999999999999999']) assert.throws(() => limitsFromEnv({ DATACUBE_INGEST_MAX_ROWS: bad }), RangeError, bad);
  assert.throws(() => limitsFromEnv({ DATACUBE_INGEST_MAX_FILE_BYTES: String(17 * 1024 ** 2) }), RangeError, 'acima do teto do worker');
});

test('text, XML and Avro (DAT-248): separators, decimal, thousand and date stay in the patterns; only text chooses encoding', () => {
  for (const format of ['text', 'xml', 'avro'] as const) {
    const value = request();
    value.file = { format, columns: [{ column: { name: 'pedido_id', type: 'string', nullable: false }, source: '_id' }, { column: { name: 'valor', type: 'decimal', nullable: false, precision: 12, scale: 2 } }] };
    const normalized = normalizeConnectorRequest(value);
    assert.deepEqual([normalized.params.format, normalized.params.separator, normalized.params.decimalSeparator, normalized.params.dateFormat, normalized.params.encoding], [format, ',', '.', 'yyyy-mm-dd', 'utf-8'], format);
    for (const [field, edit] of [['separator', ';'], ['decimalSeparator', ','], ['thousandsSeparator', '.'], ['dateFormat', 'dd/mm/yyyy']] as const) {
      const bad = structuredClone(value);
      (bad.file as Record<string, unknown>)[field] = edit;
      assert.throws(() => normalizeConnectorRequest(bad), invalid('body.file'), `${format} ${field}`);
    }
    const latin = structuredClone(value);
    latin.file.encoding = 'iso-8859-1';
    if (format === 'text') assert.equal(normalizeConnectorRequest(latin).params.encoding, 'iso-8859-1');
    else assert.throws(() => normalizeConnectorRequest(latin), invalid('body.file'), `${format} encoding`);
    const sheet = structuredClone(value);
    sheet.file.sheet = 'Pedidos';
    assert.throws(() => normalizeConnectorRequest(sheet), invalid('body.file.sheet'), `${format} sheet`);
  }
});
