// Installer (F4, DAT-189..191): versions and package, machine check, package progress, first-run screens
// guided and `datacube install --yes` end to end with the actual package and Docker dual distribution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createElement as h } from 'react';
import { render } from 'ink-testing-library';
import { Layout, humanBytes, validBind, validPort, validPublicUrl } from '../src/installer/layout.ts';
import { AccessKeyError, ReleaseSource, compareVersions, ensureBundle, fetchManifest } from '../src/installer/releases.ts';
import type { Manifest } from '../src/installer/releases.ts';
import { blocking, checkComputer } from '../src/installer/checks.ts';
import type { Probes } from '../src/installer/checks.ts';
import { parseLine, setupUrl } from '../src/installer/engine.ts';
import { Wizard } from '../src/installer/wizard.ts';
import type { WizardResult } from '../src/installer/wizard.ts';
import { run } from '../src/main.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'dc-inst-'));
const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const distribution = new URL('../../distribution/', import.meta.url).pathname;
const hex = (c: string) => c.repeat(64);
const release = {
  version: '0.2.0', published: '2026-11-01T00:00:00Z',
  images: { 'datacube-api': `ghcr.io/hypercubelabs/datacube-api@sha256:${hex('1')}`, 'datacube-gateway': `ghcr.io/hypercubelabs/datacube-gateway@sha256:${hex('2')}` },
  pull: { postgres: `postgres@sha256:${hex('4')}` },
  bytes: { 'datacube-api': 600_000_000, 'datacube-gateway': 200_000_000, postgres: 400_000_000 },
};

/** Real package (bundle.mjs) and a manifesto pointing at it. */
async function realBundle(): Promise<{ dir: string; manifest: Manifest }> {
  const { buildBundle } = await import('../../distribution/release/bundle.mjs' as string) as { buildBundle: (o: object) => { archive: { sha256: string; bytes: number } } };
  const dir = tmp();
  const b = buildBundle({ release, out: dir, archive: true });
  const manifest: Manifest = { schema: 1, latest: '0.2.0', bundle: { file: 'datacube-0.2.0.tar.gz', sha256: b.archive.sha256, bytes: b.archive.bytes }, downloadBytes: 1_200_000_000 };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return { dir, manifest };
}

