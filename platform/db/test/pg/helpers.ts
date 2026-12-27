// Database test helpers. Require a disposable PostgreSQL and an administrator role:
//   DATACUBE_TEST_PG_ADMIN_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres
// Each test creates the database itself (CREATE DATABASE) and removes it at the end. The roles are from
// the cluster, so the test files run in series (--test-concurrency=1). Between processes (two suites, or two workstrees,
// in the same PostgreSQL) the series comes from an advisory lock in the maintenance database: without it, a swap suite
// datacube_app password in the middle of the other and simultaneous GRANT fails with "tuple concurrently updated".
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { appRole, createDatabase, loadMigrations, enableAppLogin, enableSystemLogin, migrate, systemRole, type Database } from '../../src/index.ts';

export const tables = ['memberships', 'policies', 'audit', 'outbox', 'idempotency', 'deletion_ledger', 'revocations', 'bootstrap_tokens', 'search_index', 'assets', 'versions', 'engines', 'compute_pools', 'artifacts', 'runs', 'run_attempts', 'secrets'] as const;
/** Tables of a schema according to migrations (CREATE TABLE schema.tabela in any db/migrations/<pasta>/*.sql, because Alerts and other areas create tables in neighboring schemas), alphabetical order: the list does not age when a new table enters. */
export function migrationTables(schema: string): string[] {
  const root = fileURLToPath(new URL('../../migrations/', import.meta.url));
  const found = new Set<string>();
  for (const folder of readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
    for (const file of readdirSync(root + folder.name).filter(name => name.endsWith('.sql'))) {
      for (const match of readFileSync(`${root}${folder.name}/${file}`, 'utf8').matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_]+)\.([a-z_]+)/g)) if (match[1] === schema) found.add(match[2]!);
    }
  }
  return [...found].sort();
}
/** Prepares the folder of an upgrade test: takes out each indicated migration and the following from the same group, which may depend on it. So the database "before" is that of an old installation of truth, and a new migration does not break the test. */
/** Returns, in the order of the migration runners, what remained outside: that is what the upgrade should apply. */
export function removeMigrationsFrom(dir: string, names: readonly string[]): string[] {
  const removed = new Set<string>();
  for (const name of names) {
    const [group, file] = name.split('/') as [string, string];
    for (const later of readdirSync(`${dir}/${group}`).filter(entry => entry >= file)) {
      rmSync(`${dir}/${group}/${later}`);
      removed.add(`${group}/${later}`);
    }
  }
  return loadMigrations().map(migration => migration.name).filter(name => removed.has(name));
}
/** Policies per tenant of each table: every present expression (USING and WITH CHECK) uses app.tenant_id; a read-only or write-only policy also counts. */
export const tenantPoliciesSql = `(SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid
         AND (p.polqual IS NOT NULL OR p.polwithcheck IS NOT NULL)
         AND (p.polqual IS NULL OR pg_get_expr(p.polqual, p.polrelid) LIKE '%app.tenant_id%')
         AND (p.polwithcheck IS NULL OR pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%app.tenant_id%')) AS tenant_policies`;
export const digestA = `sha256:${'a'.repeat(64)}`;
export const digestB = `sha256:${'b'.repeat(64)}`;

export function adminUrl(): string {
  const url = process.env.DATACUBE_TEST_PG_ADMIN_URL;
  if (!url) throw new Error('set DATACUBE_TEST_PG_ADMIN_URL with a disposable PostgreSQL (see platform/README.md)');
  return url;
}

function withDatabase(base: string, database: string, user?: string, password?: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  if (user) url.username = user;
  if (password) url.password = password;
  return url.toString();
}

export interface TestDb {
  name: string;
  /** URL of the admin role pointing to the test database. */
  adminUrl: string;
  /** Administrator Pool (superuser: ignores RLS; use only to prepare and check). */
  admin: pg.Pool;
  /** System Role URL (datacube_system): Read the execution schedule on all tenants. */
  systemUrl: string;
  /** Creates access to the application's role (without BYPASSRLS, not owner). */
  openApp(max?: number): Database;
  /** With `migrate: false`, it releases the application and system login after the test applies migrations. */
  enableLogins(): Promise<void>;
  drop(): Promise<void>;
}

