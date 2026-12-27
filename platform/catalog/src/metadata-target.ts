import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import type { MetadataTarget, PermissionKind } from '@datacube/policy';
import { resolveCanonicalCatalog } from '@datacube/policy';
import { catalogPermissionTarget } from './permissions.ts';
import { touchTableMetadata } from './table-details.ts';
import { checkTagAssignments } from './governed-tags.ts';

/** Column identity is dataset#column. The public name can be changed or reused by another table. */
export async function catalogMetadataTarget(s:TenantSession,ws:string,kind:string,id:string):Promise<MetadataTarget|null> {
  if (kind==='column') {
    const parts=id.split('.'), stable=id.indexOf('#');
    const name=stable<0 && parts.length>=4 ? parts.slice(0,3) : null;
    const dataset=stable>=0?id.slice(0,stable):null, column=stable>=0?id.slice(stable+1):parts.slice(3).join('.');
    if (!column || !dataset && !name) return null;
    if(name){const scope=await resolveCanonicalCatalog(s,ws,name[0]!);if(!scope)return null;ws=scope.storageWorkspaceId;name[0]=scope.catalogName;}
    else if(dataset){const target=await catalogPermissionTarget(s,ws,'dataset',dataset);if(!target)return null;ws=target.workspaceId??ws;}
    const row=(await s.query<{dataset_id:string;catalog_name:string;schema_name:string}>(`SELECT dataset_id,catalog_name,schema_name FROM dados.table_names
      WHERE tenant_id=$1 AND workspace_id=$2 AND (($3::text IS NOT NULL AND dataset_id=$3) OR ($3::text IS NULL AND catalog_name=$4 AND schema_name=$5 AND table_name=$6))`,[s.tenantId,ws,dataset,name?.[0]??null,name?.[1]??null,name?.[2]??null])).rows[0];
    if(!row)return null;
    const target=await catalogPermissionTarget(s,ws,'dataset',row.dataset_id);
    return target?.columns.includes(column)?{...target,id:row.dataset_id,storageId:`${row.dataset_id}#${column}`,requiredColumn:column,tagParents:[{kind:'catalog',id:row.catalog_name},{kind:'schema',id:`${row.catalog_name}.${row.schema_name}`}],
      validateTags:(i,tags,p,c)=>checkTagAssignments(s,i,p,'column',`${row.dataset_id}#${column}`,tags,c,ws),
      lockTags:async()=>{await s.query('SELECT 1 FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 FOR UPDATE',[s.tenantId,ws,row.dataset_id]);},
      projectTags:async (tags,actor,at)=>{await s.query(`INSERT INTO dados.table_column_metadata(tenant_id,workspace_id,catalog_name,schema_name,table_name,column_name,tags,revision)
        SELECT tenant_id,workspace_id,catalog_name,schema_name,table_name,$4,$5::text[],2 FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3
        ON CONFLICT(tenant_id,workspace_id,catalog_name,schema_name,table_name,column_name) DO UPDATE SET tags=EXCLUDED.tags,revision=dados.table_column_metadata.revision+1,updated_at=clock_timestamp()`,[s.tenantId,ws,row.dataset_id,column,tags]);await touchTableMetadata(s,ws,row.dataset_id,actor.subjectId,at);}}:null;
  }
  const target=await catalogPermissionTarget(s,ws,kind as PermissionKind,id);
  if(!target)return null;
  ws=target.workspaceId??ws;id=target.id??id;
  const parents:Array<{kind:string;id:string}>=[];
  if(kind==='schema')parents.push({kind:'catalog',id:id.split('.')[0]!});
  if(kind==='dataset'){
    const row=(await s.query<{catalog_name:string;schema_name:string}>('SELECT catalog_name,schema_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[s.tenantId,ws,id])).rows[0];
    if(row)parents.push({kind:'catalog',id:row.catalog_name},{kind:'schema',id:`${row.catalog_name}.${row.schema_name}`});
  }
  return {...target,storageId:id,tagParents:parents,
    validateTags:(i,tags,p,c)=>checkTagAssignments(s,i,p,kind,id,tags,c,ws),
    lockTags:async()=>{await withWorkspaceScope(s,ws,()=>s.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 FOR UPDATE',[s.tenantId,ws,id]));if(kind==='dataset')await s.query('SELECT 1 FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 FOR UPDATE',[s.tenantId,ws,id]);},
    projectTags:async (tags,actor,at)=>{
      if(kind==='dataset'){await s.query('UPDATE dados.table_names SET tags=$4,metadata_revision=metadata_revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[s.tenantId,ws,id,tags]);await touchTableMetadata(s,ws,id,actor.subjectId,at);}
      else if(['notebook','app','query'].includes(kind))await s.query('UPDATE fundacao.assets SET tags=$4,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[s.tenantId,ws,id,tags]);
    }};
}
