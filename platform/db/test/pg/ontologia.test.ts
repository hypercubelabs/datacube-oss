// Schema ontology (DAT-41): FORCE RLS by tenant, own owner, type version and run of immutable projection, object that is never erased
// by application and the guarantees that the database gives to cardinality and the bond object -> type -> tenant.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Database } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';
import { createTestDb, digestA, tenantPoliciesSql, migrationTables, type TestDb } from './helpers.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws';
const tables = ['object_type_groups', 'object_type_versions', 'objects', 'projection_failures', 'projection_runs', 'relations'] as const;
const run = '00000000-0000-4000-8000-000000000001';
let db: TestDb;
let app: Database;

const typeVersion = (tenant: string, typeId: string, version = 1) => ({
  text: `INSERT INTO ontologia.object_type_versions (tenant_id, workspace_id, type_id, version_no, definition, definition_digest, source_dataset_id, source_snapshot, strategy, policy_version, created_by)
         VALUES ($1, $2, $3, $4, '{}'::jsonb, $5, 'orders', '{}'::jsonb, 'materialized', 'pv1', 'ana')`,
  values: [tenant, WS, typeId, version, digestA],
});
const object = (tenant: string, objectId: string, typeId = 'order', extra: { lifecycle?: string } = {}) => ({
  text: `INSERT INTO ontologia.objects (tenant_id, workspace_id, object_id, type_id, type_version_no, key_text, properties, source_digest, source_dataset_id, source_version_no, source_snapshot_id, source_snapshot_digest, lifecycle, last_seen_run)
         VALUES ($1, $2, $3, $4, 1, $5, '{}'::jsonb, $6, 'orders', 1, 's1', $6, $7, $8)`,
  values: [tenant, WS, objectId, typeId, objectId.slice(typeId.length + 1), digestA, extra.lifecycle ?? 'live', run],
});
const relation = (tenant: string, id: string, source: string, target: string, extra: { single?: boolean; tombstone?: boolean; type?: string } = {}) => ({
  text: `INSERT INTO ontologia.relations (tenant_id, workspace_id, relation_id, relation_type, source_object_id, target_object_id, source_type_id, target_type_id, on_delete, single, tombstone)
         VALUES ($1, $2, $3, $4, $5, $6, 'order', 'customer', 'restrict', $7, $8)`,
  values: [tenant, WS, id, extra.type ?? 'customerId', source, target, extra.single ?? true, extra.tombstone ?? false],
});
const projectionRun = (tenant: string, runId: string, extra: { eventId?: string | null; outcome?: string; withSnapshot?: boolean } = {}) => ({
  text: `INSERT INTO ontologia.projection_runs (tenant_id, workspace_id, run_id, type_id, type_version_no, dataset_id, source_version_no, snapshot_id, snapshot_digest, event_id, outcome, rows_read, created, updated, unchanged, removed, blocked, watermark, started_at)
         VALUES ($1, $2, $3, 'order', 1, 'orders', $4, $5, $6, $7, $8, 0, 0, 0, 0, 0, 0, clock_timestamp(), clock_timestamp())`,
  values: [tenant, WS, runId, extra.withSnapshot === false ? null : 1, extra.withSnapshot === false ? null : 's1', extra.withSnapshot === false ? null : digestA, extra.eventId ?? null, extra.outcome ?? 'projected'],
});

async function seed(tenant: string): Promise<void> {
  const rows = [typeVersion(tenant, 'order'), typeVersion(tenant, 'customer'), object(tenant, 'order:O-1'), object(tenant, 'customer:C-1', 'customer'), object(tenant, 'customer:C-2', 'customer'), projectionRun(tenant, run)];
  for (const row of rows) await db.admin.query(row.text, row.values);
}

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await seed(A);
  await seed(B);
});
after(async () => { await db.drop(); });

const sqlState = (code: string) => (error: unknown) => (error as { code?: string }).code === code;
const count = async (s: { query: (t: string) => Promise<{ rows: Array<{ n: number }> }> }, table: string) => (await s.query(`SELECT count(*)::int AS n FROM ontologia.${table}`)).rows[0]!.n;

