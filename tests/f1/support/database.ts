// PostgreSQL of the installation for the suite: the application role (datacube_app, without BYPASSRLS) does what the API does; the administrator (superuser)
// only sows what has no route (ledger), confers effects and erases what the round has created. URLs come from the installation's secret files.
import { createDatabase, enableSystemLogin, systemRole } from '../../../platform/db/src/index.ts';
import type { Database } from '../../../platform/db/src/index.ts';
import { testPool } from '../../../platform/db/src/testing.ts';
import { config, hasSecret, secret } from './config.ts';

type Pool = ReturnType<typeof testPool>;

export interface Databases {
  /** Application role, with RLS per tenant: the same path as the API. */
  app: Database;
  /** Superuser: ignores RLS. Just to sow what has no route, check effects and clean. */
  admin: Pool;
  adminDb: Database;
  close(): Promise<void>;
}

export function openDatabases(): Databases {
  const app = createDatabase({ connectionString: secret('app_database_url'), max: 8 });
  const adminDb = createDatabase({ connectionString: secret('admin_database_url'), max: 4 });
  return { app, admin: testPool(adminDb), adminDb, close: async () => { await app.close(); await adminDb.close(); } };
}

/** How many lines a table has for the tenant (adminer's query). */
export async function countRows(admin: Pool, table: string, tenantId: string): Promise<number> {
  if (!/^(fundacao|dados|operacao)\.[a-z_]+$/.test(table)) throw new RangeError('invalid table');
  return Number((await admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [tenantId])).rows[0]!.n);
}

/**
 * * The installation with F2 already has the system role login on, with the system_password secret password (the dispatcher and API scheduler enter through it). In this case the gate uses
 * ESSA password and never shuts down the login: change the password or put NOLOGIN would leave the actual dispatcher of the installation without database (defect found in DAT-52).
 */
export const installationOwnsSystemLogin = (): boolean => hasSecret('system_password');

/** Enables system role login (dispatcher finds work for it). In the installation with F2, reuse its password; without F2, use a password only for this round and `disableSystemLogin` undoes. */
export async function enableDispatcherLogin(admin: Pool, password: string): Promise<string> {
  const effective = installationOwnsSystemLogin() ? secret('system_password') : password;
  await enableSystemLogin(admin, effective);
  const url = new URL(secret('app_database_url'));
  url.username = systemRole;
  url.password = effective;
  return url.toString();
}

export async function disableSystemLogin(admin: Pool): Promise<void> {
  if (installationOwnsSystemLogin()) return;
  await admin.query(`ALTER ROLE ${systemRole} NOLOGIN PASSWORD NULL`);
}

/** Prefix of the gate test tenants: cleaning only touches tenants who start with it. */
export const tenantPrefix = 'f1gate-';

/** The test gate tenants that exist in the database (this round or rounds that died in the middle). */
export async function gateTenants(admin: Pool, round?: string): Promise<string[]> {
  const like = round ? `${tenantPrefix}%-${round}` : `${tenantPrefix}%`;
  const found = new Set<string>();
  for (const table of ['fundacao.memberships', 'fundacao.policies', 'fundacao.assets', 'fundacao.runs']) {
    for (const row of (await admin.query<{ tenant_id: string }>(`SELECT DISTINCT tenant_id FROM ${table} WHERE tenant_id LIKE $1`, [like])).rows) found.add(row.tenant_id);
  }
  return [...found].sort();
}

/**
 * * SO-ACRESCIME Tables: the cleaning of the gate never erases lines from them. The exclusion ledger (fundacao.deletion_ledger) is exported byte to the volume of the
 * installation ledger, which only grows and is compared to the database: a real backup or ledger-export that runs after a dead gate takes the test lines there, and
 * delete them from the database then leave the file forever divergent (every backup would be rejected). The lines of the f1gate-* tenants become inert
 * (the tenant and his data no longer exist).
 */
export const appendOnlyTables: ReadonlySet<string> = new Set(['fundacao.deletion_ledger']);

/**
 * * Deletes what test tenants have in the tables with tenant_id (foundation, data, operation), MENOS only-accent (appendOnlyTables). Wheel as superuser, in
 * a transaction, with the triggers off (session_replication_role = replica) for the foreign key order and the track immutability locks do not interfere:
 * only apply to tenants with the gate prefix. Give me back how many lines you've left.
 */
export async function deleteTenants(admin: Pool, tenants: string[]): Promise<number> {
  if (tenants.length === 0) return 0;
  if (tenants.some(tenant => !tenant.startsWith(tenantPrefix))) throw new RangeError('only gate test tenants can be deleted');
  const { rows } = await admin.query<{ table_schema: string; table_name: string }>(
    `SELECT c.table_schema, c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.column_name = 'tenant_id' AND c.table_schema IN ('fundacao', 'dados', 'operacao') AND t.table_type = 'BASE TABLE' ORDER BY 1, 2`);
  let removed = 0;
  // One connection only: BEGIN, SET LOCAL and DELETE need the same session.
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    for (const { table_schema, table_name } of rows) {
      if (!/^[a-z_]+$/.test(table_schema) || !/^[a-z_0-9]+$/.test(table_name)) continue;
      if (appendOnlyTables.has(`${table_schema}.${table_name}`)) continue;
      const result = await client.query(`DELETE FROM ${table_schema}.${table_name} WHERE tenant_id = ANY($1::text[])`, [tenants]);
      removed += result.rowCount ?? 0;
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  return removed;
}

export const projectName = (): string => config().project;
