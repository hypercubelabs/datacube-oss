// Inline messages, Brazilian Portuguese translations and startup language selection.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {parseAst} from 'rollup/parseAst';
import {phrase, phraseKey, loadPhrases, setLocale} from '../src/core/i18n.js';
import {rememberLocale, shouldReloadFor, startLocale} from '../src/core/start-locale.js';
import ptBR from '../src/core/phrases-pt-BR.js';

const src = new URL('../src/', import.meta.url).pathname;
const slots = text => [...new Set([...text.matchAll(/\{(\d+)[}|]/g)].map(m => m[1]))].sort();

test('inline phrases preserve substitutions in English and Brazilian Portuguese', async () => {
  setLocale('en');
  const name = 'vendas', two = 's', one = '';
  assert.equal(phrase`Delete ${name}?`, 'Delete vendas?');
  assert.equal(phrase('Run##noun'), 'Run');
  setLocale('pt-BR');
  await loadPhrases();
  assert.equal(phrase('Cancel'), 'Cancelar');
  assert.equal(phrase('Run'), 'Executar');
  assert.equal(phrase('Run##noun'), 'Execução');
  assert.equal(phrase(' Cancel '), ' Cancelar ', 'The spaces around are left');
  assert.equal(phrase`${2} minute${two} ago`, 'há 2 minutos');
  assert.equal(phrase`${1} minute${one} ago`, 'há 1 minuto');
  assert.equal(phrase('Texto que não está no catálogo'), 'Texto que não está no catálogo');
  assert.equal(phrase('constructor'), 'constructor');
  assert.equal(phrase(undefined), undefined);
  setLocale('en');
});

test('translated placeholders match the source and preserve HTML attributes', () => {
  const wrong = [];
  for (const [en, pt] of Object.entries(ptBR)) {
    if (!pt.trim()) wrong.push(`vazia: ${en}`);
    for (const slot of slots(pt)) if (!slots(en).includes(slot)) wrong.push(`posição {${slot}} a mais: ${en}`);
    // {n} English can disappear only when it was the plural mark (minute{1}); there the translation needs {n
    for (const slot of slots(en)) if (!slots(pt).includes(slot) && !new RegExp(`[a-z]\\{${slot}\\}`).test(en)) wrong.push(`falta {${slot}}: ${en}`);
    for (const mark of ['<', '>', '"']) if (pt.includes(mark) && !en.includes(mark)) wrong.push(`sobra ${mark}: ${en}`);
  }
  assert.deepEqual(wrong, []);
});

test('the inline catalog covers static screen text', () => {
  const missing = [];
  const visit = (node, file) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) visit(item, file); return; }
    let key;
    if (node.type === 'TaggedTemplateExpression' && node.tag.name === 'phrase') key = phraseKey(node.quasi.quasis.map(q => q.value.cooked));
    if (node.type === 'CallExpression' && node.callee.name === 'phrase' && node.arguments[0]?.type === 'Literal') key = phraseKey(node.arguments[0].value);
    // Two words or more without translation: either missing in the catalogue, or is a proper name (SAME).
    if (key && !Object.hasOwn(ptBR, key) && !SAME.has(key) && /[a-z]{3,} [a-z]{3,}/.test(key)) missing.push(`${file}: ${key}`);
    for (const [name, value] of Object.entries(node)) if (name !== 'type') visit(value, file);
  };
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (file.endsWith('.js') && !/phrases-|locale-/.test(entry.name)) visit(parseAst(fs.readFileSync(file, 'utf8')), path.relative(src, file));
    }
  };
  walk(src);
  assert.deepEqual([...new Set(missing)], []);
});
// System terms and permission levels are in English (I18N.md glossary).
const SAME = new Set([
  'Object type', 'Object types', 'Action type', 'Link type', '{0} action type{1} ({2})', '{0} link type{1} ({2})', 'Metric view', 'Metric views', 'Client secret', 'Service principal', 'Machine learning', 'Object storage', 'Visual data prep', 'Online stores', 'Can manage run'
]);

test('the app starts in the saved language and reloads at most once', () => {
  const make = () => { const data = new Map(); return {getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k)}; };
  const before = {local: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), session: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')};
  Object.defineProperty(globalThis, 'localStorage', {value: make(), configurable: true});
  Object.defineProperty(globalThis, 'sessionStorage', {value: make(), configurable: true});
  try {
    assert.equal(rememberLocale('pt-BR'), true);
    assert.equal(startLocale(), 'pt-BR');
    assert.equal(shouldReloadFor('en', 'pt-BR'), true, 'preference asks for another language: recharges');
    assert.equal(startLocale(), 'en');
    assert.equal(shouldReloadFor('en', 'pt-BR'), false, 'the second time does not recharge');
    assert.equal(shouldReloadFor('en', 'en'), false);
  } finally {
    for (const [name, value] of [['localStorage', before.local], ['sessionStorage', before.session]]) if (value) Object.defineProperty(globalThis, name, value); else delete globalThis[name];
  }
});

test('Object Explorer filter operator appears translated and remains stored in English', async () => {
  const {opsFor, opName} = await import('../src/services/dx-explore.js');
  setLocale('pt-BR');
  await loadPhrases();
  assert.deepEqual(opsFor({type: 'String'}), [['is', 'é'], ['is not', 'não é'], ['contains', 'contém']]);
  assert.deepEqual(opsFor({type: 'Date'}).map(([op]) => op), ['on', 'before', 'after', 'in month']);
  assert.equal(opName('='), '=');
  setLocale('en');
  assert.equal(opName('in month'), 'in month');
});
