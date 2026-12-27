// Each owner reads and authorizes his own ledger.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { RunListingItem } from '@datacube/contracts-ts';
import type { RequestContext } from './deps.ts';
export interface ListingPosition { at: string; id: string; kind: string }
export interface ListingWindow { from: string; to: string }
export interface ListingCandidate { position: ListingPosition; read(): Promise<RunListingItem | null> }
export interface RunListingSource {
  kind: string;
  scan(s: TenantSession, i: ResolvedIdentity, after: ListingPosition | null, window: ListingWindow, limit: number, c: RequestContext): Promise<ListingCandidate[]>;
  get(s: TenantSession, i: ResolvedIdentity, id: string, c: RequestContext): Promise<RunListingItem | null>;
  cancel?(s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, c: RequestContext): Promise<RunListingItem>;
}
// $1 tenant, $2 workspace, $3 instant, $4 ID, $5 kind, $6 limit, $7/$8 window.
// Same precision and collation of merge. kind is literal internal, never HTTP input.
export function listingWhere(id: string, kind: string): string {
  return `tenant_id=$1 AND workspace_id=$2 AND created_at >= $7::timestamptz AND created_at <= $8::timestamptz
    AND ($3::timestamptz IS NULL OR (date_trunc('milliseconds',created_at),${id} COLLATE "C",'${kind}' COLLATE "C") < ($3::timestamptz,$4::text COLLATE "C",$5::text COLLATE "C"))
    ORDER BY date_trunc('milliseconds',created_at) DESC,${id} COLLATE "C" DESC LIMIT $6`;
}
export const listingArgs = (s: TenantSession, i: ResolvedIdentity, p: ListingPosition | null, w: ListingWindow, limit: number) => [s.tenantId,i.principal.workspaceId,p?.at??null,p?.id??null,p?.kind??null,limit,w.from,w.to];