// Fixed lock cluster key for the database tests; the process holds a connection while having test benches open.
const clusterLockKey = 7_172_196;
let clusterLock: { client: pg.Client; holders: number } | null = null;
let clusterLockPending: Promise<void> | null = null;
async function acquireClusterLock(): Promise<void> {
  while (clusterLockPending) await clusterLockPending;
  if (clusterLock) { clusterLock.holders++; return; }
  clusterLockPending = (async () => {
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    try { await client.query('SELECT pg_advisory_lock($1)', [clusterLockKey]); } catch (error) { await client.end(); throw error; }
    // The lock connection does not hold the live process: test that forgets drop() ends and the lock drops with the connection.
    (client as unknown as { connection?: { stream?: { unref?: () => void } } }).connection?.stream?.unref?.();
    clusterLock = { client, holders: 1 };
  })();
  try { await clusterLockPending; } finally { clusterLockPending = null; }
}
async function releaseClusterLock(): Promise<void> {
  if (!clusterLock || --clusterLock.holders > 0) return;
  const { client } = clusterLock;
  clusterLock = null;
  // The lock socket was released from the event loop (unref) in the acquisition. Without reconnecting, `end()` expects an end that never
  // arrives when there is no other living handle left, and node:test cancels the test ("Promise resolution is still hanging...").
  (client as unknown as { connection?: { stream?: { ref?: () => void } } }).connection?.stream?.ref?.();
  await client.end();
}

export async function createTestDb(options: { migrate?: boolean } = {}): Promise<TestDb> {
  await acquireClusterLock();
  try {
    return await openTestDb(options);
  } catch (error) {
    await releaseClusterLock();
    throw error;
  }
}

