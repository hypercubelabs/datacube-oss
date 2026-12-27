import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { TransactionRolledBackError, type Database } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';
import { createTestDb, migrationTables, rowFor, seedTenant, tables, tenantPoliciesSql, type TestDb } from './helpers.ts';

const A = 'tenant-a';
const B = 'tenant-b';
let db: TestDb;
let app: Database;

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await seedTenant(app, A);
  await seedTenant(app, B);
});
after(async () => { await db.drop(); });

const count = async (s: { query: (t: string) => Promise<{ rows: Array<{ n: number }> }> }, table: string) => (await s.query(`SELECT count(*)::int AS n FROM fundacao.${table}`)).rows[0]!.n;
const sqlState = (code: string) => (error: unknown) => (error as { code?: string }).code === code;
// SQL error aborts transaction: refusal is what makes withTenant himself reject (nothing is swallowed).
const refused = (tenant: string, sql: string, values?: unknown[], code = '42501') => assert.rejects(app.withTenant(tenant, s => s.query(sql, values)), sqlState(code));

test('Control base: the administrator sees the two lines per table (the zero of the next tests is not empty)', async () => {
  for (const table of tables) assert.equal(await count({ query: t => db.admin.query(t) }, table), 2, table);
});

test('withTenant-free session reads 0 lines, even with SELECT without WHERE', async () => {
  for (const table of tables) {
    const { rows } = await testPool(app).query(`SELECT * FROM fundacao.${table}`);
    assert.equal(rows.length, 0, table);
  }
});

test('the context does not leak between transactions on the same connection', async () => {
  const single = db.openApp(1);
  await single.withTenant(A, async s => { assert.equal(await count(s, 'audit'), 1); });
  // Same physical connection: GUC returns empty at the end of the transaction and read without context returns 0.
  const residue = await testPool(single).query("SELECT current_setting('app.tenant_id', true) AS tenant");
  assert.ok(residue.rows[0].tenant === '' || residue.rows[0].tenant === null);
  for (const table of tables) assert.equal(await count(testPool(single), table), 0, table);
  await single.withTenant(B, async s => {
    assert.equal(await count(s, 'audit'), 1);
    const { rows } = await s.query('SELECT DISTINCT tenant_id FROM fundacao.audit');
    assert.deepEqual(rows, [{ tenant_id: B }]);
  });
});

test('empty context or only the subject does not open any line', async () => {
  const single = db.openApp(1);
  await testPool(single).query("SELECT set_config('app.subject', 'ana', false)");
  for (const table of tables) assert.equal(await count(testPool(single), table), 0, table);
  await testPool(single).query("SELECT set_config('app.tenant_id', '', false)");
  for (const table of tables) assert.equal(await count(testPool(single), table), 0, table);
});

test('Tenant A reads only what is his, even without WHERE and even asking for the tenant id B', async () => {
  await app.withTenant(A, async s => {
    for (const table of tables) assert.equal(await count(s, table), 1, table);
    const own = await s.query('SELECT DISTINCT tenant_id FROM fundacao.memberships');
    assert.deepEqual(own.rows, [{ tenant_id: A }]);
    const foreign = await s.query('SELECT * FROM fundacao.memberships WHERE tenant_id = $1', [B]);
    assert.equal(foreign.rows.length, 0);
    const joined = await s.query('SELECT a.audit_id FROM fundacao.audit a JOIN fundacao.memberships m ON m.tenant_id = a.tenant_id');
    assert.equal(joined.rows.length, 1);
  });
});

test('Tenant A does not write tenant B line in any table', async () => {
  for (const table of tables) {
    const before = await count({ query: q => db.admin.query(q) }, table);
    // The same line is valid for the tenant himself (the transaction is undone on purpose): only the tenant refuses it.
    const own = rowFor(table, A, 'cruzada');
    await assert.rejects(app.withTenant(A, async s => { await s.query(own.text, own.values); throw new Error('desfazer'); }), /desfazer/, table);
    const foreign = rowFor(table, B, 'cruzada');
    await refused(A, foreign.text, foreign.values);
    assert.equal(await count({ query: q => db.admin.query(q) }, table), before, table);
  }
});

test('Tenant B line key conflict does not reveal that it exists', async () => {
  // Same primary key of the B line: WITH CHECK policy refuses before any violation of singleness (23505).
  const row = rowFor('idempotency', B, 'seed');
  await refused(A, `${row.text} ON CONFLICT DO NOTHING`, row.values);
});

