// Send in parts of Add data › Create table against a fake server that confers protocol: session in the IngestionUploadRequest contract, parts up to 512 KiB in
// order with If-Match, resumed after a refused part (409) and conclusion with Idempotency-Key. And the preview: large file only has the beginning read in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };

globalThis.window = {addEventListener() {}, dispatchEvent() {}};
const reply = (status, body, etag) => ({ok: status < 400, status, headers: new Headers(etag ? {etag} : {}), json: async () => body});
globalThis.fetch = async path => path === '/auth/state' ? reply(200, {authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)}) : reply(500, {});
await (await import('../src/real/auth.js')).initializeAuth();
const {ingestionApi, UPLOAD_LIMIT_BYTES, UPLOAD_CHUNK_BYTES, UPLOAD_LIMIT_TEXT, countRows} = await import('../src/services/ingestion-api.js');

/** Fake server of the /v1/ingestion-uploads routes: guard the parts and confer order, size and revision as the real service. */
function server({refuseOnce = -1} = {}) {
  const log = [], parts = [];
  let session = null, refused = false;
  globalThis.fetch = async (path, init = {}) => {
    const method = init.method ?? 'GET', headers = init.headers ?? {};
    log.push({method, path, ifMatch: headers['If-Match'], key: headers['Idempotency-Key'], type: headers['Content-Type']});
    if (method === 'POST' && path === '/v1/ingestion-uploads') {
      const body = JSON.parse(init.body);
      ok('IngestionUploadRequest', body);
      assert.ok(headers['Idempotency-Key'] && headers['X-Datacube-CSRF']);
      session = {ref: {tenantId: 't', workspaceId: 'w', kind: 'ingestion_upload', id: 'upl-1', version: '1'}, connector: {tenantId: 't', workspaceId: 'w', kind: 'connector', id: body.connector, version: '1'}, fileName: body.name, size: body.size, receivedBytes: 0, chunkBytes: UPLOAD_CHUNK_BYTES, maxBytes: UPLOAD_LIMIT_BYTES, state: 'open', ingestion: null, revision: 1, expiresAt: '2026-11-02T13:00:00.000Z', createdAt: '2026-11-02T12:00:00.000Z', sha256: body.sha256};
      return reply(201, session, '"1"');
    }
    const chunk = /^\/v1\/ingestion-uploads\/upl-1\/chunks\/(\d+)$/.exec(path);
    if (method === 'PUT' && chunk) {
      const offset = Number(chunk[1]), bytes = new Uint8Array(await init.body.arrayBuffer());
      assert.equal(headers['Content-Type'], 'application/octet-stream');
      assert.ok(bytes.length > 0 && bytes.length <= UPLOAD_CHUNK_BYTES, `part of ${bytes.length} bytes`);
      if (offset === refuseOnce && !refused) { refused = true; session.receivedBytes += bytes.length; session.revision += 1; parts.push(bytes); return reply(409, {code: 'revision_conflict'}); }
      if (headers['If-Match'] !== `"${session.revision}"`) return reply(409, {code: 'revision_conflict'});
      if (offset !== session.receivedBytes) return reply(409, {code: 'invalid_transition'});
      parts.push(bytes);
      session = {...session, receivedBytes: offset + bytes.length, revision: session.revision + 1};
      return reply(200, session, `"${session.revision}"`);
    }
    if (method === 'GET' && path === '/v1/ingestion-uploads/upl-1') return reply(200, session, `"${session.revision}"`);
    if (method === 'POST' && path === '/v1/ingestion-uploads/upl-1/complete') {
      assert.ok(headers['Idempotency-Key']);
      assert.equal(headers['If-Match'], `"${session.revision}"`);
      const whole = Buffer.concat(parts);
      assert.equal(whole.length, session.size);
      assert.equal(createHash('sha256').update(whole).digest('hex'), session.sha256);
      return reply(202, {ref: {id: 'imp-1'}, state: 'validating', size: whole.length}, '"1"');
    }
    return reply(404, {code: 'not_found'});
  };
  return {log, parts};
}
const connector = {ref: {id: 'conn-1'}};
const catalogCsv = rows => new File(['id;tombo;titulo\n' + Array.from({length: rows}, (_, i) => `${i + 1};FES-${String(i + 1).padStart(7, '0')};"Fotografia da usina ${i}"`).join('\n') + '\n'], 'acervo.csv');

