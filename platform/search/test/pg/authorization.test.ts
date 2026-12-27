// Generic authorization of search for data recorded in the index (DAT-41): the owner records to which resource the policy belongs, the required column, if the line
// filter hides the item and the name of the "live" conference; the query uses only these columns and the ledger, and the live conference runs through an injected door.
// by owner. The late index never leaks and no table of another group is read by the Foundation. The list of permissions is closed (service and CHECK database):
// only the object of ontology (`object`, governed by his `object-type`) can load authorization, and complete; indexer no record more loose authorization.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Database } from '@datacube/db';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TenantSession } from '@datacube/db';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { decide, publishPolicy } from '@datacube/policy';
import type { PolicyRuleInput } from '@datacube/policy';
import { createSearchService, indexUpsert, indexUpsertMany, maxLiveRounds } from '../../src/index.ts';
import type { IndexEntry, LiveCheck } from '../../src/index.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws';
const sha = (c: string): string => `sha256:${c.repeat(64)}`;
let db: TestDb;
let app: Database;
const policyVersionKey = randomBytes(32);
const cursorKey = randomBytes(32);

/** The live items of each tenant; that's what the owner conference returns. */
const alive = new Map<string, Set<string>>([[A, new Set()], [B, new Set()]]);
const calls: Array<{ tenant: string; ids: string[] }> = [];
const liveCheck: LiveCheck = async (session, _workspaceId, ids) => {
  calls.push({ tenant: session.tenantId, ids });
  return new Set(ids.filter(id => alive.get(session.tenantId)!.has(id)));
};
const fixtureRevalidator = async (s: TenantSession, i: ResolvedIdentity, items: readonly { kind: string; id: string }[]) => new Set((await Promise.all(items.map(async item => (await decide(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: item.kind, id: item.id, version: 'current' }, operation: 'read', purpose: i.principal.purpose }, { versionKey: policyVersionKey })).allow ? `${item.kind}\u0000${item.id}` : null))).filter((value): value is string => value !== null));
const withHook = createSearchService({ cursorKey, policyVersionKey, live: { alive: liveCheck }, revalidate: { 'catalog-resource': fixtureRevalidator } });
const withoutHook = createSearchService({ cursorKey, policyVersionKey });
const otherName = createSearchService({ cursorKey, policyVersionKey, live: { outra: liveCheck } });

const principal = (subject: string, tenant = A): Principal => ({ tenantId: tenant, workspaceId: WS, subjectId: subject, subjectKind: 'human', groups: [], purpose: 'interactive', sessionExpiresAt: '2099-01-01T00:00:00.000Z' });
const identity = (subject: string, tenant = A): ResolvedIdentity => ({ principal: principal(subject, tenant), delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
const ctx = { requestId: 'req-auth' };
const search = (who: string, request: { q?: string; cursor?: string; limit?: number } = {}, tenant = A, service = withHook) => app.withTenant(tenant, s => service.query(s, identity(who, tenant), request, ctx));
const ids = async (who: string, request: { q?: string; limit?: number } = {}, tenant = A, service = withHook): Promise<string[]> => (await search(who, { limit: 1000, ...request }, tenant, service)).items.map(entry => entry.resource.id.replace(/^order:/, ''));
/** The object id in the index: `<tipo>:<chave>`; the tests only speak of the key. */
const oid = (key: string): string => `order:${key}`;
const rule = (tenant: string, spec: Omit<PolicyRuleInput, 'workspaceId'>) => app.withTenant(tenant, s => publishPolicy(s, { actor: principal('system-installer', tenant), requestId: 'seed' }, { ...spec, workspaceId: WS }));
const item = (key: string, extra: Partial<IndexEntry> = {}): IndexEntry => ({
  workspaceId: WS, kind: 'object', id: oid(key), version: 'r1', title: `Item ${key}`, snippet: 'coisa', sourceRevision: 1,
  authorization: { policyKind: 'object-type', policyId: 'order', requiredColumn: 'code', unfiltered: true, liveCheck: 'alive' },
  ...extra,
});

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  for (const tenant of [A, B]) {
    await rule(tenant, { policyId: 'ana-order', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'object-type', id: 'order' }, operations: ['read'], allowedColumns: ['code'] });
    await rule(tenant, { policyId: 'bia-all', subject: { kind: 'human', id: 'bia' }, resource: { kind: 'object-type' }, operations: ['read'], allowedColumns: ['code', 'name'] });
    await rule(tenant, { policyId: 'cid-filtered', subject: { kind: 'human', id: 'cid' }, resource: { kind: 'object-type', id: 'order' }, operations: ['read'], allowedColumns: ['code'], rowFilterDigest: sha('c') });
    await rule(tenant, { policyId: 'eli-sem-coluna', subject: { kind: 'human', id: 'eli' }, resource: { kind: 'object-type', id: 'order' }, operations: ['read'], allowedColumns: ['status'] });
    // dan has rule about the item's own resource type (object), not about the resource that governs it (object-type): this does not grant anything. And it has dataset
    // rule, which governs the item of a resource type outside the list of allowers (without permission in the index).
    await rule(tenant, { policyId: 'dan-object', subject: { kind: 'human', id: 'dan' }, resource: { kind: 'object' }, operations: ['read'], allowedColumns: ['code'] });
    await rule(tenant, { policyId: 'dan-dataset', subject: { kind: 'human', id: 'dan' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['code'] });
  }
});
after(async () => { await db.drop(); });

