// DAT-248 / ADR-28 (slice 3c): create and manage workspaces by account. Account admin only; workspace is born without
// administrator; the account admin reads content only after assigning (audited); nothing leaks between workspaces or metastore.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { grantMembership } from '@datacube/identity';
import { isMetastoreAdmin } from '@datacube/catalog';
import { adminKinds } from '../../../installation/src/first-admin.ts';
import { bootstrapWorkspace } from '@datacube/installation';
import { buildWorld, A, WS1, installer } from './world.ts';
import type { World } from './world.ts';

let w: World; const tok: Record<string, string> = {}; let n = 0;
const base = '/v1/account/workspaces';
const call = (method: 'GET' | 'PUT' | 'POST' | 'PATCH', url: string, who?: string, payload?: unknown, headers: Record<string, string> = {}) =>
  w.fastify.inject({ method, url, headers: { ...(who ? { authorization: `Bearer ${tok[who] ?? who}` } : {}), ...(method === 'GET' ? {} : { 'idempotency-key': 'k' + (++n) }), ...headers }, ...(payload === undefined ? {} : { payload: payload as object }) });
const create = (name: string, who = 'carol', headers: Record<string, string> = {}) => call('POST', base, who, { name }, headers);
const q = async (sql: string, args: unknown[] = []) => (await w.testDb.admin.query(sql, args)).rows;

before(async () => {
  w = await buildWorld();
  await w.app.withTenant(A, async s => {
    await grantMembership(s, { actor: installer(A), requestId: 'setup' }, { workspaceId: WS1, subjectId: 'dina', subjectKind: 'human', groups: [] });
  });
  await w.testDb.admin.query("INSERT INTO fundacao.installation_admins (tenant_id,subject_id,origin,granted_by) VALUES ($1,'carol','bootstrap','installation-cli')", [A]);
  for (const sub of ['ana', 'bob', 'carol', 'dina']) tok[sub] = await w.token({ sub });
});
after(async () => { if (w) { assert.deepEqual(w.unexpected.filter((e: any) => !(e?.status && e.status < 500)), []); await w.close(); } });

test('create: 201 with ETag and Location; active, complete and unincorporated workspace', async () => {
  const r = await create('Vendas Brasil');
  assert.equal(r.statusCode, 201, r.body);
  const v = r.json();
  assert.equal(v.workspaceId, 'ws-vendas-brasil'); assert.equal(v.state, 'active'); assert.equal(v.member, false);
  assert.equal(r.headers.location, `${base}/ws-vendas-brasil`); assert.equal(r.headers.etag, `"${v.revision}"`);
  const ws = v.workspaceId;
  assert.deepEqual(await q("SELECT name,state,created_by FROM fundacao.workspaces WHERE workspace_id=$1", [ws]), [{ name: 'Vendas Brasil', state: 'active', created_by: 'carol' }]);
  assert.equal((await q("SELECT name FROM fundacao.workspace_settings WHERE workspace_id=$1", [ws]))[0].name, 'Vendas Brasil');
  assert.deepEqual((await q("SELECT group_id FROM fundacao.workspace_groups WHERE workspace_id=$1 ORDER BY 1", [ws])).map(r => r.group_id), ['admin', 'users']);
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.policies WHERE workspace_id=$1 AND policy_id LIKE 'installation-admin-%'", [ws]))[0].n, adminKinds.length);
  assert.equal((await q("SELECT count(*)::int n FROM dados.catalogs WHERE workspace_id=$1 AND catalog_name='workspace'", [ws]))[0].n, 1);
  assert.equal((await q("SELECT count(*)::int n FROM dados.schemas WHERE workspace_id=$1 AND catalog_name='workspace' AND schema_name='default'", [ws]))[0].n, 1);
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.assets WHERE workspace_id=$1", [ws]))[0].n, 0, 'folders are only born with the first administrator');
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.memberships WHERE workspace_id=$1", [ws]))[0].n, 0, 'the creator does not become administrator');
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.audit WHERE operation='account.workspace.create' AND resource_kind='workspace' AND resource_id=$1", [ws]))[0].n, 1);
});

