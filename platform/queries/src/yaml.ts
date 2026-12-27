// YAML reader of the product, without external dependence. It was born in DAT-281 (VDP-01) for the header of each .designer.ipynb
// operator (Data Flows Designer) and also serves the definition of Metric view (DAT-248, R6A), which the reference records in YAML.
// Reads the subset that these files use: maps and lists by indentation, plain texts or quotes (including in multiple lines),
// block text (.. and >, with - or +), empty numbers, true/false/null and [.] or {.}, and short lists [.a., b].
// The rest (anchors, aliases, tags, various documents, tabulation) is refused with the line, never guessed.
export class YamlError extends Error {
  readonly line: number;
  constructor(line: number, message: string) { super(message); this.line = line; }
}
interface Line { n: number; indent: number; raw: string }
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#\-?:,[\]{}&*!|>%@`][^:]*?|-[^\s:][^:]*?)\s*:(?:\s+(.*)|$)/;
const isItem = (text: string) => text === '-' || text.startsWith('- ');
const DOUBLE_ESCAPES: Record<string, string> = { '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\u0085', _: ' ', L: ' ', P: ' ' };

/** Take the comment (# at first or after space), out of quotes. */
function stripComment(text: string): string {
  let quote: string | null = null;
  for (let k = 0; k < text.length; k++) {
    const c = text[k]!;
    if (quote) {
      if (quote === '"' && c === '\\') { k++; continue; }
      if (c === quote) { if (quote === "'" && text[k + 1] === "'") { k++; continue; } quote = null; }
      continue;
    }
    if ((c === '"' || c === "'") && (k === 0 || /[\s[,{:-]/.test(text[k - 1]!))) { quote = c; continue; }
    if (c === '#' && (k === 0 || /\s/.test(text[k - 1]!))) return text.slice(0, k);
  }
  return text;
}
function unescapeDouble(body: string, line: number): string {
  let out = '';
  for (let k = 0; k < body.length; k++) {
    const c = body[k]!;
    if (c !== '\\') { out += c; continue; }
    const e = body[++k];
    if (e === undefined) throw new YamlError(line, 'A text in double quotes ends with a backslash.');
    if (e in DOUBLE_ESCAPES) { out += DOUBLE_ESCAPES[e]; continue; }
    const size = e === 'x' ? 2 : e === 'u' ? 4 : e === 'U' ? 8 : 0;
    const hex = body.slice(k + 1, k + 1 + size);
    if (!size || !new RegExp(`^[0-9A-Fa-f]{${size}}$`).test(hex)) throw new YamlError(line, `Unknown escape \\${e} in a text in double quotes.`);
    out += String.fromCodePoint(parseInt(hex, 16)); k += size;
  }
  return out;
}
function plain(t: string, line: number): unknown {
  if (/^[&*!%@`]/.test(t)) throw new YamlError(line, 'Anchors, aliases and tags are not supported.');
  if (t === '{}') return {};
  if (t === '[]') return [];
  if (t.startsWith('{')) throw new YamlError(line, 'Mappings in braces are not supported.');
  if (t.startsWith('[')) {
    if (!t.endsWith(']')) throw new YamlError(line, 'A list in brackets must end with ].');
    return t.slice(1, -1).split(',').map(part => { if (/[[\]{}]/.test(part) || /^\s*["']/.test(part)) throw new YamlError(line, 'Only short lists of plain values are supported in brackets.'); return plain(part.trim(), line); });
  }
  if (/^(true|True|TRUE)$/.test(t)) return true;
  if (/^(false|False|FALSE)$/.test(t)) return false;
  if (/^(null|Null|NULL|~)$/.test(t) || t === '') return null;
  if (/^[-+]?(0|[1-9][0-9]*)$/.test(t) && Number.isSafeInteger(Number(t))) return Number(t);
  if (/^[-+]?(\.[0-9]+|[0-9]+\.[0-9]*)([eE][-+]?[0-9]+)?$/.test(t)) return Number(t);
  if (/^[-+]?\.(inf|Inf|INF)$/.test(t) || /^\.(nan|NaN|NAN)$/.test(t)) throw new YamlError(line, 'Infinite and NaN numbers are not supported.');
  return t;
}

export function parseYaml(source: string): unknown {
  const lines: Line[] = source.replace(/^﻿/, '').split(/\r?\n/).map((raw, k) => ({ n: k + 1, indent: raw.length - raw.trimStart().length, raw }));
  for (const l of lines) if (/^ *\t/.test(l.raw)) throw new YamlError(l.n, 'Indent with spaces, not tabs.');
  let pos = 0;
  const blank = (l: Line) => !stripComment(l.raw).trim();
  const skip = () => { while (pos < lines.length && blank(lines[pos]!)) pos++; };
  const textOf = (l: Line) => stripComment(l.raw).trim();

  /** Block text (.) that starts in the next line; parent is indentation of key or item. */
  function blockScalar(header: string, parent: number, line: number): string {
    const m = /^([|>])([1-9])?([-+])?$|^([|>])([-+])([1-9])$/.exec(header);
    if (!m) throw new YamlError(line, 'Unknown block text header.');
    const style = m[1] ?? m[4]!, chomp = m[3] ?? m[5] ?? '', explicit = m[2] ?? m[6];
    const body: string[] = [];
    let indent = explicit ? parent + Number(explicit) : -1;
    while (pos < lines.length) {
      const l = lines[pos]!;
      if (!l.raw.trim()) { body.push(''); pos++; continue; }
      if (indent < 0) { if (l.indent <= parent) break; indent = l.indent; }
      if (l.indent < indent) break;
      body.push(l.raw.slice(indent)); pos++;
    }
    let trailing = 0; while (body.length && body[body.length - 1] === '') { body.pop(); trailing++; }
    let text: string;
    if (style === '|') text = body.join('\n');
    else {
      // Folded: followed lines saw one with space; blank line turns break; more indented line stays as it is.
      text = '';
      body.forEach((b, k) => {
        if (k === 0) { text = b; return; }
        const prev = body[k - 1]!;
        if (b === '') text += '\n';
        else if (prev === '' || /^\s/.test(b) || /^\s/.test(prev)) text += (prev === '' ? '' : '\n') + b;
        else text += ' ' + b;
      });
    }
    if (!body.length) return chomp === '+' ? '\n'.repeat(trailing) : '';
    return chomp === '-' ? text : chomp === '+' ? text + '\n' + '\n'.repeat(trailing) : text + '\n';
  }
  /** Value of a line "key: value" or "-value": quotes and plain text can continue in the most indented lines. */
  function inline(rest: string, parent: number, line: number): unknown {
    const t = rest.trim();
    if (/^[|>]/.test(t)) return blockScalar(stripComment(t).trim(), parent, line);
    if (t.startsWith('"') || t.startsWith("'")) {
      const q = t[0]!;
      let text = rest.trimStart().slice(1), folded = '';
      for (;;) {
        // Look for the ass that closes on this line.
        let k = 0, closed = -1;
        while (k < text.length) {
          if (q === '"' && text[k] === '\\') { k += 2; continue; }
          if (text[k] === q) { if (q === "'" && text[k + 1] === "'") { k += 2; continue; } closed = k; break; }
          k++;
        }
        if (closed >= 0) {
          folded += text.slice(0, closed);
          const after = stripComment(text.slice(closed + 1)).trim();
          if (after) throw new YamlError(line, 'Unexpected text after the closing quote.');
          return q === '"' ? unescapeDouble(folded, line) : folded.replace(/''/g, "'");
        }
        const next = lines[pos];
        if (!next || (next.raw.trim() && next.indent <= parent)) throw new YamlError(line, 'Close the text in quotes.');
        pos++;
        // Line break within quotes turns space; "\" at the end of the line joins without space; blank line turns break.
        if (q === '"' && /(^|[^\\])(\\\\)*\\$/.test(text.trimEnd())) folded += text.trimEnd().slice(0, -1);
        else folded += text.trimEnd() + (next.raw.trim() ? ' ' : '\n');
        text = next.raw.trim() ? next.raw.trimStart() : '';
        if (!next.raw.trim()) { folded = folded.replace(/ $/, ''); }
      }
    }
    let value = stripComment(rest).trim();
    // Simple text in multiple lines: the most indented lines that are neither key nor item continue the text.
    while (pos < lines.length && value && !/^[[{]/.test(value)) {
      let next = pos;
      // In simple scaling, N empty lines before the continuation saw N breaks.
      // Only consumes the separators if the next line still belongs to the value.
      while (next < lines.length && !lines[next]!.raw.trim()) next++;
      const continuation = lines[next];
      if (!continuation || blank(continuation) || continuation.indent <= parent || KEY.test(textOf(continuation)) || isItem(textOf(continuation))) break;
      value += (next === pos ? ' ' : '\n'.repeat(next - pos)) + textOf(continuation);
      pos = next + 1;
    }
    return plain(value, line);
  }
  function block(indent: number): unknown {
    skip();
    const first = lines[pos];
    if (!first || first.indent < indent) return null;
    return isItem(textOf(first)) ? sequence(first.indent) : mapping(first.indent);
  }
  function sequence(indent: number): unknown[] {
    const out: unknown[] = [];
    for (;;) {
      skip();
      const l = lines[pos];
      if (!l || l.indent !== indent || !isItem(textOf(l))) break;
      const text = textOf(l), rest = text === '-' ? '' : text.slice(1).trimStart();
      if (!rest) { pos++; out.push(block(indent + 1)); continue; }
      if (KEY.test(rest)) {
        // "key: value": the item is a map whose keys are in the column of the text after "-".
        const column = indent + (text.length - rest.length);
        lines[pos] = { n: l.n, indent: column, raw: ' '.repeat(column) + l.raw.slice(column) };
        out.push(mapping(column));
      } else { pos++; out.push(inline(l.raw.slice(l.raw.indexOf('-') + 1), indent, l.n)); }
    }
    return out;
  }
  function mapping(indent: number): Record<string, unknown> {
    const out: Record<string, unknown> = Object.create(null);
    for (;;) {
      skip();
      const l = lines[pos];
      if (!l || l.indent !== indent || isItem(textOf(l))) break;
      const content = l.raw.slice(indent), match = KEY.exec(content);
      if (!match) throw new YamlError(l.n, 'Expected "key: value".');
      const rawKey = match[1]!;
      const key = rawKey.startsWith('"') ? unescapeDouble(rawKey.slice(1, -1), l.n) : rawKey.startsWith("'") ? rawKey.slice(1, -1).replace(/''/g, "'") : rawKey.trim();
      if (FORBIDDEN_KEYS.has(key)) throw new YamlError(l.n, `The key "${key}" is not allowed.`);
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new YamlError(l.n, `The key "${key}" appears twice.`);
      pos++;
      const rest = match[2] ?? '';
      if (stripComment(rest).trim()) { out[key] = inline(rest, indent, l.n); continue; }
      skip();
      const next = lines[pos];
      out[key] = next && (next.indent > indent || (next.indent === indent && isItem(textOf(next)))) ? block(next.indent) : null;
    }
    skip();
    if (pos < lines.length && lines[pos]!.indent > indent) throw new YamlError(lines[pos]!.n, 'Unexpected indentation.');
    return { ...out };
  }
  skip();
  if (pos < lines.length && /^(---|\.\.\.)\s*$/.test(lines[pos]!.raw)) throw new YamlError(lines[pos]!.n, 'Only one YAML document is supported.');
  const value = block(0);
  skip();
  if (pos < lines.length) throw new YamlError(lines[pos]!.n, 'Unexpected content: a list and a mapping cannot share the same level.');
  return value;
}

// R4D (VDP): the way back to Export to record .designer.ipynb in reference format. Write only what the above reader reads (and
// what any YAML reader reads equal): maps and lists by indentation of two spaces, plain text when there is no doubt, block text
// (?-) for multiple-line queries and, in the rest, double-quote text with JSON exhausts.
const PLAIN = /^[A-Za-z_][A-Za-z0-9_ .\/()-]*$/;
const AMBIGUOUS = /^(true|false|null|yes|no|on|off|y|n|~)$/i;
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function scalarText(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('non-finite number in YAML'); return String(v); }
  if (typeof v !== 'string') throw new Error('unshaped value in YAML');
  return PLAIN.test(v) && !v.endsWith(' ') && !AMBIGUOUS.test(v) ? v : JSON.stringify(v);
}
/** Text in several lines that the block ?-guard without changing: no \r nor tabulation, no space at the beginning or at the end of the lines, no break at the end. */
const asBlock = (v: unknown): v is string => typeof v === 'string' && v.includes('\n') && !/[\r\t]/.test(v) && !/^ /.test(v) && !/ \n| $|\n$/.test(v) && v.split('\n').every(line => line === '' || line.trim() !== '');
function mappingLines(value: Record<string, unknown>, indent: number): string[] {
  const out: string[] = [], pad = ' '.repeat(indent);
  for (const [key, v] of Object.entries(value)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('shapeless key in YAML');
    if (isMap(v)) { if (Object.keys(v).length) out.push(`${pad}${key}:`, ...mappingLines(v, indent + 2)); else out.push(`${pad}${key}: {}`); }
    else if (Array.isArray(v)) { if (v.length) out.push(`${pad}${key}:`, ...sequenceLines(v, indent + 2)); else out.push(`${pad}${key}: []`); }
    else if (asBlock(v)) out.push(`${pad}${key}: |-`, ...v.split('\n').map(line => line ? ' '.repeat(indent + 2) + line : ''));
    else out.push(`${pad}${key}: ${scalarText(v)}`);
  }
  return out;
}
function sequenceLines(list: unknown[], indent: number): string[] {
  const out: string[] = [], pad = ' '.repeat(indent);
  for (const item of list) {
    if (isMap(item) && Object.keys(item).length) { const lines = mappingLines(item, indent + 2); lines[0] = `${pad}- ${lines[0]!.slice(indent + 2)}`; out.push(...lines); }
    else if (Array.isArray(item) || isMap(item)) throw new Error('list within list in YAML');
    else out.push(`${pad}- ${scalarText(item)}`);
  }
  return out;
}
/** An operator's YAML header: the inverse of parseYaml for what Export records. */
export function formatYaml(value: Record<string, unknown>): string {
  return mappingLines(value, 0).join('\n');
}
