// Polaris database on the same PostgreSQL server as the installation: a proper role (`polaris`, login) owner of a own database (`polaris`),
// which no one else opens. Polaris creates and manages his schema; Datacube does not read or write there.
// Run during bootstrap as the migration role. If the role and database already exist, synchronize the password with the secret.
import type pg from 'pg';

export const polarisRole = 'polaris';
export const polarisDatabase = 'polaris';

/** Create or synchronize the Polaris role and database. Return whether this call created the database. */
export async function provisionPolarisDatabase(admin: pg.Client, password: string): Promise<{ created: boolean }> {
  if (password.length < 16) throw new Error('Polaris paper password too short');
  // The failed command cannot go to the PostgreSQL log with the password inside (even care for the application role).
  await admin.query("SET log_min_error_statement = 'panic'");
  const hasRole = ((await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [polarisRole])).rowCount ?? 0) > 0;
  // format(%I/%L) escapes on the server; fixed words come from code, never external input.
  const { rows } = await admin.query<{ sql: string }>(`SELECT format('${hasRole ? 'ALTER' : 'CREATE'} ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS sql`, [polarisRole, password]);
  await admin.query(rows[0]!.sql);
  const hasDatabase = ((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [polarisDatabase])).rowCount ?? 0) > 0;
  // CREATE DATABASE does not run within transaction: the client executes each command out of block (autocommit).
  if (!hasDatabase) await admin.query(`CREATE DATABASE ${polarisDatabase} OWNER ${polarisRole}`);
  // Only the owner (and superuser) opens the database: the application of Datacube and any other role is left out.
  await admin.query(`REVOKE ALL ON DATABASE ${polarisDatabase} FROM PUBLIC`);
  return { created: !hasDatabase };
}