async function serve(dir: string): Promise<{ url: string; close: () => void }> {
  const server = createServer((req, res) => {
    const file = join(dir, (req.url ?? '/').split('?')[0]!.replace(/^\/+/, ''));
    if (!existsSync(file)) { res.statusCode = 404; res.end(); return; }
    res.end(readFileSync(file));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

test('Versions: numerical order and preversion before final', () => {
  assert.ok(compareVersions('0.10.0', '0.9.3') > 0);
  assert.ok(compareVersions('0.3.0-rc.1', '0.3.0') < 0);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(validPort('8470'), 8470);
  assert.equal(validPort('80'), null);
  assert.equal(humanBytes(2_400_000_000), '2.4 GB');
});

test('progress milestones of the package', () => {
  assert.deepEqual(parseLine('::datacube-progress:: step download'), { kind: 'step', step: 'download' });
  assert.deepEqual(parseLine('::datacube-progress:: download postgres cached'), { kind: 'download', image: 'postgres', cached: true });
  assert.deepEqual(parseLine('::datacube-progress:: setup-ticket'), { kind: 'setup', required: true });
  assert.deepEqual(parseLine('::datacube-progress:: done http://127.0.0.1:8470'), { kind: 'done', url: 'http://127.0.0.1:8470' });
  assert.deepEqual(parseLine('Subindo o PostgreSQL...'), { kind: 'line', text: 'Subindo o PostgreSQL...' });
});

test('public versions do not consult or send credentials from another server', async () => {
  const layout = new Layout({ DATACUBE_ROOT: tmp() });
  const mirror = { DATACUBE_RELEASES_URL: 'https://mirror.example/releases' };
  layout.saveAccessKey('test-value', mirror);
  assert.equal(layout.accessKey(mirror), 'test-value');
  assert.equal(layout.accessKey({}), undefined);
  assert.equal(layout.accessKey({ DATACUBE_RELEASES_URL: 'https://other.example' }), undefined);
  const source = new ReleaseSource({}, 'test-value', async (url, options) => {
    assert.equal(url, 'https://datacube.hypercubelabs.xyz/releases/manifest.json');
    assert.equal(new Headers(options?.headers).has('authorization'), false);
    return new Response('', { status: 403 });
  });
  await assert.rejects(fetchManifest(source), (error: unknown) => error instanceof Error && !(error instanceof AccessKeyError));
});

test('Private versions in GitHub: keyless asks for the key; key reads the latest Release and downloads the file', async () => {
  const calls: { url: string; auth: string | null; accept: string | null }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    calls.push({ url, auth: headers.authorization ?? null, accept: headers.accept ?? null });
    if (!headers.authorization) return new Response('', { status: 404 });
    if (url.endsWith('/releases/latest')) return Response.json({ assets: [{ name: 'manifest.json', url: 'https://api.github.com/assets/1' }] });
    if (url === 'https://api.github.com/assets/1') return Response.json({ schema: 1, latest: '0.2.0', bundle: { file: 'datacube-0.2.0.tar.gz', sha256: hex('a'), bytes: 1 } });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  const repo = { DATACUBE_RELEASES_URL: 'github:example/datacube' };
  await assert.rejects(fetchManifest(new ReleaseSource(repo, undefined, fake)), AccessKeyError);
  const m = await fetchManifest(new ReleaseSource(repo, 'key-123', fake));
  assert.equal(m.latest, '0.2.0');
  assert.equal(calls.at(-1)!.accept, 'application/octet-stream');
  assert.ok(calls.filter(c => c.auth).every(c => c.auth === 'Bearer key-123'));
});

test('package: checks sha256 and opens in releases/<version>', async () => {
  const { dir, manifest } = await realBundle();
  const http = await serve(dir);
  try {
    const layout = new Layout({ DATACUBE_ROOT: tmp() });
    const source = new ReleaseSource({ DATACUBE_RELEASES_URL: http.url }, undefined);
    assert.deepEqual(await fetchManifest(source), manifest);
    const target = await ensureBundle(layout, manifest, source);
    assert.ok(existsSync(join(target, 'distribution/release.json')));
    assert.ok(existsSync(layout.script('0.2.0')));
    await assert.rejects(ensureBundle(new Layout({ DATACUBE_ROOT: tmp() }), { ...manifest, bundle: { ...manifest.bundle, sha256: hex('0') } }, source), /checksum|Checksum/i);
  } finally { http.close(); }
});

const probes = (over: Partial<{ docker: string; memory: number; disk: number; port: boolean }> = {}): Probes => ({
  docker(args) {
    const kind = over.docker ?? 'running';
    if (kind === 'missing') return { code: 127, out: '' };
    if (args[0] === 'version') return { code: 0, out: '28.5.1' };
    if (args[0] === 'info') return { code: kind === 'stopped' ? 1 : 0, out: '' };
    return { code: 0, out: kind === 'old' ? '2.10.0' : '2.38.2' };
  },
  freeMiB: () => over.memory ?? 6000,
  freeGiB: () => over.disk ?? 80,
  portFree: async () => over.port ?? true,
});
const req = { hostAvailableRamMiB: 1840, comfortRamMiB: 2944, diskFreeGiB: 6, composeMin: '2.20.0' };

test('conference: Docker, memory, disk and port', async () => {
  const opts = { port: 8470, folder: '/x' };
  assert.equal(blocking(await checkComputer(req, opts, probes())), false);
  assert.equal((await checkComputer(req, opts, probes({ docker: 'missing' }))).docker.kind, 'missing');
  assert.equal((await checkComputer(req, opts, probes({ docker: 'stopped' }))).docker.kind, 'stopped');
  assert.equal((await checkComputer(req, opts, probes({ docker: 'old' }))).docker.kind, 'compose-old');
  const low = await checkComputer(req, opts, probes({ memory: 1200 }));
  assert.equal(low.memory.status, 'warn');
  assert.equal(blocking(low), false, 'low memory only warns');
  assert.equal(blocking(await checkComputer(req, opts, probes({ port: false }))), true);
  assert.equal(blocking(await checkComputer(req, opts, probes({ disk: 2 }))), true);
});

// --- Screens of the first guided execution ------------------------------------------------------------

async function until(check: () => boolean, what: string, frame: () => string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`esperei demais por: ${what}\n--- tela ---\n${frame()}`);
    await new Promise(r => setTimeout(r, 15));
  }
}

function mountWizard(over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const root = tmp();
  const opened: string[] = [];
  let result: WizardResult | undefined;
  let adminCreated = false;
  // Doubles with loose guys: just what the screen uses.
  const props = {
    env: { DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: 'https://mirror.example/releases' }, reduceMotion: true, onExit: (r: WizardResult) => { result = r; },
    deps: {
      prepare: async () => ({ manifest: { schema: 1, latest: '0.2.0', bundle: { file: 'datacube-0.2.0.tar.gz', sha256: hex('a'), bytes: 1 }, downloadBytes: 2_400_000_000 }, releaseDir: root, requirements: req }),
      checkComputer: async (r: typeof req, o: { port: number; folder: string }) => checkComputer(r, o, probes()),
      installRun: async (_l: unknown, _s: unknown, _e: unknown, onEvent: (e: unknown) => void) => {
        for (const step of ['download', 'database', 'catalog', 'services', 'ready']) onEvent({ kind: 'step', step });
        onEvent({ kind: 'setup', required: true });
        return { code: 0, log: '' };
      },
      setupRequired: async () => !adminCreated,
      setupUrl: () => 'http://127.0.0.1:8470/auth/setup#setup=abc',
      open: (u: string) => opened.push(u),
      ...over,
    },
    ...extra,
  } as unknown as Parameters<typeof Wizard>[0];
  const view = render(h(Wizard, props));
  const frame = () => strip(view.lastFrame());
  return { view, frame, opened, root, result: () => result, createAdmin: () => { adminCreated = true; } };
}

test('first run: boas-vindas → conference → installation → administrator in browser → ready', async () => {
  const w = mountWizard({}, { signIn: async () => 'ana@example.org' });
  await until(() => w.frame().includes('How do you want to use Datacube?'), 'boas-vindas', w.frame);
  assert.match(w.frame(), /› 1\. Install on this computer/);
  assert.match(w.frame(), /2\. Connect to an existing Datacube/);
  w.view.stdin.write('\r');
  await until(() => w.frame().includes('Everything is ready.'), 'conferência', w.frame);
  assert.match(w.frame(), /✓ Docker 28\.5\.1 is running/);
  assert.match(w.frame(), /about 2\.4 GB/);
  w.view.stdin.write('1');
  await until(() => w.frame().includes('Create the administrator'), 'tela do administrador', w.frame);
  assert.deepEqual(w.opened, ['http://127.0.0.1:8470/auth/setup#setup=abc'], 'open the browser by yourself');
  assert.match(w.frame(), /never typed in the terminal/);
  w.createAdmin();
  await until(() => w.frame().includes('Datacube is ready'), 'pronto', w.frame, 8000);
  assert.match(w.frame(), /ana@example\.org · administrator/);
  assert.match(w.frame(), /Keep the recovery key/);
  w.view.stdin.write('\r');
  await until(() => w.result() === 'start', 'entra na conversa', w.frame);
});

test('first run: "connect to an existing Datacube" goes back to the usual login', async () => {
  const w = mountWizard();
  await until(() => w.frame().includes('How do you want'), 'boas-vindas', w.frame);
  w.view.stdin.write('2');
  await until(() => w.result() === 'connect', 'conectar', w.frame);
});

test('first run: without Docker offers the official page and check again', async () => {
  const w = mountWizard({ checkComputer: async (r: typeof req, o: { port: number; folder: string }) => checkComputer(r, o, probes({ docker: 'missing' })) });
  await until(() => w.frame().includes('How do you want'), 'boas-vindas', w.frame);
  w.view.stdin.write('1');
  await until(() => w.frame().includes('Docker is not installed'), 'sem Docker', w.frame);
  assert.match(w.frame(), /Open the Docker download page/);
  assert.match(w.frame(), /I installed it, check again/);
  assert.doesNotMatch(w.frame(), /Install now/);
});

test('first execution: little memory lets to be warned; busy door asks for another', async () => {
  const w = mountWizard({ checkComputer: async (r: typeof req, o: { port: number; folder: string }) => checkComputer(r, o, probes({ memory: 1200, port: o.port !== 8470 })) });
  await until(() => w.frame().includes('How do you want'), 'boas-vindas', w.frame);
  w.view.stdin.write('1');
  await until(() => w.frame().includes('is already in use'), 'porta ocupada', w.frame);
  w.view.stdin.write('1');
  await until(() => w.frame().includes('Port for the local address'), 'pede a porta', w.frame);
  for (let i = 0; i < 4; i++) w.view.stdin.write('\x7f');
  for (const ch of '8490') { w.view.stdin.write(ch); await new Promise(r => setTimeout(r, 5)); }
  w.view.stdin.write('\r');
  await until(() => w.frame().includes('Memory: 1.2 GB free (needs 1.8 GB)'), 'memória baixa', w.frame);
  assert.match(w.frame(), /Install anyway/);
  assert.match(w.frame(), /http:\/\/127\.0\.0\.1:8490 is free/);
});

test('first run: private versions ask for the key and do not show it on screen', async () => {
  let calls = 0;
  const w = mountWizard({
    prepare: async (layout: Layout, env: Record<string, string>) => {
      calls++;
      if (!layout.accessKey(env)) throw new AccessKeyError('no key');
      return { manifest: { schema: 1, latest: '0.2.0', bundle: { file: 'x', sha256: hex('a'), bytes: 1 } }, releaseDir: '/x', requirements: req };
    },
  });
  await until(() => w.frame().includes('How do you want'), 'boas-vindas', w.frame);
  w.view.stdin.write('1');
  await until(() => w.frame().includes('Access key'), 'pede a chave', w.frame);
  for (const ch of 'test-value') { w.view.stdin.write(ch); await new Promise(r => setTimeout(r, 5)); }
  assert.doesNotMatch(w.frame(), /test-value/);
  assert.match(w.frame(), /••••••••••/);
  w.view.stdin.write('\r');
  await until(() => w.frame().includes('Everything is ready.'), 'segue com a chave', w.frame);
  assert.equal(calls, 2);
  assert.equal(new Layout({ DATACUBE_ROOT: w.root }).accessKey({ DATACUBE_RELEASES_URL: 'https://mirror.example/releases' }), 'test-value');
});

// --- datacube install --yes, end to end with the real package --------------------------

test('datacube install --yes: download the package, climb through the package script without building anything and save the state', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { dir } = await realBundle();
  const http = await serve(dir);
  const root = tmp();
  const log = join(root, 'docker.log');
  const fakeDocker = join(distribution, 'test/fixtures/fake-docker');
  chmodSync(join(fakeDocker, 'docker'), 0o755);
  // The identity engine runs inside the Docker (double here): its configuration comes ready, as in the distribution tests.
  const { setupFixture } = await import('../../distribution/test/lib/setup.mjs' as string) as { setupFixture: (home: string) => void };
  setupFixture(join(root, 'home'));
  const facts = join(root, 'facts.txt');
  writeFileSync(facts, 'docker_present=yes\ndocker_reachable=yes\ncompose_version=2.38.2\nvm_memory_mib=7800\nhost_available_mib=5000\ndisk_free_gib=40\nport_busy=no\nport_ours=no\ndocker_arch=amd64\nos_kind=linux\n');
  const env = {
    ...process.env, PATH: `${fakeDocker}:${process.env.PATH}`, DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: http.url,
    DATACUBE_DOCTOR_FACTS: facts, FAKE_DOCKER_LOG: log, FAKE_IMAGE_MISSING: '1', FAKE_EXEC_STDOUT: 'false',
  };
  let out = '', err = '';
  try {
    const port = 18000 + Math.floor(Math.random() * 2000);
    const code = await run(['install', '--yes', '--port', String(port), '--project', 'datacube-teste'], { stdout: s => { out += s; }, stderr: s => { err += s; }, env, stdin: process.stdin, isTTY: false });
    assert.equal(code, 0, out + err);
    assert.match(out, new RegExp(`Datacube is running at http://127\\.0\\.0\\.1:${port}`));
    const state = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
    assert.equal(state.version, '0.2.0');
    assert.equal(state.port, port);
    assert.equal(state.project, 'datacube-teste', 'another Compose project, next to an existing installation');
    const calls = readFileSync(log, 'utf8').split('\n');
    assert.ok(calls.some(c => c.includes('datacube-teste')), 'scripts use the chosen project');
    assert.ok(calls.includes(`tag ${release.images['datacube-api']} datacube-api:local`));
    assert.ok(!calls.some(c => / build /.test(` ${c} `)), 'Nothing is built');
    assert.ok(existsSync(join(root, 'home', 'installation.json')), 'DATACUBE_HOME is in <root>/home');
  } finally { http.close(); }
  void spawnSync;
});