test('catalog of schema ontology: FORCE RLS by tenant, owner ontologia_owner, only the expected tables', async () => {
  const catalog = await db.admin.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
      ${tenantPoliciesSql}
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'ontologia' AND c.relkind IN ('r', 'p') ORDER BY c.relname`);
  // The list comes from migrations; `tables` is only the subset that these tests sow.
  assert.deepEqual(catalog.rows.map(r => r.relname).sort(), migrationTables('ontologia'));
  for (const table of tables) assert.ok(migrationTables('ontologia').includes(table), table);
  for (const row of catalog.rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname}: no ENABLE RLS`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname}: no FORCE RLS`);
    assert.equal(row.owner, 'ontologia_owner', `${row.relname}: dono`);
    assert.ok(row.tenant_policies >= 1, `${row.relname}: no policy by app.tenant_id`);
  }
  const owner = (await db.admin.query("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = 'ontologia_owner'")).rows[0];
  assert.deepEqual(owner, { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: false });
  const memberships = await db.admin.query("SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'datacube_app'");
  assert.equal(memberships.rows[0].n, 0, 'application is not a member of role owner');
});

test('the tenant only sees what is his: no context zero lines, and A does not write line of tenant B', async () => {
  for (const table of tables) {
    const { rows } = await testPool(app).query(`SELECT * FROM ontologia.${table}`);
    assert.equal(rows.length, 0, `${table}: no context`);
  }
  await app.withTenant(A, async s => {
    assert.equal(await count(s, 'object_type_versions'), 2);
    assert.equal(await count(s, 'objects'), 3);
    assert.equal(await count(s, 'projection_runs'), 1);
  });
  await app.withTenant(B, async s => assert.equal(await count(s, 'objects'), 3));
  // The application only writes in the tenant himself: the WITH CHECK of the policy rejects the line of the other (42501).
  const other = object(B, 'order:O-9');
  await assert.rejects(app.withTenant(A, s => s.query(other.text, other.values)), sqlState('42501'));
  const mine = object(A, 'order:O-9');
  await app.withTenant(A, s => s.query(mine.text, mine.values));
  await db.admin.query("DELETE FROM ontologia.objects WHERE object_id = 'order:O-9'");
});

test('type version and projection run are immutable for application; object is never deleted; object identity does not change', async () => {
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE ontologia.object_type_versions SET policy_version = 'pv2'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM ontologia.object_type_versions')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('UPDATE ontologia.projection_runs SET created = 9')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM ontologia.projection_runs')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM ontologia.objects')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE ontologia.objects SET key_text = 'outro'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE ontologia.objects SET type_id = 'customer'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE ontologia.objects SET tenant_id = 'tenant-b'")), sqlState('42501'));
  const changed = await app.withTenant(A, s => s.query("UPDATE ontologia.objects SET revision = revision + 1, properties = '{\"x\":1}'::jsonb, lifecycle = 'tombstone' WHERE object_id = 'customer:C-2'"));
  assert.equal(changed.rowCount, 1);
  await db.admin.query("UPDATE ontologia.objects SET revision = 1, properties = '{}'::jsonb, lifecycle = 'live' WHERE object_id = 'customer:C-2'");
});

test('the database refuses object with another type identifier, life cycle outside the contract, poorly formed type and repeated key', async () => {
  await assert.rejects(db.admin.query(object(A, 'customer:C-7', 'order').text, object(A, 'customer:C-7', 'order').values), sqlState('23514'));
  const badLifecycle = object(A, 'order:O-2', 'order', { lifecycle: 'deleted' });
  await assert.rejects(db.admin.query(badLifecycle.text, badLifecycle.values), sqlState('23514'));
  const badType = typeVersion(A, '1pedido');
  await assert.rejects(db.admin.query(badType.text, badType.values), sqlState('23514'));
  const longType = typeVersion(A, `t${'x'.repeat(32)}`);
  await assert.rejects(db.admin.query(longType.text, longType.values), sqlState('23514'));
  const again = object(A, 'order:O-1');
  await assert.rejects(db.admin.query(again.text, again.values), sqlState('23505'));
  // Same key in another tenant is another object.
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM ontologia.objects WHERE object_id = 'order:O-1'")).rows[0].n, 2);
});

test('object of a tenant never points to type or object of another: the composite keys take the tenant', async () => {
  // Only Tenant A has the supplier type and the order:O-5 object: Tenant B cannot create such an object or connect to it.
  await db.admin.query(typeVersion(A, 'supplier').text, typeVersion(A, 'supplier').values);
  const foreign = object(B, 'supplier:S-1', 'supplier');
  await assert.rejects(db.admin.query(foreign.text, foreign.values), sqlState('23503'));
  const onlyA = object(A, 'order:O-5');
  await db.admin.query(onlyA.text, onlyA.values);
  const crossed = relation(B, 'rel-cruzada', 'order:O-5', 'customer:C-1');
  await assert.rejects(db.admin.query(crossed.text, crossed.values), sqlState('23503'));
  const crossedTarget = relation(B, 'rel-cruzada-2', 'order:O-1', 'order:O-5');
  await assert.rejects(db.admin.query(crossedTarget.text, crossedTarget.values), sqlState('23503'));
  await db.admin.query("DELETE FROM ontologia.objects WHERE object_id = 'order:O-5'");
});

test('cardinality one is from the database: at most a living relationship by origin and type; many and historical (tombstone) coexist', async () => {
  const first = relation(A, 'rel-1', 'order:O-1', 'customer:C-1');
  await app.withTenant(A, s => s.query(first.text, first.values));
  const second = relation(A, 'rel-2', 'order:O-1', 'customer:C-2');
  await assert.rejects(app.withTenant(A, s => s.query(second.text, second.values)), sqlState('23505'));
  // Another type of relationship, or relationship marked as historical, does not count.
  const otherType = relation(A, 'rel-3', 'order:O-1', 'customer:C-2', { type: 'supplierId' });
  await app.withTenant(A, s => s.query(otherType.text, otherType.values));
  const history = relation(A, 'rel-4', 'order:O-1', 'customer:C-2', { tombstone: true });
  await app.withTenant(A, s => s.query(history.text, history.values));
  // Many: without partial index.
  const many1 = relation(A, 'rel-5', 'order:O-1', 'customer:C-1', { single: false, type: 'contacts' });
  const many2 = relation(A, 'rel-6', 'order:O-1', 'customer:C-2', { single: false, type: 'contacts' });
  await app.withTenant(A, async s => { await s.query(many1.text, many1.values); await s.query(many2.text, many2.values); });
  // Off (unlink) is DELETE; bookmarking is UPDATE; changing source or target is not allowed.
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE ontologia.relations SET target_object_id = 'customer:C-2' WHERE relation_id = 'rel-1'")), sqlState('42501'));
  const marked = await app.withTenant(A, s => s.query("UPDATE ontologia.relations SET tombstone = true, revision = revision + 1 WHERE relation_id = 'rel-1'"));
  assert.equal(marked.rowCount, 1);
  const removed = await app.withTenant(A, s => s.query("DELETE FROM ontologia.relations WHERE relation_id IN ('rel-1', 'rel-3', 'rel-4', 'rel-5', 'rel-6')"));
  assert.equal(removed.rowCount, 5);
});

test('the projection of the same event for the same type does not repeat, and the run without snapshot only exists when the dataset is gone.', async () => {
  const event = '00000000-0000-4000-8000-0000000000e1';
  await app.withTenant(A, s => s.query(projectionRun(A, '00000000-0000-4000-8000-000000000002', { eventId: event }).text, projectionRun(A, '00000000-0000-4000-8000-000000000002', { eventId: event }).values));
  const repeated = projectionRun(A, '00000000-0000-4000-8000-000000000003', { eventId: event });
  await assert.rejects(app.withTenant(A, s => s.query(repeated.text, repeated.values)), sqlState('23505'));
  // The same event in another tenant is another record.
  const other = projectionRun(B, '00000000-0000-4000-8000-000000000004', { eventId: event });
  await app.withTenant(B, s => s.query(other.text, other.values));
  const deleted = projectionRun(A, '00000000-0000-4000-8000-000000000005', { outcome: 'source_deleted', withSnapshot: false });
  await app.withTenant(A, s => s.query(deleted.text, deleted.values));
  const semSnapshot = projectionRun(A, '00000000-0000-4000-8000-000000000006', { withSnapshot: false });
  await assert.rejects(app.withTenant(A, s => s.query(semSnapshot.text, semSnapshot.values)), sqlState('23514'));
  const comSnapshot = projectionRun(A, '00000000-0000-4000-8000-000000000007', { outcome: 'source_deleted' });
  await assert.rejects(app.withTenant(A, s => s.query(comSnapshot.text, comSnapshot.values)), sqlState('23514'));
  const badOutcome = projectionRun(A, '00000000-0000-4000-8000-000000000008', { outcome: 'ok' });
  await assert.rejects(app.withTenant(A, s => s.query(badOutcome.text, badOutcome.values)), sqlState('23514'));
});

test('check of foreign relationships keys falls on primary object key even without statistics (starting load in the same transaction)', async () => {
  // Without ANALYZE the planner chose a secondary prefix index (tenant, workspace) and swept the entire tenant at each ratio: 20 thousand relations passed from 30 s.
  const client = await db.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO ontologia.objects (tenant_id, workspace_id, object_id, type_id, type_version_no, key_text, properties, source_digest, source_dataset_id, source_version_no, source_snapshot_id, source_snapshot_digest, last_seen_run)
       SELECT $1, $2, 'order:CARGA-' || g, 'order', 1, 'CARGA-' || g, '{}'::jsonb, $3, 'orders', 1, 's1', $3, $4 FROM generate_series(1, 3000) g`,
      [A, WS, digestA, run],
    );
    await client.query(`PREPARE ri(text, text, text) AS SELECT 1 FROM ONLY ontologia.objects x WHERE "tenant_id"::pg_catalog.text OPERATOR(pg_catalog.=) $1::pg_catalog.text AND "workspace_id"::pg_catalog.text OPERATOR(pg_catalog.=) $2::pg_catalog.text AND "object_id"::pg_catalog.text OPERATOR(pg_catalog.=) $3::pg_catalog.text FOR KEY SHARE OF x`);
    const plan = (await client.query("EXPLAIN EXECUTE ri('tenant-a', 'ws', 'order:CARGA-77')")).rows.map(row => row['QUERY PLAN']).join('\n');
    assert.match(plan, /objects_pkey/, plan);
    assert.doesNotMatch(plan, /objects_by_|_key_text_key|Seq Scan/, plan);
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
});
