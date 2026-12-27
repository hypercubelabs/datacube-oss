// DAT-248 / ADR-28 (slice 5a): delete a VAZIO workspace by account. Account admin only with the session itself; If-Match and
// Idempotency-Key required; only what the provisioning and allocation of administrators have created can exist (any other line, in any table
// with workspace_id, it blocks with workspace_not_empty; then nothing gets (less than the account audit) and the name can be recreated.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { grantMembership } from '@datacube/identity';
import { provisionWorkspace } from '@datacube/installation';
import { createBrowserAuth } from '../../../installation/src/browser-auth.ts';
import { createBrowserStore } from '../../../installation/src/browser-store.ts';
import type { BrowserStore } from '../../../installation/src/browser-store.ts';
import { deleteAccountWorkspace } from '../../src/modules/account-workspaces.ts';
import type { Principal } from '@datacube/contracts-ts';
import { adminContext, seedCatalogEngine, seedDuckdbEngine, testBudget } from '@datacube/runs/testing';
import { seedWorkspaceCompute } from '@datacube/runs';
import { buildWorld, installer } from './world.ts';
import type { World } from './world.ts';

const T = 'installation', WD = 'default';
const host = '127.0.0.1:8470', origin = `http://${host}`, cookieName = 'dc_session_8470';
const base = '/v1/account/workspaces';
let w: World, store: BrowserStore, n = 0;
const tok: Record<string, string> = {};
type Login = { id: string; csrf: string };

