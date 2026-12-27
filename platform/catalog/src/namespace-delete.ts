import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { digest,Refusal } from '@datacube/contracts-ts';
import { record } from '@datacube/audit';
import { authorize,resourceRef,catalogWorkspace } from './runtime.ts';
import { catalogBindingAccess } from '@datacube/policy';
import { catalogContextCurrent } from './catalog-context.ts';
import type { Runtime,CatalogContext } from './runtime.ts';
import { Denied,hidden } from './outcome.ts';
import { lockNamespace } from './namespace-lock.ts';
import { loadCatalog,loadSchema } from './namespaces.ts';
import { beginIdempotent,finishIdempotent } from './idempotency.ts';
import { requireNamespaceManager,retireNamespaceReferences,resetNamespaceLineage } from './namespace-governance.ts';
import type { NamespaceScope } from './namespace-governance.ts';
import { dropTable } from './dropped-tables.ts';

export async function deleteNamespace(rt:Runtime,s:TenantSession,i:ResolvedIdentity,scope:NamespaceScope,expected:number,key:string,force:boolean,ctx:CatalogContext):Promise<{deleted:true;volumeIds:string[];storageWorkspaceId?:string}|Denied>{
 const ws=catalogWorkspace(i,ctx),kind=scope.schema?'schema':'catalog',id=scope.catalog+(scope.schema?'.'+scope.schema:''),operation='catalog.'+kind+'.delete',payload=digest({ws,scope,expected,force,...(ws!==i.principal.workspaceId?{consumerWorkspaceId:i.principal.workspaceId}:{})});
 await s.query('SAVEPOINT namespace_delete');
 try{
  if(!Number.isSafeInteger(expected)||expected<1)throw new Refusal(400,'invalid_schema');
  await lockNamespace(s,ws);
  if(await loadCatalog(s,ws,scope.catalog)&&!await catalogContextCurrent(s,ctx)){await s.query('RELEASE SAVEPOINT namespace_delete');return hidden();}
  if(await loadCatalog(s,ws,scope.catalog)&&!await catalogBindingAccess(s,i,resourceRef(s,ws,'catalog',scope.catalog),'write'))throw new Refusal(403,'forbidden');
  const started=await beginIdempotent<{deleted:true;volumeIds:string[];storageWorkspaceId?:string}>(s,i.principal.subjectId,operation,key,payload);
  if(started.replay){await s.query('RELEASE SAVEPOINT namespace_delete');return started.replay;}
  const row=scope.schema?await loadSchema(s,ws,scope.catalog,scope.schema):await loadCatalog(s,ws,scope.catalog);
  if(!row){await s.query('RELEASE SAVEPOINT namespace_delete');return hidden();}
  const read=await authorize(rt,s,i,resourceRef(s,ws,kind,id),'read',ctx);
  if(read instanceof Denied){await s.query('RELEASE SAVEPOINT namespace_delete');return read;}
  await requireNamespaceManager(rt,s,i,kind,id,ctx,kind==='schema');
  if(row.metadata_revision!==expected)throw new Refusal(409,'revision_conflict');
  for(const dependent of rt.namespaceDependents?.values()??[])await dependent.beforeDelete(s,i,scope,force,{...ctx,namespacePolicyVersion:read.policyVersion});
  const params=[s.tenantId,ws,scope.catalog,scope.schema??null];
  const tables=(await s.query<{catalog_name:string;schema_name:string;table_name:string;metadata_revision:number;dataset_id:string}>('SELECT * FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) ORDER BY dataset_id',params)).rows;
  const hasSchemas=!scope.schema&&(await s.query('SELECT 1 FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 LIMIT 1',params.slice(0,3))).rowCount;
  const volumes=(await s.query<{volume_id:string;deleted_at:Date|null}>('SELECT volume_id,deleted_at FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4)',params)).rows;
  if(!force&&(hasSchemas||tables.length||volumes.some(v=>v.deleted_at===null)))throw new Refusal(409,'revision_conflict',[{field:'force',reason:'required'}]);
  if(volumes.length&&!rt.namespaceVolumes)throw new Refusal(503,'dependency_unavailable');
  for(const table of tables){
   const result=await dropTable(rt,s,i,{catalog:table.catalog_name,schema:table.schema_name,table:table.table_name},table.metadata_revision,'cascade-'+digest({operation,key,id:table.dataset_id}).slice(7),ctx,{scope,policyVersion:read.policyVersion});
   if(result instanceof Denied)throw result.refusal;
  }
  const volumeIds=rt.namespaceVolumes?await rt.namespaceVolumes.retire(s,i,scope,{...ctx,policy:rt.policy}):[];
  await s.query('UPDATE dados.dropped_tables SET namespace_deleted_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) AND namespace_deleted_at IS NULL',params);
  await resetNamespaceLineage(s,ws,tables.map(t=>t.dataset_id));
  await retireNamespaceReferences(s,i,scope,ctx);
  await s.query('DELETE FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4)',params);
  if(!scope.schema)await s.query('DELETE FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3',params.slice(0,3));
  const result={deleted:true as const,volumeIds,...(ws!==i.principal.workspaceId?{storageWorkspaceId:ws}:{})};
  await record(s,{principal:i.principal,operation,resource:{kind,id},decision:'allowed',policyVersion:read.policyVersion,requestId:ctx.requestId,payload:{force,tables:tables.length,volumes:volumeIds.length}});
  await finishIdempotent(s,i.principal.subjectId,operation,key,payload,result,ctx.catalogScope?{catalogScope:ctx.catalogScope,consumerWorkspaceId:i.principal.workspaceId}:undefined);
  await s.query('RELEASE SAVEPOINT namespace_delete');return result;
 }catch(error){
  if(!(error instanceof Refusal))throw error;
  await s.query('ROLLBACK TO SAVEPOINT namespace_delete');await s.query('RELEASE SAVEPOINT namespace_delete');
  await record(s,{principal:i.principal,operation,resource:{kind,id},decision:'denied',policyVersion:'none',requestId:ctx.requestId,payload:{code:error.code}});
  return new Denied(error.status,error.code,error.details);
 }
}
