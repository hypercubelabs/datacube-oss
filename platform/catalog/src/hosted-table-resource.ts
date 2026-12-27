// Internal metadata port. The Catalog resolves target, Apps never accepts client namespace.
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {catalogPermissionTarget} from './permissions.ts';
import {tableOfDataset,getTable} from './tables.ts';
import {canUseCatalog,canUseSchema} from './namespace-use.ts';
import {Denied} from './outcome.ts';
import {lockNamespace} from './namespace-lock.ts';
import type {Runtime,CatalogContext} from './runtime.ts';

export interface HostedTableCapture{datasetId:string;catalog:string;schema:string;table:string}
export async function hostedNamespaceAccess(rt:Runtime,s:TenantSession,i:ResolvedIdentity,name:{catalog:string;schema:string},ctx:CatalogContext){
 const ws=i.principal.workspaceId;
 // It also requires USE for the SP App. Jobs and pipelines retain their semantics.
 return await canUseCatalog(rt,s,i,ws,name.catalog,ctx)&&await canUseSchema(rt,s,i,ws,name.catalog,name.schema,ctx);
}
export async function hostedTableResourceTarget(s:TenantSession,ws:string,datasetId:string):Promise<HostedTableCapture|null>{
 // Same lock of moveTable/DROP and publishPolicy: the generation does not change between solving and conceder/entregar.
 await lockNamespace(s,ws);
 const target=await catalogPermissionTarget(s,ws,'dataset',datasetId);
 if(!target||target.workspaceId!==ws)return null;
 const head=(await s.query('SELECT superseded_by FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC LIMIT 1',[s.tenantId,ws,datasetId])).rows[0];
 if(!head||head.superseded_by)return null;
 const name=await tableOfDataset(s,ws,datasetId);
 return name?{datasetId,...name}:null;
}
export async function hostedTableResourceAccess(rt:Runtime,s:TenantSession,i:ResolvedIdentity,capture:HostedTableCapture,ctx:CatalogContext){
 const ws=i.principal.workspaceId,current=await hostedTableResourceTarget(s,ws,capture.datasetId);
 if(!current||current.catalog!==capture.catalog||current.schema!==capture.schema||current.table!==capture.table)return null;
 if(!await hostedNamespaceAccess(rt,s,i,current,ctx))return null;
 const table=await getTable(rt,s,i,current,ctx);
 return table instanceof Denied||table.dataset.id!==capture.datasetId?null:[current.catalog,current.schema,current.table].join('.');
}
