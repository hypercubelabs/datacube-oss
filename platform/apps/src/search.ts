import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';

/** Metadata of Owner Applications, after the current policy and inheritance of the asset. */
export async function searchAppKind(s: TenantSession, i: ResolvedIdentity, id: string, ctx: {requestId:string}, catalog: Pick<CatalogService,'getAsset'>): Promise<'dashboard'|'operational'|'analysis'|null> {
 if(i.delegate||await catalog.getAsset(s,i,id,ctx) instanceof Denied)return null;
 const kind=(await s.query<{kind:string}>("SELECT draft->>'kind' AS kind FROM aplicacoes.applications WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3",[s.tenantId,i.principal.workspaceId,id])).rows[0]?.kind;
 return kind==='dashboard'||kind==='operational'||kind==='analysis'?kind:null;
}
/** Edit order: Document Applications before the active Catalog. No change of kind during certification. */
export async function lockDashboardCertification(s:TenantSession,i:ResolvedIdentity,id:string,ctx:{requestId:string},catalog:Pick<CatalogService,'getAsset'>):Promise<boolean>{
 if(i.delegate||await catalog.getAsset(s,i,id,ctx) instanceof Denied)return false;
 return (await s.query<{kind:string}>("SELECT draft->>'kind' AS kind FROM aplicacoes.applications WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 FOR UPDATE",[s.tenantId,i.principal.workspaceId,id])).rows[0]?.kind==='dashboard';
}
