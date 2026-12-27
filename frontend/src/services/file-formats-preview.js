// Text preview, XML and Avro in the browser (DAT-248, ING-04): the beginning of the file turns CSV text only to propose names and types of columns,
// such as Excel's preview. The server (connectors/file/ingest.py, in the sandbox) validates and loads, with the same reading rules:
//   text -> each non-empty line is a record of column `value`;
//   XML -> the children of the root with the label of the first are the records; attribute turns `_nome`, simple son turns column, text without children `_VALUE`;
//            repeated child, with attribute or children refuses the line (here it is only outside the previous); DOCTYPE/ENTITY refuses the file;
//   Avro -> container Obj 1 with registration scheme; each field turns column, with the same working cell text (date AAAA-MM-DD, date and time)
//            in UTC, decimal with point, nested as text JSON). Codec null, deflate and snappy give lines; bzip2 and xz, only the columns of the scheme.
// Nothing comes out of the navigator here.
export class FormatError extends Error {}
const unreadable = () => new FormatError('unreadable');
const HEAD_BYTES = 1048576;
const csvCell = value => { const text = String(value ?? '').replace(/[\r\n]+/g, ' '); return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
const csvOf = (header, rows) => [header, ...rows].map(row => row.map(csvCell).join(',')).join('\n') + '\n';
async function head(file) {
  const bytes = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  return {bytes, cut: file.size > bytes.length};
}

// Text --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
export async function readTextFile(file, {maxRows = 1000} = {}) {
  const {bytes, cut} = await head(file), lines = new TextDecoder().decode(bytes).replace(/^﻿/, '').split('\n');
  if (cut) lines.pop();
  const rows = lines.map(line => line.endsWith('\r') ? line.slice(0, -1) : line).filter(line => line.trim() !== '').slice(0, maxRows).map(line => [line]);
  if (!rows.length) throw unreadable();
  return {csv: csvOf(['value'], rows), rows: rows.length};
}

// XML -----------------------------------------------------------------------------------------------------------------------------------------
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
const unescapeXml = text => text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name) => {
  if (name[0] !== '#') { if (!(name in ENTITIES)) throw unreadable(); return ENTITIES[name]; }
  const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  if (!(code > 0 && code <= 0x10ffff)) throw unreadable();
  return String.fromCodePoint(code);
});
const local = name => name.slice(name.indexOf(':') + 1);
// End of label that starts in `at`, skipping the `>` inside quotes; -1 when the read piece ends before it.
function tagEnd(text, at) {
  let quote = '';
  for (let i = at + 1; i < text.length; i++) { const c = text[i]; if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c; else if (c === '>') return i; }
  return -1;
}
function attributes(text) {
  const out = [], pattern = /([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = pattern.exec(text))) if (!/^xmlns(:|$)/.test(m[1])) out.push([local(m[1]), unescapeXml(m[3] ?? m[4])]);
  return out;
}
export async function readXmlFile(file, {maxRows = 1000} = {}) {
  const {bytes} = await head(file), text = new TextDecoder().decode(bytes).replace(/^﻿/, '');
  const header = [], seen = new Set(), rows = [];
  // Stack only to the field: 0 out of the root, 1 inside the root, 2 inside a record, 3 within a field (more deep marks the field as nested).
  let depth = 0, rowTag = null, row = null, field = null, i = 0, rootSeen = false;
  const text1 = chunk => { if (field) field.text += chunk; else if (row && depth === 2) row.text += chunk; };
  while (i < text.length && rows.length < maxRows) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i) text1(unescapeXml(text.slice(i, lt)));
    if (text.startsWith('<!--', lt)) { const end = text.indexOf('-->', lt + 4); if (end < 0) break; i = end + 3; continue; }
    if (text.startsWith('<![CDATA[', lt)) { const end = text.indexOf(']]>', lt + 9); if (end < 0) break; text1(text.slice(lt + 9, end)); i = end + 3; continue; }
    if (text.startsWith('<?', lt)) { const end = text.indexOf('?>', lt + 2); if (end < 0) break; i = end + 2; continue; }
    if (text.startsWith('<!', lt)) throw unreadable();
    const end = tagEnd(text, lt);
    if (end < 0) break;
    const body = text.slice(lt + 1, end);
    i = end + 1;
    if (body[0] === '/') {
      if (depth === 3) {
        if (field.nested > 0) { field.nested--; continue; }
        const name = field.name;
        if (row.cells.has(name) || field.bad) row.bad = true; else row.cells.set(name, field.text.trim());
        row.fields++; field = null; depth = 2; continue;
      }
      if (depth === 2) {
        if (!row.fields && row.text.trim()) row.cells.set('_VALUE', row.text.trim());
        if (row.tag === rowTag && !row.bad) { for (const name of row.cells.keys()) if (!seen.has(name)) { seen.add(name); header.push(name); } rows.push(row.cells); }
        row = null; depth = 1; continue;
      }
      depth = 0; continue;
    }
    const self = body.endsWith('/'), match = /^([^\s/]+)([\s\S]*)$/.exec(self ? body.slice(0, -1) : body);
    if (!match) throw unreadable();
    const name = local(match[1]), attrs = attributes(match[2]);
    if (depth === 0) { if (rootSeen) break; rootSeen = true; if (!self) depth = 1; continue; }
    if (depth === 1) {
      rowTag ??= name;
      row = {tag: name, cells: new Map(attrs.map(([key, value]) => ['_' + key, value])), text: '', fields: 0, bad: false};
      if (self) { if (row.tag === rowTag) { for (const key of row.cells.keys()) if (!seen.has(key)) { seen.add(key); header.push(key); } rows.push(row.cells); } row = null; } else depth = 2;
      continue;
    }
    if (depth === 2) {
      if (self) { if (row.cells.has(name) || attrs.length) row.bad = true; else row.cells.set(name, ''); row.fields++; continue; }
      field = {name, text: '', nested: 0, bad: attrs.length > 0}; depth = 3; continue;
    }
    // Within a field: child is nested (the line is refused by the server).
    field.bad = true;
    if (!self) field.nested++;
  }
  if (!header.length) throw unreadable();
  return {csv: csvOf(header, rows.map(cells => header.map(name => cells.get(name) ?? ''))), rows: rows.length};
}

