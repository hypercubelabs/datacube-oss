// Bootstrap and "applied migrations" against actual PostgreSQL. Requires DATACUBE_TEST_PG_ADMIN_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadMigrations } from '@datacube/db';
import { bootstrap, createMigrationsCheck, enableAppLoginQuietly } from '../../src/index.ts';
import { createTestDb } from '../../../db/test/pg/helpers.ts';

function appUrl(adminUrl: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = 'datacube_app';
  url.password = password;
  return url.toString();
}

test('bootstrap applies migrations, enables application login and releases schema_migrations reading; repeated is no-op', async () => {
  const testDb = await createTestDb({ migrate: false });
  const password = randomBytes(18).toString('hex');
  try {
    const first = await bootstrap(testDb.adminUrl, password);
    assert.deepEqual(first.applied, loadMigrations().map(migration => migration.name));
    const second = await bootstrap(testDb.adminUrl, password);
    assert.deepEqual(second.applied, []);
    assert.equal(second.skipped.length, first.applied.length);

    const check = createMigrationsCheck({ connectionString: appUrl(testDb.adminUrl, password) });
    try {
      await check.check();
    } finally {
      await check.close();
    }
  } finally {
    await testDb.drop();
  }
});

test('migrations: pending, divergent and unknown relapse; without bootstrap the role does not read the table', async () => {
  const testDb = await createTestDb({ migrate: false });
  const password = randomBytes(18).toString('hex');
  try {
    await bootstrap(testDb.adminUrl, password);
    const connectionString = appUrl(testDb.adminUrl, password);
    const real = loadMigrations();

    const pending = createMigrationsCheck({ connectionString, expected: [...real, { name: 'fundacao/9999_futura.sql', checksum: 'a'.repeat(64) }] });
    const divergent = createMigrationsCheck({ connectionString, expected: real.map((migration, index) => (index === 0 ? { ...migration, checksum: 'b'.repeat(64) } : migration)) });
    const unknown = createMigrationsCheck({ connectionString, expected: real.slice(1) });
    try {
      await assert.rejects(pending.check(), /1 pendente/);
      await assert.rejects(divergent.check(), /1 divergente/);
      if (real.length > 0) await assert.rejects(unknown.check(), /1 desconhecida/);
    } finally {
      await Promise.all([pending.close(), divergent.close(), unknown.close()]);
    }

    // Without bootstrap GRANT the application role cannot read the control table (closed failure).
    const admin = new pg.Pool({ connectionString: testDb.adminUrl, max: 1 });
    try {
      await admin.query('REVOKE SELECT ON public.schema_migrations FROM datacube_app');
    } finally {
      await admin.end();
    }
    const denied = createMigrationsCheck({ connectionString });
    try {
      await assert.rejects(denied.check(), /permission denied/);
    } finally {
      await denied.close();
    }
  } finally {
    await testDb.drop();
  }
});

test('no control table: all pending', async () => {
  const testDb = await createTestDb({ migrate: false });
  try {
    const check = createMigrationsCheck({ connectionString: testDb.adminUrl });
    try {
      await assert.rejects(check.check(), /pendente/);
    } finally {
      await check.close();
    }
  } finally {
    await testDb.drop();
  }
});

test('password does not go to server log: log_min_error_statement is panic in session before ALTER ROLE', async () => {
  const testDb = await createTestDb({ migrate: false });
  try {
    await bootstrap(testDb.adminUrl, randomBytes(18).toString('hex'));
    const client = new pg.Client({ connectionString: testDb.adminUrl });
    await client.connect();
    const seen: string[] = [];
    const original = client.query.bind(client) as (...args: unknown[]) => Promise<pg.QueryResult>;
    (client as unknown as { query: unknown }).query = async (...args: unknown[]) => {
      const text = typeof args[0] === 'string' ? args[0] : '';
      if (/^ALTER ROLE/.test(text)) seen.push((await original('SHOW log_min_error_statement')).rows[0]!.log_min_error_statement as string);
      return original(...args);
    };
    try {
      await enableAppLoginQuietly(client, randomBytes(18).toString('hex'));
    } finally {
      await client.end();
    }
    assert.deepEqual(seen, ['panic']);
    // Outside this session the server pattern has not been changed.
    const other = new pg.Client({ connectionString: testDb.adminUrl });
    await other.connect();
    try {
      assert.notEqual((await other.query('SHOW log_min_error_statement')).rows[0]!.log_min_error_statement, 'panic');
    } finally {
      await other.end();
    }
  } finally {
    await testDb.drop();
  }
});

