// Native and deterministic Personal Data Detector (PII) for AI Guardrails of AI Gateway (SRV-08). redact.ts Adds:
// that hides SEGREDOS (keys, tokens, passwords); this recognizes DADOS PESSOAIS in free text. No network, no model, no state.
// Project rule: prefer not to dial any number. Each type requires a proper form and, when there is, a checker digit (Luhn,
// mod 97, CPF, CNPJ), so that order numbers, protocols and dates did not see false alarm. All expressions have
// limited repetitions and no nested quantifier on the same class (the text comes from outside).

export type PiiKind = 'email' | 'phone' | 'card' | 'iban' | 'cpf' | 'cnpj' | 'ssn' | 'ip';
export interface PiiMatch { kind: PiiKind; start: number; end: number }

export const piiKinds: readonly PiiKind[] = ['email', 'phone', 'card', 'iban', 'cpf', 'cnpj', 'ssn', 'ip'];
/** Maximum text analyzed at once (the same redactContent limit). */
export const maxPiiText = 131_072;

const digitsOf = (text: string): string => text.replace(/\D/g, '');
const allSame = (digits: string): boolean => /^(\d)\1*$/.test(digits);

export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (double) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Real emitter tracks (Visa, Mastercard, Amex, Discover, JCB, Diners, UnionPay, Elo/Hipercard): a 16-digit request number rarely starts like this and passes on Luhn. */
function cardIssuer(d: string): boolean {
  const p2 = Number(d.slice(0, 2)), p3 = Number(d.slice(0, 3)), p4 = Number(d.slice(0, 4));
  return d[0] === '4' || (p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720) || p2 === 34 || p2 === 37 || p4 === 6011 || p2 === 65
    || (p3 >= 644 && p3 <= 649) || (p4 >= 3528 && p4 <= 3589) || (p3 >= 300 && p3 <= 305) || p2 === 36 || p2 === 38 || p2 === 62 || p2 === 60 || p2 === 63 || p2 === 50;
}

function cpfValid(d: string): boolean {
  if (d.length !== 11 || allSame(d)) return false;
  for (const at of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < at; i++) sum += Number(d[i]) * (at + 1 - i);
    if (((sum * 10) % 11) % 10 !== Number(d[at])) return false;
  }
  return true;
}

function cnpjValid(d: string): boolean {
  if (d.length !== 14 || allSame(d)) return false;
  for (const at of [12, 13]) {
    const weights = at === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < at; i++) sum += Number(d[i]) * weights[i]!;
    const rest = sum % 11;
    if ((rest < 2 ? 0 : 11 - rest) !== Number(d[at])) return false;
  }
  return true;
}

const ibanLengths: Record<string, number> = { BR: 29, DE: 22, GB: 22, FR: 27, ES: 24, IT: 27, PT: 25, NL: 18, BE: 16, CH: 21, IE: 22, AT: 20, PL: 28, SE: 24, NO: 15, DK: 18, FI: 18, LU: 20, GR: 27, CZ: 24 };

function ibanValid(compact: string): boolean {
  if (ibanLengths[compact.slice(0, 2)] !== compact.length) return false;
  const moved = compact.slice(4) + compact.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const value = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of value) rest = (rest * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return rest === 1;
}

function ssnValid(d: string): boolean {
  const area = Number(d.slice(0, 3)), group = Number(d.slice(3, 5)), serial = Number(d.slice(5));
  return area !== 0 && area !== 666 && area < 900 && group !== 0 && serial !== 0;
}

