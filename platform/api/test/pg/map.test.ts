import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorld } from './world.ts';

test('HTTP Map: real drawings, insulation, compartilhamento/revogation, CAS, replay and FORCE RLS', async () => {
  const w = await buildWorld();
  try {
    const owner = await w.token({ sub: 'carol' }), bob = await w.token({ sub: 'bob' });
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token: string, body?: unknown, key?: string, revision?: number) => {
      const r = await w.fastify.inject({ method, url: path, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...(key ? { 'idempotency-key': key } : {}), ...(revision ? { 'if-match': `"${revision}"` } : {}) }, ...(body ? { payload: JSON.stringify(body) } : {}) });
      return { status: r.statusCode, body: r.json(), etag: r.headers.etag };
    };
    const doc = { name: 'Reserva técnica', kind: 'polygon', points: [[-46, -23], [-47, -23], [-47, -24]], sharedWith: [] };
    assert.equal((await w.get('/v1/map-drawings')).status, 401);
    assert.equal((await call('POST', '/v1/map-drawings', owner, doc)).status, 400);
    const created = await call('POST', '/v1/map-drawings', owner, doc, 'drawing-create');
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const path = `/v1/map-drawings/${created.body.id}`;
    assert.equal(created.etag, '"1"');
    assert.deepEqual((await call('POST', '/v1/map-drawings', owner, doc, 'drawing-create')).body, created.body);
    assert.equal((await call('POST', '/v1/map-drawings', owner, { ...doc, name: 'Outro' }, 'drawing-create')).status, 409);
    assert.equal((await call('GET', path, bob)).status, 404);
    assert.deepEqual((await call('GET', '/v1/map-drawings', bob)).body.items, []);
    assert.equal((await call('PUT', path, owner, doc, 'missing-cas')).status, 400);
    const shared = await call('PUT', path, owner, { ...doc, sharedWith: ['bob'] }, 'drawing-share', 1);
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    assert.equal((await call('GET', path, bob)).status, 200);
    assert.equal((await call('PUT', path, bob, doc, 'bob-write', 2)).status, 404);
    assert.equal((await call('PUT', path, owner, doc, 'stale', 1)).status, 409);
    assert.equal((await call('PUT', path, owner, { ...doc, sharedWith: ['missing'] }, 'unknown-share', 2)).status, 400);
    const revoked = await call('PUT', path, owner, doc, 'drawing-unshare', 2);
    assert.equal(revoked.status, 200);
    assert.equal((await call('GET', path, bob)).status, 404);
    assert.deepEqual((await call('GET', '/v1/map-drawings', bob)).body.items, []);
    assert.equal((await call('DELETE', path, owner, undefined, 'drawing-delete', 3)).status, 200);
    assert.equal((await call('DELETE', path, owner, undefined, 'drawing-delete', 3)).status, 200);
    assert.equal((await call('GET', path, owner)).status, 404);
    const rls = await w.app.withTenant('tenant-a', s => s.query('SELECT * FROM aplicacoes.map_drawings'));
    assert.equal(rls.rows.length, 0); // without app.subject the table failed closed
    assert.deepEqual(w.unexpected, []);
  } finally { await w.close(); }
});