test('datacube setup install (Windows window): installs without questions, writes the progress in a file and saves the key', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { dir } = await realBundle();
  const http = await serve(dir);
  const root = tmp();
  const log = join(root, 'docker.log');
  const fakeDocker = join(distribution, 'test/fixtures/fake-docker');
  chmodSync(join(fakeDocker, 'docker'), 0o755);
  const { setupFixture } = await import('../../distribution/test/lib/setup.mjs' as string) as { setupFixture: (home: string) => void };
  setupFixture(join(root, 'home'));
  const facts = join(root, 'facts.txt');
  writeFileSync(facts, 'docker_present=yes\ndocker_reachable=yes\ncompose_version=2.38.2\nvm_memory_mib=7800\nhost_available_mib=5000\ndisk_free_gib=40\nport_busy=no\nport_ours=no\ndocker_arch=amd64\nos_kind=linux\n');
  const env = {
    ...process.env, PATH: `${fakeDocker}:${process.env.PATH}`, DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: http.url, DATACUBE_RELEASES_TOKEN: 'chave-de-teste',
    DATACUBE_DOCTOR_FACTS: facts, FAKE_DOCKER_LOG: log, FAKE_IMAGE_MISSING: '1', FAKE_EXEC_STDOUT: 'false',
  };
  const progress = join(root, 'progress.txt');
  try {
    const port = 18000 + Math.floor(Math.random() * 2000);
    let out = '', err = '';
    const code = await run(['setup', 'install', '--progress-file', progress, '--port', String(port)], { stdout: s => { out += s; }, stderr: s => { err += s; }, env, stdin: process.stdin, isTTY: false });
    assert.equal(code, 0, out + err);
    assert.equal(readFileSync(progress, 'utf8').trim(), `done|http://127.0.0.1:${port}`, 'administrator already exists (double): opens address');
    assert.equal(JSON.parse(readFileSync(join(root, 'credentials.json'), 'utf8')).releasesToken, 'chave-de-teste');
    assert.equal(JSON.parse(readFileSync(join(root, 'state.json'), 'utf8')).project, `datacube-${port}`);
  } finally { http.close(); }
});

test('setup window (Mac Installer): the page checks, installs and ends at the administrator address', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { startSetupWindow } = await import('../src/installer/setup-window.ts');
  const { dir } = await realBundle();
  const http = await serve(dir);
  const root = tmp();
  const fakeDocker = join(distribution, 'test/fixtures/fake-docker');
  chmodSync(join(fakeDocker, 'docker'), 0o755);
  const { setupFixture } = await import('../../distribution/test/lib/setup.mjs' as string) as { setupFixture: (home: string) => void };
  setupFixture(join(root, 'home'));
  const facts = join(root, 'facts.txt');
  writeFileSync(facts, 'docker_present=yes\ndocker_reachable=yes\ncompose_version=2.38.2\nvm_memory_mib=7800\nhost_available_mib=5000\ndisk_free_gib=40\nport_busy=no\nport_ours=no\ndocker_arch=arm64\nos_kind=macos\n');
  const env = {
    ...process.env, PATH: `${fakeDocker}:${process.env.PATH}`, DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: http.url,
    DATACUBE_DOCTOR_FACTS: facts, FAKE_DOCKER_LOG: join(root, 'docker.log'), FAKE_IMAGE_MISSING: '1', FAKE_EXEC_STDOUT: 'false', HOME: root, SHELL: '/bin/zsh',
  };
  const probes = { docker: (a: string[]) => ({ code: 0, out: a[0] === 'compose' ? '2.38.2' : '28.5.1' }), freeMiB: () => 8000, freeGiB: () => 40, portFree: async () => true };
  const launched: string[][] = [];
  const w = await startSetupWindow({ env, probes, open: () => {}, launch: (c, a) => launched.push([c, ...a]) });
  const base = new URL(w.url);
  const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(new URL(path, w.url), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const page = await fetch(w.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Welcome to Datacube/);
    assert.equal((await fetch(`${base.origin}/`)).status, 404, 'without the path code, nothing responds');
    const port = 18000 + Math.floor(Math.random() * 2000);
    const check = await (await post('api/check', { port })).json() as { ready: boolean; key: string; items: { id: string; status: string }[] };
    assert.equal(check.ready, true);
    assert.equal(check.key, 'ok', 'common address of versions does not ask key');
    assert.deepEqual(check.items.map(i => i.id), ['docker', 'memory', 'disk', 'port']);
    assert.equal((await fetch(new URL('api/check', w.url), { method: 'POST', body: '{}' })).status, 415, 'POST only with JSON (another site does not call without CORS)');
    assert.equal((await post('api/install', { port, cli: true })).status, 202);
    let p: { phase: string; url?: string; error?: string } = { phase: 'installing' };
    for (let i = 0; i < 300 && p.phase === 'installing'; i++) {
      await new Promise(r => setTimeout(r, 100));
      p = await (await fetch(new URL('api/progress', w.url))).json() as typeof p;
    }
    assert.equal(p.phase, 'done', JSON.stringify(p));
    assert.equal(p.url, `http://127.0.0.1:${port}`, 'administrator already exists (double): opens address');
    assert.equal(JSON.parse(readFileSync(join(root, 'state.json'), 'utf8')).port, port);
    await post('api/action', { do: 'start-docker' });
    if (process.platform === 'darwin') assert.deepEqual(launched.at(-1), ['open', '-a', 'Docker']);
  } finally { w.close(); http.close(); }
  await w.closed;
});

