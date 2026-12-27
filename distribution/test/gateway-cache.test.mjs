// Front cache on gateway (nginx): the new screen appears after each update without Ctrl+Shift+R.
// index.html and hashless files always revalidate; only Vite hash file in /assets/ has long and immutable cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const conf = readFileSync(new URL('../compose/config/nginx.conf', import.meta.url), 'utf8');
const block = (head) => {
  const start = conf.indexOf(head);
  assert.ok(start >= 0, `${head} missing`);
  return conf.slice(start, conf.indexOf('\n    }', start));
};
const mapBody = conf.match(/map \$uri \$dc_asset_cache \{([\s\S]*?)\n  \}/)?.[1] ?? '';
const [, hashedPattern, longValue] = mapBody.match(/"~([^"]+)"\s+"([^"]+)"/) ?? [];
const defaultValue = mapBody.match(/default\s+"([^"]+)"/)?.[1];
const hashed = new RegExp(hashedPattern ?? '(?!)');
const cacheFor = (uri) => (hashed.test(uri) ? longValue : defaultValue);

test('index.html always revalidates, including SPA fallbacks', () => {
  const root = block('    location / {');
  assert.match(root, /add_header Cache-Control no-cache always;/);
  assert.match(root, /try_files \$uri \$uri\/ \/index\.html;/);
  assert.ok(!/max-age|immutable|expires/.test(root), 'no long cache at the root');
  assert.ok(!/etag off/.test(conf), 'ETag stays tuned for revalidation');
});

test('hashed Vite assets are immutable for one year', () => {
  assert.equal(longValue, 'public, max-age=31536000, immutable');
  for (const uri of ['/assets/index-AbC123_x.js', '/assets/index-D4e5F6g7.css', '/assets/maplibre-gl-Zk3_-9aB.js', '/assets/instrument-sans-Qw3rTy12.woff2']) assert.equal(cacheFor(uri), longValue, uri);
  assert.match(block('    location /assets/ {'), /add_header Cache-Control \$dc_asset_cache always;/);
});

test('unhashed files and files outside assets avoid long-term caching', () => {
  assert.equal(defaultValue, 'no-cache');
  for (const uri of ['/assets/app.js', '/assets/fonts/DMSans-variable.woff2', '/assets/agents/logo-12345678.svg', '/assets/index-AbC.js', '/index.html', '/favicon.svg', '/auth-assets/auth.css', '/fonts/jetbrains-mono-latin.woff2', '/vendor/lib-AbC123_x.js']) assert.equal(cacheFor(uri), 'no-cache', uri);
  // Every appearance of max-age on the gateway is that of the hashed asset map or map (PMTiles, 1 day).
  const longOnes = conf.split('\n').filter(line => /max-age=(\d+)/.test(line) && Number(line.match(/max-age=(\d+)/)[1]) > 86400);
  assert.equal(longOnes.length, 1, 'long cache only on the map of asset with hash');
});

test('cached locations repeat security headers overridden by add_header', () => {
  for (const head of ['    location /assets/ {', '    location / {']) {
    const text = block(head);
    for (const header of ['Referrer-Policy', 'X-Content-Type-Options', 'X-Frame-Options', 'Content-Security-Policy']) assert.ok(text.includes(header), `${head} repete ${header}`);
  }
});

test('API and authentication routes inherit no-store', () => {
  assert.match(conf, /server \{[\s\S]*?add_header Cache-Control no-store always;/);
  for (const head of ['    location /v1 {', '    location /auth/ {']) assert.ok(!/Cache-Control/.test(block(head)), `${head} herda no-store`);
});

// DAT-209: the old front cannot come from service worker or file without hash loaded by index.
const frontend = (path) => readFileSync(new URL('../../frontend/' + path, import.meta.url), 'utf8');

test('the frontend uses the Vite entry point without registering a service worker', () => {
  const index = frontend('index.html');
  assert.deepEqual([...index.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]), ['/src/app.js']);
  assert.deepEqual([...index.matchAll(/<link[^>]*href="([^"]+)"/g)].map(m => m[1]), ['/vendor/datacube-theme.css', '/favicon.svg']);
  // The theme does not pass through Vite and runs out of hash: it is worth because only /assets/ has long cache and the rest is checked for each load.
  assert.match(block('    location / {'), /add_header Cache-Control no-cache always;/);
  assert.ok(!/serviceWorker/.test(frontend('src/app.js')), 'no service worker on boot');
  assert.ok(!/manifest/.test(index));
});

test('development publishes index.html last using the gateway nginx configuration', () => {
  const tela = readFileSync(new URL('../cli/tela.mjs', import.meta.url), 'utf8');
  assert.ok(tela.indexOf("publish(n)") < tela.indexOf("publish('index.html')"));
  assert.match(readFileSync(new URL('../compose/services/gateway.yaml', import.meta.url), 'utf8'), /config\/nginx\.conf/);
  assert.match(readFileSync(new URL('../compose/dev.yaml', import.meta.url), 'utf8'), /tela:\/usr\/share\/nginx\/html:ro/);
});
