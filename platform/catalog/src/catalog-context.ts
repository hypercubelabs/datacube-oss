import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { CanonicalCatalog } from '@datacube/policy';
import { resolveCanonicalCatalog,catalogExecutionPolicyVersion,openSharingReadState } from '@datacube/policy';
import { findMemberships } from '@datacube/identity';
import { Denied,hidden } from './outcome.ts';
import type { CatalogContext } from './runtime.ts';

export async function catalogContextCurrent(s:TenantSession,ctx:CatalogContext):Promise<boolean>{
 const c=ctx.catalogScope;if(!c)return true;
 return (await s.query('SELECT 1 FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND catalog_id=$4',[s.tenantId,c.storageWorkspaceId,c.catalogName,c.catalogId])).rows.length===1;
}

/** Only candidate origins; each hit still goes through the current policy of its catalog. */
export async function catalogSearchScope(s:TenantSession,i:ResolvedIdentity,key:Uint8Array){
 const active=new Set((await findMemberships(s,i.principal.subjectId,i.principal.workspaceId)).filter(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind).map(m=>m.workspaceId));
 const rows=(await s.query<{workspace_id:string}>(`SELECT DISTINCT c.workspace_id FROM dados.catalogs c
   LEFT JOIN dados.catalog_workspace_bindings b ON b.tenant_id=c.tenant_id AND b.catalog_id=c.catalog_id AND b.consumer_workspace_id=$2
   WHERE c.tenant_id=$1 AND (b.access IS NOT NULL OR c.isolation_mode='open' OR EXISTS(
    SELECT 1 FROM dados.open_share_catalog_bindings sb WHERE sb.tenant_id=c.tenant_id AND sb.catalog_id=c.catalog_id AND sb.consumer_workspace_id=$2 AND sb.active))`,[s.tenantId,i.principal.workspaceId])).rows;
 // DAT-248 (6a): the origin enters by the bond (or open mode), not by the membership of the person there; each hit still passes through the policy of the catalog.
 const workspaceIds=active.has(i.principal.workspaceId)?[...new Set([i.principal.workspaceId,...rows.map(r=>r.workspace_id)])].sort():[i.principal.workspaceId];
 const policyVersion=await catalogExecutionPolicyVersion(s,i,workspaceIds.map(workspaceId=>({tenantId:s.tenantId,workspaceId,kind:'catalog',id:'scope',version:'current'})),key);
 return {workspaceIds,policyVersion};
}

export async function datasetContext(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<CatalogContext|Denied>{
 if(ctx.catalogScope)return ctx;
 const ws=ctx.datasetWorkspaceId??i.principal.workspaceId;
 const local=(await s.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND kind=\'dataset\'',[s.tenantId,ws,id])).rows.length;
 if(local&&ws===i.principal.workspaceId)return ctx;
 const candidates=(await s.query<{catalog_id:string}>(`SELECT c.catalog_id FROM dados.table_names t JOIN dados.catalogs c
  ON c.tenant_id=t.tenant_id AND c.workspace_id=t.workspace_id AND c.catalog_name=t.catalog_name
  WHERE t.tenant_id=$1 AND t.dataset_id=$2 AND ($3::text IS NULL OR t.workspace_id=$3) LIMIT 2`,[s.tenantId,id,ctx.datasetWorkspaceId??null])).rows;
 // Addressless ID never silently chooses between homonymous tables from different origins.
 if(candidates.length!==1)return hidden();
 const scope=await resolveCanonicalCatalog(s,i.principal.workspaceId,candidates[0]!.catalog_id);
 return scope?{...ctx,catalogScope:scope}:hidden();
}

