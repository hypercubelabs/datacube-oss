// F1-SEC-02 (search) by API: only returns, and only counts to continue, what the subject can read now.
// Includes the late index: item revoked, deleted or not yet indexed does not leak or disappear by mistake.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { SearchPage } from '@datacube/contracts-ts';
import { indexUpsert } from '@datacube/search';
import { publishPolicy } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { A, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => { w = await buildWorld(); });
after(async () => { await w.close(); });

const titles = (page: SearchPage) => page.items.map(item => item.title);
const search = async (query: string, token?: string): Promise<SearchPage> => {
  const response = await w.get(`/v1/search${query}`, token ?? await w.token({ sub: 'ana' }));
  assert.equal(response.status, 200, response.raw);
  assert.ok(isValid('SearchPage', response.body), response.raw);
  return response.body;
};
const policyAs = (spec: Parameters<typeof publishPolicy>[2]) => w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'seed-search' }, spec));

test('ana sees only what the rules allow: no ds-hr, ds-secret, deleted, other workspace or other tenant', async () => {
  const page = await search('');
  // Alphabetical order stable; ds-deleted is in the ledger, ds-hr and ds-secret have no rule.
  assert.deepEqual(titles(page), ['Alfa de vendas', 'Relatório de vendas', 'Vendas mensais']);
  assert.deepEqual(page.items.map(item => item.resource.id), ['ds-alpha', 'report-1', 'ds-sales']);
  for (const item of page.items) assert.deepEqual([item.resource.tenantId, item.resource.workspaceId], [A, WS1]);
  assert.equal(page.page.nextCursor, null);
  assert.equal(page.page.partial, false);
  assert.equal(page.page.order, 'title:asc');
  assert.equal(page.page.limit, 100);
  const sales = page.items.find(item => item.resource.id === 'ds-sales')!;
  assert.equal(sales.resource.version, 'v3');
  assert.equal(sales.snippet, 'Receita por região e mês');
});

test('the search text only marries what is allowed; the forbidden and nonexistent respond equally to the', async () => {
  assert.deepEqual(titles(await search('?q=vendas')), ['Alfa de vendas', 'Relatório de vendas', 'Vendas mensais']);
  assert.deepEqual(titles(await search('?q=receita')), ['Vendas mensais']);
  // "leave", "wages" and "secret" only exist in prohibited items: no bit of information.
  const forbidden = await search('?q=folha');
  const secret = await search('?q=segredo');
  const nothing = await search('?q=zzzxxyy');
  for (const page of [forbidden, secret, nothing]) {
    assert.deepEqual(page.items, []);
    assert.equal(page.page.nextCursor, null);
    assert.equal(page.page.partial, false);
  }
  // Search for a term that is in a forbidden item but also in a allowed one: only the allowed one appears.
  assert.deepEqual(titles(await search('?q=benef%C3%ADcios')), []);
  assert.deepEqual(titles(await search('?q=vendas%20mensais')), ['Vendas mensais']);
});

test('who has no rule gets empty list with 200, identical to a search without result', async () => {
  const bob = await search('', await w.token({ sub: 'bob' }));
  assert.deepEqual(bob.items, []);
  assert.equal(bob.page.nextCursor, null);
});

test('each tenant only sees his: the same dataset identifier in another tenant does not collide or leak', async () => {
  const zed = await search('', await w.token({ sub: 'zed', tenant: 'tenant-b' }));
  assert.deepEqual(titles(zed), ['Vendas do tenant B', 'Vendas mensais (B)']);
  const ana = await search('?q=tenant');
  assert.deepEqual(ana.items, []);
});