test('same Idempotency-Key returns the same workspace; duplicate name refusal; invalid entry 400', async () => {
  const a = await create('Financeiro', 'carol', { 'idempotency-key': 'chave-fin' });
  const b = await create('Financeiro', 'carol', { 'idempotency-key': 'chave-fin' });
  assert.equal(a.statusCode, 201); assert.equal(b.statusCode, 201);
  assert.deepEqual(b.json(), a.json());
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.workspaces WHERE name='Financeiro'"))[0].n, 1);
  assert.equal((await create('financeiro')).statusCode, 409);
  assert.equal((await call('POST', base, 'carol', { name: 'Sem chave' }, { 'idempotency-key': '' })).statusCode, 400);
  assert.equal((await create('')).statusCode, 400);
  assert.equal((await create('x'.repeat(201))).statusCode, 400);
});

test('who is not Account admin and API token receive 403 and nothing changes', async () => {
  const before = (await q("SELECT count(*)::int n FROM fundacao.workspaces"))[0].n;
  for (const who of ['ana', 'bob', 'dina']) {
    assert.equal((await create('Proibido', who)).statusCode, 403, who);
    assert.equal((await call('GET', base, who)).statusCode, 403, who);
    assert.equal((await call('PUT', `${base}/ws-vendas-brasil/admins/${who}`, who)).statusCode, 403, who);
  }
  const all = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'].map(family => ({ family, access: 'write' }));
  const made = await call('POST', '/v1/access-tokens', 'carol', { name: 'Conta', expiresAt: new Date(Date.now() + 3600_000).toISOString(), scopes: all });
  assert.equal(made.statusCode, 201, made.body);
  const secret = made.json().secret;
  assert.equal((await call('GET', base, secret)).statusCode, 403);
  assert.equal((await call('POST', base, secret, { name: 'Via token' })).statusCode, 403);
  assert.equal((await call('PUT', `${base}/ws-vendas-brasil/admins/carol`, secret)).statusCode, 403);
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.workspaces"))[0].n, before);
});

test('list and detail: metadata only, with member; PATCH renames with If-Match (409 if old) and updates settings', async () => {
  const list = await call('GET', base, 'carol');
  assert.equal(list.statusCode, 200);
  const items = list.json().items as any[];
  assert.ok(items.find(i => i.workspaceId === 'ws-vendas-brasil'));
  for (const i of items) assert.deepEqual(Object.keys(i).sort(), ['createdAt', 'createdBy', 'member', 'name', 'revision', 'state', 'updatedAt', 'workspaceId']);
  const one = await call('GET', `${base}/ws-vendas-brasil`, 'carol');
  assert.equal(one.statusCode, 200); const rev = one.json().revision;
  assert.equal(one.headers.etag, `"${rev}"`);
  assert.equal((await call('GET', `${base}/ws-nao-existe`, 'carol')).statusCode, 404);
  assert.equal((await call('PATCH', `${base}/ws-vendas-brasil`, 'carol', { name: 'Vendas LATAM' })).statusCode, 400, 'Mandatory If-Match');
  assert.equal((await call('PATCH', `${base}/ws-vendas-brasil`, 'carol', { name: 'Vendas LATAM' }, { 'if-match': `"${rev + 5}"` })).statusCode, 409);
  assert.equal((await call('PATCH', `${base}/ws-vendas-brasil`, 'carol', { name: 'Financeiro' }, { 'if-match': `"${rev}"` })).statusCode, 409, 'name taken');
  const ok = await call('PATCH', `${base}/ws-vendas-brasil`, 'carol', { name: 'Vendas LATAM' }, { 'if-match': `"${rev}"` });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().name, 'Vendas LATAM'); assert.equal(ok.json().workspaceId, 'ws-vendas-brasil'); assert.equal(ok.json().revision, rev + 1);
  assert.equal((await q("SELECT name FROM fundacao.workspace_settings WHERE workspace_id='ws-vendas-brasil'"))[0].name, 'Vendas LATAM');
});

// Active local account requires token with auth_time (the log record); dina and franc have active account (fran still without membership); gil is pending.
const withAuthTime = (sub: string, workspace?: string) => w.token({ sub, ...(workspace ? { workspace } : {}), claims: { auth_time: Math.floor(Date.now() / 1000) } });

