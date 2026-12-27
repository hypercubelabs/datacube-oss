import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Database, TenantSession } from '@datacube/db';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import { Refusal } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { decide, publishPolicy } from '@datacube/policy';
import { createSearchService, indexRemove, indexUpsert, maxLimit } from '../../src/index.ts';

const A = 'tenant-a';
const WS = 'ws';
let db: TestDb;
let app: Database;
const policyVersionKey = randomBytes(32);
const fixtureRevalidator = async (session: TenantSession, subject: ResolvedIdentity, items: readonly { kind: string; id: string }[]) => new Set((await Promise.all(items.map(async item => (await decide(session, subject, { resource: { tenantId: session.tenantId, workspaceId: subject.principal.workspaceId, kind: item.kind, id: item.id, version: 'current' }, operation: 'read', purpose: subject.principal.purpose }, { versionKey: policyVersionKey })).allow ? `${item.kind}\u0000${item.id}` : null))).filter((value): value is string => value !== null));
const service = () => createSearchService({ cursorKey: randomBytes(32), policyVersionKey, revalidate: { 'catalog-resource': fixtureRevalidator } });
const search = service();

const principal: Principal = { tenantId: A, workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: [], purpose: 'interactive', sessionExpiresAt: '2099-01-01T00:00:00.000Z' };
const identity = (delegate: ResolvedIdentity['delegate'] = null): ResolvedIdentity => ({ principal, delegate, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
const ctx = { requestId: 'req-s' };
const query = (request: Parameters<typeof search.query>[2] = {}) => app.withTenant(A, s => search.query(s, identity(), request, ctx));
const entry = (id: string, title: string, extra: Partial<Parameters<typeof indexUpsert>[1]> = {}) => ({ workspaceId: WS, kind: 'dataset', id, version: 'v1', title, snippet: `snippet ${id}`, sourceRevision: 1, ...extra });

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await app.withTenant(A, async s => {
    const actor: Principal = { ...principal, subjectId: 'system-installer', subjectKind: 'service' };
    await publishPolicy(s, { actor, requestId: 'seed' }, { policyId: 'ana-all', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['read'] });
    await publishPolicy(s, { actor, requestId: 'seed' }, { policyId: 'ana-query', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'query' }, operations: ['read'] });
    await publishPolicy(s, { actor, requestId: 'seed' }, { policyId: 'ana-dashboard', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dashboard' }, operations: ['read'] });
    for (const [id, title] of [['b', 'Beta'], ['a', 'Alfa'], ['c', 'Beta'], ['d', 'Delta']] as const) await indexUpsert(s, entry(id, title));
  });
});
after(async () => { await db.drop(); });

test('configuration: short cursor key and validity outside 30..3600 are refused', () => {
  assert.throws(() => createSearchService({ cursorKey: randomBytes(31), policyVersionKey }), RangeError);
  assert.throws(() => createSearchService({ cursorKey: randomBytes(32), policyVersionKey: randomBytes(31) }), RangeError);
  for (const cursorTtlSeconds of [0, 29, 3601, 1.5]) assert.throws(() => createSearchService({ cursorKey: randomBytes(32), policyVersionKey, cursorTtlSeconds }), RangeError);
  assert.ok(service());
});

test('title sorting, then type and id (stable tie)', async () => {
  const page = await query();
  assert.deepEqual(page.items.map(item => item.resource.id), ['a', 'b', 'c', 'd']);
});

test('limit and query outside the rules saw 400 without touching the index', async () => {
  for (const limit of [0, -1, maxLimit + 1, 1.5, Number.NaN]) {
    await assert.rejects(query({ limit }), (error: unknown) => error instanceof Refusal && error.status === 400, String(limit));
  }
  await assert.rejects(query({ q: 'x'.repeat(257) }), (error: unknown) => error instanceof Refusal && error.status === 400);
  assert.equal((await query({ limit: maxLimit })).items.length, 4);
});

test('NUL in query is 400 (Refusal), never database error', async () => {
  await assert.rejects(query({ q: 'a\u0000b' }), (error: unknown) => error instanceof Refusal && error.status === 400 && error.details[0]?.field === 'q');
});

test('empty query or only spaces list everything; query without lexemas does not house anything', async () => {
  assert.equal((await query({ q: '   ' })).items.length, 4);
  assert.deepEqual((await query({ q: '!!! ???' })).items, []);
});

test('global filters, literal prefix and recency belong to the current subject', async () => {
  await app.withTenant(A, async s => {
    await indexUpsert(s, { ...entry('glob-a', '100% relatório'), kind: 'query', sourceRevision: 2, ownerSubjectId: 'ana', path: '/Shared/Relatórios', updatedAt: new Date('2026-10-20T00:00:00Z') });
    await indexUpsert(s, { ...entry('glob-b', '100% antigo'), kind: 'dashboard', sourceRevision: 2, ownerSubjectId: 'bia', path: '/Shared', updatedAt: new Date('2026-10-10T00:00:00Z') });
    await s.query("INSERT INTO fundacao.user_activity(tenant_id,workspace_id,subject_id,activity,resource_kind,resource_id,at) VALUES($1,$2,'ana','recent','dashboard','glob-b','2026-10-22T00:00:00Z'),($1,$2,'bia','recent','query','glob-a','2026-10-23T00:00:00Z')", [A, WS]);
  });
  const prefix = await query({ q: '100%', mode: 'prefix', types: ['query'], owner: 'ana', updatedAfter: '2026-10-19T00:00:00Z', sort: 'relevance' });
  assert.deepEqual(prefix.items.map(item => item.resource.id), ['glob-a']);
  assert.deepEqual(prefix.items[0], { resource: { tenantId: A, workspaceId: WS, kind: 'query', id: 'glob-a', version: 'v1' }, title: '100% relatório', snippet: 'snippet glob-a', kind: 'query', name: '100% relatório', path: '/Shared/Relatórios', ownerSubjectId: 'ana', updatedAt: '2026-10-20T00:00:00.000Z' });
  // Bia's opening does not favor Ana's consultation; only Ana's recent one appears first.
  const relevant = await query({ q: '100%', mode: 'prefix', sort: 'relevance' });
  assert.equal(relevant.items[0]!.resource.id, 'glob-b');
  await assert.rejects(query({ types: ['bad/type'] }), (error: unknown) => error instanceof Refusal && error.status === 400);
  await assert.rejects(query({ updatedAfter: '2026-10-24T00:00:00Z', updatedBefore: '2026-10-20T00:00:00Z' }), (error: unknown) => error instanceof Refusal && error.status === 400);
});

test('owner port reviled before display and without closed fault composition', async () => {
  await app.withTenant(A, s => indexUpsert(s, {
    ...entry('owner-check', 'Somente pelo dono'), kind: 'query', sourceRevision: 3,
    authorization: { revalidateCheck: 'catalog-resource' },
  }));
  const bare = createSearchService({ cursorKey: randomBytes(32), policyVersionKey });
  const closed = await app.withTenant(A, s => bare.query(s, identity(), { q: 'somente' }, ctx));
  assert.deepEqual(closed.items, []);
  const checked = createSearchService({ cursorKey: randomBytes(32), policyVersionKey, revalidate: { 'catalog-resource': fixtureRevalidator } });
  const allowed = await app.withTenant(A, s => checked.query(s, identity(), { q: 'somente' }, ctx));
  assert.deepEqual(allowed.items.map(item => item.resource.id), ['owner-check']);
});

test('the main of the search never has delegation', async () => {
  await assert.rejects(app.withTenant(A, s => search.query(s, identity({ subjectId: 'svc', groups: [] }), {}, ctx)), (error: unknown) => error instanceof Refusal && error.status === 403);
});

test('indexUpsert respects the font revision and indexRemove deletes; title and snippet are validated by database', async () => {
  assert.equal(await app.withTenant(A, s => indexUpsert(s, entry('e', 'Épsilon', { sourceRevision: 4 }))), true);
  assert.equal(await app.withTenant(A, s => indexUpsert(s, entry('e', 'Antigo', { sourceRevision: 3 }))), false);
  assert.equal(await app.withTenant(A, s => indexUpsert(s, entry('e', 'Épsilon 2', { sourceRevision: 4 }))), true);
  assert.deepEqual((await query({ q: 'épsilon' })).items.map(item => item.title), ['Épsilon 2']);
  assert.equal(await app.withTenant(A, s => indexRemove(s, { workspaceId: WS, kind: 'dataset', id: 'e' })), true);
  assert.equal(await app.withTenant(A, s => indexRemove(s, { workspaceId: WS, kind: 'dataset', id: 'e' })), false);
  await assert.rejects(app.withTenant(A, s => indexUpsert(s, entry('f', ''))));
});

test('the index is by tenant: index in the context of A does not appear in the b', async () => {
  const other = await app.withTenant('tenant-b', s => s.query('SELECT count(*)::int AS n FROM fundacao.search_index'));
  assert.equal(other.rows[0]!.n, 0);
});

test('accent and box don\'t matter in any feature, and popup house the beginning of any title word', async () => {
  await app.withTenant(A, s => indexUpsert(s, entry('acervo', 'Relatório de Operação – São Paulo')));
  for (const q of ['operacao', 'OPERAÇÃO', 'sao paulo', 'relatorio operação']) assert.deepEqual((await query({ q })).items.map(item => item.resource.id), ['acervo'], q);
  for (const q of ['opera', 'paul', 'sao pa', 'rel oper', 'SÃO']) assert.deepEqual((await query({ q, mode: 'prefix' })).items.map(item => item.resource.id), ['acervo'], q);
  assert.deepEqual((await query({ q: 'opera' })).items, [], 'the results page requires the whole word');
  assert.deepEqual((await query({ q: 'paulo rio', mode: 'prefix' })).items, [], 'Every word of the request must be married.');
  assert.equal(await app.withTenant(A, s => indexRemove(s, { workspaceId: WS, kind: 'dataset', id: 'acervo' })), true);
});