test('pagination: continuation only exists if there are more AUTORIZADOS items', async () => {
  // Permitted and prohibited items interspersed in the order of title.
  await w.app.withTenant(A, async s => {
    const base = { workspaceId: WS1, version: 'v1', snippet: 'pagina', sourceRevision: 1 };
    await indexUpsert(s, { ...base, kind: 'dataset', id: 'ds-p-a-ok', title: 'Pag A permitido' });
    await indexUpsert(s, { ...base, kind: 'dataset', id: 'ds-p-b-no', title: 'Pag B proibido' });
    await indexUpsert(s, { ...base, kind: 'dataset', id: 'ds-p-c-ok', title: 'Pag C permitido' });
    await indexUpsert(s, { ...base, kind: 'dataset', id: 'ds-p-d-no', title: 'Pag D proibido' });
    await indexUpsert(s, { ...base, kind: 'dataset', id: 'ds-p-e-ok', title: 'Pag E permitido' });
    await indexUpsert(s, { ...base, kind: 'dataset', id: 'ds-p-f-no', title: 'Pag F proibido' });
  });
  for (const id of ['ds-p-a-ok', 'ds-p-c-ok', 'ds-p-e-ok']) {
    await policyAs({ policyId: `pag-${id}`, workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id }, operations: ['read'] });
  }
  const first = await search('?q=pagina&limit=1');
  assert.deepEqual(titles(first), ['Pag A permitido']);
  assert.ok(first.page.nextCursor);
  const second = await search(`?q=pagina&limit=1&cursor=${encodeURIComponent(first.page.nextCursor!)}`);
  assert.deepEqual(titles(second), ['Pag C permitido']);
  assert.ok(second.page.nextCursor);
  const third = await search(`?q=pagina&limit=1&cursor=${encodeURIComponent(second.page.nextCursor!)}`);
  assert.deepEqual(titles(third), ['Pag E permitido']);
  // After E only prohibited items remain: the last page does not announce continuation.
  assert.equal(third.page.nextCursor, null);
  // Bigger page: all at once, not to mention the forbidden ones.
  assert.deepEqual(titles(await search('?q=pagina&limit=10')), ['Pag A permitido', 'Pag C permitido', 'Pag E permitido']);
});

test('adulterated cursor, other subject, other consultation or old policy is refused without content', async () => {
  const first = await search('?limit=1');
  const cursor = first.page.nextCursor!;
  assert.ok(cursor);
  const expectInvalid = async (query: string, token?: string) => {
    const response = await w.get(`/v1/search${query}`, token ?? await w.token({ sub: 'ana' }));
    assert.equal(response.status, 400, response.raw);
    assert.equal(response.body.code, 'invalid_schema');
    assert.ok(response.body.details.every((detail: { field: string }) => detail.field === 'cursor'));
    assert.ok(!('items' in response.body) && !response.raw.includes('Vendas'));
  };
  const [payload, signature] = cursor.split('.');
  const body = JSON.parse(Buffer.from(payload!, 'base64url').toString());
  const forged = Buffer.from(JSON.stringify({ ...body, n: 0, s: 'carol' })).toString('base64url');
  await expectInvalid(`?limit=1&cursor=${forged}.${signature}`);
  await expectInvalid(`?limit=1&cursor=${payload}.${signature!.replace(/^./, ch => (ch === 'A' ? 'B' : 'A'))}`);
  await expectInvalid('?limit=1&cursor=lixo');
  await expectInvalid('?limit=1&cursor=a.b.c');
  // Ana cursor used by another subject from the same workspace.
  await expectInvalid(`?limit=1&cursor=${encodeURIComponent(cursor)}`, await w.token({ sub: 'carol' }));
  // Same cursor with another filter.
  await expectInvalid(`?limit=1&q=vendas&cursor=${encodeURIComponent(cursor)}`);
  // The legitimate cursor keeps on going.
  assert.equal((await w.get(`/v1/search?limit=1&cursor=${encodeURIComponent(cursor)}`, await w.token({ sub: 'ana' }))).status, 200);
  // Policy changes: the cursor issued before ceases to hold (page re-starts).
  await policyAs({ policyId: 'ana-cursor-outra', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'note' }, operations: ['read'] });
  const stale = await w.get(`/v1/search?limit=1&cursor=${encodeURIComponent(cursor)}`, await w.token({ sub: 'ana' }));
  assert.equal(stale.status, 400);
  assert.deepEqual(stale.body.details, [{ field: 'cursor', reason: 'expired' }]);
});

