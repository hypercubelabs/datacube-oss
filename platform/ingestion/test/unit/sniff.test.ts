// The file type comes from the signature of the content, never from the extension.
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesFormat, sniffFile } from '../../src/index.ts';
import { xlsx, zip } from '../support/xlsx.ts';

const bytes = (...values: number[]): Buffer => Buffer.from(values);
const text = (value: string): Buffer => Buffer.from(value, 'utf8');

test('True CSV is text, with or without BOM, in UTF-8 or Latin-1, with any extension (the extension does not even enter)', () => {
  assert.deepEqual(sniffFile(text('pedido_id;valor\nP-1;10,5\n')), { kind: 'text' });
  assert.deepEqual(sniffFile(Buffer.concat([bytes(0xef, 0xbb, 0xbf), text('a,b\n1,2\n')])), { kind: 'text' });
  assert.deepEqual(sniffFile(Buffer.from('nome;valor\nAção;1\n', 'latin1')), { kind: 'text' });
  assert.deepEqual(sniffFile(text('a\tb\r\n1\t2\r\n')), { kind: 'text' });
});

test('header starting with known signature letters (MZ, ORC, BZh) remains CSV', () => {
  for (const header of ['MZ;valor\n1;2\n', 'ORCAMENTO;valor\n1;2\n', 'BZh;x\n1;2\n']) assert.deepEqual(sniffFile(text(header)), { kind: 'text' }, header);
});

test('Parquet: starts and ends with PAR1; cut or only with the beginning is not Parquet', () => {
  const body = Buffer.concat([text('PAR1'), Buffer.alloc(40, 7), text('PAR1')]);
  assert.deepEqual(sniffFile(body), { kind: 'parquet' });
  assert.equal(sniffFile(body.subarray(0, 30)).kind, 'binary');
  assert.equal(sniffFile(text('PAR1,valor\n1,2\n')).kind, 'binary', 'text that only starts with PAR1 without finishing with PAR1');
});

test('binary content with CSV name is refused: containers, images, executables, NUL and much control', () => {
  const cases: Array<[string, Buffer]> = [
    ['zip', bytes(0x50, 0x4b, 0x03, 0x04, 0, 0, 0)], ['gzip', bytes(0x1f, 0x8b, 8, 0)], ['pdf', text('%PDF-1.7\n')], ['png', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a)],
    ['jpeg', bytes(0xff, 0xd8, 0xff, 0xe0)], ['elf', bytes(0x7f, 0x45, 0x4c, 0x46, 2, 1, 1)], ['utf16', bytes(0xff, 0xfe, 0x61, 0x00)], ['sqlite', text('SQLite format 3\0')],
    ['nul', Buffer.concat([text('a,b\n1,'), bytes(0), text('2\n')])], ['ruído', Buffer.from(Array.from({ length: 500 }, (_, index) => (index * 37) % 31))],
  ];
  for (const [label, content] of cases) {
    const sniffed = sniffFile(content);
    assert.equal(sniffed.kind, 'binary', label);
    assert.equal(matchesFormat(sniffed, 'csv'), false, label);
    assert.equal(matchesFormat(sniffed, 'parquet'), false, label);
  }
});

test('empty file is empty, and the format of the connector has to match with the contents', () => {
  assert.deepEqual(sniffFile(Buffer.alloc(0)), { kind: 'empty' });
  const csv = sniffFile(text('a,b\n1,2\n'));
  const parquet = sniffFile(Buffer.concat([text('PAR1'), Buffer.alloc(20, 3), text('PAR1')]));
  assert.deepEqual([matchesFormat(csv, 'csv'), matchesFormat(csv, 'parquet'), matchesFormat(parquet, 'parquet'), matchesFormat(parquet, 'csv')], [true, false, true, false]);
});

test('.xlsx spreadsheet for real is Excel; another ZIP, ZIP cut and text are not', () => {
  const book = xlsx([{ name: 'Pedidos', rows: [['pedido_id', 'valor'], ['P-1', 10.5]] }]);
  assert.deepEqual(sniffFile(book), { kind: 'xlsx' });
  assert.equal(matchesFormat(sniffFile(book), 'xlsx'), true);
  assert.equal(matchesFormat(sniffFile(book), 'csv'), false);
  assert.equal(matchesFormat(sniffFile(text('a,b\n1,2\n')), 'xlsx'), false);
  assert.equal(sniffFile(zip({ 'leiame.txt': 'olá' })).kind, 'binary', 'ZIP without working directory remains refused');
  assert.equal(sniffFile(book.subarray(0, book.length - 30)).kind, 'binary', 'ZIP without the entire central directory');
  const docx = zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w/>' });
  assert.equal(matchesFormat(sniffFile(docx), 'xlsx'), false, 'Word document is not spreadsheet');
});

test('Avro (DAT-248): container "Obj" 0x01 is Avro; cut before the sync mark is binary; text and XML continue text', () => {
  const avro = Buffer.concat([bytes(0x4f, 0x62, 0x6a, 0x01), bytes(0), Buffer.alloc(16, 83)]);
  assert.deepEqual(sniffFile(avro), { kind: 'avro' });
  assert.equal(sniffFile(avro.subarray(0, 10)).kind, 'binary');
  assert.deepEqual([matchesFormat(sniffFile(avro), 'avro'), matchesFormat(sniffFile(avro), 'csv'), matchesFormat(sniffFile(text('Obj,valor\n1,2\n')), 'avro')], [true, false, false]);
  const xml = sniffFile(text("<?xml version='1.0'?><pedidos><pedido id='P-1'/></pedidos>"));
  assert.deepEqual([matchesFormat(xml, 'xml'), matchesFormat(xml, 'text'), matchesFormat(xml, 'avro'), matchesFormat(xml, 'parquet')], [true, true, false, false]);
});