test('account admin without assignment reads zero of the actual content of new workspace; after PUT admins/eu reads, with audit', async () => {
  const ws = 'ws-vendas-brasil';
  for (const [sub, pending] of [['dina', false], ['fran', false], ['gil', true]] as const) await w.testDb.admin.query('INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES ($1,$2,$3,$4,false,$5)', [A, `${sub}@example.invalid`, `user-${sub}`, sub, pending]);
  // Real content in the new workspace, created by API with the assigned identity (dina, administrator of the new workspace).
  assert.equal((await call('PUT', `${base}/${ws}/admins/dina`, 'carol')).statusCode, 200);
  const dina = await withAuthTime('dina', ws);
  const home = (await q("SELECT asset_id FROM fundacao.assets WHERE workspace_id=$1 AND workspace_role='home' AND owner_subject_id='dina'", [ws]))[0].asset_id as string;
  const file = await call('POST', '/v1/files', dina, { name: 'Notas.md', parentId: home, content: '# só do workspace novo' }); assert.equal(file.statusCode, 201, file.body);
  const notebook = await call('POST', '/v1/notebooks', dina, { name: 'Notebook novo', parentId: home, language: 'python', cells: [{ id: 'py', kind: 'code', language: 'python', source: 'print(1)' }] }); assert.equal(notebook.statusCode, 201, notebook.body);
  const query = await call('POST', '/v1/queries:save', dina, { queryId: 'q-ws-novo', sql: 'SELECT 1', dialect: 'duckdb', parameters: null }); assert.equal(query.statusCode, 201, query.body);
  const table = await call('POST', '/v1/connectors', dina, { name: 'Vendas novo', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', destination: { catalog: 'workspace', schema: 'default', table: 'vendas_novo' },
    file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }] } }); assert.equal(table.statusCode, 201, table.body);
  const connectorId = table.json().connector?.id ?? table.json().id ?? table.json().ref?.id;
  const reads = (who: string) => [`/v1/files/${file.json().ref.id}`, `/v1/notebooks/${notebook.json().ref.id}`, '/v1/queries/q-ws-novo', `/v1/connectors/${connectorId}`].map(url => call('GET', url, who));
  const statuses = async (who: string) => (await Promise.all(reads(who))).map(r => r.statusCode);
  assert.deepEqual(await statuses(dina), [200, 200, 200, 200], 'the assigned identity reads what created');
  const tables = ['fundacao.assets', 'fundacao.workspace_settings', 'fundacao.memberships', 'transformacao.queries', 'transformacao.notebooks', 'dados.datasets', 'dados.connectors'];
  const seen = async () => w.app.withTenant(A, async s => {
    await s.query("SELECT set_config('app.workspace_id', $1, true)", [WS1]);
    const out: Record<string, number> = {};
    for (const t of tables) out[t] = (await s.query<{ n: number }>(`SELECT count(*)::int n FROM ${t} WHERE workspace_id=$1`, [ws])).rows[0]!.n;
    return out;
  }, { subject: 'carol' });
  const hidden = await seen();
  assert.ok(Object.values(hidden).every(v => v === 0), JSON.stringify(hidden) + ' RLS esconde o workspace novo da identidade de outro workspace');
  for (const t of ['fundacao.assets', 'fundacao.workspace_settings', 'transformacao.queries', 'transformacao.notebooks', 'dados.connectors']) assert.ok((await q(`SELECT count(*)::int n FROM ${t} WHERE workspace_id=$1`, [ws]))[0].n >= 1, `${t} has real content (database owner view)`);
  // Admin of the account without assignment: neither by workspace itself (404 by RLS) nor by the new (403 without membership) reads no item.
  assert.deepEqual(await statuses('carol'), [404, 404, 404, 404]);
  const other = await w.token({ sub: 'carol', workspace: ws });
  assert.deepEqual(await statuses(other), [403, 403, 403, 403]);
  for (const url of ['/v1/workspace', '/v1/workspace-settings']) assert.equal((await call('GET', url, other)).statusCode, 403, url);
  assert.equal((await call('GET', base, 'carol')).json().items.find((i: any) => i.workspaceId === ws).member, false);
  const put = await call('PUT', `${base}/${ws}/admins/carol`, 'carol');
  assert.equal(put.statusCode, 200, put.body);
  assert.deepEqual([put.json().subjectId, put.json().groups], ['carol', ['admin', 'users']]);
  assert.deepEqual((await call('PUT', `${base}/${ws}/admins/carol`, 'carol')).json().groups, ['admin', 'users']);
  // After assigning, read the same content.
  assert.deepEqual(await statuses(other), [200, 200, 200, 200]);
  const settings = await call('GET', '/v1/workspace-settings', other);
  assert.equal(settings.statusCode, 200, settings.body);
  assert.equal(settings.json().name, 'Vendas LATAM');
  assert.equal((await call('GET', base, 'carol')).json().items.find((i: any) => i.workspaceId === ws).member, true);
  const audit = await q("SELECT subject_id FROM fundacao.audit WHERE operation='account.workspace.assign_admin' AND resource_kind='workspace' AND resource_id=$1", [ws]);
  assert.ok(audit.length >= 1 && audit.some(a => a.subject_id === 'carol'));
  assert.equal((await call('PUT', `${base}/${ws}/admins/ninguem-conhecido`, 'carol')).statusCode, 404);
  assert.equal((await call('PUT', `${base}/ws-nao-existe/admins/carol`, 'carol')).statusCode, 404);
});