async function openTestDb(options: { migrate?: boolean }): Promise<TestDb> {
  const name = `dc_test_${randomBytes(6).toString('hex')}`;
  const maintenance = new pg.Client({ connectionString: adminUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE ${name}`);
  } finally {
    await maintenance.end();
  }
  const url = withDatabase(adminUrl(), name);
  const admin = new pg.Pool({ connectionString: url, max: 4 });
  const password = randomBytes(18).toString('hex');
  const systemPassword = randomBytes(18).toString('hex');
  const apps: Database[] = [];
  let dropped = false;
  if (options.migrate !== false) {
    await migrate(url);
    await enableAppLogin(admin, password);
    await enableSystemLogin(admin, systemPassword);
  }
  return {
    name,
    adminUrl: url,
    systemUrl: withDatabase(adminUrl(), name, systemRole, systemPassword),
    admin,
    async enableLogins() {
      await enableAppLogin(admin, password);
      await enableSystemLogin(admin, systemPassword);
    },
    openApp(max = 4) {
      const db = createDatabase({ connectionString: withDatabase(adminUrl(), name, appRole, password), max });
      apps.push(db);
      return db;
    },
    async drop() {
      if (dropped) return;
      dropped = true;
      for (const db of apps) await db.close();
      await admin.end();
      const client = new pg.Client({ connectionString: adminUrl() });
      await client.connect();
      try {
        await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await client.end();
        await releaseClusterLock();
      }
    },
  };
}

export type Table = (typeof tables)[number];

/** INSERT valid from a row in the table to the tenant; `tag` makes the keys unique between calls. */
export function rowFor(table: Table, tenant: string, tag: string): { text: string; values: unknown[] } {
  switch (table) {
    case 'memberships':
      return { text: "INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind) VALUES ($1, 'ws', $2, 'human')", values: [tenant, `ana-${tag}`] };
    case 'policies':
      return { text: "INSERT INTO fundacao.policies (tenant_id, workspace_id, policy_id, policy_version, subject_kind, subject_id, resource_kind, operations) VALUES ($1, 'ws', $2, 1, 'human', 'ana', 'dataset', ARRAY['read'])", values: [tenant, `pol-${tag}`] };
    case 'audit':
      return { text: "INSERT INTO fundacao.audit (tenant_id, workspace_id, subject_id, operation, resource_kind, resource_id, decision, policy_version, request_id, payload_digest) VALUES ($1, 'ws', 'ana', 'read', 'dataset', $2, 'allowed', 'v1', $3, $4)", values: [tenant, `ds-${tag}`, `req-${tag}`, digestA] };
    case 'outbox':
      return { text: "INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload) VALUES ($1, 'ws', $2, 1, 'dataset.created', 'cause-1', 'corr-1', '{}')", values: [tenant, `ds-${tag}`] };
    case 'idempotency':
      return { text: "INSERT INTO fundacao.idempotency (tenant_id, subject_id, operation, key, payload_digest, receipt) VALUES ($1, 'ana', 'create', $2, $3, '{}')", values: [tenant, `k-${tag}`, digestA] };
    case 'deletion_ledger':
      return { text: "INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, 'ws', 'dataset', $2, 'user_request')", values: [tenant, `ds-${tag}`] };
    case 'revocations':
      return { text: "INSERT INTO fundacao.revocations (tenant_id, kind, reference_hash, subject_id, reason, expires_at) VALUES ($1, 'jti', $2, 'ana', 'administrative', clock_timestamp() + interval '1 hour')", values: [tenant, `sha256:${tag.padEnd(64, '0').slice(0, 64).replace(/[^a-f0-9]/g, 'c')}`] };
    case 'bootstrap_tokens':
      return { text: "INSERT INTO fundacao.bootstrap_tokens (tenant_id, token_hash, workspace_id, expires_at) VALUES ($1, $2, 'ws', clock_timestamp() + interval '1 hour')", values: [tenant, `sha256:${tag.padEnd(64, '0').slice(0, 64).replace(/[^a-f0-9]/g, 'c')}`] };
    case 'search_index':
      return { text: "INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision) VALUES ($1, 'ws', 'dataset', $2, 'v1', 'Vendas', 'Tabela de vendas', 1)", values: [tenant, `ds-${tag}`] };
    case 'assets':
      return { text: "INSERT INTO fundacao.assets (tenant_id, workspace_id, asset_id, kind, name, owner_subject_id, classification) VALUES ($1, 'ws', $2, 'dataset', 'Vendas', 'ana', 'internal')", values: [tenant, `as-${tag}`] };
    case 'versions':
      // Depends on the asset 'as-seed' (seen before, in the order of `tables`); the version and branch vary with the tag.
      return { text: "INSERT INTO fundacao.versions (tenant_id, workspace_id, asset_id, version_no, branch, state, manifest_digest, created_by) VALUES ($1, 'ws', 'as-seed', $2, $3, 'draft', $4, 'ana')", values: [tenant, tag === 'seed' ? 1 : 2, `b-${tag}`, digestA] };
    case 'engines':
      return { text: "INSERT INTO fundacao.engines (tenant_id, workspace_id, engine_id, capabilities) VALUES ($1, 'ws', $2, '{}')", values: [tenant, `eng-${tag}`] };
    case 'compute_pools':
      // Depends on the eng-seed engine (sow before, in the order of `tables`).
      return { text: "INSERT INTO fundacao.compute_pools (tenant_id, workspace_id, pool_id, engine_id, state, max_concurrent_runs, max_queued_runs, budget) VALUES ($1, 'ws', $2, 'eng-seed', 'ready', 2, 10, '{}')", values: [tenant, `pool-${tag}`] };
    case 'artifacts':
      return { text: "INSERT INTO fundacao.artifacts (tenant_id, workspace_id, artifact_id, version, kind, manifest) VALUES ($1, 'ws', $2, '1', 'runtime', '{}')", values: [tenant, `art-${tag}`] };
    case 'runs':
      // Depends on the engine and pool 'seed'; the run of each tag is new.
      return { text: "INSERT INTO fundacao.runs (tenant_id, workspace_id, run_id, state, engine_id, pool_id, subject_id, spec, spec_digest, request_id, trace_id, queued_at) VALUES ($1, 'ws', $2, 'queued', 'eng-seed', 'pool-seed', 'ana', '{}', $3, 'req-1', 'trace-1', clock_timestamp())", values: [tenant, `run-${tag}`, digestA] };
    case 'run_attempts':
      // Depends on the run run-seed. Terminal status: two attempts of the same run cannot be alive at the same time.
      return { text: "INSERT INTO fundacao.run_attempts (tenant_id, workspace_id, run_id, attempt_id, number, fencing_token, state, issued_at, heartbeat_at, expires_at, deadline_at, finished_at) VALUES ($1, 'ws', 'run-seed', $2, $3::int, $3::bigint, 'failed', clock_timestamp(), clock_timestamp(), clock_timestamp(), clock_timestamp(), clock_timestamp())", values: [tenant, `att-${tag}`, tag === 'seed' ? 1 : 2] };
    case 'secrets':
      return { text: "INSERT INTO fundacao.secrets (tenant_id, workspace_id, provider, secret_id, revision, key_id, nonce, ciphertext, created_by) VALUES ($1, 'ws', 'local', $2, '1', '0123456789abcdef', decode(repeat('00', 12), 'hex'), decode(repeat('00', 32), 'hex'), 'ana')", values: [tenant, `sec-${tag}`] };
  }
}

/** A line in each Foundation table for the tenant (tag 'seed'), recorded by the application role. */
export async function seedTenant(db: Database, tenant: string): Promise<void> {
  await db.withTenant(tenant, async s => {
    for (const table of tables) {
      const row = rowFor(table, tenant, 'seed');
      await s.query(row.text, row.values);
    }
  });
}
