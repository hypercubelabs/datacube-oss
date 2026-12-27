// DAT-248 / DAT-279 (CMP-05, slice 5): Datacube Database branches against a real Postgres. Branch = copy of project database (TEMPLATE):
// the data from before appears, the one from after does not; written in branch does not touch the production; Can use list but does not create; without access = 404;
// Old If-Match = 409; invalid name, repeated or "production" rejected; 10 limit; credential and SQL/Tables choose branch;
// suspend branch does not affect production; reset returns to parent; delete branch and project removes databases; audit without values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import { lakebaseHost } from '../../src/lakebase/host.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';
type Cred = { host: string; port: number; database: string; username: string; password: string };
async function connect(c: Cred) {
  const client = new pg.Client({ host: c.host, port: c.port, database: c.database, user: c.username, password: c.password, connectionTimeoutMillis: 5_000 });
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

test('Datacube Database: branches per database copy (DAT-248, slice 5)', { skip: !ADMIN_URL }, async () => {
  const url = new URL(ADMIN_URL);
  const host = lakebaseHost({ adminUrl: ADMIN_URL, publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = await host.version();
  assert.ok(serverVersion);
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host };
  const w = await dat100World(extra);
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const physicals: string[] = [];
  const open: pg.Client[] = [];
  try {
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] }));
    let r = await w.call('POST', '/v1/lakebase/projects', { name: 'br-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': 'br-create' });
    assert.equal(r.statusCode, 201, r.body);
    const project = r.json();
    const physical = project.connection.database as string;
    assert.equal(project.branchCount, 1, 'only the production');
    physicals.push(physical);
    const base = `/v1/lakebase/projects/${project.id}`;
    let n = 0;
    const key = (what: string) => `br-${what}-${++n}`;
    const revision = async () => (await w.call('GET', base, undefined, 'ana')).json().revision as number;
    type Branch = { id: string; name: string; isDefault: boolean; parent: string | null; database: string; revision: number; compute: { state: string } };
    const branches = async (user = 'ana') => (await w.call('GET', `${base}/branches`, undefined, user)).json().items as Branch[];
    const branchOf = async (name: string) => (await branches()).find(b => b.name === name)!;
    const create = async (name: string, user = 'ana', rev?: number) =>
      w.call('POST', `${base}/branches`, { name }, user, { 'if-match': `"${rev ?? await revision()}"`, 'idempotency-key': key('create') });
    const act = async (branch: Branch, action: 'reset' | 'start' | 'suspend', rev?: number, user = 'ana') =>
      w.call('POST', `${base}/branches/${branch.id}/${action}`, {}, user, { 'if-match': `"${rev ?? branch.revision}"`, 'idempotency-key': key(action) });
    const del = async (branch: Branch, rev?: number, user = 'ana') =>
      w.call('DELETE', `${base}/branches/${branch.id}`, undefined, user, { 'if-match': `"${rev ?? branch.revision}"` });
    const sql = async (text: string, branch?: string, user = 'ana') =>
      w.call('POST', `${base}/statements`, branch === undefined ? { sql: text } : { sql: text, branch }, user, { 'if-match': `"${await revision()}"`, 'idempotency-key': key('sql') });
    const rows = async (text: string, branch?: string) => {
      const out = await sql(text, branch);
      assert.equal(out.statusCode, 200, out.body);
      return out.json().results[0].rows as (string | null)[][];
    };
    const credential = async (role: 'oauth' | 'password', branch?: string, user = 'ana') =>
      w.call('POST', `${base}/credentials`, branch === undefined ? { role } : { role, branch }, user, { 'if-match': `"${await revision()}"`, 'idempotency-key': key('cred') });
    const databases = async (prefix: string) => (await admin.query<{ datname: string }>('SELECT datname FROM pg_database WHERE starts_with(datname, $1) ORDER BY 1', [prefix])).rows.map(x => x.datname);

    // Given before creation; Ana's token in production before branch exists.
    await sql('CREATE TABLE pedidos (id int PRIMARY KEY, nome text); INSERT INTO pedidos VALUES (1, \'antes\')');
    r = await credential('oauth');
    assert.equal(r.statusCode, 200, r.body);
    const anaEarly = r.json() as Cred;

    // No access = 404 (list and creation).
    assert.equal((await w.call('GET', `${base}/branches`, undefined, 'bob')).statusCode, 404);
    assert.equal((await create('dev', 'bob')).statusCode, 404);

    // Just the production at first.
    let list = await branches();
    assert.deepEqual(list.map(b => [b.name, b.isDefault, b.parent, b.database]), [['production', true, null, physical]]);

    // Can use list but does not create or move (403).
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-lakebase-use', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['read', 'execute'] }));
    assert.equal((await w.call('GET', `${base}/branches`, undefined, 'bob')).statusCode, 200);
    assert.equal((await create('dev', 'bob')).statusCode, 403, 'Can use does not create');

    // Create: 201, project revision goes up, database name in the default.
    const before = await revision();
    r = await create('dev');
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().name, 'dev'); assert.equal(r.json().parent, 'production'); assert.equal(r.json().isDefault, false);
    assert.match(r.json().database, new RegExp(`^${physical}_b_[0-9a-f]{12}$`));
    assert.equal(await revision(), before + 1, 'the project review rises');
    assert.equal((await w.call('GET', base, undefined, 'ana')).json().branchCount, 2, 'production mais dev');
    const dev = await branchOf('dev');
    assert.deepEqual((await databases(`${physical}_b_`)), [dev.database]);

    // Validations: Old If-Match, invalid, repeated and reserved name.
    assert.equal((await create('outro', 'ana', before)).statusCode, 409, 'If-Match velho');
    for (const bad of ['Dev', 'a b', '', 'a_b', 'x'.repeat(64)]) assert.equal((await create(bad)).statusCode, 400, `name ${JSON.stringify(bad)}`);
    assert.equal((await create('dev')).statusCode, 409, 'repetido');
    assert.equal((await create('production')).statusCode, 409, 'reservado');

    // Before data appears in branch; after that does not. Writing in branch does not affect production.
    await rows("INSERT INTO pedidos VALUES (2, 'depois-no-production')");
    assert.deepEqual(await rows('SELECT id FROM pedidos ORDER BY id', 'dev'), [['1']]);
    assert.deepEqual(await rows('SELECT id FROM pedidos ORDER BY id', 'production'), [['1'], ['2']]);
    assert.deepEqual(await rows('SELECT id FROM pedidos ORDER BY id'), [['1'], ['2']]);
    await rows("INSERT INTO pedidos VALUES (3, 'so-no-dev'); CREATE TABLE so_no_dev (a int)", 'dev');
    assert.deepEqual(await rows('SELECT id FROM pedidos ORDER BY id'), [['1'], ['2']], 'production intacto');
    assert.deepEqual(await rows('SELECT id FROM pedidos ORDER BY id', 'dev'), [['1'], ['3']]);
    assert.equal((await sql('SELECT 1', 'fantasma')).statusCode, 404, 'branch inexistente');
    assert.equal((await sql('SELECT 1', 'Dev')).statusCode, 400, 'invalid name on body');
    assert.equal((await sql('SELECT 1', 'dev', 'bob')).statusCode, 403, 'Can use does not run SQL');

    // Tables with branch.
    const tables = async (query: string, user = 'ana') => w.call('GET', `${base}/tables${query}`, undefined, user);
    r = await tables('?branch=dev');
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().items.map((x: { name: string }) => x.name), ['pedidos', 'so_no_dev']);
    assert.equal(r.json().database, dev.database);
    assert.deepEqual((await tables('')).json().items.map((x: { name: string }) => x.name), ['pedidos']);
    assert.deepEqual((await tables('?branch=production')).json().items.map((x: { name: string }) => x.name), ['pedidos']);
    assert.equal((await tables('?branch=fantasma')).statusCode, 404);

    // Branch credentials: the previous Ana token (issued before branch) already enters the branch database as owner.
    let client = await connect({ ...anaEarly, database: dev.database });
    open.push(client);
    assert.deepEqual((await client.query('SELECT session_user AS s, current_user AS u')).rows[0], { s: anaEarly.username, u: `${physical}_owner` });
    await client.end();
    r = await credential('oauth', 'dev');
    assert.equal(r.statusCode, 200, r.body);
    const anaDev = r.json() as Cred;
    assert.equal(anaDev.database, dev.database);
    client = await connect(anaDev);
    open.push(client);
    assert.equal((await client.query('SELECT current_user AS u')).rows[0].u, `${physical}_owner`);
    assert.deepEqual((await client.query('SELECT id FROM pedidos ORDER BY id')).rows, [{ id: 1 }, { id: 3 }]);
    await client.query('CREATE TABLE criada_pela_ana (a int)');
    assert.equal((await client.query("SELECT to_regclass('public.criada_pela_ana') IS NOT NULL AS ok")).rows[0].ok, true);
    assert.equal((await client.query("SELECT tableowner FROM pg_tables WHERE tablename='criada_pela_ana'")).rows[0].tableowner, `${physical}_owner`, 'Owner is the paper owner');
    await client.end();
    r = await credential('password', 'dev');
    assert.equal(r.statusCode, 400, 'there is no shared password, nor in branch');
    r = await credential('oauth', 'production');
    assert.equal(r.json().database, physical);
    r = await credential('oauth', 'fantasma');
    assert.equal(r.statusCode, 404);
    // Can use connects to the branch database with the role itself, without being an owner.
    r = await credential('oauth', 'dev', 'bob');
    assert.equal(r.statusCode, 200, r.body);
    client = await connect(r.json());
    open.push(client);
    assert.equal((await client.query('SELECT current_user AS u')).rows[0].u, r.json().username);
    await assert.rejects(client.query('SELECT * FROM pedidos'), (e: { code?: string }) => e.code === '42501');
    await client.end();

    // Suspend branch: 409 on his routes; the production continues responding.
    let dev2 = await branchOf('dev');
    r = await act(dev2, 'suspend', dev2.revision + 9);
    assert.equal(r.statusCode, 409, 'If-Match velho no branch');
    assert.equal((await act(dev2, 'suspend', undefined, 'bob')).statusCode, 403);
    r = await act(dev2, 'suspend');
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().compute.state, 'SUSPENDED');
    assert.equal((await admin.query('SELECT datallowconn FROM pg_database WHERE datname=$1', [dev.database])).rows[0].datallowconn, false);
    assert.equal((await sql('SELECT 1', 'dev')).statusCode, 409);
    assert.equal((await tables('?branch=dev')).statusCode, 409);
    assert.equal((await sql('SELECT 1')).statusCode, 200, 'production responde');
    assert.equal((await tables('')).statusCode, 200);
    assert.equal((await branches()).find(b => b.name === 'production')!.compute.state, 'ACTIVE');
    dev2 = await branchOf('dev');
    assert.equal((await act(dev2, 'suspend')).statusCode, 409, 'already suspended');
    r = await act(dev2, 'start');
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().compute.state, 'ACTIVE');
    assert.equal((await sql('SELECT 1', 'dev')).statusCode, 200);

    // Reset: returns to the current state of the parent (without the 3 and without the branch table); production intact; Can use 403; If-Match old 409.
    dev2 = await branchOf('dev');
    assert.equal((await act(dev2, 'reset', dev2.revision + 9)).statusCode, 409);
    assert.equal((await act(dev2, 'reset', undefined, 'bob')).statusCode, 403);
    r = await act(dev2, 'reset');
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().revision, dev2.revision + 1);
    assert.notEqual(r.json().database, dev2.database, 'reset copies to a new physical name');
    assert.match(r.json().database, new RegExp(`^${physical}_b_[0-9a-f]{12}$`));
    assert.ok(!(await databases(`${physical}_b_`)).includes(dev2.database), 'old database is gone');
    assert.ok((await databases(`${physical}_b_`)).includes(r.json().database), 'the new exists');
    assert.deepEqual(await rows('SELECT id FROM pedidos ORDER BY id', 'dev'), [['1'], ['2']]);
    assert.deepEqual((await tables('?branch=dev')).json().items.map((x: { name: string }) => x.name), ['pedidos']);
    assert.deepEqual(await rows('SELECT id FROM pedidos ORDER BY id'), [['1'], ['2']]);
    r = await credential('oauth', 'dev');
    assert.equal(r.statusCode, 200, r.body);
    client = await connect(r.json());
    assert.equal((await client.query('SELECT current_user AS u')).rows[0].u, `${physical}_owner`, 'After reset the owner goes on');
    await client.end();

    // Handmade orphan (copy remaining from a failure): the following create removes it; the branches of the record remain.
    const orphan = `${physical}_b_deadbeef0001`;
    await admin.query(`CREATE DATABASE "${orphan}"`);
    assert.ok((await databases(`${physical}_b_`)).includes(orphan));
    assert.equal((await create('depois-do-orfao')).statusCode, 201);
    assert.ok(!(await databases(`${physical}_b_`)).includes(orphan), 'scan removed orphan');
    assert.equal((await branches()).length, 3, 'production, dev and the new');
    assert.equal((await del(await branchOf('depois-do-orfao'))).statusCode, 204);

    // 10 branches (dev + 9); 11th is 409 with message; the production is not deleted.
    for (let k = 1; k <= 9; k++) assert.equal((await create(`extra-${k}`)).statusCode, 201, `extra-${k}`);
    r = await create('extra-10');
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /limit of 10 branches/);
    list = await branches();
    assert.equal(list.length, 11);
    assert.equal((await del(list[0]!)).statusCode, 409, 'Production does not go out');
    assert.equal((await w.call('DELETE', `${base}/branches/production`, undefined, 'ana', { 'if-match': '"1"' })).statusCode, 409);
    assert.equal((await w.call('DELETE', `${base}/branches/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`, undefined, 'ana', { 'if-match': '"1"' })).statusCode, 404);

    // Delete branch: Can use 403, old If-Match 409, 204 and the database goes away.
    const extra1 = list.find(b => b.name === 'extra-1')!;
    assert.equal((await del(extra1, undefined, 'bob')).statusCode, 403);
    assert.equal((await del(extra1, extra1.revision + 9)).statusCode, 409);
    assert.equal((await del(extra1)).statusCode, 204);
    assert.ok(!(await databases(`${physical}_b_`)).includes(extra1.database));
    assert.equal((await branches()).length, 10);
    assert.equal((await sql('SELECT 1', 'extra-1')).statusCode, 404);

    // Delete project deletes all branch databases.
    const remaining = await databases(`${physical}_b_`);
    assert.equal(remaining.length, 9);
    r = await w.call('DELETE', base, undefined, 'ana', { 'if-match': `"${await revision()}"` });
    assert.equal(r.statusCode, 204, r.body);
    assert.deepEqual(await databases(physical), [], 'project and branch database removed');
    const left = await w.app.withTenant(A, async s => Number((await s.query<{ n: string }>('SELECT count(*) AS n FROM dados.lakebase_branches WHERE project_id=$1', [project.id])).rows[0]!.n));
    assert.equal(left, 0, 'branch register removed together');

    // Audit: Branch operations are listed, without data or credentials.
    const found = await w.app.withTenant(A, async s => {
      const ops = (await s.query<{ operation: string }>("SELECT DISTINCT operation FROM fundacao.audit WHERE operation LIKE 'lakebase.branch.%' ORDER BY 1")).rows.map(x => x.operation);
      let leaks = 0;
      for (const value of ['depois-no-production', 'so-no-dev', anaDev.password])
        leaks += (await s.query("SELECT 1 FROM fundacao.audit t WHERE row_to_json(t)::text LIKE '%'||$1||'%'", [value])).rowCount ?? 0;
      return { ops, leaks };
    });
    assert.deepEqual(found, { ops: ['lakebase.branch.create', 'lakebase.branch.delete', 'lakebase.branch.read', 'lakebase.branch.reset', 'lakebase.branch.start', 'lakebase.branch.suspend'], leaks: 0 });
  } finally {
    for (const client of open) await client.end().catch(() => undefined);
    for (const physical of physicals) await host.drop(physical, []).catch(() => undefined);
    await admin.end().catch(() => undefined);
    await w.close();
    await host.close();
  }
});

