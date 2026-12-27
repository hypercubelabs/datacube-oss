// DAT-248 (ONT-05): automations that accompany objects of a type (members saved by the object id). Platform code, without policy: ontology
// only uses counting to refuse the exchange of Primary key as an automation guard current ids.
import type { TenantSession } from '@datacube/db';

export async function automationsWatchingType(session: TenantSession, workspaceId: string, typeId: string): Promise<number> {
  const { rows } = await session.query<{ n: number }>(
    'SELECT count(DISTINCT automation_id)::int AS n FROM acoes.automate_members WHERE tenant_id=$1 AND workspace_id=$2 AND left(object_id, length($3)) = $3',
    [session.tenantId, workspaceId, `${typeId}:`]);
  return rows[0]!.n;
}