test('UPDATE and DELETE cannot reach tenant B rows even without a WHERE clause', async () => {
  await app.withTenant(A, async s => {
    const byId = await s.query('UPDATE fundacao.memberships SET revision = revision + 1 WHERE tenant_id = $1', [B]);
    assert.equal(byId.rowCount, 0);
    const all = await s.query('UPDATE fundacao.memberships SET revision = revision + 1');
    assert.equal(all.rowCount, 1);
    const deleted = await s.query('DELETE FROM fundacao.idempotency');
    assert.equal(deleted.rowCount, 1);
  });
  await app.withTenant(B, async s => {
    assert.equal((await s.query('SELECT revision FROM fundacao.memberships')).rows[0]!.revision, 1);
    assert.equal(await count(s, 'idempotency'), 1);
  });
});

test('error within withTenant undo transaction and connection is usable', async () => {
  const single = db.openApp(1);
  await assert.rejects(single.withTenant(A, async s => {
    await s.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ('tenant-a', 'ws', 'dataset', 'ds-desfeito', 'retention')");
    throw new Error('application failure');
  }), /falha da aplicação/);
  await assert.rejects(single.withTenant(A, s => s.query('SELECT * FROM tabela_inexistente')), sqlState('42P01'));
  await single.withTenant(A, async s => {
    const { rows } = await s.query("SELECT resource_id FROM fundacao.deletion_ledger WHERE resource_id = 'ds-desfeito'");
    assert.equal(rows.length, 0);
  });
});

test('withTenant launches when fn swallows an SQL error and the transaction is over undone', async () => {
  const outcome = app.withTenant(A, async s => {
    await s.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ('tenant-a', 'ws', 'dataset', 'ds-engolido', 'retention')");
    try {
      await s.query('SELECT * FROM tabela_inexistente');
    } catch {
      // application treated error: transaction continues aborted
    }
    return 'sucesso-aparente';
  });
  await assert.rejects(outcome, TransactionRolledBackError);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.deletion_ledger WHERE resource_id = 'ds-engolido'")).rows[0].n, 0);
});

test('session cannot be used after withTenant is finished', async () => {
  let leaked: { query: (text: string) => Promise<unknown> } | undefined;
  await app.withTenant(A, async s => { leaked = s; });
  await assert.rejects(leaked!.query('SELECT 1'), /encerrada/);
});

test('set_config/SET session inside fn does not survive the call or leak for next query', async () => {
  const single = db.openApp(1); // a single physical connection: the next query reuses the same
  const statements = [
    "SELECT set_config('app.tenant_id', 'tenant-b', false)",
    "SET app.tenant_id = 'tenant-b'",
    "SELECT set_config('app.subject', 'intruso', false)",
  ];
  for (const statement of statements) {
    await single.withTenant(A, s => s.query(statement));
    assert.equal(await count(testPool(single), 'audit'), 0, statement);
    const left = await testPool(single).query("SELECT current_setting('app.tenant_id', true) AS tenant, current_setting('app.subject', true) AS subject");
    assert.ok([null, ''].includes(left.rows[0].tenant) && [null, ''].includes(left.rows[0].subject), statement);
  }
  // Also when fn fails after messing with the session.
  await assert.rejects(single.withTenant(A, async s => {
    await s.query("SELECT set_config('app.tenant_id', 'tenant-b', false)");
    throw new Error('application failure');
  }), /falha da aplicação/);
  assert.equal(await count(testPool(single), 'audit'), 0);
});

test('TEMP table and advisory session lock created in fn do not survive for the next tenant', async () => {
  const single = db.openApp(1); // the same physical connection meets the two tenants
  await single.withTenant(A, async s => {
    await s.query('CREATE TEMP TABLE segredo_a (v text)');
    await s.query("INSERT INTO segredo_a VALUES ('dado do tenant A')");
    await s.query('SELECT pg_advisory_lock(424242)');
  });
  await single.withTenant(B, async s => {
    const temp = await s.query("SELECT to_regclass('pg_temp.segredo_a') AS t");
    assert.equal(temp.rows[0]!.t, null);
    const lock = await s.query('SELECT pg_try_advisory_lock(424242) AS ok');
    assert.equal(lock.rows[0]!.ok, true);
    await s.query('SELECT pg_advisory_unlock(424242)');
  });
});

test('app.subject follows the transaction and disappears later', async () => {
  const single = db.openApp(1);
  await single.withTenant(A, async s => {
    assert.equal((await s.query("SELECT current_setting('app.subject') AS subject")).rows[0]!.subject, 'ana');
  }, { subject: 'ana' });
  const after = await testPool(single).query("SELECT current_setting('app.subject', true) AS subject");
  assert.ok(after.rows[0].subject === '' || after.rows[0].subject === null);
});

