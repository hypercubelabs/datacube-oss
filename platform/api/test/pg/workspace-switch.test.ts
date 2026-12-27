// DAT-248 / ADR-28 (slice 4): workspace active in the browser session and swap. The server decides, the client only asks:
// POST /auth/workspace (CSRF) validates membership ATIVO and saves in session; identity.resolve uses the session workspace instead
// of the default, never extends the range, and the token's clay keeps sending. BFF runs in the same API process: there is no internal header.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { grantMembership, revokeMembership } from '@datacube/identity';
import { provisionWorkspace } from '@datacube/installation';
import { createBrowserAuth } from '../../../installation/src/browser-auth.ts';
import { createBrowserStore } from '../../../installation/src/browser-store.ts';
import type { BrowserStore } from '../../../installation/src/browser-store.ts';
import { buildWorld, installer } from './world.ts';
import type { World } from './world.ts';

const T = 'installation', WD = 'default', WB = 'ws-b', WC = 'ws-c';
const host = '127.0.0.1:8470', origin = `http://${host}`, cookieName = 'dc_session_8470';
let w: World, store: BrowserStore, n = 0;
type Login = { id: string; csrf: string };

const q = async (sql: string, args: unknown[] = []) => (await w.testDb.admin.query(sql, args)).rows;
const secret = () => randomBytes(32).toString('base64url');
/** Browser session already authenticated (what /auth/callback saves): cookie + CSRF + id_token. `claim` simulates a workspace token. */
async function login(sub: string, claim: string | null = null): Promise<Login> {
  const jwt = await w.token({ sub, tenant: T, workspace: claim, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } });
  const token = await w.identity.verify(`Bearer ${jwt}`);
  const session = { id: secret(), csrf: secret() };
  await store.sessionSave(session.id, session.csrf, jwt, token, Date.now() + 600_000);
  return session;
}
const req = (s: Login, method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = {}) => w.fastify.inject({
  method, url, payload: payload as object | undefined,
  headers: { host, cookie: `${cookieName}=${s.id}`, ...(method === 'GET' ? {} : { origin, 'x-datacube-csrf': s.csrf, 'idempotency-key': `k${++n}` }), ...headers },
});
const session = async (s: Login) => { const r = await req(s, 'GET', '/v1/session'); assert.equal(r.statusCode, 200, r.body); return r.json() as { activeWorkspaceId: string; workspaces: Array<{ workspaceId: string; name: string }>; principal: { workspaceId: string } }; };
const groups = async (s: Login, query = '') => { const r = await req(s, 'GET', `/v1/workspace-groups${query}`); assert.equal(r.statusCode, 200, r.body); return r.json() as { items: Array<{ name: string }>; nextCursor: string | null }; };
const names = async (s: Login) => (await groups(s)).items.map(g => g.name).filter(name => !['admin', 'users'].includes(name));
const switchTo = (s: Login, workspaceId: string) => req(s, 'POST', '/auth/workspace', { workspaceId });