test('the limit is the worker limit (16 MB) and the file goes in parts of 512 KiB', () => {
  assert.equal(UPLOAD_LIMIT_BYTES, 16 * 1024 * 1024);
  assert.equal(UPLOAD_CHUNK_BYTES, 512 * 1024);
  assert.equal(UPLOAD_LIMIT_TEXT, '16 MB');
});

test('a catalog of a few MB is sent in ordered parts of 512 KiB with If-Match and completed once', async () => {
  const fake = server(), file = catalogCsv(80_000), count = Math.ceil(file.size / UPLOAD_CHUNK_BYTES);
  assert.ok(count >= 6, String(file.size));
  const seen = [];
  const result = await ingestionApi.upload(connector, file, sent => seen.push(sent));
  assert.equal(result.value.state, 'validating');
  const puts = fake.log.filter(call => call.method === 'PUT');
  assert.deepEqual(puts.map(call => call.path.split('/').pop()), Array.from({length: count}, (_, i) => String(i * UPLOAD_CHUNK_BYTES)));
  assert.deepEqual(puts.map(call => call.ifMatch), Array.from({length: count}, (_, i) => `"${i + 1}"`));
  assert.equal(fake.log.filter(call => call.path.endsWith('/complete')).length, 1);
  assert.equal(seen.at(-1), file.size);
});

test('a refused part rereads the session and continues where the server stopped, without sending bytes twice', async () => {
  const fake = server({refuseOnce: UPLOAD_CHUNK_BYTES}), file = catalogCsv(40_000);
  await ingestionApi.upload(connector, file);
  assert.equal(Buffer.concat(fake.parts).length, file.size);
  assert.ok(fake.log.some(call => call.method === 'GET' && call.path === '/v1/ingestion-uploads/upl-1'));
});

test('files above the limit and empty files are refused before anything is sent', async () => {
  const fake = server();
  const big = {name: 'grande.csv', size: UPLOAD_LIMIT_BYTES + 1};
  await assert.rejects(ingestionApi.upload(connector, big), /up to 16 MB/);
  await assert.rejects(ingestionApi.upload(connector, new File([], 'vazio.csv')), /empty/);
  assert.equal(fake.log.length, 0);
});

// DAT-334: the server refuses above 100.000 lines; the screen counts before sending.
test('files above 100,000 rows are refused before anything is sent, with both numbers', async () => {
  const fake = server();
  const csv = {...connector, file: {format: 'csv'}};
  const rows = (count, line) => new File(['id;nota\n', line.repeat(count)], 'acervo.csv');
  await assert.rejects(ingestionApi.upload(csv, rows(100001, '1;a\n')), /100,001.*100,000/);
  assert.equal(fake.log.length, 0);
  assert.equal(await countRows(rows(100000, '1;a\n\n'), 'csv'), 100000);
  assert.equal(await countRows(new File(['\ufeff[\n{"a":1},\n{"a":2}\n]'], 'a.json'), 'json'), null);
  await ingestionApi.upload(csv, rows(100000, '1;a\n'));
  assert.equal(fake.log.at(-1).path, '/v1/ingestion-uploads/upl-1/complete');
});

test('the preview reads only the start of a large file, cut at the end of a line', async () => {
  const file = catalogCsv(120_000);
  assert.ok(file.size > 5 * 1024 * 1024, 'above the limit of 5 MB of the local reader');
  const preview = await ingestionApi.preview(file, {delimiter: ';', inferTypes: true});
  assert.deepEqual(preview.columns.map(column => [column.name, column.type]), [['id', 'integer'], ['tombo', 'string'], ['titulo', 'string']]);
  assert.equal(preview.rows.length, 50);
  assert.equal(preview.totalRows, 1000);
  const json = new File(['[' + Array.from({length: 40_000}, (_, i) => JSON.stringify({id: i, nome: `item ${i}`})).join(',\n') + ']'], 'itens.json');
  assert.ok(json.size > 1024 * 1024);
  const fromJson = await ingestionApi.preview(json, {});
  assert.deepEqual(fromJson.columns.map(column => column.name), ['id', 'nome']);
});