test('setup window: key refused back as "wrong" and strange Host is refused', async () => {
  const { startSetupWindow, checkItems, dockerDownloadUrl } = await import('../src/installer/setup-window.ts');
  const root = tmp();
  const fake = createServer((_req, res) => { res.statusCode = 401; res.end(); });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  const probes = { docker: () => ({ code: 127, out: '' }), freeMiB: () => 8000, freeGiB: () => 40, portFree: async () => true };
  // Github address: with a fake API is not possible; a common address that responds 401 drops to AccessKeyError in the same way.
  const env = { ...process.env, DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}` };
  const w = await startSetupWindow({ env, probes, open: () => {} });
  try {
    const r = await (await fetch(new URL('api/check', w.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ port: 8470, key: 'chave-errada' }) })).json() as { key: string; ready: boolean; items: { kind?: string }[] };
    assert.equal(r.key, 'wrong');
    assert.equal(r.ready, false, 'without Docker does not follow');
    assert.equal(r.items[0]!.kind, 'missing');
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const u = new URL(w.url);
      const req = request({ host: '127.0.0.1', port: u.port, path: u.pathname, headers: { host: 'evil.example:80' } }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  } finally { w.close(); fake.close(); }
  assert.match(dockerDownloadUrl('darwin', 'arm64'), /mac\/main\/arm64\/Docker\.dmg$/);
  const items = checkItems({ docker: { status: 'ok', kind: 'running', version: '28' }, memory: { status: 'warn', freeMiB: 900 }, disk: { status: 'ok', freeGiB: 40 }, port: { status: 'fail', port: 8470 } }, { hostAvailableRamMiB: 1840, comfortRamMiB: 2944, diskFreeGiB: 6, composeMin: '2.20.0' }, 8470);
  assert.equal(items.ready, true, 'Low memory and busy door do not lock: the door changes on the next screen');
  assert.equal(items.items[3]!.status, 'warn');
});

test('macOS memory: free + inactive + speculative vm_stat', async () => {
  const { darwinAvailableMiB } = await import('../src/installer/checks.ts');
  const out = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               10000.\nPages active:                            50000.\nPages inactive:                          20000.\nPages speculative:                        2000.\n';
  assert.equal(darwinAvailableMiB(out), Math.floor((32000 * 16384) / 1048576));
  assert.equal(darwinAvailableMiB('nada'), null);
});

test('setup install: refused key turns a clear error line to the window', async () => {
  const root = tmp();
  const progress = join(root, 'progress.txt');
  const fake = createServer((_req, res) => { res.statusCode = 404; res.end(); });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  try {
    const code = await run(['setup', 'install', '--progress-file', progress], { stdout: () => {}, stderr: () => {}, env: { ...process.env, DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: url }, stdin: process.stdin, isTTY: false });
    assert.notEqual(code, 0);
    assert.match(readFileSync(progress, 'utf8'), /^error\|Could not reach the Datacube downloads/);
  } finally { fake.close(); }
});

test('setup check: one line per item for the Setup window (missing Docker lock, busy door only warns)', async () => {
  const { checkLines } = await import('../src/installer/setup-bridge.ts');
  const req = { hostAvailableRamMiB: 1840, comfortRamMiB: 2944, diskFreeGiB: 6, composeMin: '2.20.0' };
  const lines = checkLines({ docker: { status: 'fail', kind: 'missing' }, memory: { status: 'ok', freeMiB: 8000 }, disk: { status: 'ok', freeGiB: 40 }, port: { status: 'fail', port: 8470 } }, req, 8470);
  assert.deepEqual(lines.map(l => l.split('|').slice(0, 2).join('|')), ['docker|fail', 'memory|ok', 'disk|ok', 'port|fail', 'ready|fail']);
  assert.equal(lines[0], 'docker|fail|Docker is not installed|missing');
  const ok = checkLines({ docker: { status: 'ok', kind: 'running', version: '27.3.1' }, memory: { status: 'ok', freeMiB: 8000 }, disk: { status: 'ok', freeGiB: 40 }, port: { status: 'fail', port: 8470 } }, req, 8470);
  assert.equal(ok.at(-1), 'ready|ok|', 'busy door does not lock: the person changes the address on the next screen');
});

test('Setup bar: download walks bytes and other steps have fixed slice', async () => {
  const { progressPercent } = await import('../src/installer/setup-bridge.ts');
  assert.equal(progressPercent('download', 0, 100), 2);
  assert.equal(progressPercent('download', 50, 100), 36);
  assert.equal(progressPercent('download', 100, 100), 70);
  assert.equal(progressPercent('services', 0, 0), 88);
});

test('new installation in another port gains own design of Compose (never recreates 8470 installation)', async () => {
  const { newState } = await import('../src/installer/installer.ts');
  const layout = new Layout({ DATACUBE_ROOT: tmp() });
  assert.equal(newState(layout, '0.2.0').project, 'datacube');
  assert.equal(newState(layout, '0.2.0', { port: 8471 }).project, 'datacube-8471');
  assert.equal(newState(new Layout({ DATACUBE_ROOT: tmp(), DATACUBE_PROJECT: 'outro' }), '0.2.0', { port: 8471 }).project, 'outro');
});

const manifestWith = (latest: string, cli?: string, body = 'novo') => ({ schema: 1, latest, bundle: { file: `datacube-${latest}.tar.gz`, sha256: hex('b'), bytes: 1 },
  ...(cli ? { cli: { version: cli, file: 'datacube.mjs', sha256: createHash('sha256').update(body).digest('hex') } } : {}) });

function installDatacube(env: Record<string, string>, version: string) {
  const layout = new Layout(env);
  mkdirSync(join(layout.release(version), 'distribution', 'cli'), { recursive: true });
  writeFileSync(layout.script(version), '');
  layout.writeState({ schema: 1, version, port: 8470, project: 'datacube', installedAt: '2026-11-01T00:00:00Z' });
  return layout;
}

test('New version warning: who has only CLI is warned when manifest.cli.version is larger; equal does not warn; one query per day', async () => {
  const { updateNotice } = await import('../src/installer/notice.ts');
  const env = { DATACUBE_ROOT: tmp(), DATACUBE_RELEASES_URL: 'https://releases.example', DATACUBE_RELEASES_TOKEN: 'k' };
  let calls = 0, manifest = manifestWith('0.5.0', '0.5.0');
  const fake = (async () => { calls++; return Response.json(manifest); }) as unknown as typeof fetch;
  const now = Date.parse('2026-11-02T00:00:00Z');
  assert.equal(await updateNotice({ ...env, DATACUBE_NO_UPDATE_CHECK: '1' }, now, fake, '0.4.0'), null, 'variable off');
  assert.equal(calls, 0);
  assert.equal(await updateNotice(env, now, fake, '0.4.0'), '0.5.0');
  assert.equal(await updateNotice(env, now + 60_000, fake, '0.4.0'), '0.5.0');
  assert.equal(calls, 1, 'keep the consultation for one day');
  assert.equal(await updateNotice(env, now + 60_000, fake, '0.5.0'), null, 'CLI already in the version of the manifest');
  manifest = manifestWith('0.6.0', '0.6.0');
  assert.equal(await updateNotice(env, now + 25 * 3600_000, fake, '0.5.0'), '0.6.0');
  assert.equal(calls, 2, 'After a day, consult again');
  const quiet = (async () => { throw new Error('without network'); }) as unknown as typeof fetch;
  assert.equal(await updateNotice({ ...env, DATACUBE_ROOT: tmp() }, now, quiet, '0.4.0'), null, 'without net, silence');
});

test('new version warning: with Datacube installed, its version also counts', async () => {
  const { updateNotice } = await import('../src/installer/notice.ts');
  const env = { DATACUBE_ROOT: tmp(), DATACUBE_RELEASES_URL: 'https://releases.example', DATACUBE_RELEASES_TOKEN: 'k' };
  installDatacube(env, '0.2.0');
  const fake = (async () => Response.json(manifestWith('0.3.0', '0.4.0'))) as unknown as typeof fetch;
  assert.equal(await updateNotice(env, Date.now(), fake, '0.4.0'), '0.3.0', 'CLI in catch up, Datacube behind');
});

test('datacube update without installed Datacube swaps only CLI', async () => {
  const root = tmp();
  mkdirSync(join(root, 'cli'), { recursive: true });
  writeFileSync(join(root, 'cli', 'datacube.mjs'), 'velho');
  let cliVersion = '9.0.0';
  const server = createServer((req, res) => {
    if (req.url === '/manifest.json') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(manifestWith('9.0.0', cliVersion))); } else res.end('novo');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, DATACUBE_RELEASES_TOKEN: 'k' };
  try {
    let out = '', err = '';
    const io = { stdout: (x: string) => { out += x; }, stderr: (x: string) => { err += x; }, env, stdin: process.stdin, isTTY: false };
    assert.equal(await run(['update', '--yes'], io), 0, out + err);
    assert.match(out, /CLI updated to 9\.0\.0\. Restart datacube\./);
    assert.equal(readFileSync(join(root, 'cli', 'datacube.mjs'), 'utf8'), 'novo');
    assert.equal(existsSync(join(root, 'state.json')), false, 'Nothing of Datacube has been touched');
    out = ''; cliVersion = '0.1.0';
    assert.equal(await run(['update', '--yes'], io), 0, out + err);
    const { CLI_VERSION } = await import('../src/version.ts');
    assert.ok(out.includes(`Already up to date (${CLI_VERSION}).`), out);
  } finally { server.close(); }
});

// A fake nodejs.org "Node": the package on this platform with a bin/node that just says the version, and his SHASUMS256.
function fakeNode(version: string, sum?: string) {
  const dir = tmp(), top = `node-v${version}`, name = `${top}-${process.platform}-${process.arch}.tar.gz`;
  mkdirSync(join(dir, top, 'bin'), { recursive: true });
  writeFileSync(join(dir, top, 'bin', 'node'), `#!/bin/sh\necho v${version}\n`, { mode: 0o755 });
  assert.equal(spawnSync('tar', ['-czf', name, top], { cwd: dir }).status, 0);
  const body = readFileSync(join(dir, name));
  const files: Record<string, Buffer | string> = { [name]: body, 'SHASUMS256.txt': `${sum ?? createHash('sha256').update(body).digest('hex')}  ${name}\n` };
  return (url: string): Response | null => url.startsWith(`https://nodejs.org/dist/v${version}/`) ? new Response(files[url.split('/').pop() as string] as never) : null;
}
function rootWithRuntime(version: string) {
  const root = tmp();
  mkdirSync(join(root, 'cli')); writeFileSync(join(root, 'cli', 'datacube.mjs'), 'velho');
  mkdirSync(join(root, 'runtime', `node-v${version}`, 'bin'), { recursive: true });
  symlinkSync(`node-v${version}`, join(root, 'runtime', 'node'));
  return root;
}

test('datacube update changes the CLI Node: checks SHASUMS256, does not send the key to nodejs.org and if it does not check, the previous one stays', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { updateRuntimeNode } = await import('../src/installer/releases.ts');
  const layout = new Layout({ DATACUBE_ROOT: rootWithRuntime('24.22.1') });
  const manifest = { ...manifestWith('0.5.0', '0.5.0'), node: { version: '24.24.0' } } as Manifest;
  const link = () => readlinkSync(join(layout.root, 'runtime', 'node'));
  const bad = fakeNode('24.24.0', hex('0'));
  await assert.rejects(updateRuntimeNode(layout, manifest, (async (u: string) => bad(u)) as never), /checksum/);
  assert.equal(link(), 'node-v24.22.1');
  const good = fakeNode('24.24.0');
  const headers: unknown[] = [];
  const doFetch = (async (u: string, init?: RequestInit) => { headers.push(init?.headers); return good(u); }) as never;
  assert.equal(await updateRuntimeNode(layout, manifest, doFetch), true);
  assert.equal(spawnSync(join(layout.root, 'runtime', 'node', 'bin', 'node'), { encoding: 'utf8' }).stdout, 'v24.24.0\n');
  assert.deepEqual(headers, [undefined, undefined]);
  assert.equal(await updateRuntimeNode(layout, manifest, doFetch), false, 'It\'s already on the table.');
  assert.equal(await updateRuntimeNode(layout, { ...manifest, node: { version: '24.22.3' } }, doFetch), false, 'Never turn back');
});

