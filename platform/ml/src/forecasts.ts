import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {beginIdempotent,Denied,finishIdempotent,hidden,isUtcTimestamp} from '@datacube/catalog';
import type {CatalogContext,CatalogService} from '@datacube/catalog';
import {canonical,digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {ExecutionSpec,ForecastRequest,ForecastResult,ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {contentDigest,getArtifact,registerArtifact,selectAttempts,selectRun} from '@datacube/runs';
import type {RunsService} from '@datacube/runs';
import type {createExperimentsService} from './experiments.ts';

const source=readFileSync(new URL('../worker/forecast.py',import.meta.url),'utf8').replaceAll('\r\n','\n');
const content=JSON.stringify({language:'python',entrypoint:'main',source,secrets:[]});
const definitionDigest=contentDigest(content);
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'body',reason:'invalid'}]);

type ForecastRow={forecast_id:string;owner_id:string;run_id:string;experiment_id:string;tracking_run_id:string;dataset_id:string;definition_digest:string;governance_digest:string;horizon:number;result:unknown;attempt_id:string|null};
type Scope={tenantId:string;workspaceId:string;runId:string;attemptId:string};

function requestOf(raw:unknown):ForecastRequest{
 if(!isValid('ForecastRequest',raw))throw invalid();
 const p=raw as ForecastRequest;
 if(!p.name.trim()||new Set([p.timeColumn,p.targetColumn,...p.seriesColumns]).size!==2+p.seriesColumns.length)throw invalid();
 return p;
}

async function ensureDefinition(s:TenantSession,i:ResolvedIdentity,c:CatalogContext):Promise<ResourceRef>{
 const ref={tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'pipeline',id:'forecast-'+definitionDigest.slice(7,39),version:'1'};
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['forecast-definition:'+s.tenantId+':'+ref.workspaceId+':'+ref.id]);
 const existing=await getArtifact(s,ref.workspaceId,ref.kind,ref.id,ref.version);
 if(existing){
  if(existing.content!==content||existing.manifest.digest!==definitionDigest)throw new Error('artefato Forecasting divergente');
  return ref;
 }
 await registerArtifact(s,{actor:i.principal,requestId:c.requestId,owner:'forecasting'},{content,manifest:{
  ref:{...ref,kind:'artifact'},kind:'pipeline',semver:'1.0.0',state:'published',digest:definitionDigest,schemaVersion:'1',
  apiCompatibility:{min:'1.0.0',max:'1.9.9'},runtimeCompatibility:{min:'1.0.0',max:'1.9.9'},
  dependencies:[],permissions:[],sbomDigest:definitionDigest,provenanceDigest:definitionDigest,
  signature:{keyId:'datacube-builtin',algorithm:'ed25519',value:'artefato-da-plataforma-sem-assinatura'},
 }});
 return ref;
}