async function seed(tenant: string, entries: IndexEntry[], living: string[]): Promise<void> {
  await db.admin.query('DELETE FROM fundacao.search_index WHERE tenant_id = $1', [tenant]);
  await db.admin.query('DELETE FROM fundacao.deletion_ledger WHERE tenant_id = $1', [tenant]);
  await app.withTenant(tenant, s => indexUpsertMany(s, entries));
  alive.set(tenant, new Set(living.map(oid)));
  calls.length = 0;
}
const numbered = (count: number, prefix = 't'): string[] => Array.from({ length: count }, (_, index) => `${prefix}-${String(index + 1).padStart(2, '0')}`);

test('the item is governed by the rule of the resource that the owner pointed out, in the required column, and only appears if it is alive.', async () => {
  const all = numbered(4);
  await seed(A, all.map(id => item(id)), ['t-01', 't-03']);
  assert.deepEqual(await ids('ana'), ['t-01', 't-03']);
  assert.deepEqual(await ids('bia'), ['t-01', 't-03']);
  // Rule in the item's own resource type (dan) and without rule (zoe) grant nothing; line filter (cid) and unreleased column (eli) hide.
  for (const who of ['dan', 'zoe', 'cid', 'eli']) assert.deepEqual(await ids(who), [], who);
  // The dead item never came to the result, but the conference received only the marked ids.
  calls.length = 0;
  await ids('ana');
  assert.deepEqual(calls.flatMap(call => call.ids).sort(), all.map(oid));
  // Search text continues to be valid within the authorized.
  assert.deepEqual(await ids('ana', { q: 'Item t-03' }), ['t-03']);
});

test('without the conference registered (or registered under another name) the item that the request does not appear: closed failure', async () => {
  await seed(A, [item('t-01'), item('t-02')], ['t-01', 't-02']);
  assert.deepEqual(await ids('ana', {}, A, withHook), ['t-01', 't-02']);
  assert.deepEqual(await ids('ana', {}, A, withoutHook), []);
  assert.deepEqual(await ids('ana', {}, A, otherName), []);
});

test('page fills after conference: dead items did not turn empty page or move cursor (no repeated or skip item)', async () => {
  const all = numbered(12);
  await seed(A, all.map(id => item(id)), ['t-07', 't-08', 't-09', 't-11']);
  const seen: string[] = [];
  const sizes: number[] = [];
  let cursor: string | null | undefined;
  let pages = 0;
  do {
    const page = await search('ana', { limit: 2, ...(cursor ? { cursor } : {}) });
    sizes.push(page.items.length);
    seen.push(...page.items.map(entry => entry.resource.id.replace(/^order:/, '')));
    assert.equal(page.page.partial, false);
    cursor = page.page.nextCursor;
    pages++;
  } while (cursor && pages < 10);
  assert.deepEqual(seen, ['t-07', 't-08', 't-09', 't-11']);
  assert.deepEqual(sizes, [2, 2]);
  // Exact limit: 4 alive and 4 limit have no continuation.
  const exact = await search('ana', { limit: 4 });
  assert.equal(exact.page.nextCursor, null);
  assert.deepEqual(exact.items.map(entry => entry.resource.id.replace(/^order:/, '')), ['t-07', 't-08', 't-09', 't-11']);
});

