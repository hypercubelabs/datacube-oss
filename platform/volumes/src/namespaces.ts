// Internal door of the owner Volumes. The composition calls only after authorizing DELETE of namespace.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { record } from '@datacube/audit';
import { indexRemove,indexUpsert } from '@datacube/search';
import { Refusal } from '@datacube/contracts-ts';
import { catalogBindingAccess,ownsPermissionTargetAt,decideCatalogAndAudit,operationsFor } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
type Scope={catalog:string;schema?:string};

export async function requireVolumeManager(s:TenantSession,i:ResolvedIdentity,ws:string,row:{volume_id:string;owner_subject_id:string;owner_kind:'human'|'service'|'group';revision:number;catalog_name?:string|null},ctx:{requestId:string},policy:DecideOptions){
 const resource={tenantId:s.tenantId,workspaceId:ws,kind:'volume',id:row.volume_id,version:String(row.revision)};
 if(!await catalogBindingAccess(s,i,row.catalog_name?{...resource,kind:'catalog',id:row.catalog_name}:resource,'write'))throw new Refusal(403,'forbidden');
 if(await ownsPermissionTargetAt(s,i,{workspaceId:ws,ownerKind:row.owner_kind,ownerSubjectId:row.owner_subject_id}))return;
 for(const operation of operationsFor('volume','manage')){const {decision}=await decideCatalogAndAudit(s,i,{resource,operation,purpose:i.principal.purpose},ctx,policy);if(!decision.allow||decision.rowFilterDigest!==null)throw new Refusal(403,'forbidden');}
}

export async function retireNamespaceVolumes(s:TenantSession,i:ResolvedIdentity,scope:Scope,ctx:{requestId:string;catalogScope?:{storageWorkspaceId:string};policy:DecideOptions}):Promise<string[]>{
 const ws=ctx.catalogScope?.storageWorkspaceId??i.principal.workspaceId,rows=(await s.query<{volume_id:string;owner_subject_id:string;owner_kind:'human'|'service'|'group';revision:number;deleted_at:Date|null}>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) ORDER BY volume_id FOR UPDATE',[s.tenantId,ws,scope.catalog,scope.schema??null])).rows;
 for(const row of rows)if(!row.deleted_at)await requireVolumeManager(s,i,ws,row,ctx,ctx.policy);
 for(const {volume_id:id} of rows){
  await s.query(`INSERT INTO dados.volume_cleanup(tenant_id,workspace_id,volume_id,object_key)
   SELECT $1,$2,$3,object_key FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND object_key IS NOT NULL
   UNION SELECT $1,$2,$3,p.object_key FROM dados.volume_upload_parts p JOIN dados.volume_uploads u USING(tenant_id,workspace_id,upload_id) WHERE u.tenant_id=$1 AND u.workspace_id=$2 AND u.volume_id=$3 ON CONFLICT DO NOTHING`,[s.tenantId,ws,id]);
  await s.query('DELETE FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3',[s.tenantId,ws,id]);
  await s.query('DELETE FROM dados.volume_upload_parts p USING dados.volume_uploads u WHERE p.tenant_id=u.tenant_id AND p.workspace_id=u.workspace_id AND p.upload_id=u.upload_id AND u.tenant_id=$1 AND u.workspace_id=$2 AND u.volume_id=$3',[s.tenantId,ws,id]);
  await s.query("UPDATE dados.volume_uploads SET state='aborted',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND state='open'",[s.tenantId,ws,id]);
  await s.query('UPDATE dados.volumes SET deleted_at=coalesce(deleted_at,clock_timestamp()),updated_at=clock_timestamp(),revision=revision+1,catalog_name=NULL,schema_name=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3',[s.tenantId,ws,id]);
  await indexRemove(s,{workspaceId:ws,kind:'volume',id});
  await record(s,{principal:i.principal,operation:'volume.namespace.delete',resource:{kind:'volume',id},decision:'allowed',policyVersion:'none',requestId:ctx.requestId,payload:scope});
 }
 return rows.map(r=>r.volume_id);
}

export async function reindexNamespaceVolumes(s:TenantSession,i:ResolvedIdentity,scope:Scope,ctx?:{catalogScope?:{storageWorkspaceId:string}}):Promise<void>{
 const ws=ctx?.catalogScope?.storageWorkspaceId??i.principal.workspaceId;
 const rows=(await s.query<{volume_id:string;catalog_name:string;schema_name:string;revision:number;name:string;comment:string|null;owner_subject_id:string;updated_at:Date}>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) AND deleted_at IS NULL',[s.tenantId,ws,scope.catalog,scope.schema??null])).rows;
 for(const row of rows)await indexUpsert(s,{workspaceId:ws,kind:'volume',id:row.volume_id,version:String(row.revision),title:row.name,snippet:row.comment??'volume',ownerSubjectId:row.owner_subject_id,path:row.catalog_name+'.'+row.schema_name,updatedAt:row.updated_at,sourceRevision:row.revision,authorization:{revalidateCheck:'volume'}});
}
