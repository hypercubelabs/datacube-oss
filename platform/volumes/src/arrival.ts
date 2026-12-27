// DAT-278 (JOB-04): Volumes owner port for the Jobs "File start" trigger.
// Read volume files only from dados.volume_entries under the current policy of the user running the job.
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decide } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { assertVolumePath } from './paths.ts';

export interface VolumeArrival { volumeId: string; path: string; newest: Date | null; files: number }

/** Solve /Volumes/<catalogue>/<schema>/<volume>[/<pasta>] and return the moment of the most recent file in the folder and subfolders. Absent
 * volume, deleted or without reading for identity answers 404, without revealing which one of the three. */
export async function volumeArrival(s: TenantSession, i: ResolvedIdentity, url: string, policy: DecideOptions): Promise<VolumeArrival> {
  const match = /^\/Volumes\/([^/]+)\/([^/]+)\/([^/]+)(?:\/(.*?))?\/?$/.exec(url);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'trigger.url', reason: 'invalid' }]);
  const [, catalog, schema, name, rest] = match;
  const path = rest ? assertVolumePath(rest) : '';
  const volume = (await s.query<{ volume_id: string }>('SELECT volume_id FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND name=$5 AND deleted_at IS NULL',
    [s.tenantId, i.principal.workspaceId, catalog, schema, name])).rows[0];
  if (!volume) throw new Refusal(404, 'not_found');
  const decision = await decide(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'volume', id: volume.volume_id, version: 'current' }, operation: 'read', purpose: i.principal.purpose }, policy);
  if (!decision.allow || decision.rowFilterDigest !== null) throw new Refusal(404, 'not_found');
  const row = (await s.query<{ newest: Date | null; files: number }>("SELECT max(updated_at) AS newest, count(*)::int AS files FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND entry_kind='file' AND starts_with(path,$4)",
    [s.tenantId, i.principal.workspaceId, volume.volume_id, path ? `${path}/` : ''])).rows[0]!;
  return { volumeId: volume.volume_id, path, newest: row.newest, files: row.files };
}