before(async () => {
  w = await buildWorld({
    identityConfig: { defaultWorkspaceId: WD },
    browserAuth: ({ db, identity }) => {
      store = createBrowserStore(db, { list: async () => [], create: async () => true, update: async () => undefined, verify: async () => false, close() {} }, identity);
      return createBrowserAuth({ origin, identity, store, ticket: () => { throw new Error('no setup'); } });
    },
  });
  await w.app.withTenant(T, async s => {
    for (const [workspaceId, name] of [[WD, 'Teste Workspace'], [WB, 'Vendas'], [WC, 'Alfa']] as const) await provisionWorkspace(s, { workspaceId, name, createdBy: 'seed' });
    const grant = (workspaceId: string, subjectId: string, groups: string[] = []) => grantMembership(s, { actor: installer(T, workspaceId), requestId: 'seed' }, { workspaceId, subjectId, subjectKind: 'human', groups });
    await grant(WD, 'p1', ['admin']); await grant(WB, 'p1', ['admin']); // p1: administrator of both
    await grant(WD, 'p2');                                                // p2: only the pattern
    await grant(WB, 'p3');                                                // p3: ws-b only (without the default)
    await grant(WB, 'p4'); await grant(WC, 'p4');                         // p4: ws-b and ws-c without the default
    await grant(WD, 'p5'); await grant(WC, 'p5');                         // p5: Standard and ws-c (will be repealed in ws-c)
    await grant(WB, 'p6'); await grant(WC, 'p6');                         // p6: ws-b and ws-c, without the pattern (it will be revoked in ws-b)
  });
  for (const sub of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) await w.testDb.admin.query('INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES ($1,$2,$3,$4,false,false)', [T, `${sub}@example.invalid`, `user-${sub}`, sub]);
});
after(async () => { if (w) { assert.deepEqual(w.unexpected.filter((e: any) => !(e?.status && e.status < 500)), []); await w.close(); } });

test('exchange: p1, member of A and B, only see B after switching and only A after returning (groups and invitations)', async () => {
  const s = await login('p1');
  const first = await session(s);
  assert.equal(first.activeWorkspaceId, WD); assert.equal(first.principal.workspaceId, WD);
  assert.deepEqual(first.workspaces.map(x => x.workspaceId).sort(), [WD, WB]);
  assert.deepEqual(first.workspaces.find(x => x.workspaceId === WB), { workspaceId: WB, name: 'Vendas' });
  assert.equal((await req(s, 'POST', '/v1/workspace-groups', { name: 'Grupo A' })).statusCode, 201);
  const invA = await req(s, 'POST', '/v1/workspace-invitations', { email: 'convidado-a@example.invalid' });
  assert.ok(invA.statusCode < 300, invA.body);
  const invitations = async () => ((await req(s, 'GET', '/v1/workspace-invitations')).json().items as Array<{ email: string }>).map(i => i.email);
  assert.deepEqual(await names(s), ['Grupo A']); assert.deepEqual(await invitations(), ['convidado-a@example.invalid']);

  assert.equal((await switchTo(s, WB)).statusCode, 204);
  const inB = await session(s);
  assert.equal(inB.activeWorkspaceId, WB); assert.equal(inB.principal.workspaceId, WB);
  assert.deepEqual(await names(s), [], 'Invisible A groups in B'); assert.deepEqual(await invitations(), [], 'Invisible A invitations in B');
  assert.equal((await req(s, 'POST', '/v1/workspace-groups', { name: 'Grupo B' })).statusCode, 201);
  assert.deepEqual(await names(s), ['Grupo B']);

  assert.equal((await switchTo(s, WD)).statusCode, 204);
  assert.equal((await session(s)).activeWorkspaceId, WD);
  assert.deepEqual(await names(s), ['Grupo A']); assert.deepEqual(await invitations(), ['convidado-a@example.invalid']);
  // The choice goes to the database (survives the restart) and the exchange is audited.
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.browser_sessions WHERE active_workspace=$1", [WD]))[0].n >= 1, true);
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.audit WHERE operation='identity.workspace.switch' AND subject_id='p1' AND decision='allowed'"))[0].n, 2);
});

