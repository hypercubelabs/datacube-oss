// F1-SEC-01 · identity, tenant and workspace, in the real installation, by gateway.
// Accept: valid ana session (tenant A, workspace 1) reads the allowed dataset.
// Refuse: invalid/expired token, tenant B or workspace 2 (including nested reference), Main forged in body, header or query, deny by
// default and revoke after a reading. Each refusal confers the answer (Problem v1 without content or identity) and the AUSENCE of effect.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { revoke } from '../../platform/identity/src/index.ts';
import { hmacToken, rawToken } from '../../platform/identity/src/testing.ts';
import { testPool } from '../../platform/db/src/testing.ts';
import { assertProblem, shape } from './support/http.ts';
import { audience, generateKey, issuerUrl } from './support/issuer.ts';
import { Tools, WS1, WS2, loadFixture } from './support/world.ts';
import type { Fixture } from './support/world.ts';

let t: Tools;
let f: Fixture;
before(() => { t = Tools.open(); f = loadFixture(); });
after(async () => { await t.close(); });

const missing = () => `/v1/results/${randomUUID()}`;
const resultPath = (id: string) => `/v1/results/${id}`;

test('F1-SEC-01 accepts: the ana session (tenant A, workspace 1) reads the dataset allowed, with Main mounted on the server', async () => {
  const session = await t.api.get('/v1/session', { token: t.token('ana', f.tenantA) });
  assert.equal(session.status, 200, session.raw);
  assert.equal(session.headers['cache-control'], 'no-store');
  assert.deepEqual([session.body.principal.tenantId, session.body.principal.workspaceId, session.body.principal.subjectId, session.body.principal.groups], [f.tenantA, WS1, 'ana', ['analysts']]);
  const result = await t.api.get(resultPath(f.sales.resultId), { token: t.token('ana', f.tenantA) });
  assert.equal(result.status, 200, result.raw);
  assert.deepEqual(result.body.schema.columns.map((column: { name: string }) => column.name), ['regiao', 'valor']);
  assert.equal(result.body.rows.length, 4, 'only authorised lines (south and north)');
});

test('F1-SEC-01 the roles come from membership, not from token: groups in token promote no one', async () => {
  const token = t.token('bob', f.tenantA, WS1, { claims: { groups: ['admins', 'analysts'], roles: ['admin'] } });
  const session = await t.api.get('/v1/session', { token });
  assert.equal(session.status, 200, session.raw);
  assert.deepEqual(session.body.principal.groups, []);
  assertProblem(await t.api.get(resultPath(f.sales.resultId), { token }), 404, 'not_found');
});

test('F1-SEC-01 refusal: invalid, expired or other issuer token is 401 identical without telling the reason', async () => {
  const other = generateKey(t.issuer.key.kid);
  const payload = { iss: issuerUrl, aud: audience, sub: 'ana', exp: Math.floor(Date.now() / 1000) + 300 };
  const tokens: Record<string, string> = {
    assinaturaErrada: t.token('ana', f.tenantA, WS1, { key: other }),
    issuerErrado: t.token('ana', f.tenantA, WS1, { issuer: 'https://outro.invalid/dex' }),
    audienceErrada: t.token('ana', f.tenantA, WS1, { audience: 'outra-api' }),
    expirado: t.token('ana', f.tenantA, WS1, { expiresIn: -3600, issuedAt: -7200, notBefore: -7200 }),
    aindaNaoValido: t.token('ana', f.tenantA, WS1, { notBefore: 3600 }),
    kidDesconhecido: t.token('ana', f.tenantA, WS1, { kid: 'k-desconhecido' }),
    semSub: t.token('ana', f.tenantA, WS1, { claims: { sub: undefined } }),
    algNone: rawToken({ alg: 'none', kid: t.issuer.key.kid }, payload, 'AAAA'),
    hmacComChavePublica: hmacToken(String(t.issuer.key.publicJwk.n), { alg: 'HS256', kid: t.issuer.key.kid }, payload),
  };
  const bodies = new Set<string>();
  for (const [name, token] of Object.entries(tokens)) {
    for (const path of ['/v1/session', resultPath(f.sales.resultId), '/v1/search?q=vendas']) {
      const reply = await t.api.get(path, { token });
      const problem = assertProblem(reply, 401, 'unauthenticated');
      assert.ok(!reply.raw.includes(f.tenantA) && !reply.raw.includes('ana'), `${name}: no identity in refusal`);
      bodies.add(JSON.stringify(shape(problem)));
    }
  }
  assert.equal(bodies.size, 1, 'all refusals have the same body');
  const malformed: Array<Record<string, string>> = [{}, { authorization: 'Basic YW5hOnNlbmhh' }, { authorization: 'Bearer' }, { authorization: 'Bearer abc' }, { authorization: 'Bearer a.b.c' }];
  for (const headers of malformed) {
    assertProblem(await t.api.get('/v1/session', { headers }), 401, 'unauthenticated');
  }
});

