import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { isValid } from '@datacube/contracts-ts';
import { createDatabase } from '@datacube/db';
import { buildApp } from '../../src/index.ts';
import { createStorage, storageConfigFromEnv } from '@datacube/storage';
import { SecurityEnvError, securityFromEnv } from '../../src/security-env.ts';

const routes: Array<[string, string]> = [
  ['GET', '/v1/session'], ['GET', '/v1/search'], ['POST', '/v1/internal/policy/check'],
  // Catalog (DAT-32): Every route requires identity before reading the body or parameters.
  ['POST', '/v1/assets'], ['GET', '/v1/assets/a1'], ['POST', '/v1/assets/a1/versions'], ['GET', '/v1/assets/a1/versions/v1'],
  ['GET', '/v1/datasets/d1/versions/v1'], ['GET', '/v1/results/r1'], ['GET', '/v1/lineage/l1'],
];

// Closed failure: no identity configured no protected route responds, and the answer is always a Problem 503.
test('without security in context, protected routes respond 503 even with any Authorization', async () => {
  const app = buildApp({ context: { readiness: [] } });
  for (const [method, url] of routes) {
    for (const headers of [{}, { authorization: 'Bearer a.b.c' }]) {
      const response = await app.inject({ method: method as 'GET', url, headers, payload: method === 'POST' ? '{}' : undefined });
      assert.equal(response.statusCode, 503, `${method} ${url}`);
      const body = response.json();
      assert.ok(isValid('Problem', body));
      assert.equal(body.code, 'dependency_unavailable');
    }
  }
});

test('with security but no database, the result is the same 503', async () => {
  const security = securityFromEnv({ DATACUBE_OIDC_ISSUER: 'https://idp.test.invalid/dex', DATACUBE_OIDC_AUDIENCE: 'api', DATACUBE_OIDC_JWKS_URI: 'https://idp.test.invalid/keys', DATACUBE_CURSOR_KEY: randomBytes(32).toString('base64'), DATACUBE_POLICY_KEY: randomBytes(32).toString('base64') })!;
  const app = buildApp({ context: { readiness: [], security } });
  assert.equal((await app.inject('/v1/session')).statusCode, 503);
});

test('with security and database, absent or malformed token is 401 and the database is not even open', async () => {
  const security = securityFromEnv({ DATACUBE_OIDC_ISSUER: 'https://idp.test.invalid/dex', DATACUBE_OIDC_AUDIENCE: 'api', DATACUBE_OIDC_JWKS_URI: 'https://idp.test.invalid/keys', DATACUBE_CURSOR_KEY: randomBytes(32).toString('base64'), DATACUBE_POLICY_KEY: randomBytes(32).toString('base64') })!;
  const db = createDatabase({ host: '127.0.0.1', port: 1 });
  try {
    const app = buildApp({ context: { readiness: [], security, db } });
    for (const [method, url] of routes) {
      const response = await app.inject({ method: method as 'GET', url, headers: { authorization: 'Bearer lixo' }, payload: method === 'POST' ? '{}' : undefined });
      assert.equal(response.statusCode, 401, `${method} ${url}`);
      assert.equal(response.json().code, 'unauthenticated');
    }
  } finally {
    await db.close();
  }
});

test('securityFromEnv: no OIDC security; partial or invalid configuration prevents climbing', () => {
  const cursor = randomBytes(32).toString('base64');
  const full = { DATACUBE_OIDC_ISSUER: 'https://idp.test.invalid/dex', DATACUBE_OIDC_AUDIENCE: 'api', DATACUBE_OIDC_JWKS_URI: 'https://idp.test.invalid/keys', DATACUBE_CURSOR_KEY: cursor, DATACUBE_POLICY_KEY: randomBytes(32).toString('base64') };
  assert.equal(securityFromEnv({}), null);
  assert.equal(securityFromEnv({ DATACUBE_CURSOR_KEY: cursor }), null);
  const runtime = securityFromEnv(full)!;
  assert.equal(runtime.identity.config.issuer, 'https://idp.test.invalid/dex');
  assert.ok(runtime.catalog, 'the catalog goes up with security, without publisher');
  assert.deepEqual(runtime.identity.config.scopes, { read: 'datacube.read', internal: 'datacube.internal' });
  for (const missing of ['DATACUBE_OIDC_ISSUER', 'DATACUBE_OIDC_AUDIENCE', 'DATACUBE_OIDC_JWKS_URI'] as const) {
    assert.throws(() => securityFromEnv({ ...full, [missing]: undefined }), SecurityEnvError, missing);
  }
  assert.throws(() => securityFromEnv({ ...full, DATACUBE_CURSOR_KEY: undefined }), SecurityEnvError);
  assert.throws(() => securityFromEnv({ ...full, DATACUBE_POLICY_KEY: undefined }), SecurityEnvError);
  assert.throws(() => securityFromEnv({ ...full, DATACUBE_POLICY_KEY: randomBytes(16).toString('base64') }), SecurityEnvError);
  assert.throws(() => securityFromEnv({ ...full, DATACUBE_POLICY_KEY: cursor }), SecurityEnvError, 'chaves iguais');
  assert.throws(() => securityFromEnv({ ...full, DATACUBE_CURSOR_KEY: randomBytes(16).toString('base64') }), SecurityEnvError);
  assert.throws(() => securityFromEnv({ ...full, DATACUBE_OIDC_JWKS_URI: 'http://idp:5556/keys' }), SecurityEnvError);
  assert.doesNotThrow(() => securityFromEnv({ ...full, DATACUBE_OIDC_JWKS_URI: 'http://idp:5556/keys', DATACUBE_OIDC_ALLOW_INSECURE_HTTP: 'true' }));
  assert.throws(() => securityFromEnv({ ...full, DATACUBE_DEFAULT_TENANT: 'a b' }), SecurityEnvError);
  assert.deepEqual(securityFromEnv({ ...full, DATACUBE_OIDC_SCOPES: 'off' })!.identity.config.scopes, { read: null, internal: null });
  assert.equal(securityFromEnv({ ...full, DATACUBE_DEFAULT_TENANT: 'tenant-unico', DATACUBE_DEFAULT_WORKSPACE: 'ws-1' })!.identity.config.defaultTenantId, 'tenant-unico');
});

test('with configured storage security loads publisher, gateway, credential and reading per page; without it none of this exists', () => {
  const env = { DATACUBE_OIDC_ISSUER: 'https://idp.test.invalid/dex', DATACUBE_OIDC_AUDIENCE: 'api', DATACUBE_OIDC_JWKS_URI: 'https://idp.test.invalid/keys', DATACUBE_CURSOR_KEY: randomBytes(32).toString('base64'), DATACUBE_POLICY_KEY: randomBytes(32).toString('base64') };
  assert.equal(securityFromEnv(env)!.storage, undefined);
  const config = storageConfigFromEnv({ DATACUBE_POLARIS_ENDPOINT: 'http://polaris:8181', DATACUBE_POLARIS_CREDENTIAL_FILE: '/x/publisher.json', DATACUBE_STORAGE_ENDPOINT: 'http://seaweedfs:8333', DATACUBE_STORAGE_ACCESS_KEY: 'acesso-de-teste-0001', DATACUBE_STORAGE_SECRET_KEY: 'segredo-de-teste-0001', DATACUBE_STORAGE_READER_ROLE_ARN: 'arn:aws:iam::000000000000:role/DatacubeReader' })!;
  const runtime = securityFromEnv(env, createStorage(config))!;
  assert.deepEqual(Object.keys(runtime.storage!).sort(), ['gateway', 'issuer', 'reader', 's3']);
});
