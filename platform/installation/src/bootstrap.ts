// Installation bootstrap (running once by `datacube up`, idempotent): applies migrations, enables application
// role login with secret password and grants to role the reading of migration control table (used by
// /readyz). Uses the migrating role (superuser); the API never receives this credential.
import pg from 'pg';
import { appRole, createDatabase, enableAppLogin, enableSystemLogin, migrate } from '@datacube/db';
import type { MigrateResult } from '@datacube/db';
import { provisionPolarisDatabase } from './polaris-db.ts';
import { upgradeAdminPolicies } from './admin-policies.ts';
import { upgradeUsersTess } from './users-tess.ts';
import { backfillOwnerReads } from './owner-reads.ts';
import { backfillOwnerTypeReads } from './owner-type-reads.ts';
import { bootstrapCatalog } from './catalog-names.ts';
import { bootstrapWorkspace } from './workspace.ts';
import { ensureDefaultWorkspace } from '@datacube/identity';
import { backfillInstallationAdmin } from './installation-admin.ts';
import { migrateLegacyAlerts } from '@datacube/alerts';
import type { LegacyAlertMigration } from '@datacube/alerts';

export interface BootstrapResult extends MigrateResult {
  appLoginEnabled: true;
  /** true when Polaris database has just been created; null when the installation does not use storage (no password). */
  polarisDatabaseCreated: boolean | null;
  /** installation-admin-* policies that have won new operation in this execution (old installations); empty if nothing has changed. */
  adminPoliciesUpdated: string[];
  /** DAT-179: installation administrator (role), granted the old installation by track proof; `exists` if already there was, `no_proof` if the trail proves no one (nothing is granted). */
  installationAdmin: 'granted' | 'exists' | 'no_proof';
  /** Datasets created by the intake that won the owner reading grant in this execution (ADR-26). */
  ownerReadsGranted: string[];
  /** Unnamed datasets that won `workspace.default.<nome>` in this execution (DAT-55). */
  tablesNamed: string[];
  workspace: { homesCreated: string[]; queryFilesCreated: string[]; sampleFilesRetired: string[]; dashboardFilesMoved: string[]; trashPurged: string[]; sharedDefaultsPublished: boolean; usersGroupAdded: string[] };
  /** DAT-248 (E6-22): Legacy alerts converted into the alert with SQL itself in this execution; `kept` are those that could not convert (keep working). */
  legacyAlerts: LegacyAlertMigration;
}

/**
 * * Enables the login of the application role without leaving the password in the PostgreSQL log. With the server
 * pattern (log_min_error_statement = error), a ALTER ROLE ... PASSWORD '<password>' that fails is recorded INTEIRO in the container log,
 * and the same goes for the parameters of SELECT format() that precedes it. SET is only valid for this session (and requires superuser,
 * which is the migrating role); the compact profile composition also fixes the value on the server.
 */
export async function enableAppLoginQuietly(client: pg.Client, appPassword: string): Promise<void> {
  await client.query("SET log_min_error_statement = 'panic'");
  await enableAppLogin(client, appPassword);
}

export async function bootstrap(adminUrl: string, appPassword: string, options: { polarisPassword?: string; systemPassword?: string } = {}): Promise<BootstrapResult> {
  const result = await migrate(adminUrl);
  const admin = new pg.Client({ connectionString: adminUrl });
  admin.on('error', () => {});
  await admin.connect();
  let polarisDatabaseCreated: boolean | null = null;
  try {
    await enableAppLoginQuietly(admin, appPassword);
    if (options.systemPassword) await enableSystemLogin(admin, options.systemPassword);
    // appRole is contained in the code (never external input); identifiers do not accept parameter.
    await admin.query(`GRANT SELECT ON public.schema_migrations TO ${appRole}`);
    if (options.polarisPassword !== undefined) polarisDatabaseCreated = (await provisionPolarisDatabase(admin, options.polarisPassword)).created;
  } finally {
    await admin.end();
  }
  // Old installations: completes admin grants by the normal path (new version + audit). Without admin, does nothing.
  const db = createDatabase({ connectionString: adminUrl, max: 1 });
  let adminPoliciesUpdated: string[];
  let installationAdmin: BootstrapResult['installationAdmin'];
  let ownerReadsGranted: string[];
  let tablesNamed: string[];
  let workspace: BootstrapResult['workspace'];
  let legacyAlerts: LegacyAlertMigration;
  try { adminPoliciesUpdated = await db.withTenant('installation', upgradeAdminPolicies); ownerReadsGranted = await db.withTenant('installation', backfillOwnerReads); await db.withTenant('installation', backfillOwnerTypeReads); await db.withTenant('installation', upgradeUsersTess); await db.withTenant('installation', session => ensureDefaultWorkspace(session, 'bootstrap')); tablesNamed = await db.withTenant('installation', bootstrapCatalog); workspace = await db.withTenant('installation', bootstrapWorkspace); installationAdmin = await db.withTenant('installation', backfillInstallationAdmin); legacyAlerts = await db.withTenant('installation', session => migrateLegacyAlerts(session)); } finally { await db.close(); }
  return { ...result, appLoginEnabled: true, polarisDatabaseCreated, adminPoliciesUpdated, installationAdmin, ownerReadsGranted, tablesNamed, workspace, legacyAlerts };
}
