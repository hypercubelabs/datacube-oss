// "Applied Migrations": compares what the database registered in public.schema_migrations with the files of this
// version of the code. It is the condition of /readyz: API with database behind code (pending), divergent (checksum changed)
// or ahead of it (unknown migration) does not receive traffic.
import pg from 'pg';
import { loadMigrations } from '@datacube/db';
import type { Migration } from '@datacube/db';

export interface MigrationState {
  pending: string[];
  divergent: string[];
  unknown: string[];
  ok: boolean;
}

export function compareMigrations(expected: Pick<Migration, 'name' | 'checksum'>[], recorded: Array<{ name: string; checksum: string }>): MigrationState {
  const byName = new Map(recorded.map(row => [row.name, row.checksum]));
  const files = new Map(expected.map(migration => [migration.name, migration.checksum]));
  const pending = expected.filter(migration => !byName.has(migration.name)).map(migration => migration.name);
  const divergent = expected.filter(migration => byName.has(migration.name) && byName.get(migration.name) !== migration.checksum).map(migration => migration.name);
  const unknown = recorded.filter(row => !files.has(row.name)).map(row => row.name);
  return { pending, divergent, unknown, ok: pending.length === 0 && divergent.length === 0 && unknown.length === 0 };
}

export interface MigrationsCheckOptions {
  connectionString: string;
  /** Expected migrations; default: platform/db/migrations files. */
  expected?: Pick<Migration, 'name' | 'checksum'>[];
}

/**
 * * Readiness check of migrations. Uses a pool of a connection (reading of a control table, no tenant
 * data) to not depend on withTenant. The application role needs SELECT in
 * public.schema_migrations (granted by the installation bootstrap).
 */
export function createMigrationsCheck(options: MigrationsCheckOptions): { name: string; check(): Promise<void>; close(): Promise<void> } {
  const expected = options.expected ?? loadMigrations();
  const pool = new pg.Pool({ connectionString: options.connectionString, max: 1, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 2_000, statement_timeout: 2_000 });
  pool.on('error', () => {});
  return {
    name: 'migrations',
    async check() {
      let rows: Array<{ name: string; checksum: string }>;
      try {
        ({ rows } = await pool.query<{ name: string; checksum: string }>('SELECT name, checksum FROM public.schema_migrations'));
      } catch (error) {
        // Control table still nonexistent (42P01): nothing was applied.
        if ((error as { code?: string }).code === '42P01') rows = [];
        else throw error;
      }
      const state = compareMigrations(expected, rows);
      if (!state.ok) throw new Error(`migrations out of sync: ${state.pending.length} pendente(s), ${state.divergent.length} divergente(s), ${state.unknown.length} desconhecida(s)`);
    },
    close: () => pool.end(),
  };
}