test('without membership: exchange refused (404), forged header, Query, body and clay do not extend the range and nothing is read', async () => {
  const s = await login('p2');
  assert.equal((await switchTo(s, WB)).statusCode, 404);
  assert.equal((await switchTo(s, 'ws-nao-existe')).statusCode, 404);
  assert.equal((await req(s, 'POST', '/auth/workspace', { workspaceId: WB, extra: 1 })).statusCode, 400);
  assert.equal((await req(s, 'POST', '/auth/workspace', {})).statusCode, 400);
  assert.equal((await w.fastify.inject({ method: 'POST', url: '/auth/workspace', payload: { workspaceId: WD }, headers: { host, origin, cookie: `${cookieName}=${s.id}` } })).statusCode, 403, 'without CSRF');
  const refused = await q("SELECT resource_id FROM fundacao.audit WHERE operation='identity.workspace.switch' AND subject_id='p2' AND decision='denied' ORDER BY 1");
  assert.deepEqual(refused.map(r => r.resource_id), [WB, 'ws-nao-existe']);
  const view = await session(s);
  assert.equal(view.activeWorkspaceId, WD); assert.deepEqual(view.workspaces.map(x => x.workspaceId), [WD], 'only where there is active membership');
  // "Internal" headers forged by a client: ignored (BFF connects workspace in the request, in memory; no header goes).
  const forged = { 'x-datacube-workspace': WB, 'x-workspace-id': WB, 'x-datacube-internal-workspace': WB, 'datacube-workspace': WB };
  assert.equal((await req(s, 'GET', '/v1/session', undefined, forged).then(r => r.json())).activeWorkspaceId, WD);
  const jwt = await w.token({ sub: 'p2', tenant: T, workspace: null, claims: { auth_time: Math.floor(Date.now() / 1000) } });
  const external = await w.fastify.inject({ method: 'GET', url: '/v1/session', headers: { authorization: `Bearer ${jwt}`, ...forged } });
  assert.equal(external.statusCode, 200); assert.equal(external.json().activeWorkspaceId, WD, 'external client with Bearer and forged header');
  // Query and body: neither reading another workspace nor writing on it.
  const a = await login('p1');
  assert.deepEqual(await names(a), ['Grupo A']);
  const viaQuery = await req(a, 'GET', `/v1/workspace-groups?workspaceId=${WB}`);
  assert.ok(viaQuery.statusCode === 400 || (viaQuery.statusCode === 200 && viaQuery.json().items.every((g: { name: string }) => g.name !== 'Grupo B')), viaQuery.body);
  const viaBody = await req(a, 'POST', '/v1/workspace-groups', { name: 'Grupo Forjado', workspaceId: WB });
  assert.equal(viaBody.statusCode, 400);
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.workspace_groups WHERE name='Grupo Forjado'"))[0].n, 0);
  // Claim of workspace without membership: 403, and the clan continues to send about the choice of session.
  const claimB = await w.fastify.inject({ method: 'GET', url: '/v1/session', headers: { authorization: `Bearer ${await w.token({ sub: 'p2', tenant: T, workspace: WB, claims: { auth_time: Math.floor(Date.now() / 1000) } })}` } });
  assert.equal(claimB.statusCode, 403);
  const withClaim = await login('p1', WD);
  assert.equal((await switchTo(withClaim, WB)).statusCode, 204);
  assert.equal((await session(withClaim)).activeWorkspaceId, WD, 'token\'s clan sends over the session');
});

