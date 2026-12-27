// storage-init: Prepare the Polaris in an idempotent way and guard the publisher's credentials only when it is born.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initPolaris } from '../../src/init.ts';

async function managementServer() {
  const state = { catalogs: new Set<string>(), principals: new Map<string, string>(), grants: new Set<string>(), links: new Set<string>(), roles: new Set<string>(), calls: [] as string[], breakGrants: false };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const path = req.url ?? '';
      const reply = (status: number, payload: unknown = {}): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (path === '/api/catalog/v1/oauth/tokens') return new URLSearchParams(body).get('client_secret') === 'raiz-secreta' ? reply(200, { access_token: 'tok', expires_in: 3600 }) : reply(401, { error: 'invalid_client' });
      if (req.headers.authorization !== 'Bearer tok') return reply(401);
      state.calls.push(`${req.method} ${path.replace('/api/management/v1', '')}`);
      const json = body ? (JSON.parse(body) as Record<string, any>) : {};
      if (req.method === 'POST' && path.endsWith('/catalogs')) {
        if (state.catalogs.has(json.catalog.name)) return reply(409);
        state.catalogs.add(json.catalog.name);
        assert.equal(json.catalog.storageConfigInfo.pathStyleAccess, true);
        assert.deepEqual(json.catalog.storageConfigInfo.allowedLocations, ['s3://datacube/warehouse']);
        return reply(201);
      }
      if (req.method === 'GET' && path.endsWith('/principals/publisher')) return state.principals.has('publisher') ? reply(200) : reply(404);
      if (req.method === 'POST' && path.endsWith('/principals')) {
        state.principals.set('publisher', randomBytes(8).toString('hex'));
        return reply(201, { credentials: { clientId: 'pub-id', clientSecret: state.principals.get('publisher') } });
      }
      if (req.method === 'POST' && path.endsWith('/principals/publisher/rotate')) {
        state.principals.set('publisher', randomBytes(8).toString('hex'));
        return reply(200, { credentials: { clientId: 'pub-id', clientSecret: state.principals.get('publisher') } });
      }
      // Consultations: what is already connected or granted.
      if (req.method === 'GET' && path.endsWith('/principals/publisher/principal-roles')) return reply(200, { roles: state.links.has(path) ? [{ name: 'publishers' }] : [] });
      if (req.method === 'GET' && /\/principal-roles\/publishers\/catalog-roles\/datacube$/.test(path)) return reply(200, { roles: state.links.has(path) ? [{ name: 'publish' }] : [] });
      if (req.method === 'GET' && path.endsWith('/catalog-roles/publish/grants')) return reply(200, { grants: state.grants.has(path) ? [{ type: 'catalog', privilege: 'CATALOG_MANAGE_CONTENT' }] : [] });
      // Like the real Polaris: Repeating connection or concession is NOT idempotent (500); creating repeated role is 409.
      if (req.method === 'PUT' && path.endsWith('/grants')) {
        if (state.breakGrants) return reply(500, { error: 'falha de verdade' });
        if (state.grants.has(path)) return reply(500);
        state.grants.add(path);
        return reply(201);
      }
      if (req.method === 'PUT') {
        if (state.links.has(path)) return reply(500);
        state.links.add(path);
        return reply(204);
      }
      if (req.method === 'POST') return state.roles.has(path + JSON.stringify(json)) ? reply(409) : (state.roles.add(path + JSON.stringify(json)), reply(201));
      return reply(204);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return { state, url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`, stop: () => new Promise<void>(resolve => (server.closeAllConnections(), server.close(() => resolve()))) };
}

test('init creates catalog and publisher once; repeat does not touch the credential; lost file rotates; wrong root credential for', async t => {
  const fake = await managementServer();
  const dir = mkdtempSync(join(tmpdir(), 'dc-init-'));
  t.after(async () => {
    await fake.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'volume', 'publisher.json');
  const options = {
    endpoint: fake.url,
    root: { clientId: 'raiz', clientSecret: 'raiz-secreta' },
    catalog: 'datacube',
    storage: { endpoint: 'http://seaweedfs:8333', region: 'us-east-1', roleArn: 'arn:aws:iam::000000000000:role/DatacubeWarehouse', allowedLocation: 's3://datacube/warehouse' },
    publisherCredentialFile: file,
    waitMs: 1_000,
  };
  assert.deepEqual(await initPolaris(options), { catalog: 'created', principal: 'created' });
  const first = JSON.parse(readFileSync(file, 'utf8')) as { clientId: string; clientSecret: string };
  assert.equal(first.clientId, 'pub-id');
  assert.match(first.clientSecret, /^[0-9a-f]{16}$/);
  assert.ok(fake.state.calls.includes('PUT /catalogs/datacube/catalog-roles/publish/grants'));

  assert.deepEqual(await initPolaris(options), { catalog: 'exists', principal: 'kept' });
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(first));

  rmSync(file);
  assert.deepEqual(await initPolaris(options), { catalog: 'exists', principal: 'rotated' });
  assert.notEqual((JSON.parse(readFileSync(file, 'utf8')) as { clientSecret: string }).clientSecret, first.clientSecret);
  assert.ok(existsSync(file));

  await assert.rejects(initPolaris({ ...options, root: { clientId: 'raiz', clientSecret: 'errada' } }), /recusou a credencial raiz/);
});

test('repeated init does not repeat connection or concession (Polaris returns 500 if repeated) and a real 500 is not swallowed', async t => {
  const fake = await managementServer();
  const dir = mkdtempSync(join(tmpdir(), 'dc-init-'));
  t.after(async () => {
    await fake.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'publisher.json');
  const options = {
    endpoint: fake.url,
    root: { clientId: 'raiz', clientSecret: 'raiz-secreta' },
    catalog: 'datacube',
    storage: { endpoint: 'http://seaweedfs:8333', region: 'us-east-1', roleArn: 'arn:aws:iam::000000000000:role/DatacubeWarehouse', allowedLocation: 's3://datacube/warehouse' },
    publisherCredentialFile: file,
    waitMs: 1_000,
  };
  await initPolaris(options);
  const puts = () => fake.state.calls.filter(call => call.startsWith('PUT ')).length;
  const before = puts();
  const credential = readFileSync(file, 'utf8');
  await initPolaris(options);
  await initPolaris(options);
  assert.equal(puts(), before, 'second and third executions send no connection or concession');
  assert.equal(readFileSync(file, 'utf8'), credential, 'the 2nd up does not exchange publisher credentials');
  // Grant that lack of truth (empty query) with Polaris failing: error appears, does not become "already existing".
  fake.state.grants.clear();
  fake.state.breakGrants = true;
  await assert.rejects(initPolaris(options), /recusou a concessão: HTTP 500/);
});