test('cursor won by clock is refused', async () => {
  const first = await search('?limit=1');
  assert.ok(first.page.nextCursor);
  const real = w.clock.current;
  w.clock.current = new Date(real.getTime() + 11 * 60_000);
  try {
    const response = await w.get(`/v1/search?limit=1&cursor=${encodeURIComponent(first.page.nextCursor!)}`, await w.token({ sub: 'ana' }));
    assert.equal(response.status, 400);
    assert.deepEqual(response.body.details, [{ field: 'cursor', reason: 'expired' }]);
  } finally {
    w.clock.current = real;
  }
});

test('Late index (1): item whose access was revoked does not appear in the index', async () => {
  await policyAs({ policyId: 'ana-lag-1', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id: 'ds-secret' }, operations: ['read'] });
  assert.ok(titles(await search('?q=segredo')).includes('Segredo de vendas'));
  // Repeats the rule (new version in the past); the index is not touched.
  await policyAs({ policyId: 'ana-lag-1', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id: 'ds-secret' }, operations: ['read'], expiresAt: new Date('2000-01-01T00:00:00Z') });
  const indexed = await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.search_index WHERE resource_id = 'ds-secret' AND tenant_id = $1", [A]);
  assert.equal(indexed.rows[0].n, 1);
  assert.deepEqual((await search('?q=segredo')).items, []);
  assert.ok(!titles(await search('')).includes('Segredo de vendas'));
});

test('Late index (2): deleted item (ledger) ceases to appear before the index is cleaned', async () => {
  assert.ok(titles(await search('')).includes('Vendas mensais'));
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'dataset', 'ds-sales', 'user_request')", [A, WS1]);
  assert.ok(!titles(await search('')).includes('Vendas mensais'));
  assert.deepEqual((await search('?q=receita')).items, []);
  const indexed = await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.search_index WHERE resource_id = 'ds-sales' AND tenant_id = $1", [A]);
  assert.equal(indexed.rows[0].n, 1);
});

test('Late index (3): new rule without indexed item does not invent result; index after shows', async () => {
  await policyAs({ policyId: 'ana-lag-3', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id: 'ds-novo' }, operations: ['read'] });
  assert.deepEqual((await search('?q=novissimo')).items, []);
  await w.app.withTenant(A, s => indexUpsert(s, { workspaceId: WS1, kind: 'dataset', id: 'ds-novo', version: 'v1', title: 'Dataset novissimo', snippet: 'recém-criado', sourceRevision: 1 }));
  assert.deepEqual(titles(await search('?q=novissimo')), ['Dataset novissimo']);
});

test('Late index (4): old source revision does not overwrite the newest', async () => {
  const newer = await w.app.withTenant(A, s => indexUpsert(s, { workspaceId: WS1, kind: 'dataset', id: 'ds-alpha', version: 'v2', title: 'Alfa de vendas', snippet: 'Dataset de teste alfa v2', sourceRevision: 5 }));
  const older = await w.app.withTenant(A, s => indexUpsert(s, { workspaceId: WS1, kind: 'dataset', id: 'ds-alpha', version: 'v0', title: 'Título antigo', snippet: 'antigo', sourceRevision: 2 }));
  assert.deepEqual([newer, older], [true, false]);
  const page = await search('?q=alfa');
  assert.deepEqual(page.items.map(item => [item.resource.version, item.snippet]), [['v2', 'Dataset de teste alfa v2']]);
});

