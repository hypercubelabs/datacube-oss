// DAT-248 / DAT-279 (CMP-05, share): Settings > Project permissions Datacube Database against a real Postgres. Can use (read +
// run) and Can manage (also write, delete and grant) for main people, groups and services by common permissions service.
// arrives at Postgres in the same operation: whoever lost everything is NOLOGIN, outside the owner, without CONNECT/TEMPORARY and without open session; who was
// demoted comes out of the owner. The App role (managed by the bond) and the owner's role are not played.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import { identityRole, lakebaseHost } from '../../src/lakebase/host.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';

test('Datacube Database: Share the project with Can use and Can manage (DAT-248)', { skip: !ADMIN_URL }, async () => {
  const url = new URL(ADMIN_URL);
  const host = lakebaseHost({ adminUrl: ADMIN_URL, publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = await host.version();
  assert.ok(serverVersion);
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host };
  const w = await dat100World(extra);
  const physicals: string[] = [];
  const clients = new Set<pg.Client>();
  let root: pg.Client | undefined;
  const open = async (config: pg.ClientConfig) => {
    const c = new pg.Client({ ...config, connectionTimeoutMillis: 5_000 });
    c.on('error', () => undefined); clients.add(c); await c.connect(); return c;
  };
  try {
    await w.app.withTenant(A, async s => {
      const ctx = adminContext(A, WS);
      await w.db.admin.query("INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by) VALUES ($1,$2,'analistas','Analistas','admin') ON CONFLICT DO NOTHING", [A, WS]);
      await grantMembership(s, ctx, { workspaceId: WS, subjectId: 'carla', subjectKind: 'human', groups: ['analistas'] });
      await grantMembership(s, ctx, { workspaceId: WS, subjectId: 'svc-1', subjectKind: 'service', groups: [] });
      await publishPolicy(s, ctx, { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] });
    });
    let r = await w.call('POST', '/v1/lakebase/projects', { name: 'shared-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': 'share-create' });
    assert.equal(r.statusCode, 201, r.body);
    const project = r.json();
    const physical = project.connection.database as string;
    physicals.push(physical);
    const base = `/v1/lakebase/projects/${project.id}`, permUrl = `/v1/permissions/lakebase_project/${project.id}`;
    const admin = new pg.Client({ connectionString: ADMIN_URL }); root = admin; await admin.connect();
    let n = 0;
    const revision = async () => (await w.call('GET', base, undefined, 'ana')).json().revision as number;
    const sql = async (text: string) => {
      const out = await w.call('POST', `${base}/statements`, { sql: text }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': `share-sql-${++n}` });
      assert.equal(out.statusCode, 200, out.body);
    };
    const grants = async (who = 'ana') => { const out = await w.call('GET', permUrl, undefined, who); assert.equal(out.statusCode, 200, out.body); return out.json() as { etag: string; grants: { policyId: string; principal: { kind: string; id: string }; level: string | null; editable: boolean }[] }; };
    const share = async (changes: unknown[], who = 'ana') => {
      const current = await grants(who);
      return w.call('PUT', permUrl, { changes }, who, { 'if-match': current.etag, 'idempotency-key': `share-put-${++n}` });
    };
    const direct = async (kind: string, id: string) => (await grants()).grants.find(g => g.principal.kind === kind && g.principal.id === id && g.editable);
    const revoke = async (kind: string, id: string, who = 'ana') => {
      const g = await direct(kind, id); assert.ok(g, `${id} has direct rule`);
      return share([{ principal: { kind, id }, level: null, policyId: g.policyId }], who);
    };
    const connect = async (who: string) => {
      const out = await w.call('POST', `${base}/credentials`, { role: 'oauth' }, who, { 'if-match': `"${await revision()}"`, 'idempotency-key': `share-cred-${++n}` });
      return out;
    };
    const login = async (token: { username: string; password: string; host: string; port: number; database: string }) =>
      open({ host: token.host, port: token.port, database: token.database, user: token.username, password: token.password });
    const ownerName = `${physical}_owner`;
    const roleState = async (name: string) => (await admin.query<{ login: boolean | null; connect: boolean; temp: boolean; member: boolean; sessions: number }>(
      `SELECT (SELECT rolcanlogin FROM pg_roles WHERE rolname = $1) AS login,
              coalesce(has_database_privilege($1, $2, 'CONNECT'), false) AS connect, coalesce(has_database_privilege($1, $2, 'TEMPORARY'), false) AS temp,
              coalesce((SELECT true FROM pg_auth_members WHERE roleid = $3::regrole AND member = $1::regrole), false) AS member,
              (SELECT count(*)::int FROM pg_stat_activity WHERE usename = $1) AS sessions`, [name, physical, `"${ownerName}"`])).rows[0]!;
    const dead = async (c: pg.Client) => {
      for (let k = 0; k < 40; k++) { try { await c.query('SELECT 1'); } catch { return true; } await new Promise(res => setTimeout(res, 100)); }
      return false;
    };
    await sql('CREATE TABLE pedidos (id int PRIMARY KEY, nome text); INSERT INTO pedidos VALUES (1, \'Ana\')');
    const roleOf = (user: string) => identityRole(physical, A, user);

    // The creator appears as fixed Can manage. Who does not have access: 404 in project and permissions. Invalid parent contract: field=parent.
    let list = await grants();
    const creator = list.grants.find(g => g.policyId.startsWith('lakebase-manager-'));
    assert.equal(creator?.level, 'manage'); assert.equal(creator?.editable, false, 'the creator\'s rule is fixed');
    assert.equal((await w.call('GET', base, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', permUrl, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', permUrl, { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'use' }] }, 'bob', { 'if-match': list.etag, 'idempotency-key': 'share-bob-put' })).statusCode, 404);
    r = await w.call('POST', `${base}/branches`, { name: 'dev', parent: 'Pai Inválido!' }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': 'share-parent' });
    assert.equal(r.statusCode, 400, r.body); assert.match(r.body, /"field":"parent"/);
    r = await w.call('PUT', permUrl, { changes: [] }, 'ana', { 'idempotency-key': 'share-no-match' });
    assert.equal(r.statusCode, 400, 'If-Match is mandatory');

    // The role of an App (managed by the bond) and the owner's role is as they are throughout the script.
    const appRole = identityRole(physical, A, 'app-0f6d2d1c-7c3e-4c53-9d0e-5b61a1f0c001'), appPassword = randomBytes(12).toString('hex');
    await host.issueAppRole(physical, appRole, appPassword);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'app-lakebase-use', workspaceId: WS, subject: { kind: 'service', id: 'app-0f6d2d1c-7c3e-4c53-9d0e-5b61a1f0c001' }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['read', 'execute'] }));
    const appSession = await open({ host: url.hostname, port: Number(url.port || 5432), database: physical, user: appRole, password: appPassword });
    const appIntact = async () => {
      const state = await roleState(appRole);
      assert.deepEqual({ login: state.login, connect: state.connect }, { login: true, connect: true }, 'App role intact');
      assert.equal((await appSession.query('SELECT 1 AS ok')).rows[0]?.ok, 1, 'Live App session');
      assert.equal((await roleState(ownerName)).login, false, 'Nobody gets in like the owner');
    };

    // Can use for bob: reads and connects, does not connect to Data API (403), does not change permissions (403, reads the list).
    r = await share([{ principal: { kind: 'human', id: 'bob' }, level: 'use' }]);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().grants.find((g: { principal: { id: string } }) => g.principal.id === 'bob').level, 'use');
    const bob = (await w.call('GET', base, undefined, 'bob')).json();
    assert.deepEqual(bob.access, { canUse: true, canManage: false });
    assert.equal((await w.call('POST', `${base}/data-api/enable`, {}, 'bob', { 'if-match': `"${bob.revision}"`, 'idempotency-key': 'share-bob-enable' })).statusCode, 403);
    assert.equal((await w.call('GET', permUrl, undefined, 'bob')).statusCode, 200, 'Can use see list');
    assert.equal((await share([{ principal: { kind: 'human', id: 'bob' }, level: 'manage' }], 'bob')).statusCode, 403, 'Can use not edit');
    assert.equal((await w.call('POST', `${base}/statements`, { sql: 'SELECT 1' }, 'bob', { 'if-match': `"${bob.revision}"`, 'idempotency-key': 'share-bob-sql' })).statusCode, 403);
    r = await connect('bob');
    assert.equal(r.statusCode, 200, r.body);
    const bobRole = roleOf('bob');
    const bobSession = await login(r.json());
    assert.equal((await bobSession.query('SELECT current_user AS u')).rows[0]?.u, bobRole, 'Can use acts with the paper itself');
    assert.deepEqual(await roleState(bobRole), { login: true, connect: true, temp: true, member: false, sessions: 1 });
    await appIntact();

    // Who has Can use and loses everything: NOLOGIN, without CONNECT/TEMPORARY, session closed, next call 404.
    r = await revoke('human', 'bob');
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(await roleState(bobRole), { login: false, connect: false, temp: false, member: false, sessions: 0 });
    assert.ok(await dead(bobSession), 'the open session was closed');
    assert.equal((await w.call('GET', base, undefined, 'bob')).statusCode, 404);
    assert.equal((await connect('bob')).statusCode, 404);
    await assert.rejects(() => open({ host: url.hostname, port: Number(url.port || 5432), database: physical, user: bobRole, password: 'qualquer' }));
    await appIntact();

    // Can manage: Do everything (SQL, Data API, permissions). Enter the owner. Re-enable the role.
    r = await share([{ principal: { kind: 'human', id: 'bob' }, level: 'manage' }]);
    assert.equal(r.statusCode, 200, r.body);
    r = await connect('bob');
    assert.equal(r.statusCode, 200, r.body);
    const manager = await login(r.json());
    assert.equal((await manager.query('SELECT current_user AS u')).rows[0]?.u, ownerName, 'Can manage age como o dono');
    assert.deepEqual(await roleState(bobRole), { login: true, connect: true, temp: true, member: true, sessions: 1 });
    const mine = (await w.call('GET', base, undefined, 'bob')).json();
    assert.deepEqual(mine.access, { canUse: true, canManage: true });
    assert.equal((await w.call('POST', `${base}/statements`, { sql: 'SELECT count(*) FROM pedidos' }, 'bob', { 'if-match': `"${mine.revision}"`, 'idempotency-key': 'share-bob-sql2' })).statusCode, 200);
    assert.equal((await w.call('POST', `${base}/data-api/enable`, {}, 'bob', { 'if-match': `"${mine.revision}"`, 'idempotency-key': 'share-bob-enable2' })).statusCode, 200);
    assert.equal((await share([{ principal: { kind: 'human', id: 'carla' }, level: 'use' }], 'bob')).statusCode, 200, 'Can manage compartilha');
    r = await revoke('human', 'carla', 'bob');
    assert.equal(r.statusCode, 200, r.body);

    // Regraded: exits the owner and loses the SET role of the databases, but continues to connect as Can use.
    r = await share([{ principal: { kind: 'human', id: 'bob' }, level: 'use' }]);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(await roleState(bobRole), { login: true, connect: true, temp: true, member: false, sessions: 0 });
    assert.ok(await dead(manager), 'the session opened as owner was closed in the delegation');
    const settings = (await admin.query('SELECT 1 FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = $1 AND s.setconfig::text LIKE \'%role=%\'', [bobRole])).rowCount;
    assert.equal(settings, 0, 'without SET roll default in the project databases');
    assert.deepEqual((await w.call('GET', base, undefined, 'bob')).json().access, { canUse: true, canManage: false });
    await appIntact();

    // Main service: list and level; workspace admin sees and edits.
    r = await share([{ principal: { kind: 'service', id: 'svc-1' }, level: 'use' }], 'admin');
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().grants.find((g: { principal: { id: string } }) => g.principal.id === 'svc-1').level, 'use');
    assert.equal((await revoke('service', 'svc-1', 'admin')).statusCode, 200);
    assert.equal((await share([{ principal: { kind: 'human', id: 'fantasma' }, level: 'use' }])).statusCode, 400, 'person that does not exist');

    // Group: gives access to those who are members (carla); take away the group takes away her access in Postgres, without touching bob (direct access).
    r = await share([{ principal: { kind: 'group', id: 'analistas' }, level: 'manage' }]);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual((await w.call('GET', base, undefined, 'carla')).json().access, { canUse: true, canManage: true });
    r = await connect('carla');
    assert.equal(r.statusCode, 200, r.body);
    const carlaRole = roleOf('carla'), carlaSession = await login(r.json());
    assert.deepEqual(await roleState(carlaRole), { login: true, connect: true, temp: true, member: true, sessions: 1 });
    r = await share([{ principal: { kind: 'group', id: 'analistas' }, level: 'use' }]);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await roleState(carlaRole)).member, false, 'downgraded group: carla exits the owner');
    assert.equal((await roleState(carlaRole)).login, true);
    assert.ok(await dead(carlaSession), 'the carla session (opened as owner) was closed in the delegation of the');
    r = await revoke('group', 'analistas');
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(await roleState(carlaRole), { login: false, connect: false, temp: false, member: false, sessions: 0 });
    assert.equal((await w.call('GET', base, undefined, 'carla')).statusCode, 404);
    assert.equal((await roleState(bobRole)).login, true, 'bob follows with direct access');
    assert.equal((await w.call('GET', base, undefined, 'bob')).statusCode, 200);
    await appIntact();
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    await root?.end().catch(() => undefined);
    for (const physical of physicals) await host.drop(physical, []).catch(() => undefined);
    await w.close();
    await host.close();
  }
});
