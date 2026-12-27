// Internal register of owner Functions. There is no creation route: item 10 integrations
// are still disabled. Future owners vinculam/desvinculam in the transaction of the
// definition itself, by this port, without writing tables from another group.
import type { TenantSession } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';
export interface FunctionConsumerBinding { kind: 'action' | 'workshop' | 'logic' | 'agent'; id: string; name: string; version: string; resourceKind: string }
export async function bindFunctionConsumer(s: TenantSession, workspaceId: string, functionId: string, binding: FunctionConsumerBinding): Promise<void> {
  const fn = (await s.query<{ status: string }>('SELECT status FROM ontologia.functions WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3 FOR UPDATE', [s.tenantId, workspaceId, functionId])).rows[0];
  if (!fn || fn.status !== 'active') throw new Refusal(409, 'invalid_transition');
  await s.query(`INSERT INTO ontologia.function_consumers(tenant_id,workspace_id,function_id,consumer_kind,consumer_id,consumer_name,resource_kind,version)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(tenant_id,workspace_id,function_id,consumer_kind,consumer_id)
    DO UPDATE SET version=EXCLUDED.version,consumer_name=EXCLUDED.consumer_name,notice=NULL`, [s.tenantId, workspaceId, functionId, binding.kind, binding.id, binding.name, binding.resourceKind, binding.version]);
}
export async function unbindFunctionConsumer(s: TenantSession, workspaceId: string, functionId: string, kind: string, id: string): Promise<void> {
  await s.query('SELECT function_id FROM ontologia.functions WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3 FOR UPDATE', [s.tenantId, workspaceId, functionId]);
  await s.query('DELETE FROM ontologia.function_consumers WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3 AND consumer_kind=$4 AND consumer_id=$5', [s.tenantId, workspaceId, functionId, kind, id]);
}
/** The consumer owner reads by the same link. It does not change version. */
export async function functionConsumerNotices(s: TenantSession, workspaceId: string, kind: string, id: string): Promise<{ functionId: string; version: string; notice: string | null }[]> {
  return (await s.query<{functionId:string;version:string;notice:string|null}>('SELECT function_id AS "functionId",version,notice FROM ontologia.function_consumers WHERE tenant_id=$1 AND workspace_id=$2 AND consumer_kind=$3 AND consumer_id=$4', [s.tenantId, workspaceId, kind, id])).rows;
}
