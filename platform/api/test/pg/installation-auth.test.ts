// GET /v1/installation with DAT-30 security on: requires session and uses tenant/workspace of the resolved Main on the server.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { isValid } from '@datacube/contracts-ts';
import type { Installation } from '@datacube/contracts-ts';
import type { InstallationManifest } from '@datacube/installation';
import { A, B, WS1, buildWorld } from './world.ts';
import type { World } from './world.ts';
import { buildApp } from '../../src/index.ts';
import type { SecurityRuntime } from '../../src/auth.ts';
import { createInstallationModule } from '../../src/modules/installation.ts';

const digest = (c: string) => `sha256:${c.repeat(64)}`;
const manifest: InstallationManifest = {
  info: { installationId: 'inst-0123456789abcdef', installedAt: '2026-10-22T12:00:00Z', version: '0.0.0-teste', profile: 'compact' },
  apiImageId: digest('a'),
  images: [{ name: 'postgres', service: 'postgres', ref: `postgres@${digest('b')}`, version: '18.0' }],
};

let w: World;
before(async () => { w = await buildWorld(); });
after(async () => { await w.close(); });

const app = () => {
  const security = { identity: w.identity, search: {}, policy: { versionKey: randomBytes(32) } } as unknown as SecurityRuntime;
  return buildApp({
    context: { readiness: [{ name: 'database', check: () => w.app.ping() }], db: w.app, security },
    modules: [createInstallationModule({ manifest: () => manifest, probes: {} })],
  });
};

test('with security on: no token 401; valid session 200 and references use the main tenant and workspace', async () => {
  const api = app();
  assert.equal((await api.inject('/v1/installation')).statusCode, 401);
  assert.equal((await api.inject({ url: '/v1/installation', headers: { authorization: 'Bearer isto.nao.e-um-jwt' } })).statusCode, 401);

  const ana = await api.inject({ url: '/v1/installation', headers: { authorization: `Bearer ${await w.token({ sub: 'ana' })}` } });
  assert.equal(ana.statusCode, 200, ana.body);
  const body = ana.json() as Installation;
  assert.ok(isValid('Installation', body), ana.body);
  assert.deepEqual([body.ref.tenantId, body.ref.workspaceId], [A, WS1]);
  assert.equal(body.state, 'ready');

  const zed = await api.inject({ url: '/v1/installation', headers: { authorization: `Bearer ${await w.token({ sub: 'zed', tenant: B })}` } });
  assert.deepEqual([(zed.json() as Installation).ref.tenantId, (zed.json() as Installation).ref.workspaceId], [B, WS1]);
  // Repealed membership sees nothing.
  assert.equal((await api.inject({ url: '/v1/installation', headers: { authorization: `Bearer ${await w.token({ sub: 'eve' })}` } })).statusCode, 403);
  // Tenant head doesn't change anything.
  const forged = await api.inject({ url: '/v1/installation', headers: { authorization: `Bearer ${await w.token({ sub: 'ana' })}`, 'x-tenant-id': B } });
  assert.equal((forged.json() as Installation).ref.tenantId, A);
});