test('the main workspace limits the search: ws-2 item does not appear in ws-1 and vice-versa', async () => {
  const carolWs2 = await search('', await w.token({ sub: 'carol', workspace: 'ws-2' }));
  assert.deepEqual(carolWs2.items, []);
  const carolWs1 = await search('', await w.token({ sub: 'carol', workspace: 'ws-1' }));
  assert.ok(!titles(carolWs1).includes('Vendas do workspace 2'));
});

test('invalid parameters: limit, q and unknown fields are 400 and nothing runs', async () => {
  const token = await w.token({ sub: 'ana' });
  const before = (await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'search.query'")).rows[0].n;
  for (const query of ['?limit=0', '?limit=1001', '?limit=abc', '?limit=1.5', '?limit=-1', '?limit=', '?q=', `?q=${'a'.repeat(257)}`, '?cursor=', '?tenant=tenant-b', '?workspaceId=ws-2', '?subject=zed']) {
    const response = await w.get(`/v1/search${query}`, token);
    assert.equal(response.status, 400, query);
    assert.equal(response.body.code, 'invalid_schema');
    assert.ok(!('items' in response.body));
  }
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'search.query'")).rows[0].n, before);
  assert.equal((await w.get('/v1/search?limit=1000', token)).status, 200);
});

test('q with invalid NUL or percent-encoding does not turn server error: NUL is 400, the rest responds without 5xx', async () => {
  const token = await w.token({ sub: 'ana' });
  for (const query of ['?q=a%00b', '?q=%00', '?q=ab%00']) {
    const response = await w.get(`/v1/search${query}`, token);
    assert.equal(response.status, 400, query);
    assert.equal(response.body.code, 'invalid_schema');
    assert.ok(!('items' in response.body));
  }
  for (const query of ['?q=%FF', '?q=%ED%A0%80', '?q=%', '?q=%E2%82', '?q=😀%20vendas', '?q=%0A%09']) {
    const response = await w.get(`/v1/search${query}`, token);
    assert.ok(response.status === 200 || response.status === 400, `${query}: ${response.status}`);
  }
  assert.deepEqual(w.unexpected, []);
});

test('each search is on the trail only with the digest: the text searched is never recorded', async () => {
  const sentinel = 'termosentinela';
  const before = (await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'search.query'")).rows[0].n;
  await search(`?q=${sentinel}`);
  const rows = (await w.testDb.admin.query("SELECT * FROM fundacao.audit WHERE operation = 'search.query' ORDER BY occurred_at")).rows;
  assert.equal(rows.length, before + 1);
  const last = rows.at(-1);
  assert.deepEqual([last.subject_id, last.decision, last.resource_kind, last.tenant_id], ['ana', 'allowed', 'search', A]);
  assert.match(last.payload_digest, /^sha256:[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(last).includes(sentinel));
});

test('scale: six thousand items and hundreds of rules respond quickly and return exactly the authorized', async () => {
  // Performance regression: the "EXISTS correlated with OR" form led to ~20 s with 20 thousand items (statement_timeout is 30 s).
  // Measure generic ACL by SQL, without creating real ativos/datasets. Canon types
  // also require the owner port; report keeps this proof restricted to generic SQL.
  const admin = w.testDb.admin;
  await admin.query("INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind) VALUES ($1, 'ws-perf', 'perf-user', 'human')", [A]);
  await admin.query(`INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision)
    SELECT $1, 'ws-perf', 'report', 'ds-' || g, 'v1', 'Titulo ' || (g % 977) || ' vendas', 'snippet ' || g, 1 FROM generate_series(1, 6000) g`, [A]);
  await admin.query(`INSERT INTO fundacao.policies (tenant_id, workspace_id, policy_id, policy_version, subject_kind, subject_id, resource_kind, resource_id, operations)
    SELECT $1, 'ws-perf', 'pol-' || g, v, 'human', 'perf-user', 'report', 'ds-' || (g * 7), ARRAY['read'] FROM generate_series(1, 857) g, generate_series(1, 2) v WHERE v = 1 OR g <= 400`, [A]);
  await admin.query('ANALYZE');
  const token = await w.token({ sub: 'perf-user', workspace: 'ws-perf' });
  for (const query of ['?limit=1000', '?limit=1000&q=vendas']) {
    const started = performance.now();
    const response = await w.get(`/v1/search${query}`, token);
    const elapsed = performance.now() - started;
    assert.equal(response.status, 200, response.raw);
    assert.equal(response.body.items.length, 857, query);
    assert.equal(response.body.page.nextCursor, null);
    assert.ok(elapsed < 1500, `${query}: ${elapsed.toFixed(0)} ms`);
  }
});

test('rules with different line filters deny in search, as in decision (case "Payment Sheet")', async () => {
  await w.app.withTenant(A, s => grantMembership(s, { actor: installer(A), requestId: 'seed-filtros' }, { workspaceId: WS1, subjectId: 'filtros', subjectKind: 'human' }));
  const token = await w.token({ sub: 'filtros' });
  const rule = (policyId: string, id: string | undefined, filter: string | null) => policyAs({ policyId, workspaceId: WS1, subject: { kind: 'human', id: 'filtros' }, resource: id ? { kind: 'dataset', id } : { kind: 'dataset' }, operations: ['read'], rowFilterDigest: filter });
  const decision = async (id: string) => (await w.post('/v1/internal/policy/check', { resource: { tenantId: A, workspaceId: WS1, kind: 'dataset', id, version: 'v1' }, operation: 'read', purpose: 'interactive' }, await w.token({ sub: 'filtros', actor: 'svc-gateway', scope: 'datacube.internal' }))).body;
  // Filter "a" only in ds-hr and filter "b" on all datasets: for ds-hr the two rules marry with different filters.
  await rule('filtros-hr', 'ds-hr', digestRow('a'));
  await rule('filtros-todos', undefined, digestRow('b'));
  assert.equal((await decision('ds-hr')).allow, false);
  const page = await search('?q=folha', token);
  assert.deepEqual(page.items, []);
  // What marries with a filter only remains visible (ds-alpha only has the rule "b"); the denied item does not appear on any page.
  assert.ok(titles(await search('', token)).includes('Alfa de vendas'));
  assert.ok(!titles(await search('', token)).includes('Folha de pagamento'));
  // Same filter in both rules: the combination is allowed and the item appears.
  await rule('filtros-hr', 'ds-hr', digestRow('b'));
  assert.equal((await decision('ds-hr')).allow, true);
  assert.deepEqual(titles(await search('?q=folha', token)), ['Folha de pagamento']);
  // A filterless rule along with a filter also does not match: denies.
  await rule('filtros-hr', 'ds-hr', null);
  assert.equal((await decision('ds-hr')).allow, false);
  assert.deepEqual((await search('?q=folha', token)).items, []);
});

test('allowed_columns does not filter catalog metadata: title and snippet appear for those who can read the resource', async () => {
  // ana reads ds-alpha only with [id] and report-1 without any column (allowed_columns empty): the search shows both, with title and snippet.
  const page = await search('?q=vendas');
  const byId = new Map(page.items.map(item => [item.resource.id, item]));
  assert.equal(byId.get('ds-alpha')?.snippet, 'Dataset de teste alfa v2');
  assert.equal(byId.get('report-1')?.snippet, 'Resumo trimestral');
  const rules = await w.app.withTenant(A, s => s.query("SELECT policy_id, allowed_columns FROM fundacao.effective_policies WHERE policy_id IN ('analysts-read-alpha', 'ana-read-reports') ORDER BY policy_id COLLATE \"C\""));
  assert.deepEqual(rules.rows, [{ policy_id: 'ana-read-reports', allowed_columns: [] }, { policy_id: 'analysts-read-alpha', allowed_columns: ['id'] }]);
});

test('no unexpected error (5xx) happened on this battery', () => {
  assert.deepEqual(w.unexpected, []);
});
