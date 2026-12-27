import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { Installation, Problem } from '@datacube/contracts-ts';
import type { InstallationManifest } from '@datacube/installation';
import { buildApp } from '../../src/index.ts';
import type { ApiContext } from '../../src/index.ts';
import { createInstallationModule, storageFromEnvironment } from '../../src/modules/installation.ts';
import type { SecurityRuntime } from '../../src/auth.ts';

const digest = (char: string) => `sha256:${char.repeat(64)}`;
const manifest: InstallationManifest = {
  info: { installationId: 'inst-0123456789abcdef', installedAt: '2026-10-22T12:00:00Z', version: '0.0.0-abc1234', profile: 'compact' },
  apiImageId: digest('a'),
  images: [
    { name: 'postgres', service: 'postgres', ref: `postgres@${digest('b')}`, version: '18.0' },
    { name: 'node', service: null, ref: `node@${digest('c')}`, version: '24.24.0' },
    { name: 'otel-collector', service: 'otel-collector', ref: `otel/opentelemetry-collector-contrib@${digest('d')}`, version: '0.162.0' },
    { name: 'gateway', service: 'gateway', ref: `nginxinc/nginx-unprivileged@${digest('e')}`, version: '1.30.6' },
  ],
};

const ok = async () => {};
const fail = async () => { throw new Error('postgres://datacube_app:SenhaSecreta99@postgres/db recusou'); };

function appWith(options: { manifest?: InstallationManifest; probes?: Record<string, () => Promise<void>>; context?: Partial<ApiContext>; storage?: { catalog: string; root: string; region: string; provider: 'local' | 'aws' } }) {
  return buildApp({
    context: { readiness: [{ name: 'database', check: ok }, { name: 'migrations', check: ok }], ...options.context },
    modules: [createInstallationModule({ manifest: () => options.manifest, probes: options.probes ?? { 'otel-collector': ok, gateway: ok }, timeoutMs: 200, storage: options.storage })],
  });
}

test('GET /v1/installation returns version, profile and services with digest and health, in the Installation contract', async () => {
  const response = await appWith({ manifest }).inject('/v1/installation');
  assert.equal(response.statusCode, 200);
  const body = response.json() as Installation;
  assert.ok(isValid('Installation', body), response.body);
  assert.equal(body.profile, 'compact');
  assert.equal(body.state, 'ready');
  assert.equal(body.installedAt, '2026-10-22T12:00:00Z');
  assert.deepEqual(body.components.map(component => component.name), ['api', 'postgres', 'otel-collector', 'gateway']);
  assert.equal(body.components[0]!.version, '0.0.0-abc1234');
  assert.equal(body.components[1]!.digest, digest('b'));
  assert.ok(body.components.every(component => component.health === 'healthy'));
  assert.ok(!body.components.some(component => component.name === 'node'), 'Build only image is not component');
});

test('Account Console: Table storage and login applications come from the installation itself', async () => {
  const plain = (await appWith({ manifest }).inject('/v1/installation')).json() as Installation;
  assert.equal(plain.storage, undefined, 'without Polaris there is no storage to show');
  assert.deepEqual(plain.signInApps, [{ clientId: 'datacube-web', name: 'Datacube' }, { clientId: 'datacube-cli', name: 'Datacube CLI' }]);
  const response = await appWith({ manifest, storage: { catalog: 'datacube', root: 's3://datacube/warehouse', region: 'us-east-1', provider: 'local' } }).inject('/v1/installation');
  assert.ok(isValid('Installation', response.json()), response.body);
  assert.deepEqual((response.json() as Installation).storage, { catalog: 'datacube', root: 's3://datacube/warehouse', region: 'us-east-1', provider: 'local' });
  assert.equal(storageFromEnvironment({}), undefined);
  assert.deepEqual(storageFromEnvironment({ DATACUBE_POLARIS_ENDPOINT: 'http://polaris:8181', DATACUBE_STORAGE_ENDPOINT: 'http://seaweedfs:8333', DATACUBE_STORAGE_BUCKET: 'lake', DATACUBE_STORAGE_REGION: 'sa-east-1' }), { catalog: 'datacube', root: 's3://lake/warehouse', region: 'sa-east-1', provider: 'local' });
  assert.equal(storageFromEnvironment({ DATACUBE_POLARIS_ENDPOINT: 'http://polaris:8181', DATACUBE_STORAGE_ENDPOINT: 'https://s3.sa-east-1.amazonaws.com' })!.provider, 'aws');
  assert.equal(storageFromEnvironment({ DATACUBE_POLARIS_ENDPOINT: 'http://polaris:8181', DATACUBE_STORAGE_ENDPOINT: 'https://amazonaws.com.evil.example' })!.provider, 'local');
});

test('the answer contains no secrets or internal paths', async () => {
  const response = await appWith({ manifest }).inject('/v1/installation');
  assert.ok(!/password|senha|secret|token|\/run\/|postgres:\/\//i.test(response.body), response.body);
});

test('Database unavailable: failed state; pending migrations: installing; collector out: degraded', async () => {
  const noDb = await appWith({ manifest, context: { readiness: [{ name: 'database', check: fail }, { name: 'migrations', check: fail }] } }).inject('/v1/installation');
  assert.equal((noDb.json() as Installation).state, 'failed');
  assert.equal((noDb.json() as Installation).components.find(component => component.name === 'postgres')!.health, 'unavailable');
  assert.ok(!noDb.body.includes('SenhaSecreta99'));

  const pending = await appWith({ manifest, context: { readiness: [{ name: 'database', check: ok }, { name: 'migrations', check: fail }] } }).inject('/v1/installation');
  assert.equal((pending.json() as Installation).state, 'installing');

  const degraded = await appWith({ manifest, probes: { 'otel-collector': fail, gateway: ok } }).inject('/v1/installation');
  const body = degraded.json() as Installation;
  assert.equal(body.state, 'degraded');
  assert.equal(body.components.find(component => component.name === 'otel-collector')!.health, 'unavailable');
});

test('slow probe expires by deadline and counts as unavailable', async () => {
  const slow = () => new Promise<void>(() => {});
  const response = await appWith({ manifest, probes: { gateway: slow } }).inject('/v1/installation');
  assert.equal((response.json() as Installation).components.find(component => component.name === 'gateway')!.health, 'unavailable');
});

test('without manifest (API outside of an installation) turns Problem 503', async () => {
  const response = await appWith({}).inject('/v1/installation');
  assert.equal(response.statusCode, 503);
  assert.equal((response.json() as Problem).code, 'dependency_unavailable');
});

test('with secure configured route requires session: no valid token is 401 before any query', async () => {
  const rejecting = {
    identity: { verify: async () => { throw new Refusal(401, 'unauthenticated'); } },
    search: {},
    policy: { versionKey: new Uint8Array(32) },
  } as unknown as SecurityRuntime;
  let probed = false;
  const response = await appWith({ manifest, probes: { gateway: async () => { probed = true; } }, context: { security: rejecting, db: {} as never } }).inject('/v1/installation');
  assert.equal(response.statusCode, 401);
  assert.equal((response.json() as Problem).code, 'unauthenticated');
  assert.equal(probed, false, 'no probe runs before authentication');
});

test('with security configured but without seat the route failure closed (503), never opens', async () => {
  const noDb = { identity: { verify: async () => ({}) }, search: {}, policy: { versionKey: new Uint8Array(32) } } as unknown as SecurityRuntime;
  const response = await appWith({ manifest, context: { security: noDb } }).inject('/v1/installation');
  assert.equal(response.statusCode, 503);
});