test('many items rejected followed: the search continues until the page is filled, without "partial" sign that reveals hidden items', async () => {
  const all = numbered(40);
  await seed(A, all.map(id => item(id)), ['t-40']);
  const first = await search('ana', { limit: 2 });
  assert.deepEqual(first.items.map(entry => entry.resource.id.replace(/^order:/, '')), ['t-40']);
  assert.deepEqual([first.page.partial, first.page.nextCursor], [false, null]);
  assert.ok(calls.length > 5 && calls.length <= maxLiveRounds, `the conference was called ${calls.length} times`);
});

test('internal scanning limit: the page comes out short with cursor, without partial, and follow the cursor arrives live', async () => {
  const all = Array.from({ length: maxLiveRounds * 3 + 30 }, (_, index) => `u-${String(index + 1).padStart(4, '0')}`);
  const last = all[all.length - 1]!;
  await seed(A, all.map(id => item(id)), [last]);
  const first = await search('ana', { limit: 2 });
  assert.deepEqual([first.items.length, first.page.partial, first.page.nextCursor !== null], [0, false, true]);
  assert.ok(calls.length <= maxLiveRounds, `the conference was called ${calls.length} times`);
  const second = await search('ana', { limit: 2, cursor: first.page.nextCursor! });
  assert.deepEqual(second.items.map(entry => entry.resource.id.replace(/^order:/, '')), [last]);
  assert.equal(second.page.nextCursor, null);
});

test('ledger: the feature that governs the item and the item itself disappear from the search even with the index intact; rule repealed also', async () => {
  await seed(A, numbered(3).map(id => item(id)), numbered(3));
  assert.deepEqual(await ids('ana'), numbered(3));
  await db.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'object', 'order:t-02', 'administrative')", [A, WS]);
  assert.deepEqual(await ids('ana'), ['t-01', 't-03']);
  await db.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'object-type', 'order', 'administrative')", [A, WS]);
  assert.deepEqual(await ids('ana'), []);
  assert.deepEqual(await ids('bia'), []);
  // Rule repealed (new version ending in the past): no waiting for index.
  await seed(A, numbered(2).map(id => item(id)), numbered(2));
  assert.deepEqual(await ids('bia'), numbered(2));
  await rule(A, { policyId: 'bia-all', subject: { kind: 'human', id: 'bia' }, resource: { kind: 'object-type' }, operations: ['read'], allowedColumns: ['code'], expiresAt: new Date(Date.now() - 1000) });
  assert.deepEqual(await ids('bia'), []);
});

test('Tenant B does not see item of A, with the same identifier, and live conference of B runs in session of B', async () => {
  await seed(A, numbered(2).map(id => item(id)), numbered(2));
  await seed(B, [item('t-01'), item('t-09')], ['t-09']);
  assert.deepEqual(await ids('ana', {}, B), ['t-09']);
  assert.deepEqual(await ids('ana', {}, A), ['t-01', 't-02']);
  assert.ok(calls.every(call => call.tenant === B || call.tenant === A));
  assert.deepEqual(calls.filter(call => call.tenant === B).flatMap(call => call.ids).sort(), [oid('t-01'), oid('t-09')]);
});

test('the authorization records and updates in the index; type of resource outside the closed list follows the rule of the resource itself', async () => {
  await seed(A, [], []);
  // Dataset does not load authorization: it is worth the rule of the resource type itself (dan le dataset; ana no).
  await app.withTenant(A, s => indexUpsert(s, { workspaceId: WS, kind: 'dataset', id: 'ds-1', version: 'v1', title: 'Dataset ds-1', snippet: 'coisa', sourceRevision: 1 }));
  assert.deepEqual(await ids('dan'), ['ds-1']);
  assert.deepEqual(await ids('ana'), []);
  await app.withTenant(A, s => indexUpsert(s, item('t-01')));
  alive.set(A, new Set([oid('t-01')]));
  assert.deepEqual(await ids('ana'), ['t-01']);
  assert.deepEqual(await ids('dan'), ['ds-1'], 'the rule of the object resource type (dan-object) does not govern: the object follows the object-type');
  // A second recording of the owner updates the item and authorization.
  assert.equal(await app.withTenant(A, s => indexUpsert(s, item('t-01', { sourceRevision: 2, title: 'Item t-01 novo' }))), true);
  const row = (await db.admin.query("SELECT title, auth_kind, auth_id, auth_column, auth_unfiltered, live_check FROM fundacao.search_index WHERE tenant_id = $1 AND resource_kind = 'object'", [A])).rows[0];
  assert.deepEqual(row, { title: 'Item t-01 novo', auth_kind: 'object-type', auth_id: 'order', auth_column: 'code', auth_unfiltered: true, live_check: 'alive' });
});

