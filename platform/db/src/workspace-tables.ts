// DAT-248 / ADR-28: inventory of tables with workspace_id (platform/db/workspace-scoped-tables.json), read in runtime.
// Guard pg `workspace-isolation-guard` proves that the file is complete and classified; who needs to go through "every table of
// workspace" (slice 5a: delete empty workspace) starts here and joins what pg_catalog shows the more, without a list by hand.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type WorkspaceTableMode = 'workspace-local' | 'metastore' | 'tenant-wide';
export interface WorkspaceTableEntry { table: string; mode: WorkspaceTableMode; reason: string }

export const workspaceScopedTablesPath = fileURLToPath(new URL('../workspace-scoped-tables.json', import.meta.url));
const tablePattern = /^[a-z_]+\.[a-z0-9_]+$/;
let cache: readonly WorkspaceTableEntry[] | undefined;

/** All inventory table in order of name. Read once per process. */
export function workspaceScopedTables(): readonly WorkspaceTableEntry[] {
  if (cache) return cache;
  const file = JSON.parse(readFileSync(workspaceScopedTablesPath, 'utf8')) as { tables: Record<string, { mode: WorkspaceTableMode; reason?: string }> };
  const entries = Object.entries(file.tables).map(([table, e]) => {
    if (!tablePattern.test(table)) throw new Error(`workspace inventory: invalid table name (${table})`);
    return { table, mode: e.mode, reason: e.reason ?? '' };
  }).sort((a, b) => a.table.localeCompare(b.table, 'en'));
  cache = Object.freeze(entries);
  return cache;
}