export function createForecasts(catalog:CatalogService,runs:RunsService,experiments:ReturnType<typeof createExperimentsService>){
 async function get(s:TenantSession,i:ResolvedIdentity,id:string,c:CatalogContext,includeResult=true){
  const w=i.principal.workspaceId,row=(await s.query<ForecastRow>(
   'SELECT * FROM tess.forecast_runs WHERE tenant_id=$1 AND workspace_id=$2 AND forecast_id=$3 AND owner_id=$4',
   [s.tenantId,w,id,i.principal.subjectId])).rows[0];
  if(!row||i.delegate)return hidden();
  const data=await catalog.datasetAccess(s,i,row.dataset_id,c);
  if(data instanceof Denied||!data.unrestricted||digest(data.governance??null)!==row.governance_digest)return hidden();
  const run=await runs.getRun(s,i,row.run_id,c);
  const experiment=await experiments.getExperiment(s,i,row.experiment_id,c);
  if(!run.ok||experiment instanceof Denied)return hidden();
  const state=run.value.state;
  return {id,name:experiment.name,experimentId:row.experiment_id,trackingRunId:row.tracking_run_id,execution:run.value.ref,state,
   result:includeResult&&state==='succeeded'&&row.attempt_id===run.value.receipt?.attemptId?row.result:null};
 }
 return {
  get,
  async list(s:TenantSession,i:ResolvedIdentity,c:CatalogContext){
   if(i.delegate||i.principal.subjectKind!=='human')return {items:[]};
   const rows=(await s.query<{forecast_id:string}>(`SELECT forecast_id FROM tess.forecast_runs
    WHERE tenant_id=$1 AND workspace_id=$2 AND owner_id=$3 ORDER BY created_at DESC,forecast_id LIMIT 20`,
    [s.tenantId,i.principal.workspaceId,i.principal.subjectId])).rows;
   const items=[];
   for(const row of rows){
    const view=await get(s,i,row.forecast_id,c,false);
    if(!(view instanceof Denied))items.push(view);
   }
   return {items};
  },
  async submit(s:TenantSession,i:ResolvedIdentity,raw:unknown,key:string,c:CatalogContext){
   if(i.delegate||i.principal.subjectKind!=='human')return hidden();
   const input=requestOf(raw),p=i.principal,w=p.workspaceId;
   const data=await catalog.datasetAccess(s,i,input.dataset,c);
   if(data instanceof Denied||!data.unrestricted)return hidden();
   const columns=new Map(data.schema.columns.map(column=>[column.name,column.type]));
   if(!['timestamp','date'].includes(columns.get(input.timeColumn)??'')||
      !['integer','decimal','double'].includes(columns.get(input.targetColumn)??'')||
      input.seriesColumns.some(column=>!['string','boolean'].includes(columns.get(column)??''))||
      columns.get(input.timeColumn)==='date'&&input.frequency==='hour')throw invalid();
   const hash=digest({w,input}),prior=await beginIdempotent<{id:string}>(s,p.subjectId,'forecast.submit',key,hash);
   if(prior.replay)return get(s,i,prior.replay.id,c);
   await runs.requireServerless(s,i,'automated',c);
   const id=randomUUID();
   const experiment=await experiments.create(s,i,{name:input.name},'forecast-experiment-'+id,c);
   if(experiment instanceof Denied)throw experiment.refusal;
   const definition=await ensureDefinition(s,i,c);
   const execution=await runs.submit(s,i,{
    definition,runtime:{tenantId:s.tenantId,workspaceId:w,kind:'runtime',id:'python-3.12',version:'1'},inputs:[data.snapshot],
    parameters:{config:{type:'string',value:canonical(input)}},
    budget:{cpuMillis:30000,memoryBytes:256*1024**2,timeoutSeconds:60,inputBytes:1_048_576,outputBytes:1_048_576,egressHosts:[],maxCalls:0},
   },{key:'forecast-execution-'+id,requestId:c.requestId});
   if(!execution.ok)throw execution.refusal;
   const run=execution.value.run.ref;
   const tracked=await experiments.createRun(s,i,experiment.ref.id,{name:'Forecasting',execution:run},'forecast-tracking-'+id,c);
   if(tracked instanceof Denied)throw tracked.refusal;
   await s.query(`INSERT INTO tess.forecast_runs(tenant_id,workspace_id,forecast_id,owner_id,run_id,experiment_id,tracking_run_id,dataset_id,definition_digest,governance_digest,horizon)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[s.tenantId,w,id,p.subjectId,run.id,experiment.ref.id,tracked.ref.id,input.dataset,definitionDigest,digest(data.governance??null),input.horizon]);
   await finishIdempotent(s,p.subjectId,'forecast.submit',key,hash,{id});
   return get(s,i,id,c);
  },
 };
}

function resultValid(value:unknown,horizon:number):boolean{
 if(!isValid('ForecastResult',value))return false;
 return (value as ForecastResult).series.every(row=>
  Number.isFinite(row.mae)&&row.forecasts.length===horizon&&
  row.forecasts.every(point=>isUtcTimestamp(point.time)&&Number.isFinite(point.value)));
}

export class ForecastResultRejected extends Error {}

export async function acceptForecast(s:TenantSession,scope:Scope,spec:ExecutionSpec,value:unknown){
 const row=(await s.query<ForecastRow>('SELECT * FROM tess.forecast_runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 FOR UPDATE',
  [s.tenantId,scope.workspaceId,scope.runId])).rows[0];
 if(!row){
  if(spec.definitionDigest===definitionDigest)throw new ForecastResultRejected();
  return;
 }
 if(row.definition_digest!==spec.definitionDigest||!resultValid(value,row.horizon))throw new ForecastResultRejected();
 const run=await selectRun(s,scope.workspaceId,scope.runId);
 const attempt=(await selectAttempts(s,scope.workspaceId,scope.runId)).find(a=>a.attempt_id===scope.attemptId);
 if(!run||run.state!=='running'||!attempt||attempt.state!=='running'||attempt.fencing_token!==run.fencing_counter)throw new ForecastResultRejected();
 await s.query('UPDATE tess.forecast_runs SET result=$4::jsonb,attempt_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',
  [s.tenantId,scope.workspaceId,scope.runId,JSON.stringify(value),scope.attemptId]);
}