test('F1-SEC-01 refuses: Tenant B and workspace 2 do not reach the A1 dataset, nor by nested reference, and the refusal does not distinguish "does not exist" from "does not belong to you"', async () => {
  const nothing = shape(assertProblem(await t.api.get(missing(), { token: t.token('ana', f.tenantA) }), 404, 'not_found'));
  const zed = t.token('zed', f.tenantB);
  const carolWs2 = t.token('carol', f.tenantA, WS2);
  for (const path of [resultPath(f.sales.resultId), `/v1/assets/${f.sales.id}`, `/v1/datasets/${f.sales.id}/versions/${f.sales.snapshot.snapshotId}`, `/v1/lineage/${f.sales.id}`, `/v1/assets/${f.sales.id}/versions/v1`]) {
    for (const [who, token] of [['zed (tenant B)', zed], ['carol no workspace 2', carolWs2]] as const) {
      const problem = assertProblem(await t.api.get(path, { token }), 404, 'not_found');
      assert.deepEqual(shape(problem), nothing, `${who} in ${path}: Indistinguishable from an id that does not exist`);
    }
  }
  // A token of B declaring Tenant A: without membership in A, is 403 equal to any scope refusal.
  const claimed = assertProblem(await t.api.get('/v1/session', { token: t.token('zed', f.tenantA) }), 403, 'forbidden');
  // A person who is not a member of workspace 2 asks for this workspace: the same 403.
  assert.deepEqual(shape(assertProblem(await t.api.get('/v1/session', { token: t.token('ana', f.tenantA, WS2) }), 403, 'forbidden')), shape(claimed));
  // Tenant B dataset exists for B and no one else.
  assert.equal((await t.api.get(resultPath(f.tenantBSales.resultId), { token: zed })).status, 200);
  assertProblem(await t.api.get(resultPath(f.tenantBSales.resultId), { token: t.token('ana', f.tenantA) }), 404, 'not_found');
});

