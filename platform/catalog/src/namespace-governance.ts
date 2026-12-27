import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { digest, Refusal } from '@datacube/contracts-ts';
import { decideCatalogAndAudit, catalogBindingAccess, operationsFor, ownsPermissionTarget, publishPolicy } from '@datacube/policy';
import { findMemberships } from '@datacube/identity';
import { indexRemove, indexUpsert } from '@datacube/search';
import { catalogPermissionTarget } from './permissions.ts';
import { bumpGovernance, isMetastoreAdmin } from './governed-tags.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { catalogWorkspace } from './runtime.ts';
import { loadAsset, syncAssetIndex } from './assets.ts';

export type NamespaceScope = { catalog: string; schema?: string };
export interface NamespaceVolumes {
  retire(s: TenantSession, i: ResolvedIdentity, scope: NamespaceScope, ctx: CatalogContext&{policy:import('@datacube/policy').DecideOptions}): Promise<string[]>;
  reindex(s: TenantSession, i: ResolvedIdentity, scope: NamespaceScope,ctx?:CatalogContext): Promise<void>;
}

/** MODIFY does not equal MANAGE. DELETE schema is reserved for the owner, including group. */
export async function requireNamespaceManager(rt: Runtime, s: TenantSession, i: ResolvedIdentity, kind: 'catalog'|'schema'|'dataset', id: string, ctx: CatalogContext, ownerOnly=false): Promise<void> {
  const ws=catalogWorkspace(i,ctx),target=await catalogPermissionTarget(s,ws,kind,id);
  if(!target)throw new Refusal(404,'not_found');
  if(!await catalogBindingAccess(s,i,{tenantId:s.tenantId,workspaceId:ws,kind,id,version:target.revision},'write'))throw new Refusal(403,'forbidden');
  const member=ws===i.principal.workspaceId?null:(await findMemberships(s,i.principal.subjectId,ws)).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
  const own=ws===i.principal.workspaceId?ownsPermissionTarget(i,target):!i.delegate&&!!member&&(target.ownerKind==='group'?member.groups.includes(target.ownerSubjectId!):target.ownerSubjectId===i.principal.subjectId&&target.ownerKind===i.principal.subjectKind);
  if(own)return;
  if(ownerOnly)throw new Refusal(403,'forbidden');
  if(await isMetastoreAdmin(s,i))return;
  for(const operation of operationsFor(kind,'manage')){
    const {decision}=await decideCatalogAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws,kind,id,version:target.revision},operation,purpose:i.principal.purpose},ctx,rt.policy);
    if(!decision.allow||decision.rowFilterDigest!==null||operation==='read'&&target.columns.some(c=>!decision.allowedColumns.includes(c)))throw new Refusal(403,'forbidden');
  }
  // Rename also requires the privileges of the parent; owner and administrator have passed above.
  if(kind==='schema')for(const operation of ['use_catalog','create_schema']){
    const {decision}=await decideCatalogAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws,kind:'catalog',id:id.split('.')[0]!,version:'current'},operation,purpose:i.principal.purpose},ctx,rt.policy);
    if(!decision.allow)throw new Refusal(403,'forbidden');
  }
}

type NamedRef={kind:'catalog'|'schema';id:string;next:string};
type Rule={policy_id:string;subject_kind:'human'|'service'|'group';subject_id:string;operations:string[];allowed_columns:string[];row_filter_digest:string|null;purpose:string|null;expires_at:Date|null};

