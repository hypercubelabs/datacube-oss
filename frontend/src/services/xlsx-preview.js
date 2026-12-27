// Excel spreadsheet preview (.xlsx) in the browser: reads only the beginning of the tab chosen to propose names and types of columns, such as the CSV preview.
// The server (connectors/file/ingest.py, in the sandbox), with the same cell rules: number with point and 15 significant digits, AAAA-MM-DD date by
// cell style, true/false boolean, empty error (#N/A...) is the one that validates and loads. Nothing comes out of the navigator here.
const u16 = (b, o) => b[o] | b[o + 1] << 8;
const u32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;
const MAX_META_CHARS = 32 * 1024 * 1024;
const DATE_FORMATS = new Set([14, 15, 16, 17, 22, ...Array.from({length: 10}, (_, i) => 27 + i), ...Array.from({length: 9}, (_, i) => 50 + i)]);
const TIME_FORMATS = new Set([18, 19, 20, 21, 45, 46, 47]);

export class WorkbookError extends Error {}
const unreadable = () => new WorkbookError('unreadable');

function directory(bytes) {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) if (u32(bytes, i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw unreadable();
  const count = u16(bytes, end + 10), entries = new Map(), names = new TextDecoder();
  for (let n = 0, p = u32(bytes, end + 16); n < count; n++) {
    if (p + 46 > bytes.length || u32(bytes, p) !== 0x02014b50) throw unreadable();
    const length = u16(bytes, p + 28);
    entries.set(names.decode(bytes.subarray(p + 46, p + 46 + length)), {method: u16(bytes, p + 10), size: u32(bytes, p + 20), local: u32(bytes, p + 42)});
    p += 46 + length + u16(bytes, p + 30) + u16(bytes, p + 32);
  }
  return entries;
}
function stream(bytes, entry) {
  const p = entry.local;
  if (u32(bytes, p) !== 0x04034b50) throw unreadable();
  const start = p + 30 + u16(bytes, p + 26) + u16(bytes, p + 28), body = new Blob([bytes.subarray(start, start + entry.size)]).stream();
  if (entry.method === 0) return body;
  if (entry.method === 8) return body.pipeThrough(new DecompressionStream('deflate-raw'));
  throw unreadable();
}
// With a take(chunk) callback, stream the text and stop when the callback returns true.
// This lets previews read part of a sheet. Without a callback, return the full text up to the size limit.
async function readText(bytes, entries, name, take = null) {
  const entry = entries.get(name);
  if (!entry) return null;
  const reader = stream(bytes, entry).pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (take) { if (take(value)) break; continue; }
      text += value;
      if (text.length > MAX_META_CHARS) throw unreadable();
    }
  } catch (error) { throw error instanceof WorkbookError ? error : unreadable(); } finally { reader.cancel().catch(() => {}); }
  return take ? '' : text;
}

const decode = text => text.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, name) => hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"}[name.toLowerCase()]);
const attr = (attrs, name) => { const found = new RegExp('(?:^|\\s)(?:\\w+:)?' + name + '="([^"]*)"').exec(attrs); return found ? decode(found[1]) : null; };
const elements = (xml, tag) => [...xml.matchAll(new RegExp('<(?:\\w+:)?' + tag + '\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?' + tag + '>)', 'g'))];
// Text of <si> or <is>: the <t>, without phonetic reading (<rPh>).
const richText = xml => [...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)].map(m => decode(m[1] || '')).join('');

