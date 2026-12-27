import {randomUUID} from 'node:crypto';
import {Refusal} from '@datacube/contracts-ts';
import {Denied} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import {validateCursorKeyset} from '@datacube/search';
import type {CursorKeyset} from '@datacube/search';
import type {WorkspaceEntry} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {TrackingExperiment,TrackingExperimentPage,TrackingExperimentRequest,TrackingExperimentCommand,TrackingRun,TrackingRunPage,TrackingRunDetail,TrackingRunRequest,TrackingRunCommand,TrackingMetricPage} from '@datacube/contracts-ts';
import {locks,permit} from './model-namespace.ts';
import {createTrackingAccess} from './tracking-access.ts';
import type {TrackingOptions} from './tracking-access.ts';
import {experimentRow,trackingRow,latestMetrics} from './tracking-store.ts';
import {trackingCursor,trackingLimit,trackingPage} from './tracking-pages.ts';
import {trackingFilter} from './tracking-filter.ts';
import {trackingInput,trackingInvalid,trackingConflict,checkTrackingName,checkTrackingRevision,checkTrackingKeys,trackingDate,mustTracking,trackingStart,trackingFinish,touchExperiment,hidden} from './tracking-common.ts';
import {createTrackingArtifacts} from './tracking-artifacts.ts';
import {createTrackingLogger} from './tracking-log.ts';
export type {TrackingOptions};
export function createExperimentsService(d:TrackingOptions){
 const access=createTrackingAccess(d),artifacts=createTrackingArtifacts(d,access),logger=createTrackingLogger(d,access),now=d.now??(()=>new Date());
 return {
  ...artifacts,
  ...logger,
  async getExperiment(s:TenantSession,i:ResolvedIdentity,id:string,c:CatalogContext):Promise<TrackingExperiment|Denied>{const a=await access.experiment(s,i,id,'read',c);return a instanceof Denied?a:access.experimentDto(s,i,a,c);},
  /** ML owner internal port for the mixed list; does not create active mirror in the Catalog. */
  async folderEntriesAfter(s:TenantSession,i:ResolvedIdentity,folderId:string,q:{limit:number;after?:CursorKeyset},c:CatalogContext):Promise<WorkspaceEntry[]|Denied>{
   if(!Number.isInteger(q.limit)||q.limit<1||q.limit>201)throw trackingInvalid('limit');
   const folder=await d.catalog.readWorkspaceFolder(s,i,folderId,c);if(folder instanceof Denied||folder.kind!=='folder')return hidden();
   let after=q.after?validateCursorKeyset(q.after):undefined;const items:WorkspaceEntry[]=[];
   for(let scanned=0;scanned<10000;){
    const size=Math.max(50,q.limit-items.length),rows=(await s.query<{experiment_id:string;name:string}>(`SELECT experiment_id,name FROM tess.experiments WHERE tenant_id=$1 AND workspace_id=$2 AND home_folder=$3 AND deleted_at IS NULL
     AND ($4::text IS NULL OR (name COLLATE "C",'experiment'::text COLLATE "C",experiment_id COLLATE "C") > ($4::text COLLATE "C",$5::text COLLATE "C",$6::text COLLATE "C"))
     ORDER BY name COLLATE "C",experiment_id COLLATE "C" LIMIT $7`,[s.tenantId,i.principal.workspaceId,folderId,after?.[0]??null,after?.[1]??null,after?.[2]??null,size])).rows;
    for(const row of rows){
     scanned++;after=[row.name,'experiment',row.experiment_id];const a=await access.experiment(s,i,row.experiment_id,'read',c);if(a instanceof Denied)continue;
     const value=await access.experimentDto(s,i,a,c);
     items.push({ref:value.ref,parent:value.home,kind:'ml-experiment',name:value.name,ownerSubjectId:value.ownerSubjectId,classification:'internal',revision:value.revision,createdAt:value.createdAt,updatedAt:value.updatedAt,path:value.location+'/'+value.name,role:null,description:value.description||null,createdBy:value.createdBy});
     if(items.length===q.limit)return items;
    }
    if(rows.length<size)return items;
   }
   throw new Refusal(429,'quota_exceeded');
  },
  async list(s:TenantSession,i:ResolvedIdentity,q:{q?:string;mine?:boolean;trash?:boolean;sort?:'name'|'modified';limit?:number;cursor?:string},c:CatalogContext):Promise<TrackingExperimentPage>{
   const limit=trackingLimit(q.limit),text=q.q??'';if(text.length>1024)throw trackingInvalid('q');const ws=i.principal.workspaceId,p=await trackingCursor(d,s,i,{family:'experiments',q:text,mine:!!q.mine,trash:!!q.trash,sort:q.sort??'modified',limit},q.cursor),pattern='%'+text.replace(/[\\%_]/g,'\\$&')+'%';
   const page=await trackingPage(limit,p.offset,async(offset,size)=>(await s.query<{experiment_id:string}>(`SELECT experiment_id FROM tess.experiments WHERE tenant_id=$1 AND workspace_id=$2 AND name ILIKE $3 AND (deleted_at IS NOT NULL)=$4 AND (NOT $5::boolean OR owner_subject_id=$6) ORDER BY ${q.sort==='name'?'lower(name),experiment_id':'updated_at DESC,experiment_id'} LIMIT $7 OFFSET $8`,[s.tenantId,ws,pattern,!!q.trash,!!q.mine,i.principal.subjectId,size,offset])).rows,async row=>{const a=await access.experiment(s,i,row.experiment_id,'read',c,!!q.trash);return a instanceof Denied?null:access.experimentDto(s,i,a,c);});
   const tree=await d.catalog.workspaceTree(s,i,c),canCreate=!(tree instanceof Denied)&&!!tree.home&&(await permit(d,s,i,tree.home.ref,'write',c)).allow;
   return {items:page.items,nextCursor:page.more?p.next(page.offset):null,canCreate};
  },
  async create(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,c:CatalogContext):Promise<TrackingExperiment|Denied>{
   const input=trackingInput<TrackingExperimentRequest>('TrackingExperimentRequest',body);checkTrackingName(input.name);await locks(s,i);const ws=i.principal.workspaceId;
   const op='tracking.experiment.create',started=await trackingStart<{id:string}>(s,i,op,key,{input});if(started.replay){const a=await access.experiment(s,i,started.replay.id,'read',c);return a instanceof Denied?a:access.experimentDto(s,i,a,c);}
   const parent=await d.catalog.resolveWorkspaceFolder(s,i,input.parentId,c);if(parent instanceof Denied)return parent;
   if((await s.query('SELECT 1 FROM tess.experiments WHERE tenant_id=$1 AND workspace_id=$2 AND home_folder=$3 AND lower(name)=lower($4) AND deleted_at IS NULL',[s.tenantId,ws,parent.ref.id,input.name])).rowCount)throw trackingConflict('name');
   const id='exp-'+randomUUID();await s.query('INSERT INTO tess.experiments(tenant_id,workspace_id,experiment_id,home_folder,name,owner_subject_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$6)',[s.tenantId,ws,id,parent.ref.id,input.name,i.principal.subjectId]);
   const a=mustTracking(await access.experiment(s,i,id,'read',c));await trackingFinish(s,i,op,key,started.hash,{id},{kind:'ml-experiment',id},a.decision.policyVersion,c);return access.experimentDto(s,i,a,c);
  },
  async command(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,c:CatalogContext):Promise<TrackingExperiment|Denied>{
   const input=trackingInput<TrackingExperimentCommand>('TrackingExperimentCommand',body);checkTrackingRevision(expected);await locks(s,i);const ws=i.principal.workspaceId,before=await experimentRow(s,ws,id),deleted=!!before?.deleted_at;
   const a=await access.experiment(s,i,id,'write',c,['trash','restore'].includes(input.op)?deleted:false,true);if(a instanceof Denied)return a;
   const op='tracking.experiment.command',started=await trackingStart<{id:string}>(s,i,op,key,{id,input,expected});if(started.replay)return access.experimentDto(s,i,a,c);if(a.row.revision!==expected||deleted!==(input.op==='restore'))throw trackingConflict();
   if(input.op==='update'){
    const name=input.name??a.row.name;checkTrackingName(name);if(input.tags)checkTrackingKeys(input.tags,'tags',true);
    if((await s.query('SELECT 1 FROM tess.experiments WHERE tenant_id=$1 AND workspace_id=$2 AND home_folder=$3 AND lower(name)=lower($4) AND deleted_at IS NULL AND experiment_id<>$5',[s.tenantId,ws,a.row.home_folder,name,id])).rowCount)throw trackingConflict('name');
    await s.query('UPDATE tess.experiments SET name=$4,description=$5,tags=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3',[s.tenantId,ws,id,name,input.description??a.row.description,JSON.stringify(input.tags??a.row.tags)]);
   }else if(input.op==='trash')await s.query('UPDATE tess.experiments SET deleted_at=clock_timestamp(),deleted_by=$4,autolog_notebook_id=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3',[s.tenantId,ws,id,i.principal.subjectId]);
   else {if((await s.query('SELECT 1 FROM tess.experiments WHERE tenant_id=$1 AND workspace_id=$2 AND home_folder=$3 AND lower(name)=lower($4) AND deleted_at IS NULL',[s.tenantId,ws,a.row.home_folder,a.row.name])).rowCount)throw trackingConflict('name');await s.query('UPDATE tess.experiments SET deleted_at=NULL,deleted_by=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3',[s.tenantId,ws,id]);}
   await s.query('UPDATE tess.experiments SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3',[s.tenantId,ws,id]);
   const current=mustTracking(await access.experiment(s,i,id,'read',c,input.op==='trash'));await trackingFinish(s,i,op,key,started.hash,{id},{kind:'ml-experiment',id},a.decision.policyVersion,c);return access.experimentDto(s,i,current,c);
  },
  async createRun(s:TenantSession,i:ResolvedIdentity,experiment:string,body:unknown,key:string,c:CatalogContext):Promise<TrackingRun|Denied>{
   const input=trackingInput<TrackingRunRequest>('TrackingRunRequest',body);checkTrackingName(input.name);await locks(s,i);const ws=i.principal.workspaceId,exp=await access.experiment(s,i,experiment,'write',c);if(exp instanceof Denied)return exp;
   const execution=await access.execution(s,i,input.execution??null,c);if(execution instanceof Denied)return execution;
   const op='tracking.run.create',started=await trackingStart<{id:string}>(s,i,op,key,{experiment,input});if(started.replay){const a=await access.run(s,i,started.replay.id,'write',c);return a instanceof Denied?a:access.runDto(s,i,a,c);}
   const id='tr-'+randomUUID(),start=input.startedAt?trackingDate(input.startedAt):now();
   await s.query('INSERT INTO tess.experiment_runs(tenant_id,workspace_id,run_id,experiment_id,name,started_at,execution_ref,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[s.tenantId,ws,id,experiment,input.name,start,execution?.ref??null,i.principal.subjectId]);await touchExperiment(s,ws,experiment);
   const a=mustTracking(await access.run(s,i,id,'read',c));await trackingFinish(s,i,op,key,started.hash,{id},{kind:'tracking-run',id},a.decision.policyVersion,c);return access.runDto(s,i,a,c);
  },
  async runs(s:TenantSession,i:ResolvedIdentity,experiment:string,q:{q?:string;trash?:boolean;sort?:'name'|'modified';limit?:number;cursor?:string},c:CatalogContext):Promise<TrackingRunPage|Denied>{
   const exp=await access.experiment(s,i,experiment,'read',c);if(exp instanceof Denied)return exp;const limit=trackingLimit(q.limit),filter=trackingFilter(q.q??''),ws=i.principal.workspaceId,p=await trackingCursor(d,s,i,{family:'runs',experiment,q:q.q??'',trash:!!q.trash,sort:q.sort??'modified',limit},q.cursor);
   const page=await trackingPage(limit,p.offset,async(offset,size)=>(await s.query<{run_id:string}>(`SELECT run_id FROM tess.experiment_runs WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3 AND (deleted_at IS NOT NULL)=$4 ORDER BY ${q.sort==='name'?'lower(name),run_id':'started_at DESC,run_id'} LIMIT $5 OFFSET $6`,[s.tenantId,ws,experiment,!!q.trash,size,offset])).rows,async row=>{const a=await access.run(s,i,row.run_id,'read',c,!!q.trash);if(a instanceof Denied)return null;const value=await access.runDto(s,i,a,c);return filter.test(value,a.row.params,filter.detailed?await latestMetrics(s,ws,row.run_id):[])?value:null;});
   return {items:page.items,nextCursor:page.more?p.next(page.offset):null};
  },
  async getRun(s:TenantSession,i:ResolvedIdentity,id:string,c:CatalogContext):Promise<TrackingRunDetail|Denied>{
   const a=await access.run(s,i,id,'read',c);if(a instanceof Denied)return a;
   return {run:await access.runDto(s,i,a,c),params:a.row.params,metrics:await latestMetrics(s,i.principal.workspaceId,id),artifacts:await artifacts.runArtifacts(s,i,a,c)};
  },
  async runCommand(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,c:CatalogContext):Promise<TrackingRun|Denied>{
   const input=trackingInput<TrackingRunCommand>('TrackingRunCommand',body);checkTrackingRevision(expected);await locks(s,i);const ws=i.principal.workspaceId,before=await trackingRow(s,ws,id),deleted=!!before?.deleted_at;
   const a=await access.run(s,i,id,'write',c,['trash','restore'].includes(input.op)?deleted:false,true);if(a instanceof Denied)return a;
   const op='tracking.run.command',started=await trackingStart<{id:string}>(s,i,op,key,{id,input,expected});if(started.replay)return access.runDto(s,i,a,c);if(a.row.revision!==expected||deleted!==(input.op==='restore'))throw trackingConflict();
   if(input.op==='finish'){
    if(a.row.state!=='RUNNING')throw trackingConflict('state');const end=input.endedAt?trackingDate(input.endedAt):now();if(end<a.row.started_at)throw trackingInvalid('endedAt');await s.query('UPDATE tess.experiment_runs SET state=$4,ended_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id,input.state,end]);
   }else if(input.op==='update'){
    const name=input.name??a.row.name;checkTrackingName(name);if(input.tags)checkTrackingKeys(input.tags,'tags',true);await s.query('UPDATE tess.experiment_runs SET name=$4,description=$5,tags=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id,name,input.description??a.row.description,JSON.stringify(input.tags??a.row.tags)]);
   }else if(input.op==='trash')await s.query('UPDATE tess.experiment_runs SET deleted_at=clock_timestamp(),deleted_by=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id,i.principal.subjectId]);
   else await s.query('UPDATE tess.experiment_runs SET deleted_at=NULL,deleted_by=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id]);
   await s.query('UPDATE tess.experiment_runs SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id]);await touchExperiment(s,ws,a.row.experiment_id);
   const current=mustTracking(await access.run(s,i,id,'read',c,input.op==='trash'));await trackingFinish(s,i,op,key,started.hash,{id},{kind:'tracking-run',id},a.decision.policyVersion,c);return access.runDto(s,i,current,c);
  },
  async metricHistory(s:TenantSession,i:ResolvedIdentity,id:string,q:{key:string;limit?:number;cursor?:string},c:CatalogContext):Promise<TrackingMetricPage|Denied>{
   const a=await access.run(s,i,id,'read',c);if(a instanceof Denied)return a;if(!q.key||q.key.length>250)throw trackingInvalid('key');const limit=trackingLimit(q.limit,1000),p=await trackingCursor(d,s,i,{family:'metrics',id,revision:a.row.revision,key:q.key,limit},q.cursor);
   const rows=(await s.query<{key:string;value:number;step:number;observed_at:Date}>('SELECT metric_key AS key,value,step,observed_at FROM tess.experiment_metrics WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND metric_key=$4 ORDER BY step,observed_at LIMIT $5 OFFSET $6',[s.tenantId,i.principal.workspaceId,id,q.key,limit+1,p.offset])).rows;
   return {items:rows.slice(0,limit).map(row=>({key:row.key,value:row.value,step:row.step,observedAt:row.observed_at.toISOString()})),nextCursor:rows.length>limit?p.next(p.offset+limit):null};
  }
 };
}
export type ExperimentsService=ReturnType<typeof createExperimentsService>;
