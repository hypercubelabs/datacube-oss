// Catalog, schema and table names (DAT-55), such as Datacube Catalog: lowercase, digits and `_`, starting with letter or digit, up to 63 characters.
// The v1 contracts (TableDestination, CatalogRequest) and CHECK constraints on dados.catalogs, dados.schemas and dados.table_names use this pattern.
import { Refusal } from '@datacube/contracts-ts';

export const namePattern = /^[a-z0-9][a-z0-9_]{0,62}$/;
export const defaultCatalog = 'workspace';
export const defaultSchema = 'default';

export const isTableName = (value: unknown): value is string => typeof value === 'string' && namePattern.test(value);

/** Any text (connector name, file name) -> valid table name: no accent, tiny, `_` in place of the rest, without `_` in the tips; empty turns `tabela`. */
export function normalizeTableName(text: string): string {
  const base = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 63).replace(/_+$/, '');
  return base === '' ? 'tabela' : base;
}

/** Free name among those already used: the name itself or `<nome>_2`, `<nome>_3`... (up to 63 characters). */
export function uniqueTableName(wanted: string, taken: ReadonlySet<string>): string {
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; ; n += 1) {
    const suffix = `_${n}`;
    const candidate = `${wanted.slice(0, 63 - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function assertName(value: unknown, field: string): string {
  if (!isTableName(value)) throw new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
  return value;
}

/** Schema policy resource ID in `<catalog>.<schema>` format. */
export const schemaResourceId = (catalog: string, schema: string): string => `${catalog}.${schema}`;