// Avro ------------------------------------------------------------------------------------------------------------------------------------------------------------------------
const AVRO_PRIMITIVES = new Set(['null', 'boolean', 'int', 'long', 'float', 'double', 'bytes', 'string']);
class AvroBytes {
  constructor(bytes) { this.bytes = bytes; this.pos = 0; }
  take(size) { if (!Number.isSafeInteger(size) || size < 0 || this.pos + size > this.bytes.length) throw unreadable(); const out = this.bytes.subarray(this.pos, this.pos + size); this.pos += size; return out; }
  long() {
    let value = 0n, shift = 0n, byte;
    do { if (shift > 63n) throw unreadable(); byte = this.take(1)[0]; value |= BigInt(byte & 0x7f) << shift; shift += 7n; } while (byte & 0x80);
    const n = (value >> 1n) ^ -(value & 1n);
    return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
  }
  size() { const n = this.long(); if (typeof n !== 'number') throw unreadable(); return n; }
}
function avroSchema(schema, names, depth = 0) {
  if (depth > 32) throw unreadable();
  if (typeof schema === 'string') { if (AVRO_PRIMITIVES.has(schema)) return {type: schema}; if (names.has(schema)) return names.get(schema); throw unreadable(); }
  if (Array.isArray(schema)) return {type: 'union', branches: schema.map(branch => avroSchema(branch, names, depth + 1))};
  if (!schema || typeof schema !== 'object') throw unreadable();
  const kind = schema.type;
  if (['record', 'error', 'enum', 'fixed'].includes(kind)) {
    if (typeof schema.name !== 'string') throw unreadable();
    const resolved = {...schema};
    names.set(schema.name, resolved);
    if (kind === 'record' || kind === 'error') { if (!Array.isArray(schema.fields)) throw unreadable(); resolved.fields = schema.fields.filter(f => f && typeof f.name === 'string').map(f => [f.name, avroSchema(f.type, names, depth + 1)]); }
    if (kind === 'fixed' && !(Number.isInteger(schema.size) && schema.size >= 0 && schema.size <= 1 << 20)) throw unreadable();
    return resolved;
  }
  if (kind === 'array') return {type: 'array', items: avroSchema(schema.items, names, depth + 1)};
  if (kind === 'map') return {type: 'map', values: avroSchema(schema.values, names, depth + 1)};
  if (AVRO_PRIMITIVES.has(kind) || names.has(kind) || (kind && typeof kind === 'object')) {
    const resolved = {...avroSchema(kind, names, depth + 1)};
    for (const extra of ['logicalType', 'precision', 'scale']) if (extra in schema) resolved[extra] = schema[extra];
    return resolved;
  }
  throw unreadable();
}
function avroRead(reader, schema, depth = 0) {
  if (depth > 64) throw unreadable();
  switch (schema.type) {
    case 'null': return null;
    case 'boolean': return reader.take(1)[0] !== 0;
    case 'int': case 'long': return reader.long();
    case 'float': { const b = reader.take(4); return new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true); }
    case 'double': { const b = reader.take(8); return new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, true); }
    case 'bytes': return reader.take(reader.size()).slice();
    case 'string': try { return new TextDecoder('utf-8', {fatal: true}).decode(reader.take(reader.size())); } catch { throw unreadable(); }
    case 'fixed': return reader.take(schema.size).slice();
    case 'enum': { const symbols = schema.symbols || [], index = reader.size(); if (!(index >= 0 && index < symbols.length)) throw unreadable(); return symbols[index]; }
    case 'union': { const index = reader.size(); if (!(index >= 0 && index < schema.branches.length)) throw unreadable(); return avroRead(reader, schema.branches[index], depth + 1); }
    case 'record': case 'error': return Object.fromEntries(schema.fields.map(([name, field]) => [name, avroRead(reader, field, depth + 1)]));
    case 'array': case 'map': {
      const items = schema.type === 'array' ? [] : Object.create(null);
      for (;;) {
        let count = reader.size();
        if (count === 0) return items;
        if (count < 0) { count = -count; reader.long(); }
        for (let n = 0; n < count; n++) {
          if (schema.type === 'array') items.push(avroRead(reader, schema.items, depth + 1));
          else { const key = new TextDecoder().decode(reader.take(reader.size())); items[key] = avroRead(reader, schema.values, depth + 1); }
        }
      }
    }
    default: throw unreadable();
  }
}
const base64 = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
// The text that Python `repr` gives to a float (the worker writes like this): 1.0, 0.001, 1e-05, 1.5e+16.
export function pythonFloat(value) {
  if (!Number.isFinite(value)) throw new RangeError('não finito');
  if (value === 0) return Object.is(value, -0) ? '-0.0' : '0.0';
  const [mantissa, e] = value.toExponential().split('e'), exp = Number(e), sign = value < 0 ? '-' : '', digits = mantissa.replace(/[-.]/g, '');
  if (exp < -4 || exp >= 16) return `${mantissa}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
  if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`;
  const whole = digits.padEnd(exp + 1, '0');
  return `${sign}${whole.slice(0, exp + 1)}.${whole.slice(exp + 1) || '0'}`;
}
const plainCell = value => typeof value === 'number' && !Number.isInteger(value) ? pythonFloat(value) : value instanceof Uint8Array ? base64(value) : String(value);
const jsonText = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? Number(v) : v instanceof Uint8Array ? base64(v) : typeof v === 'number' && !Number.isFinite(v) ? (() => { throw new RangeError('não finito'); })() : v);
function avroCell(schema, value) {
  if (schema.type === 'union') {
    if (value === null) return '';
    const branches = schema.branches.filter(b => b.type !== 'null');
    return branches.length === 1 ? avroCell(branches[0], value) : plainCell(value);
  }
  if (value === null) return '';
  if (['array', 'map', 'record', 'error'].includes(schema.type)) return jsonText(value);
  const logical = schema.logicalType;
  if (logical === 'date' && typeof value === 'number') return new Date(value * 86400000).toISOString().slice(0, 10);
  if ((logical === 'timestamp-millis' || logical === 'timestamp-micros') && typeof value === 'number') {
    const micros = BigInt(value) * (logical === 'timestamp-millis' ? 1000n : 1n), seconds = micros / 1000000n - (micros % 1000000n < 0n ? 1n : 0n), fraction = micros - seconds * 1000000n;
    return new Date(Number(seconds) * 1000).toISOString().slice(0, 19) + '.' + String(fraction).padStart(6, '0') + 'Z';
  }
  if (logical === 'decimal' && value instanceof Uint8Array && Number.isInteger(schema.scale ?? 0)) {
    let n = 0n;
    for (const b of value) n = n << 8n | BigInt(b);
    if (value.length && value[0] & 0x80) n -= 1n << BigInt(value.length * 8);
    const scale = schema.scale ?? 0, digits = (n < 0n ? -n : n).toString().padStart(scale + 1, '0');
    return (n < 0n ? '-' : '') + (scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits);
  }
  if (typeof value === 'number' && (schema.type === 'float' || schema.type === 'double')) return pythonFloat(value);
  return plainCell(value);
}
// Snappy (Avro's codec "snappy"): Snappy's raw block followed by CRC32 big-endian of the decompressed bytes (checked on the server).
export function snappyBlock(block, limit) {
  const data = block.subarray(0, block.length - 4);
  if (block.length < 4) throw unreadable();
  let pos = 0, size = 0, shift = 0, byte;
  do { if (pos >= data.length || shift > 28) throw unreadable(); byte = data[pos++]; size += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80);
  if (size > limit) throw unreadable();
  const out = new Uint8Array(size);
  let at = 0;
  while (pos < data.length) {
    const tag = data[pos++], kind = tag & 3;
    if (kind === 0) {
      let length = tag >> 2;
      if (length >= 60) { const extra = length - 59; if (pos + extra > data.length) throw unreadable(); length = 0; for (let k = 0; k < extra; k++) length += data[pos + k] * 2 ** (8 * k); pos += extra; }
      length += 1;
      if (pos + length > data.length || at + length > size) throw unreadable();
      out.set(data.subarray(pos, pos + length), at); pos += length; at += length;
    } else {
      let length, offset;
      if (kind === 1) { length = ((tag >> 2) & 7) + 4; offset = ((tag >> 5) << 8) | data[pos]; pos += 1; }
      else { const width = kind === 2 ? 2 : 4; length = (tag >> 2) + 1; offset = 0; for (let k = 0; k < width; k++) offset += data[pos + k] * 2 ** (8 * k); pos += width; }
      if (pos > data.length || !(offset > 0 && offset <= at) || at + length > size) throw unreadable();
      for (let k = 0; k < length; k++, at++) out[at] = out[at - offset];
    }
  }
  if (at !== size) throw unreadable();
  return out;
}
async function inflateRaw(bytes) {
  try { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); } catch { throw unreadable(); }
}
// Column type from the schema, for when codec does not give lines in the browser (bzip2, xz, zstandard).
function schemaType(schema) {
  if (schema.type === 'union') { const branches = schema.branches.filter(b => b.type !== 'null'); return branches.length === 1 ? schemaType(branches[0]) : {type: 'string'}; }
  if (schema.logicalType === 'date') return {type: 'date'};
  if (schema.logicalType === 'decimal' && Number.isInteger(schema.precision)) return {type: 'decimal', precision: Math.min(schema.precision, 38), scale: schema.scale ?? 0};
  if (schema.type === 'boolean') return {type: 'boolean'};
  if ((schema.type === 'int' || schema.type === 'long') && !schema.logicalType) return {type: 'integer'};
  return {type: 'string'};
}
// Avro cut short (the Object storage source reads only the start of the file): the header and the blocks that came whole. An incomplete header is
// left as it is, so readAvroFile reports it.
export function avroHead(bytes) {
  const reader = new AvroBytes(bytes);
  try { reader.take(4); avroRead(reader, {type: 'map', values: {type: 'bytes'}}); reader.take(16); } catch { return bytes; }
  let end = reader.pos;
  try {
    while (reader.pos < bytes.length) { const count = reader.size(), size = reader.size(); if (count < 0 || size < 0) break; reader.take(size); reader.take(16); end = reader.pos; }
  } catch { /* the block was cut */ }
  return bytes.subarray(0, end);
}
export async function readAvroFile(file, {maxRows = 1000} = {}) {
  const reader = new AvroBytes(new Uint8Array(await file.arrayBuffer()));
  const magic = reader.take(4);
  if (magic[0] !== 0x4f || magic[1] !== 0x62 || magic[2] !== 0x6a || magic[3] !== 1) throw unreadable();
  const meta = avroRead(reader, {type: 'map', values: {type: 'bytes'}}), sync = reader.take(16), text = bytes => new TextDecoder().decode(bytes);
  let schema;
  try { schema = avroSchema(JSON.parse(text(meta['avro.schema'] ?? new Uint8Array())), new Map()); } catch { throw unreadable(); }
  if (schema.type !== 'record' && schema.type !== 'error') throw unreadable();
  const header = schema.fields.map(([name]) => name), codec = meta['avro.codec'] ? text(meta['avro.codec']) : 'null';
  if (!header.length) throw unreadable();
  const columns = schema.fields.map(([name, field]) => ({name, ...schemaType(field)}));
  if (!['null', 'deflate', 'snappy'].includes(codec)) {
    if (!['bzip2', 'xz', 'zstandard'].includes(codec)) throw unreadable();
    return {csv: csvOf(header, []), rows: 0, columns};
  }
  const rows = [];
  while (reader.pos < reader.bytes.length && rows.length < maxRows) {
    const count = reader.size(), size = reader.size();
    if (count < 0 || size < 0) throw unreadable();
    const raw = reader.take(size), block = codec === 'null' ? raw : codec === 'deflate' ? await inflateRaw(raw) : snappyBlock(raw, 128 * 1048576);
    const tail = reader.take(16);
    if (tail.some((b, k) => b !== sync[k])) throw unreadable();
    const inner = new AvroBytes(block);
    for (let n = 0; n < count && rows.length < maxRows; n++) {
      const row = avroRead(inner, schema);
      try { rows.push(schema.fields.map(([name, field]) => avroCell(field, row[name]))); } catch (e) { if (!(e instanceof RangeError)) throw e; }
    }
  }
  return {csv: csvOf(header, rows), rows: rows.length, columns};
}

export const FORMAT_READERS = {text: readTextFile, xml: readXmlFile, avro: readAvroFile};