test('roles and tables: FORCE RLS in all, fundacao_owner owner, application without BYPASSRLS and non-owner', async () => {
  const catalog = await db.admin.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
      ${tenantPoliciesSql}
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'fundacao' AND c.relkind IN ('r', 'p') ORDER BY c.relname`);
  // The list comes from migrations (all schema tables, with or without row sown in these tests); `tables` is only the subset that the tests sow.
  assert.deepEqual(catalog.rows.map(r => r.relname).sort(), migrationTables('fundacao'));
  for (const table of tables) assert.ok(migrationTables('fundacao').includes(table), table);
  for (const row of catalog.rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname}: no ENABLE RLS`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname}: no FORCE RLS`);
    assert.equal(row.owner, 'fundacao_owner', `${row.relname}: dono`);
    assert.ok(row.tenant_policies >= 1, `${row.relname}: no policy by app.tenant_id`);
  }
  const roles = await db.admin.query("SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname IN ('datacube_app', 'fundacao_owner') ORDER BY rolname");
  assert.equal(roles.rows.length, 2);
  for (const role of roles.rows) {
    assert.equal(role.rolsuper, false, role.rolname);
    assert.equal(role.rolbypassrls, false, role.rolname);
    assert.equal(role.rolcreaterole, false, role.rolname);
    assert.equal(role.rolcreatedb, false, role.rolname);
  }
  assert.equal(roles.rows.find(r => r.rolname === 'fundacao_owner')!.rolcanlogin, false);
  const memberships = await db.admin.query("SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'datacube_app'");
  assert.equal(memberships.rows[0].n, 0);
  const who = await testPool(app).query('SELECT current_user AS u, session_user AS s');
  assert.deepEqual(who.rows[0], { u: 'datacube_app', s: 'datacube_app' });
});

test('FORCE RLS is up to table owner', async () => {
  const client = await db.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE fundacao_owner');
    for (const table of tables) assert.equal((await client.query(`SELECT count(*)::int AS n FROM fundacao.${table}`)).rows[0].n, 0, table);
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
});

test('application cannot shut down RLS, change policies, create objects or take over the owner', async () => {
  const attempts = [
    'ALTER TABLE fundacao.audit DISABLE ROW LEVEL SECURITY',
    'ALTER TABLE fundacao.audit NO FORCE ROW LEVEL SECURITY',
    'DROP POLICY tenant_isolation ON fundacao.audit',
    'CREATE TABLE fundacao.paralela (id integer)',
    'CREATE TABLE public.paralela (id integer)',
    'SET ROLE fundacao_owner',
    'ALTER ROLE datacube_app BYPASSRLS',
  ];
  for (const sql of attempts) await assert.rejects(testPool(app).query(sql), sqlState('42501'), sql);
  // row_security=off does not ignore the policy: the server refuses to query instead of returning everything.
  const single = db.openApp(1);
  await testPool(single).query('SET row_security = off');
  await assert.rejects(testPool(single).query('SELECT * FROM fundacao.audit'), sqlState('42501'));
});

test('Empty or out of default tenant_id does not even enter by the administrator (fundacao.identifier domain)', async () => {
  for (const tenant of ['', ' ', '-x', 'a b']) {
    await assert.rejects(
      db.admin.query("INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind) VALUES ($1, 'ws', 'ana', 'human')", [tenant]),
      sqlState('23514'),
      JSON.stringify(tenant),
    );
  }
});

test('application does not forge sequence/checkpoint with OVERRIDING SYSTEM VALUE', async () => {
  await refused(A, "INSERT INTO fundacao.outbox (tenant_id, workspace_id, sequence, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload) OVERRIDING SYSTEM VALUE VALUES ($1, 'ws', 999999, 'ds-forjado', 1, 'dataset.created', 'c', 'r', '{}')", [A]);
  await refused(A, "INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, checkpoint, resource_kind, resource_id, reason) OVERRIDING SYSTEM VALUE VALUES ($1, 'ws', 999999, 'dataset', 'ds-forjado', 'retention')", [A]);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.outbox WHERE sequence = 999999")).rows[0].n, 0);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.deletion_ledger WHERE checkpoint = 999999")).rows[0].n, 0);
});

test('append-only tables: the application does not change or delete audit and ledger', async () => {
  await refused(A, "UPDATE fundacao.audit SET operation = 'adulterada'");
  await refused(A, 'DELETE FROM fundacao.deletion_ledger');
  await refused(A, "UPDATE fundacao.memberships SET tenant_id = 'tenant-b'");
});
