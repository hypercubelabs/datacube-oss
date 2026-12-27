// The federal consultation port (DAT-248, CON-05, Warehouse Federation). The consultation service finds the tables cited by name; when one of them is
// foreign table (foreign catalog), the execution does not go to DuckDB (the sandbox has no network): it goes to the database worker, by implementing the
// from this port in @datacube/ingestion (foreign-catalog-service.ts), with pushdown of a single SELECT. Here only the contract between the two.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { Denied } from '@datacube/catalog';
import type { ResourceRef } from '@datacube/contracts-ts';
import type { Outcome, SubmitResult } from '@datacube/runs';
import { Refusal } from '@datacube/contracts-ts';
import type { QueriesContext } from './service.ts';
import { findTableReferences } from './sqlnames.ts';
import { isSystemTable } from './system-tables.ts';

export interface ForeignTableName { catalog: string; schema: string; table: string }

export interface FederatedQueries {
  /** Is the name (already catalog related to the editor's context) a foreign table in a catalogue that exists for the person? No reading policy. */
  lookup(session: TenantSession, identity: ResolvedIdentity, name: ForeignTableName, context: QueriesContext): Promise<boolean>;
  /** SELECT in the foreign table plus USE CATALOG and USE SCHEMA; Denied as in the common tables (404, or the 403 of the missing privilege). */
  access(session: TenantSession, identity: ResolvedIdentity, name: ForeignTableName, context: QueriesContext): Promise<Denied | null>;
  /** Admits run `federated-query` in the database worker; the result exits at GET /v1/results/{id run}, as in the other queries. */
  run(session: TenantSession, identity: ResolvedIdentity, input: { sql: string; table: ForeignTableName; query: ResourceRef }, idempotencyKey: string, context: QueriesContext): Promise<Outcome<SubmitResult>>;
}

/** First word command of the text; after `WITH x AS (...)`, the first word outside the brackets of the CTEs (DELETE, INSERT...). */
export function leadingVerb(sql: string): string {
  const text = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const first = /^\s*([A-Za-z]+)/.exec(text)?.[1]?.toLowerCase() ?? '';
  if (first !== 'with') return first;
  let depth = 0, quote: string | null = null;
  for (let i = 4; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === '(') depth += 1;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[A-Za-z]/.test(c) && !/[A-Za-z0-9_]/.test(text[i - 1] ?? ' ')) {
      const word = /^[A-Za-z]+/.exec(text.slice(i))![0].toLowerCase();
      if (['select', 'insert', 'update', 'delete', 'merge', 'drop', 'alter', 'truncate', 'create', 'replace'].includes(word)) return word;
    }
  }
  return 'with';
}

/** Full name of a SQL reference by the editor context (workspace.default standard), the same resolveNames rule. */
export const qualifiedName = (parts: string[], sqlContext: { catalog?: string; schema?: string }): ForeignTableName => ({
  catalog: parts.length === 3 ? parts[0]! : (sqlContext.catalog ?? 'workspace'),
  schema: parts.length >= 2 ? parts[parts.length - 2]! : (sqlContext.schema ?? 'default'),
  table: parts[parts.length - 1]!,
});

/**
 * * The foreign table that the text quotes, or null when it does not mention any. Citing a foreigner along with another table (foreign or otherwise)
 * is refused: the federation pushes a SELECT to a database; joints with lakehouse do not exist here (nor in the reference without copying the data).
 */
export async function federatedTarget(federated: FederatedQueries, session: TenantSession, identity: ResolvedIdentity, sql: string, sqlContext: { catalog?: string; schema?: string }, context: QueriesContext): Promise<ForeignTableName | null> {
  const names = new Map<string, ForeignTableName>();
  const add = (parts: string[]) => { const name = qualifiedName(parts, sqlContext); names.set(`${name.catalog}.${name.schema}.${name.table}`, name); };
  for (const reference of findTableReferences(sql)) {
    if (reference.quotedSingle || isSystemTable(reference.parts) || reference.parts.length > 3) continue;
    add(reference.parts);
  }
  // Writing (INSERT INTO, UPDATE, DELETE FROM, DROP TABLE, MERGE INTO...): the target does not come after FROM/JOIN; finding it here is what allows you to refuse
  // writing in the foreign catalog with the right message, rather than letting it move on to the local engine.
  const verb = leadingVerb(sql);
  if (['insert', 'update', 'delete', 'merge', 'drop', 'alter', 'truncate', 'create', 'replace'].includes(verb)) {
    const ident = String.raw`(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)`;
    for (const match of sql.matchAll(new RegExp(String.raw`\b(?:into|update|table|from|join)\s+(${ident}(?:\s*\.\s*${ident}){0,2})`, 'gi'))) {
      const parts = match[1]!.split('.').map(part => { const text = part.trim(); return text.startsWith('"') ? text.slice(1, -1) : text.toLowerCase(); });
      if (!['select', 'values', 'set', 'where'].includes(parts[parts.length - 1]!)) add(parts);
    }
  }
  let found: ForeignTableName | null = null;
  for (const name of names.values()) if (await federated.lookup(session, identity, name, context)) { found = name; break; }
  if (found && names.size > 1) throw new Refusal(422, 'capability_unsupported', [{ field: 'body.sql', reason: 'unsupported' }], { errorClass: 'unsupported_statement', message: '[FOREIGN_TABLE_QUERY_UNSUPPORTED] A federated query reads one foreign table at a time; joins with other tables are not pushed down.' });
  return found;
}
