import {Denied,hidden} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {TrackingExperiment,TrackingRun,ResourceRef} from '@datacube/contracts-ts';
import type {RunsService} from '@datacube/runs';
import type {RegisteredModelsService} from './index.ts';
import {hostedAppExperimentGrant} from '@datacube/policy';
import {namespace,permit} from './model-namespace.ts';
import type {Dependencies} from './model-namespace.ts';
import {experimentRow,trackingRow,experimentRef,runRef} from './tracking-store.ts';
export interface TrackingOptions extends Dependencies {runs:Pick<RunsService,'getRun'>;models:RegisteredModelsService;}
/** The folder and all its ancestry exist and are outside the trash (the same readable() reading of Workspace without authorization). */
async function ancestryAlive(s:TenantSession,ws:string,folderId:string){
 const row=(await s.query<{alive:boolean}>(`WITH RECURSIVE chain AS (
    SELECT a.asset_id,a.parent_id,a.deleted_at,ARRAY[a.asset_id::text] AS visited,0 AS depth FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.asset_id=$3
    UNION ALL SELECT a.asset_id,a.parent_id,a.deleted_at,c.visited||a.asset_id::text,c.depth+1 FROM chain c JOIN fundacao.assets a ON a.tenant_id=$1 AND a.workspace_id=$2 AND a.asset_id=c.parent_id
    WHERE c.depth<127 AND NOT a.asset_id::text=ANY(c.visited))
   SELECT count(*)>0 AND bool_and(deleted_at IS NULL) AND bool_or(parent_id IS NULL) AS alive FROM chain`,[s.tenantId,ws,folderId])).rows[0];
 return row?.alive===true;
}
export function createTrackingAccess(d:TrackingOptions){
 async function experiment(s:TenantSession,i:ResolvedIdentity,id:string,op:string,c:CatalogContext,deleted=false,lock=false){
  const ws=i.principal.workspaceId,row=await experimentRow(s,ws,id,lock);if(!row||!!row.deleted_at!==deleted)return hidden();
  const parent={registry:'workspace' as const,folder_id:row.home_folder,namespace_generation:row.home_folder,catalog_name:null,schema_name:null};
  // Close source (CMP-06): The SP of an App with active resource link in this experiment reads (Can read) or edits (Can edit) Only the experiment, by id,
  // without inheriting the Home from whom it linked or listing folders. The general rule of ascendancy continues to apply to humans and other principals.
  if(!i.delegate&&!i.principal.delegatedSubjectId){
   const bound=await hostedAppExperimentGrant(s,i.principal,row.experiment_id);
   if(bound){
    if(!bound.includes(op))return hidden();
    // Same state of garbage that the human sees: Home and all ancestry must be alive; paste in the dumpster hides the experiment from SP as well.
    if(!await ancestryAlive(s,ws,row.home_folder))return hidden();
    const ref=experimentRef(s,ws,row),read=await permit(d,s,i,ref,'read',c);if(!read.allow)return hidden();
    if(op!=='read'&&!(await permit(d,s,i,ref,op,c)).allow)return hidden();
    return {row,home:{ref:{tenantId:s.tenantId,workspaceId:ws,kind:'folder',id:row.home_folder,version:'current'},generation:row.home_folder,location:'App resource'},decision:read};
   }
  }
  const home=await namespace(d,s,i,parent,'read',c);if(home instanceof Denied)return home;
  const ref=experimentRef(s,ws,row),read=await permit(d,s,i,ref,'read',c);if(!read.allow)return hidden();
  if(op!=='read'&&(await namespace(d,s,i,parent,op,c) instanceof Denied||!(await permit(d,s,i,ref,op,c)).allow))return hidden();
  return {row,home,decision:read};
 }
 async function execution(s:TenantSession,i:ResolvedIdentity,ref:ResourceRef|null,c:CatalogContext){
  if(!ref)return null;if(ref.tenantId!==s.tenantId||ref.workspaceId!==i.principal.workspaceId||ref.kind!=='run')return hidden();
  const result=await d.runs.getRun(s,i,ref.id,c);return result.ok?{ref:{...ref,version:'current'},state:result.value.state}:hidden();
 }
 async function run(s:TenantSession,i:ResolvedIdentity,id:string,op:string,c:CatalogContext,deleted=false,lock=false){
  const row=await trackingRow(s,i.principal.workspaceId,id,lock);if(!row||!!row.deleted_at!==deleted)return hidden();
  const exp=await experiment(s,i,row.experiment_id,op,c);if(exp instanceof Denied)return exp;
  const ref=runRef(s,i.principal.workspaceId,row),read=await permit(d,s,i,ref,'read',c);if(!read.allow||op!=='read'&&!(await permit(d,s,i,ref,op,c)).allow)return hidden();
  const linked=await execution(s,i,row.execution_ref,c);if(linked instanceof Denied)return linked;
  return {row,experiment:exp,execution:linked,decision:read};
 }
 async function experimentDto(s:TenantSession,i:ResolvedIdentity,a:Exclude<Awaited<ReturnType<typeof experiment>>,Denied>,c:CatalogContext):Promise<TrackingExperiment>{
  const row=a.row,editable=!(await experiment(s,i,row.experiment_id,'write',c,!!row.deleted_at) instanceof Denied);
  return {ref:experimentRef(s,i.principal.workspaceId,row),name:row.name,description:row.description,tags:row.tags,home:a.home.ref,location:a.home.location,ownerSubjectId:row.owner_subject_id,createdBy:row.created_by,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),revision:row.revision,canEdit:editable,deletedAt:row.deleted_at?.toISOString()??null};
 }
 async function runDto(s:TenantSession,i:ResolvedIdentity,a:Exclude<Awaited<ReturnType<typeof run>>,Denied>,c:CatalogContext):Promise<TrackingRun>{
  const row=a.row,editable=!(await run(s,i,row.run_id,'write',c,!!row.deleted_at) instanceof Denied);
  const forecast=a.execution&&(await s.query('SELECT 1 FROM tess.forecast_runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND tracking_run_id=$4',
    [s.tenantId,i.principal.workspaceId,a.execution.ref.id,row.run_id])).rowCount;
  const state=forecast?(a.execution?.state==='succeeded'?'FINISHED':a.execution?.state==='failed'?'FAILED':
    ['expired','canceled'].includes(a.execution?.state??'')?'KILLED':'RUNNING'):row.state;
  return {ref:runRef(s,i.principal.workspaceId,row),experiment:experimentRef(s,i.principal.workspaceId,a.experiment.row),name:row.name,description:row.description,tags:row.tags,state,statusOrigin:forecast?'execution':'reported',startedAt:row.started_at.toISOString(),endedAt:row.ended_at?.toISOString()??null,createdBy:row.created_by,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),revision:row.revision,execution:a.execution,canEdit:editable,deletedAt:row.deleted_at?.toISOString()??null};
 }
 return {experiment,run,execution,experimentDto,runDto};
}
export type TrackingAccess=ReturnType<typeof createTrackingAccess>;
