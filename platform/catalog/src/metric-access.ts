// Revalidate metric view sources outside the Catalog package. Resolve the canonical catalog and consumer binding
// before calling the catalog's tableAccess function. Keep dados.table_names as the single source for names.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { DecideOptions } from '@datacube/policy';
import { inCatalog } from './catalog-context.ts';
import { Denied } from './outcome.ts';
import { tableAccess } from './tables.ts';
import type { CatalogContext, Runtime } from './runtime.ts';

export async function metricSourceAccess(
  session: TenantSession,
  identity: ResolvedIdentity,
  source: string,
  policy: DecideOptions,
  context: CatalogContext,
): Promise<{ allowedColumns: string[] } | null> {
  const parts = source.split('.');
  if (parts.length !== 3 || parts.some(part => part.length === 0)) return null;
  // tableAccess/datasetAccess does not send cursor or publish snapshot. The minimum
  // runtime keeps the decision on the same path as the catalog without manufacturing SQL
  // of binding in the consumer of metrics.
  const runtime: Runtime = {
    cursorKey: new Uint8Array(32), policy, publisher: null,
    cursorTtlSeconds: 600, snapshotRetentionDays: 365,
    now: policy.now ?? (() => new Date()),
  };
  const found = await inCatalog(session, identity, parts[0]!, context, (catalog, scoped) =>
    tableAccess(runtime, session, identity, { catalog, schema: parts[1]!, table: parts[2]! }, { ...scoped, metadataOnly: true }),
  );
  if (found instanceof Denied) return null;
  return { allowedColumns: [...found.access.decision.allowedColumns] };
}
