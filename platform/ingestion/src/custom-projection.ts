import {beginIdempotent,Denied,finishIdempotent,hidden} from '@datacube/catalog';
import {assertValid,digest,Refusal} from '@datacube/contracts-ts';
import type {ConnectorSpec,CustomIngestionRequest,Run} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {authorize} from './runtime.ts';
import type {Runtime,IngestionContext} from './runtime.ts';
import {customConnectionRow} from './custom-store.ts';
import type {CustomOperationRow} from './custom-store.ts';
import type {CustomConnectorService} from './custom-service.ts';
import type {CustomRunService} from './custom-run.ts';

export const isCustomPipeline=(id:string)=>/^custom-[a-f0-9]{64}$/.test(id);
async function latest(s:TenantSession,w:string,id:string){
  const stream='sha256:'+id.slice('custom-'.length);
  return (await s.query<CustomOperationRow>(
    "SELECT * FROM dados.custom_operations WHERE tenant_id=$1 AND workspace_id=$2 AND stream_key=$3 AND kind='ingest' ORDER BY sequence DESC LIMIT 1",
    [s.tenantId,w,stream],
  )).rows[0]??null;
}
async function load(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,ctx:IngestionContext){
  const w=i.principal.workspaceId,row=await latest(s,w,id);
  if(!row?.dataset_id)return hidden();
  const connection=await customConnectionRow(s,w,row.connection_id);
  if(!connection)return hidden();
  const canRead=await authorize(rt,s,i,{tenantId:s.tenantId,workspaceId:w,kind:'connector',id:row.connection_id,version:String(connection.revision)},'read',ctx);
  if(canRead instanceof Denied||await rt.catalog.getAsset(s,i,row.dataset_id,ctx) instanceof Denied)return hidden();
  const definition=await authorize(rt,s,i,{tenantId:s.tenantId,workspaceId:w,kind:'custom-connector',id:connection.connector_id,version:'1'},'read',ctx);
  if(definition instanceof Denied)return hidden();
  const revision=Number(row.sequence);
  if(!Number.isSafeInteger(revision))throw new Refusal(422,'quota_exceeded');
  return {row,connection,revision,dataset:row.dataset_id,ingestion:row.request as CustomIngestionRequest};
}
export async function customPipeline(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,ctx:IngestionContext){
  const found=await load(rt,s,i,id,ctx);
  if(found instanceof Denied)return found;
  const {row,revision,dataset,ingestion}=found,w=i.principal.workspaceId;
  const snapshot=row.config.description?.ingestionType==='snapshot';
  const spec=assertValid<ConnectorSpec>('ConnectorSpec',{
    ref:{tenantId:s.tenantId,workspaceId:w,kind:'connector',id,version:String(revision)},adapter:'custom',
    mode:snapshot?'snapshot':'incremental',source:`urn:datacube:ingestion:custom:${row.connection_id}:${encodeURIComponent(ingestion.source.table)}`,
    secret:null,cursor:null,offset:null,watermark:null,deletePolicy:'ignore',dedupeKeys:[],schemaDrift:'reject',delivery:'at_least_once',stableOffsets:false,permissions:['read'],
    name:ingestion.target.table,dataset:{tenantId:s.tenantId,workspaceId:w,kind:'dataset',id:dataset,version:'1'},
    destination:{...ingestion.target,mode:snapshot?'replace':'use_existing'},archived:false,canArchive:false,
  });
  return {spec,revision};
}

export async function startCustomPipeline(rt:Runtime,services:{connectors:CustomConnectorService|null;runs:CustomRunService|null},
  s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,ctx:IngestionContext):Promise<Run|Denied>{
  if(!services.connectors||!services.runs)throw new Refusal(503,'dependency_unavailable');
  const principal=i.principal,w=principal.workspaceId;
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`connector-start:${s.tenantId}:${w}:${id}`]);
  const found=await load(rt,s,i,id,ctx);
  if(found instanceof Denied)return found;
  const operation='ingestion.connector.start',fingerprint=digest({workspaceId:w,id,expected});
  const prior=await beginIdempotent<{runId:string}>(s,principal.subjectId,operation,key,fingerprint);
  if(prior.replay){
    const run=await rt.runs.getRun(s,i,prior.replay.runId,ctx);
    return run.ok?run.value:hidden();
  }
  if(found.revision!==expected)throw new Refusal(409,'revision_conflict');
  const next=await services.runs.submit(s,i,found.connection.connection_id,'ingest',found.ingestion,'connector-'+digest({id,key}).slice(7),found.connection.revision,ctx);
  if(next instanceof Denied)throw next.refusal;
  const run=await rt.runs.getRun(s,i,next.run.id,ctx);
  if(!run.ok)throw new Refusal(404,'not_found');
  await finishIdempotent(s,principal.subjectId,operation,key,fingerprint,{runId:next.run.id});
  return run.value;
}