// Real .xlsx sheet (ZIP with deflate and OOXML parts), mounted here as Excel records: no external service.
async function workbook(sheets, {date1904 = false} = {}) {
  const {crc32, deflateRawSync} = await import('node:zlib');
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const shared = [], index = new Map(), letter = n => String.fromCharCode(65 + n);
  const cell = (ref, v) => v === null ? '' : typeof v === 'boolean' ? `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>` : typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>`
    : v.date !== undefined ? `<c r="${ref}" s="1"><v>${v.date}</v></c>` : v.raw !== undefined ? `<c r="${ref}"><v>${v.raw}</v></c>` : v.error ? `<c r="${ref}" t="e"><v>${v.error}</v></c>`
    : (index.has(v.text) || (index.set(v.text, shared.length), shared.push(v.text)), `<c r="${ref}" t="s"><v>${index.get(v.text)}</v></c>`);
  const parts = {'[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>', '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'};
  sheets.forEach((sheet, n) => { parts[`xl/worksheets/sheet${n + 1}.xml`] = `<?xml version="1.0"?><worksheet xmlns="${main}"><sheetData>${sheet.rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(letter(c) + (r + 1), typeof v === 'string' ? {text: v} : v)).join('')}</row>`).join('')}</sheetData></worksheet>`; });
  parts['xl/workbook.xml'] = `<workbook xmlns="${main}" xmlns:r="${rel}">${date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets>${sheets.map((s, n) => `<sheet name="${s.name}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`).join('')}</sheets></workbook>`;
  parts['xl/_rels/workbook.xml.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, n) => `<Relationship Id="rId${n + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${n + 1}.xml"/>`).join('')}</Relationships>`;
  parts['xl/sharedStrings.xml'] = `<sst xmlns="${main}">${shared.map(t => `<si><t>${t.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`;
  parts['xl/styles.xml'] = `<styleSheet xmlns="${main}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`;
  const locals = [], central = [];let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const raw = Buffer.from(text), packed = deflateRawSync(raw), path = Buffer.from(name), local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(path.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(crc32(raw), 16); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(path.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, path, packed); central.push(entry, path); offset += 30 + path.length + packed.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(parts).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return new File([Buffer.concat([...locals, dir, end])], 'acervo.xlsx');
}

test('Excel: the previous one reads the chosen tab (or the first one), with types like in CSV, and the connector takes the format and tab', async () => {
  const {readWorkbook, workbookNumber, workbookSerial, WorkbookError} = await import('../src/services/xlsx-preview.js');
  const file = await workbook([{name: 'Capa', rows: [['Relatório do acervo']]}, {name: 'Peças', rows: [
    ['tombo ', 'valor', 'entrada', 'emprestado', 'obs'],
    [101, 1234.5, {date: 46317}, true, 'vitrine, sala 2'],
    [102, {raw: '12.339999999999999'}, {date: 46318}, false, {error: '#N/A'}],
    [null, null, null, null, null],
    [103, 7, {date: 46319}, null, 'ok'],
  ]}]);
  const first = await readWorkbook(file);
  assert.deepEqual([first.sheets, first.sheet, first.csv], [['Capa', 'Peças'], 'Capa', 'Relatório do acervo\n']);
  const book = await readWorkbook(file, {sheet: 'Peças'});
  assert.equal(book.csv, 'tombo,valor,entrada,emprestado,obs\n101,1234.5,2026-10-22,true,"vitrine, sala 2"\n102,12.34,2026-10-23,false,\n103,7,2026-10-24,,ok\n');
  const preview = await ingestionApi.previewWorkbook(file, 'Peças', {inferTypes: true});
  assert.deepEqual(preview.columns.map(c => [c.name, c.type]), [['tombo', 'integer'], ['valor', 'decimal'], ['entrada', 'date'], ['emprestado', 'boolean'], ['obs', 'string']]);
  assert.equal(preview.columns[1].scale, 2);
  assert.deepEqual([preview.sheets, preview.sheet, preview.rows.length], [['Capa', 'Peças'], 'Peças', 3]);
  const spec = ingestionApi.connectorSpec({name: 'pecas', classification: 'internal', drift: 'reject', format: 'xlsx', delimiter: ';', decimal: ',', columns: preview.columns, catalog: 'workspace', schema: 'default', sheet: 'Peças'});
  assert.deepEqual([spec.file.format, spec.file.sheet, spec.file.separator, spec.file.decimalSeparator, spec.file.dateFormat], ['xlsx', 'Peças', ',', '.', 'yyyy-mm-dd']);
  ok('ConnectorRequest', spec);
  await assert.rejects(readWorkbook(file, {sheet: 'Não existe'}), WorkbookError);
  await assert.rejects(readWorkbook(new File(['a,b\n1,2\n'], 'falso.xlsx')), WorkbookError);
  assert.deepEqual([workbookNumber('1E-3'), workbookNumber('100'), workbookNumber('-0.5'), workbookSerial('61', false, 'date'), workbookSerial('60', false, 'date'), workbookSerial('0.75', false, 'time'), workbookSerial('44855', true, 'date')], ['0.001', '100', '-0.5', '1900-03-01', '60', '18:00:00', '2026-10-22']);
});

// DAT-248 (ING-04): the other formats of Create or modify table, the same as the reference. The text preview, XML and Avro exits from the beginning of the file,
// with the rules of the worker (connectors/file/ingest.py); the connector goes with the standard separators, which the server requires in these formats, and TSV tab.
test('text, XML and Avro: preview in the browser and connector in the contract; TSV leads to tabulation', async () => {
  const {FILE_FORMATS, OTHER_FORMATS, FILE_ACCEPT} = await import('../src/services/ingestion-api.js');
  const {readXmlFile, readAvroFile, snappyBlock, pythonFloat, FormatError} = await import('../src/services/file-formats-preview.js');
  const {deflateRawSync, crc32} = await import('node:zlib');
  assert.deepEqual(['csv', 'tsv', 'tab', 'json', 'jsonl', 'avro', 'parquet', 'txt', 'xml', 'xlsx', 'xlsm'].map(ext => FILE_FORMATS[ext]), ['csv', 'csv', 'csv', 'json', 'json', 'avro', 'parquet', 'text', 'xml', 'xlsx', 'xlsx']);
  assert.ok(FILE_ACCEPT.startsWith('.csv,.tsv,.tab,.json,.jsonl,.ndjson,.avro,.parquet,.txt,.xml,.xlsx,.xls,.xlsm,'));
  const spec = (format, columns, delimiter = ';', decimal = ',') => ingestionApi.connectorSpec({name: 'pedidos', classification: 'internal', drift: 'reject', format, delimiter, decimal, columns, catalog: 'workspace', schema: 'default'});
  // Text: Each non-empty line is a record of the value column.
  const text = await ingestionApi.previewFormat(new File(['primeira linha, com vírgula\n\n"segunda" linha;\r\n42\n'], 'notas.txt'), 'text', {inferTypes: true});
  assert.deepEqual([text.columns.map(c => [c.name, c.type]), text.rows.map(r => r.value)], [[['value', 'string']], ['primeira linha, com vírgula', '"segunda" linha;', '42']]);
  // XML: the root children with the label of the first; attribute turns _name; repeated or nested child stays out (the server quarantines the line).
  const xml = await ingestionApi.previewFormat(new File([`<?xml version='1.0'?><pedidos xmlns='urn:x'><!-- c --><pedido id='P-1'><valor>10.50</valor><data_pedido>2026-10-22</data_pedido><obs>ok &amp; <![CDATA[<b>]]></obs></pedido><pedido id='P-2'><valor>3</valor><data_pedido>2026-10-23</data_pedido></pedido><pedido id='P-3'><valor>1</valor><valor>2</valor></pedido><pedido id='P-4'><valor><x>1</x></valor></pedido><resumo>fora</resumo></pedidos>`], 'pedidos.xml'), 'xml', {inferTypes: true});
  // `_id` is not the column name of the contract: the column is called id and reads the _id header of the file (FileColumnRule.source).
  assert.deepEqual(xml.columns.map(c => [c.name, c.source, c.type]), [['id', '_id', 'string'], ['valor', 'valor', 'decimal'], ['data_pedido', 'data_pedido', 'date'], ['obs', 'obs', 'string']]);
  assert.deepEqual(xml.rows[0].id, 'P-1');
  assert.deepEqual([xml.rows.length, xml.rows[0].obs, xml.columns[1].scale], [2, 'ok & <b>', 2]);
  assert.deepEqual((await readXmlFile(new File(['<r><v>1</v><v>2</v></r>'], 'v.xml'))).csv, '_VALUE\n1\n2\n');
  await assert.rejects(readXmlFile(new File(["<!DOCTYPE r [<!ENTITY a 'x'>]><r><p>&a;</p></r>"], 'bomba.xml')), FormatError);
  await assert.rejects(readXmlFile(new File(['<r/>'], 'vazio.xml')), FormatError);
  // Avro: container mounted here (without external service), with logical types, optional union, enum, list and double; codecs null, deflate and snappy give lines.
  const zz = v => { let n = (BigInt(v) << 1n) ^ (BigInt(v) >> 63n); const out = []; while (n >= 0x80n) { out.push(Number(n & 0x7fn) | 0x80); n >>= 7n; } out.push(Number(n)); return Buffer.from(out); };
  const str = t => { const b = Buffer.from(t); return Buffer.concat([zz(b.length), b]); };
  const varint = n => { const out = []; while (n >= 0x80) { out.push(n & 0x7f | 0x80); n >>>= 7; } out.push(n); return Buffer.from(out); };
  const schema = {type: 'record', name: 'Pedido', fields: [{name: 'pedido_id', type: 'string'}, {name: 'valor', type: {type: 'bytes', logicalType: 'decimal', precision: 12, scale: 2}}, {name: 'data_pedido', type: {type: 'int', logicalType: 'date'}}, {name: 'criado', type: ['null', {type: 'long', logicalType: 'timestamp-millis'}]}, {name: 'status', type: {type: 'enum', name: 'Status', symbols: ['aberto', 'entregue']}}, {name: 'ativo', type: 'boolean'}, {name: 'itens', type: {type: 'array', items: 'string'}}, {name: 'nota', type: 'double'}]};
  const encode = ([p, cents, day, created, status, active, items, nota]) => { const u = Buffer.alloc(4); u.writeInt32BE(cents); const d = Buffer.alloc(8); d.writeDoubleLE(nota); return Buffer.concat([str(p), zz(4), u, zz(day), created === null ? zz(0) : Buffer.concat([zz(1), zz(created)]), zz(status), Buffer.from([active ? 1 : 0]), items.length ? Buffer.concat([zz(items.length), ...items.map(str), zz(0)]) : zz(0), d]); };
  const snappy = raw => { const parts = []; for (let i = 0; i < raw.length; i += 60) { const p = raw.subarray(i, i + 60); parts.push(Buffer.from([(p.length - 1) << 2]), p); } const c = Buffer.alloc(4); c.writeUInt32BE(crc32(raw)); return Buffer.concat([varint(raw.length), ...parts, c]); };
  const avro = (codec, rows) => { const sync = Buffer.alloc(16, 83), meta = [['avro.schema', Buffer.from(JSON.stringify(schema))], ['avro.codec', Buffer.from(codec)]]; const head = Buffer.concat([Buffer.from('Obj\x01', 'latin1'), zz(2), ...meta.flatMap(([k, v]) => [str(k), zz(v.length), v]), zz(0), sync]); const raw = Buffer.concat(rows.map(encode)); const body = codec === 'deflate' ? deflateRawSync(raw) : codec === 'snappy' ? snappy(raw) : raw; return new File([Buffer.concat([head, zz(rows.length), zz(body.length), body, sync])], 'pedidos.avro'); };
  const rows = [['P-1', 1050, 20748, 1793577600000, 0, true, ['a', 'b'], 1.0], ['P-2', -300, 20749, null, 1, false, [], 0.25]];
  for (const codec of ['null', 'deflate', 'snappy']) {
    const table = await readAvroFile(avro(codec, rows));
    assert.equal(table.csv, 'pedido_id,valor,data_pedido,criado,status,ativo,itens,nota\nP-1,10.50,2026-10-22,2026-11-02T00:00:00.000000Z,aberto,true,"[""a"",""b""]",1.0\nP-2,-3.00,2026-10-23,,entregue,false,[],0.25\n', codec);
  }
  const fromAvro = await ingestionApi.previewFormat(avro('deflate', rows), 'avro', {inferTypes: true});
  assert.deepEqual(fromAvro.columns.map(c => [c.name, c.type]), [['pedido_id', 'string'], ['valor', 'decimal'], ['data_pedido', 'date'], ['criado', 'string'], ['status', 'string'], ['ativo', 'boolean'], ['itens', 'string'], ['nota', 'decimal']]);
  // bzip2 and xz: the browser does not open the block; columns and types come from the scheme.
  const fromXz = await ingestionApi.previewFormat(avro('xz', []), 'avro', {inferTypes: true});
  assert.deepEqual(fromXz.columns.map(c => [c.name, c.type, c.scale]), [['pedido_id', 'string', undefined], ['valor', 'decimal', 2], ['data_pedido', 'date', undefined], ['criado', 'string', undefined], ['status', 'string', undefined], ['ativo', 'boolean', undefined], ['itens', 'string', undefined], ['nota', 'string', undefined]]);
  // zstandard (DAT-265): the browser does not open the block (such as bzip2 and xz); the sandbox decompresses on the server. Unknown codec remains refused.
  const fromZstd = await readAvroFile(avro('zstandard', rows));
  assert.deepEqual([fromZstd.rows, fromZstd.columns.map(c => c.type)], [0, ['string', 'decimal', 'date', 'string', 'string', 'boolean', 'string', 'string']]);
  await assert.rejects(readAvroFile(avro('lz4', rows)), FormatError);
  await assert.rejects(readAvroFile(new File([Buffer.from('Obj\x02', 'latin1')], 'ruim.avro')), FormatError);
  // Snappy with back copy that overlaps; copy before the beginning is refusal.
  assert.equal(new TextDecoder().decode(snappyBlock(new Uint8Array([12, 2 << 2, 97, 98, 99, (5 << 2) | 1, 3, 0, 0, 0, 0]), 100)), 'abcabcabcabc');
  assert.throws(() => snappyBlock(new Uint8Array([12, (5 << 2) | 1, 3, 0, 0, 0, 0]), 100), FormatError);
  assert.deepEqual([1.0, 0.001, 1e-5, 1.5e16, 10.5, -2.25, 0.1].map(pythonFloat), ['1.0', '0.001', '1e-05', '1.5e+16', '10.5', '-2.25', '0.1']);
  // Connector: text, XML and Avro with the default separators (server refuses others); TSV with tab; CSV with what the person chose.
  for (const [format, columns] of [['text', text.columns], ['xml', xml.columns], ['avro', fromAvro.columns]]) {
    assert.ok(OTHER_FORMATS.has(format));
    const body = spec(format, columns);
    assert.deepEqual([body.file.format, body.file.separator, body.file.decimalSeparator, body.file.thousandsSeparator, body.file.dateFormat, body.file.encoding], [format, ',', '.', '', 'yyyy-mm-dd', 'utf-8'], format);
    ok('ConnectorRequest', body);
  }
  assert.deepEqual(spec('xml', xml.columns).file.columns.slice(0, 2).map(rule => [rule.column.name, rule.source]), [['id', '_id'], ['valor', undefined]]);
  // Column renamed in the preview continues reading the file header.
  const renamed = spec('csv', [{name: 'codigo', source: 'id', type: 'integer'}], ',', '.');
  assert.deepEqual(renamed.file.columns[0], {column: {name: 'codigo', type: 'integer', nullable: true}, source: 'id'});
  ok('ConnectorRequest', renamed);
  const spaced = await ingestionApi.preview(new File(['Data do pedido,valor\n2026-10-22,1\n'], 'a.csv'), {delimiter: ','});
  assert.deepEqual(spaced.columns.map(c => [c.name, c.source]), [['Data_do_pedido', 'Data do pedido'], ['valor', 'valor']]);
  assert.deepEqual(spaced.rows[0], {Data_do_pedido: '2026-10-22', valor: '1'});
  const tsv = spec('csv', [{name: 'id', type: 'integer'}], '\t', '.');
  assert.deepEqual([tsv.file.format, tsv.file.separator], ['csv', '\t']);
  ok('ConnectorRequest', tsv);
  assert.deepEqual([spec('csv', [{name: 'id', type: 'integer'}]).file.separator, spec('csv', [{name: 'id', type: 'integer'}]).file.decimalSeparator], [';', ',']);
});

// Data Ingestion screen (DAT-248): Source search (ING-01), Send feedback (ING-02), Volume card (ING-03) and on-screen formats (ING-04).
test('Data Ingestion: Search for fonts, feedback, upload to volume and formats work on screen', async () => {
  const {spawnSync} = await import('node:child_process');
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./ingestion-sources-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 90000});
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /ingestion-sources-probe: ok/);
});
