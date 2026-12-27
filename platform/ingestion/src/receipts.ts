// Read dados.imports as IngestionReceipt records individually or in lists. Before returning receipts, call pipeline.settle
// to reconcile completed runs so uploads cannot remain in validating when a notification is missing.
import { Denied, hidden, loadRowFilter } from '@datacube/catalog';
import { assertValid } from '@datacube/contracts-ts';
import type { IngestionPage, IngestionReceipt } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';

import type { ConnectorRow, ImportRow } from './model.ts';
import { collectPage, decodeCursor, pageLimit } from './pagination.ts';
import { settle } from './pipeline.ts';
import { authorize, connectorKind, resourceOf } from './runtime.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { importColumns, loadImport,loadConnector } from './store.ts';
import { noReadAccess, receiptOf, viewOf } from './view.ts';
import type { ReaderView } from './view.ts';

/** The audited read decision on the destination dataset limits the columns, rows and counts visible in the receipt. */
export async function readerView(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, datasetId: string, context: IngestionContext): Promise<ReaderView> {
  const workspaceId = identity.principal.workspaceId;
  const decision = await authorize(rt, session, identity, resourceOf(session, workspaceId, 'dataset', datasetId), 'read', context);
  if (decision instanceof Denied) return noReadAccess;
  if (decision.rowFilterDigest === null) return viewOf(decision, null);
  const rowFilter = await loadRowFilter(session, workspaceId, decision.rowFilterDigest);
  // Unregistered line filter: closed failure (nothing of the contents appears).
  return rowFilter ? viewOf(decision, rowFilter) : noReadAccess;
}

export async function receiptFor(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: ImportRow, connector: ConnectorRow, context: IngestionContext): Promise<IngestionReceipt> {
  const view = await readerView(rt, session, identity, row.target_dataset_id ?? row.dataset_id, context);
  return receiptOf(session, row, connector, view);
}

export async function getReceipt(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, importId: string, context: IngestionContext): Promise<IngestionReceipt | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = await loadImport(session, workspaceId, importId);
  if (!row) return hidden();
  const connector = await loadConnector(session, workspaceId, row.connector_id);
  if (!connector||!await rt.catalog.datasetHead(session,workspaceId,connector.dataset_id)) return hidden();
  const decision = await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, connector.connector_id), 'read', context);
  if (decision instanceof Denied) return decision;
  const settled = await settle(rt, session, identity, row, context);
  return receiptFor(rt, session, identity, settled, connector, context);
}

export async function listReceipts(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: { connector?: string; limit?: number; cursor?: string }, context: IngestionContext): Promise<IngestionPage> {
  const workspaceId = identity.principal.workspaceId;
  const limit = pageLimit(query.limit);
  // A read-by-connector decision in the request (not one per line).
  const readable = new Map<string, ConnectorRow | null>();
  const connectorOf = async (id: string): Promise<ConnectorRow | null> => {
    if (!readable.has(id)) {
      const connector = await loadConnector(session, workspaceId, id);
      const decision = connector ? await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, id), 'read', context) : null;
      readable.set(id, connector && !(decision instanceof Denied)&&await rt.catalog.datasetHead(session,workspaceId,connector.dataset_id) ? connector : null);
    }
    return readable.get(id) ?? null;
  };
  const { accepted, next } = await collectPage<ImportRow>(
    limit, query.cursor === undefined ? null : decodeCursor(query.cursor),
    async (after, size) => (await session.query<ImportRow>(
      `SELECT ${importColumns} FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND ($6::text IS NULL OR connector_id = $6)
          AND ($3::timestamptz IS NULL OR (created_at, import_id) < ($3, $4))
        ORDER BY created_at DESC, import_id DESC LIMIT $5`,
      [session.tenantId, workspaceId, after?.createdAt ?? null, after?.id ?? null, size, query.connector ?? null])).rows,
    row => ({ createdAt: row.created_at, id: row.import_id }),
    async row => (await connectorOf(row.connector_id)) !== null,
  );
  const items: IngestionReceipt[] = [];
  for (const row of accepted) {
    const connector = (await connectorOf(row.connector_id))!;
    items.push(await receiptFor(rt, session, identity, await settle(rt, session, identity, row, context), connector, context));
  }
  return assertValid<IngestionPage>('IngestionPage', { items, nextCursor: next });
}
