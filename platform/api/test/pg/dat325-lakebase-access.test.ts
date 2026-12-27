// DAT-320 and DAT-325 (CMP-05): Individual access to the Datacube Database against a real Postgres. There is no shared password: the owner role does not
// have LOGIN, and the API internal role only opens at the moment of connecting. Who loses access outside the permissions screen (leave a group, cease to be admin,
// exits workspace) loses the role in Postgres and the session opened in the next scan; those who maintain access by another rule continue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { grantMembership, revokeMembership } from '@datacube/identity';
import { createJobScanner } from '@datacube/jobs';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import { apiRole, identityRole, lakebaseHost, ownerRole } from '../../src/lakebase/host.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';

test('Datacube Database: no shared password and access cut off from permission screen', { skip: !ADMIN_URL }, async t => {
  const url = new URL(ADMIN_URL);
  // As in the installation: the administrative role is not superuser.
  const operator = `dc_lb_access_${randomBytes(6).toString('hex')}`, operatorPassword = randomBytes(12).toString('hex');
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`CREATE ROLE "${operator}" LOGIN NOSUPERUSER CREATEDB CREATEROLE PASSWORD '${operatorPassword}'`);
  await root.query(`GRANT pg_signal_backend TO "${operator}"`);
  const operatorUrl = new URL(ADMIN_URL); operatorUrl.username = operator; operatorUrl.password = operatorPassword;
  const host = lakebaseHost({ adminUrl: operatorUrl.toString(), publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = (await host.version())!;
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host };
  const w = await dat100World(extra);
  const scanner = createJobScanner({ connectionString: w.db.systemUrl });
  const clients = new Set<pg.Client>(); let physical = '', n = 0;
  const login = async (user: string, password: string) => {
    const c = new pg.Client({ host: url.hostname, port: Number(url.port || 5432), database: physical, user, password, connectionTimeoutMillis: 5_000 });
    c.on('error', () => undefined); clients.add(c); await c.connect(); return c;
  };
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'erro');
  // Without LOGIN, password or no password: Postgres answers one of these two.
  const REFUSED = /^28(000|P01)$/;
  const dead = async (c: pg.Client) => {
    for (let k = 0; k < 40; k++) { try { await c.query('SELECT 1'); } catch { return true; } await new Promise(res => setTimeout(res, 100)); }
    return false;
  };
  const member = (subjectId: string, groups: string[]) => w.app.withTenant(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId, subjectKind: 'human', groups }));
  const allow = (policyId: string, subject: { kind: 'human' | 'group'; id: string }, projectId: string, operations: string[]) =>
    w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId, workspaceId: WS, subject, resource: { kind: 'lakebase_project', id: projectId }, operations }));
  const sweep = () => w.app.withTenant(A, s => w.schedulables.find(x => x.kind === 'lakebase-access')!.tick(s, { requestId: 'access-test' }));
  try {
    await w.db.admin.query("INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by) VALUES ($1,$2,'gestores','Gestores','admin') ON CONFLICT DO NOTHING", [A, WS]);
    await member('carla', ['gestores']); await member('dora', ['gestores']); await member('davi', ['admin']); await member('eva', []);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] }));
    assert.deepEqual(await scanner.lakebaseAccessTenants(), [], 'no project, nothing to sweep');
    let r = await w.call('POST', '/v1/lakebase/projects', { name: 'access-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': 'access-create' });
    assert.equal(r.statusCode, 201, r.body);
    const project = r.json(); physical = project.connection.database;
    const base = `/v1/lakebase/projects/${project.id}`, owner = ownerRole(physical), api = apiRole(physical);
    assert.deepEqual(await scanner.lakebaseAccessTenants(), [A]);
    const sql = async (text: string) => {
      const out = await w.call('POST', `${base}/statements`, { sql: text }, 'ana', { 'if-match': '"1"', 'idempotency-key': `access-sql-${++n}` });
      assert.equal(out.statusCode, 200, out.body); return out.json().results as { rows: string[][] }[];
    };
    const connect = async (who: string) => {
      const out = await w.call('POST', `${base}/credentials`, { role: 'oauth' }, who, { 'if-match': '"1"', 'idempotency-key': `access-cred-${++n}` });
      assert.equal(out.statusCode, 200, out.body);
      const token = out.json() as { username: string; password: string };
      return { ...token, client: await login(token.username, token.password) };
    };
    const state = async (name: string) => (await root.query(`SELECT r.rolcanlogin AS login, r.rolpassword IS NOT NULL AS password,
      EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles o ON o.oid = m.roleid WHERE o.rolname = $2 AND m.member = r.oid) AS manager FROM pg_authid r WHERE r.rolname = $1`, [name, owner])).rows[0];
    const audits = async () => (await w.db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'lakebase.access.reconcile'")).rows[0].n as number;

    await t.test('no one enters as the owner nor as the internal role, nor exchanging the password for SQL Editor', async () => {
      await sql('CREATE TABLE pedidos (id int PRIMARY KEY); INSERT INTO pedidos VALUES (1)');
      assert.deepEqual((await sql('SELECT current_user, session_user')).at(-1)!.rows, [[owner, api]]);
      assert.deepEqual((await sql('RESET ROLE; SELECT current_user')).at(-1)!.rows, [[owner]], 'RESET ROLE returns to the owner');
      assert.deepEqual((await sql("SELECT tableowner FROM pg_tables WHERE tablename = 'pedidos'"))[0]!.rows, [[owner]]);
      await sql(`ALTER ROLE "${owner}" PASSWORD 'copiada-pelo-editor'; SET ROLE NONE; ALTER ROLE "${api}" PASSWORD 'copiada-pelo-editor'`);
      assert.match(await code(login(owner, 'copiada-pelo-editor')), REFUSED);
      assert.match(await code(login(api, 'copiada-pelo-editor')), REFUSED);
      const refused = await w.call('POST', `${base}/statements`, { sql: `ALTER ROLE "${api}" LOGIN` }, 'ana', { 'if-match': '"1"', 'idempotency-key': 'access-sql-login' });
      assert.equal(refused.statusCode, 422, 'the owner does not reopen LOGIN'); assert.match(refused.json().message, /permission denied/i);
      await sql('SELECT 1');
      assert.deepEqual(await state(api), { login: false, password: false, manager: true });
    });
    await t.test('At the same time, no one runs over each other.', async () => {
      const all = await Promise.all(Array.from({ length: 12 }, (_, k) => k % 2 ? host.run(physical, 'SELECT pg_sleep(0.05)') : host.tables(physical)));
      assert.equal(all.length, 12);
    });
    await t.test('The session of the forgotten internal role opened is closed; the one that has just been born, no', async () => {
      await host.asOwner(physical, physical, async recent => {
        await host.enforceAccess(physical, new Map());
        assert.equal((await recent.query('SELECT 1 AS ok')).rows[0].ok, 1);
        const strict = lakebaseHost({ adminUrl: operatorUrl.toString(), publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable', internalSessionMs: 1 });
        try { await strict.enforceAccess(physical, new Map()); } finally { await strict.close(); }
        assert.ok(await dead(recent));
      });
    });
    await t.test('old project: the copied shared password stops opening, and the session opened with it drops', async () => {
      await root.query(`ALTER ROLE "${owner}" LOGIN PASSWORD 'senha-antiga-copiada'`);
      const old = await login(owner, 'senha-antiga-copiada');
      await sweep();
      assert.ok(await dead(old));
      assert.match(await code(login(owner, 'senha-antiga-copiada')), REFUSED);
      assert.deepEqual(await state(owner), { login: false, password: false, manager: false });
    });
    await t.test('quit the group, lose admin and quit workspace cut access and session; another rule keeps it', async () => {
      await allow('gestores-manage', { kind: 'group', id: 'gestores' }, project.id, ['read', 'execute', 'write', 'delete', 'grant']);
      await allow('dora-use', { kind: 'human', id: 'dora' }, project.id, ['read', 'execute']);
      await allow('eva-manage', { kind: 'human', id: 'eva' }, project.id, ['read', 'execute', 'write', 'delete', 'grant']);
      const [ana, carla, dora, davi, eva] = [await connect('ana'), await connect('carla'), await connect('dora'), await connect('davi'), await connect('eva')];
      for (const p of [ana, carla, dora, davi, eva]) assert.equal((await p.client.query('SELECT current_user AS u')).rows[0].u, owner);
      const before = await audits();
      await sweep();
      assert.equal(await audits(), before, 'All right: nothing changes');
      assert.equal((await carla.client.query('SELECT 1 AS ok')).rows[0].ok, 1);

      await member('carla', []); await member('dora', []); await member('davi', []);
      await w.app.withTenant(A, s => revokeMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'eva' }));
      await sweep();
      for (const [who, p] of Object.entries({ carla, davi, eva })) {
        assert.ok(await dead(p.client), `${who}: session adjourned`);
        assert.deepEqual(await state(p.username), { login: false, password: false, manager: false }, who);
        assert.match(await code(login(p.username, p.password)), REFUSED, who);
      }
      assert.ok(await dead(dora.client), 'Dora\'s session was owned by owner');
      assert.deepEqual(await state(dora.username), { login: true, password: true, manager: false }, 'Dora continues with Can use');
      const again = await login(dora.username, dora.password);
      assert.equal((await again.query('SELECT current_user AS u')).rows[0].u, dora.username);
      assert.equal((await ana.client.query('SELECT current_user AS u')).rows[0].u, owner, 'the creator is not touched');
      assert.equal(await audits(), before + 1);
      await sweep();
      assert.equal(await audits(), before + 1, 'Repeating doesn\'t change anything');
      assert.equal((await again.query('SELECT 1 AS ok')).rows[0].ok, 1);

      await member('carla', ['gestores']);
      const back = await connect('carla');
      assert.equal((await back.client.query('SELECT current_user AS u')).rows[0].u, owner, 'back to group returns access');
    });
    await t.test('suspended computer continues in scan; deleted project exits and takes the roles', async () => {
      assert.equal((await w.call('POST', `${base}/suspend`, {}, 'ana', { 'if-match': '"1"', 'idempotency-key': 'access-suspend' })).statusCode, 200);
      assert.deepEqual(await scanner.lakebaseAccessTenants(), [A]);
      assert.equal((await w.call('DELETE', base, undefined, 'ana', { 'if-match': '"2"' })).statusCode, 204);
      assert.deepEqual(await scanner.lakebaseAccessTenants(), []);
      assert.equal((await root.query('SELECT 1 FROM pg_roles WHERE starts_with(rolname, $1)', [physical])).rowCount, 0);
    });
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    if (physical) await host.drop(physical, []).catch(() => undefined);
    await scanner.close(); await w.close(); await host.close();
    await root.query(`DROP ROLE IF EXISTS "${operator}"`).catch(() => undefined);
    await root.end();
  }
});