export async function droppedDatasetContext(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<CatalogContext|Denied>{
 const rows=(await s.query<{workspace_id:string;catalog_name:string}>(`SELECT workspace_id,catalog_name FROM dados.dropped_tables
  WHERE tenant_id=$1 AND dataset_id=$2 ORDER BY (workspace_id=$3) DESC LIMIT 2`,[s.tenantId,id,i.principal.workspaceId])).rows;
 const row=rows[0];if(!row||row.workspace_id!==i.principal.workspaceId&&rows.length!==1)return hidden();
 const scope=await resolveCanonicalCatalog(s,row.workspace_id,row.catalog_name);return scope&&scope.storageWorkspaceId===row.workspace_id?{...ctx,catalogScope:scope}:hidden();
}

/** Adapts namespace address and storage context without manufacturing another identity. */
export async function inCatalog<T>(s:TenantSession,i:ResolvedIdentity,name:string,ctx:CatalogContext,run:(canonicalName:string,context:CatalogContext)=>Promise<T>,replay?:{operation:string;key:string}):Promise<T|Denied>{
 let scope=await resolveCanonicalCatalog(s,i.principal.workspaceId,name);
 let replayRoute=false;
 if(!scope&&replay){
  const previous=(await s.query<{catalog_id:string}>(`SELECT c.catalog_id FROM fundacao.idempotency p JOIN dados.catalogs c
    ON c.tenant_id=p.tenant_id AND c.workspace_id=p.receipt->'result'->'ref'->>'workspaceId' AND c.catalog_name=p.receipt->'result'->'ref'->>'id'
    WHERE p.tenant_id=$1 AND p.subject_id=$2 AND p.operation=$3 AND p.key=$4 AND p.expires_at>clock_timestamp()`,[s.tenantId,i.principal.subjectId,replay.operation,replay.key])).rows[0];
  if(previous){scope=await resolveCanonicalCatalog(s,i.principal.workspaceId,previous.catalog_id);replayRoute=true;}
  if(!scope&&replay.operation.endsWith('.delete')){
   const receipt=(await s.query<{scope:CanonicalCatalog}>(`SELECT receipt->'catalogScope' AS scope FROM fundacao.idempotency
    WHERE tenant_id=$1 AND subject_id=$2 AND operation=$3 AND key=$4 AND expires_at>clock_timestamp()
      AND receipt->>'consumerWorkspaceId'=$5 AND (receipt->'catalogScope'->>'catalogName'=$6 OR receipt->'catalogScope'->>'publicName'=$6 OR receipt->'catalogScope'->>'catalogId'=$6)`,[s.tenantId,i.principal.subjectId,replay.operation,replay.key,i.principal.workspaceId,name])).rows[0];
   if(receipt?.scope)scope=receipt.scope;
  }
 }
 if(!scope)return hidden();
 const result=await run(replayRoute?name:scope.catalogName,{...ctx,catalogScope:scope});
 if(result instanceof Denied)return result;
 const current=await resolveCanonicalCatalog(s,i.principal.workspaceId,scope.catalogId)??scope;
 const binding=(await s.query<{access:'read_write'|'read_only'}>('SELECT access FROM dados.catalog_workspace_bindings WHERE tenant_id=$1 AND catalog_id=$2 AND consumer_workspace_id=$3',[s.tenantId,scope.catalogId,i.principal.workspaceId])).rows[0];
 const shared=!binding&&current.mode==='isolated'&&(await openSharingReadState(s,i,current.storageWorkspaceId,{catalogId:current.catalogId})).catalogs.has(current.catalogId);
 const workspaceAccess=binding?.access??(current.mode==='open'?'read_write':shared?'read_only':'none');
 const display=current.storageWorkspaceId===i.principal.workspaceId?current.catalogName:current.publicName;
 // Public projection only changes navigation names, never physical ResourceRef/snapshots.
 const project=(value:unknown):unknown=>{
  if(!value||typeof value!=='object')return value;
  const record=value as Record<string,unknown>;
  if(Array.isArray(record.items))return {...record,items:record.items.map(project)};
  if(record.catalog===scope.catalogName||record.catalog===current.catalogName)return {...record,catalog:display,catalogId:scope.catalogId};
  if(record.ref&&typeof record.ref==='object'&&(record.ref as {kind?:string}).kind==='catalog')return {...record,name:display,catalogId:scope.catalogId,publicName:current.publicName,storageWorkspaceId:scope.storageWorkspaceId,workspaceAccess};
  return value;
 };
 return project(result) as T;
}