test('Polaris uses its own role and database. Only that role can connect. Repeating setup updates the password and the application cannot open the database', async () => {
  const testDb = await createTestDb({ migrate: false });
  const appPassword = randomBytes(18).toString('hex');
  const polarisPassword = randomBytes(18).toString('hex');
  const withDatabase = (user: string, password: string, database: string): string => {
    const url = new URL(testDb.adminUrl);
    url.username = user;
    url.password = password;
    url.pathname = `/${database}`;
    return url.toString();
  };
  try {
    const first = await bootstrap(testDb.adminUrl, appPassword, { polarisPassword });
    assert.equal(first.polarisDatabaseCreated, true);
    const polaris = new pg.Client({ connectionString: withDatabase('polaris', polarisPassword, 'polaris') });
    await polaris.connect();
    try {
      await polaris.query('CREATE SCHEMA polaris_schema');
    } finally {
      await polaris.end();
    }
    // The Datacube application does not open the Polaris database.
    const app = new pg.Client({ connectionString: withDatabase('datacube_app', appPassword, 'polaris') });
    app.on('error', () => {});
    await assert.rejects(app.connect(), /permission denied|não tem permissão|CONNECT/i);
    await app.end().catch(() => {});

    const newPassword = randomBytes(18).toString('hex');
    const second = await bootstrap(testDb.adminUrl, appPassword, { polarisPassword: newPassword });
    assert.equal(second.polarisDatabaseCreated, false);
    const again = new pg.Client({ connectionString: withDatabase('polaris', newPassword, 'polaris') });
    await again.connect();
    await again.end();
    // No Polaris password. The installation won't touch him.
    assert.equal((await bootstrap(testDb.adminUrl, appPassword)).polarisDatabaseCreated, null);
  } finally {
    const admin = new pg.Client({ connectionString: testDb.adminUrl });
    await admin.connect();
    await admin.query('DROP DATABASE IF EXISTS polaris WITH (FORCE)');
    await admin.query('DROP ROLE IF EXISTS polaris');
    await admin.end();
    await testDb.drop();
  }
});

test('catalogue bootstrap (DAT-55): Creates workspace.default and names the nameless datasets without repeating or deleting anything', async () => {
  const testDb = await createTestDb({ migrate: false });
  const password = randomBytes(18).toString('hex');
  const rows = async (sql: string) => (await testDb.admin.query(sql)).rows;
  try {
    const first = await bootstrap(testDb.adminUrl, password);
    assert.deepEqual(first.tablesNamed, []);
    assert.deepEqual((await rows("SELECT catalog_name, schema_name FROM dados.schemas WHERE tenant_id = 'installation'")), [{ catalog_name: 'workspace', schema_name: 'default' }]);
    // Old installation: datasets created without destination (one with connector, two with the same active name, one deleted).
    await testDb.admin.query("INSERT INTO fundacao.assets (tenant_id, workspace_id, asset_id, kind, name, owner_subject_id, classification) VALUES ('installation', 'default', 'ds-a', 'dataset', 'Ativo A', 'ana', 'internal'), ('installation', 'default', 'ds-b', 'dataset', 'Pedidos', 'ana', 'internal'), ('installation', 'default', 'ds-c', 'dataset', 'Pedidos', 'ana', 'internal')");
    await testDb.admin.query("INSERT INTO fundacao.assets (tenant_id, workspace_id, asset_id, kind, name, owner_subject_id, classification, deleted_at) VALUES ('installation', 'default', 'ds-x', 'dataset', 'Excluído', 'ana', 'internal', now())");
    await testDb.admin.query("INSERT INTO dados.connectors (tenant_id, workspace_id, connector_id, name, adapter, dataset_id, schema_version, classification, spec, owner_subject_id) VALUES ('installation', 'default', 'con-a', 'Orçamento Familiar 2026', 'file', 'ds-a', '1.0', 'internal', '{}', 'ana')");
    const second = await bootstrap(testDb.adminUrl, password);
    assert.deepEqual([...second.tablesNamed].sort(), ['ds-a', 'ds-b', 'ds-c']);
    const names = await rows("SELECT table_name, dataset_id FROM dados.table_names WHERE tenant_id = 'installation' ORDER BY dataset_id");
    assert.deepEqual(names, [{ table_name: 'orcamento_familiar_2026', dataset_id: 'ds-a' }, { table_name: 'pedidos', dataset_id: 'ds-b' }, { table_name: 'pedidos_2', dataset_id: 'ds-c' }]);
    // Impotent: nothing new, nothing changes; a named dataset is never renamed.
    assert.deepEqual((await bootstrap(testDb.adminUrl, password)).tablesNamed, []);
    assert.deepEqual(await rows("SELECT table_name, dataset_id FROM dados.table_names WHERE tenant_id = 'installation' ORDER BY dataset_id"), names);
    assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'catalog.table.name'"))[0].n, 3);
    assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.assets WHERE kind = 'dataset'"))[0].n, 4);
  } finally {
    await testDb.drop();
  }
});

