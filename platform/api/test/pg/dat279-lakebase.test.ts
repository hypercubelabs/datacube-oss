// DAT-279 (CMP-05, SHL-07; E6-25): Datacube Database Postgres from end to end against a real Postgres server (the same as the test server as
// the Datacube Database). Create project (real database and role owner), Connect with one hour token and with the owner password (real login in
// Postgres), SQL Editor, Suspend/Start (the database refuses and accepts connections again), Delete (database and roles disappear from the server).
// Abuse: who does not have access (404/403), other tenant, different version of the server, repeated idempotence key, old revision, password
// and token out of audit, receipt and registration; server not configured (503).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { createJobScanner } from '@datacube/jobs';
import { dat100World, A, B, WS } from './dat100-world.ts';
import { identityRole, lakebaseHost } from '../../src/lakebase/host.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';
type Cred = { host: string; port: number; database: string; username: string; password: string };
async function connect(c: Cred) {
  const client = new pg.Client({ host: c.host, port: c.port, database: c.database, user: c.username, password: c.password, connectionTimeoutMillis: 5_000 });
  client.on('error', () => undefined);
  await client.connect();
  return client;
}
async function refused(c: Cred): Promise<string> {
  try { const client = await connect(c); await client.end(); return 'connected'; } catch (error) { return String((error as { code?: string }).code ?? (error as Error).message); }
}

