// Each locale has a catalog of named messages in core/locale-<code>.js.
// Screens use t(key) to read messages, with English as the fallback.
// Only locales with a complete catalog appear in the language menu.
// See frontend/I18N.md for the steps to add a language.
import en from './locale-en.js';
import ptBR from './locale-pt-BR.js';

const CATALOGS = Object.freeze({en, 'pt-BR': ptBR});
// Show each language name in its own language.
const NAMES = Object.freeze({en: 'English', 'pt-BR': 'Português (Brasil)'});
// Use these locale tags for dates and numbers.
const INTL = Object.freeze({en: 'en-US', 'pt-BR': 'pt-BR'});
export const DEFAULT_LOCALE = 'en';

const enKeys = Object.keys(en);
// Every locale must cover the English keys.
export const missingKeys = code => enKeys.filter(key => !(key in (CATALOGS[code] ?? {})));
export const isComplete = code => code in CATALOGS && missingKeys(code).length === 0;
// Keep incomplete catalogs out of the selector.
export const languages = () => Object.keys(CATALOGS).filter(isComplete).map(value => ({value, label: NAMES[value]}));

// Try the full tag first, then the base language, ignoring case.
export function matchLocale(code, available = languages().map(item => item.value)) {
  if (typeof code !== 'string' || !code.trim()) return null;
  const wanted = code.trim().toLowerCase(), base = wanted.split('-')[0];
  return available.find(value => value.toLowerCase() === wanted) ?? available.find(value => value.toLowerCase().split('-')[0] === base) ?? null;
}

// Use the first supported locale from the user, workspace or browser. Fall back to English.
export function resolveLocale({preference, workspace, browser = []} = {}, available) {
  for (const candidate of [preference, workspace, ...browser]) { const hit = matchLocale(candidate, available); if (hit) return hit; }
  return DEFAULT_LOCALE;
}

let current = DEFAULT_LOCALE;
export const locale = () => current;
export const intlLocale = () => INTL[current] ?? current;
export function setLocale(code) {
  current = code in CATALOGS ? code : DEFAULT_LOCALE;
  if (typeof document !== 'undefined') document.documentElement.lang = current;
  return current;
}

const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (all, name) => (vars && name in vars ? String(vars[name]) : all));
// Interpolate named variables and choose the plural form from vars.count.
export function render(message, vars, tag = intlLocale()) {
  if (typeof message === 'function') return message(vars ?? {});
  if (message && typeof message === 'object') message = message[new Intl.PluralRules(tag).select(Number(vars?.count))] ?? message.other;
  return fill(String(message), vars);
}
// Look up the message in the active catalog, then English. Unknown keys display as written.
export function t(key, vars) {
  const message = CATALOGS[current]?.[key] ?? en[key];
  return message === undefined ? key : render(message, vars);
}

// Inline phrases use the English source as the lookup key.
// Load only the selected translation. Untranslated phrases keep their English text.
// Load phrases before importing the app because some modules read them at initialization.
const PHRASES = {}, PHRASE_FILES = {'pt-BR': () => import('./phrases-pt-BR.js')};
export async function loadPhrases(code = current) {
  if (code in PHRASE_FILES && !PHRASES[code]) PHRASES[code] = (await PHRASE_FILES[code]()).default;
}
// Normalize whitespace and replace template expressions with numbered placeholders.
export const phraseKey = parts => (typeof parts === 'string' ? parts : parts.reduce((out, part, i) => `${out}{${i - 1}}${part}`)).replace(/\s+/g, ' ').trim();
// Restrict lookups to own properties so inherited names such as constructor cannot match.
const lookup = key => PHRASES[current] && Object.hasOwn(PHRASES[current], key) ? PHRASES[current][key] : undefined;
// In {1|item|items}, an empty value in slot 1 selects the first form. Any other value selects the second.
export function phrase(parts, ...values) {
  if (typeof parts !== 'string' && !Array.isArray(parts)) return parts;
  // A suffix such as ##noun disambiguates a key and stays hidden in the interface.
  if (typeof parts === 'string' && parts.includes('##')) return lookup(phraseKey(parts)) ?? phrase(parts.slice(0, parts.indexOf('##')));
  const source = typeof parts === 'string' ? parts : parts.reduce((out, part, i) => out + values[i - 1] + part);
  const found = lookup(phraseKey(parts));
  if (found === undefined) return source;
  const first = typeof parts === 'string' ? parts : parts[0], last = typeof parts === 'string' ? parts : parts[parts.length - 1];
  const text = found.replace(/\{(\d+)(?:\|([^|}]*)\|([^}]*))?\}/g, (all, index, one, many) => one === undefined ? String(values[index]) : values[index] === '' ? one : many);
  return (/^\s+/.exec(first)?.[0] ?? '') + text + (/\s+$/.exec(last)?.[0] ?? '');
}

// Format dates and numbers in the active locale.
export const formatNumber = (value, options) => Number(value).toLocaleString(intlLocale(), options);
export const formatDate = (value, options) => new Date(value).toLocaleString(intlLocale(), options);
export const formatDay = (value, options) => new Date(value).toLocaleDateString(intlLocale(), options);
export const formatTime = (value, options) => new Date(value).toLocaleTimeString(intlLocale(), options);
// Use the selected currency and locale for monetary values.
// Keep decimals as strings to preserve precision. Return nonnumeric inputs unchanged.
export function formatCurrency(value, {currencyCode, notation} = {}) {
  const number = Number(value);
  if (value === null || value === undefined || typeof value === 'boolean' || String(value).trim() === '' || !Number.isFinite(number)) return String(value ?? '');
  const exact = typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()) ? value.trim() : number;
  try { return new Intl.NumberFormat(intlLocale(), {style: 'currency', currency: currencyCode, notation: notation === 'compact' ? 'compact' : 'standard'}).format(exact); }
  catch { return String(value); }
}

// Preserve the stored scale when formatting decimal values, including trailing zeros.
export function formatDecimal(value) {
  const match = typeof value === 'string' && /^-?\d+(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return formatNumber(value);
  const digits = Math.min(20, (match[1] || '').length);
  return new Intl.NumberFormat(intlLocale(), {minimumFractionDigits: digits, maximumFractionDigits: digits}).format(value.trim());
}

// Localize menu labels while keeping route, icon and permission identifiers stable.
export const navLabel = name => { if (!name) return name; const text = t(`nav.${name}`); return text === `nav.${name}` ? name : text; };

// Use consistent relative times across lists.
export function agoText(n, unit) {
  const s = n === 1 ? '' : 's';
  if (unit === 'second') return phrase`${n} second${s} ago`;
  if (unit === 'minute') return phrase`${n} minute${s} ago`;
  if (unit === 'hour') return phrase`${n} hour${s} ago`;
  return unit === 'day' ? phrase`${n} day${s} ago` : phrase`${n} month${s} ago`;
}
