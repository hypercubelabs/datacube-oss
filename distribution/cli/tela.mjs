// Build the frontend locally for the development gateway during dev atualizar and up.
// Usage: node tela.mjs <checkout> <installation-directory> [--forcar]
//
// tela-build holds the Dockerfile inputs and node_modules. Run npm ci when dependencies change.
// nginx serves tela at /usr/share/nginx/html. The gateway image supplies /maps/.
// Publish assets before index.html and remove old assets last.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [repo, home, ...flags] = process.argv.slice(2);
if (!repo || !home) { console.error('use: node tela.mjs <checkout> <pasta-da-instalation> [--forcar]'); process.exit(64); }
const forcar = flags.includes('--forcar');
const source = join(repo, 'frontend');
const work = join(home, 'tela-build', 'frontend');
const out = join(home, 'tela');
const t0 = Date.now();
const lap = (what) => console.log(`  [tela] ${what}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
const sha = (...files) => { const h = createHash('sha256'); for (const f of files) h.update(readFileSync(f)); return h.digest('hex').slice(0, 16); };
const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: false });
  if (r.status !== 0) { console.error(`screen: failed: ${cmd} ${args.join(' ')} (${r.status ?? r.error?.message} code)`); process.exit(1); }
};

// 1. Same entries that gateway.Dockerfile copies for the `frontend` stage (and nothing but them).
mkdirSync(work, { recursive: true });
const copy = (from, to = from, { clean = false } = {}) => {
  const a = join(source, from), b = join(work, to);
  if (!existsSync(a)) throw new Error(`no checkout entry: frontend/${from}`);
  if (clean) rmSync(b, { recursive: true, force: true });
  mkdirSync(join(b, '..'), { recursive: true });
  cpSync(a, b, { recursive: true, force: true });
};
for (const f of ['package.json', 'package-lock.json', 'index.html', 'vite.config.js']) copy(f);
copy('src', 'src', { clean: true });
rmSync(join(work, 'public', 'auth-assets'), { recursive: true, force: true });
for (const f of ['auth.css', 'theme.js', 'auth-i18n.js', 'auth-login.js']) copy(`public/auth-assets/${f}`);
for (const f of ['tokens.css', 'brand.css']) copy(`src/styles/${f}`, `public/auth-assets/${f}`);
for (const f of ['logo-light.svg', 'logo-dark.svg']) copy(`src/assets/brand/${f}`, `public/auth-assets/${f}`);
copy('public/favicon.svg');
for (const d of ['public/vendor', 'public/ingestion', 'public/maps', 'public/assets', 'public/agents', 'public/ai-gateway']) copy(d);
for (const f of ['instrument-sans-latin.woff2', 'instrument-sans-latin-ext.woff2', 'jetbrains-mono-latin.woff2', 'jetbrains-mono-latin-ext.woff2', 'InstrumentSans-OFL.txt', 'JetBrainsMono-OFL.txt', 'LICENSE.md']) copy(`public/fonts/${f}`);
lap('entradas copiadas');

// 2. Dependencies: `npm ci` only when the package-lock (or manifesto) changed since the last npm ci.
const depsHash = sha(join(work, 'package.json'), join(work, 'package-lock.json'));
const depsStamp = join(work, 'node_modules', '.datacube-deps');
const installed = existsSync(depsStamp) ? readFileSync(depsStamp, 'utf8') : '';
if (installed !== depsHash) {
  console.log('[screen] New package-lock (or first time): npm ci...');
  rmSync(join(work, 'node_modules'), { recursive: true, force: true });
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: work, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error('screen: npm ci failed.'); process.exit(1); }
  writeFileSync(depsStamp, depsHash);
  lap('npm ci');
}

// 3. Build.
rmSync(join(work, 'dist'), { recursive: true, force: true });
run(process.execPath, [join(work, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], work);
lap('vite build');

// 4. Secure publication. maps/ is left out (is from the basemap stage of the gateway image, copied to the folder by CLI).
const dist = join(work, 'dist');
mkdirSync(out, { recursive: true });
const publish = (name) => cpSync(join(dist, name), join(out, name), { recursive: true, force: true });
const entries = readdirSync(dist).filter((n) => n !== 'maps' && n !== 'index.html');
for (const n of entries) publish(n);
if (existsSync(join(dist, 'index.html'))) publish('index.html'); // Finally, it only points to assets that already exist.
const keep = new Set(existsSync(join(dist, 'assets')) ? readdirSync(join(dist, 'assets')) : []);
if (existsSync(join(out, 'assets'))) for (const n of readdirSync(join(out, 'assets'))) if (!keep.has(n)) rmSync(join(out, 'assets', n), { recursive: true, force: true });
lap('publicada');
