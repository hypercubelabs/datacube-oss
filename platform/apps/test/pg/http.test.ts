import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { A, WS1, buildWorld, installer } from '../../../api/test/pg/world.ts';

test('/v1/apps: authentication, CAS, idempotence, publication, flat page and internal table refusal', async () => {
  const w = await buildWorld();
  try {
    await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'seed-apps' }, { policyId: 'admins-apps', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] }));
    const token = await w.token({ sub: 'carol' });
    const denied = await w.token({ sub: 'bob' });
    const body = { title: 'Fila HTTP', kind: 'operational', widgets: [{ id: 'queue', title: 'Fila', kind: 'object_list', query: { type: { tenantId: A, workspaceId: WS1, kind: 'object-type', id: 'order', version: 'current' }, filters: [], select: ['id'], orderBy: [{ property: 'id', direction: 'asc' }], cursor: null, limit: 20 } }] };
    const call = async (url: string, payload?: unknown, headers: Record<string, string> = {}, auth = token) => {
      const r = await w.fastify.inject({ method: 'POST', url, headers: { authorization: `Bearer ${auth}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
      return { status: r.statusCode, body: r.json(), headers: r.headers };
    };
    assert.equal((await w.get('/v1/apps')).status, 401);
    assert.equal((await call('/v1/apps', body)).status, 400);
    const created = await call('/v1/apps', body, { 'idempotency-key': 'create-http' });
    assert.equal(created.status, 201); assert.equal(created.headers.etag, '"1"');
    const id = created.body.application.ref.id;
    assert.equal((await call('/v1/apps', body, { 'idempotency-key': 'create-http' })).body.application.ref.id, id);
    const mismatch = await call('/v1/apps', { ...body, title: 'Conflito' }, { 'idempotency-key': 'create-http' });
    assert.equal(mismatch.status, 409);
    assert.equal((await call(`/v1/apps/${id}/publish`, undefined, { 'idempotency-key': 'publish-http' })).status, 400);
    const published = await call(`/v1/apps/${id}/publish`, undefined, { 'idempotency-key': 'publish-http', 'if-match': '"1"' });
    assert.equal(published.status, 201); assert.equal(published.body.application.ref.version, 'v1');
    const edited = await call(`/v1/apps/${id}/draft`, { ...body, title: 'Rascunho' }, { 'idempotency-key': 'edit-http', 'if-match': '"2"' });
    assert.equal(edited.status, 201); assert.equal(edited.headers.etag, '"3"');
    assert.deepEqual((await w.get(`/v1/apps/${id}/versions/v1`, token)).body, published.body);
    assert.equal((await w.get(`/v1/apps/${id}`, token)).body.title, 'Rascunho');
    const page = await w.get('/v1/apps?limit=1', token);
    assert.deepEqual(Object.keys(page.body).sort(), ['items', 'nextCursor']); assert.equal(page.body.items.length, 1); assert.equal(page.body.nextCursor, null);
    assert.deepEqual((await w.get('/v1/apps', denied)).body, { items: [], nextCursor: null });
    assert.equal((await w.get(`/v1/apps/${id}`, denied)).status, 404);
    assert.equal((await call(`/v1/apps/${id}/widgets/queue:read`, { version: 'published', cursor: null, limit: 20, resultId: null }, {}, denied)).status, 404);
    assert.deepEqual((await w.get(`/v1/apps/${id}/published`, token)).body, published.body);
    const permissions = await w.get(`/v1/permissions/app/${id}`, token);
    assert.equal(permissions.status, 200);
    const shared = await w.fastify.inject({ method: 'PUT', url: `/v1/permissions/app/${id}`, headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'share-app', 'if-match': permissions.body.etag }, payload: { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'view' }] } });
    assert.equal(shared.statusCode, 200, shared.body);
    assert.equal((await w.get(`/v1/apps/${id}/published`, denied)).status, 200);
    assert.equal((await call(`/v1/apps/${id}/widgets/queue:read`, { version: 'published', cursor: null, limit: 20, resultId: null }, {}, denied)).status, 404);
    assert.equal((await call(`/v1/apps/${id}/draft`, body, { 'idempotency-key': 'reader-edit', 'if-match': '"3"' }, denied)).status, 404);
    assert.equal((await call(`/v1/apps/${id}/widgets/queue/proposals`, { version: 'published', state: {} }, {}, denied)).status, 400);
    const bad = structuredClone(body); bad.widgets[0]!.query.type.kind = 'table';
    assert.equal((await call('/v1/apps', bad, { 'idempotency-key': 'bad' })).status, 400);
    const deniedAudit = await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE resource_kind='app' AND subject_id='bob' AND decision='denied'"));
    assert.ok(deniedAudit.rows[0]!.n > 0);
    assert.deepEqual(w.unexpected, []);
  } finally { await w.close(); }
});
