// The palette is edited directly in tokens.css. This command only checks the themes.
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const light = new Map();
const dark = new Map();
for (const [, theme, block] of source.matchAll(/:root(\[data-theme="dark"\])?\s*\{([^}]*)\}/g)) {
  for (const [, name, value] of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    (theme ? dark : light).set(name, value);
  }
}
for (const [name, values] of [['claro', light], ['escuro', dark]]) {
  for (const key of ['--bg', '--surface', '--text', '--border', '--focus', '--brand-signal', '--on-signal']) {
    if (!values.has(key)) throw new Error('Falta ' + key + ' no tema ' + name);
  }
  const effective = new Map([...light, ...values]);
  const resolved = new Set();
  function verify(key, chain = []) {
    if (resolved.has(key)) return;
    if (!effective.has(key) || chain.includes(key)) {
      throw new Error('Invalid token in theme ' + name + ' em ' + [...chain, key].join(' → '));
    }
    for (const [, ref] of effective.get(key).matchAll(/var\((--[\w-]+)\)/g)) verify(ref, [...chain, key]);
    resolved.add(key);
  }
  for (const key of effective.keys()) verify(key);
  console.log('Tema ' + name + ' com ' + resolved.size + ' tokens verificados.');
}
