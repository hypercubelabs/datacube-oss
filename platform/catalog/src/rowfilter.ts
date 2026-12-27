// PolicyDecision v1 carries only rowFilterDigest. Publish policy rules using the canonical digest
// returned by registerRowFilter for a RowFilter stored in dados.row_filters.
// Deny reads for unregistered digests to prevent unfiltered access.
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { digest } from '@datacube/contracts-ts';
import type { Principal, RowFilter } from '@datacube/contracts-ts';
import { invalid, isCivilDate, isUtcTimestamp, validated } from './util.ts';

/** Logical types that filter, sort and compare in SQL (binary and geometry stay out). */
export const filterableTypes = ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp'] as const;
export type FilterableType = (typeof filterableTypes)[number];
export const isFilterable = (type: string): type is FilterableType => (filterableTypes as readonly string[]).includes(type);

/** Canon filter digest: the `rowFilterDigest` that policy rules cite. */
export const rowFilterDigest = (filter: RowFilter): string => digest(filter);

function assertDefinition(value: unknown): RowFilter {
  const filter = validated<RowFilter>('RowFilter', value, 'rowFilter');
  const type = filter.values[0]!.type;
  // All values of the same filterable type: the filter compares with a column of one type.
  if (!isFilterable(type) || filter.values.some(entry => entry.type !== type)) throw invalid('rowFilter');
  // Same rule of recording results: date or instant that PostgreSQL does not convert would cause reading to fail (503) rather
  // than deny. Refuses in the record.
  const text = (entry: unknown): string => (entry as { value: string }).value;
  if (type === 'date' && filter.values.some(entry => !isCivilDate(text(entry)))) throw invalid('rowFilter');
  if (type === 'timestamp' && filter.values.some(entry => !isUtcTimestamp(text(entry)))) throw invalid('rowFilter');
  return filter;
}

/**
 * * Registers the definition (administrative use, like publishPolicy: there is no public route) and returns the digest to the
 * rule. Re-registering the same definition is harmless. The track is saved in the same transaction.
 */
export async function registerRowFilter(session: TenantSession, context: { actor: Principal; requestId: string }, definition: unknown): Promise<{ digest: string }> {
  const filter = assertDefinition(definition);
  const filterDigest = rowFilterDigest(filter);
  await session.query(
    'INSERT INTO dados.row_filters (tenant_id, workspace_id, filter_digest, definition, created_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
    [session.tenantId, context.actor.workspaceId, filterDigest, JSON.stringify(filter), context.actor.subjectId],
  );
  await record(session, { principal: context.actor, operation: 'catalog.row_filter.register', resource: { kind: 'row-filter', id: filterDigest.slice(7, 39) }, decision: 'allowed', policyVersion: NO_POLICY, requestId: context.requestId, payload: { digest: filterDigest, column: filter.column, operator: filter.operator } });
  return { digest: filterDigest };
}

/** The registered definition for digest in workspace, or null if it does not exist. */
export async function loadRowFilter(session: TenantSession, workspaceId: string, filterDigest: string): Promise<RowFilter | null> {
  const { rows } = await session.query<{ definition: RowFilter }>('SELECT definition FROM dados.row_filters WHERE tenant_id = $1 AND workspace_id = $2 AND filter_digest = $3', [session.tenantId, workspaceId, filterDigest]);
  return rows[0]?.definition ?? null;
}
