// install.sh (F4, DAT-193 installer): download the CLI from the manifest, check sha256, create the launcher in <root>/bin and save the key
// only for the user. No network: Node 24 "already installed" is the Node of these tests and the versions come from a local server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { hasShell, tempDir } from './lib/cli.mjs';
import { distribution } from './lib/load.mjs';

const skip = (!hasShell || process.platform === 'win32') && 'sh do macOS/Linux';
const script = `${distribution}install/install.sh`;

async function release(files) {
  const server = createServer((req, res) => {
    const name = req.url.replace(/^\/+/, '');
    if (!(name in files)) { res.statusCode = 404; return res.end(); }
    res.end(files[name]);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

function runInstall(env) {
  return new Promise(resolve => {
    const child = spawn('sh', [script], { env: { ...process.env, DATACUBE_NO_MODIFY_PATH: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}

function rootWithNode() {
  const root = join(tempDir(), 'dc');
  mkdirSync(join(root, 'runtime/node-v24.24.0/bin'), { recursive: true });
  symlinkSync(process.execPath, join(root, 'runtime/node-v24.24.0/bin/node'));
  return root;
}

const cli = "console.log('datacube from bundle ' + process.argv.slice(2).join(' '));\n";
const sha = createHash('sha256').update(cli).digest('hex');
const manifest = (s = sha) => JSON.stringify({ schema: 1, latest: '0.2.0', bundle: { file: 'datacube-0.2.0.tar.gz', sha256: 'a'.repeat(64), bytes: 1 }, cli: { version: '0.1.0', file: 'datacube-cli-0.1.0.mjs', sha256: s } }, null, 2);

test('install.sh verifies and installs the CLI and launcher and runs the control check', { skip }, async () => {
  const http = await release({ 'manifest.json': manifest(), 'datacube-cli-0.1.0.mjs': cli });
  try {
    const root = rootWithNode();
    const r = await runInstall({ DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: http.url });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /✔ Datacube CLI successfully installed!/);
    assert.match(r.stdout, /Version: {2}0\.1\.0/);
    assert.equal(readFileSync(join(root, 'cli/datacube.mjs'), 'utf8'), cli);
    const launcher = join(root, 'bin/datacube');
    assert.equal(statSync(launcher).mode & 0o111, 0o111);
    const out = await new Promise(resolve => { const c = spawn(launcher, ['version']); let o = ''; c.stdout.on('data', d => { o += d; }); c.on('close', () => resolve(o)); });
    assert.equal(out, 'datacube from bundle version\n');
    assert.ok(!existsSync(join(root, 'credentials.json')), 'public address: no key saved');
  } finally { http.close(); }
});

test('install.sh rejects an invalid CLI checksum', { skip }, async () => {
  const http = await release({ 'manifest.json': manifest('b'.repeat(64)), 'datacube-cli-0.1.0.mjs': cli });
  try {
    const root = rootWithNode();
    const r = await runInstall({ DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: http.url });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /checksum mismatch/);
    assert.ok(!existsSync(join(root, 'bin/datacube')));
  } finally { http.close(); }
});

test('install.sh explains private release access without credentials or a terminal', { skip }, async () => {
  const root = rootWithNode();
  const child = spawn('setsid', ['sh', script], { env: { ...process.env, DATACUBE_ROOT: root, DATACUBE_RELEASES_URL: 'github:example/datacube', DATACUBE_RELEASES_TOKEN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  const status = await new Promise(resolve => child.on('close', resolve));
  assert.notEqual(status, 0);
  assert.match(stderr, /access key/);
});

test('install.ps1 uses ASCII without a BOM for Windows PowerShell 5.1', () => {
  const bytes = readFileSync(`${distribution}install/install.ps1`);
  assert.ok(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf), 'without BOM');
  assert.ok(bytes.every(b => b < 0x80), 'ASCII only (without BOM, 5.1 reads the local file as ANSI)');
});
