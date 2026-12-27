import {customPipeline,isCustomPipeline} from './custom-projection.ts';
// Projection of the real SQL/OData pipelines in the public record already read by Jobs & Pipelines.
// Operations remain canonical; it does not create file connector, import or parallel state.
import { Denied, hidden, beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { ConnectorSpec, Run } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { createDatabaseService } from './database-service.ts';
import type { DatabaseOperationRow } from './database-service.ts';
import { createODataService } from './odata-service.ts';
import type { Runtime, IngestionContext } from './runtime.ts';

export interface ConnectorCandidate { connector_id:string; created_at:Date; family:'file'|'database'|'odata'|'custom'|'zerobus' }

export async function connectorCandidates(s:TenantSession,w:string,after:{createdAt:Date;id:string}|null,size:number,archived:boolean):Promise<ConnectorCandidate[]> {
  return (await s.query<ConnectorCandidate>(`SELECT * FROM (
    SELECT connector_id,created_at,'file'::text AS family FROM dados.connectors WHERE tenant_id=$1 AND workspace_id=$2 AND (archived_at IS NOT NULL)=$6
    UNION ALL
    SELECT 'database-'||substring(stream_key FROM 8),min(created_at),'database' FROM dados.database_operations WHERE tenant_id=$1 AND workspace_id=$2 AND NOT $6 AND kind='ingestion' AND stream_key IS NOT NULL GROUP BY stream_key
    UNION ALL
    SELECT 'odata-'||substring(stream_key FROM 8),min(created_at),'odata' FROM dados.odata_operations WHERE tenant_id=$1 AND workspace_id=$2 AND NOT $6 AND kind='ingestion' AND stream_key IS NOT NULL GROUP BY stream_key
    UNION ALL
    SELECT 'custom-'||substring(stream_key FROM 8),min(created_at),'custom' FROM dados.custom_operations WHERE tenant_id=$1 AND workspace_id=$2 AND NOT $6 AND kind='ingest' GROUP BY stream_key
    UNION ALL
    SELECT 'zerobus-'||dataset_id,min(created_at),'zerobus' FROM dados.zerobus_batches WHERE tenant_id=$1 AND workspace_id=$2 AND NOT $6 AND run_id IS NOT NULL GROUP BY dataset_id
  ) candidates WHERE ($3::timestamptz IS NULL OR (created_at,connector_id)<($3,$4)) ORDER BY created_at DESC,connector_id DESC LIMIT $5`,[s.tenantId,w,after?.createdAt??null,after?.id??null,size,archived])).rows;
}

async function latestTabular(s:TenantSession,w:string,id:string) {
  const match=/^(database|odata)-([a-f0-9]{64})$/.exec(id);
  if(!match)return null;
  const family=match[1] as 'database'|'odata',stream=`sha256:${match[2]}`;
  // The name of the table comes only from the enum above; all values remain parameterized and under RLS.
  const table=family==='database'?'dados.database_operations':'dados.odata_operations';
  const latest=(await s.query<DatabaseOperationRow&{sequence:string}>(`SELECT * FROM ${table} WHERE tenant_id=$1 AND workspace_id=$2 AND stream_key=$3 AND kind='ingestion' ORDER BY sequence DESC LIMIT 1`,[s.tenantId,w,stream])).rows[0];
  return latest?.dataset_id ? {family,table,stream,latest,datasetId:latest.dataset_id} : null;
}

export async function tabularConnector(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,ctx:IngestionContext):Promise<{spec:ConnectorSpec;revision:number}|Denied|null> {
  if(isCustomPipeline(id))return customPipeline(rt,s,i,id,ctx);
  if(id.startsWith('zerobus-')){
    const w=i.principal.workspaceId,dataset=id.slice('zerobus-'.length);
    const row=(await s.query<{revision:string}>('SELECT count(*) AS revision FROM dados.zerobus_batches WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND run_id IS NOT NULL',
      [s.tenantId,w,dataset])).rows[0];
    const revision=Number(row?.revision??0);
    if(!Number.isSafeInteger(revision)||revision<1)return hidden();
    const table=await rt.catalog.tableOfDataset(s,w,dataset);
    if(!table)return hidden();
    const target={catalog:table.catalog,schema:table.schema,table:table.table};
    const access=await rt.catalog.tableDataset(s,i,target,'read',ctx);
    if(access instanceof Denied||access.datasetId!==dataset)return hidden();
    return {revision,spec:assertValid<ConnectorSpec>('ConnectorSpec',{
      ref:{tenantId:s.tenantId,workspaceId:w,kind:'connector',id,version:String(revision)},adapter:'zerobus',
      mode:'incremental',source:'urn:datacube:ingestion:zerobus:'+dataset,secret:null,cursor:null,offset:null,watermark:null,
      deletePolicy:'ignore',dedupeKeys:[],schemaDrift:'reject',delivery:'at_least_once',stableOffsets:false,permissions:['read'],
      name:table.table,dataset:{tenantId:s.tenantId,workspaceId:w,kind:'dataset',id:dataset,version:'1'},
      destination:{...target,mode:'use_existing'},archived:false,canArchive:false,
    })};
  }
  if(!/^(database|odata)-[a-f0-9]{64}$/.test(id))return null;
  const w=i.principal.workspaceId,loaded=await latestTabular(s,w,id);
  if(!loaded)return hidden();
  const {family,table,stream,latest,datasetId}=loaded;
  const options={catalog:rt.catalog,runs:rt.runs,policy:rt.policy,now:rt.now,destinations:[],enabled:false};
  const service=family==='database'?createDatabaseService(options):createODataService(options);
  const connection=await service.get(s,i,latest.connection_id,ctx);
  if(connection instanceof Denied||await rt.catalog.getAsset(s,i,datasetId,ctx) instanceof Denied)return hidden();
  let cursor=null;
  const dataAccess=await rt.catalog.datasetAccess(s,i,datasetId,ctx);
  if(!(dataAccess instanceof Denied)&&dataAccess.unrestricted){
    const confirmed=(await s.query<DatabaseOperationRow>(`SELECT op.* FROM ${table} op JOIN fundacao.runs r ON r.tenant_id=op.tenant_id AND r.workspace_id=op.workspace_id AND r.run_id=op.run_id
      WHERE op.tenant_id=$1 AND op.workspace_id=$2 AND op.stream_key=$3 AND op.report IS NOT NULL AND r.state='succeeded' AND r.receipt->>'attemptId'=op.report_attempt_id ORDER BY op.sequence DESC LIMIT 1`,[s.tenantId,w,stream])).rows[0];
    if(confirmed){const view=await service.operationView(s,w,confirmed as DatabaseOperationRow&{kind:'test'|'ingestion'});if(view.state==='succeeded')cursor=view.watermark;}
  }
  const revision=Number(latest.sequence);
  if(!Number.isSafeInteger(revision))throw new Refusal(422,'quota_exceeded');
  const body=latest.request;
  const spec=assertValid<ConnectorSpec>('ConnectorSpec',{
    ref:{tenantId:s.tenantId,workspaceId:w,kind:'connector',id,version:String(revision)},adapter:family,
    mode:body.mode==='full'?'snapshot':'incremental',source:`urn:datacube:ingestion:${family}:${latest.connection_id}:${encodeURIComponent(body.sourceSchema)}:${encodeURIComponent(body.sourceTable)}`,
    secret:connection.password,cursor:cursor?JSON.stringify(cursor):null,offset:cursor?JSON.stringify(cursor):null,watermark:cursor?.type==='timestamp'?cursor.value:null,
    deletePolicy:'ignore',dedupeKeys:[],schemaDrift:'reject',delivery:'at_least_once',stableOffsets:false,permissions:['read'],
    name:body.target.table,dataset:{tenantId:s.tenantId,workspaceId:w,kind:'dataset',id:datasetId,version:'1'},
    destination:{...body.target,mode:body.mode==='full'?'replace':'use_existing'},archived:false,canArchive:false,
  });
  return {spec,revision};
}

type TabularServices = { database:ReturnType<typeof createDatabaseService>|null; odata:ReturnType<typeof createODataService>|null };

export async function startTabularConnector(rt:Runtime, services:TabularServices, s:TenantSession, i:ResolvedIdentity, id:string, expected:number, key:string, ctx:IngestionContext):Promise<Run|Denied> {
  const principal=i.principal, w=principal.workspaceId;
  // The same stream does not choose two concurrent revisions. Owner admission still
  // confers permissions, egress, connection, destination, cursor and execution competition.
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`connector-start:${s.tenantId}:${w}:${id}`]);
  const loaded=await latestTabular(s,w,id);
  if(!loaded)return hidden();
  const {family,latest,datasetId}=loaded, service=services[family];
  if(!service)throw new Refusal(503,'dependency_unavailable');
  const connection=await service.get(s,i,latest.connection_id,ctx);
  if(connection instanceof Denied||await rt.catalog.getAsset(s,i,datasetId,ctx) instanceof Denied)return hidden();
  const operation='ingestion.connector.start', fingerprint=digest({workspaceId:w,id,expected});
  const prior=await beginIdempotent<{runId:string}>(s,principal.subjectId,operation,key,fingerprint);
  if(prior.replay){
    const run=await rt.runs.getRun(s,i,prior.replay.runId,ctx);
    return run.ok?run.value:hidden();
  }
  if(Number(latest.sequence)!==expected)throw new Refusal(409,'revision_conflict');
  const {config:_,...request}=latest.request;
  const started=await service.submit(s,i,latest.connection_id,'ingestion',request,'connector-'+digest({id,key}).slice(7),connection.revision,ctx);
  if(started instanceof Denied)throw started.refusal;
  const run=await rt.runs.getRun(s,i,started.run.id,ctx);
  if(!run.ok)throw new Refusal(404,'not_found');
  await finishIdempotent(s,principal.subjectId,operation,key,fingerprint,{runId:started.run.id});
  return run.value;
}
