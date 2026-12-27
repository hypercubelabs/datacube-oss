import assert from 'node:assert/strict';
import test from 'node:test';
import { createSemanticSource, processSemanticWork, SEMANTIC_MODEL_DIGEST } from '@datacube/ai-tess';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS1, buildWorld, installer } from './world.ts';

test('AI Search HTTP persists the endpoint and queries only its authorized canonical index', async t => {
  const w = await buildWorld();
  t.after(() => w.close());
  const admin = { actor: installer(A), requestId: 'ai-search-proof' };
  await w.app.withTenant(A, async s => {
    for (const [kind, operations] of [
      ['ai-search-endpoint', ['create']],
      ['knowledge-chunk', ['create', 'read', 'write']],
      ['semantic-index', ['create']],
    ] as const) await publishPolicy(s, admin, {
      policyId: 'ai-search-proof-' + kind, workspaceId: WS1, subject: { kind: 'human', id: 'ana' },
      resource: { kind }, operations: [...operations],
    });
  });
  const ana = await w.token({ sub: 'ana', tenant: A, workspace: WS1 });
  const bob = await w.token({ sub: 'bob', tenant: A, workspace: WS1 });
  const other = await w.token({ sub: 'zed', tenant: B });
  const prefix = '/v1/ai-search/endpoints';
  const req = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, input?: {
    body?: object; key?: string; etag?: string; token?: string | null;
  }) => {
    const token = input?.token === undefined ? ana : input.token;
    return w.fastify.inject({ method, url, headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(input?.key ? { 'idempotency-key': input.key } : {}),
      ...(input?.etag ? { 'if-match': input.etag } : {}),
    }, ...(input?.body ? { payload: input.body } : {}) });
  };

  assert.equal((await req('GET', prefix, { token: null })).statusCode, 401);
  const base = { name: 'proof-search', endpointType: 'STANDARD' };
  const unsupported = await req('POST', prefix, { body: { ...base, endpointType: 'STORAGE_OPTIMIZED' }, key: 'storage' });
  assert.equal(unsupported.statusCode, 422, unsupported.body);
  assert.equal((await req('POST', prefix, { body: { ...base, targetQps: 10 }, key: 'qps' })).statusCode, 422);
  assert.equal((await req('POST', prefix, { body: base, key: 'bob-create', token: bob })).statusCode, 403);
  const created = await req('POST', prefix, { body: base, key: 'endpoint-create' });
  assert.equal(created.statusCode, 201, created.body);
  const endpoint = created.json();
  assert.deepEqual([endpoint.state, endpoint.indexes, endpoint.revision], ['empty', [], 1]);
  const path = prefix + '/' + endpoint.ref.id;
  assert.equal(created.headers.location, path);
  assert.equal((await req('POST', prefix, { body: base, key: 'endpoint-create' })).json().ref.id, endpoint.ref.id);
  assert.equal((await req('POST', prefix, { body: base, key: 'name-conflict' })).statusCode, 409);
  assert.equal((await req('GET', path, { token: other })).statusCode, 404);
  assert.deepEqual((await req('GET', prefix, { token: bob })).json().items, []);
  assert.equal((await req('GET', prefix + '?limit=1')).json().items[0].ref.id, endpoint.ref.id);

  const doc = await req('POST', '/v1/tess-documents', {
    body: { id: 'endpoint-proof-doc', title: 'Acervo', text: 'Inventário de teste sintético', classification: 'internal' }, key: 'doc',
  });
  assert.equal(doc.statusCode, 201, doc.body);
  const index = await req('POST', '/v1/semantic-indexes', {
    body: { name: 'Proof index', sources: [{ kind: 'document', documentId: 'endpoint-proof-doc' }] }, key: 'index',
  });
  assert.equal(index.statusCode, 202, index.body);
  const indexId = index.json().ref.id;
  assert.equal((await req('POST', path + '/query', { body: { indexId, query: 'inventário' }, key: 'missing-revision' })).statusCode, 400);
  assert.equal((await req('POST', path + '/query', { body: { indexId, query: 'inventário' }, key: 'unbound', etag: '"1"' })).statusCode, 404);
  assert.equal((await req('PATCH', path, { body: { indexIds: ['missing'] }, key: 'missing-index', etag: '"1"' })).statusCode, 404);
  const attached = await req('PATCH', path, { body: { indexIds: [indexId] }, key: 'attach', etag: '"1"' });
  assert.equal(attached.statusCode, 200, attached.body);
  assert.equal(attached.json().state, 'unavailable');
  assert.equal((await req('DELETE', path, { key: 'delete-bound', etag: '"2"' })).statusCode, 409);
  // Index in use by endpoint: who has access receives 409; whoever does not have access does not find out that it exists (404).
  assert.equal((await req('DELETE', '/v1/semantic-indexes/' + indexId, { key: 'index-bound', etag: '"1"', token: other })).statusCode, 404);
  assert.equal((await req('DELETE', '/v1/semantic-indexes/' + indexId, { key: 'index-bound', etag: '"1"' })).statusCode, 409);

  await w.app.withTenant(A, s => publishPolicy(s, admin, {
    policyId: 'ai-search-bob-view', workspaceId: WS1, subject: { kind: 'human', id: 'bob' },
    resource: { kind: 'ai-search-endpoint', id: endpoint.ref.id }, operations: ['read'],
  }));
  const visible = await req('GET', path, { token: bob });
  assert.equal(visible.statusCode, 200, visible.body);
  assert.deepEqual([visible.json().state, visible.json().indexes], ['empty', []]);
  assert.equal((await req('POST', path + '/query', { body: { indexId, query: 'inventário' }, key: 'bob-query', etag: '"2"', token: bob })).statusCode, 403);
  assert.equal((await req('POST', path + '/query', { body: { indexId: 'missing', query: 'inventário' }, key: 'bob-unknown', etag: '"2"', token: bob })).statusCode, 403);
  await w.app.withTenant(A, s => publishPolicy(s, admin, {
    policyId: 'ai-search-bob-view', workspaceId: WS1, subject: { kind: 'human', id: 'bob' },
    resource: { kind: 'ai-search-endpoint', id: endpoint.ref.id }, operations: ['read', 'execute'],
  }));
  assert.equal((await req('POST', path + '/query', { body: { indexId, query: 'inventário' }, key: 'bob-execute', etag: '"2"', token: bob })).statusCode, 404);
  const issue = async (name: string, scopes: Array<{ family: string; access: string }>) => {
    const issued = await req('POST', '/v1/access-tokens', {
      body: { name, scopes, expiresAt: new Date(Date.now() + 3600000).toISOString() }, key: name,
    });
    assert.equal(issued.statusCode, 201);
    return issued.json().secret as string;
  };
  const foundation = { family: 'fundacao', access: 'write' };
  const tess = { family: 'tess', access: 'write' };
  const foundationOnly = await issue('foundation-only', [foundation]);
  const tessOnly = await issue('tess-only', [tess]);
  const both = await issue('combined-scope', [foundation, tess]);
  assert.equal((await req('GET', path, { token: foundationOnly })).statusCode, 403);
  assert.equal((await req('POST', prefix, { body: base, key: 'endpoint-create', token: foundationOnly })).statusCode, 403);
  assert.equal((await req('POST', path + '/query', { body: { indexId, query: 'inventário' }, key: 'scope-query', etag: '"2"', token: tessOnly })).statusCode, 403);
  assert.equal((await req('GET', path, { token: both })).statusCode, 200);

  const identity: ResolvedIdentity = {
    principal: { tenantId: A, workspaceId: WS1, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3600000).toISOString() },
    delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
  };
  const policy = { versionKey: w.cursorKey };
  const source = createSemanticSource({ policy, ontology: w.ontology, cursorKey: w.cursorKey });
  const vector = Array.from({ length: 384 }, (_, i) => i === 0 ? 1 : 0);
  const worker = {
    db: w.app, tenantId: A, subject: 'test-worker', identityFor: async () => identity, source, policy,
    cursorKey: w.cursorKey, modelDigest: SEMANTIC_MODEL_DIGEST,
    embedder: { async embed(input: { texts: string[]; modelDigest: string }) {
      return { vectors: input.texts.map(() => vector), modelDigest: input.modelDigest, truncated: input.texts.map(() => false) };
    } },
  };
  assert.equal(await processSemanticWork(worker), true);
  assert.equal((await req('GET', path)).json().state, 'online');
  const queryInput = { body: { indexId, query: 'inventário', limit: 5 }, key: 'query', etag: '"2"' };
  assert.equal((await req('POST', path + '/query', { ...queryInput, etag: '"1"' })).statusCode, 409);
  const search = await req('POST', path + '/query', { ...queryInput, token: both });
  assert.equal(search.statusCode, 202, search.body);
  assert.equal((await req('POST', path + '/query', queryInput)).json().id, search.json().id);
  assert.equal(await processSemanticWork(worker), true);
  const result = await req('GET', String(search.headers.location));
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().results[0]?.text, 'Inventário de teste sintético');
  assert.equal((await req('GET', String(search.headers.location), { token: bob })).statusCode, 404);

  assert.equal((await req('PATCH', path, { body: { indexIds: [] }, key: 'old', etag: '"1"' })).statusCode, 409);
  const detached = await req('PATCH', path, { body: { indexIds: [] }, key: 'detach', etag: '"2"' });
  assert.equal(detached.statusCode, 200, detached.body);
  assert.equal(detached.json().state, 'empty');
  assert.equal((await req('POST', path + '/query', { ...queryInput, etag: '"3"' })).statusCode, 404);
  assert.equal((await req('DELETE', path, { key: 'delete', etag: '"3"' })).statusCode, 204);
  assert.equal((await req('DELETE', path, { key: 'delete', etag: '"3"' })).statusCode, 204);
  assert.equal((await req('GET', path)).statusCode, 404);
  assert.equal((await req('GET', '/v1/semantic-indexes/' + indexId)).statusCode, 200);
  assert.deepEqual(w.unexpected, []);
});
