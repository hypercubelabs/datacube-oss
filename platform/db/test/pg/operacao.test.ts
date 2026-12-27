// Schema operation (DAT-35): FORCE RLS per tenant, own owner, application only reads, and the guarantees that backup and
// restorate leave to the database (keys saved aside, traffic only opens with reapplied ledger and recorded report).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Database } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';
import { createTestDb, digestA, type TestDb } from './helpers.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const tables = ['backups', 'restore_plans'] as const;
let db: TestDb;
let app: Database;

const manifest = (id: string, separately: boolean | 'omitido' = true) => ({
  schema: 1,
  backupId: id,
  keys: separately === 'omitido' ? { provider: 'local-file', id: `${id}.keys.tar` } : { provider: 'local-file', id: `${id}.keys.tar`, storedSeparately: separately },
});
const backup = (tenant: string, id: string, body: unknown = manifest(id)) => ({
  text: `INSERT INTO operacao.backups (tenant_id, backup_id, installation_id, state, manifest_digest, manifest, retain_until, created_at)
         VALUES ($1, $2, 'inst-1', 'verified', $3, $4::jsonb, clock_timestamp() + interval '30 days', clock_timestamp())`,
  values: [tenant, id, digestA, JSON.stringify(body)],
});
const plan = (tenant: string, id: string, extra: { state?: string; reapplied?: boolean; report?: unknown; traffic?: boolean; pending?: unknown[] } = {}) => ({
  text: `INSERT INTO operacao.restore_plans (tenant_id, plan_id, backup_id, target_installation_id, state, deletion_ledger, reapplied_deletion_ledger, reconciliation_report, traffic_allowed, pending)
         VALUES ($1, $2, 'bk-1', 'inst-2', $3, '{"checkpoint":1}', $4, $5::jsonb, $6, $7::jsonb)`,
  values: [tenant, id, extra.state ?? 'planned', extra.reapplied ?? false, extra.report === undefined ? null : JSON.stringify(extra.report), extra.traffic ?? false, JSON.stringify(extra.pending ?? [{ field: 'deletionLedger', reason: 'required' }])],
});

// The backup tool records as a migratory (superuser) role: the test sows by the administrator, like it.
async function seed(tenant: string): Promise<void> {
  for (const row of [backup(tenant, 'bk-1'), plan(tenant, 'rp-1')]) await db.admin.query(row.text, row.values);
}

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await seed(A);
  await seed(B);
});
after(async () => { await db.drop(); });

const sqlState = (code: string) => (error: unknown) => (error as { code?: string }).code === code;
const count = async (s: { query: (t: string) => Promise<{ rows: Array<{ n: number }> }> }, table: string) => (await s.query(`SELECT count(*)::int AS n FROM operacao.${table}`)).rows[0]!.n;

