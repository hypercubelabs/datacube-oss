import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInstallation, compareMigrations, computeState, loadManifest, parseInfo, parseLock, readSecret, requireSecret } from '../../src/index.ts';

const digest = (char: string) => `sha256:${char.repeat(64)}`;

test('readSecret prefers NOME_FILE file, refuses empty file and falls to variable only if there is no file', () => {
  const files: Record<string, string> = { '/run/secrets/db': '  postgres://x:y@h/d\n', '/run/secrets/vazio': '\n' };
  const read = (path: string) => {
    const value = files[path];
    if (value === undefined) throw new Error('ENOENT');
    return value;
  };
  assert.equal(readSecret({ DATACUBE_DATABASE_URL_FILE: '/run/secrets/db', DATACUBE_DATABASE_URL: 'ignorada' }, 'DATACUBE_DATABASE_URL', read), 'postgres://x:y@h/d');
  assert.equal(readSecret({ DATACUBE_DATABASE_URL: ' direta ' }, 'DATACUBE_DATABASE_URL', read), 'direta');
  assert.equal(readSecret({}, 'DATACUBE_DATABASE_URL', read), undefined);
  assert.throws(() => readSecret({ X_FILE: '/run/secrets/vazio' }, 'X', read), /vazio/);
  assert.throws(() => readSecret({ X_FILE: '/nao/existe' }, 'X', read), /ENOENT/);
  assert.throws(() => requireSecret({}, 'X', read), /defina X ou X_FILE/);
});

test('compareMigrations separates pending, divergent and unknown', () => {
  const expected = [{ name: 'fundacao/0001_a.sql', checksum: 'a' }, { name: 'fundacao/0002_b.sql', checksum: 'b' }, { name: 'dados/0001_c.sql', checksum: 'c' }];
  assert.deepEqual(compareMigrations(expected, expected), { pending: [], divergent: [], unknown: [], ok: true });
  const state = compareMigrations(expected, [{ name: 'fundacao/0001_a.sql', checksum: 'x' }, { name: 'fundacao/0002_b.sql', checksum: 'b' }, { name: 'operacao/0009_z.sql', checksum: 'z' }]);
  assert.deepEqual(state, { pending: ['dados/0001_c.sql'], divergent: ['fundacao/0001_a.sql'], unknown: ['operacao/0009_z.sql'], ok: false });
});

test('parseLock e parseInfo recusam entradas malformadas', () => {
  assert.throws(() => parseLock('{"schema":2,"images":[]}'), /formato desconhecido/);
  assert.throws(() => parseLock(JSON.stringify({ schema: 1, images: [{ name: 'x', service: 'x', ref: 'x:latest', version: '1' }] })), /sem digest/);
  assert.throws(() => parseInfo(JSON.stringify({ installationId: 'ok', version: 'a+b', installedAt: '2026-10-22T12:00:00Z', profile: 'compact' })), /version/);
  assert.throws(() => parseInfo(JSON.stringify({ installationId: 'ok', version: '1', installedAt: '22/10/2026', profile: 'compact' })), /installedAt/);
  assert.throws(() => parseInfo(JSON.stringify({ installationId: 'ok', version: '1', installedAt: '2026-10-22T12:00:00Z', profile: 'x' })), /profile/);
});

test('loadManifest without paths returns undefined; with paths reads both files and the API image id', () => {
  assert.equal(loadManifest({}), undefined);
  const files: Record<string, string> = {
    '/etc/datacube/installation.json': JSON.stringify({ installationId: 'inst-1', version: '0.0.0-abc', installedAt: '2026-10-22T12:00:00Z', profile: 'compact' }),
    '/etc/datacube/images.lock.json': JSON.stringify({ schema: 1, images: [{ name: 'postgres', service: 'postgres', ref: `postgres@${digest('a')}`, version: '18.0' }] }),
  };
  const manifest = loadManifest(
    { DATACUBE_INSTALLATION_FILE: '/etc/datacube/installation.json', DATACUBE_IMAGES_LOCK_FILE: '/etc/datacube/images.lock.json', DATACUBE_API_IMAGE_ID: digest('f') },
    path => files[path]!,
  )!;
  assert.equal(manifest.info.installationId, 'inst-1');
  assert.equal(manifest.apiImageId, digest('f'));
  assert.equal(manifest.images[0]!.service, 'postgres');
  // Image id out of format is ignored, and the api component disappears instead of leaving with invented digest.
  const without = loadManifest({ DATACUBE_INSTALLATION_FILE: '/etc/datacube/installation.json', DATACUBE_IMAGES_LOCK_FILE: '/etc/datacube/images.lock.json', DATACUBE_API_IMAGE_ID: 'abc' }, path => files[path]!)!;
  assert.equal(without.apiImageId, undefined);
  const installation = buildInstallation({ manifest: without, health: { postgres: 'healthy' }, migrationsApplied: true });
  assert.deepEqual(installation.components.map(component => component.name), ['postgres']);
});

test('computeState: Bankless failed, installing without migrations, degraded with component outside, ready with all healthy', () => {
  assert.equal(computeState({ api: 'healthy' }, true), 'failed');
  assert.equal(computeState({ api: 'healthy', postgres: 'unavailable' }, true), 'failed');
  assert.equal(computeState({ api: 'healthy', postgres: 'healthy' }, false), 'installing');
  assert.equal(computeState({ api: 'healthy', postgres: 'healthy', gateway: 'unavailable' }, true), 'degraded');
  assert.equal(computeState({ api: 'healthy', postgres: 'healthy', gateway: 'healthy' }, true), 'ready');
});

test('Transient lock image (profile tools) does not become a component: the state is not degraded by service that only runs and ends', () => {
  const lock = JSON.stringify({ schema: 1, images: [
    { name: 'postgres', service: 'postgres', ref: `postgres@${digest('a')}`, version: '18.0' },
    { name: 'polaris-admin-tool', service: 'polaris-bootstrap', transient: true, ref: `apache/polaris-admin-tool@${digest('b')}`, version: '1.2.0-incubating' },
  ] });
  const manifest = { info: parseInfo(JSON.stringify({ installationId: 'inst-1', version: '0.0.0-abc', installedAt: '2026-10-22T12:00:00Z', profile: 'compact' })), images: parseLock(lock) };
  assert.equal(manifest.images[1]!.transient, true);
  const installation = buildInstallation({ manifest, health: { postgres: 'healthy' }, migrationsApplied: true });
  assert.deepEqual(installation.components.map(component => component.name), ['postgres']);
  assert.equal(installation.state, 'ready');
});
