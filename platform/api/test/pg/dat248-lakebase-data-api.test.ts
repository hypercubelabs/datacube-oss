// DAT-248 / DAT-279 (CMP-05, slice 4): Datacube Database Read API Date against a real Postgres. Connect and turn off only with Can manage and
// If-Match; the reading runs with the role of the person (SET LOCAL ROLE): Can use reads only what received by GRANT, with its RLS; Can manage acts as the
// owner; only with Data API on and ACTIVE compute; filters, order and pagination; hostile names and values have not seen SQL;
// system catalogue out; no access = 404; audit without filters or values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import { lakebaseHost } from '../../src/lakebase/host.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';
const enc = encodeURIComponent;

test('Datacube Database: Reading API Date (DAT-248)', { skip: !ADMIN_URL }, async () => {
  const url = new URL(ADMIN_URL);
  const host = lakebaseHost({ adminUrl: ADMIN_URL, publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = await host.version();
  assert.ok(serverVersion);
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host };
  const w = await dat100World(extra);
  const physicals: string[] = [];
  let root: pg.Client | undefined;
  try {
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] }));
    let r = await w.call('POST', '/v1/lakebase/projects', { name: 'api-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': 'api-create' });
    assert.equal(r.statusCode, 201, r.body);
    const project = r.json();
    physicals.push(project.connection.database);
    assert.equal(project.dataApiEnabled, false, 'default off');
    const base = `/v1/lakebase/projects/${project.id}`;
    let n = 0;
    const revision = async () => (await w.call('GET', base, undefined, 'ana')).json().revision as number;
    const sql = async (text: string) => {
      const out = await w.call('POST', `${base}/statements`, { sql: text }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': `api-sql-${++n}` });
      assert.equal(out.statusCode, 200, out.body);
    };
    const toggle = async (action: 'enable' | 'disable', user = 'ana', rev?: number) =>
      w.call('POST', `${base}/data-api/${action}`, {}, user, { 'if-match': `"${rev ?? await revision()}"`, 'idempotency-key': `api-toggle-${++n}` });
    const get = (path: string, user = 'ana') => w.call('GET', `${base}/data-api/${path}`, undefined, user);
    await sql(`CREATE TABLE pedidos (id int PRIMARY KEY, nome text, total numeric, ativo boolean); CREATE TABLE vitima (id int);
      INSERT INTO pedidos VALUES (1,'Ana',10.5,true),(2,'Bruno',NULL,false),(3,'Caio',7,NULL),(4,'Dani',20,true),(5,'ana maria',1,true);
      CREATE VIEW pedidos_ativos AS SELECT id, nome FROM pedidos WHERE ativo; CREATE SCHEMA extra; CREATE TABLE extra."t 1" ("a""b" text); INSERT INTO extra."t 1" VALUES ('ok')`);

    // Off: read = 409 with clear message. Connect: Can use = 403, old If-Match = 409, Can manage = 200.
    r = await get('public/pedidos');
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /not enabled/);
    assert.equal((await toggle('enable', 'bob')).statusCode, 404, 'no access');
    assert.equal((await get('public/pedidos', 'bob')).statusCode, 404, 'no access');
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-lakebase-use', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['read', 'execute'] }));
    assert.equal((await toggle('enable', 'bob')).statusCode, 403, 'Can use doesn\'t turn on');
    const old = await revision();
    assert.equal((await toggle('enable', 'ana', old + 5)).statusCode, 409, 'If-Match velho');
    r = await toggle('enable');
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().dataApiEnabled, true); assert.equal(r.headers.etag, `"${old + 1}"`);
    assert.equal((await toggle('enable')).statusCode, 409, 'already connected');

    // Can use reads with the role itself: without GRANT the table does not appear (404, does not reveal that it exists).
    const admin = new pg.Client({ connectionString: ADMIN_URL }); root = admin; await admin.connect();
    const rolesOf = async () => (await admin.query<{ rolname: string; rolcanlogin: boolean; rolpassword: string | null }>(
      `SELECT r.rolname, r.rolcanlogin, a.rolpassword FROM pg_roles r JOIN pg_authid a ON a.oid = r.oid WHERE starts_with(r.rolname, $1)`, [`${project.connection.database}_u_`])).rows;
    assert.deepEqual(await rolesOf(), [], 'no person role before first reading');
    r = await get('public/pedidos', 'bob');
    assert.equal(r.statusCode, 404, r.body); assert.equal(r.json().message, 'Table not found.');
    const [bobRow, ...others] = await rolesOf();
    assert.equal(others.length, 0); assert.ok(bobRow);
    const bobRole = bobRow.rolname;
    assert.equal(bobRow.rolcanlogin, false, 'created without LOGIN'); assert.equal(bobRow.rolpassword, null, 'and no password');
    // A refused reading (404) undoes the transaction of the request, so the registration only happens at the first reading that works; the role itself gets (created
    // outside the transaction) and the exclusion of the project scans the project roles that the registration does not know.
    // The owner enters the role only by SET ROLE (without inheriting); the role of the person does not gain anything from the owner.
    const ownerName = `${project.connection.database}_owner`;
    const links = async (roleId: string, member: string) => (await admin.query<{ set_option: boolean; inherit_option: boolean }>(
      'SELECT set_option, inherit_option FROM pg_auth_members WHERE roleid = $1::regrole AND member = $2::regrole', [roleId, member])).rows;
    assert.deepEqual(await links(`"${bobRole}"`, `"${ownerName}"`), [{ set_option: true, inherit_option: false }]);
    assert.deepEqual(await links(`"${ownerName}"`, `"${bobRole}"`), [], 'the person does not turn the owner');
    assert.equal((await get('public/pedidos', 'bob')).statusCode, 404, 'Repeating doesn\'t change anything');
    assert.equal((await rolesOf()).length, 1);
    await sql(`GRANT SELECT ON pedidos TO "${bobRole}"`);
    r = await get('public/pedidos?order=id.asc&limit=2', 'bob');
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().map((x: { id: string }) => x.id), ['1', '2'], 'Can use reads what you received by GRANT');
    const projectRow = await w.app.withTenant(A, async s => (await s.query<{ identity_roles: { role: string }[] }>('SELECT identity_roles FROM dados.lakebase_projects WHERE project_id=$1', [project.id])).rows[0]);
    assert.deepEqual(projectRow?.identity_roles.map(x => x.role), [bobRole], 'registered as Connect');
    assert.equal((await get('public/vitima', 'bob')).statusCode, 404, 'what did not receive continues 404');
    assert.equal((await get('pg_catalog/pg_class', 'bob')).statusCode, 404);
    // RLS: Politics uses current_user, which in reading is the role of the person; the owner (Can manage) sees everything.
    await sql(`CREATE TABLE seg (id int, dono text, v text); ALTER TABLE seg ENABLE ROW LEVEL SECURITY; CREATE POLICY so_meu ON seg FOR SELECT USING (dono = current_user);
      INSERT INTO seg VALUES (1,'${bobRole}','a'),(2,'${bobRole}','b'),(3,'outro','c'); GRANT SELECT ON seg TO "${bobRole}"`);
    assert.deepEqual((await get('public/seg?order=id.asc&select=id', 'bob')).json(), [{ id: '1' }, { id: '2' }], 'Can use only see the lines of politics');
    assert.deepEqual((await get('public/seg?order=id.asc&select=id')).json(), [{ id: '1' }, { id: '2' }, { id: '3' }], 'Can manage age como o dono');
    // GRANT column: column without privilege = 403 valueless; without select, only the columns granted.
    await sql(`CREATE TABLE cols (id int, publico text, segredo text); INSERT INTO cols VALUES (1,'p1','SEGREDO-X'); GRANT SELECT (id, publico) ON cols TO "${bobRole}"`);
    assert.deepEqual((await get('public/cols', 'bob')).json(), [{ id: '1', publico: 'p1' }]);
    for (const q of ['select=segredo', 'select=id,segredo', 'segredo=eq.SEGREDO-X', 'order=segredo.asc']) {
      const out = await get(`public/cols?${q}`, 'bob');
      assert.equal(out.statusCode, 403, `${q}: ${out.body}`); assert.ok(!out.body.includes('SEGREDO-X'), 'no leaking value');
    }
    assert.equal((await get('public/cols?select=fantasma', 'bob')).statusCode, 400);
    assert.deepEqual((await get('public/cols?select=segredo')).json(), [{ segredo: 'SEGREDO-X' }], 'the owner reads everything');
    // Connect after reading: gives LOGIN and password to the same role; the following readings continue; the password did not change because of reading.
    assert.equal((await rolesOf())[0]?.rolpassword, null);
    r = await w.call('POST', `${base}/credentials`, { role: 'oauth' }, 'bob', { 'if-match': `"${await revision()}"`, 'idempotency-key': 'api-cred-bob' });
    assert.equal(r.statusCode, 200, r.body);
    const token = r.json() as { username: string; password: string; host: string; port: number; database: string };
    assert.equal(token.username, bobRole);
    const [after] = await rolesOf();
    assert.equal(after?.rolcanlogin, true); assert.ok(after?.rolpassword);
    for (let k = 0; k < 2; k++) assert.equal((await get('public/pedidos?select=id', 'bob')).statusCode, 200);
    assert.equal((await rolesOf())[0]?.rolpassword, after?.rolpassword, 'read does not change token password');
    const psql = new pg.Client({ host: token.host, port: token.port, database: token.database, user: token.username, password: token.password, connectionTimeoutMillis: 5_000 });
    await psql.connect();
    try { assert.deepEqual((await psql.query('SELECT count(*)::int AS n FROM pedidos')).rows, [{ n: 5 }], 'the psql token continues to be worth'); } finally { await psql.end(); }
    assert.deepEqual(await links(`"${ownerName}"`, `"${bobRole}"`), [], 'Can use follows off the paper owner');
    // Reading with Can manage. Text values, explicit null, Content-Range.
    r = await get('public/pedidos?order=id.asc&limit=2');
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), [{ id: '1', nome: 'Ana', total: '10.5', ativo: 'true' }, { id: '2', nome: 'Bruno', total: null, ativo: 'false' }]);
    assert.equal(r.headers['content-range'], '0-1/*'); assert.equal(r.headers['cache-control'], 'no-store');
    r = await get('public/pedidos?order=id.asc&limit=2&offset=4');
    assert.deepEqual(r.json().map((x: { id: string }) => x.id), ['5']); assert.equal(r.headers['content-range'], '4-4/5');
    assert.deepEqual((await get('public/pedidos?order=total.desc.nullslast&select=id,total&limit=3')).json(), [{ id: '4', total: '20' }, { id: '1', total: '10.5' }, { id: '3', total: '7' }]);
    const ids = async (query: string) => { const out = await get(`public/pedidos?order=id.asc&select=id&${query}`); assert.equal(out.statusCode, 200, out.body); return out.json().map((x: { id: string }) => x.id); };
    assert.deepEqual(await ids('id=eq.3'), ['3']);
    assert.deepEqual(await ids('id=neq.3&id=lt.5'), ['1', '2', '4']);
    assert.deepEqual(await ids('id=gte.2&id=lte.3'), ['2', '3']);
    assert.deepEqual(await ids(`id=${enc('in.(1,4,99)')}`), ['1', '4']);
    assert.deepEqual(await ids(`nome=${enc('in.("Ana","Dani, o")')}`), ['1']);
    assert.deepEqual(await ids('total=is.null'), ['2']);
    assert.deepEqual(await ids('ativo=is.true'), ['1', '4', '5']);
    assert.deepEqual(await ids('ativo=is.false'), ['2']);
    assert.deepEqual(await ids('nome=like.Ana*'), ['1']);
    assert.deepEqual(await ids('nome=ilike.ana*'), ['1', '5']);
    assert.deepEqual(await ids('id=in.()'), []);
    assert.equal((await get('public/pedidos?limit=1000')).statusCode, 200);
    r = await get('public/pedidos?order=id.asc&offset=50');
    assert.deepEqual(r.json(), []); assert.equal(r.headers['content-range'], '*/*', 'offset beyond the end');
    // Byte Teto: 200 cells of 100 thousand characters pass from 8 MiB; the page comes out smaller and the total is open.
    await sql("CREATE TABLE grande AS SELECT g AS id, repeat('x', 100000) AS t FROM generate_series(1, 200) g");
    r = await get('public/grande?order=id.asc&limit=200');
    assert.equal(r.statusCode, 200);
    const pagina = r.json().length;
    assert.ok(pagina > 0 && pagina < 200, `${pagina} line page`);
    assert.equal(r.headers['content-range'], `0-${pagina - 1}/*`);
    for (const bad of ['limit=1001', 'limit=0', 'limit=abc', 'offset=-1', 'id=foo.1', 'id=1', 'ativo=is.maybe', 'id=in.1,2', 'order=id.sideways', 'select=']) {
      const out = await get(`public/pedidos?${bad}`);
      assert.ok([400, 422].includes(out.statusCode), `${bad}: ${out.statusCode} ${out.body}`);
    }
    assert.equal((await get('public/pedidos?id=eq.abc')).statusCode, 422, 'invalid type comes from Postgres');

    // Views and names with quotation marks; unknown column = 400; unknown table and system catalog = 404.
    assert.deepEqual((await get('public/pedidos_ativos?order=id.asc&limit=1')).json(), [{ id: '1', nome: 'Ana' }]);
    assert.deepEqual((await get(`extra/${enc('t 1')}`)).json(), [{ 'a"b': 'ok' }]);
    assert.equal((await get('public/pedidos?select=fantasma')).statusCode, 400);
    assert.equal((await get('public/pedidos?order=fantasma.asc')).statusCode, 400);
    assert.equal((await get('public/pedidos?fantasma=eq.1')).statusCode, 400);
    assert.equal((await get('public/nao_existe')).statusCode, 404);
    assert.equal((await get('pg_catalog/pg_class')).statusCode, 404);
    assert.equal((await get('information_schema/tables')).statusCode, 404);
    assert.equal((await get('pg_toast/pg_toast_1')).statusCode, 404);

    // Injection: name of column, table and hostile filter value never saw SQL.
    assert.equal((await get(`public/pedidos?select=${enc('id"; DROP TABLE vitima; --')}`)).statusCode, 400);
    assert.equal((await get(`public/pedidos?order=${enc('id; DROP TABLE vitima')}.asc`)).statusCode, 400);
    assert.equal((await get(`public/pedidos?${enc('id = id OR true; --')}=eq.1`)).statusCode, 400);
    assert.equal((await get(`public/${enc('pedidos; DROP TABLE vitima')}`)).statusCode, 404);
    r = await get(`public/pedidos?nome=eq.${enc("x' OR '1'='1'; DROP TABLE vitima; --")}`);
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json(), [], 'literal text, not condition');
    r = await get(`public/pedidos?nome=${enc("in.(\"a\",\"b') OR ('1'='1\")")}`);
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json(), []);
    await sql("DO $$ BEGIN IF to_regclass('public.vitima') IS NULL THEN RAISE EXCEPTION 'vitima sumiu'; END IF; END $$");

    // Data API does not write (no DELETE).
    assert.equal((await w.call('DELETE', `${base}/data-api/public/pedidos?id=eq.1`, undefined, 'ana')).statusCode, 404);

    // Suspended computer: 409. Off: Can use = 403; then read back to 409.
    r = await w.call('POST', `${base}/suspend`, {}, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': 'api-suspend' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await get('public/pedidos')).statusCode, 409);
    r = await w.call('POST', `${base}/start`, {}, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': 'api-start' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await toggle('disable', 'bob')).statusCode, 403);
    r = await toggle('disable');
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().dataApiEnabled, false);
    assert.equal((await get('public/pedidos')).statusCode, 409);

    // Bob passes the Can manage after being read as Can use: Connect does not bump into the circular association and reading starts to see everything.
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-lakebase-manage', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['write'] }));
    r = await w.call('POST', `${base}/credentials`, { role: 'oauth' }, 'bob', { 'if-match': `"${await revision()}"`, 'idempotency-key': 'api-cred-bob-2' });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(await links(`"${ownerName}"`, `"${bobRole}"`), [{ set_option: true, inherit_option: true }], 'now member of the owner');
    assert.deepEqual(await links(`"${bobRole}"`, `"${ownerName}"`), [], 'And the owner is no longer a member of it.');
    await toggle('enable');
    // First reading in parallel: two new people (Can use) and the same person twice do not run over each other in the catalogue (without 500).
    await w.app.withTenant(A, async s => {
      for (const subjectId of ['carla', 'dani']) {
        await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId, subjectKind: 'human', groups: [] });
        await publishPolicy(s, adminContext(A, WS), { policyId: `${subjectId}-lakebase-use`, workspaceId: WS, subject: { kind: 'human', id: subjectId }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['read', 'execute'] });
      }
    });
    await sql('GRANT SELECT ON pedidos TO PUBLIC');
    const parallel = await Promise.all(['carla', 'dani', 'carla', 'dani'].map(who => get('public/pedidos?select=id', who)));
    assert.deepEqual(parallel.map(x => x.statusCode), [200, 200, 200, 200], parallel.map(x => x.body).join(' | '));
    assert.equal((await rolesOf()).length, 3, 'bob, carla and dani; one paper per person');
    await sql('REVOKE SELECT ON pedidos FROM PUBLIC');
    assert.deepEqual((await get('public/seg?order=id.asc&select=id', 'bob')).json().map((x: { id: string }) => x.id), ['1', '2', '3']);

    // Audit: enable, disable and read appear, without filters or values.
    const found = await w.app.withTenant(A, async s => {
      const ops = (await s.query<{ operation: string }>("SELECT DISTINCT operation FROM fundacao.audit WHERE operation LIKE 'lakebase.data_api.%' ORDER BY 1")).rows.map(x => x.operation);
      let leaks = 0;
      for (const value of ['Bruno', 'DROP TABLE', "OR '1'='1"])
        leaks += (await s.query("SELECT 1 FROM fundacao.audit t WHERE operation LIKE 'lakebase.data_api.%' AND row_to_json(t)::text LIKE '%'||$1||'%'", [value])).rowCount ?? 0;
      return { ops, leaks };
    });
    assert.deepEqual(found, { ops: ['lakebase.data_api.disable', 'lakebase.data_api.enable', 'lakebase.data_api.read'], leaks: 0 });
  } finally {
    await root?.end().catch(() => undefined);
    for (const physical of physicals) await host.drop(physical, []).catch(() => undefined);
    await w.close();
    await host.close();
  }
});
