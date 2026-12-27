// Migrations 0002 to 0004 (DAT-30): revocation, bootstrap, view of current rules and search index.
// The tenant isolation of the new tables is covered by rls.test.ts (which itera the full list of tables);
// here are minimum privileges, the security_invoker view and the restrictions of each table.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { testPool } from '../../src/testing.ts';
import type { Database } from '../../src/index.ts';
import { createTestDb, digestA, digestB, rowFor, type TestDb } from './helpers.ts';

const A = 'tenant-a';
const B = 'tenant-b';
let db: TestDb;
let app: Database;

before(async () => {
  db = await createTestDb();
  app = db.openApp();
});
after(async () => { await db.drop(); });

const sqlState = (code: string) => (error: unknown) => (error as { code?: string }).code === code;
const refused = (tenant: string, sql: string, values?: unknown[], code = '42501') => assert.rejects(app.withTenant(tenant, s => s.query(sql, values)), sqlState(code));
const insertPolicy = (tenant: string, id: string, version: number, expiresAt?: string) => db.admin.query(
  'INSERT INTO fundacao.policies (tenant_id, workspace_id, policy_id, policy_version, subject_kind, subject_id, resource_kind, operations, expires_at) VALUES ($1, \'ws\', $2, $3, \'human\', \'ana\', \'dataset\', ARRAY[\'read\'], $4)',
  [tenant, id, version, expiresAt ?? null]);

test('revocation: the application records and reads, does not change, and only erases (cleaning) what has already won', async () => {
  const row = rowFor('revocations', A, 'r1');
  await app.withTenant(A, s => s.query(row.text, row.values));
  await refused(A, "UPDATE fundacao.revocations SET expires_at = clock_timestamp() - interval '1 day'");
  await refused(A, "UPDATE fundacao.revocations SET subject_id = 'outro'");
  // The key is unique by tenant (repeat again is conflict, not duplicate).
  await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('23505'));
  // Repeal in force (wins 1 h) cannot be undone: DELETE does not reach it, nor does WHERE.
  await app.withTenant(A, async s => {
    assert.equal((await s.query('DELETE FROM fundacao.revocations')).rowCount, 0);
    assert.equal((await s.query("DELETE FROM fundacao.revocations WHERE kind = 'jti'")).rowCount, 0);
    assert.equal((await s.query('SELECT 1 FROM fundacao.revocations')).rowCount, 1);
  });
  // After it's expired, the cleaning erases it.
  await db.admin.query("UPDATE fundacao.revocations SET expires_at = clock_timestamp() - interval '1 second'");
  await app.withTenant(A, async s => { assert.equal((await s.query('DELETE FROM fundacao.revocations')).rowCount, 1); });
});

test('revocation: kind, hash and motive out of the pattern are refused', async () => {
  const bad: Array<[string, unknown[]]> = [
    ["INSERT INTO fundacao.revocations (tenant_id, kind, reference_hash, subject_id, reason, expires_at) VALUES ($1, 'cookie', $2, 'ana', 'administrative', now())", [A, digestA]],
    ["INSERT INTO fundacao.revocations (tenant_id, kind, reference_hash, subject_id, reason, expires_at) VALUES ($1, 'jti', 'jti-em-claro', 'ana', 'administrative', now())", [A]],
    ["INSERT INTO fundacao.revocations (tenant_id, kind, reference_hash, subject_id, reason, expires_at) VALUES ($1, 'jti', $2, 'ana', 'porque-sim', now())", [A, digestB]],
  ];
  for (const [sql, values] of bad) await refused(A, sql, values, '23514');
});

test('bootstrap: only used_at and used_by change; token is neither deleted nor rewritten', async () => {
  const row = rowFor('bootstrap_tokens', A, 'b1');
  await app.withTenant(A, s => s.query(row.text, row.values));
  await refused(A, "UPDATE fundacao.bootstrap_tokens SET expires_at = clock_timestamp() + interval '10 years'");
  await refused(A, 'UPDATE fundacao.bootstrap_tokens SET token_hash = $1', [digestB]);
  await refused(A, 'DELETE FROM fundacao.bootstrap_tokens');
  await app.withTenant(A, async s => {
    const used = await s.query("UPDATE fundacao.bootstrap_tokens SET used_at = clock_timestamp(), used_by = 'ana' WHERE used_at IS NULL");
    assert.equal(used.rowCount, 1);
  });
});