test('Datacube Database: create, connect, SQL, suspend, initiate, delete and abuse (DAT-279 CMP-05)', { skip: !ADMIN_URL }, async () => {
  const url = new URL(ADMIN_URL);
  const host = lakebaseHost({ adminUrl: ADMIN_URL, publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = await host.version();
  assert.ok(serverVersion, 'test server in supported version');
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host };
  const w = await dat100World(extra);
  const scanner = createJobScanner({ connectionString: w.db.systemUrl });
  const secrets: string[] = [], physicals: string[] = [];
  try {
    const admin = async (q: string, v: unknown[] = []) => {
      const client = new pg.Client({ connectionString: ADMIN_URL }); await client.connect();
      try { return (await client.query(q, v)).rows; } finally { await client.end(); }
    };

    // Empty list with server on; no login 401.
    assert.equal((await w.call('GET', '/v1/lakebase/projects', undefined, null)).statusCode, 401);
    let r = await w.call('GET', '/v1/lakebase/projects');
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { items: [], host: { configured: true, pgVersion: serverVersion, message: null } });

    // Create asks permission to create in workspace (the administrator already has).
    r = await w.call('POST', '/v1/lakebase/projects', { name: 'orders-db' });
    assert.equal(r.statusCode, 403, r.body);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] }));
    assert.equal((await w.call('POST', '/v1/lakebase/projects', { name: 'x', pgVersion: '15' })).statusCode, 400, 'version outside the contract');
    assert.equal((await w.call('POST', '/v1/lakebase/projects', { name: '   ' })).statusCode, 400);
    assert.equal((await w.call('POST', '/v1/lakebase/projects', { name: 'x', region: 'us-east-1' })).statusCode, 400, 'unknown field');
    const other = (['16', '17', '18'] as const).find(v => v !== serverVersion)!;
    r = await w.call('POST', '/v1/lakebase/projects', { name: 'orders-db', pgVersion: other });
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, new RegExp(`Postgres ${serverVersion}`));

    r = await w.call('POST', '/v1/lakebase/projects', { name: 'orders-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': 'lb-create-1' });
    assert.equal(r.statusCode, 201, r.body);
    let project = r.json();
    physicals.push(project.connection.database);
    assert.equal(r.headers.location, `/v1/lakebase/projects/${project.id}`);
    assert.equal(r.headers.etag, '"1"');
    assert.deepEqual([project.name, project.pgVersion, project.state, project.compute.state, project.access, project.roles.length, project.owner.displayName],
      ['orders-db', serverVersion, 'ready', 'ACTIVE', { canUse: true, canManage: true }, 1, 'ana']);
    assert.match(project.connection.database, /^lb_[0-9a-f]{16}$/);
    assert.deepEqual(await admin('SELECT datname FROM pg_database WHERE datname=$1', [project.connection.database]), [{ datname: project.connection.database }], 'actual database on server');
    assert.equal((await w.call('POST', '/v1/lakebase/projects', { name: 'orders-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': 'lb-create-1' })).json().id, project.id, 'replay does not create another');
    r = await w.call('POST', '/v1/lakebase/projects', { name: 'orders-db' });
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /already exists/);
    assert.equal((await w.call('POST', '/v1/lakebase/projects', { name: 'orders-db' }, 'ana', { 'idempotency-key': 'lb-x' }, A, 'ws-2')).statusCode, 403, 'the rule to create is ws-1');

    // Those who do not have access do not see; others who do not see; the administrator of workspace sees.
    assert.deepEqual((await w.call('GET', '/v1/lakebase/projects', undefined, 'bob')).json().items, []);
    assert.equal((await w.call('GET', `/v1/lakebase/projects/${project.id}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', `/v1/lakebase/projects/${project.id}`, undefined, 'ana', {}, B)).statusCode, 404, 'other tenant');
    assert.equal((await w.call('GET', '/v1/lakebase/projects/nao-e-uuid')).statusCode, 404);
    r = await w.call('GET', `/v1/lakebase/projects/${project.id}`, undefined, 'admin');
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().access, { canUse: true, canManage: true });
    const match = () => ({ 'if-match': `"${project.revision}"` });

    // Connect: one hour token of the role of the ana itself (Can manage = member of the role owner) and real login in Postgres.
    assert.equal((await w.call('POST', `/v1/lakebase/projects/${project.id}/credentials`, { role: 'oauth' })).statusCode, 400, 'without If-Match');
    assert.equal((await w.call('POST', `/v1/lakebase/projects/${project.id}/credentials`, { role: 'superuser' }, 'ana', match())).statusCode, 400);
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/credentials`, { role: 'oauth' }, 'ana', { ...match(), 'idempotency-key': 'lb-cred-1' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers['cache-control'], 'no-store');
    const anaToken = r.json() as Cred & { expiresAt: string; role: string };
    secrets.push(anaToken.password);
    assert.equal(anaToken.role, 'oauth'); assert.match(anaToken.username, /^lb_[0-9a-f]{16}_u_[0-9a-f]{12}$/);
    assert.ok(Math.abs(Date.parse(anaToken.expiresAt) - Date.now() - 3600_000) < 60_000, 'worth an hour');
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/credentials`, { role: 'oauth' }, 'ana', { ...match(), 'idempotency-key': 'lb-cred-1' });
    assert.equal(r.statusCode, 409, 'same key does not emit another token'); assert.ok(!r.body.includes(anaToken.password));
    let client = await connect(anaToken);
    // Can manage: enters with the role itself and already acts as the role owner (what to create is of the project).
    assert.deepEqual((await client.query('SELECT session_user AS s, current_user AS u')).rows[0], { s: anaToken.username, u: `${project.connection.database}_owner` });
    await client.query('CREATE TABLE pedidos (id int PRIMARY KEY, total numeric)');
    await client.query("INSERT INTO pedidos VALUES (1, 10.5), (2, 20)");
    await client.end();
    assert.equal(await refused({ ...anaToken, password: 'errada' }), '28P01', 'Wrong password does not enter');
    assert.equal(await refused({ ...anaToken, database: 'lb_0000000000000000' }), '3D000');

    // No shared password (DAT-320): the old order is rejected and the role owner has no password or LOGIN.
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/credentials`, { role: 'password' }, 'ana', match());
    assert.equal(r.statusCode, 400, r.body);
    assert.deepEqual(await admin('SELECT rolcanlogin AS login, rolpassword AS password FROM pg_authid WHERE rolname=$1', [`${project.connection.database}_owner`]), [{ login: false, password: null }]);

    // Can use for the bob: sees and connects with the token itself; does not create table, does not take the owner password, does not suspend or delete.
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-lakebase-use', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['read', 'execute'] }));
    r = await w.call('GET', `/v1/lakebase/projects/${project.id}`, undefined, 'bob');
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().access, { canUse: true, canManage: false });
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/credentials`, { role: 'oauth' }, 'bob', match());
    assert.equal(r.statusCode, 200, r.body);
    const bobToken = r.json() as Cred;
    secrets.push(bobToken.password);
    assert.notEqual(bobToken.username, anaToken.username);
    client = await connect(bobToken);
    await assert.rejects(client.query('SELECT * FROM pedidos'), (e: { code?: string }) => e.code === '42501');
    await assert.rejects(client.query('CREATE TABLE x (a int)'), (e: { code?: string }) => e.code === '42501');
    await client.end();
    for (const [method, path, body] of [['POST', 'suspend', {}], ['POST', 'statements', { sql: 'SELECT 1' }], ['DELETE', '', undefined]] as const)
      assert.equal((await w.call(method, `/v1/lakebase/projects/${project.id}${path ? '/' + path : ''}`, body, 'bob', match())).statusCode, 403, `${method} ${path}`);
    r = await w.call('GET', `/v1/lakebase/projects/${project.id}`);
    assert.deepEqual(r.json().roles.map((x: { kind: string; identity: string | null }) => [x.kind, x.identity]).sort(), [['oauth', 'ana'], ['oauth', 'bob'], ['no_login', null]].sort(), 'project roles');

    const metrics = `/v1/lakebase/projects/${project.id}/metrics`;
    const history = `${metrics}/activity`;
    const tick = () => w.app.withTenant(A, s => w.schedulables.find(item => item.kind === 'lakebase-activity')!.tick(s, { requestId: 'lakebase-test' }));
    assert.deepEqual(await scanner.lakebaseActivityTenants(true), [A]);
    assert.deepEqual(await scanner.lakebaseActivityTenants(false), []);
    assert.deepEqual((await w.call('GET', history)).json(), { window: 'hour', items: [] });
    assert.equal((await w.call('GET', `${history}?window=year`)).statusCode, 400);
    assert.equal((await w.call('GET', history, undefined, 'bob')).statusCode, 403);
    assert.equal((await w.call('GET', history, undefined, 'ana', {}, B)).statusCode, 404);
    assert.equal((await w.call('GET', metrics, undefined, 'bob')).statusCode, 403);
    assert.equal((await w.call('GET', metrics, undefined, 'ana', {}, B)).statusCode, 404);
    const opened: pg.Client[] = [];
    let pending: Promise<unknown> | undefined;
    try {
      const holder = await connect(anaToken); opened.push(holder);
      const active = await connect(anaToken); opened.push(active);
      const idle = await connect(bobToken); opened.push(idle);
      const outside = new pg.Client({ connectionString: ADMIN_URL });
      await outside.connect();
      opened.push(outside);
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock(1179)');
      await idle.query('SELECT 1');
      const pid = (await active.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      pending = active.query('SELECT pg_advisory_lock(1179)');
      void pending.catch(() => undefined);
      let waiting = false;
      for (let n = 0; n < 30 && !waiting; n++) {
        waiting = (await admin("SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock'", [pid])).length === 1;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(waiting, true);
      const observed = await w.call('GET', metrics);
      assert.equal(observed.statusCode, 200, observed.body);
      const { observedAt, ...counts } = observed.json().connectionActivity;
      assert.ok(Number.isFinite(Date.parse(observedAt)));
      assert.deepEqual(counts, { total: 3, active: 1, idle: 1, idleInTransaction: 1, unclassified: 0, databaseLimit: null });
      assert.ok(!observed.body.includes('pg_advisory') && !observed.body.includes(anaToken.username));
      await Promise.all([tick(), tick()]);
      const historical = await w.call('GET', `${history}?window=week`);
      assert.equal(historical.statusCode, 200, historical.body);
      assert.equal(historical.headers['cache-control'], 'no-store');
      assert.equal(historical.json().items.length, 1, 'competing collectors persist only one sample');
      const { observedAt: sampledAt, ...historicalCounts } = historical.json().items[0];
      assert.ok(Number.isFinite(Date.parse(sampledAt)));
      assert.deepEqual(historicalCounts, counts);
      assert.deepEqual(await scanner.lakebaseActivityTenants(true), []);
      assert.equal((await w.app.withTenant(B, s => s.query('SELECT 1 FROM dados.lakebase_activity_samples WHERE project_id = $1', [project.id]))).rowCount, 0);
    } finally {
      await opened[0]?.query('ROLLBACK').catch(() => undefined);
      await pending?.catch(() => undefined);
      await Promise.allSettled(opened.map(session => session.end()));
    }

    // SQL Editor: runs like the role owner; multiple commands; Postgres error returns with his message.
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/statements`, { sql: "SELECT id, total FROM pedidos ORDER BY id; SELECT current_user AS quem" }, 'ana', match());
    assert.equal(r.statusCode, 200, r.body);
    const out = r.json();
    assert.deepEqual(out.results.map((x: { command: string; rows: unknown[] }) => [x.command, x.rows]), [['SELECT', [['1', '10.5'], ['2', '20']]], ['SELECT', [[`${project.connection.database}_owner`]]]]);
    assert.deepEqual(out.results[0].columns, [{ name: 'id', type: 'int4' }, { name: 'total', type: 'numeric' }]);
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/statements`, { sql: 'SELECT * FROM nao_existe' }, 'ana', match());
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /nao_existe/);
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/statements`, { sql: 'ALTER ROLE CURRENT_USER SUPERUSER' }, 'ana', match());
    assert.equal(r.statusCode, 422, 'the role owner does not become superuser');
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/statements`, { sql: 'SELECT g FROM generate_series(1, 5000) g; SELECT repeat(\'x\', 200000) AS grande' }, 'ana', match());
    assert.equal(r.statusCode, 200, r.body);
    const [many, wide] = r.json().results;
    assert.deepEqual([many.rows.length, many.rowCount, many.truncated, many.rows.at(-1)], [1000, 5000, true, ['1000']], 'big result comes out truncated');
    assert.deepEqual([wide.rows[0][0].length, wide.truncated], [100_000, true], 'big cell comes out cut');
    assert.equal((await w.call('POST', `/v1/lakebase/projects/${project.id}/statements`, { sql: 'SELECT 1' }, 'ana', { 'if-match': '"9"' })).statusCode, 409, 'old revision');

    // Suspend: database refuses connections (open ones fall); SQL Editor refuses; Start returns.
    const open = await connect(anaToken);
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/suspend`, {}, 'ana', { ...match(), 'idempotency-key': 'lb-suspend-1' });
    assert.equal(r.statusCode, 200, r.body);
    project = r.json();
    assert.deepEqual([project.compute.state, project.revision, r.headers.etag], ['SUSPENDED', 2, '"2"']);
    await assert.rejects(open.query('SELECT 1')); await open.end().catch(() => undefined);
    assert.equal(await refused(anaToken), '55000', 'bank does not accept connections');
    await w.app.withTenant(A, async s => {
      await s.query("UPDATE dados.lakebase_projects SET next_activity_sample_at = current_timestamp WHERE project_id = $1", [project.id]);
      await s.query(`INSERT INTO dados.lakebase_activity_samples
        (tenant_id, workspace_id, project_id, observed_at, total, active, idle, idle_in_transaction, unclassified)
        VALUES ($1, $2, $3, current_timestamp - interval '169 hours', 0, 0, 0, 0, 0)`, [A, WS, project.id]);
    });
    assert.deepEqual(await scanner.lakebaseActivityTenants(false), [A], 'retention works without collection');
    await tick();
    assert.deepEqual(await scanner.lakebaseActivityTenants(true), [], 'suspended project stays out of the collection');
    assert.equal((await w.call('GET', `${history}?window=week`)).json().items.length, 1, 'suspension preserves only the sample within the retention');
    assert.equal((await w.call('POST', `/v1/lakebase/projects/${project.id}/statements`, { sql: 'SELECT 1' }, 'ana', match())).statusCode, 409);
    assert.equal((await w.call('POST', `/v1/lakebase/projects/${project.id}/suspend`, {}, 'ana', match())).statusCode, 409, 'already suspended');
    r = await w.call('POST', `/v1/lakebase/projects/${project.id}/start`, {}, 'ana', match());
    assert.equal(r.statusCode, 200, r.body);
    project = r.json();
    assert.equal(project.compute.state, 'ACTIVE');
    client = await connect(anaToken); await client.end();

    // No password or token in audit, receipt or registration.
    const leaks = await w.app.withTenant(A, async s => {
      const counts: number[] = [];
      for (const value of secrets) for (const table of ['fundacao.audit', 'fundacao.idempotency', 'dados.lakebase_projects'])
        counts.push((await s.query(`SELECT 1 FROM ${table} t WHERE row_to_json(t)::text LIKE '%'||$1||'%'`, [value])).rowCount ?? 0);
      return counts.reduce((a, b) => a + b, 0);
    });
    assert.equal(leaks, 0);
    const audited = await w.app.withTenant(A, async s => (await s.query<{ operation: string }>("SELECT DISTINCT operation FROM fundacao.audit WHERE operation LIKE 'lakebase.%' ORDER BY 1")).rows.map(x => x.operation));
    for (const op of ['lakebase.compute.start', 'lakebase.compute.suspend', 'lakebase.credential.issue', 'lakebase.project.create', 'lakebase.sql.execute']) assert.ok(audited.includes(op), op);

    // Delete: Right revision; database and roles disappear from the server; project goes missing from the API.
    assert.equal((await w.call('DELETE', `/v1/lakebase/projects/${project.id}`, undefined, 'ana', { 'if-match': '"1"' })).statusCode, 409);
    r = await w.call('DELETE', `/v1/lakebase/projects/${project.id}`, undefined, 'ana', match());
    assert.equal(r.statusCode, 204, r.body);
    assert.deepEqual(await admin('SELECT datname FROM pg_database WHERE datname=$1', [project.connection.database]), []);
    assert.deepEqual(await admin("SELECT rolname FROM pg_roles WHERE rolname LIKE $1", [`${project.connection.database}%`]), []);
    assert.equal((await w.call('GET', `/v1/lakebase/projects/${project.id}`)).statusCode, 404);
    assert.equal((await w.call('GET', history)).statusCode, 404);
    assert.equal((await w.app.withTenant(A, s => s.query('SELECT 1 FROM dados.lakebase_activity_samples WHERE project_id = $1', [project.id]))).rowCount, 0);
    assert.deepEqual((await w.call('GET', '/v1/lakebase/projects')).json().items, []);
    assert.match(await refused(anaToken), /^(28P01|3D000)$/, 'roles deleted with project');
  } finally {
    await scanner.close();
    for (const physical of physicals) await host.drop(physical, []).catch(() => undefined);
    await w.close();
    await host.close();
  }
});