/** Do not change the immutable ledger: revoke the old address and publish grant in the new. */
async function moveGrants(s:TenantSession,i:ResolvedIdentity,refs:NamedRef[],ctx:CatalogContext,remove=false){
 const ws=catalogWorkspace(i,ctx);
 for(const ref of refs){
  const rules=(await s.query<Rule>('SELECT * FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4 ORDER BY policy_id',[s.tenantId,ws,ref.kind,ref.id])).rows;
  for(const row of rules){
   const common={workspaceId:ws,subject:{kind:row.subject_kind,id:row.subject_id},operations:row.operations,allowedColumns:row.allowed_columns,rowFilterDigest:row.row_filter_digest,purpose:row.purpose};
   if(!remove){
    const owner='owner-catalog-'+digest({kind:ref.kind,id:ref.id}).slice(7);
    const policyId=row.policy_id===owner?'owner-catalog-'+digest({kind:ref.kind,id:ref.next}).slice(7):'rename-'+digest({from:row.policy_id,kind:ref.kind,to:ref.next}).slice(7);
    await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{...common,policyId,resource:{kind:ref.kind,id:ref.next},expiresAt:row.expires_at});
   }
   await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{...common,policyId:row.policy_id,resource:{kind:ref.kind,id:ref.id},expiresAt:new Date(0)});
  }
  if(remove)await s.query('DELETE FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4',[s.tenantId,ws,ref.kind,ref.id]);
  else await s.query('UPDATE fundacao.object_metadata SET resource_id=$5,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4',[s.tenantId,ws,ref.kind,ref.id,ref.next]);
  await s.query(`UPDATE dados.data_policies SET ${remove?'deleted_at=clock_timestamp()':"securable_id=$5,definition=jsonb_set(definition,'{securable}',to_jsonb($3::text||':'||$5::text))"},revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND securable_kind=$3 AND securable_id=$4 AND deleted_at IS NULL`,remove?[s.tenantId,ws,ref.kind,ref.id]:[s.tenantId,ws,ref.kind,ref.id,ref.next]);
  await moveActivity(s,ws,ref.kind,ref.id,remove?null:ref.next);
  await indexRemove(s,{workspaceId:ws,kind:ref.kind,id:ref.id});
 }
 await bumpGovernance(s,ws);
}

export async function moveActivity(s:TenantSession,ws:string,kind:string,id:string,next:string|null){
 if(next!==null)await s.query(`INSERT INTO fundacao.user_activity(tenant_id,workspace_id,subject_id,activity,resource_kind,resource_id,at)
 SELECT tenant_id,workspace_id,subject_id,activity,resource_kind,$5,at FROM fundacao.user_activity WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4
 ON CONFLICT(tenant_id,workspace_id,subject_id,activity,resource_kind,resource_id) DO UPDATE SET at=greatest(fundacao.user_activity.at,EXCLUDED.at)`,[s.tenantId,ws,kind,id,next]);
 await s.query('DELETE FROM fundacao.user_activity WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4',[s.tenantId,ws,kind,id]);
}

/** Lineage by receipt continues to exist, but its edges are no longer attributed to the old name. */
export async function resetNamespaceLineage(s:TenantSession,ws:string,ids:string[]){
 if(!ids.length)return;
 const all=(await s.query<{dataset_id:string}>(`WITH RECURSIVE history AS (
 SELECT DISTINCT dataset_id FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=ANY($3::text[])
 UNION SELECT d.dataset_id FROM dados.datasets d JOIN history h ON d.superseded_by=h.dataset_id WHERE d.tenant_id=$1 AND d.workspace_id=$2
 ) SELECT dataset_id FROM history`,[s.tenantId,ws,ids])).rows.map(r=>r.dataset_id);
 await s.query('UPDATE dados.datasets SET lineage_reset_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=ANY($3::text[])',[s.tenantId,ws,all]);
 await s.query(`UPDATE dados.lineage l SET inputs=CASE WHEN dataset_id=ANY($3::text[]) THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(v) FROM jsonb_array_elements(l.inputs) v WHERE NOT (v->'resource'->>'id'=ANY($3::text[]))),'[]'::jsonb) END,
 outputs=CASE WHEN dataset_id=ANY($3::text[]) THEN '[]'::jsonb ELSE outputs END,columns='[]'::jsonb,completeness='unknown'
 WHERE tenant_id=$1 AND workspace_id=$2 AND (dataset_id=ANY($3::text[]) OR EXISTS(SELECT 1 FROM jsonb_array_elements(l.inputs) v WHERE v->'resource'->>'id'=ANY($3::text[])))`,[s.tenantId,ws,all]);
}

export async function namespaceReferences(s:TenantSession,ws:string,scope:NamespaceScope,next?:string):Promise<NamedRef[]>{
 const refs:NamedRef[]=scope.schema?[{kind:'schema',id:scope.catalog+'.'+scope.schema,next:scope.catalog+'.'+(next??scope.schema)}]:[{kind:'catalog',id:scope.catalog,next:next??scope.catalog}];
 if(!scope.schema)for(const row of (await s.query<{schema_name:string}>('SELECT schema_name FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 ORDER BY schema_name',[s.tenantId,ws,scope.catalog])).rows)refs.push({kind:'schema',id:scope.catalog+'.'+row.schema_name,next:(next??scope.catalog)+'.'+row.schema_name});
 return refs;
}

