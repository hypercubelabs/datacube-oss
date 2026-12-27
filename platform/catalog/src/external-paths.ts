// DAT-264 (CAT-19 and CAT-26): path in external storage covered by an external location (CAT-01), as in the reference. The managed location of
// schema asks CREATE MANAGED STORAGE and the external volume asks CREATE EXTERNAL VOLUME in external location; in Datacube both are the operation
// Location `use` (owner and admin of metastore have it). Location that the person does not read responds as nonexistent in the form field.
// The recorded paths (managed locations and external volumes) do not overlap, and read-only location does not receive managed storage.
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit } from '@datacube/policy';
import { isMetastoreAdmin } from './governed-tags.ts';
import { Denied } from './outcome.ts';

const PATH = /^s3:\/\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](\/[A-Za-z0-9_.-]+)*\/?$/;
export interface ExternalPath { url: string; locationId: string; locationName: string }
type LocationRow = { location_id: string; name: string; url: string; read_only: boolean };

/** Path without the final bar; refuses `.`/`..` and what is not s3://bucket/caminho. */
export function externalPath(value: string, field: string): string {
  const url = value.replace(/\/+$/, '');
  if (value.length > 1072 || !PATH.test(value) || url.split('/').slice(3).some(part => part === '.' || part === '..')) throw new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
  return url;
}
const within = (path: string, root: string) => path === root || path.startsWith(root.endsWith('/') ? root : root + '/');
const overlaps = (a: string, b: string) => within(a, b) || within(b, a);

/**
 * * Solves the external location that covers `value` (the most specific) and confers permission. `purpose` decides the read-only location rule.
 * Errors: 400 in the field (invalid path, no visible location covering it, read-only location for managed storage), 403 without `use`, 409
 * when the path overlaps with another already registered (managed location of schema or external live volume).
 */
export async function resolveExternalPath(s: TenantSession, i: ResolvedIdentity, workspaceId: string, value: string, purpose: 'managed' | 'volume', field: string,
  ctx: { requestId: string }, policy: { versionKey: Uint8Array }): Promise<ExternalPath | Denied> {
  const url = externalPath(value, field);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`external-data\n${s.tenantId}\n${workspaceId}`]);
  const rows = (await s.query<LocationRow>('SELECT location_id, name, url, read_only FROM dados.external_locations WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL', [s.tenantId, workspaceId])).rows;
  const location = rows.filter(r => within(url, r.url.replace(/\/+$/, ''))).sort((a, b) => b.url.length - a.url.length)[0];
  const admin = await isMetastoreAdmin(s, i);
  const can = async (operation: 'read' | 'use') => admin || (await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId, kind: 'external-location', id: location!.location_id, version: '1' }, operation, purpose: i.principal.purpose }, ctx, policy)).decision.allow;
  if (!location || !(await can('read'))) throw new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }], { message: 'No external location you can see covers this path.' });
  if (!(await can('use'))) return new Denied(403, 'forbidden');
  if (purpose === 'managed' && location.read_only) throw new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }], { message: 'This external location is read-only.' });
  const taken = (await s.query<{ path: string }>(`SELECT storage_root AS path FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND storage_root IS NOT NULL
    UNION ALL SELECT storage_location FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND storage_location IS NOT NULL AND deleted_at IS NULL`, [s.tenantId, workspaceId])).rows;
  // Managed locations can repeat between schemas (it is their storage); external volume does not divide path with anything.
  const volumes = (await s.query<{ path: string }>('SELECT storage_location AS path FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND storage_location IS NOT NULL AND deleted_at IS NULL', [s.tenantId, workspaceId])).rows;
  if ((purpose === 'volume' ? taken : volumes).some(r => overlaps(url, r.path))) throw new Refusal(409, 'revision_conflict', [{ field, reason: 'conflict' }], { message: 'This path overlaps the storage of another schema or volume.' });
  return { url, locationId: location.location_id, locationName: location.name };
}

/** Those who still use external location (schemes and external live volumes): delete the location with use is refused, as without FORCE in reference. */
export async function externalLocationInUse(s: TenantSession, workspaceId: string, locationId: string): Promise<boolean> {
  return (await s.query(`SELECT 1 FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND storage_location_id=$3
    UNION ALL SELECT 1 FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND external_location_id=$3 AND deleted_at IS NULL LIMIT 1`, [s.tenantId, workspaceId, locationId])).rowCount! > 0;
}
