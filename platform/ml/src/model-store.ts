import type {ResourceRef,RegisteredModel,RegisteredModelVersion} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
export interface ModelRow {
 model_id:string;registry:'catalog'|'workspace';namespace_ref:ResourceRef;namespace_generation:string;catalog_name:string|null;schema_name:string|null;folder_id:string|null;
 name:string;owner_subject_id:string;created_by:string;created_at:Date;updated_at:Date;revision:number;description:string;tags:RegisteredModel['tags'];deleted_at:Date|null;deployment_job_id:string|null;
}
export interface VersionRow {model_id:string;version_no:number;source_ref:ResourceRef;artifact_ref:ResourceRef;artifact_digest:string;signature:RegisteredModelVersion['signature'];description:string;tags:RegisteredModelVersion['tags'];created_by:string;created_at:Date;deployment_job_id:string|null;deployment_run_id:string|null;}
export async function modelRow(s:TenantSession,ws:string,id:string,lock=false){return (await s.query<ModelRow>(`SELECT * FROM tess.registered_models m WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=m.tenant_id AND l.workspace_id=m.workspace_id AND l.resource_kind='registered-model' AND l.resource_id=m.model_id)${lock?' FOR UPDATE':''}`,[s.tenantId,ws,id])).rows[0]??null;}
export async function versionRow(s:TenantSession,ws:string,id:string,number:number){return (await s.query<VersionRow>('SELECT * FROM tess.registered_model_versions WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND version_no=$4',[s.tenantId,ws,id,number])).rows[0]??null;}
export const modelRef=(tenantId:string,workspaceId:string,row:ModelRow):ResourceRef=>({tenantId,workspaceId,kind:'registered-model',id:row.model_id,version:'r'+row.revision});
export const versionRef=(tenantId:string,workspaceId:string,row:VersionRow):ResourceRef=>({tenantId,workspaceId,kind:'registered-model-version',id:row.model_id,version:'v'+row.version_no});
export async function modelDto(s:TenantSession,ws:string,row:ModelRow,location:string,canEdit:boolean):Promise<RegisteredModel>{
 const aliases=(await s.query<{name:string;version:number}>('SELECT alias_name AS name,version_no AS version FROM tess.registered_model_aliases WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 ORDER BY alias_key',[s.tenantId,ws,row.model_id])).rows;
 const count=(await s.query<{n:number}>('SELECT count(*)::int AS n FROM tess.registered_model_versions WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,row.model_id])).rows[0]!.n;
 return {ref:modelRef(s.tenantId,ws,row),registry:'catalog',namespace:row.namespace_ref,location,name:row.name,ownerSubjectId:row.owner_subject_id,createdBy:row.created_by,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),revision:row.revision,description:row.description,tags:row.tags,aliases,versionCount:count,deletedAt:row.deleted_at?.toISOString()??null,canEdit};
}
