import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { CatalogService } from '@datacube/catalog';
import { Denied } from '@datacube/catalog';

export async function describePipeline(s: TenantSession, i: ResolvedIdentity, id: string, ctx: {requestId:string}, catalog: CatalogService) {
  const asset = await catalog.getAsset(s,i,id,ctx);
  if (asset instanceof Denied || asset.kind !== 'pipeline') return null;
  const exists = await s.query(`SELECT 1 FROM transformacao.pipelines WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3
    UNION ALL SELECT 1 FROM transformacao.declarative_pipelines WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3 AND NOT deleted
    UNION ALL SELECT 1 FROM transformacao.visual_preparations WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3 LIMIT 1`,[s.tenantId,i.principal.workspaceId,id]);
  if (!exists.rowCount) return null;
  const placed = await catalog.describeWorkspaceEntry(s,i,id,'pipeline',ctx);
  return placed instanceof Denied ? null : placed;
}
