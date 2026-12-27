// File type by ASSINATURA of content, never by extension or Content-Type: a binary byte ".csv" is not CSV, and a real CSV ".txt" is CSV.
// The server decides here before saving anything in the staging. Who reads the content after (worker, in sandbox) still treats the text
// as hostile; this conference only bar what is clearly not the format declared by the connector.

export type Sniffed =
  | { kind: 'parquet' }
  | { kind: 'xlsx' }
  | { kind: 'avro' }
  | { kind: 'text' }
  | { kind: 'empty' }
  | { kind: 'binary'; label: string };

const magic = (bytes: Uint8Array, signature: readonly number[], at = 0): boolean => signature.every((value, index) => bytes[at + index] === value);
const ascii = (text: string): number[] => [...text].map(char => char.charCodeAt(0));

/**
 * * Known container and executable signatures that are never CSV (the name only serves for the log message; never returns to the client). Prefixes that are
 * common letters ("MZ", "ORC", "BZh") stay out: a CSV header can start like this, and these actual formats have bytes of control right at the beginning,
 * which the text heuristic below takes.
 */
const signatures: ReadonlyArray<{ label: string; bytes: readonly number[] }> = [
  { label: 'zip', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { label: 'zip', bytes: [0x50, 0x4b, 0x05, 0x06] },
  { label: 'zip', bytes: [0x50, 0x4b, 0x07, 0x08] },
  { label: 'gzip', bytes: [0x1f, 0x8b] },
  { label: 'xz', bytes: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00] },
  { label: '7z', bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
  { label: 'rar', bytes: ascii('Rar!') },
  { label: 'zstd', bytes: [0x28, 0xb5, 0x2f, 0xfd] },
  { label: 'pdf', bytes: ascii('%PDF') },
  { label: 'png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { label: 'jpeg', bytes: [0xff, 0xd8, 0xff] },
  { label: 'gif', bytes: ascii('GIF8') },
  { label: 'elf', bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { label: 'ole', bytes: [0xd0, 0xcf, 0x11, 0xe0] },
  { label: 'macho', bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { label: 'macho', bytes: [0xfe, 0xed, 0xfa, 0xce] },
  { label: 'sqlite', bytes: ascii('SQLite format 3') },
  { label: 'arrow', bytes: ascii('ARROW1') },
  { label: 'avro', bytes: [0x4f, 0x62, 0x6a, 0x01] },
  // UTF-16 and UTF-32 (with BOM): text, but not in a encoding that the connector accepts.
  { label: 'utf16', bytes: [0xff, 0xfe] },
  { label: 'utf16', bytes: [0xfe, 0xff] },
  { label: 'utf32', bytes: [0x00, 0x00, 0xfe, 0xff] },
];

/** How many initial bytes are examined in the text heuristic. */
export const sniffWindow = 64 * 1024;

/** Control that does not appear in tabular text: all below 0x20 minus tab, line break and car return, plus DEL. */
const isControl = (byte: number): boolean => (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) || byte === 0x7f;

/**
 * * Excel Sheet (.xlsx, OOXML): an entire ZIP (the end record of the central directory in the last bytes) whose directory lists `[Content_Types].xml` and the
 * working folder `xl/workbook.xml`. Any other ZIP remains refused; the contents of the spreadsheet are read (and treated as hostile) within the sandbox.
 */
function isWorkbook(bytes: Uint8Array): boolean {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = view.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > view.length || end + 22 + 65535 < view.length) return false;
  const size = view.readUInt32LE(end + 12), offset = view.readUInt32LE(end + 16);
  if (offset + size > end) return false;
  const directory = view.subarray(offset, offset + size);
  return directory.includes('xl/workbook.xml') && directory.includes('[Content_Types].xml');
}

export function sniffFile(bytes: Uint8Array): Sniffed {
  if (bytes.length === 0) return { kind: 'empty' };
  if (magic(bytes, [0x50, 0x4b, 0x03, 0x04]) && isWorkbook(bytes)) return { kind: 'xlsx' };
  // Avro (DAT-248): container of objects "Obj" 0x01; the schema and blocks are read (and treated as hostile) in the sandbox.
  if (magic(bytes, [0x4f, 0x62, 0x6a, 0x01])) return bytes.length >= 4 + 1 + 16 ? { kind: 'avro' } : { kind: 'binary', label: 'avro_truncado' };
  if (magic(bytes, ascii('PAR1'))) {
    // Parquet starts and ends with PAR1 (wheel before the final magic); without the end is a cut file or something else.
    const end = bytes.length;
    return end >= 12 && magic(bytes, ascii('PAR1'), end - 4) ? { kind: 'parquet' } : { kind: 'binary', label: 'parquet_truncado' };
  }
  for (const signature of signatures) if (magic(bytes, signature.bytes)) return { kind: 'binary', label: signature.label };
  const window = bytes.subarray(0, Math.min(bytes.length, sniffWindow));
  let controls = 0;
  for (const byte of window) {
    if (byte === 0x00) return { kind: 'binary', label: 'nul' };
    if (isControl(byte)) controls += 1;
  }
  // Tabular text has almost no control; more than 1% of the sample is already binary content.
  if (controls * 100 > window.length) return { kind: 'binary', label: 'controle' };
  return { kind: 'text' };
}

/** Is the content of the format that the connector declares? CSV, JSON, text and XML require text; Parquet requires PAR1 signature; Excel, the working folder within ZIP; Avro, "Obj" 0x01. */
export function matchesFormat(sniffed: Sniffed, format: 'csv' | 'json' | 'parquet' | 'xlsx' | 'text' | 'xml' | 'avro'): boolean {
  return format === 'parquet' ? sniffed.kind === 'parquet' : format === 'xlsx' ? sniffed.kind === 'xlsx' : format === 'avro' ? sniffed.kind === 'avro' : sniffed.kind === 'text';
}