const q = async (sql: string, args: unknown[] = []) => (await w.testDb.admin.query(sql, args)).rows;
const secret = () => randomBytes(32).toString('base64url');
const bearer = (sub: string, workspace: string | null = null) => w.token({ sub, tenant: T, workspace, claims: { auth_time: Math.floor(Date.now() / 1000) } });
const call = (method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE', url: string, who?: string, payload?: unknown, headers: Record<string, string> = {}) =>
  w.fastify.inject({ method, url, headers: { ...(who ? { authorization: `Bearer ${tok[who] ?? who}` } : {}), ...(method === 'GET' ? {} : { 'idempotency-key': 'k' + (++n) }), ...headers }, ...(payload === undefined ? {} : { payload: payload as object }) });
const create = async (name: string) => { const r = await call('POST', base, 'p1', { name }); assert.equal(r.statusCode, 201, r.body); return r.json().workspaceId as string; };
const assign = async (ws: string, sub: string) => { const r = await call('PUT', `${base}/${ws}/admins/${sub}`, 'p1'); assert.equal(r.statusCode, 200, r.body); };
const revision = async (ws: string) => { const r = await call('GET', `${base}/${ws}`, 'p1'); assert.equal(r.statusCode, 200, r.body); return r.json().revision as number; };
const del = async (ws: string, who = 'p1', headers: Record<string, string> = {}) => call('DELETE', `${base}/${ws}`, who, undefined, { 'if-match': `"${await revision(ws)}"`, ...headers });
const problem = (r: { json: () => any }) => { const p = r.json(); return { code: p.code as string, fields: (p.details as Array<{ field: string; reason: string }>).map(d => `${d.field}:${d.reason}`) }; };
const home = async (ws: string, sub: string) => (await q("SELECT asset_id FROM fundacao.assets WHERE workspace_id=$1 AND workspace_role='home' AND owner_subject_id=$2", [ws, sub]))[0].asset_id as string;

/** Every table with workspace_id (by the database owner view) that still saves workspace line, and columns pointing to it. */
async function leftovers(ws: string): Promise<string[]> {
  const tables = await q(`SELECT c.table_schema || '.' || c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables x ON x.table_schema=c.table_schema AND x.table_name=c.table_name AND x.table_type='BASE TABLE' WHERE c.column_name='workspace_id' AND c.table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1`);
  const out: string[] = [];
  for (const { t } of tables) if ((await q(`SELECT 1 FROM ${t} WHERE workspace_id=$1 LIMIT 1`, [ws])).length) out.push(t);
  const columns = await q(`SELECT c.table_schema || '.' || c.table_name AS t, c.column_name AS col FROM information_schema.columns c JOIN information_schema.tables x ON x.table_schema=c.table_schema AND x.table_name=c.table_name AND x.table_type='BASE TABLE' WHERE c.column_name ~ 'workspace' AND c.column_name NOT IN ('workspace_id','workspace_role') AND c.data_type IN ('text','character varying') AND c.table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1,2`);
  for (const { t, col } of columns) if ((await q(`SELECT 1 FROM ${t} WHERE ${col}=$1 LIMIT 1`, [ws])).length) out.push(`${t}.${col}`);
  return out;
}

/** Browser session already authenticated (what /auth/callback saves): cookie + CSRF + id_token. */
async function login(sub: string): Promise<Login> {
  const jwt = await bearer(sub);
  const token = await w.identity.verify(`Bearer ${jwt}`);
  const session = { id: secret(), csrf: secret() };
  await store.sessionSave(session.id, session.csrf, jwt, token, Date.now() + 600_000);
  return session;
}
const req = (s: Login, method: 'GET' | 'POST', url: string, payload?: unknown) => w.fastify.inject({
  method, url, payload: payload as object | undefined,
  headers: { host, cookie: `${cookieName}=${s.id}`, ...(method === 'GET' ? {} : { origin, 'x-datacube-csrf': s.csrf, 'idempotency-key': `k${++n}` }) },
});
const session = async (s: Login) => { const r = await req(s, 'GET', '/v1/session'); assert.equal(r.statusCode, 200, r.body); return r.json() as { activeWorkspaceId: string; workspaces: Array<{ workspaceId: string }> }; };

before(async () => {
  w = await buildWorld({
    identityConfig: { defaultWorkspaceId: WD },
    browserAuth: ({ db, identity }) => {
      store = createBrowserStore(db, { list: async () => [], create: async () => true, update: async () => undefined, verify: async () => false, close() {} }, identity);
      return createBrowserAuth({ origin, identity, store, ticket: () => { throw new Error('no setup'); } });
    },
  });
  await w.app.withTenant(T, async s => {
    await provisionWorkspace(s, { workspaceId: WD, name: 'Teste Workspace', createdBy: 'seed' });
    const grant = (workspaceId: string, subjectId: string, groups: string[] = []) => grantMembership(s, { actor: installer(T, workspaceId), requestId: 'seed' }, { workspaceId, subjectId, subjectKind: 'human', groups });
    await grant(WD, 'p1', ['admin']); await grant(WD, 'p2'); await grant(WD, 'p3');
  });
  await w.testDb.admin.query("INSERT INTO fundacao.installation_admins (tenant_id,subject_id,origin,granted_by) VALUES ($1,'p1','bootstrap','installation-cli')", [T]);
  for (const sub of ['p1', 'p2', 'p3']) await w.testDb.admin.query('INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES ($1,$2,$3,$4,false,false)', [T, `${sub}@example.invalid`, `user-${sub}`, sub]);
  for (const sub of ['p1', 'p2', 'p3']) tok[sub] = await bearer(sub);
});
after(async () => { if (w) { assert.deepEqual(w.unexpected.filter((e: any) => !(e?.status && e.status < 500)), []); await w.close(); } });

test('create, assign administrators and delete: 204; nothing is left in any table (audit only); same name and id exist again', async () => {
  const ws = await create('Vazio');
  assert.equal(ws, 'ws-vazio');
  await assign(ws, 'p1'); await assign(ws, 'p2');
  // Telemetry and derivatives are added: recentes/favoritos (fundacao.user_activity) and the search index of the sown folders.
  await w.testDb.admin.query("INSERT INTO fundacao.user_activity (tenant_id,workspace_id,subject_id,activity,resource_kind,resource_id) VALUES ($1,$2,'p2','recent','folder',$3), ($1,$2,'p2','favorite','folder',$3)", [T, ws, await home(ws, 'p2')]);
  assert.ok((await q('SELECT 1 FROM fundacao.search_index WHERE workspace_id=$1', [ws])).length >= 1, 'sown search index');
  await w.testDb.admin.query('UPDATE fundacao.local_accounts SET last_workspace=$2 WHERE tenant_id=$1 AND subject_id=$3', [T, ws, 'p2']);
  assert.equal((await call('DELETE', `${base}/${ws}`, 'p1')).statusCode, 400, 'Mandatory If-Match');
  assert.equal((await call('DELETE', `${base}/${ws}`, 'p1', undefined, { 'if-match': '"1"', 'idempotency-key': '' })).statusCode, 400, 'Mandatory Idempotency-Key');
  const r = await del(ws);
  assert.equal(r.statusCode, 204, r.body);
  assert.deepEqual(await leftovers(ws), ['fundacao.audit']);
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.audit WHERE operation='account.workspace.delete' AND resource_kind='workspace' AND resource_id=$1 AND subject_id='p1'", [ws]))[0].n, 1);
  assert.equal((await q('SELECT last_workspace FROM fundacao.local_accounts WHERE tenant_id=$1 AND subject_id=$2', [T, 'p2']))[0].last_workspace, null, 'last used clean');
  assert.equal((await call('GET', `${base}/${ws}`, 'p1')).statusCode, 404);
  assert.ok(!(await call('GET', base, 'p1')).json().items.some((i: any) => i.workspaceId === ws));
  // Recreate with the same name: same id, full supply again.
  assert.equal(await create('Vazio'), ws);
  assert.equal((await q("SELECT state FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2", [T, ws]))[0].state, 'active');
  await assign(ws, 'p1');
  assert.ok(await home(ws, 'p1'));
  assert.equal((await del(ws)).statusCode, 204);
});

test('contents blocks with 409 workspace_not_empty and table in details: query, folder, file, schema and connector in the catalog', async () => {
  const cases: Array<[string, (ws: string, me: string) => Promise<unknown>, string]> = [
    ['Com consulta', (_ws, me) => call('POST', '/v1/queries:save', me, { queryId: 'q-no-ws', sql: 'SELECT 1', dialect: 'duckdb', parameters: null }), 'transformacao.queries'],
    ['Com pasta', async (ws, me) => call('POST', '/v1/folders', me, { parent: { tenantId: T, workspaceId: ws, kind: 'folder', id: await home(ws, 'p1'), version: 'current' }, name: 'Projetos' }), 'fundacao.assets'],
    ['Com arquivo', async (ws, me) => call('POST', '/v1/files', me, { name: 'Notas.md', parentId: await home(ws, 'p1'), content: '# conteúdo' }), 'fundacao.assets'],
    ['Com schema', (_ws, me) => call('POST', '/v1/catalogs/workspace/schemas', me, { name: 'bronze' }), 'dados.schemas'],
    ['Com conector', (_ws, me) => call('POST', '/v1/connectors', me, { name: 'Vendas', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', destination: { catalog: 'workspace', schema: 'default', table: 'vendas' }, file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }] } }), 'dados.connectors'],
  ];
  for (const [name, make, table] of cases) {
    const ws = await create(name);
    await assign(ws, 'p1');
    const made = await make(ws, await bearer('p1', ws)) as { statusCode: number; body: string };
    assert.ok(made.statusCode < 300, `${name}: ${made.statusCode} ${made.body}`);
    const r = await del(ws);
    assert.equal(r.statusCode, 409, `${name}: ${r.body}`);
    const p = problem(r);
    assert.equal(p.code, 'workspace_not_empty', name);
    assert.ok(p.fields.includes(`${table}:has_rows`), `${name}: ${JSON.stringify(p.fields)}`);
    assert.ok(p.fields.length <= 20);
    assert.equal((await call('GET', `${base}/${ws}`, 'p1')).statusCode, 200, 'nada foi apagado');
  }
});

test('workspace default responds 409 workspace_default; the last account asset answers 409 workspace_last', async () => {
  const r = await del(WD);
  assert.equal(r.statusCode, 409, r.body); assert.equal(problem(r).code, 'workspace_default');
  assert.equal((await call('GET', `${base}/${WD}`, 'p1')).statusCode, 200);
  // Last asset: all others (including default) are inactive; the admin request itself needs to come from this workspace, because
  // an identity resolved in an inactive workspace is refused (403) since the FOR KEY SHARE rule.
  const ws = await create('Ultimo');
  await assign(ws, 'p1');
  const rev = await revision(ws), inside = await bearer('p1', ws);
  const active = (await q("SELECT workspace_id FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id<>$2 AND state='active'", [T, ws])).map(r => r.workspace_id);
  await w.testDb.admin.query("UPDATE fundacao.workspaces SET state='failed' WHERE tenant_id=$1 AND workspace_id = ANY($2::text[])", [T, active]);
  try {
    assert.equal((await call('GET', '/v1/workspace-groups', 'p1')).statusCode, 403, 'identity in inactive default is refused on product routes');
    assert.equal((await call('GET', `${base}/${ws}`, 'p1')).statusCode, 200, 'account path does not depend on active workspace');
    const last = await call('DELETE', `${base}/${ws}`, inside, undefined, { 'if-match': `"${rev}"` });
    assert.equal(last.statusCode, 409, last.body); assert.equal(problem(last).code, 'workspace_last');
  } finally {
    await w.testDb.admin.query("UPDATE fundacao.workspaces SET state='active' WHERE tenant_id=$1 AND workspace_id = ANY($2::text[])", [T, active]);
  }
  assert.equal((await del(ws)).statusCode, 204, 'with another asset, excludes');
});

test('old revision 409; non-account admin and API token receive 403; same Idempotency-Key returns 204 again', async () => {
  const ws = await create('Chave');
  const rev = await revision(ws);
  assert.equal((await del(ws, 'p2')).statusCode, 403);
  const all = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'].map(family => ({ family, access: 'write' }));
  const made = await call('POST', '/v1/access-tokens', 'p1', { name: 'Conta', expiresAt: new Date(Date.now() + 3600_000).toISOString(), scopes: all });
  assert.equal(made.statusCode, 201, made.body);
  assert.equal((await del(ws, made.json().secret)).statusCode, 403);
  const stale = await call('DELETE', `${base}/${ws}`, 'p1', undefined, { 'if-match': `"${rev + 7}"` });
  assert.equal(stale.statusCode, 409); assert.equal(problem(stale).code, 'revision_conflict');
  assert.equal((await call('GET', `${base}/${ws}`, 'p1')).statusCode, 200, 'nada mudou');
  assert.equal((await call('DELETE', `${base}/${ws}`, 'p1', undefined, { 'if-match': `"${rev}"`, 'idempotency-key': 'mesma-chave' })).statusCode, 204);
  assert.equal((await call('DELETE', `${base}/${ws}`, 'p1', undefined, { 'if-match': `"${rev}"`, 'idempotency-key': 'mesma-chave' })).statusCode, 204, 'replay');
  assert.equal((await call('DELETE', `${base}/${ws}`, 'p1', undefined, { 'if-match': `"${rev}"` })).statusCode, 404, 'new key: no longer exists');
  assert.equal((await call('DELETE', `${base}/ws-nunca-existiu`, 'p1', undefined, { 'if-match': '"1"' })).statusCode, 404);
});

test('browser session with active deleted workspace falls in default with 200; the choice and last used some', async () => {
  const ws = await create('Sessao');
  await assign(ws, 'p3');
  const s = await login('p3');
  assert.equal((await req(s, 'POST', '/auth/workspace', { workspaceId: ws })).statusCode, 204);
  assert.equal((await session(s)).activeWorkspaceId, ws);
  assert.equal((await q('SELECT last_workspace FROM fundacao.local_accounts WHERE tenant_id=$1 AND subject_id=$2', [T, 'p3']))[0].last_workspace, ws);
  assert.equal((await del(ws)).statusCode, 204);
  const dropped = await session(s);
  assert.equal(dropped.activeWorkspaceId, WD); assert.deepEqual(dropped.workspaces.map(x => x.workspaceId), [WD]);
  assert.equal((await req(s, 'GET', '/v1/workspace-groups')).statusCode, 200);
  assert.equal((await q('SELECT active_workspace FROM fundacao.browser_sessions WHERE csrf=$1', [s.csrf]))[0].active_workspace, null, 'Clean choice in session');
  assert.equal((await q('SELECT last_workspace FROM fundacao.local_accounts WHERE tenant_id=$1 AND subject_id=$2', [T, 'p3']))[0].last_workspace, null);
  assert.deepEqual((await q("SELECT resource_id FROM fundacao.audit WHERE operation='identity.workspace.session_fallback' AND subject_id='p3'")).map(r => r.resource_id), [ws]);
});

test('new table with workspace_id blocks the deletion (fail closed): without reading the app role, with the reason; with a line; without the line, deletes', async () => {
  const ws = await create('Nova');
  await w.testDb.admin.query('CREATE TABLE public.zz_tabela_nova (tenant_id text NOT NULL, workspace_id text NOT NULL, nota text)');
  try {
    const blind = await del(ws);
    assert.equal(blind.statusCode, 409, blind.body);
    assert.deepEqual(problem(blind), { code: 'workspace_not_empty', fields: ['public.zz_tabela_nova:has_rows'] });
    assert.match(blind.json().message, /cannot read public\.zz_tabela_nova/);
    await w.testDb.admin.query('GRANT SELECT ON public.zz_tabela_nova TO datacube_app');
    await w.testDb.admin.query("INSERT INTO public.zz_tabela_nova VALUES ($1, $2, 'linha fora do inventário')", [T, ws]);
    const r = await del(ws);
    assert.equal(r.statusCode, 409, r.body);
    assert.deepEqual(problem(r), { code: 'workspace_not_empty', fields: ['public.zz_tabela_nova:has_rows'] });
    assert.match(r.json().message, /has content/);
    await w.testDb.admin.query('DELETE FROM public.zz_tabela_nova WHERE workspace_id=$1', [ws]);
    assert.equal((await del(ws)).statusCode, 204);
  } finally {
    await w.testDb.admin.query('DROP TABLE public.zz_tabela_nova');
  }
});

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const defer = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
const settled = (p: Promise<unknown>, ms = 400) => Promise.race([p.then(() => 'done' as const), sleep(ms).then(() => 'pending' as const)]);
const accountAdmin = (): Principal => ({ tenantId: T, workspaceId: WD, subjectId: 'p1', subjectKind: 'human', groups: ['admin', 'users'], purpose: 'test', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() });

test('race (c): request in progress in workspace holds DELETE until it is finished and he answers 409; no orphan', async () => {
  const ws = await create('Corrida A');
  await assign(ws, 'p1');
  const parent = await home(ws, 'p1');
  const gate = defer(), reached = defer();
  // Compete transaction as an identity request in workspace: holds the line (what identity.resolve does) and records content.
  const tx = w.app.withTenant(T, async s => {
    await s.query("SELECT 1 FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2 AND state='active' FOR KEY SHARE", [T, ws]);
    await s.query("SELECT set_config('app.workspace_id', $1, true)", [ws]);
    await s.query("INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,parent_id,name,owner_subject_id,classification) VALUES ($1,$2,gen_random_uuid()::text,'folder',$3,'Órfã','p1','internal')", [T, ws, parent]);
    reached.resolve();
    await gate.promise;
  }, { subject: 'p1' });
  await reached.promise;
  const deleting = del(ws);
  assert.equal(await settled(deleting), 'pending', 'DELETE waits for the request in progress');
  gate.resolve();
  await tx;
  const r = await deleting;
  assert.equal(r.statusCode, 409, r.body);
  assert.deepEqual(problem(r), { code: 'workspace_not_empty', fields: ['fundacao.assets:has_rows'] });
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.assets WHERE workspace_id=$1 AND name='Órfã'", [ws]))[0].n, 1, 'the content stayed and workspace also');
});

test('race (c), reverse order: DELETE in progress secures the new request, which then does not find workspace; without orphan', async () => {
  const ws = await create('Corrida B');
  await assign(ws, 'p1');
  const rev = await revision(ws);
  const gate = defer(), reached = defer();
  const tx = w.app.withTenant(T, async s => {
    await deleteAccountWorkspace(s, accountAdmin(), 'req-corrida-b', ws, rev, 'corrida-b');
    reached.resolve();
    await gate.promise;
  }, { subject: 'p1' });
  await reached.promise;
  const writing = call('POST', '/v1/folders', await bearer('p1', ws), { parent: { tenantId: T, workspaceId: ws, kind: 'folder', id: await home(ws, 'p1'), version: 'current' }, name: 'Tardia' });
  assert.equal(await settled(writing), 'pending', 'the new request awaits DELETE');
  gate.resolve();
  await tx;
  const r = await writing;
  assert.equal(r.statusCode, 403, r.body);
  assert.deepEqual(await leftovers(ws), ['fundacao.audit']);
});

test('range (d): the role of the app does not erase policies, workspaces or assets of another workspace by direct SQL; the default refusal function and loose session', async () => {
  const ws = await create('Alvo D');
  await assign(ws, 'p1');
  const denied = async (sql: string, setting: string | null) => {
    try {
      await w.app.withTenant(T, async s => { if (setting !== null) await s.query("SELECT set_config('app.workspace_id', $1, true)", [setting]); await s.query(sql, [ws]); }, { subject: 'p1' });
      assert.fail(`${sql} devia ser recusado`);
    } catch (error: any) { assert.equal(error.code, '42501', `${sql}: ${error.message}`); }
  };
  for (const setting of [WD, null]) for (const table of ['fundacao.policies', 'fundacao.workspaces', 'fundacao.assets', 'fundacao.memberships', 'fundacao.workspace_settings', 'fundacao.workspace_groups']) await denied(`DELETE FROM ${table} WHERE workspace_id=$1`, setting);
  const fails = async (args: [string, string], setup: (s: any) => Promise<void>, pattern: RegExp) => {
    try { await w.app.withTenant(T, async s => { await setup(s); await s.query('SELECT fundacao.purge_empty_workspace($1, $2)', args); }, { subject: 'p1' }); assert.fail('devia recusar'); }
    catch (error: any) { assert.match(error.message, pattern); }
  };
  const pin = (workspaceId: string) => async (s: any) => { await s.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]); await s.query("SELECT set_config('app.identity_workspace', $1, true)", [workspaceId]); };
  await fails([T, WD], pin(WD), /default/);
  await fails([T, ws], async () => undefined, /presa ao workspace/);
  await fails([T, ws], pin(WD), /presa ao workspace/);
  await fails(['outro-tenant', ws], pin(ws), /tenant/);
  assert.equal((await q('SELECT count(*)::int n FROM fundacao.workspaces WHERE workspace_id = ANY($1::text[])', [[ws, WD]]))[0].n, 2, 'nada apagado');
  assert.equal((await del(ws)).statusCode, 204, 'on the right path excludes');
});

test('cost of FOR KEY SHARE per request: measured over the default line', async () => {
  const rounds = 300;
  const time = async (sql: string) => { const t0 = process.hrtime.bigint(); await w.app.withTenant(T, async s => { for (let i = 0; i < rounds; i++) await s.query(sql, [T, WD]); }, { subject: 'p1' }); return Number(process.hrtime.bigint() - t0) / 1e6 / rounds; };
  const plain = await time("SELECT state FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2");
  const locked = await time("SELECT state FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2 FOR KEY SHARE");
  const s = await login('p2');
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 50; i++) assert.equal((await req(s, 'GET', '/v1/session')).statusCode, 200);
  const request = Number(process.hrtime.bigint() - t0) / 1e6 / 50;
  console.log(`KEY SHARE cost: SELECT simple ${plain.toFixed(3)} ms, with FOR KEY SHARE ${locked.toFixed(3)} ms (${(locked - plain).toFixed(3)} ms difference); GET /v1/session ${request.toFixed(2)} ms per request`);
  assert.ok(locked - plain < 5, 'the lock costs less than 5 ms per request');
});

test('without deadlock (h): two DELETE competitors from the same B, coming from sessions with active B, give 204 + 404 (or 409), never 503', async () => {
  for (let round = 0; round < 3; round++) {
    const ws = await create(`Dobrado ${round}`);
    await assign(ws, 'p1');
    const rev = await revision(ws);
    const [s1, s2] = [await login('p1'), await login('p1')];
    for (const s of [s1, s2]) assert.equal((await req(s, 'POST', '/auth/workspace', { workspaceId: ws })).statusCode, 204);
    const fire = (s: Login) => w.fastify.inject({ method: 'DELETE', url: `${base}/${ws}`, headers: { host, cookie: `${cookieName}=${s.id}`, origin, 'x-datacube-csrf': s.csrf, 'idempotency-key': `h-${round}-${++n}`, 'if-match': `"${rev}"` } });
    const [a, b] = await Promise.all([fire(s1), fire(s2)]);
    const statuses = [a.statusCode, b.statusCode].sort();
    assert.ok(statuses[0] === 204 && (statuses[1] === 404 || statuses[1] === 409), `${a.statusCode} ${a.body} | ${b.statusCode} ${b.body}`);
    // Session choice falls into the next product request (rule #776); account routes do not touch it.
    for (const s of [s1, s2]) assert.equal((await session(s)).activeWorkspaceId, WD);
    assert.deepEqual(await leftovers(ws), ['fundacao.audit']);
  }
});

test('without deadlock (h2): PATCH of B inside B competing with DELETE of another workspace and with PUT admins: 200/204, never 503', async () => {
  for (let round = 0; round < 3; round++) {
    const b = await create(`Renomear ${round}`), c = await create(`Sumir ${round}`), d = await create(`Admin ${round}`);
    await assign(b, 'p1');
    const s = await login('p1');
    assert.equal((await req(s, 'POST', '/auth/workspace', { workspaceId: b })).statusCode, 204);
    const [revB, revC, revD] = [await revision(b), await revision(c), await revision(d)];
    const headers = (extra: Record<string, string>) => ({ host, cookie: `${cookieName}=${s.id}`, origin, 'x-datacube-csrf': s.csrf, 'idempotency-key': `h2-${round}-${++n}`, ...extra });
    const [patch, drop, put] = await Promise.all([
      w.fastify.inject({ method: 'PATCH', url: `${base}/${b}`, headers: headers({ 'if-match': `"${revB}"` }), payload: { name: `Renomeado ${round}` } }),
      w.fastify.inject({ method: 'DELETE', url: `${base}/${c}`, headers: headers({ 'if-match': `"${revC}"` }) }),
      w.fastify.inject({ method: 'PUT', url: `${base}/${d}/admins/p2`, headers: headers({}) }),
    ]);
    assert.equal(patch.statusCode, 200, patch.body); assert.equal(drop.statusCode, 204, drop.body); assert.equal(put.statusCode, 200, put.body);
    // DELETE of D competing with another PUT admins in D: PUT holds the line (KEY SHARE) and DELETE waits; no cycle.
    const [put2, drop2] = await Promise.all([
      w.fastify.inject({ method: 'PUT', url: `${base}/${d}/admins/p3`, headers: headers({}) }),
      w.fastify.inject({ method: 'DELETE', url: `${base}/${d}`, headers: headers({ 'if-match': `"${revD}"` }) }),
    ]);
    assert.ok([200, 404].includes(put2.statusCode), put2.body); assert.ok([204, 409].includes(drop2.statusCode), drop2.body);
    assert.ok(!(put2.statusCode === 200 && drop2.statusCode === 204) || (await leftovers(d)).join() === 'fundacao.audit', 'without an orphan');
  }
});

test('policy with seeded id but human subject is content to the server (even predicate function): 409, never 5xx', async () => {
  const ws = await create('Politica');
  await w.testDb.admin.query("INSERT INTO fundacao.policies (tenant_id, workspace_id, policy_id, policy_version, subject_kind, subject_id, resource_kind, resource_id, operations, allowed_columns, row_filter_digest, purpose, expires_at) VALUES ($1, $2, 'installation-admin-zz', 1, 'human', 'p9', 'folder', NULL, '{read}', '{}', NULL, NULL, NULL)", [T, ws]);
  const r = await del(ws);
  assert.equal(r.statusCode, 409, r.body);
  assert.deepEqual(problem(r), { code: 'workspace_not_empty', fields: ['fundacao.policies:has_rows'] });
  await w.testDb.admin.query("DELETE FROM fundacao.policies WHERE workspace_id=$1 AND policy_id='installation-admin-zz'", [ws]);
  assert.equal((await del(ws)).statusCode, 204);
});

const runBody = (workspaceId: string, id: string) => ({ query: { tenantId: T, workspaceId, kind: 'query', id, version: '1' }, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2, outputBytes: 65536 } });
test('DAT-290: the new workspace is born with installation computing, admits select 1, and empty can still be deleted', async t => {
  // Ability that the compose gives the API (pool stopped only wakes up if fit).
  const capacity = { DATACUBE_COMPUTE_MEMORY_BYTES: '4294967296', DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS: '2', DATACUBE_MAX_PARALLEL: '2' };
  const before = Object.keys(capacity).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, capacity);
  t.after(() => { for (const [key, value] of before) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  // As the installer leaves the default: motors, runtimes and pools registered by installation-cli; and a person pool, which is not factory.
  const ctx = adminContext(T, WD, 'install-runtime'); ctx.actor.subjectId = 'installation-cli';
  await w.app.withTenant(T, async s => {
    await seedDuckdbEngine(s, ctx, WD, { poolId: 'compact-duckdb', maxConcurrentRuns: 1 });
    await seedCatalogEngine(s, ctx, WD, 'python-data', { poolId: 'compact-python-data' });
  });
  await w.testDb.admin.query("INSERT INTO fundacao.compute_pools (tenant_id,workspace_id,pool_id,engine_id,state,max_concurrent_runs,max_queued_runs,budget,created_by,created_by_kind) SELECT tenant_id,workspace_id,'da-pessoa',engine_id,'ready',1,1,budget,'p1','human' FROM fundacao.compute_pools WHERE pool_id='compact-duckdb' AND workspace_id=$1", [WD]);
  const poolsOf = async (ws: string) => (await q('SELECT pool_id,state,stopped_reason,min_processes FROM fundacao.compute_pools WHERE workspace_id=$1 ORDER BY pool_id', [ws]));

  const ws = await create('Com motor');
  // Pool stopped: the new workspace does not reserve capacity; it wakes up at first query.
  assert.deepEqual(await poolsOf(ws), ['compact-duckdb', 'compact-python-data'].map(pool_id => ({ pool_id, state: 'stopped', stopped_reason: 'auto_stop', min_processes: 0 })));
  assert.deepEqual((await q('SELECT engine_id FROM fundacao.engines WHERE workspace_id=$1 ORDER BY engine_id', [ws])).map(r => r.engine_id), ['duckdb', 'python-data']);
  assert.equal((await q('SELECT 1 FROM fundacao.runtime_versions WHERE workspace_id=$1', [ws])).length, 1);
  assert.ok((await q("SELECT manifest->'ref'->>'workspaceId' AS ws FROM fundacao.artifacts WHERE workspace_id=$1", [ws])).every(r => r.ws === ws));
  assert.equal((await q("SELECT 1 FROM fundacao.memberships WHERE workspace_id=$1 AND subject_id='svc-dispatcher' AND state='active'", [ws])).length, 1, 'who executes the runs');

  // Repeat does not duplicate or touch what the administrator set; new engine in default reaches workspace.
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET max_queued_runs=7 WHERE workspace_id=$1 AND pool_id='compact-duckdb'", [ws]);
  await w.app.withTenant(T, s => seedCatalogEngine(s, ctx, WD, 'node-22', { poolId: 'compact-node-22' }));
  const again = await w.app.withTenant(T, s => seedWorkspaceCompute(s, ws, 'install-runtime'));
  assert.deepEqual(again, { engines: 3, pools: ['compact-node-22'] });
  assert.equal((await q("SELECT max_queued_runs FROM fundacao.compute_pools WHERE workspace_id=$1 AND pool_id='compact-duckdb'", [ws]))[0].max_queued_runs, 7);

  // Empty: Factory computing is not content, and none of it stays.
  assert.equal((await del(ws)).statusCode, 204);
  assert.deepEqual(await leftovers(ws), ['fundacao.audit']);
  assert.equal((await poolsOf(WD)).length, 4, 'default does not change');

  // Usage: the person who manages sees the engine and pool and the query is admitted. Workspace with run has content.
  const used = await create('Com consulta e motor');
  await assign(used, 'p1');
  const me = await bearer('p1', used);
  assert.equal((await call('POST', '/v1/queries:save', me, { queryId: 'q-um', sql: 'SELECT 1 AS um', dialect: 'duckdb', parameters: null })).statusCode, 201);
  const run = await call('POST', '/v1/queries', me, runBody(used, 'q-um'));
  assert.equal(run.statusCode, 202, run.body);
  const blocked = await del(used);
  assert.equal(blocked.statusCode, 409, blocked.body);
  assert.ok(problem(blocked).fields.includes('fundacao.runs:has_rows'), blocked.body);
  // A person pool is also content.
  const own = await create('Com pool de pessoa');
  await w.testDb.admin.query("INSERT INTO fundacao.compute_pools (tenant_id,workspace_id,pool_id,engine_id,state,max_concurrent_runs,max_queued_runs,budget,created_by,created_by_kind) SELECT tenant_id,workspace_id,'meu',engine_id,'stopped',1,1,budget,'p1','human' FROM fundacao.compute_pools WHERE pool_id='compact-duckdb' AND workspace_id=$1", [own]);
  const kept = await del(own);
  assert.equal(kept.statusCode, 409, kept.body);
  assert.ok(problem(kept).fields.includes('fundacao.compute_pools:has_rows'), kept.body);
});