test('bootstrap: use and validity are consistent in the database itself', async () => {
  const hash = `sha256:${'d'.repeat(64)}`;
  // used_at without used_by, reverse window and secret in plain are refused even to the administrator.
  await assert.rejects(db.admin.query("INSERT INTO fundacao.bootstrap_tokens (tenant_id, token_hash, workspace_id, expires_at, used_at) VALUES ($1, $2, 'ws', now() + interval '1 hour', now())", [A, hash]), sqlState('23514'));
  await assert.rejects(db.admin.query("INSERT INTO fundacao.bootstrap_tokens (tenant_id, token_hash, workspace_id, expires_at) VALUES ($1, $2, 'ws', now() - interval '1 hour')", [A, hash]), sqlState('23514'));
  await assert.rejects(db.admin.query("INSERT INTO fundacao.bootstrap_tokens (tenant_id, token_hash, workspace_id, expires_at) VALUES ($1, 'token-em-claro', 'ws', now() + interval '1 hour')", [A]), sqlState('23514'));
  // The hash is unique by tenant: the same secret does not turn two lines.
  const row = rowFor('bootstrap_tokens', A, 'b2');
  await app.withTenant(A, s => s.query(row.text, row.values));
  await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('23505'));
});

test('Search index: the application updates only the derived fields and can delete', async () => {
  const row = rowFor('search_index', A, 'ix1');
  await app.withTenant(A, s => s.query(row.text, row.values));
  await refused(A, "UPDATE fundacao.search_index SET resource_id = 'outro'");
  await refused(A, "UPDATE fundacao.search_index SET tenant_id = 'tenant-b'");
  await app.withTenant(A, async s => {
    const updated = await s.query("UPDATE fundacao.search_index SET title = 'Receita', source_revision = 2 WHERE resource_id = 'ds-ix1'");
    assert.equal(updated.rowCount, 1);
    const hit = await s.query("SELECT resource_id FROM fundacao.search_index WHERE search_vector @@ plainto_tsquery('simple', 'receita')");
    assert.deepEqual(hit.rows, [{ resource_id: 'ds-ix1' }]);
    assert.equal((await s.query('DELETE FROM fundacao.search_index')).rowCount, 1);
  });
});

test('search index: title, snippet and revision outside limits are refused', async () => {
  const insert = "INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision) VALUES ($1, 'ws', 'dataset', 'ds-x', 'v1', $2, $3, $4)";
  for (const values of [[A, '', 'x', 1], [A, 'x'.repeat(257), 'x', 1], [A, 'x', '', 1], [A, 'x', 'x'.repeat(301), 1], [A, 'x', 'x', -1]]) await refused(A, insert, values, '23514');
});

test('rules in force: the view returns only the last version of each policy_id and respects the tenant', async () => {
  await insertPolicy(A, 'pol-1', 1);
  await insertPolicy(A, 'pol-1', 2, '2000-01-01T00:00:00Z');
  await insertPolicy(A, 'pol-2', 1);
  await insertPolicy(B, 'pol-9', 1);
  await app.withTenant(A, async s => {
    const { rows } = await s.query('SELECT policy_id, policy_version FROM fundacao.effective_policies ORDER BY policy_id');
    assert.deepEqual(rows, [{ policy_id: 'pol-1', policy_version: 2 }, { policy_id: 'pol-2', policy_version: 1 }]);
    const foreign = await s.query('SELECT * FROM fundacao.effective_policies WHERE tenant_id = $1', [B]);
    assert.equal(foreign.rows.length, 0);
  });
  await app.withTenant(B, async s => {
    assert.deepEqual((await s.query('SELECT policy_id FROM fundacao.effective_policies')).rows, [{ policy_id: 'pol-9' }]);
  });
  // Without tenant context the view does not return anything (security_invoker: RLS is the one from whom you consult).
  assert.equal((await testPool(app).query('SELECT * FROM fundacao.effective_policies')).rows.length, 0);
});

test('rules in force: vision is security_invoker, foundation owner, read only for application', async () => {
  const { rows } = await db.admin.query(`SELECT c.reloptions, pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'fundacao' AND c.relname = 'effective_policies' AND c.relkind = 'v'`);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].reloptions, ['security_invoker=true']);
  assert.equal(rows[0].owner, 'fundacao_owner');
  // The view (DISTINCT ON) is not even up to date; the application only has SELECT.
  const grants = await db.admin.query("SELECT has_table_privilege('datacube_app', 'fundacao.effective_policies', 'SELECT') AS read, has_table_privilege('datacube_app', 'fundacao.effective_policies', 'INSERT') AS insert, has_table_privilege('datacube_app', 'fundacao.effective_policies', 'UPDATE') AS update, has_table_privilege('datacube_app', 'fundacao.effective_policies', 'DELETE') AS remove");
  assert.deepEqual(grants.rows[0], { read: true, insert: false, update: false, remove: false });
});

test('new tables and the view belong to fundacao_owner and none is readable by PUBLIC', async () => {
  const { rows } = await db.admin.query(`SELECT c.relname, pg_get_userbyid(c.relowner) AS owner, has_table_privilege('public', c.oid, 'SELECT') AS public_select
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'fundacao' AND c.relname IN ('revocations', 'bootstrap_tokens', 'search_index', 'effective_policies')`);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row.owner, 'fundacao_owner', row.relname);
    assert.equal(row.public_select, false, row.relname);
  }
});
