import type { TenantSession } from '@datacube/db';

/** The same order of policy publication; serializes names and enumeration of children. */
export async function lockNamespace(s: TenantSession, ws: string): Promise<void> {
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${s.tenantId}\nmetastore`]);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${s.tenantId}\n${ws}`]);
}