test('PUT admins: Only active person of the account; revoked, main service and pending local account are refused', async () => {
  const ws = 'ws-vendas-brasil', put = (sub: string) => call('PUT', `${base}/${ws}/admins/${sub}`, 'carol');
  const members = async (sub: string) => (await q('SELECT count(*)::int n FROM fundacao.memberships WHERE workspace_id=$1 AND subject_id=$2', [ws, sub]))[0].n;
  assert.equal((await put('eve')).statusCode, 404, 'eve is revoked in everything');
  assert.equal((await put('svc-gateway')).statusCode, 422, 'main service');
  assert.equal((await put('gil')).statusCode, 404, 'local account still pending');
  for (const sub of ['eve', 'svc-gateway', 'gil']) assert.equal(await members(sub), 0, sub);
  assert.equal((await put('fran')).statusCode, 200, 'person with local account active and still no membership');
  assert.equal(await members('fran'), 1);
  assert.equal((await put('bob')).statusCode, 200, 'membership active in another account workspace');
});

test('PUT admins and the first login (bootstrap) take the locks in the same order: no deadlock in running', async () => {
  const ws = 'ws-vendas-brasil';
  for (let i = 0; i < 6; i++) {
    const results = await Promise.allSettled([
      call('PUT', `${base}/${ws}/admins/dina`, 'carol'), call('PUT', `${base}/${ws}/admins/bob`, 'carol'),
      w.app.withTenant(A, s => bootstrapWorkspace(s, ws)), w.app.withTenant(A, s => bootstrapWorkspace(s, ws)),
    ]);
    for (const r of results) { assert.equal(r.status, 'fulfilled', String((r as any).reason)); const v = (r as any).value; if (v?.statusCode !== undefined) assert.equal(v.statusCode, 200); }
  }
});

