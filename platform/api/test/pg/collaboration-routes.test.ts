// Collaboration routes (DAT-93) by the actual API: authentication before the body, comment, reply, :resolve and :reopen, presence and 404 without access.
// Disposable test unique PostgreSQL; no installation of the product is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createRunsService } from '@datacube/runs';
import { adminContext } from '@datacube/runs/testing';
import { isValid } from '@datacube/contracts-ts';
import { buildApp } from '../../src/index.ts';

test('comment and presence routes: contract, authentication, scope and 404 without access', async () => {
  const testDb = await createTestDb();
  const db = testDb.openApp(2);
  const idp = await TestIdp.start();
  const policy = { versionKey: randomBytes(32) };
  const catalog = createCatalogService({ policy, cursorKey: randomBytes(32), publisher: new FakeSnapshotPublisher() });
  const runs = createRunsService({ policy });
  const app = buildApp({ context: { readiness: [], db, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policy.versionKey }), policy, catalog }, runs } });
  try {
    await db.withTenant('tenant-a', async session => {
      const ctx = adminContext('tenant-a', 'ws-1');
      for (const subjectId of ['ana', 'bob', 'outsider']) await grantMembership(session, ctx, { workspaceId: 'ws-1', subjectId, subjectKind: 'human', groups: [] });
      for (const subjectId of ['ana', 'bob']) await publishPolicy(session, ctx, { policyId: `read-nb-${subjectId}`, workspaceId: 'ws-1', subject: { kind: 'human', id: subjectId }, resource: { kind: 'notebook', id: 'nb-1' }, operations: ['read'] });
      await session.query("INSERT INTO transformacao.notebooks (tenant_id,workspace_id,notebook_id,current_version) VALUES ('tenant-a','ws-1','nb-1','v1')");
    });
    const tokens = Object.fromEntries(await Promise.all(['ana', 'bob', 'outsider'].map(async sub => [sub, await idp.token({ sub, tenant: 'tenant-a', scope: 'datacube.read' })])));
    const call = (who: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, key?: string) => app.inject({
      method, url, ...(payload === undefined ? {} : { payload: payload as object }),
      headers: { ...(who ? { authorization: `Bearer ${tokens[who]}`, 'x-datacube-workspace': 'ws-1' } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    });
    const base = '/v1/notebooks/nb-1/comment-threads';
    assert.equal((await call(null, 'POST', base, { text: 'x' }, 'k0')).statusCode, 401);
    assert.equal((await call('ana', 'POST', base, { text: 'oi' })).statusCode, 400, 'Idempotency-Key is mandatory');
    const created = await call('ana', 'POST', base, { anchor: { cellId: 'c1', startOffset: 0, endOffset: 3, quote: 'abc', version: 1 }, text: 'Olá' }, 'k1');
    assert.equal(created.statusCode, 201, created.body);
    const thread = created.json();
    assert.ok(isValid('CommentThread', thread));
    assert.match(String(created.headers.location), /comment-threads\//);
    const reply = await call('bob', 'POST', `${base}/${thread.id}/comments`, { text: 'Resposta' }, 'k2');
    assert.equal(reply.statusCode, 201, reply.body);
    const resolved = await call('bob', 'POST', `${base}/${thread.id}:resolve`);
    assert.equal(resolved.statusCode, 200, resolved.body);
    assert.equal(resolved.json().state, 'resolved');
    const reopened = await call('ana', 'POST', `${base}/${thread.id}:reopen`);
    assert.equal(reopened.json().state, 'open');
    const comment = reply.json().comments[1];
    assert.equal((await call('ana', 'PATCH', `${base}/${thread.id}/comments/${comment.id}`, { text: 'não é meu' })).statusCode, 403);
    assert.equal((await call('bob', 'PATCH', `${base}/${thread.id}/comments/${comment.id}`, { text: 'Resposta editada' })).statusCode, 200);
    const deleted = await call('bob', 'DELETE', `${base}/${thread.id}/comments/${comment.id}`);
    assert.equal(deleted.statusCode, 200); assert.equal(deleted.json().comments[1].text, null);
    const page = await call('bob', 'GET', `${base}?state=open&limit=10`);
    assert.equal(page.statusCode, 200); assert.ok(isValid('CommentThreadPage', page.json())); assert.equal(page.json().counts.open, 1);
    assert.equal((await call('bob', 'GET', `${base}?limit=0`)).statusCode, 400);
    const beat = await call('ana', 'POST', '/v1/notebooks/nb-1/presence');
    assert.equal(beat.statusCode, 200, beat.body); assert.ok(isValid('PresenceList', beat.json()));
    assert.deepEqual((await call('bob', 'GET', '/v1/notebooks/nb-1/presence')).json().items.map((p: { subjectId: string }) => p.subjectId), ['ana']);
    // no read: 404 equals nonexistent
    for (const [method, url] of [['GET', base], ['GET', `${base}/${thread.id}`], ['POST', '/v1/notebooks/nb-1/presence'], ['GET', '/v1/notebooks/nb-1/presence']] as const) assert.equal((await call('outsider', method, url)).statusCode, 404, url);
    assert.equal((await call('outsider', 'POST', base, { text: 'x' }, 'k9')).statusCode, 404);
    assert.equal((await call('ana', 'GET', '/v1/notebooks/nao-existe/comment-threads')).statusCode, 404);
    assert.equal((await call('ana', 'GET', '/v1/queries/nao-existe/versions')).statusCode, 404);
    assert.equal((await call('ana', 'POST', '/v1/queries/nao-existe/versions/1/restore', undefined, 'k8')).statusCode, 400, 'Mandatory If-Match');
  } finally {
    await app.close();
    await idp.stop();
    await testDb.drop();
  }
});
