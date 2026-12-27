// Schema data (DAT-32): FORCE RLS by tenant, own owner, minimum privileges and guarantees that the catalog
// leaves for the database (linear snapshot history, known commit only lineage, immutability).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Database } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';
import { createTestDb, digestA, tenantPoliciesSql, migrationTables, type TestDb } from './helpers.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const tables = ['catalogs', 'connectors', 'datasets', 'imports', 'lineage', 'results', 'row_filters', 'schemas', 'table_column_metadata', 'table_names'] as const;
let db: TestDb;
let app: Database;

const dataset = (tenant: string, id: string, version: number, extra: { snapshot?: string; expected?: string | null; key?: string; receipt?: string; lineage?: string } = {}) => ({
  text: `INSERT INTO dados.datasets (tenant_id, workspace_id, dataset_id, version_no, schema_def, format, snapshot_id, snapshot_digest, expected_snapshot_id, producer_run_id, attempt_id,
           fencing_token, idempotency_key, commit_digest, validated_output_digest, receipt_id, lineage_id, classification, owner_subject_id, quality, retention, physical_binding, committed_by)
         VALUES ($1, 'ws', $2, $3, '{"columns":[],"schemaVersion":"v1"}', 'iceberg', $4, $5, $6, 'run-1', 'att-1', 1, $7, $5, $5, $8, $9, 'internal', 'ana', 'passed', '{}', '{}', 'svc')`,
  values: [tenant, id, version, extra.snapshot ?? `snap-${version}`, digestA, extra.expected === undefined ? (version === 1 ? null : `snap-${version - 1}`) : extra.expected, extra.key ?? `key-${version}`, extra.receipt ?? `rc-${id}-${version}`, extra.lineage ?? `ln-${id}-${version}`],
});
const lineage = (tenant: string, id: string, datasetId: string, version: number) => ({
  text: `INSERT INTO dados.lineage (tenant_id, workspace_id, lineage_id, dataset_id, version_no, run_id, attempt_id, transformation_digest, inputs, outputs, columns, completeness, policy_version, recorded_by)
         VALUES ($1, 'ws', $2, $3, $4, 'run-1', 'att-1', $5, '[]', '[]', '[]', 'unknown', 'pv1', 'svc')`,
  values: [tenant, id, datasetId, version, digestA],
});
const result = (tenant: string, id: string) => ({
  text: `INSERT INTO dados.results (tenant_id, workspace_id, result_id, run, dataset_id, snapshot, snapshot_id, schema_def, row_data, row_count, policy_version, byte_limit, created_by, expires_at)
         VALUES ($1, 'ws', $2, '{}', 'ds-1', '{}', 'snap-1', '{}', '[]', 0, 'pv1', 1024, 'ana', clock_timestamp() + interval '10 minutes')`,
  values: [tenant, id],
});
const rowFilter = (tenant: string, digest: string) => ({
  text: "INSERT INTO dados.row_filters (tenant_id, workspace_id, filter_digest, definition, created_by) VALUES ($1, 'ws', $2, '{}', 'svc')",
  values: [tenant, digest],
});

const connector = (tenant: string, id: string) => ({
  text: `INSERT INTO dados.connectors (tenant_id, workspace_id, connector_id, name, adapter, dataset_id, schema_version, classification, spec, owner_subject_id)
         VALUES ($1, 'ws', $2, 'Pedidos', 'file', 'ds-1', '1.0', 'internal', '{}', 'ana')`,
  values: [tenant, id],
});
const importRow = (tenant: string, id: string, connectorId: string, extra: { state?: string; duplicateOf?: string | null; staged?: string | null } = {}) => ({
  text: `INSERT INTO dados.imports (tenant_id, workspace_id, import_id, connector_id, dataset_id, file_name, file_size, file_format, file_sha256, staged_key, subject_id, principal, config, state, duplicate_of)
         VALUES ($1, 'ws', $2, $3, 'ds-1', 'pedidos.csv', 10, 'csv', $4, $5, 'ana', '{}', '{}', $6, $7)`,
  values: [tenant, id, connectorId, 'a'.repeat(64), extra.staged === undefined ? 'staging/x/file' : extra.staged, extra.state ?? 'validating', extra.duplicateOf ?? null],
});

