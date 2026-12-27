// DAT-208: Each connector of Tess has provider icon and the asset file exists.
// Read the source of the service (it imports the store, which requires window) instead of importing it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const src = readFileSync(new URL('../src/services/genie-one.js', import.meta.url), 'utf8');
const names = [...src.match(/ONE_CONNECTORS=\[([\s\S]*?)\n\];/)[1].matchAll(/^\s*\['([^']+)'/gm)].map(m => m[1]);
const icons = Object.fromEntries([...src.match(/ONE_CONNECTOR_ICONS=\{([^}]*)\}/)[1].matchAll(/'([^']+)':'([^']+)'/g)].map(m => [m[1], m[2]]));

test('list of connectors read', () => assert.equal(names.length, 7));

test('every connector has icon and the file exists in public', () => {
  for (const name of names) {
    const icon = icons[name];
    assert.ok(icon, `${name} without icon`);
    assert.match(icon, /^\/assets\/agents\/mcp-[a-z0-9_]+\.(svg|png)$/);
    assert.ok(existsSync(fileURLToPath(new URL(`../public${icon}`, import.meta.url))), `${name}: Asset ${icon} does not exist`);
  }
});

test('page draws icon of each line', () => {
  const page = readFileSync(new URL('../src/pages/genie-one-connectors.js', import.meta.url), 'utf8');
  assert.match(page, /<img class="one-brand" src="\$\{esc\(item\.icon\)\}"/);
});