export async function retireNamespaceReferences(s:TenantSession,i:ResolvedIdentity,scope:NamespaceScope,ctx:CatalogContext){await moveGrants(s,i,await namespaceReferences(s,catalogWorkspace(i,ctx),scope),ctx,true);}

export async function renameNamespace(rt:Runtime,s:TenantSession,i:ResolvedIdentity,scope:NamespaceScope,next:string,ctx:CatalogContext):Promise<void>{
 if(!scope.schema&&next==='system')throw new Refusal(409, 'revision_conflict', [{ field: 'body.name', reason: 'conflict' }], { errorClass: 'catalog', message: 'The catalog name `system` is reserved for the Datacube system tables.' });
 const ws=catalogWorkspace(i,ctx),refs=await namespaceReferences(s,ws,scope,next),names=(await s.query<{catalog_name:string;schema_name:string;table_name:string;dataset_id:string}>('SELECT catalog_name,schema_name,table_name,dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) ORDER BY dataset_id',[s.tenantId,ws,scope.catalog,scope.schema??null])).rows;
 // New name should not inherit orphaned metadata from an ancient generation.
 for(const ref of refs)await s.query('DELETE FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4',[s.tenantId,ws,ref.kind,ref.next]);
 await moveGrants(s,i,refs,ctx);
 await s.query(scope.schema?'UPDATE dados.schemas SET schema_name=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4':'UPDATE dados.catalogs SET catalog_name=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3',scope.schema?[s.tenantId,ws,scope.catalog,scope.schema,next]:[s.tenantId,ws,scope.catalog,next]);
 for(const dependent of rt.namespaceDependents?.values()??[])await dependent.afterRename?.(s,i,scope,next,ctx);
 await s.query(`UPDATE dados.dropped_tables SET ${scope.schema?'schema_name=$5':'catalog_name=$5'} WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) AND namespace_deleted_at IS NULL`,[s.tenantId,ws,scope.catalog,scope.schema??null,next]);
 for(const row of names){
  await s.query('UPDATE dados.table_names SET metadata_updated_by=$4,metadata_updated_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[s.tenantId,ws,row.dataset_id,i.principal.subjectId,rt.now()]);
  const catalog=scope.schema?scope.catalog:next,schema=scope.schema?next:row.schema_name;
  await moveActivity(s,ws,'table',row.catalog_name+'.'+row.schema_name+'.'+row.table_name,catalog+'.'+schema+'.'+row.table_name);
  await indexRemove(s,{workspaceId:ws,kind:'table',id:row.catalog_name+'.'+row.schema_name+'.'+row.table_name});
  const asset=await loadAsset(s,ws,row.dataset_id);if(asset)await syncAssetIndex(s,ws,asset);
 }
 for(const ref of refs){
  const target=await catalogPermissionTarget(s,ws,ref.kind,ref.next);if(!target)throw new Refusal(409,'revision_conflict');
  const parts=ref.next.split('.'),row=(await s.query<{description:string|null;metadata_revision:number}>(`SELECT description,metadata_revision FROM dados.${ref.kind==='catalog'?'catalogs':'schemas'} WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 ${ref.kind==='schema'?'AND schema_name=$4':''}`,ref.kind==='catalog'?[s.tenantId,ws,parts[0]]:[s.tenantId,ws,parts[0],parts[1]])).rows[0]!;
  await indexUpsert(s,{workspaceId:ws,kind:ref.kind,id:ref.next,version:'v'+row.metadata_revision,title:parts.at(-1)!,snippet:row.description??ref.kind,ownerSubjectId:target.ownerSubjectId!,updatedAt:rt.now(),sourceRevision:row.metadata_revision,...(ref.kind==='schema'?{path:parts[0]!}:{}),authorization:{revalidateCheck:'catalog-namespace'}});
 }
 await resetNamespaceLineage(s,ws,names.map(r=>r.dataset_id));
 if(rt.namespaceVolumes)await rt.namespaceVolumes.reindex(s,i,{catalog:scope.schema?scope.catalog:next,...(scope.schema?{schema:next}:{})},ctx);
}
