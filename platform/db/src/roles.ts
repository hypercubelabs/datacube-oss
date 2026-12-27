// Base roles. Migration fundacao/0001 creates roles without LOGIN; application credentials are
// provided outside of the migrations (installation bootstrap), never in versioned SQL.
import type pg from 'pg';

export const appRole = 'datacube_app';
export const foundationOwnerRole = 'fundacao_owner';
/** System role (fundacao/0006, ADR-20 decision 7): reads the execution schedule of all tenants, only SELECT in agenda columns. */
export const systemRole = 'datacube_system';

async function enableLogin(admin: Pick<pg.Pool, 'query'>, role: string, password: string): Promise<void> {
  if (password.length < 16) throw new Error(`${role} paper password too short`);
  // format(%L) escapes the literal on the server; the final SQL never goes through local concatenation.
  const { rows } = await admin.query<{ sql: string }>("SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS sql", [role, password]);
  await admin.query(rows[0]!.sql);
}

export function enableAppLogin(admin: Pick<pg.Pool, 'query'>, password: string): Promise<void> {
  return enableLogin(admin, appRole, password);
}

/** Enables system role login. The credentials are different than the application and only gets dispatcher/reconciliador. */
export function enableSystemLogin(admin: Pick<pg.Pool, 'query'>, password: string): Promise<void> {
  return enableLogin(admin, systemRole, password);
}