test('datacube update on Windows: swaps node.exe and only the version in the launcher, and save the previous one to the uninstaller', async () => {
  const { updateRuntimeNode } = await import('../src/installer/releases.ts');
  const root = tmp(), layout = new Layout({ DATACUBE_ROOT: root });
  mkdirSync(join(root, 'bin')); mkdirSync(join(root, 'runtime', 'node-v24.22.1'), { recursive: true });
  const launcher = (v: string) => `@echo off\r\nset "DATACUBE_ROOT=D:\\dc"\r\n"%~dp0..\\runtime\\node-v${v}\\node.exe" "%~dp0..\\cli\\datacube.mjs" %*\r\n`;
  writeFileSync(join(root, 'bin', 'datacube.cmd'), launcher('24.22.1'));
  const exe = Buffer.from('exe'), sum = createHash('sha256').update(exe).digest('hex');
  const doFetch = (async (u: string) => new Response(u.endsWith('SHASUMS256.txt') ? `${sum}  win-x64/node.exe\n` : u === 'https://nodejs.org/dist/v24.24.0/win-x64/node.exe' ? exe : null)) as never;
  assert.equal(await updateRuntimeNode(layout, { ...manifestWith('0.5.0'), node: { version: '24.24.0' } } as Manifest, doFetch, 'win32', 'x64'), true);
  assert.equal(readFileSync(join(root, 'bin', 'datacube.cmd'), 'utf8'), launcher('24.24.0'));
  assert.equal(readFileSync(join(root, 'runtime', 'node-v24.24.0', 'node.exe'), 'utf8'), 'exe');
  assert.ok(existsSync(join(root, 'runtime', 'node-v24.22.1')));
});

