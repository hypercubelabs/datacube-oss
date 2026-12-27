import {createHash} from 'node:crypto';
import {Denied} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import type {CatalogContext} from '@datacube/catalog';
import type {TrackingArtifact,TrackingArtifactDetail,TrackingModelLink,TrackingRegisterRequest,RegisteredModelVersion,TrackingExperimentModels} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {locks,permit} from './model-namespace.ts';
import {artifactRow,trackingRef,runRef} from './tracking-store.ts';
import type {ArtifactRow} from './tracking-store.ts';
import {readableModelSource} from './model-source.ts';
import type {TrackingOptions,TrackingAccess} from './tracking-access.ts';
import {trackingInput,checkTrackingRevision,trackingConflict,mustTracking,trackingStart,trackingFinish,touchExperiment,hidden} from './tracking-common.ts';
import {trackingCursor,trackingLimit,trackingPage} from './tracking-pages.ts';
type ReadRun=Exclude<Awaited<ReturnType<TrackingAccess['run']>>,Denied>;
interface ModelLinkRow {model_id:string;version_no:number;created_at:Date;}
export function createTrackingArtifacts(d:TrackingOptions,access:TrackingAccess){
 async function modelLinks(s:TenantSession,i:ResolvedIdentity,row:ArtifactRow,c:CatalogContext):Promise<TrackingModelLink[]>{
  const rows=(await s.query<ModelLinkRow>('SELECT model_id,version_no,created_at FROM tess.experiment_model_links WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND artifact_id=$4 ORDER BY created_at,model_id,version_no',[s.tenantId,i.principal.workspaceId,row.run_id,row.artifact_id])).rows,out:TrackingModelLink[]=[];
  for(const link of rows){const model=await d.models.getMetadata(s,i,link.model_id,c);if(model instanceof Denied)continue;const version=await d.models.version(s,i,link.model_id,link.version_no,c);if(version instanceof Denied)continue;out.push({model:model.ref,version:version.ref,name:model.name,createdAt:link.created_at.toISOString()});}
  return out;
 }
 async function detail(s:TenantSession,i:ResolvedIdentity,a:ReadRun,row:ArtifactRow,c:CatalogContext):Promise<TrackingArtifactDetail|Denied>{
  const ref=trackingRef(s,i.principal.workspaceId,'tracking-artifact',row.artifact_id,1);if(!(await permit(d,s,i,ref,'read',c)).allow)return hidden();
  const source=await readableModelSource(d.catalog,s,i,row.source_ref,row.artifact_ref,c),writable=source&&!(await access.run(s,i,row.run_id,'write',c) instanceof Denied)&&(await permit(d,s,i,ref,'write',c)).allow;
  return {id:row.artifact_id,run:runRef(s,i.principal.workspaceId,a.row),label:source?row.label:'',state:source?'available':'unavailable',description:source?row.description:'',createdBy:row.created_by,createdAt:row.created_at.toISOString(),canRegister:!!writable,models:source?await modelLinks(s,i,row,c):[],source:source?row.source_ref:null,artifact:source?row.artifact_ref:null,digest:source?row.artifact_digest:null,signature:source?row.signature:null};
 }
 const summary=(value:TrackingArtifactDetail):TrackingArtifact=>({id:value.id,run:value.run,label:value.label,state:value.state,description:value.description.slice(0,1000),createdBy:value.createdBy,createdAt:value.createdAt,canRegister:value.canRegister,models:value.models});
 return {
  async modelLineage(s:TenantSession,i:ResolvedIdentity,modelId:string,version:number,c:CatalogContext){
   const ws=i.principal.workspaceId;
   const link=(await s.query<{run_id:string;artifact_id:string}>(
    'SELECT run_id,artifact_id FROM tess.experiment_model_links WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND version_no=$4 ORDER BY run_id,artifact_id LIMIT 1',
    [s.tenantId,ws,modelId,version],
   )).rows[0];
   if(!link||!await artifactRow(s,ws,link.run_id,link.artifact_id))return null;
   const run=await access.run(s,i,link.run_id,'read',c);
   return run instanceof Denied?null:{experimentId:run.row.experiment_id,runId:run.row.run_id};
  },
  async runArtifacts(s:TenantSession,i:ResolvedIdentity,a:ReadRun,c:CatalogContext):Promise<TrackingArtifact[]>{
   const rows=(await s.query<ArtifactRow>("SELECT * FROM tess.experiment_artifacts a WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=a.tenant_id AND l.workspace_id=a.workspace_id AND l.resource_kind='tracking-artifact' AND l.resource_id=a.artifact_id) ORDER BY created_at,artifact_id LIMIT 50",[s.tenantId,i.principal.workspaceId,a.row.run_id])).rows,out:TrackingArtifact[]=[];
   for(const row of rows){const value=await detail(s,i,a,row,c);if(!(value instanceof Denied))out.push(summary(value));}return out;
  },
  async getArtifact(s:TenantSession,i:ResolvedIdentity,run:string,id:string,c:CatalogContext):Promise<TrackingArtifactDetail|Denied>{const a=await access.run(s,i,run,'read',c);if(a instanceof Denied)return a;const row=await artifactRow(s,i.principal.workspaceId,run,id);return row?detail(s,i,a,row,c):hidden();},
  async registerModel(s:TenantSession,i:ResolvedIdentity,run:string,id:string,body:unknown,expected:number,key:string,c:CatalogContext):Promise<RegisteredModelVersion|Denied>{
   const input=trackingInput<TrackingRegisterRequest>('TrackingRegisterRequest',body);checkTrackingRevision(expected);await locks(s,i);const ws=i.principal.workspaceId,a=await access.run(s,i,run,'write',c,false,true);if(a instanceof Denied)return a;
   const row=await artifactRow(s,ws,run,id);if(!row)return hidden();const value=await detail(s,i,a,row,c);if(value instanceof Denied||!value.canRegister)return hidden();
   const op='tracking.model.register',started=await trackingStart<{modelId:string;version:number}>(s,i,op,key,{run,id,input,expected});
   if(started.replay){const model=await d.models.getMetadata(s,i,started.replay.modelId,c);return model instanceof Denied||!model.canEdit?hidden():d.models.version(s,i,started.replay.modelId,started.replay.version,c);}
   if(a.row.revision!==expected)throw trackingConflict();
   const count=(await s.query<{n:number}>('SELECT count(*)::int AS n FROM tess.experiment_model_links WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND artifact_id=$4',[s.tenantId,ws,run,id])).rows[0]!.n;if(count>=20)throw new Refusal(429,'quota_exceeded');
   const suffix=createHash('sha256').update(JSON.stringify([ws,run,id,key])).digest('hex');
   let modelId:string,revision:number;
   if('create' in input){const created=mustTracking(await d.models.create(s,i,input.create,'tracking-create-'+suffix,c));modelId=created.ref.id;revision=created.revision;}
   else {modelId=input.modelId;revision=input.modelRevision;}
   // Any Denied after creation is exception: Unmakes model and receipts together.
   const version=mustTracking(await d.models.registerVersion(s,i,modelId,{source:row.source_ref,artifact:row.artifact_ref,signature:row.signature,description:row.description},revision,'tracking-version-'+suffix,c));
   await s.query('INSERT INTO tess.experiment_model_links(tenant_id,workspace_id,run_id,artifact_id,model_id,version_no,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[s.tenantId,ws,run,id,modelId,version.number,i.principal.subjectId]);
   await s.query('UPDATE tess.experiment_runs SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,run]);await touchExperiment(s,ws,a.row.experiment_id);
   mustTracking(await access.run(s,i,run,'write',c));const current=mustTracking(await d.models.version(s,i,modelId,version.number,c));await trackingFinish(s,i,op,key,started.hash,{modelId,version:version.number},{kind:'tracking-run',id:run},a.decision.policyVersion,c);return current;
  },
  async experimentModels(s:TenantSession,i:ResolvedIdentity,experiment:string,q:{limit?:number;cursor?:string},c:CatalogContext):Promise<TrackingExperimentModels|Denied>{
   const exp=await access.experiment(s,i,experiment,'read',c);if(exp instanceof Denied)return exp;const ws=i.principal.workspaceId,limit=trackingLimit(q.limit,50),p=await trackingCursor(d,s,i,{family:'models',experiment,limit},q.cursor);
   const page=await trackingPage(limit,p.offset,async(offset,size)=>(await s.query<ModelLinkRow&{run_id:string;artifact_id:string}>('SELECT l.run_id,l.artifact_id,l.model_id,l.version_no,l.created_at FROM tess.experiment_model_links l JOIN tess.experiment_runs r USING(tenant_id,workspace_id,run_id) WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND r.experiment_id=$3 ORDER BY l.created_at DESC,l.run_id,l.artifact_id,l.model_id,l.version_no LIMIT $4 OFFSET $5',[s.tenantId,ws,experiment,size,offset])).rows,async link=>{
    const a=await access.run(s,i,link.run_id,'read',c);if(a instanceof Denied)return null;const row=await artifactRow(s,ws,link.run_id,link.artifact_id);if(!row)return null;const value=await detail(s,i,a,row,c);if(value instanceof Denied||value.state!=='available')return null;
    const model=await d.models.getMetadata(s,i,link.model_id,c);if(model instanceof Denied)return null;const version=await d.models.version(s,i,link.model_id,link.version_no,c);if(version instanceof Denied)return null;
    return {run:await access.runDto(s,i,a,c),artifact:summary(value),model,version:{ref:version.ref,number:version.number,state:version.state,description:version.description.slice(0,1000),tags:version.tags,createdBy:version.createdBy,createdAt:version.createdAt}};
   });return {items:page.items,nextCursor:page.more?p.next(page.offset):null};
  }
 };
}