test('Datacube Database: branch son of another branch (DAT-248, CMP-05)', { skip: !ADMIN_URL }, async () => {
  const url = new URL(ADMIN_URL);
  const host = lakebaseHost({ adminUrl: ADMIN_URL, publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = await host.version();
  assert.ok(serverVersion);
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host };
  const w = await dat100World(extra);
  const physicals: string[] = [];
  try {
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] }));
    type Branch = { id: string; name: string; parent: string | null; revision: number };
    let n = 0;
    const key = (what: string) => `fi-${what}-${++n}`;
    const makeProject = async (name: string) => {
      const created = await w.call('POST', '/v1/lakebase/projects', { name, pgVersion: serverVersion }, 'ana', { 'idempotency-key': key('project') });
      assert.equal(created.statusCode, 201, created.body);
      physicals.push(created.json().connection.database as string);
      const base = `/v1/lakebase/projects/${created.json().id}`;
      const revision = async () => (await w.call('GET', base, undefined, 'ana')).json().revision as number;
      const branches = async () => (await w.call('GET', `${base}/branches`, undefined, 'ana')).json().items as Branch[];
      const create = async (branch: string, parent?: string) =>
        w.call('POST', `${base}/branches`, parent === undefined ? { name: branch } : { name: branch, parent }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key('create') });
      const find = async (branch: string) => (await branches()).find(b => b.name === branch)!;
      const post = async (branch: string, action: 'reset' | 'suspend' | 'start') => { const b = await find(branch); return w.call('POST', `${base}/branches/${b.id}/${action}`, {}, 'ana', { 'if-match': `"${b.revision}"`, 'idempotency-key': key(action) }); };
      const del = async (branch: string) => { const b = await find(branch); return w.call('DELETE', `${base}/branches/${b.id}`, undefined, 'ana', { 'if-match': `"${b.revision}"` }); };
      const sql = async (text: string, branch?: string) =>
        w.call('POST', `${base}/statements`, branch === undefined ? { sql: text } : { sql: text, branch }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key('sql') });
      const rows = async (text: string, branch?: string) => {
        const out = await sql(text, branch);
        assert.equal(out.statusCode, 200, out.body);
        return out.json().results[0].rows as (string | null)[][];
      };
      return { base, create, find, branches, post, del, sql, rows };
    };
    const p = await makeProject('fi-db');
    await p.sql("CREATE TABLE t (id int PRIMARY KEY, v text); INSERT INTO t VALUES (1, 'prod')");

    // Neto: production -> son -> grandson -> great-grandson, each with the data that existed when born and isolated from others.
    assert.equal((await p.create('filho')).statusCode, 201);
    await p.sql("INSERT INTO t VALUES (2, 'filho')", 'filho');
    let r = await p.create('neto', 'filho');
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().parent, 'filho');
    assert.equal((await p.find('filho')).parent, 'production');
    await p.sql("INSERT INTO t VALUES (3, 'neto')", 'neto');
    assert.equal((await p.create('bisneto', 'neto')).statusCode, 201);
    assert.deepEqual(await p.rows('SELECT v FROM t ORDER BY id', 'neto'), [['prod'], ['filho'], ['neto']]);
    assert.deepEqual(await p.rows('SELECT v FROM t ORDER BY id', 'bisneto'), [['prod'], ['filho'], ['neto']]);
    assert.deepEqual(await p.rows('SELECT v FROM t ORDER BY id', 'filho'), [['prod'], ['filho']], 'the grandson doesn\'t write at his father');
    assert.deepEqual(await p.rows('SELECT v FROM t ORDER BY id'), [['prod']], 'nem no production');

    // Reset of the child brings the data ATUAIS of the parent (which is not the production).
    await p.sql("INSERT INTO t VALUES (4, 'novo-no-filho')", 'filho');
    await p.sql("INSERT INTO t VALUES (5, 'so-no-production')");
    r = await p.post('neto', 'reset');
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().parent, 'filho');
    assert.deepEqual(await p.rows('SELECT v FROM t ORDER BY id', 'neto'), [['prod'], ['filho'], ['novo-no-filho']], 'It comes from the son, without the data of the production');

    // Parent with suspended compute: 409 of course, in create and reset; when reactivate it works again.
    assert.equal((await p.post('filho', 'suspend')).statusCode, 200);
    r = await p.create('de-pai-suspenso', 'filho');
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /parent branch "filho" is suspended/);
    r = await p.post('neto', 'reset');
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /"filho" is suspended/);
    assert.equal((await p.post('filho', 'start')).statusCode, 200);

    // Parent nonexistent = 404; parent of another project does not apply; parent name outside the format = 400.
    r = await p.create('orfao', 'nao-existe');
    assert.equal(r.statusCode, 404, r.body);
    const other = await makeProject('fi-outro');
    assert.equal((await other.create('alheio')).statusCode, 201);
    assert.equal((await p.create('de-outro-projeto', 'alheio')).statusCode, 404, 'father of another project is not accepted');
    assert.equal((await p.create('maiuscula', 'Filho')).statusCode, 400);

    // Erasing parent with child = 409; from bottom to top works.
    r = await p.del('filho');
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /Delete its child branches first\./);
    assert.equal((await p.del('neto')).statusCode, 409, 'the grandson still has the great-grandson');
    assert.equal((await p.del('bisneto')).statusCode, 204);
    assert.equal((await p.del('neto')).statusCode, 204);
    assert.equal((await p.del('filho')).statusCode, 204);
    assert.deepEqual((await p.branches()).map(b => b.name), ['production']);

    // Limit of 10 in total, counting children of children.
    assert.equal((await p.create('b-1')).statusCode, 201);
    for (let k = 2; k <= 10; k++) assert.equal((await p.create(`b-${k}`, `b-${k - 1}`)).statusCode, 201, `b-${k}`);
    r = await p.create('b-11', 'b-10');
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /limit of 10 branches/);
    assert.equal((await p.branches()).length, 11);
  } finally {
    for (const physical of physicals) await host.drop(physical, []).catch(() => undefined);
    await w.close();
    await host.close();
  }
});