test('backfill repair (DAT-55): the published dataset gets the base name; the unpublished and the name chosen by the person does not hold or change', async () => {
  const testDb = await createTestDb({ migrate: false });
  const password = randomBytes(18).toString('hex');
  const q = (sql: string, values: unknown[] = []) => testDb.admin.query(sql, values);
  try {
    await bootstrap(testDb.adminUrl, password);
    for (const id of ['u1', 'u2', 'pub', 'vu', 'vpub']) await q("INSERT INTO fundacao.assets (tenant_id, workspace_id, asset_id, kind, name, owner_subject_id, classification) VALUES ('installation', 'default', $1::text, 'dataset', $1::text, 'ana', 'internal')", [id]);
    for (const id of ['pub', 'vpub']) {
      await q(`INSERT INTO dados.datasets (tenant_id, workspace_id, dataset_id, version_no, schema_def, format, snapshot_id, snapshot_digest, producer_run_id, attempt_id, fencing_token, idempotency_key, commit_digest, validated_output_digest, receipt_id, lineage_id, classification, owner_subject_id, quality, retention, physical_binding, committed_by)
        VALUES ('installation', 'default', $1::text, 1, '{"columns":[],"schemaVersion":"v1"}', 'iceberg', 'snap-' || $1::text, $2, 'run', 'att', 1, 'k', $2, $2, 'rc-' || $1::text, 'ln-' || $1::text, 'internal', 'ana', 'passed', '{}', '{}', 'svc')`, [id, `sha256:${'a'.repeat(64)}`]);
    }
    // Status of the defect: without publication they were left with the base and _2 (named by the backfill, with the mark on the track); the published one was left with _3. In `vendas` the names are of the person (without mark).
    const names: Array<[string, string]> = [['pedidos', 'u1'], ['pedidos_2', 'u2'], ['pedidos_3', 'pub'], ['vendas', 'vu'], ['vendas_2', 'vpub']];
    for (const [table, id] of names) await q("INSERT INTO dados.table_names (tenant_id, workspace_id, catalog_name, schema_name, table_name, dataset_id, created_by) VALUES ('installation', 'default', 'workspace', 'default', $1, $2, 'ana')", [table, id]);
    for (const id of ['u1', 'u2', 'pub']) await q("INSERT INTO fundacao.audit (tenant_id, workspace_id, subject_id, operation, resource_kind, resource_id, decision, policy_version, request_id, payload_digest) VALUES ('installation', 'default', 'system-installer', 'catalog.table.name', 'dataset', $1, 'allowed', 'none', 'r', $2)", [id, `sha256:${'b'.repeat(64)}`]);
    const read = async () => (await q("SELECT table_name, dataset_id FROM dados.table_names WHERE tenant_id = 'installation' ORDER BY table_name")).rows.map(row => `${row.table_name}=${row.dataset_id}`);
    const fixed = await bootstrap(testDb.adminUrl, password);
    assert.deepEqual(fixed.tablesNamed, ['pub']);
    assert.deepEqual(await read(), ['pedidos=pub', 'pedidos_2=u2', 'pedidos_3=u1', 'vendas=vu', 'vendas_2=vpub']);
    const renames = (await q("SELECT resource_id FROM fundacao.audit WHERE operation = 'catalog.table.rename' ORDER BY resource_id")).rows.map(row => row.resource_id);
    assert.deepEqual(renames, ['pub', 'u1']);
    // Impotent: nothing changes again.
    assert.deepEqual((await bootstrap(testDb.adminUrl, password)).tablesNamed, []);
    assert.deepEqual(await read(), ['pedidos=pub', 'pedidos_2=u2', 'pedidos_3=u1', 'vendas=vu', 'vendas_2=vpub']);
    assert.equal((await q("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'catalog.table.rename'")).rows[0].n, 2);
  } finally {
    await testDb.drop();
  }
});
