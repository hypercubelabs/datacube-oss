// Custom sorters: the detection rule is GERADA of truth from the values of the example columns (form of
// values: character classes, sizes, fixed snippets) and the description (palavras-chave against column names).
// The rule of custody contains generalized and literal uniform forms, never the list of real values.
import { cleanSamples } from './classify.ts';
import { normalizeColumnName } from './detectors.ts';

export interface Rule { v: 1; keywords: string[]; nameTokens: string[]; patterns: string[]; examples: string[] }
export interface SampleColumn { name: string; values: string[] }
export interface Generated { rule: Rule | null; summary: string; preview: Array<{ name: string; values: string[] }> }
export const maxClassifiers = 50, maxSampleColumns = 10;

const stop = new Set(['para', 'com', 'que', 'uma', 'por', 'dos', 'das', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'column', 'columns', 'coluna', 'colunas', 'values', 'valores', 'value', 'valor', 'data', 'contains', 'contem', 'identifies', 'identifica', 'detect', 'detecta', 'format', 'formato', 'formatted', 'like', 'such', 'example', 'exemplo', 'numbers', 'number', 'numero', 'numeros']);
const tokensOf = (text: string): string[] => [...new Set(normalizeColumnName(text).split('_').filter(t => t.length >= 4 && !stop.has(t) && !/\d/.test(t)))].slice(0, 20);
/** Examples of value written in the description ("EMP-000123", "123.456.789-09", quotation marks texts): saw samples of the rule. */
const examplesIn = (text: string): string[] => [...new Set([...text.matchAll(/["'`“”]([^"'`“”]{3,64})["'`“”]|([A-Za-z0-9][A-Za-z0-9._\/:#-]*\d[A-Za-z0-9._\/:#-]*)/g)].map(m => (m[1] ?? m[2] ?? '').trim()).filter(v => v.length >= 3 && /\d/.test(v)))].slice(0, 10);
const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');
const classOf = (ch: string): 'd' | 'U' | 'l' | 'o' => /\d/.test(ch) ? 'd' : /\p{Lu}/u.test(ch) ? 'U' : /\p{Ll}/u.test(ch) ? 'l' : 'o';
const classSource = { d: '[0-9]', U: '[A-Z]', l: '[a-z]' } as const;

interface Run { cls: 'd' | 'U' | 'l' | 'o'; texts: string[] }
function runsOf(value: string): Array<{ cls: Run['cls']; text: string }> {
  const out: Array<{ cls: Run['cls']; text: string }> = [];
  for (const ch of value) {
    const cls = classOf(ch), last = out[out.length - 1];
    if (last && last.cls === cls && cls !== 'o') last.text += ch;
    else out.push({ cls, text: ch });
  }
  return out;
}
/** Group values by the string of character classes and generalize each group in an expression. */
function patternsFrom(values: string[]): string[] {
  const groups = new Map<string, Array<ReturnType<typeof runsOf>>>();
  for (const v of values) { const runs = runsOf(v); const key = runs.map(r => r.cls).join(''); groups.set(key, [...(groups.get(key) ?? []), runs]); }
  const ordered = [...groups.values()].sort((a, b) => b.length - a.length);
  const out: string[] = [];
  let covered = 0;
  for (const group of ordered) {
    if (out.length >= 3 || covered / values.length >= 0.95) break;
    covered += group.length;
    let source = '^';
    for (let n = 0; n < group[0]!.length; n++) {
      const column = group.map(runs => runs[n]!.text), cls = group[0]![n]!.cls;
      const uniform = column.every(t => t === column[0]);
      if (cls === 'o') { source += escapeRegex(column[0]!); continue; }
      // Equal letters in all values of the group have become fixed excerpt; digits always generalize.
      if (uniform && cls !== 'd' && (group.length > 1 || column[0]!.length <= 6)) { source += escapeRegex(column[0]!); continue; }
      const lengths = column.map(t => t.length), lo = Math.min(...lengths), hi = Math.max(...lengths);
      source += classSource[cls] + (lo === hi ? `{${lo}}` : `{${lo},${hi}}`);
    }
    out.push(source + '$');
  }
  return out;
}
const count = (a: string, b: string | undefined, noun: string): string => `${b ? `${a} to ${b}` : words[Number(a)] ?? a} ${noun}${b || a !== '1' ? 's' : ''}`;
const words: Record<number, string> = { 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve' };
/** Legible format of a rule: fixed quotes and character classes by quantity ("the literal string "EMP-" followed by six digits"). */
function describe(patterns: string[]): string {
  return patterns.map(p => {
    const parts: string[] = [];let literal = '';
    const re = /\[(0-9|A-Z|a-z)\]\{(\d+)(?:,(\d+))?\}|\\(.)|([^\\[])/g, body = p.slice(1, -1);
    const flush = () => { if (literal) { parts.push(`the literal string "${literal}"`); literal = ''; } };
    for (let m = re.exec(body); m; m = re.exec(body)) {
      if (m[4] !== undefined || m[5] !== undefined) { literal += m[4] ?? m[5]; continue; }
      flush(); parts.push(count(m[2]!, m[3], m[1] === '0-9' ? 'digit' : m[1] === 'A-Z' ? 'uppercase letter' : 'lowercase letter'));
    }
    flush();
    return parts.join(' followed by ');
  }).join(', or ');
}
/** Synthetic deterministic values that follow the pattern: they do not come from actual data. */
function synthesize(pattern: string, seed: number): string {
  let out = '', state = seed * 2654435761 % 4294967296 || 7;
  const rnd = (max: number) => { state = (state * 1664525 + 1013904223) % 4294967296; return state % max; };
  const body = pattern.slice(1, -1);
  const re = /\[(0-9|A-Z|a-z)\]\{(\d+)(?:,(\d+))?\}|\\(.)|([^\\[])/g;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m[4] !== undefined) { out += m[4]; continue; }
    if (m[5] !== undefined) { out += m[5]; continue; }
    const lo = Number(m[2]), hi = m[3] ? Number(m[3]) : lo, len = lo + rnd(hi - lo + 1);
    for (let n = 0; n < len; n++) out += m[1] === '0-9' ? String(rnd(10)) : String.fromCharCode((m[1] === 'A-Z' ? 65 : 97) + rnd(26));
  }
  return out;
}

export function generateRule(description: string | null, columns: SampleColumn[], fallbackNames: string[] = []): Generated {
  const nameTokens = [...new Set(columns.flatMap(c => tokensOf(c.name)))].slice(0, 20);
  const keywords = description ? tokensOf(description) : [];
  const patterns: string[] = [];
  const described = description ? examplesIn(description) : [];
  if (described.length) for (const p of patternsFrom(described)) if (!patterns.includes(p) && patterns.length < 6) patterns.push(p);
  for (const column of columns) {
    const values = cleanSamples(column.values).slice(0, 500);
    if (values.length) for (const p of patternsFrom(values)) if (!patterns.includes(p) && patterns.length < 6) patterns.push(p);
  }
  if (!patterns.length && !keywords.length && !nameTokens.length) return { rule: null, summary: 'Could not generate a detection rule from the description or the sample columns.', preview: [] };
  const rule: Rule = { v: 1, keywords, nameTokens, patterns, examples: [] };
  const subject = description ? description.replace(/\s*\b(?:in|with|using|em|no|na|com)\b\s+(?:the\s+)?(?:format|formato)\b[\s\S]*$/i, '').replace(/[.\s]+$/, '').trim() : '';
  const topic = subject ? subject.charAt(0).toLowerCase() + subject.slice(1) : `values like ${[...new Set([...keywords, ...nameTokens])].slice(0, 4).join(', ')}`;
  const parts = [`Detects columns that store ${topic}`];
  if (patterns.length) parts.push(`formatted as ${describe(patterns)}`);
  // Previa: two columns with three synthetic values each (generated from the rule, never from the actual data).
  const guessed = keywords.length ? [`${keywords[0]}_id`, `${keywords[1] ?? keywords[0]}_number`] : [];
  const names = [...columns.map(c => c.name), ...guessed, ...fallbackNames.map(n => normalizeColumnName(n) || 'column'), 'column_1', 'column_2'].filter((n, k, all) => all.indexOf(n) === k).slice(0, 2);
  const hints = [...keywords, ...nameTokens];
  const preview = names.map((name, n) => ({ name, values: [0, 1, 2].map(k => patterns.length ? synthesize(patterns[(n + k) % patterns.length]!, n * 7 + k + 1) : `${hints[n % Math.max(hints.length, 1)] ?? 'value'}-${100 + n * 3 + k}`) }));
  return { rule, summary: parts.join(', ') + '.', preview };
}

const compiled = new Map<string, RegExp>();
const regexOf = (source: string): RegExp => { let r = compiled.get(source); if (!r) { r = new RegExp(source); compiled.set(source, r); } return r; };
export function validRule(raw: unknown): raw is Rule {
  const r = raw as Rule | null;
  return !!r && r.v === 1 && Array.isArray(r.keywords) && Array.isArray(r.nameTokens) && Array.isArray(r.patterns) && r.patterns.every(p => typeof p === 'string' && p.length <= 600 && (() => { try { new RegExp(p); return true; } catch { return false; } })());
}
export function matchColumn(rule: Rule, columnName: string, samples: ReadonlyArray<string | null | undefined>, threshold = 0.8): number | null {
  const values = cleanSamples(samples), normalized = normalizeColumnName(columnName);
  const nameMatch = [...rule.keywords, ...rule.nameTokens].some(t => normalized.includes(t));
  if (rule.patterns.length && values.length) {
    const regexes = rule.patterns.map(regexOf), ratio = values.filter(v => regexes.some(r => r.test(v))).length / values.length;
    if (ratio >= threshold) return Math.round(Math.min(1, ratio) * 100) / 100;
    if (nameMatch && ratio >= 0.5) return Math.round((ratio + 0.05) * 100) / 100;
    return null;
  }
  return nameMatch ? 0.6 : null;
}