test('catalog and policies of each workspace are only his; the new admin does not become metastore admin', async () => {
  const b = await create('Marketing'); assert.equal(b.statusCode, 201, b.body);
  const [a1, b1] = ['ws-vendas-brasil', b.json().workspaceId];
  const cats = await q("SELECT workspace_id, catalog_id, public_name FROM dados.catalogs WHERE catalog_name='workspace' AND workspace_id = ANY($1)", [[a1, b1]]);
  assert.equal(cats.length, 2);
  assert.notEqual(cats[0].public_name, cats[1].public_name, 'public name does not collide');
  assert.deepEqual(await q("SELECT 1 FROM dados.catalog_workspace_bindings b JOIN dados.catalogs c USING (tenant_id, catalog_id) WHERE c.workspace_id = ANY($1) AND b.consumer_workspace_id <> c.workspace_id", [[a1, b1]]), [], 'binding isolated: no other workspace sees');
  for (const ws of [a1, b1]) assert.equal((await q("SELECT count(*)::int n FROM fundacao.policies WHERE workspace_id=$1 AND policy_id LIKE 'installation-admin-%'", [ws]))[0].n, adminKinds.length);
  // carol is admin only of A: B remains closed for her.
  assert.equal((await call('GET', '/v1/workspace-settings', await w.token({ sub: 'carol', workspace: b1 }))).statusCode, 403);
  // dina becomes admin of new workspace and remains outside the metastore (following workspace default).
  assert.equal((await call('PUT', `${base}/${b1}/admins/dina`, 'carol')).statusCode, 200);
  const roles = (await q("SELECT workspace_role FROM fundacao.assets WHERE workspace_id=$1 AND workspace_role IS NOT NULL", [b1])).map(r => r.workspace_role);
  for (const role of ['root', 'users', 'shared', 'home']) assert.ok(roles.includes(role), role);
  const identity = (workspaceId: string, subjectId: string) => ({ principal: { tenantId: A, workspaceId, subjectId, subjectKind: 'human', groups: ['admin'] } }) as any;
  assert.equal(await w.app.withTenant(A, s => isMetastoreAdmin(s, identity(b1, 'dina'))), false);
  assert.equal(await w.app.withTenant(A, s => isMetastoreAdmin(s, identity(b1, 'carol'))), false);
});

test('race: same competing name gives a creation and a refusal; same competitor key returns the same', async () => {
  const [x, y] = await Promise.all([create('Corrida'), create('Corrida')]);
  assert.deepEqual([x.statusCode, y.statusCode].sort(), [201, 409]);
  const [k1, k2] = await Promise.all([create('Chave', 'carol', { 'idempotency-key': 'mesma' }), create('Chave', 'carol', { 'idempotency-key': 'mesma' })]);
  assert.deepEqual([k1.statusCode, k2.statusCode], [201, 201]);
  assert.equal(k1.json().workspaceId, k2.json().workspaceId);
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.workspaces WHERE name IN ('Corrida','Chave')"))[0].n, 2);
});

test('failure in the middle of supply undoes everything: no line or leftover; then creation works', async () => {
  await w.testDb.admin.query("CREATE FUNCTION public.dat248_falha() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.workspace_id LIKE 'ws-falha%' THEN RAISE EXCEPTION 'falha forçada'; END IF; RETURN NEW; END $f$");
  await w.testDb.admin.query('CREATE TRIGGER dat248_falha BEFORE INSERT ON dados.catalogs FOR EACH ROW EXECUTE FUNCTION public.dat248_falha()');
  try {
    const r = await create('Falha');
    assert.ok(r.statusCode >= 500, String(r.statusCode));
    w.unexpected.splice(0, w.unexpected.length);
    for (const t of ['fundacao.workspaces', 'fundacao.workspace_settings', 'fundacao.policies', 'fundacao.workspace_groups', 'fundacao.assets', 'dados.catalogs']) assert.equal((await q(`SELECT count(*)::int n FROM ${t} WHERE workspace_id LIKE 'ws-falha%'`))[0].n, 0, t);
  } finally {
    await w.testDb.admin.query('DROP TRIGGER dat248_falha ON dados.catalogs');
  }
  assert.equal((await create('Falha')).statusCode, 201);
});

test('limit of 50 workspaces per account', async () => {
  const have = (await q("SELECT count(*)::int n FROM fundacao.workspaces WHERE tenant_id=$1", [A]))[0].n;
  for (let i = have; i < 50; i++) await w.testDb.admin.query("INSERT INTO fundacao.workspaces (tenant_id,workspace_id,name,created_by) VALUES ($1,$2,$3,'teste')", [A, 'ws-fill-' + i, 'Fill ' + i]);
  const r = await create('Cinquenta e um');
  assert.equal(r.statusCode, 422, r.body);
  assert.equal((await q("SELECT count(*)::int n FROM fundacao.workspaces WHERE tenant_id=$1", [A]))[0].n, 50);
});
