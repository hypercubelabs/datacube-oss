// Versioned migrations: platform/db/migrations/<group>/NNNN_nome.sql.
// Control table public.schema_migrations (name, checksum SHA-256, applied_at).
// Repeated = no-op; changed checksum or missing applied file = fatal error before applying any pending.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { matchesTranslatedMigration } from './migration-translation.ts';

/** Order of application between groups: Foundation first; the others depend on it. */
export const migrationGroups = [
  'fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao',
  'aplicacoes_dashboards',
  'jobs',
  'alerts',
] as const;
export const defaultMigrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const fileName = /^(\d{4}[a-z]?)_[a-z0-9_]+\.sql$/;
// Advisory lock key that serializes competing migration runners (instances rising together).
const lockKey = '4846527001';

export interface Migration {
  /** Stable name recorded in the control table: `<group>/<file>`. */
  name: string;
  group: string;
  sql: string;
  checksum: string;
}

export class MigrationChecksumError extends Error {
  readonly migration: string;
  constructor(migration: string) {
    super(`checksum changed for applied migration: ${migration}`);
    this.name = 'MigrationChecksumError';
    this.migration = migration;
  }
}
export class MigrationMissingError extends Error {
  readonly migration: string;
  constructor(migration: string) {
    super(`missing file for applied migration: ${migration}`);
    this.name = 'MigrationMissingError';
    this.migration = migration;
  }
}
export class MigrationLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationLayoutError';
  }
}

/** SHA-256 of SQL normalized to LF so Windows checkouts produce the same value. */
export function checksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

export function loadMigrations(dir: string = defaultMigrationsDir): Migration[] {
  const entries = readdirSync(dir).filter(name => statSync(`${dir}/${name}`).isDirectory());
  const unknown = entries.filter(name => !(migrationGroups as readonly string[]).includes(name));
  if (unknown.length) throw new MigrationLayoutError(`unknown migration group: ${unknown.join(', ')}`);
  const migrations: Migration[] = [];
  for (const group of migrationGroups) {
    if (!entries.includes(group)) continue;
    const files = readdirSync(`${dir}/${group}`).sort();
    const numbers = new Set<string>();
    for (const file of files) {
      const match = fileName.exec(file);
      if (!match) throw new MigrationLayoutError(`invalid migration filename: ${group}/${file}`);
      const number = match[1]!;
      if (numbers.has(number)) throw new MigrationLayoutError(`duplicate migration number: ${group}/${number}`);
      numbers.add(number);
      const sql = readFileSync(`${dir}/${group}/${file}`, 'utf8');
      migrations.push({ name: `${group}/${file}`, group, sql, checksum: checksum(sql) });
    }
  }
  return migrations;
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export async function migrate(connection: string | pg.ClientConfig, options: { dir?: string } = {}): Promise<MigrateResult> {
  const migrations = loadMigrations(options.dir);
  const client = new pg.Client(typeof connection === 'string' ? { connectionString: connection } : connection);
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [lockKey]);
    await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);
    const { rows } = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM public.schema_migrations');
    const recorded = new Map(rows.map(row => [row.name, row.checksum]));
    const known = new Map(migrations.map(migration => [migration.name, migration]));
    // Full check before applying any pending: divergent database receives nothing new.
    for (const [name, sum] of recorded) {
      const migration = known.get(name);
      if (!migration) throw new MigrationMissingError(name);
      if (migration.checksum !== sum && !matchesTranslatedMigration(name, sum, migration.checksum)) {
        throw new MigrationChecksumError(name);
      }
    }
    const result: MigrateResult = { applied: [], skipped: [] };
    for (const migration of migrations) {
      if (recorded.has(migration.name)) {
        result.skipped.push(migration.name);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query('INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)', [migration.name, migration.checksum]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      result.applied.push(migration.name);
    }
    return result;
  } finally {
    await client.end();
  }
}
