// Parquet minimum reader that worker.py writes (dcparquet.py: a group of lines, v1 PLAIN pages with GZIP; here only one page per column), only for doubles of tests:
// the fake `stage` records the file lines for the fake `scan` to return them. Nothing here is production code (in production, the adapter PyArrow is the reader).
import { gunzipSync } from 'node:zlib';
import type { TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';

function varint(buf: Buffer, at: number): [bigint, number] {
  let result = 0n, shift = 0n, pos = at;
  for (;;) {
    const byte = buf[pos++]!;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result, pos];
    shift += 7n;
  }
}
const unzig = (n: bigint): bigint => (n >> 1n) ^ -(n & 1n);

/** Compact Thrift Struct with whole fields and nested structures (what the page header uses). */
function struct(buf: Buffer, at: number): { fields: Record<number, bigint | object>; end: number } {
  const fields: Record<number, bigint | object> = {};
  let pos = at, last = 0;
  for (;;) {
    const head = buf[pos++]!;
    if (head === 0) return { fields, end: pos };
    const type = head & 0x0f;
    const id = last + (head >> 4);
    last = id;
    if (type === 5 || type === 6) { const [v, next] = varint(buf, pos); fields[id] = unzig(v); pos = next; }
    else if (type === 12) { const inner = struct(buf, pos); fields[id] = inner.fields; pos = inner.end; }
    else throw new Error('tipo thrift não suportado: ' + type);
  }
}

export function decodeParquet(bytes: Buffer, columns: Array<{ name: string; type: string; nullable: boolean }>): TypedValue[][] {
  let rowCount = -1;
  if (bytes.subarray(0, 4).toString('latin1') !== 'PAR1') throw new Error('It\'s not Parquet.');
  let pos = 4;
  const cols: TypedValue[][] = [];
  for (const column of columns) {
    const header = struct(bytes, pos);
    const size = Number(header.fields[3]);
    if (rowCount < 0) rowCount = Number((header.fields[5] as Record<number, bigint>)[1]);
    const page = gunzipSync(bytes.subarray(header.end, header.end + size));
    pos = header.end + size;
    let p = 0;
    let defined: boolean[] = Array(rowCount).fill(true);
    if (column.nullable) {
      const len = page.readUInt32LE(0);
      defined = [];
      let q = 4;
      while (q < 4 + len) { const [run, next] = varint(page, q); const n = Number(run >> 1n); const value = page[next]! === 1; q = next + 1; for (let i = 0; i < n; i++) defined.push(value); }
      p = 4 + len;
    }
    const cells: TypedValue[] = [];
    let bit = 0;
    for (const present of defined) {
      if (!present) { cells.push({ type: 'null' } as TypedValue); continue; }
      if (column.type === 'integer') { cells.push({ type: 'integer', value: page.readBigInt64LE(p).toString() } as TypedValue); p += 8; }
      else if (column.type === 'string') { const n = page.readUInt32LE(p); cells.push({ type: 'string', value: page.subarray(p + 4, p + 4 + n).toString('utf8') } as TypedValue); p += 4 + n; }
      else if (column.type === 'binary') { const n = page.readUInt32LE(p); cells.push({ type: 'binary', value: page.subarray(p + 4, p + 4 + n).toString('base64') } as TypedValue); p += 4 + n; }
      else if (column.type === 'boolean') { cells.push({ type: 'boolean', value: ((page[p + (bit >> 3)]! >> (bit & 7)) & 1) === 1 } as TypedValue); bit++; }
      else throw new Error('tipo não suportado: ' + column.type);
    }
    cols.push(cells);
  }
  return Array.from({ length: rowCount }, (_, r) => cols.map(c => c[r]!));
}

/** The `rows` of the adapter (NDJSON: columns, then a compact line per record) for the doubles of the tests, from the declared columns. */
export async function parquetNdjson(bytes: Buffer, limits: { maxRows: number; maxBytes: number }, hint: { columns: Array<{ name: string; type: string; nullable: boolean }> }): Promise<Buffer> {
  const rows = decodeParquet(bytes, hint.columns);
  if (rows.length > limits.maxRows) throw Object.assign(new Error('grande demais'), { name: 'FileRefused', reason: 'too_large' });
  const compact = (cell: TypedValue): unknown => (cell.type === 'null' ? null : (cell as { value: unknown }).value);
  return Buffer.from([JSON.stringify({ columns: hint.columns }), ...rows.map(row => JSON.stringify(row.map(compact)))].join('\n') + '\n');
}