test('membership revoked after choice: session does not hold the person; falls under the default rule, clears the choice and audits', async () => {
  const s = await login('p5');
  assert.equal((await switchTo(s, WC)).statusCode, 204);
  assert.equal((await session(s)).activeWorkspaceId, WC);
  await w.app.withTenant(T, c => revokeMembership(c, { actor: installer(T, WC), requestId: 'seed' }, { workspaceId: WC, subjectId: 'p5' }));
  const view = await session(s);
  assert.equal(view.activeWorkspaceId, WD, 'falls in default, without 403'); assert.deepEqual(view.workspaces.map(x => x.workspaceId), [WD]);
  assert.equal((await req(s, 'GET', '/v1/workspace-groups')).statusCode, 200);
  assert.equal((await q("SELECT active_workspace FROM fundacao.browser_sessions WHERE active_workspace IS NOT NULL AND csrf=$1", [s.csrf])).length, 0, 'Clean choice in session');
  assert.deepEqual((await q("SELECT resource_id FROM fundacao.audit WHERE operation='identity.workspace.session_fallback' AND subject_id='p5'")).map(r => r.resource_id), [WC], 'Once audited fall');
  assert.equal((await switchTo(s, WC)).statusCode, 403, 'switch to the repealed remains refused');
  // p6 (ws-b and ws-c, without the default): active in B, revoked from B, falls in C with 200.
  const p6 = await login('p6');
  assert.equal((await switchTo(p6, WB)).statusCode, 204);
  assert.equal((await session(p6)).activeWorkspaceId, WB);
  await w.app.withTenant(T, c => revokeMembership(c, { actor: installer(T, WB), requestId: 'seed' }, { workspaceId: WB, subjectId: 'p6' }));
  const dropped = await session(p6);
  assert.equal(dropped.activeWorkspaceId, WC); assert.deepEqual(dropped.workspaces.map(x => x.workspaceId), [WC]);
  assert.equal((await req(p6, 'GET', '/v1/workspace-groups')).statusCode, 200);
  // The token's claim continues to decline with 403 (it is not the session's choice).
  const claim = await w.fastify.inject({ method: 'GET', url: '/v1/session', headers: { authorization: `Bearer ${await w.token({ sub: 'p6', tenant: T, workspace: WB, claims: { auth_time: Math.floor(Date.now() / 1000) } })}` } });
  assert.equal(claim.statusCode, 403);
});

test('cursor emitted in workspace A and used in B is refused; in own A it continues to be valid', async () => {
  const s = await login('p1'); // falls on the last used (ws-b, by the previous test's clay): returns to A on purpose
  assert.equal((await switchTo(s, WD)).statusCode, 204);
  for (const name of ['Grupo A2', 'Grupo A3']) assert.equal((await req(s, 'POST', '/v1/workspace-groups', { name })).statusCode, 201);
  const page = await groups(s, '?limit=1');
  assert.ok(page.nextCursor, 'there is second page');
  assert.equal((await groups(s, `?limit=1&cursor=${encodeURIComponent(page.nextCursor!)}`)).items.length, 1);
  assert.equal((await switchTo(s, WB)).statusCode, 204);
  const reused = await req(s, 'GET', `/v1/workspace-groups?limit=1&cursor=${encodeURIComponent(page.nextCursor!)}`);
  assert.equal(reused.statusCode, 400, reused.body);
  assert.ok(!/Grupo A/.test(reused.body), 'nothing of A has been read');
  assert.equal((await switchTo(s, WD)).statusCode, 204);
});

test('without explicit request: the last used, but only membership, but the standard, if not the first by name', async () => {
  const first = await login('p1');
  assert.equal((await switchTo(first, WB)).statusCode, 204);
  // New login (new session, no choice): falls to the last used one.
  assert.equal((await session(await login('p1'))).activeWorkspaceId, WB);
  // The last used is only for the browser session: the personal Bearer without clan (scripts, CLI) follows the pattern.
  const bearer = await w.fastify.inject({ method: 'GET', url: '/v1/session', headers: { authorization: `Bearer ${await w.token({ sub: 'p1', tenant: T, workspace: null, claims: { auth_time: Math.floor(Date.now() / 1000) } })}` } });
  assert.equal(bearer.statusCode, 200); assert.equal(bearer.json().activeWorkspaceId, WD, 'personal token without clan does not follow browser');
  assert.equal((await session(await login('p2'))).activeWorkspaceId, WD, 'membership');
  assert.equal((await session(await login('p3'))).activeWorkspaceId, WB, 'single membership is worth even without the pattern');
  // p4 is a member of Sales (ws-b) and Alpha (ws-c), without the pattern: the first by name is Alpha.
  assert.equal((await session(await login('p4'))).activeWorkspaceId, WC);
  assert.equal((await q("SELECT last_workspace FROM fundacao.local_accounts WHERE subject_id='p1'"))[0].last_workspace, WB);
  // p5 has the pattern and a revoked membership: the default.
  assert.equal((await session(await login('p5'))).activeWorkspaceId, WD);
});
