import {createHash,randomUUID} from 'node:crypto';
import {Denied} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import {registerArtifact,contentDigest} from '@datacube/runs';
import type {TrackingBatch,TrackingRun} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {locks} from './model-namespace.ts';
import {readableModelSource} from './model-source.ts';
import {portableManifest} from './model-endpoints.ts';
import type {TrackingOptions,TrackingAccess} from './tracking-access.ts';
import {trackingInput,trackingInvalid,trackingConflict,checkTrackingRevision,checkTrackingKeys,checkTrackingName,trackingDate,trackingStart,trackingFinish,mustTracking,touchExperiment,hidden} from './tracking-common.ts';
export function createTrackingLogger(d:TrackingOptions,access:TrackingAccess){return {
 async log(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,c:CatalogContext):Promise<TrackingRun|Denied>{
  const input=trackingInput<TrackingBatch>('TrackingBatch',body);checkTrackingRevision(expected);if(!(input.params?.length||input.metrics?.length||input.artifacts?.length||input.models?.length||input.tags!==undefined))throw trackingInvalid();
  checkTrackingKeys(input.params??[],'params');if(input.tags)checkTrackingKeys(input.tags,'tags',true);
  const metrics=new Map<string,{key:string;value:number;step:number;observed_at:string}>();
  for(const point of input.metrics??[]){const observed_at=trackingDate(point.observedAt).toISOString(),compound=JSON.stringify([point.key,point.step,observed_at]),previous=metrics.get(compound);if(previous&&previous.value!==point.value)throw trackingConflict('metrics');metrics.set(compound,{key:point.key,value:point.value,step:point.step,observed_at});}
  const models=input.models??[],labels=[...(input.artifacts??[]).map(a=>a.label),...models.map(m=>m.artifactPath)].map(l=>l.toLowerCase());if(new Set(labels).size!==labels.length)throw trackingInvalid('artifacts');for(const a of input.artifacts??[])checkTrackingName(a.label);
  // log_model: the content is Portable Model v1 already validated by the contract; only the consistency between columns and coefficients is missing.
  for(const m of models){checkTrackingName(m.artifactPath);if(m.portable.features.length!==m.portable.coefficients.length)throw trackingInvalid('models');}
  await locks(s,i);const ws=i.principal.workspaceId,a=await access.run(s,i,id,'write',c,false,true);if(a instanceof Denied)return a;
  const op='tracking.run.log',started=await trackingStart<{id:string}>(s,i,op,key,{id,input,expected});
  // Check the receipt before testing state or revision. Retrying Finish after losing the response cannot duplicate the log entry.
  if(started.replay)return access.runDto(s,i,a,c);if(a.row.revision!==expected||a.row.state!=='RUNNING')throw trackingConflict();
  const params=[...a.row.params];for(const item of input.params??[]){const old=params.find(p=>p.key===item.key);if(old&&old.value!==item.value)throw trackingConflict('params');if(!old)params.push(item);}if(params.length>50)throw new Refusal(429,'quota_exceeded');
  const points=[...metrics.values()],keys=(await s.query<{key:string}>('SELECT DISTINCT metric_key AS key FROM tess.experiment_metrics WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id])).rows.map(r=>r.key);if(new Set([...keys,...points.map(p=>p.key)]).size>100)throw new Refusal(429,'quota_exceeded');
  const metricsJson=JSON.stringify(points);
  if((await s.query(`SELECT 1 FROM tess.experiment_metrics m JOIN jsonb_to_recordset($4::jsonb) AS x(key text,value double precision,step integer,observed_at timestamptz) ON m.metric_key=x.key AND m.step=x.step AND m.observed_at=x.observed_at WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.run_id=$3 AND m.value<>x.value LIMIT 1`,[s.tenantId,ws,id,metricsJson])).rowCount)throw trackingConflict('metrics');
  const count=(await s.query<{n:number}>('SELECT count(*)::int AS n FROM tess.experiment_metrics WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id])).rows[0]!.n;
  const added=(await s.query<{n:number}>(`SELECT count(*)::int AS n FROM jsonb_to_recordset($4::jsonb) AS x(key text,step integer,observed_at timestamptz) WHERE NOT EXISTS(SELECT 1 FROM tess.experiment_metrics m WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.run_id=$3 AND m.metric_key=x.key AND m.step=x.step AND m.observed_at=x.observed_at)`,[s.tenantId,ws,id,metricsJson])).rows[0]!.n;if(count+added>100000)throw new Refusal(429,'quota_exceeded');
  const existing=(await s.query<{label:string}>('SELECT label FROM tess.experiment_artifacts WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id])).rows;if(existing.length+(input.artifacts?.length??0)+models.length>50)throw new Refusal(429,'quota_exceeded');if(existing.some(row=>labels.includes(row.label.toLowerCase())))throw trackingConflict('artifacts');
  const artifacts=[];for(const item of input.artifacts??[]){const source=await readableModelSource(d.catalog,s,i,item.source,item.artifact,c);if(!source)return hidden();artifacts.push({...item,...source,id:'ta-'+randomUUID()});}
  // log_model: records the body as a published artifact, opens the active and the version published in Catalog and connects the artifact to execution.
  for(const [n,m] of models.entries()){
   const content=JSON.stringify(m.portable),hash=contentDigest(content),k=(part:string)=>'tracking-model-'+createHash('sha256').update(JSON.stringify([ws,id,key,n,part])).digest('hex').slice(0,48);
   const asset=mustTracking(await d.catalog.createAsset(s,i,{parent:null,kind:'pipeline',name:'model-'+m.artifactPath.slice(0,100)+'-'+id.slice(0,8),classification:'internal'},k('asset'),c));
   const artifact={tenantId:s.tenantId,workspaceId:ws,kind:'model',id:asset.ref.id,version:'1'};
   await registerArtifact(s,{actor:i.principal,requestId:c.requestId,owner:'registered-models'},{content,manifest:portableManifest(artifact,hash)});
   const version=mustTracking(await d.catalog.createVersion(s,i,asset.ref.id,{branch:'main',parent:null,manifestDigest:hash,publish:true},asset.revision,k('version'),c));
   const source=await readableModelSource(d.catalog,s,i,version.ref,artifact,c);if(!source)throw hidden().refusal;
   artifacts.push({label:m.artifactPath,description:m.description??'',...source,id:'ta-'+randomUUID()});
  }
  const current=await access.run(s,i,id,'write',c);if(current instanceof Denied){if(models.length)throw current.refusal;return current;}
  // All contracts, conflicts, limits and source refusals came before the first effect.
  if(points.length)await s.query(`INSERT INTO tess.experiment_metrics(tenant_id,workspace_id,run_id,metric_key,value,step,observed_at) SELECT $1,$2,$3,x.key,x.value,x.step,x.observed_at FROM jsonb_to_recordset($4::jsonb) AS x(key text,value double precision,step integer,observed_at timestamptz) ON CONFLICT DO NOTHING`,[s.tenantId,ws,id,metricsJson]);
  for(const item of artifacts)await s.query('INSERT INTO tess.experiment_artifacts(tenant_id,workspace_id,run_id,artifact_id,label,source_ref,artifact_ref,artifact_digest,signature,description,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[s.tenantId,ws,id,item.id,item.label,item.source,item.artifact,item.digest,item.signature??null,item.description??'',i.principal.subjectId]);
  await s.query('UPDATE tess.experiment_runs SET params=$4,tags=$5,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,ws,id,JSON.stringify(params),JSON.stringify(input.tags??a.row.tags)]);await touchExperiment(s,ws,a.row.experiment_id);
  const result=mustTracking(await access.run(s,i,id,'read',c));await trackingFinish(s,i,op,key,started.hash,{id},{kind:'tracking-run',id},result.decision.policyVersion,c);return access.runDto(s,i,result,c);
 }
};}
