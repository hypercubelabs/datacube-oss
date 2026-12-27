// Install package (F4, DAT-189 installer): The package does not bring source code; datacube.sh downloads the images ready by
// digest, gives them the local name Compose uses and builds nothing. Progress milestones for the first guided CLI execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { buildBundle, serializeRelease, validateRelease } from '../release/bundle.mjs';
import { fakeDockerDir, hasShell, tempDir, writeFacts } from './lib/cli.mjs';
import { setupFixture } from './lib/setup.mjs';

const skip = !hasShell && 'sem sh/bash';
const hex = c => c.repeat(64);
const release = {
  version: '0.2.0',
  published: '2026-11-01T00:00:00Z',
  images: {
    'datacube-api': `ghcr.io/hypercubelabs/datacube-api@sha256:${hex('1')}`,
    'datacube-dispatcher': `ghcr.io/hypercubelabs/datacube-dispatcher@sha256:${hex('2')}`,
    'datacube-gateway': `ghcr.io/hypercubelabs/datacube-gateway@sha256:${hex('3')}`,
    'datacube-dashboard-renderer': `ghcr.io/hypercubelabs/datacube-dashboard-renderer@sha256:${hex('5')}`,
  },
  pull: { postgres: `postgres@sha256:${hex('4')}` },
  bytes: { 'datacube-api': 1000, 'datacube-dispatcher': 2000, 'datacube-gateway': 300, 'datacube-dashboard-renderer': 500, postgres: 400 },
};

test('release.json pins images by digest with one key per line', () => {
  assert.throws(() => validateRelease({ ...release, images: { 'datacube-api': 'ghcr.io/x/datacube-api:latest' } }), /digest/);
  assert.throws(() => validateRelease({ ...release, images: { api: release.images['datacube-api'] } }), /datacube-/);
  assert.throws(() => validateRelease({ ...release, version: 'latest' }), /invalid version/);
  assert.throws(() => validateRelease({ ...release, images: {} }), /without Datacube images/);
  const text = serializeRelease(release);
  assert.deepEqual(JSON.parse(text), { ...release });
  assert.match(text, /\n {4}"datacube-api": "ghcr\.io\/hypercubelabs\/datacube-api@sha256:1{64}",\n/);
});

test('release packages include release.json and exclude source and development mode', () => {
  const out = tempDir();
  const { dir } = buildBundle({ release, out });
  for (const needed of ['distribution/cli/datacube.sh', 'distribution/cli/datacube.ps1', 'distribution/cli/release.sh', 'distribution/cli/release.ps1', 'distribution/compose/compact.yaml', 'distribution/profiles/compact.json', 'distribution/lock/images.lock.json', 'connectors/database/compose.yaml', 'distribution/release.json', 'LICENSE']) {
    assert.ok(existsSync(join(dir, needed)), `falta ${needed}`);
  }
  for (const needed of ['distribution/compose/lakebase.yaml','distribution/compose/config/lakebase-tool.sh','distribution/cli/compute-env.ps1','distribution/cli/compute-env.sh'])assert.ok(existsSync(join(dir,needed)),`falta ${needed}`);
  for (const absent of ['platform', 'workers', 'adapters', 'frontend', 'distribution/compose/dev.yaml', 'distribution/compose/lakebase-dev.yaml', 'distribution/cli/tela.mjs', 'distribution/test', 'distribution/maps']) {
    assert.ok(!existsSync(join(dir, absent)), `I shouldn't have ${absent}`);
  }
});

test('packaged startup downloads and tags images without building and reports progress', { skip }, () => {
  const out = tempDir();
  const { dir } = buildBundle({ release, out });
  const box = tempDir();
  const log = join(box, 'docker.log');
  const home = join(box, 'home');
  setupFixture(home);
  chmodSync(join(fakeDockerDir, 'docker'), 0o755);
  const result = spawnSync('sh', [join(dir, 'distribution/cli/datacube.sh'), 'up'], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${fakeDockerDir}:${process.env.PATH}`,
      DATACUBE_HOME: home,
      DATACUBE_DOCTOR_FACTS: writeFacts(box),
      FAKE_DOCKER_LOG: log,
      FAKE_IMAGE_MISSING: '1',
      DATACUBE_PROGRESS: '1',
    },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  assert.ok(!calls.some(call => / build /.test(` ${call} `)), `nada é construído:\n${calls.join('\n')}`);
  for (const [name, ref] of Object.entries(release.images)) {
    assert.ok(calls.includes(`pull --quiet ${ref}`), `baixa ${name}`);
    assert.ok(calls.includes(`tag ${ref} ${name}:local`), `nomeia ${name}`);
  }
  assert.ok(calls.includes(`pull --quiet ${release.pull.postgres}`), 'downloads third-party images from the package');
  const marks = result.stdout.split('\n').filter(line => line.startsWith('::datacube-progress:: ')).map(line => line.slice(22));
  assert.deepEqual(marks.filter(m => m.startsWith('step ')), ['step download', 'step database', 'step catalog', 'step services', 'step ready']);
  assert.deepEqual([...new Set(marks.filter(m => m.startsWith('download ')))].sort(), ['download datacube-api', 'download datacube-dashboard-renderer', 'download datacube-dispatcher', 'download datacube-gateway', 'download postgres']);
  assert.equal(marks.at(-1), 'done http://127.0.0.1:8470');
  const info = JSON.parse(readFileSync(join(home, 'installation.json'), 'utf8'));
  assert.equal(info.version, '0.2.0');
});

test('release packages reject development mode', { skip }, () => {
  const out = tempDir();
  const { dir } = buildBundle({ release, out });
  const result = spawnSync('sh', [join(dir, 'distribution/cli/datacube.sh'), 'dev', 'on'], { encoding: 'utf8', env: { ...process.env, DATACUBE_HOME: join(tempDir(), 'home') } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /modo dev precisa do código-fonte/);
});