test('F1-SEC-01 refuses: Main forged in body, header or query does not change who the API sees and does not create effect', async () => {
  const bob = t.token('bob', f.tenantA);
  const forged = await t.api.get('/v1/session', { token: bob, headers: { 'x-tenant-id': f.tenantB, 'x-subject-id': 'ana', 'x-groups': 'analysts,admins', 'x-forwarded-user': 'carol' } });
  assert.equal(forged.status, 200, forged.raw);
  assert.deepEqual([forged.body.principal.tenantId, forged.body.principal.subjectId, forged.body.principal.groups], [f.tenantA, 'bob', []]);
  // Identity parameters in the query are not tolerated or ignored in silence.
  assertProblem(await t.api.get(`/v1/search?q=vendas&tenantId=${f.tenantB}&subject=ana`, { token: bob }), 400, 'invalid_schema');
  // Body with Main: Run is not created (tenant run count before and after).
  const before = Number((await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM fundacao.runs WHERE tenant_id = $1', [f.tenantA])).rows[0]!.n);
  const body = { definition: { tenantId: f.tenantA, workspaceId: WS1, kind: 'action', id: 'fn-x', version: '1' }, runtime: { tenantId: f.tenantA, workspaceId: WS1, kind: 'runtime', id: 'python-3.12', version: '1' }, inputs: [], parameters: {}, budget: { cpuMillis: 1000, memoryBytes: 67_108_864, timeoutSeconds: 10, inputBytes: 0, outputBytes: 0, egressHosts: [], maxCalls: 0 }, principal: { tenantId: f.tenantB, subjectId: 'carol', groups: ['admins'] } };
  assertProblem(await t.api.post('/v1/runs', { token: bob, body, headers: { 'idempotency-key': `f1-forjado-${randomUUID()}` } }), 400, 'invalid_schema');
  const after = Number((await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM fundacao.runs WHERE tenant_id = $1', [f.tenantA])).rows[0]!.n);
  assert.equal(after, before, 'No run was born');
});

test('F1-SEC-01 refuses: deny by default (no rule, eve revoked, dataset without rule) responds as "does not exist" and delivers nothing', async () => {
  const nothing = shape(assertProblem(await t.api.get(missing(), { token: t.token('bob', f.tenantA) }), 404, 'not_found'));
  for (const sub of ['bob', 'ana']) {
    // ana has no rule about dataset `secret`; bob has no rule.
    const target = sub === 'ana' ? f.secret : f.sales;
    const reply = await t.api.get(resultPath(target.resultId), { token: t.token(sub, f.tenantA) });
    assert.deepEqual(shape(assertProblem(reply, 404, 'not_found')), nothing, `${sub}: denied = nonexistent`);
    assert.ok(!reply.raw.includes('regiao') && !reply.raw.includes('sul'), `${sub}: no data in refusal`);
  }
  assertProblem(await t.api.get('/v1/session', { token: t.token('eve', f.tenantA) }), 403, 'forbidden');
  // Absence of effect: no reading "allowed" result was recorded for the bob.
  const reads = await t.db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = 'bob' AND decision = 'allowed' AND operation = 'catalog.result.read'", [f.tenantA]);
  assert.equal(reads.rows[0]!.n, 0);
});

test('F1-SEC-01 repeal: repealing the token (or session) of ana denies the next reading (401) and only it', async () => {
  const mine = await t.mini('sec01-revoga');
  const sid = `sid-${randomUUID()}`;
  const [jtiA, jtiB, jtiC] = [randomUUID(), randomUUID(), randomUUID()];
  const first = mine.token(mine.reader, { jti: jtiA });
  const second = mine.token(mine.reader, { jti: jtiB });
  const sessionToken = mine.token(mine.reader, { jti: jtiC, sid });
  const read = (token: string) => t.api.get(`/v1/results/${mine.dataset.resultId}`, { token });
  for (const token of [first, second, sessionToken]) assert.equal((await read(token)).status, 200);
  const context = { actor: t.installer(mine.tenant), requestId: 'f1-revoke' };
  const expiresAt = new Date(Date.now() + 600_000);
  await t.db.app.withTenant(mine.tenant, session => revoke(session, context, { subjectId: mine.reader, refs: [{ kind: 'jti', value: jtiA }], reason: 'security', expiresAt }));
  assertProblem(await read(first), 401, 'unauthenticated');
  assert.equal((await read(second)).status, 200, 'the other token of the same person continues to be worth');
  await t.db.app.withTenant(mine.tenant, session => revoke(session, context, { subjectId: mine.reader, refs: [{ kind: 'sid', value: sid }], reason: 'security', expiresAt }));
  assertProblem(await read(sessionToken), 401, 'unauthenticated');
  assert.equal((await read(second)).status, 200);
  // Repealed membership: the token still signed and within validity is no longer valid (403).
  await t.revokeMember(mine.tenant, WS1, mine.reader);
  assertProblem(await read(second), 403, 'forbidden');
});

test('F1-SEC-01 additional defense: without application filter, the database only shows the application role the transaction tenant lines (RLS)', async () => {
  const pool = testPool(t.db.app);
  // Out of any tenant transaction: no line, even without WHERE.
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM fundacao.memberships')).rows[0].n), 0);
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM dados.results')).rows[0].n), 0);
  // Within the transaction of Tenant A, `SELECT` without WHERE returns only A; in B, only B.
  for (const [tenant, other] of [[f.tenantA, f.tenantB], [f.tenantB, f.tenantA]] as const) {
    const tenants = await t.db.app.withTenant(tenant, async session => (await session.query<{ tenant_id: string }>('SELECT DISTINCT tenant_id FROM fundacao.memberships')).rows.map(row => row.tenant_id));
    assert.deepEqual(tenants, [tenant]);
    const results = await t.db.app.withTenant(tenant, async session => (await session.query<{ tenant_id: string }>('SELECT DISTINCT tenant_id FROM dados.results')).rows.map(row => row.tenant_id));
    assert.deepEqual(results, [tenant]);
    assert.ok(!tenants.includes(other));
  }
});
