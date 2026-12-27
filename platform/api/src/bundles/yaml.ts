// YAML of datacube.yml (DAT-248, WSP-02): the subset that a bundle configuration uses — maps and lists by indentation, texts
// (simple, single or double quotation marks), integer numbers, true/false/null, {} and empty [] and short lists [a, b].
// What stays out (anchors, aliases, tags, block text . . and >, multiple documents, tabulation) is refused with the line, never guessed.
export class BundleYamlError extends Error {
  readonly line: number;
  constructor(line: number, message: string) { super(message); this.line = line; }
}
interface Line { n: number; indent: number; text: string }
const MAX_BYTES = 256 * 1024;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Take the comment (# at first or after space), out of quotes. */
function stripComment(raw: string): string {
  let quote: string | null = null;
  for (let k = 0; k < raw.length; k++) {
    const c = raw[k]!;
    if (quote) { if (c === quote && !(quote === '"' && raw[k - 1] === '\\')) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#' && (k === 0 || /\s/.test(raw[k - 1]!))) return raw.slice(0, k);
  }
  return raw;
}
const isItem = (text: string) => text === '-' || text.startsWith('- ');
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#\-?:,[\]{}&*!|>%@`][^:]*?|-[^\s:][^:]*?)\s*:(?:\s+(.*))?$/;

function scalar(text: string, line: number): unknown {
  const t = text.trim();
  if (/^[&*!|>%@`]/.test(t)) throw new BundleYamlError(line, 'This YAML feature (anchors, aliases, tags or block text) is not supported in datacube.yml here.');
  if (t === '{}') return {};
  if (t === '[]') return [];
  if (t.startsWith('{')) throw new BundleYamlError(line, 'Write mappings in block style (one key per line).');
  if (t.startsWith('[')) {
    if (!t.endsWith(']')) throw new BundleYamlError(line, 'A list in brackets must end with ].');
    return flowItems(t.slice(1, -1), line).map(part => { if (!/^\s*["']/.test(part) && /[[\]{}]/.test(part)) throw new BundleYamlError(line, 'Nested lists in brackets are not supported.'); return scalar(part, line); });
  }
  if (t.startsWith('"')) {
    try { const v = JSON.parse(t); if (typeof v === 'string') return v; } catch { /* below */ }
    throw new BundleYamlError(line, 'Close the text in double quotes on the same line.');
  }
  if (t.startsWith("'")) {
    if (t.length < 2 || !t.endsWith("'") || /(^|[^'])'(?!')/.test(t.slice(1, -1).replace(/''/g, ''))) throw new BundleYamlError(line, 'Close the text in single quotes on the same line.');
    return t.slice(1, -1).replace(/''/g, "'");
  }
  if (/^(true|True|TRUE)$/.test(t)) return true;
  if (/^(false|False|FALSE)$/.test(t)) return false;
  if (/^(null|Null|NULL|~)$/.test(t) || t === '') return null;
  if (/^-?(0|[1-9][0-9]{0,14})$/.test(t)) return Number(t);
  return t;
}
/** Items from a short list [a, "b, c"]: the comma within quotation marks does not separate. */
function flowItems(body: string, line: number): string[] {
  if (!body.trim()) return [];
  const out: string[] = [];
  let quote: string | null = null, start = 0;
  for (let k = 0; k < body.length; k++) {
    const c = body[k]!;
    if (quote) { if (c === quote && !(quote === '"' && body[k - 1] === '\\')) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === ',') { out.push(body.slice(start, k)); start = k + 1; }
  }
  if (quote) throw new BundleYamlError(line, 'Close the text in quotes inside the brackets.');
  out.push(body.slice(start));
  return out;
}
function keyOf(raw: string, line: number): string {
  const key = raw.startsWith('"') || raw.startsWith("'") ? scalar(raw, line) as string : raw.trim();
  if (FORBIDDEN_KEYS.has(key)) throw new BundleYamlError(line, `The key "${key}" is not allowed.`);
  return key;
}

export function parseYaml(source: string): unknown {
  if (Buffer.byteLength(source) > MAX_BYTES) throw new BundleYamlError(0, 'datacube.yml is larger than 256 KB.');
  const lines: Line[] = [];
  source.replace(/^﻿/, '').split(/\r?\n/).forEach((raw, k) => {
    const n = k + 1;
    if (/^ *\t/.test(raw)) throw new BundleYamlError(n, 'Indent with spaces, not tabs.');
    const text = stripComment(raw).replace(/\s+$/, '');
    if (!text.trim()) return;
    if (text === '---' || text === '...') { if (lines.length) throw new BundleYamlError(n, 'Only one YAML document is supported.'); return; }
    lines.push({ n, indent: text.length - text.trimStart().length, text: text.trim() });
  });
  let pos = 0;
  function block(indent: number): unknown {
    const first = lines[pos];
    if (!first || first.indent < indent) return null;
    return isItem(first.text) ? sequence(first.indent) : mapping(first.indent);
  }
  function sequence(indent: number): unknown[] {
    const out: unknown[] = [];
    while (pos < lines.length && lines[pos]!.indent === indent && isItem(lines[pos]!.text)) {
      const line = lines[pos]!, rest = line.text === '-' ? '' : line.text.slice(1).trimStart();
      if (!rest) { pos++; out.push(block(indent + 1)); continue; }
      if (KEY.test(rest)) {
        // "key: value": the item is a map whose keys are in the column of the text after "-".
        const column = indent + (line.text.length - rest.length);
        lines[pos] = { n: line.n, indent: column, text: rest };
        out.push(mapping(column));
      } else { pos++; out.push(scalar(rest, line.n)); }
    }
    return out;
  }
  function mapping(indent: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    while (pos < lines.length && lines[pos]!.indent === indent && !isItem(lines[pos]!.text)) {
      const line = lines[pos]!, match = KEY.exec(line.text);
      if (!match) throw new BundleYamlError(line.n, 'Expected "key: value".');
      const key = keyOf(match[1]!, line.n);
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new BundleYamlError(line.n, `The key "${key}" appears twice.`);
      pos++;
      const rest = match[2] ?? '';
      if (rest.trim()) { out[key] = scalar(rest, line.n); continue; }
      const next = lines[pos];
      out[key] = next && (next.indent > indent || (next.indent === indent && isItem(next.text))) ? block(next.indent) : null;
    }
    if (pos < lines.length && lines[pos]!.indent > indent) throw new BundleYamlError(lines[pos]!.n, 'Unexpected indentation.');
    return out;
  }
  const value = block(0);
  if (pos < lines.length) throw new BundleYamlError(lines[pos]!.n, 'Unexpected content: a list and a mapping cannot share the same level.');
  return value;
}