test('datacube update --auto on: when opening, CLI and Node will change themselves and the warning will disappear; off, just warn', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { updateNotice } = await import('../src/installer/notice.ts');
  const root = rootWithRuntime('24.22.1');
  const env = { DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: 'https://releases.example', DATACUBE_RELEASES_TOKEN: 'k' };
  const node = fakeNode('24.24.0');
  const fake = (async (u: string) => node(u) ?? (u.endsWith('/manifest.json') ? Response.json({ ...manifestWith('9.0.0', '9.0.0'), node: { version: '24.24.0' } }) : new Response('novo'))) as never;
  const cli = () => readFileSync(join(root, 'cli', 'datacube.mjs'), 'utf8');
  assert.equal(await updateNotice(env, Date.now(), fake, '0.5.6'), '9.0.0');
  assert.equal(cli(), 'velho');
  const io = { stdout: () => {}, stderr: () => {}, env, stdin: process.stdin, isTTY: false };
  assert.equal(await run(['update', '--auto', 'talvez'], io) === 0, false);
  assert.equal(await run(['update', '--auto', 'on'], io), 0);
  assert.equal(await updateNotice(env, Date.now(), fake, '0.5.6'), null);
  assert.equal(cli(), 'novo');
  assert.equal(readlinkSync(join(root, 'runtime', 'node')), 'node-v24.24.0');
  assert.equal(await updateNotice(env, Date.now(), fake, '0.5.6'), null, 'the same session does not warn again');
});