const stripCode = code => (code || '').replace(/"[^"]*"|\[[^\]]*\]|\\.|_.|\*./g, '').toLowerCase();
const dateCode = code => { const plain = stripCode(code); return /[dy]/.test(plain) || plain.includes('m') && !/[hs]/.test(plain); };
const timeCode = code => /[hs]/.test(stripCode(code));
function styleKinds(xml) {
  if (!xml) return [];
  const custom = new Map(elements(xml, 'numFmt').map(m => [Number(attr(m[1], 'numFmtId')), attr(m[1], 'formatCode') || '']));
  const xfs = /<(?:\w+:)?cellXfs\b[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(xml)?.[0] || '';
  return elements(xfs, 'xf').map(m => {
    const id = Number(attr(m[1], 'numFmtId') || 0), code = custom.get(id);
    if (TIME_FORMATS.has(id)) return 'time';
    if (id === 22) return 'datetime';
    if (DATE_FORMATS.has(id)) return 'date';
    if (code !== undefined && dateCode(code)) return timeCode(code) ? 'datetime' : 'date';
    if (code !== undefined && timeCode(code) && !/[0#]/.test(code)) return 'time';
    return null;
  });
}

// Recorded number -> decimal text with point, without exponent, with the 15 digits that Excel shows.
export function workbookNumber(text) {
  const n = Number(text);
  if (!Number.isFinite(n) || !String(text).trim()) return String(text).trim();
  if (n === 0) return '0';
  let [mantissa, exponent = '0'] = n.toPrecision(15).split('e');
  const negative = mantissa.startsWith('-');
  if (negative) mantissa = mantissa.slice(1);
  const [whole, fraction = ''] = mantissa.split('.');
  let digits = whole + fraction, point = whole.length + Number(exponent);
  while (digits.length > 1 && digits[0] === '0') { digits = digits.slice(1); point--; }
  let out = point <= 0 ? '0.' + '0'.repeat(-point) + digits : point >= digits.length ? digits + '0'.repeat(point - digits.length) : digits.slice(0, point) + '.' + digits.slice(point);
  if (out.includes('.')) out = out.replace(/0+$/, '').replace(/\.$/, '');
  return (negative ? '-' : '') + out;
}
const pad = n => String(n).padStart(2, '0');
// Excel date serial number -> AAAA-MM-DD, AAAA-MM-DDTHH:MM:SS or HH:MM:SS (hour alone).
export function workbookSerial(text, epoch1904, kind) {
  const serial = Number(text);
  if (!Number.isFinite(serial) || serial < 0 || serial >= 2958466) return workbookNumber(text);
  let days = Math.floor(serial), seconds = Math.round((serial - days) * 86400);
  if (seconds >= 86400) { days++; seconds -= 86400; }
  const clock = `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
  if (kind === 'time' && days === 0) return clock;
  let base;
  if (epoch1904) base = Date.UTC(1904, 0, 1);
  else if (days === 60 || days === 0) return workbookNumber(text);
  else base = days < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const day = new Date(base + days * 86400000).toISOString().slice(0, 10);
  return kind === 'date' && seconds === 0 ? day : `${day}T${clock}`;
}
const columnOf = ref => { const m = /^([A-Z]{1,3})[0-9]+$/.exec(ref || ''); if (!m) return null; let n = 0; for (const c of m[1]) n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };
function cellText(attrs, body, shared, styles, epoch1904) {
  const type = attr(attrs, 't') || 'n';
  if (type === 'inlineStr') return richText(/<(?:\w+:)?is\b[^>]*>([\s\S]*?)<\/(?:\w+:)?is>/.exec(body || '')?.[1] || '');
  const raw = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body || '')?.[1];
  if (raw === undefined || type === 'e') return '';
  const value = decode(raw);
  if (type === 's') { const found = shared[Number(value)]; if (found === undefined) throw unreadable(); return found; }
  if (type === 'str' || type === 'd') return value.trim();
  if (type === 'b') return ['1', 'true'].includes(value.trim()) ? 'true' : 'false';
  const kind = styles[Number(attr(attrs, 's') || 0)] || null;
  return kind ? workbookSerial(value, epoch1904, kind) : workbookNumber(value);
}

/**
 * * Folder tabs and the beginning of one of them (the requested or the first) as CSV text: header on the first line not empty, from the first
 * column filled with it, and up to `maxRows` data lines with the header width.
 */
export async function readWorkbook(file, {sheet = null, maxRows = 1000} = {}) {
  const bytes = new Uint8Array(await file.arrayBuffer()), entries = directory(bytes);
  const book = await readText(bytes, entries, 'xl/workbook.xml'), rels = await readText(bytes, entries, 'xl/_rels/workbook.xml.rels');
  if (!book || !rels) throw unreadable();
  const sheets = elements(book, 'sheet').map(m => ({name: attr(m[1], 'name') || '', id: attr(m[1], 'id')}));
  const targets = new Map(elements(rels, 'Relationship').map(m => [attr(m[1], 'Id'), attr(m[1], 'Target') || '']));
  const chosen = sheet === null ? sheets[0] : sheets.find(s => s.name === sheet);
  if (!chosen || !targets.has(chosen.id)) throw unreadable();
  const target = targets.get(chosen.id).replace(/\\/g, '/'), parts = [];
  for (const piece of (target.startsWith('/') ? target.slice(1) : 'xl/' + target).split('/')) { if (piece === '..') parts.pop(); else if (piece && piece !== '.') parts.push(piece); }
  const epoch1904 = /<(?:\w+:)?workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(book);
  const sharedXml = await readText(bytes, entries, 'xl/sharedStrings.xml');
  const shared = sharedXml ? elements(sharedXml, 'si').map(m => richText(m[2] || '')) : [];
  const styles = styleKinds(await readText(bytes, entries, 'xl/styles.xml'));
  const rows = [];
  let next = 0, pending = '';
  // Line by line, until there is the header and `maxRows` data lines; the piece ending in the middle of a line waits for the next.
  const collect = chunk => {
    pending += chunk;
    const pattern = /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
    let m, used = 0;
    while (rows.length <= maxRows && (m = pattern.exec(pending))) {
      used = pattern.lastIndex;
      const number = Number(attr(m[1], 'r')) || next + 1;
      next = number;
      const cells = new Map();
      let column = -1;
      for (const c of elements(m[2] || '', 'c')) {
        const ref = attr(c[1], 'r'), found = ref ? columnOf(ref) : column + 1;
        if (found === null) throw unreadable();
        column = found;
        const value = cellText(c[1], c[2], shared, styles, epoch1904);
        if (value !== '') cells.set(column, value);
      }
      if (cells.size) rows.push({number, cells});
    }
    pending = pending.slice(used);
    return rows.length > maxRows;
  };
  if (await readText(bytes, entries, parts.join('/'), collect) === null) throw unreadable();
  if (!rows.length) return {sheets: sheets.map(s => s.name), sheet: chosen.name, csv: '', rows: 0};
  const head = rows[0].cells, start = Math.min(...head.keys()), width = Math.max(...head.keys()) + 1 - start;
  const line = cells => Array.from({length: width}, (_, i) => { const text = String(cells.get(start + i) ?? '').replace(/[\r\n]+/g, ' '); return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; }).join(',');
  const body = rows.slice(1, maxRows + 1).map(row => line(row.cells));
  return {sheets: sheets.map(s => s.name), sheet: chosen.name, csv: [line(new Map([...head].map(([k, v]) => [k, v.trim()]))), ...body].join('\n') + '\n', rows: body.length};
}
