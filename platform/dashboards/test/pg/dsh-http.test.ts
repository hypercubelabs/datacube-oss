import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { A, WS1, buildWorld, installer } from '../../../api/test/pg/world.ts';

// DAT-276 (front DSH): new Discard changes and Unpublish routes and new list filters, by the public API.
test('/v1/dashboards: discard and unpublish require session, If-Match, Idempotency-Key and permission; popular and parentId in the list', async () => {
  const w = await buildWorld();
  try {
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, { actor: installer(A), requestId: 'dsh-http-admins' }, { policyId: 'dsh-http-admins', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish', 'delete'] });
      await publishPolicy(s, { actor: installer(A), requestId: 'dsh-http-reader' }, { policyId: 'dsh-http-reader', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app' }, operations: ['read'] });
    });
    const author = await w.token({ sub: 'carol' }), reader = await w.token({ sub: 'bob' }), stranger = await w.token({ sub: 'ana' });
    const call = async (url: string, headers: Record<string, string> = {}, token: string | null = author, payload?: unknown) => {
      const r = await w.fastify.inject({ method: 'POST', url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
      return { status: r.statusCode, body: r.body ? r.json() : undefined, headers: r.headers };
    };
    const body = { title: 'Rotas DSH', pages: [{ id: 'p', title: 'Página', widgets: [{ id: 'nota', title: 'Nota', kind: 'text', markdown: 'Olá' }] }], datasets: [{ tenantId: A, workspaceId: WS1, kind: 'query', id: 'q-http', version: '3' }] };
    const created = await call('/v1/dashboards', { 'idempotency-key': 'dsh-http-create' }, author, body);
    assert.equal(created.status, 201, JSON.stringify(created.body)); assert.deepEqual(created.body.datasets, body.datasets);
    const id = created.body.application.ref.id;
    for (const command of ['discard', 'unpublish']) {
      assert.equal((await call(`/v1/dashboards/${id}/${command}`, { 'idempotency-key': `dsh-${command}-anon`, 'if-match': '"1"' }, null)).status, 401);
      assert.equal((await call(`/v1/dashboards/${id}/${command}`, { 'idempotency-key': `dsh-${command}-nomatch` })).status, 400);
      assert.equal((await call(`/v1/dashboards/${id}/${command}`, { 'if-match': '"1"' })).status, 400);
      assert.equal((await call(`/v1/dashboards/${id}/${command}`, { 'idempotency-key': `dsh-${command}-body`, 'if-match': '"1"' }, author, { title: 'x' })).status, 400);
      // No writing permission (discard) or publication permission (unpublish), or no reading: 404, without saying that it exists.
      for (const token of [reader, stranger]) assert.equal((await call(`/v1/dashboards/${id}/${command}`, { 'idempotency-key': `dsh-${command}-denied`, 'if-match': '"1"' }, token)).status, 404);
      // Never published: there is no version to return or to withdraw.
      const never = await call(`/v1/dashboards/${id}/${command}`, { 'idempotency-key': `dsh-${command}-never`, 'if-match': '"1"' });
      assert.equal(never.status, 409); assert.equal(never.body.code, 'invalid_transition');
    }
    assert.equal((await call(`/v1/dashboards/${id}/publish`, { 'idempotency-key': 'dsh-http-publish', 'if-match': '"1"' })).status, 201);
    const discarded = await call(`/v1/dashboards/${id}/discard`, { 'idempotency-key': 'dsh-http-discard', 'if-match': '"2"' });
    assert.equal(discarded.status, 201); assert.equal(discarded.headers.etag, '"3"'); assert.deepEqual(discarded.body.datasets, body.datasets);
    assert.equal((await call(`/v1/dashboards/${id}/unpublish`, { 'idempotency-key': 'dsh-http-unpublish', 'if-match': '"2"' })).status, 409);
    const unpublished = await call(`/v1/dashboards/${id}/unpublish`, { 'idempotency-key': 'dsh-http-unpublish', 'if-match': '"3"' });
    assert.equal(unpublished.status, 201); assert.equal(unpublished.headers.etag, '"4"'); assert.equal(unpublished.body.application.release, null);
    assert.equal((await w.get(`/v1/dashboards/${id}`, reader)).status, 404);
    assert.equal((await w.get(`/v1/dashboards/${id}/versions/v1`, author)).status, 404);
    assert.equal((await w.get(`/v1/dashboards/${id}/draft`, reader)).status, 200);

    // New list filters: popular (true) and parentId (identifier); another value is 400.
    assert.equal((await w.get('/v1/dashboards?popular=true', author)).status, 200);
    assert.deepEqual((await w.get('/v1/dashboards?popular=true', author)).body.items, []);
    assert.equal((await w.get('/v1/dashboards?popular=sim', author)).status, 400);
    assert.equal((await w.get(`/v1/dashboards?parentId=${encodeURIComponent('a/b')}`, author)).status, 400);
    assert.deepEqual((await w.get('/v1/dashboards?parentId=pasta-que-nao-existe', author)).body, { items: [], nextCursor: null });
    assert.deepEqual(w.unexpected, []);
  } finally { await w.close(); }
});
