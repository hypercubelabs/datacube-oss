// Datacube for Mac (distribution/setup/macos/): Datacube.app and the executable that prepares Node and calls CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildApp, infoPlist } from '../setup/macos/build.mjs';
import { nodeVersion } from '../setup/build.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'dc-mac-'));
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

/** A lie "Node" on a .tar.gz like nodejs.org: record the arguments and end. */
function fakeNode(dir, calls) {
  const top = join(dir, `node-v${nodeVersion()}-darwin-${arch}`);
  mkdirSync(join(top, 'bin'), { recursive: true });
  writeFileSync(join(top, 'bin', 'node'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\n[ "$2" = open ] && exit 1\nexit 0\n`, { mode: 0o755 });
  const archive = join(dir, 'node.tar.gz');
  const r = spawnSync('tar', ['-czf', archive, '-C', dir, `node-v${nodeVersion()}-darwin-${arch}`]);
  assert.equal(r.status, 0);
  return archive;
}

test('the macOS app bundle includes metadata, executable, Node, CLI, license and branding', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'datacube.mjs'), '// cli');
  const app = buildApp({ version: '9.9.9', arch, nodeTarGz: fakeNode(dir, join(dir, 'calls')), cliFile: join(dir, 'datacube.mjs'), out: dir });
  const res = join(app, 'Contents', 'Resources');
  for (const f of ['datacube.mjs', 'LICENSE', 'datacube.icns', 'logo-dark.svg', 'logo-light.svg', `node-darwin-${arch}.tar.gz`]) assert.ok(existsSync(join(res, f)), f);
  const exe = join(app, 'Contents', 'MacOS', 'Datacube');
  assert.ok(statSync(exe).mode & 0o100, 'executable');
  assert.match(readFileSync(exe, 'utf8'), new RegExp(`NODE_VERSION=${nodeVersion().replaceAll('.', '\\.')}`));
  assert.equal(spawnSync('sh', ['-n', exe]).status, 0, 'syntax of sh');
  const plist = infoPlist('9.9.9');
  assert.match(plist, /<key>CFBundleExecutable<\/key><string>Datacube<\/string>/);
  assert.match(plist, /<key>CFBundleShortVersionString<\/key><string>9\.9\.9<\/string>/);
  assert.equal(readFileSync(join(res, 'datacube.icns')).subarray(0, 4).toString(), 'icns');
});

test('first launch installs Node and CLI under ~/.datacube and opens Setup in the browser', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const dir = tmp();
  const calls = join(dir, 'calls');
  writeFileSync(join(dir, 'datacube.mjs'), '// cli');
  const app = buildApp({ version: '9.9.9', arch, nodeTarGz: fakeNode(dir, calls), cliFile: join(dir, 'datacube.mjs'), out: dir });
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { PATH: process.env.PATH, HOME: home };
  const exe = join(app, 'Contents', 'MacOS', 'Datacube');
  assert.equal(spawnSync('sh', [exe], { env }).status, 0);
  for (let i = 0; i < 50 && !existsSync(calls); i++) await new Promise(r => setTimeout(r, 100));
  const root = join(home, '.datacube');
  assert.ok(existsSync(join(root, 'runtime', `node-v${nodeVersion()}`, 'bin', 'node')), 'Node in the same place as install.sh');
  assert.equal(readFileSync(join(root, 'cli', 'datacube.mjs'), 'utf8'), '// cli');
  assert.match(readFileSync(join(root, 'bin', 'datacube'), 'utf8'), /runtime\/node\/bin\/node" ".*cli\/datacube\.mjs"/);
  assert.match(readFileSync(calls, 'utf8'), /Resources\/datacube\.mjs setup window --assets .*Resources/);

  // Installation that stopped in the middle (state.json without setup-done): Opens the Setup again, never the hidden open.
  writeFileSync(join(root, 'state.json'), '{"schema":1,"version":"0.5.6","port":8470,"project":"datacube"}');
  writeFileSync(calls, '');
  assert.equal(spawnSync('sh', [exe], { env }).status, 0);
  for (let i = 0; i < 50 && !readFileSync(calls, 'utf8'); i++) await new Promise(r => setTimeout(r, 100));
  assert.match(readFileSync(calls, 'utf8'), /setup window/);

  // A CLI that has updated itself does not go back when the same app opens again.
  writeFileSync(join(root, 'cli', 'datacube.mjs'), '// cli nova');
  assert.equal(spawnSync('sh', [exe], { env }).status, 0);
  assert.equal(readFileSync(join(root, 'cli', 'datacube.mjs'), 'utf8'), '// cli nova');
});

test('Apple silicon receives emulation overrides while amd64 uses native defaults', { skip: process.platform === 'win32' && 'sh' }, () => {
  const dist = new URL('../', import.meta.url).pathname;
  const fn = readFileSync(join(dist, 'cli', 'datacube.sh'), 'utf8').match(/^emulation_override\(\) \{[\s\S]*?^\}$/m)?.[0];
  assert.ok(fn, 'emulation_override existe');
  const run = arch => {
    const home = tmp();
    const r = spawnSync('sh', ['-c', `get_fact() { echo unknown; }\n${fn}\nemulation_override`], { encoding: 'utf8', env: { ...process.env, DIST_DIR: dist, DATACUBE_HOME: home, DATACUBE_DOCKER_ARCH: arch } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.equal(run('amd64'), '');
  const file = run('arm64');
  const yaml = readFileSync(file, 'utf8');
  assert.match(yaml, /\n  runtime-register:\n    mem_limit: 384m\n    memswap_limit: 384m\n/, 'the one who died with 128 MB on Mac');
  assert.match(yaml, /\n  postgres:\n    mem_limit: 2304m\n/);
  assert.match(yaml, /\n  dispatcher:\n    environment:\n      DATACUBE_ADAPTER_MEMORY_BYTES: "536870912"\n    mem_limit: 1152m\n/, 'Iceberg under Rosetta');
  assert.equal(yaml.match(/DATACUBE_ADAPTER_MEMORY_BYTES/g)?.length, 1, 'only the dispatcher gets this override');
  const services = readdirSync(join(dist, 'compose', 'services')).filter(f => f.endsWith('.yaml'));
  const limits = services.map(f => readFileSync(join(dist, 'compose', 'services', f), 'utf8').match(/^ {4}mem_limit:/gm)?.length ?? 0).reduce((a, b) => a + b, 0);
  assert.equal(yaml.match(/^ {4}mem_limit:/gm)?.length, limits, 'Every roof of the services/*.yaml enters the override');
  // The notification gateway (0.25 CPU, 3 s healthcheck) was given as sick on Mac: CPU x4 and off-times.
  assert.match(yaml, /\n  egress-notifications:\n    mem_limit: 384m\n    memswap_limit: 384m\n    cpus: 1\.00\n    healthcheck:\n      timeout: 15s\n      retries: 12\n/);
});

test('isolated removal preserves data and backups and stops cleanup on CLI failure', { skip: process.platform === 'win32' }, () => {
  const home = tmp();
  const root = join(home, 'instalação');
  for (const d of ['home/backups', 'bin', 'cli', 'runtime']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'home/backups/keep'), 'dados de teste');
  writeFileSync(join(root, 'home/installation.json'), 'identidade');
  writeFileSync(join(root, 'state.json'), '{}');
  const cmd = join(root, 'bin/datacube');
  writeFileSync(cmd, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const args = [fileURLToPath(new URL('../setup/macos/remove.sh', import.meta.url))];
  const env = { ...process.env, HOME: home, DATACUBE_ROOT: root };
  assert.notEqual(spawnSync('sh', args, { env }).status, 0);
  assert.ok(existsSync(cmd));
  writeFileSync(cmd, '#!/bin/sh\n[ "$*" = "uninstall --yes" ] || exit 1\nrm "$DATACUBE_ROOT/state.json"\n');
  assert.equal(spawnSync('sh', args, { env }).status, 0);
  assert.equal(existsSync(cmd), false);
  assert.equal(readFileSync(join(root, 'home/backups/keep'), 'utf8'), 'dados de teste');
  assert.equal(readFileSync(join(root, 'home/installation.json'), 'utf8'), 'identidade');
});