const namespaces = (tenant: string) => [
  { text: "INSERT INTO dados.catalogs (tenant_id, workspace_id, catalog_name, owner_subject_id) VALUES ($1, 'ws', 'workspace', 'ana')", values: [tenant] },
  { text: "INSERT INTO dados.schemas (tenant_id, workspace_id, catalog_name, schema_name, owner_subject_id) VALUES ($1, 'ws', 'workspace', 'default', 'ana')", values: [tenant] },
  { text: "INSERT INTO dados.table_names (tenant_id, workspace_id, catalog_name, schema_name, table_name, dataset_id, created_by) VALUES ($1, 'ws', 'workspace', 'default', 'pedidos', 'ds-1', 'ana')", values: [tenant] },
  { text: "INSERT INTO dados.table_column_metadata (tenant_id, workspace_id, catalog_name, schema_name, table_name, column_name, comment) VALUES ($1, 'ws', 'workspace', 'default', 'pedidos', 'valor', 'valor em reais')", values: [tenant] },
];

async function seed(tenant: string): Promise<void> {
  await app.withTenant(tenant, async s => {
    for (const row of [dataset(tenant, 'ds-1', 1), lineage(tenant, 'ln-seed', 'ds-1', 1), result(tenant, 'res-seed'), rowFilter(tenant, digestA), connector(tenant, 'con-1'), importRow(tenant, 'imp-1', 'con-1'), ...namespaces(tenant)]) await s.query(row.text, row.values);
  });
}

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await seed(A);
  await seed(B);
});
after(async () => { await db.drop(); });

const count = async (s: { query: (t: string) => Promise<{ rows: Array<{ n: number }> }> }, table: string) => (await s.query(`SELECT count(*)::int AS n FROM dados.${table}`)).rows[0]!.n;
const sqlState = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