const emailPattern = /(?<![\w.+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,4}(?![\w-])/g;
const cardPattern = /(?<![\w-])\d{4}(?:[ -]?\d{2,6}){2,4}(?![\w-])/g;
const ibanPattern = /(?<!\w)[A-Z]{2}\d{2}(?: ?[A-Z0-9]{2,5}){3,8}(?!\w)/g;
const cpfFormatted = /(?<![\w.-])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\w-])/g;
const cpfKeyword = /\bcpf\b[^\d]{0,12}(\d{11})(?!\d)/gi;
const cnpjFormatted = /(?<![\w.-])\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?![\w-])/g;
const cnpjKeyword = /\bcnpj\b[^\d]{0,12}(\d{14})(?!\d)/gi;
const ssnPattern = /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g;
const ipv4Pattern = /(?<![\w.])(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?!\w|\.\d)/g;
const ipv6Pattern = /(?<![\w:])(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}(?![\w:])|(?<![\w:])(?:[0-9A-Fa-f]{1,4}:){1,6}(?::[0-9A-Fa-f]{1,4}){1,5}(?![\w:])|(?<![\w:])(?:[0-9A-Fa-f]{1,4}:){1,7}:(?![\w:])/g;
// Phone: Starts with + or (or has separators between groups. Ten to fifteen digits. Loose 10-digit number is NOT a phone.
const phonePattern = /(?<![\w.:/-])(?:\+\d|\(\d)[\d\s().-]{7,20}\d(?![\w:/-])|(?<![\w.:/+-])\d{2,4}[\s.-]\d{3,5}[\s.-]\d{3,5}(?:[\s.-]\d{1,4})?(?![\w:/-])/g;

function collect(text: string, pattern: RegExp, kind: PiiKind, accept: (match: string, groups: RegExpExecArray) => boolean, out: PiiMatch[]): void {
  pattern.lastIndex = 0;
  for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
    if (found[0].length === 0) { pattern.lastIndex++; continue; }
    if (accept(found[0], found)) out.push({ kind, start: found.index, end: found.index + found[0].length });
  }
}

const looksLikeDate = (m: string): boolean => /^\d{4}[-./]\d{2}[-./]\d{2}/.test(m) || /^\d{2}[-./]\d{2}[-./]\d{4}/.test(m) || /^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(m) || /^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/.test(m) || /^\d{3}-\d{2}-\d{4}$/.test(m);

/** All occurrences, without overlap (win first and, in the draw at first, the longest). Sorted by the beginning. */
export function detectPii(text: string): PiiMatch[] {
  if (text.length > maxPiiText) throw new RangeError('content above the detection limit');
  const all: PiiMatch[] = [];
  collect(text, emailPattern, 'email', () => true, all);
  collect(text, ibanPattern, 'iban', m => ibanValid(m.replace(/ /g, '')), all);
  collect(text, cnpjFormatted, 'cnpj', m => cnpjValid(digitsOf(m)), all);
  collect(text, cnpjKeyword, 'cnpj', (_m, g) => cnpjValid(g[1]!), all);
  collect(text, cpfFormatted, 'cpf', m => cpfValid(digitsOf(m)), all);
  collect(text, cpfKeyword, 'cpf', (_m, g) => cpfValid(g[1]!), all);
  collect(text, ssnPattern, 'ssn', m => ssnValid(digitsOf(m)), all);
  collect(text, cardPattern, 'card', m => { const d = digitsOf(m); return d.length >= 13 && d.length <= 19 && !allSame(d) && cardIssuer(d) && luhn(d); }, all);
  collect(text, ipv4Pattern, 'ip', () => true, all);
  collect(text, ipv6Pattern, 'ip', m => m.includes('::') || m.split(':').length === 8, all);
  collect(text, phonePattern, 'phone', m => {
    const d = digitsOf(m);
    return d.length >= 10 && d.length <= 15 && !looksLikeDate(m.trim()) && !allSame(d);
  }, all);
  all.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const kept: PiiMatch[] = [];
  let until = -1;
  for (const match of all) {
    if (match.start < until) continue;
    kept.push(match);
    until = match.end;
  }
  return kept;
}

/** Marker entering the place of the dice: only TIPO, never part of the value. */
export const piiMarker = (kind: PiiKind): string => `[PII:${kind.toUpperCase()}]`;

export interface MaskedText { text: string; kinds: PiiKind[] }

/** Exchange each occurrence by the type marker. `kinds` lists the found types (without repetition, in the order of appearance), never the values. */
export function maskPii(text: string): MaskedText {
  const found = detectPii(text);
  if (found.length === 0) return { text, kinds: [] };
  let out = '';
  let cursor = 0;
  for (const match of found) {
    out += text.slice(cursor, match.start) + piiMarker(match.kind);
    cursor = match.end;
  }
  return { text: out + text.slice(cursor), kinds: [...new Set(found.map(m => m.kind))] };
}