test('schema catalog operation: FORCE RLS per tenant, owner operacao_owner, only the expected tables', async () => {
  const catalog = await db.admin.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
      (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid
         AND pg_get_expr(p.polqual, p.polrelid) LIKE '%app.tenant_id%'
         AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%app.tenant_id%') AS tenant_policies
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'operacao' AND c.relkind IN ('r', 'p') ORDER BY c.relname`);
  // The two that the application records have been proven in api/test/pg: budgets (account console budgets) in budgets.test.ts and
  // installation_update_requests (Update button, DAT-331) in installation-update.test.ts.
  assert.deepEqual(catalog.rows.map(r => r.relname).sort(), [...tables, 'budgets', 'installation_update_requests'].sort());
  for (const row of catalog.rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname}: no ENABLE RLS`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname}: no FORCE RLS`);
    assert.equal(row.owner, 'operacao_owner', `${row.relname}: dono`);
    assert.ok(row.tenant_policies >= 1, `${row.relname}: no policy by app.tenant_id`);
  }
  const owner = (await db.admin.query("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = 'operacao_owner'")).rows[0];
  assert.deepEqual(owner, { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: false });
  const memberships = await db.admin.query("SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'datacube_app'");
  assert.equal(memberships.rows[0].n, 0, 'application is not a member of role owner');
});

test('the tenant only sees what is his: no context zero lines, and A does not see or write line of tenant B', async () => {
  for (const table of tables) {
    const { rows } = await testPool(app).query(`SELECT * FROM operacao.${table}`);
    assert.equal(rows.length, 0, `${table}: no context`);
    assert.equal(await count({ query: t => db.admin.query(t) }, table), 2, `${table}: the administrator sees both`);
  }
  await app.withTenant(A, async s => { for (const table of tables) assert.equal(await count(s, table), 1, table); });
  await app.withTenant(B, async s => { for (const table of tables) assert.equal(await count(s, table), 1, table); });
});

test('the application only READ: no INSERT, UPDATE or DELETE in both tables (who records is the CLI tool)', async () => {
  for (const row of [backup(A, 'bk-app'), plan(A, 'rp-app')]) await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE operacao.backups SET state = 'expired'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM operacao.backups')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('UPDATE operacao.restore_plans SET traffic_allowed = true')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM operacao.restore_plans')), sqlState('42501'));
  assert.equal(await count({ query: t => db.admin.query(t) }, 'backups'), 2);
});

test('the database refuses backup whose manifest does not declare the keys saved separately, or with another identifier', async () => {
  for (const body of [manifest('bk-sem-chaves', false), manifest('bk-sem-campo', 'omitido')]) {
    const row = backup(A, (body as { backupId: string }).backupId, body);
    await assert.rejects(db.admin.query(row.text, row.values), sqlState('23514'));
  }
  const wrongId = backup(A, 'bk-outro-id', manifest('bk-diferente'));
  await assert.rejects(db.admin.query(wrongId.text, wrongId.values), sqlState('23514'));
  const badDigest = backup(A, 'bk-digest-ruim');
  await assert.rejects(db.admin.query(badDigest.text, [badDigest.values[0], badDigest.values[1], 'md5:abc', badDigest.values[3]]), sqlState('23514'));
});

test('traffic only opens with the verified plan, the reapplied ledger, the recorded report and no pending', async () => {
  const report = { id: 'rr-1', digest: digestA, blocking: 0 };
  const attempts = [
    plan(A, 'rp-sem-ledger', { state: 'verified', reapplied: false, report, traffic: true, pending: [] }),
    plan(A, 'rp-sem-relatorio', { state: 'verified', reapplied: true, traffic: true, pending: [] }),
    plan(A, 'rp-ainda-reconciliando', { state: 'reconciling', reapplied: true, report, traffic: true, pending: [] }),
    plan(A, 'rp-com-pendencia', { state: 'verified', reapplied: true, report, traffic: true }),
    plan(A, 'rp-verificado-sem-relatorio', { state: 'verified', reapplied: true, traffic: false, pending: [] }),
  ];
  for (const row of attempts) await assert.rejects(db.admin.query(row.text, row.values), sqlState('23514'), row.values[1] as string);
  const ok = plan(A, 'rp-aberto', { state: 'verified', reapplied: true, report, traffic: true, pending: [] });
  await db.admin.query(ok.text, ok.values);
  const closed = plan(A, 'rp-fechado', { state: 'reconciling', reapplied: true, report: undefined, traffic: false });
  await db.admin.query(closed.text, closed.values);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM operacao.restore_plans WHERE tenant_id = $1 AND traffic_allowed", [A])).rows[0].n, 1);
});

test('status outside the contract is refused, and the same backup may exist in different tenants', async () => {
  const invalid = plan(A, 'rp-estado-ruim', { state: 'aberto' });
  await assert.rejects(db.admin.query(invalid.text, invalid.values), sqlState('23514'));
  const state = backup(A, 'bk-estado-ruim');
  await assert.rejects(db.admin.query(state.text.replace("'verified'", "'ok'"), state.values), sqlState('23514'));
  const again = backup(A, 'bk-1');
  await assert.rejects(db.admin.query(again.text, again.values), sqlState('23505'));
  assert.equal(await count({ query: t => db.admin.query(t) }, 'backups'), 2, 'bk-1 exists once in each tenant');
});
