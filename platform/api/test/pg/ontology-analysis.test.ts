import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { A, WS1, buildWorld, installer } from './world.ts';

test('HTTP analysis: identity, Canon document Apps, kind pagination, replay, CAS, versions and revocation', async () => {
  const w = await buildWorld();
  try {
    await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'seed-analysis' }, { policyId: 'analysis-admins', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] }));
    const token = await w.token({ sub: 'carol' }); const bob = await w.token({ sub: 'bob' });
    const call = async (method: 'POST' | 'PUT', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
      const r = await w.fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers } }) });
      return { status: r.statusCode, body: r.json(), headers: r.headers };
    };
    const body = { title: 'Quiver HTTP', cards: [{ id: 'count', title: 'Contagem', kind: 'aggregate', query: { type: { tenantId: A, workspaceId: WS1, kind: 'object-type', id: 'order', version: 'current' }, filters: [], measures: [{ op: 'count' }] } }] };
    assert.equal((await w.get('/v1/analyses')).status, 401);
    assert.equal((await call('POST', '/v1/analyses', body)).status, 400);
    const created = await call('POST', '/v1/analyses', body, { 'idempotency-key': 'create-analysis' });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const id = created.body.application.ref.id;
    assert.equal((await call('POST', '/v1/analyses', body, { 'idempotency-key': 'create-analysis' })).body.application.ref.id, id);
    assert.equal((await call('POST', '/v1/analyses', { ...body, title: 'Mismatch' }, { 'idempotency-key': 'create-analysis' })).status, 409);
    const dashboard = await call('POST', '/v1/apps', { title: 'Other kind', kind: 'dashboard', widgets: [] }, { 'idempotency-key': 'other-kind' });
    assert.equal(dashboard.status, 201);
    await call('POST', '/v1/analyses', { title: 'Second', cards: [] }, { 'idempotency-key': 'second-analysis' });
    const page = await w.get('/v1/analyses?limit=1', token); assert.equal(page.body.items.length, 1); assert.ok(page.body.nextCursor);
    const next = await w.get(`/v1/analyses?limit=1&cursor=${encodeURIComponent(page.body.nextCursor)}`, token); assert.equal(next.body.items.length, 1); assert.equal(next.body.nextCursor, null);
    assert.ok([...page.body.items, ...next.body.items].every(a => a.kind === 'analysis'));
    assert.notEqual((await w.get(`/v1/apps?limit=1&cursor=${encodeURIComponent(page.body.nextCursor)}`, token)).status, 200);
    assert.equal((await w.get(`/v1/analyses/${dashboard.body.application.ref.id}`, token)).status, 404);
    const publish = await call('POST', `/v1/analyses/${id}/publish`, undefined, { 'idempotency-key': 'publish', 'if-match': '"1"' }); assert.equal(publish.status, 201);
    const edited = await call('PUT', `/v1/analyses/${id}/draft`, { ...body, title: 'Novo' }, { 'idempotency-key': 'edit', 'if-match': '"2"' }); assert.equal(edited.status, 200); assert.equal(edited.headers.etag, '"3"');
    assert.equal((await call('PUT', `/v1/analyses/${id}/draft`, body, { 'idempotency-key': 'stale', 'if-match': '"2"' })).status, 409);
    assert.deepEqual((await w.get(`/v1/analyses/${id}/versions/v1`, token)).body, publish.body);
    assert.deepEqual((await w.get(`/v1/apps/${id}/draft`, token)).body, (await w.get(`/v1/analyses/${id}`, token)).body);
    assert.equal((await w.get(`/v1/analyses/${id}`, bob)).status, 404);
    assert.deepEqual((await w.get('/v1/analyses', bob)).body, { items: [], nextCursor: null });
    const permissions = await w.get(`/v1/permissions/app/${id}`, token);
    const shared = await call('PUT', `/v1/permissions/app/${id}`, { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'view' }] }, { 'idempotency-key': 'share', 'if-match': permissions.body.etag });
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    assert.equal((await w.get(`/v1/analyses/${id}`, bob)).status, 200);
    const revoked = await call('PUT', `/v1/permissions/app/${id}`, { changes: [{ principal: { kind: 'human', id: 'bob' }, level: null }] }, { 'idempotency-key': 'unshare', 'if-match': shared.body.etag });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal((await w.get(`/v1/analyses/${id}`, bob)).status, 404);
    assert.equal((await call('POST', '/v1/analyses', { ...body, cards: [{ ...body.cards[0], query: { sql: 'select secret' } }] }, { 'idempotency-key': 'bad-query' })).status, 400);
    assert.equal((await call('POST', '/v1/objects:aggregate', body.cards[0]!.query)).status, 404);
    assert.equal((await call('POST', '/v1/objects:graph', { startObjectId: 'missing:x', maxHops: 2, maxNodes: 100 })).status, 404);
    assert.deepEqual(w.unexpected, []);
  } finally { await w.close(); }
});