/** The loose recordings that an indexer could try: each one must be refused by the service (closed list) and, regardless of it, by the database (CHECK). */
const loose: Array<[string, IndexEntry]> = [
  ['objeto com object-type mas sem coluna exigida, sem unfiltered e sem conferência de vivo (o caso provado)', item('c-01', { authorization: { policyKind: 'object-type', policyId: 'order' } })],
  ['objeto sem a propriedade identificadora exigida', item('c-02', { authorization: { policyKind: 'object-type', policyId: 'order', unfiltered: true, liveCheck: 'alive' } })],
  ['objeto que aparece mesmo com filtro de linha (unfiltered falso)', item('c-03', { authorization: { policyKind: 'object-type', policyId: 'order', requiredColumn: 'code', unfiltered: false, liveCheck: 'alive' } })],
  ['objeto sem conferência de vivo', item('c-04', { authorization: { policyKind: 'object-type', policyId: 'order', requiredColumn: 'code', unfiltered: true } })],
  ['objeto sem nenhuma autorização (cairia na regra do próprio recurso)', { ...item('c-05'), authorization: undefined as never }],
  ['objeto governado por outro tipo de recurso', item('c-06', { authorization: { policyKind: 'dataset', policyId: 'order', requiredColumn: 'code', unfiltered: true, liveCheck: 'alive' } })],
  ['objeto de um tipo governado pela regra de OUTRO tipo (o que o sujeito lê, não o do objeto)', item('c-07', { authorization: { policyKind: 'object-type', policyId: 'public', requiredColumn: 'code', unfiltered: true, liveCheck: 'alive' } })],
  ['recurso fora da lista fechada que pega emprestada a regra de outro', { workspaceId: WS, kind: 'dataset', id: 'ds-9', version: 'v1', title: 'Dataset ds-9', snippet: 'coisa', sourceRevision: 1, authorization: { policyKind: 'object-type', policyId: 'order', requiredColumn: 'code', unfiltered: true, liveCheck: 'alive' } }],
];
const rawInsert = (entry: IndexEntry) => app.withTenant(A, s => s.query(
  `INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision, auth_kind, auth_id, auth_column, auth_unfiltered, live_check)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
  [A, entry.workspaceId, entry.kind, entry.id, entry.version, entry.title, entry.snippet, entry.sourceRevision, entry.authorization?.policyKind ?? null, entry.authorization?.policyId ?? null,
    entry.authorization?.requiredColumn ?? null, entry.authorization?.unfiltered ?? false, entry.authorization?.liveCheck ?? null]));
const checkViolation = (error: unknown): boolean => (error as { code?: string }).code === '23514';

test('looser authorization than the owner\'s is refused by the search service (closed list) and the database (CHECK), and the owner continues to be able to correct the item', async () => {
  await seed(A, [item('t-01')], ['t-01']);
  const snapshot = async () => (await db.admin.query('SELECT resource_kind, resource_id, title, source_revision, auth_kind, auth_id, auth_column, auth_unfiltered, live_check FROM fundacao.search_index WHERE tenant_id = $1 ORDER BY 1, 2', [A])).rows;
  const before = await snapshot();
  for (const [what, entry] of loose) {
    // Highly revised: without the refusal, she would stop the owner (the lower revision of the owner would never overwrite).
    const high = { ...entry, sourceRevision: 999_999 };
    await assert.rejects(app.withTenant(A, s => indexUpsert(s, high)), RangeError, `indexUpsert: ${what}`);
    await assert.rejects(app.withTenant(A, s => indexUpsertMany(s, [item('t-02'), high])), RangeError, `indexUpsertMany: ${what}`);
    await assert.rejects(rawInsert(high), checkViolation, `banco: ${what}`);
  }
  // Nothing was recorded, not even the good item of the same lot (the refusal comes before any writing).
  assert.deepEqual(await snapshot(), before);
  // The database also refuses to loosen the item that already exists, by direct UPDATE.
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE fundacao.search_index SET auth_column = NULL, live_check = NULL, auth_unfiltered = false WHERE tenant_id = $1 AND resource_id = 'order:t-01'", [A])), checkViolation);
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE fundacao.search_index SET auth_id = 'public' WHERE tenant_id = $1 AND resource_id = 'order:t-01'", [A])), checkViolation);
  // Owner fixes the item normally, with the next revision, and the search shows what its type rule allows.
  assert.equal(await app.withTenant(A, s => indexUpsert(s, item('t-01', { sourceRevision: 2, title: 'Item t-01 corrigido' }))), true);
  alive.set(A, new Set([oid('t-01')]));
  assert.deepEqual(await ids('ana'), ['t-01']);
  assert.deepEqual(await ids('eli'), [], 'who does not read the identifier property does not see the object');
  // The original case of the review: object without required column would show the key to those who do not read the identifier property; now it does not even reach the index.
  await seed(A, [], []);
  await assert.rejects(app.withTenant(A, s => indexUpsert(s, item('c-01', { authorization: { policyKind: 'object-type', policyId: 'order' } }))), RangeError);
  assert.deepEqual(await ids('eli'), []);
});

test('revalidation port is closed by kind, including for objects', async () => {
  const dataset = { workspaceId: WS, kind: 'dataset', id: 'ds-closed', version: 'v1', title: 'Dataset', snippet: 'x', sourceRevision: 1 };
  await assert.rejects(app.withTenant(A, s => indexUpsert(s, { ...dataset, authorization: { revalidateCheck: 'job' } })), RangeError);
  await assert.rejects(app.withTenant(A, s => indexUpsert(s, item('closed', { authorization: { policyKind: 'object-type', policyId: 'order', requiredColumn: 'code', unfiltered: true, liveCheck: 'alive', revalidateCheck: 'catalog-resource' } }))), RangeError);
  await assert.rejects(app.withTenant(A, s => s.query(`INSERT INTO fundacao.search_index (tenant_id,workspace_id,resource_kind,resource_id,resource_version,title,snippet,source_revision,revalidate_check) VALUES ($1,$2,'dataset','raw-closed','v1','Raw','x',1,'job')`, [A, WS])), checkViolation);
});

test('searchable text of the object: only house in the property that the subject rule releases, without accent and at the beginning of word, and never leaves in the answer', async () => {
  await rule(A, { policyId: 'ivo-order', subject: { kind: 'human', id: 'ivo' }, resource: { kind: 'object-type' }, operations: ['read'], allowedColumns: ['code', 'name'] });
  await rule(A, { policyId: 'gil-segredo', subject: { kind: 'human', id: 'gil' }, resource: { kind: 'object-type', id: 'order' }, operations: ['read'], allowedColumns: ['code', 'secret'] });
  await seed(A, [
    item('t-01', { fields: { code: 't-01', name: 'Fotografia da barragem – Usina Corumbataí', secret: 'Projeto Sigiloso' } }),
    item('t-02', { fields: { name: 'Fazenda Ipanema' } }),
    item('t-03'),
  ], ['t-01', 't-02', 't-03']);
  // ivo reads code and name: find by name, with or without accent and in any box. ana reads only code: the name does not marry for her.
  for (const q of ['Corumbataí', 'corumbatai', 'USINA CORUMBATAI', 'barragem usina']) assert.deepEqual(await ids('ivo', { q }), ['t-01'], q);
  assert.deepEqual(await ids('ana', { q: 'corumbatai' }), []);
  // The text of a property that no rule releases finds nothing, nor to those who read others (ivo); the one who reads the property finds.
  assert.deepEqual(await ids('ivo', { q: 'sigiloso' }), []);
  assert.deepEqual(await ids('gil', { q: 'sigiloso' }), ['t-01']);
  // Words spread out in different properties, all readable, marry together; one of them unreadable knocks down the item.
  assert.deepEqual(await ids('gil', { q: 'sigiloso t-01' }), ['t-01']);
  assert.deepEqual(await ids('ivo', { q: 'sigiloso corumbatai' }), []);
  // Popup (prefix): every word houses with the beginning of any word of the title or legible text, not just with the beginning of the title.
  const prefix = (who: string, q: string) => app.withTenant(A, s => withHook.query(s, identity(who), { q, mode: 'prefix', limit: 50 }, ctx)).then(page => page.items.map(entry => entry.resource.id.replace(/^order:/, '')));
  assert.deepEqual(await prefix('ivo', 'corumb'), ['t-01']);
  assert.deepEqual(await prefix('ivo', 'barr usi'), ['t-01']);
  assert.deepEqual(await prefix('ivo', 'ipa'), ['t-02']);
  assert.deepEqual(await prefix('ivo', 't-0'), ['t-01', 't-02', 't-03'], 'the title (meditate) continues to marry');
  assert.deepEqual(await prefix('ana', 'corumb'), []);
  assert.deepEqual(await prefix('ivo', 'sigil'), []);
  // The result page (fulltext) requires the whole word.
  assert.deepEqual(await ids('ivo', { q: 'corumb' }), []);
  // The value never returns: title and snippet continue the metadata of the owner.
  const page = await search('ivo', { q: 'corumbatai' });
  assert.deepEqual(page.items.map(entry => [entry.title, entry.snippet, entry.name]), [['Item t-01', 'coisa', 'Item t-01']]);
  // The order by relevance only weighs the legible text: the term hidden in `secret` does not go up the item for those who do not read it.
  await seed(A, [item('r-01', { title: 'Item alfa', fields: { name: 'alfa' } }), item('r-02', { title: 'Item alfa', fields: { name: 'alfa', secret: 'alfa alfa alfa alfa' } })], ['r-01', 'r-02']);
  const ranked = async (who: string) => (await app.withTenant(A, s => withHook.query(s, identity(who), { q: 'alfa', sort: 'relevance', limit: 10 }, ctx))).items.map(entry => entry.resource.id.replace(/^order:/, ''));
  assert.deepEqual(await ranked('ivo'), ['r-01', 'r-02'], 'ivo does not read secret: tie in legible text, tie stable by title and id');
  assert.deepEqual(await ranked('gil'), ['r-02', 'r-01'], 'Who reads secret sees his weight');
});

test('searchable text only in the type of resource with rule per column: service and database refuse in the rest, and invalid fields do not enter', async () => {
  await seed(A, [], []);
  const dataset = { workspaceId: WS, kind: 'dataset', id: 'ds-fields', version: 'v1', title: 'Dataset', snippet: 'x', sourceRevision: 1 };
  await assert.rejects(app.withTenant(A, s => indexUpsert(s, { ...dataset, fields: { name: 'Corumbataí' } })), RangeError);
  for (const fields of [{}, { name: '' }, { 'nome com espaço': 'x' }, { name: 'a'.repeat(1001) }, { name: 'a\u0000b' }] as Record<string, string>[])
    await assert.rejects(app.withTenant(A, s => indexUpsert(s, item('f-01', { fields }))), RangeError, JSON.stringify(fields).slice(0, 40));
  await assert.rejects(app.withTenant(A, s => s.query(`INSERT INTO fundacao.search_index (tenant_id,workspace_id,resource_kind,resource_id,resource_version,title,snippet,source_revision,revalidate_check,search_fields) VALUES ($1,$2,'dataset','raw-fields','v1','Raw','x',1,'catalog-resource','{"name":"x"}')`, [A, WS])), checkViolation);
  await assert.rejects(app.withTenant(A, s => s.query(`INSERT INTO fundacao.search_index (tenant_id,workspace_id,resource_kind,resource_id,resource_version,title,snippet,source_revision,auth_kind,auth_id,auth_column,auth_unfiltered,live_check,search_fields) VALUES ($1,$2,'object','order:raw','r1','Raw','x',1,'object-type','order','code',true,'alive','["x"]')`, [A, WS])), checkViolation);
  // Save without fields deletes the previous ones (the object lost text).
  await app.withTenant(A, s => indexUpsert(s, item('f-02', { fields: { name: 'Corumbataí' } })));
  await app.withTenant(A, s => indexUpsert(s, item('f-02', { sourceRevision: 2 })));
  assert.deepEqual((await db.admin.query("SELECT search_fields FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = 'order:f-02'", [A])).rows, [{ search_fields: null }]);
});