test('Uninstall: If script fails, project containers exit by Compose label', async () => {
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { removeProjectContainers } = await import('../src/installer/installer.ts');
  const dir = mkdtempSync(join(tmpdir(), 'dc-docker-'));
  const log = join(dir, 'log'), state = join(dir, 'state');
  writeFileSync(state, 'c1 c2');
  // fake docker: list c1 c2 to the rm, then nothing.
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\necho "$*" >> '${log}'\ncase "$1" in ps) cat '${state}';; rm) : > '${state}';; volume) [ "$2" = ls ] && echo v1;; esac\n`, { mode: 0o755 });
  assert.equal(removeProjectContainers('datacube-8480', true, join(dir, 'docker')), true);
  const calls = readFileSync(log, 'utf8');
  assert.match(calls, /ps -aq --filter label=com\.docker\.compose\.project=datacube-8480/);
  assert.match(calls, /rm -f c1 c2/);
  assert.match(calls, /volume rm -f v1/);
  assert.equal(removeProjectContainers('datacube-8480', false, join(dir, 'nao-existe')), false);
});

test('home address: only http(s) with name or IPv4; archive of package decides the address CLI shows and opens', () => {
  assert.equal(validPublicUrl('http://datacube.server.example.invalid:8470/'), 'http://datacube.server.example.invalid:8470');
  assert.equal(validPublicUrl('http://192.168.15.3:8470'), 'http://192.168.15.3:8470');
  assert.equal(validPublicUrl('https://dc.example.invalid:443'), 'https://dc.example.invalid');
  for (const bad of ['http://Dc.example.invalid', 'http://dc.example.invalid/x', 'ftp://dc.example.invalid', 'http://dc.example.invalid:70000', 'http://[::1]:8470', 'dc.example.invalid:8470'])
    assert.equal(validPublicUrl(bad), null, bad);
  assert.equal(validBind('0.0.0.0'), '0.0.0.0'); assert.equal(validBind('100.124.91.9'), '100.124.91.9'); assert.equal(validBind('256.0.0.1'), null);
  const root = mkdtempSync(join(tmpdir(), 'dc-address-'));
  const layout = new Layout({ DATACUBE_ROOT: root });
  assert.equal(layout.publicUrl(8470), 'http://127.0.0.1:8470');
  layout.writeAddress('http://datacube.server.example.invalid:8470', '0.0.0.0');
  assert.match(readFileSync(layout.addressFile, 'utf8'), /^DATACUBE_PUBLIC_URL=http:\/\/datacube\.server\.example\.invalid:8470\nDATACUBE_BIND=0\.0\.0\.0\n$/m);
  assert.equal(layout.publicUrl(8470), 'http://datacube.server.example.invalid:8470');
  assert.equal(layout.publicUrl(8470, { DATACUBE_PUBLIC_URL: 'http://192.168.15.3:8470' }), 'http://192.168.15.3:8470', 'environment wins file, as in datacube.sh');
  mkdirSync(join(layout.home, 'secrets'), { recursive: true });
  writeFileSync(join(layout.home, 'secrets', 'browser_setup_ticket'), JSON.stringify({ token: 'abc_DEF-1' }));
  assert.equal(setupUrl(layout, 8470, {}), 'http://datacube.server.example.invalid:8470/auth/setup#setup=abc_DEF-1');
  layout.writeAddress(null);
  assert.equal(existsSync(layout.addressFile), false);
  assert.equal(layout.publicUrl(8470), 'http://127.0.0.1:8470');
});

test('Apple chip: CLI triples the memory limits of the package already published (minimum 384 MB), once, and only in arm64', async () => {
  const { adaptReleaseForEmulation, raiseLimits } = await import('../src/installer/emulation.ts');
  assert.equal(raiseLimits('  x:\n    mem_limit: 128m\n    memswap_limit: 128m\n    image: a\n'), '  x:\n    mem_limit: 384m\n    memswap_limit: 384m\n    image: a\n');
  assert.equal(raiseLimits('    mem_limit: 768m\n    memswap_limit: 1g\n'), '    mem_limit: 2304m\n    memswap_limit: 3072m\n');
  const release = tmp();
  mkdirSync(join(release, 'distribution', 'compose', 'services'), { recursive: true });
  mkdirSync(join(release, 'distribution', 'cli'), { recursive: true });
  const file = join(release, 'distribution', 'compose', 'services', 'dispatcher.yaml');
  writeFileSync(file, 'services:\n  runtime-register:\n    mem_limit: 128m\n    memswap_limit: 128m\n');
  writeFileSync(join(release, 'distribution', 'cli', 'datacube.sh'), '#!/bin/sh\n');
  assert.equal(adaptReleaseForEmulation(release, 'x64'), false, 'Intel: Nothing changes');
  assert.match(readFileSync(file, 'utf8'), /mem_limit: 128m/);
  assert.equal(adaptReleaseForEmulation(release, 'arm64'), true);
  assert.match(readFileSync(file, 'utf8'), /mem_limit: 384m\n    memswap_limit: 384m/);
  assert.equal(adaptReleaseForEmulation(release, 'arm64'), false, 'once (marker)');
  assert.match(readFileSync(file, 'utf8'), /mem_limit: 384m/, 'not triple again');
  const novo = tmp();
  mkdirSync(join(novo, 'distribution', 'compose', 'services'), { recursive: true });
  mkdirSync(join(novo, 'distribution', 'cli'), { recursive: true });
  writeFileSync(join(novo, 'distribution', 'compose', 'services', 'a.yaml'), '    mem_limit: 128m\n');
  writeFileSync(join(novo, 'distribution', 'cli', 'datacube.sh'), 'emulation_override() { :; }\n');
  assert.equal(adaptReleaseForEmulation(novo, 'arm64'), false, 'new package already does alone in datacube.sh');
});

test('Apple chip: CPU and healthcheck deadlines off in the published package, also where memory has already been set', async () => {
  const { adaptReleaseForEmulation, relaxHealth } = await import('../src/installer/emulation.ts');
  assert.equal(
    relaxHealth('    cpus: 0.25\n    healthcheck:\n      interval: 15s\n      timeout: 3s\n      retries: 6\n      start_period: 20s\n'),
    '    cpus: 1.0\n    healthcheck:\n      interval: 15s\n      timeout: 15s\n      retries: 12\n      start_period: 60s\n',
  );
  assert.equal(relaxHealth('    cpus: 1.0\n      timeout: 10s\n      retries: 30\n'), '    cpus: 2.0\n      timeout: 50s\n      retries: 60\n');
  // Package adjusted only in memory (before this change): receives the second part without tripling memory again.
  const release = tmp();
  const compose = join(release, 'distribution', 'compose');
  mkdirSync(join(compose, 'services'), { recursive: true });
  mkdirSync(join(release, 'distribution', 'cli'), { recursive: true });
  writeFileSync(join(release, 'distribution', 'cli', 'datacube.sh'), '#!/bin/sh\n');
  writeFileSync(join(compose, '.emulacao'), 'x\n');
  const file = join(compose, 'services', 'egress-notifications.yaml');
  writeFileSync(file, '    mem_limit: 384m\n    cpus: 0.25\n    healthcheck:\n      timeout: 3s\n      retries: 6\n');
  assert.equal(adaptReleaseForEmulation(release, 'arm64'), true);
  assert.equal(readFileSync(file, 'utf8'), '    mem_limit: 384m\n    cpus: 1.0\n    healthcheck:\n      timeout: 15s\n      retries: 12\n');
  assert.equal(adaptReleaseForEmulation(release, 'arm64'), false, 'once');
});

test('Apple chip: login conference at the end of the published package setup repeats instead of giving up on the first', async () => {
  const { adaptReleaseForEmulation, retrySignInCheck } = await import('../src/installer/emulation.ts');
  const line = `  required=$(dc exec -T api node -e 'fetch("http://gateway:8080/auth/state", {headers:{host:"127.0.0.1:"+process.argv[1]},signal:AbortSignal.timeout(10000)}).then(async r=>{if(!r.ok)throw Error();process.stdout.write("x")}).catch(()=>process.exit(1))' "$DATACUBE_PORT") || fail 'Datacube did not become ready for sign-in.'`;
  const sh = `open_browser_setup() {\n${line}\n  url=x\n}\n`;
  const out = retrySignInCheck(sh);
  assert.match(out, /until required=\$\(dc exec -T api node -e 'const q=require\("http"\)\.get\(\{host:"gateway",port:8080,path:"\/auth\/state",headers:\{host:"127\.0\.0\.1:"\+process\.argv\[1\]\},timeout:30000\}.*' "\$DATACUBE_PORT"\); do\n/);
  assert.doesNotMatch(out, /fetch\(/, 'Node\'s fetish ignores Host and gateway refuses');
  assert.match(out, /\[ "\$sign_in_try" -lt 30 \] \|\| fail 'Datacube did not become ready for sign-in\.'\n    sleep 10\n  done\n  url=x/);
  assert.equal(retrySignInCheck(out), out, 'once');
  const release = tmp();
  const compose = join(release, 'distribution', 'compose');
  mkdirSync(join(compose, 'services'), { recursive: true });
  mkdirSync(join(release, 'distribution', 'cli'), { recursive: true });
  writeFileSync(join(release, 'distribution', 'cli', 'datacube.sh'), '#!/bin/sh\n');
  writeFileSync(join(release, 'distribution', 'cli', 'browser.sh'), sh);
  writeFileSync(join(compose, '.emulacao'), 'x\n');
  writeFileSync(join(compose, '.emulacao-2'), 'x\n');
  assert.equal(adaptReleaseForEmulation(release, 'arm64'), true, 'package already adjusted in memory and healthcheck still receives the new conference');
  assert.equal(readFileSync(join(release, 'distribution', 'cli', 'browser.sh'), 'utf8'), out);
  assert.equal(adaptReleaseForEmulation(release, 'arm64'), false);
});

test('first slow climb (Apple chip): setup that quits the login conference runs again and ends', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { installRun, newState, setRetryWaitMs, slowStart } = await import('../src/installer/installer.ts');
  const root = tmp();
  const env = { DATACUBE_ROOT: root, PATH: process.env.PATH };
  const layout = new Layout(env);
  const cli = join(layout.release('0.5.6'), 'distribution', 'cli');
  mkdirSync(cli, { recursive: true });
  const count = join(root, 'count');
  writeFileSync(join(cli, 'datacube.sh'), `n=$(cat '${count}' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '${count}'\nif [ $n -lt 2 ]; then echo 'datacube: Datacube did not become ready for sign-in.' >&2; exit 1; fi\necho '::datacube-progress:: setup-ready'\n`);
  setRetryWaitMs(50);
  try {
    const r = await installRun(layout, newState(layout, '0.5.6', { port: 18999 }), env, () => {});
    assert.equal(r.code, 0);
    assert.equal(readFileSync(count, 'utf8').trim(), '2', 'Turned the setup twice');
    assert.ok(existsSync(layout.setupDoneFile), 'mark the complete installation');
  } finally { setRetryWaitMs(180_000); }
  const log = join(root, 'outro.log');
  writeFileSync(log, 'datacube: o .env tem uma linha inválida.\n');
  assert.equal(slowStart(log), false, 'configuration error does not repeat');
});

// --- Datacube "Update" button (Settings › Advanced, DAT-331) ---------------------------------------------------------

test('datacube address://: Only the exact format is valid; Windows log and Mac app never receive the raw link', async () => {
  const { ticketOf, registerLink, unregisterLink, macScript, WINDOWS_SCRIPT } = await import('../src/installer/link.ts');
  const ticket = 'aB3_-'.padEnd(43, 'x');
  assert.equal(ticketOf(`datacube://update?ticket=${ticket}`), ticket);
  assert.equal(ticketOf(`datacube://update/?ticket=${ticket}`), ticket, 'browser can set bar');
  for (const bad of [`datacube://update?ticket=${ticket}&x=1`, `datacube://update?ticket=${ticket}" & calc`, `datacube://run?ticket=${ticket}`, 'datacube://update?ticket=curto', '', `https://update?ticket=${ticket}`]) assert.equal(ticketOf(bad), null, bad);

  const layout = new Layout({ DATACUBE_ROOT: join(tmp(), "pasta d'água") });
  const calls: string[][] = [];
  const run = (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return true; };
  assert.equal(registerLink(layout, 'win32', run), false, 'without launcher (npm CLI) does not register');
  mkdirSync(layout.bin, { recursive: true });
  for (const f of ['datacube', 'datacube.cmd']) writeFileSync(join(layout.bin, f), '');
  assert.equal(registerLink(layout, 'linux', run), false);
  assert.equal(calls.length, 0);

  assert.equal(registerLink(layout, 'win32', run, { SystemRoot: 'C:\\Windows' }), true);
  assert.deepEqual(calls.at(-1), ['reg.exe', 'add', 'HKCU\\Software\\Classes\\datacube\\shell\\open\\command', '/ve', '/d', `"C:\\Windows\\System32\\wscript.exe" //B //Nologo "${layout.bin}\\datacube-link.vbs" "%1"`, '/f']);
  assert.match(WINDOWS_SCRIPT, /\^datacube:\/\/update\/\?\\\?ticket=\(\[A-Za-z0-9_-\]\{43\}\)\$/);
  assert.match(WINDOWS_SCRIPT, /open-link " & found\(0\)\.SubMatches\(0\)/, 'only the ticket goes to cmd');
  const before = calls.length;
  assert.equal(registerLink(layout, 'win32', run), true);
  assert.equal(calls.length, before, 'already registered: does not redo');
  unregisterLink(layout, 'win32', run);
  assert.deepEqual(calls.at(-1), ['reg.exe', 'delete', 'HKCU\\Software\\Classes\\datacube', '/f']);

  assert.equal(registerLink(layout, 'darwin', run), true);
  assert.ok(calls.some(c => c[0] === '/usr/bin/codesign'), 'local signature after changing Info.plist');
  // The command that the Mac app runs, rated by a real shell with a malicious link.
  const script = macScript(layout);
  assert.match(script, /quoted form of theLink/);
  if (process.platform !== 'win32') {
    const out = join(layout.root, 'saida');
    writeFileSync(join(layout.bin, 'datacube'), `#!/bin/sh\nprintf '%s|' "$DATACUBE_ROOT" "$@" > '${out.replaceAll("'", "'\\''")}'\n`);
    chmodSync(join(layout.bin, 'datacube'), 0o755);
    const literal = /do shell script "((?:[^"\\]|\\.)*)"/.exec(script)![1]!.replaceAll('\\"', '"').replaceAll('\\\\', '\\');
    spawnSync('sh', ['-c', `${literal}'datacube://update?ticket=$(id);x'`]);
    assert.equal(readFileSync(out, 'utf8'), `${layout.root}|open-link|datacube://update?ticket=$(id);x|`);
  }
});