test('schema catalog data: FORCE RLS per tenant in all tables, nower dados_owner, only the expected tables', async () => {
  const catalog = await db.admin.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
      ${tenantPoliciesSql}
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'dados' AND c.relkind IN ('r', 'p') ORDER BY c.relname`);
  // The list comes from migrations (all schema tables); `tables` is only the subset that these tests sow.
  assert.deepEqual(catalog.rows.map(r => r.relname).sort(), migrationTables('dados'));
  for (const table of tables) assert.ok(migrationTables('dados').includes(table), table);
  for (const row of catalog.rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname}: no ENABLE RLS`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname}: no FORCE RLS`);
    assert.equal(row.owner, 'dados_owner', `${row.relname}: dono`);
    assert.ok(row.tenant_policies >= 1, `${row.relname}: no policy by app.tenant_id`);
  }
  const owner = (await db.admin.query("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = 'dados_owner'")).rows[0];
  assert.deepEqual(owner, { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: false });
  // The application remains unownered and without being a member of any owner role.
  const memberships = await db.admin.query("SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'datacube_app'");
  assert.equal(memberships.rows[0].n, 0);
});

test('the tenant only sees what is his: no context zero lines, and A does not see or write line of tenant B', async () => {
  for (const table of tables) {
    const { rows } = await testPool(app).query(`SELECT * FROM dados.${table}`);
    assert.equal(rows.length, 0, `${table}: no context`);
    assert.equal(await count({ query: t => db.admin.query(t) }, table), 2, `${table}: the administrator sees both`);
  }
  await app.withTenant(A, async s => { for (const table of tables) assert.equal(await count(s, table), 1, table); });
  for (const row of [dataset(B, 'ds-x', 1), result(B, 'res-x'), rowFilter(B, `sha256:${'b'.repeat(64)}`), connector(B, 'con-x'), importRow(B, 'imp-x', 'con-1'), ...namespaces(B)]) {
    await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('42501'));
  }
});

test('version, line and filter are immutable for application; only the result can be deleted', async () => {
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.datasets SET quality = 'unknown'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM dados.datasets')), sqlState('42501'));
  // Since DAT-101 (S3, dados/0027), renaming rewrites lineage inputs, outputs, columns and completeness. Other fields remain immutable.
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.lineage SET dataset_id = 'outro'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM dados.lineage')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.row_filters SET definition = '{}'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM dados.row_filters')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.results SET row_count = 1")), sqlState('42501'));
  await app.withTenant(A, async s => {
    const extra = result(A, 'res-apagavel');
    await s.query(extra.text, extra.values);
    assert.equal((await s.query("DELETE FROM dados.results WHERE result_id = 'res-apagavel'")).rowCount, 1);
    // DELETE without WHERE only reaches Tenant A.
    assert.equal((await s.query('DELETE FROM dados.results')).rowCount, 1);
  });
  await app.withTenant(B, async s => { assert.equal(await count(s, 'results'), 1); });
});

test('linear history: same snapshot-base (or first repeated commit) cannot be used twice', async () => {
  await app.withTenant(A, async s => {
    const first = dataset(A, 'ds-linear', 1);
    await s.query(first.text, first.values);
    const second = dataset(A, 'ds-linear', 2);
    await s.query(second.text, second.values);
  });
  // Another commit also starting from snap-1 (old base): the database refuses even if the code forgot CAS.
  const stale = dataset(A, 'ds-linear', 3, { expected: 'snap-1', snapshot: 'snap-outro', key: 'key-outro', receipt: 'rc-outro', lineage: 'ln-outro' });
  await assert.rejects(app.withTenant(A, s => s.query(stale.text, stale.values)), sqlState('23505'));
  // A second "first commit" (without basis) is also refused.
  const firstAgain = dataset(A, 'ds-linear', 3, { expected: null, snapshot: 'snap-novo', key: 'key-novo', receipt: 'rc-novo', lineage: 'ln-novo' });
  await assert.rejects(app.withTenant(A, s => s.query(firstAgain.text, firstAgain.values)), sqlState('23505'));
  // The same snapshot identifier is never reused in the dataset; neither is the same author's idempotence key.
  const reusedSnapshot = dataset(A, 'ds-linear', 3, { expected: 'snap-2', snapshot: 'snap-1', key: 'key-3b', receipt: 'rc-3b', lineage: 'ln-3b' });
  await assert.rejects(app.withTenant(A, s => s.query(reusedSnapshot.text, reusedSnapshot.values)), sqlState('23505'));
  const reusedKey = dataset(A, 'ds-linear', 3, { expected: 'snap-2', snapshot: 'snap-3', key: 'key-1', receipt: 'rc-3c', lineage: 'ln-3c' });
  await assert.rejects(app.withTenant(A, s => s.query(reusedKey.text, reusedKey.values)), sqlState('23505'));
  // The same dataset id in another tenant has its own history.
  await app.withTenant(B, async s => {
    const other = dataset(B, 'ds-linear', 1);
    await s.query(other.text, other.values);
  });
});

test('lineage exists only linked to a known commit of the same tenant', async () => {
  const unknown = lineage(A, 'ln-sem-commit', 'ds-1', 99);
  await assert.rejects(app.withTenant(A, s => s.query(unknown.text, unknown.values)), sqlState('23503'));
  // The commit exists, but only in Tenant B: the foreign key includes the tenant and does not see it from A.
  await app.withTenant(B, async s => {
    const only = dataset(B, 'ds-so-b', 1);
    await s.query(only.text, only.values);
  });
  const foreign = lineage(A, 'ln-cruzada', 'ds-so-b', 1);
  await assert.rejects(app.withTenant(A, s => s.query(foreign.text, foreign.values)), sqlState('23503'));
  // With the known commit of the Tenant himself the lineage enters.
  const known = lineage(A, 'ln-conhecida', 'ds-linear', 1);
  await app.withTenant(A, s => s.query(known.text, known.values));
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM dados.lineage WHERE lineage_id = 'ln-conhecida'")).rows[0].n, 1);
});

test('fundacao.assets: The application changes name, rating, revision and (Workspace, DAT-57) the parent, but not the type; the trash (DAT-55) changes deleted_by and trash_root_id', async () => {
  await app.withTenant(A, async s => {
    await s.query("INSERT INTO fundacao.assets (tenant_id, workspace_id, asset_id, kind, name, owner_subject_id, classification) VALUES ($1, 'ws', 'pasta-1', 'folder', 'Pasta', 'ana', 'internal'), ($1, 'ws', 'filho-1', 'dataset', 'Filho', 'ana', 'internal')", [A]);
    assert.equal((await s.query("UPDATE fundacao.assets SET name = 'Novo', classification = 'restricted', revision = revision + 1 WHERE asset_id = 'filho-1'")).rowCount, 1);
  });
  assert.equal((await app.withTenant(A, s => s.query("UPDATE fundacao.assets SET parent_id = 'pasta-1' WHERE asset_id = 'filho-1'"))).rowCount, 1);
  // Since DAT-101 (S3, fundacao/0046) the owner exchange is a mutation of the application.
  assert.equal((await app.withTenant(A, s => s.query("UPDATE fundacao.assets SET owner_subject_id = 'outro', owner_kind = 'human' WHERE asset_id = 'filho-1'"))).rowCount, 1);
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE fundacao.assets SET kind = 'folder' WHERE asset_id = 'filho-1'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("DELETE FROM fundacao.assets WHERE asset_id = 'filho-1'")), sqlState('42501'));
});

test('intake (DAT-38): nothing is deleted, which identifies the file is saved once, the state walks and coherence rules are valid in the database', async () => {
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM dados.imports')), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM dados.connectors')), sqlState('42501'));
  // Hash, name, size, format, who sent and configuration do not change; the destination and specification of the connector change only by the released columns.
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.imports SET file_sha256 = '" + 'c'.repeat(64) + "'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.imports SET config = '{}'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.connectors SET adapter = 'file'")), sqlState('42501'));
  await app.withTenant(A, async s => {
    assert.equal((await s.query("UPDATE dados.imports SET state = 'rejected', reason = 'arquivo_invalido', revision = revision + 1, updated_at = clock_timestamp() WHERE import_id = 'imp-1'")).rowCount, 1);
    assert.equal((await s.query("UPDATE dados.connectors SET revision = revision + 1, updated_at = clock_timestamp() WHERE connector_id = 'con-1'")).rowCount, 1);
  });
  // Duplicated only with the source pointed and without saving the file again; the other states always have the object in staging.
  const noOrigin = importRow(A, 'imp-d1', 'con-1', { state: 'duplicate', staged: null });
  await assert.rejects(app.withTenant(A, s => s.query(noOrigin.text, noOrigin.values)), sqlState('23514'));
  const storedDuplicate = importRow(A, 'imp-d2', 'con-1', { state: 'duplicate', duplicateOf: 'imp-1' });
  await assert.rejects(app.withTenant(A, s => s.query(storedDuplicate.text, storedDuplicate.values)), sqlState('23514'));
  const lostObject = importRow(A, 'imp-d3', 'con-1', { staged: null });
  await assert.rejects(app.withTenant(A, s => s.query(lostObject.text, lostObject.values)), sqlState('23514'));
  const good = importRow(A, 'imp-d4', 'con-1', { state: 'duplicate', duplicateOf: 'imp-1', staged: null });
  await app.withTenant(A, s => s.query(good.text, good.values));
  // Published requires snapshot and lineage; validated states require digest of accepted lines.
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.imports SET state = 'published' WHERE import_id = 'imp-1'")), sqlState('23514'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.imports SET state = 'ready' WHERE import_id = 'imp-1'")), sqlState('23514'));
  // The shipment belongs to a connector of the same tenant.
  const foreign = importRow(A, 'imp-x2', 'con-inexistente');
  await assert.rejects(app.withTenant(A, s => s.query(foreign.text, foreign.values)), sqlState('23503'));
});

test('catalog names (DAT-55): a name per dataset, a dataset by name, an existing catalogue only scheme, nothing deleted and only the name dataset changes', async () => {
  const name = (tenant: string, table: string, dataset: string, schema = 'default', catalog = 'workspace') => ({
    text: "INSERT INTO dados.table_names (tenant_id, workspace_id, catalog_name, schema_name, table_name, dataset_id, created_by) VALUES ($1, 'ws', $2, $3, $4, $5, 'ana')", values: [tenant, catalog, schema, table, dataset],
  });
  const outro = name(A, 'outra', 'ds-2');
  await app.withTenant(A, s => s.query(outro.text, outro.values));
  // Repeated name, two names dataset, nonexistent schema or catalog and name outside the rule: database refuses.
  const repetido = name(A, 'outra', 'ds-3');
  await assert.rejects(app.withTenant(A, s => s.query(repetido.text, repetido.values)), sqlState('23505'));
  const doisNomes = name(A, 'terceira', 'ds-2');
  await assert.rejects(app.withTenant(A, s => s.query(doisNomes.text, doisNomes.values)), sqlState('23505'));
  const semEsquema = name(A, 'quarta', 'ds-4', 'nao_existe');
  await assert.rejects(app.withTenant(A, s => s.query(semEsquema.text, semEsquema.values)), sqlState('23503'));
  const semCatalogo = name(A, 'quinta', 'ds-5', 'default', 'nao_existe');
  await assert.rejects(app.withTenant(A, s => s.query(semCatalogo.text, semCatalogo.values)), sqlState('23503'));
  const maiuscula = name(A, 'Pedidos', 'ds-6');
  await assert.rejects(app.withTenant(A, s => s.query(maiuscula.text, maiuscula.values)), sqlState('23514'));
  // DAT-101 (S3, dados/0027) allows deleting or renaming catalogs and schemas. Foreign keys prevent this while they contain tables.
  for (const table of ['catalogs', 'schemas']) await assert.rejects(app.withTenant(A, s => s.query(`DELETE FROM dados.${table}`)), sqlState('23503'));
  // The creator is immutable. Only DROP TABLE removes the name (DAT-55, dados/0023).
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE dados.table_names SET created_by = 'x' WHERE table_name = 'outra'")), sqlState('42501'));
  assert.equal((await app.withTenant(A, s => s.query("UPDATE dados.table_names SET dataset_id = 'ds-novo' WHERE table_name = 'outra'"))).rowCount, 1);
});