test('Datacube Database without server configured: the list says why and actions respond 503 (DAT-279)', { skip: !ADMIN_URL }, async () => {
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: null };
  const w = await dat100World(extra);
  try {
    let r = await w.call('GET', '/v1/lakebase/projects');
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().host.configured, false); assert.match(r.json().host.message, /DATACUBE_LAKEBASE_ADMIN_URL/);
    r = await w.call('POST', '/v1/lakebase/projects', { name: 'orders-db' }, 'admin');
    assert.equal(r.statusCode, 503, r.body); assert.match(r.json().message, /not configured/);
  } finally { await w.close(); }
});

test('Datacube Managed Database ranks sessions with a function restricted to the project database', { skip: !ADMIN_URL }, async () => {
  const suffix = randomBytes(8).toString('hex');
  const adminDb = 'dc_lb_activity_' + suffix, role = 'dc_lb_operator_' + suffix, project = 'lb_' + suffix;
  const foreign = 'lb_' + randomBytes(8).toString('hex');
  const roleSecret = randomBytes(16).toString('hex'), projectSecret = randomBytes(16).toString('hex');
  const root = new pg.Client({ connectionString: ADMIN_URL });
  await root.connect();
  const setupUrl = new URL(ADMIN_URL); setupUrl.pathname = '/' + adminDb;
  const adminUrl = new URL(setupUrl); adminUrl.username = role; adminUrl.password = roleSecret;
  const config = { adminUrl: adminUrl.toString(), publicHost: adminUrl.hostname, publicPort: Number(adminUrl.port || 5432), sslmode: 'disable' as const };
  const host = lakebaseHost(config);
  let observer: pg.Client | undefined;
  const routine = 'datacube_lakebase_observability.connection_activity';
  try {
    await root.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER CREATEDB CREATEROLE PASSWORD '${roleSecret}'`);
    await root.query(`CREATE DATABASE "${adminDb}"`);
    await root.query(`CREATE DATABASE "${foreign}"`);
    await host.provision(project, suffix);
    const person = identityRole(project, A, 'ana');
    await host.issueToken(project, person, '', true, projectSecret, new Date(Date.now() + 600_000));
    const projectUrl = new URL(adminUrl); projectUrl.pathname = '/' + project; projectUrl.username = person; projectUrl.password = projectSecret;
    observer = new pg.Client({ connectionString: projectUrl.toString() });
    await observer.connect();
    const pid = (await observer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const external = await host.metrics(project);
    assert.equal(external.database, project);
    assert.equal(external.connectionActivity, undefined, 'without visibility of the type, the count does not turn zero');

    const bootstrap = readFileSync(new URL('../../../../distribution/compose/config/lakebase-tool.sh', import.meta.url), 'utf8');
    const sql = /-- BEGIN LAKEBASE CONNECTION ACTIVITY\s+([\s\S]+?)-- END LAKEBASE CONNECTION ACTIVITY/.exec(bootstrap)?.[1];
    assert.ok(sql, 'actual bootstrap routine available');
    const setup = new pg.Client({ connectionString: setupUrl.toString() });
    await setup.connect();
    try { await setup.query(sql.replace(/\bdatacube_lakebase\b/g, role)); }
    finally { await setup.end(); }

    const operator = new pg.Client({ connectionString: adminUrl.toString() });
    await operator.connect();
    try {
      assert.deepEqual((await operator.query("SELECT pg_has_role(current_user,'pg_read_all_stats','USAGE') AS visible")).rows[0], { visible: false });
      assert.deepEqual((await operator.query('SELECT state, backend_type FROM pg_stat_activity WHERE pid=$1', [pid])).rows[0], { state: null, backend_type: null });
      assert.equal((await operator.query(`SELECT * FROM ${routine}($1)`, [foreign])).rowCount, 0);
      assert.equal((await operator.query(`SELECT * FROM ${routine}($1)`, [adminDb])).rowCount, 0);
    } finally { await operator.end(); }
    const managed = lakebaseHost(config);
    const metrics = await managed.metrics(project).finally(() => managed.close());
    const activity = metrics.connectionActivity;
    assert.ok(activity);
    const { observedAt: _observedAt, ...counts } = activity;
    assert.deepEqual(counts, { total: 1, active: 0, idle: 1, idleInTransaction: 0, unclassified: 0, databaseLimit: null });

    projectUrl.pathname = '/' + adminDb;
    const user = new pg.Client({ connectionString: projectUrl.toString() });
    await user.connect();
    try {
      await assert.rejects(user.query(`SELECT * FROM ${routine}($1)`, [project]), (error: { code?: string }) => error.code === '42501');
    } finally { await user.end(); }
  } finally {
    await observer?.end().catch(() => undefined);
    await host.drop(project, []).catch(() => undefined);
    await host.close();
    try {
      await root.query(`DROP DATABASE IF EXISTS "${adminDb}" WITH (FORCE)`);
      await root.query(`DROP DATABASE IF EXISTS "${foreign}" WITH (FORCE)`);
      await root.query(`DROP ROLE IF EXISTS "${role}"`);
    } finally { await root.end(); }
  }
});