/** Fake package: the package script records each call and fails the `up` of the specified version. */
function fakeRelease(layout: Layout, version: string): void {
  mkdirSync(join(layout.release(version), 'distribution', 'cli'), { recursive: true });
  writeFileSync(layout.script(version), `#!/bin/sh\necho "${version} $1" >> "$DATACUBE_HOME/chamadas"\nif [ "$1" = up ]; then echo "::datacube-progress:: step download"; echo "::datacube-progress:: step database"; sleep 0.3; fi\ncat "$DATACUBE_HOME/updates/status.json" >> "$DATACUBE_HOME/andamento"\n[ "$1 ${version}" != "up $FALHA" ]\n`);
}

test('Update button: registered request runs the same update; without it nothing happens; fails back to previous version and screen knows', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const { registry } = await import('../src/main.ts');
  assert.ok(registry.some(c => c.path[0] === 'open-link'));
  const ticket = 't'.repeat(43);
  let answer: { status: number; body: unknown } = { status: 404, body: {} };
  const claims: string[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/manifest.json') { res.end(JSON.stringify({ ...manifestWith('0.6.0'), notesUrl: 'https://datacube.example.invalid/news' })); return; }
    let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { claims.push(`${req.method} ${req.url} ${body}`); res.statusCode = answer.status; res.end(JSON.stringify(answer.body)); });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  const env: Record<string, string | undefined> = { ...process.env, DATACUBE_ROOT: tmp(), DATACUBE_RELEASES_URL: `http://127.0.0.1:${port}`, DATACUBE_RELEASES_TOKEN: 'k' };
  const layout = new Layout(env);
  fakeRelease(layout, '0.5.6'); fakeRelease(layout, '0.6.0');
  mkdirSync(join(layout.home, 'updates'), { recursive: true });
  writeFileSync(join(layout.home, 'installation.json'), '{}');
  layout.writeState({ schema: 1, version: '0.5.6', port, project: 'datacube', installedAt: '2026-12-01T00:00:00Z' });
  const link = (address: string, extra: Record<string, string> = {}) => run(['open-link', address], { stdout: () => {}, stderr: () => {}, env: { ...env, ...extra }, stdin: process.stdin, isTTY: false });
  const status = () => JSON.parse(readFileSync(layout.updateStatusFile, 'utf8'));
  const calls = () => existsSync(join(layout.home, 'chamadas')) ? readFileSync(join(layout.home, 'chamadas'), 'utf8').trim().split('\n') : [];
  try {
    assert.notEqual(await link('datacube://update?ticket=x'), 0);
    assert.equal(claims.length, 0, 'wrong format or query');
    assert.notEqual(await link(`datacube://update?ticket=${ticket}`), 0);
    assert.deepEqual(claims, [`POST /v1/installation/update-requests/claim {"ticket":"${ticket}"}`]);
    assert.deepEqual(calls(), [], 'No registered request does nothing');

    answer = { status: 200, body: { id: 'u', action: 'check' } };
    assert.equal(await link(`datacube://update?ticket=${ticket}`), 0);
    assert.equal(status().latest, '0.6.0'); assert.equal(status().notesUrl, 'https://datacube.example.invalid/news');
    assert.deepEqual(calls(), [], 'check not update');

    answer = { status: 200, body: { id: 'u', action: 'update' } };
    writeFileSync(join(layout.root, 'update.lock'), String(process.pid));
    assert.notEqual(await link(`datacube://update?ticket=${ticket}`), 0, 'once a time');
    assert.deepEqual(calls(), []);
    writeFileSync(join(layout.root, 'update.lock'), '999999999');

    assert.notEqual(await link(`datacube://update?ticket=${ticket}`, { FALHA: '0.6.0' }), 0);
    assert.deepEqual(calls(), ['0.5.6 backup', '0.6.0 up', '0.5.6 up']);
    assert.equal(layout.readState()!.version, '0.5.6');
    assert.deepEqual({ ...status().run, updatedAt: '' }, { from: '0.5.6', to: '0.6.0', state: 'failed', step: 'rollback', rolledBack: true, updatedAt: '' });

    assert.equal(await link(`datacube://update?ticket=${ticket}`), 0);
    assert.equal(layout.readState()!.version, '0.6.0');
    assert.deepEqual({ ...status().run, updatedAt: '' }, { from: '0.5.6', to: '0.6.0', state: 'done', step: 'restart', rolledBack: false, updatedAt: '' });
    const seen = readFileSync(join(layout.home, 'andamento'), 'utf8').trim().split('\n').map(l => JSON.parse(l).run).map(r => `${r.state} ${r.step}`);
    assert.deepEqual(seen, ['running backup', 'running restart', 'running rollback', 'running backup', 'running restart']);
    assert.ok(!existsSync(join(layout.root, 'update.lock')));
    assert.ok(!readFileSync(join(layout.logs, 'link.log'), 'utf8').includes(ticket), 'the ticket doesn\'t go to the register');
  } finally { server.close(); }
});
