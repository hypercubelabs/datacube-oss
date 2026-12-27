// DAT-123: Tess queue run in the same closed sandbox, without socket or private bytes in API.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { createOntologyService } from '../../../platform/ontology/src/index.ts';
import { createVolumesService } from '../../../platform/volumes/src/index.ts';
import { Denied } from '../../../platform/catalog/src/index.ts';
import { executionIdentity } from '../../../platform/runs/src/index.ts';
import { processMediaExtraction, scanMediaExtractionTenants, MediaExtractionError, processDocumentParsing, scanDocumentParsingTenants, DOCUMENT_PARSING_COLUMNS } from '../../../platform/ai/tess/src/index.ts';
import type { IngestionService } from '../../../platform/ingestion/src/index.ts';
import type { MediaExtractor, MediaSourcePort } from '../../../platform/ai/tess/src/index.ts';
import type { Database } from '../../../platform/db/src/index.ts';
import type { CatalogService } from '../../../platform/catalog/src/index.ts';
import type { Storage } from '../../../platform/storage/src/index.ts';
import type { SnapshotReader } from '../../../platform/ontology/src/index.ts';
import type { RuntimeProfile } from './profiles.ts';
import { dockerSandbox } from './sandbox.ts';
import type { SandboxRunner } from './sandbox.ts';
import { mediaWorkerOf } from './docker-policy.ts';
import { DockerError } from './docker-client.ts';
import type { DockerClient } from './docker-client.ts';

/** Claim de Runs and media reserve share the same admission section in the host. */
export function createAdmissionLock(){
 let tail:Promise<unknown>=Promise.resolve();
 return <T>(work:()=>Promise<T>):Promise<T>=>{const next=tail.then(work);tail=next.catch(()=>{});return next;};
}

/** Exclusive media inventory: orphan or uncertain create prevents releasing physical reserve. */
export function managedMediaSandbox(client:DockerClient,worker:string,clock=Date.now){
 let uncertainUntil=0,refused='';
 const runner=dockerSandbox({...client,async create(body,name){
  try{const id=await client.create(body,name);uncertainUntil=0;return id;}
  catch(e){if(!(e instanceof DockerError&&e.status>=400&&e.status<500))uncertainUntil=clock()+60000;throw e;}
 }});
 return {runner,async reconcile():Promise<boolean>{
  try{
   const ids=await client.listManaged(worker);
   for(const id of ids)await client.remove(id);
   if((await client.listManaged(worker)).length)return false;
   if(ids.length)uncertainUntil=0;
   refused='';
   return clock()>=uncertainUntil;
  }catch(e){
   // The match waits for this inventory: without the reason in the log, a proxy refusal turns wait changes. A line for reason.
   const reason=e instanceof DockerError?`${e.status}`:'unavailable';
   if(reason!==refused){refused=reason;console.warn(JSON.stringify({source:'sandbox',event:'inventory_refused',worker,reason}));}
   return false;
  }
 }};
}

/** The final envelope comes out of the sandbox memory only, with Logging Docker disabled. */
export function mediaSandboxExtractor(runner:SandboxRunner,profile:RuntimeProfile|undefined,worker:string,signal?:AbortSignal):MediaExtractor{
 return {async extract(input){
  if(!profile)throw new MediaExtractionError('unavailable');
  const result=await runner({profile,attempt:`media-${randomUUID()}`,worker,memoryBytes:512*1024**2,timeoutMs:210000,cpuSeconds:200,outputBytes:1024*1024,signal,
   job:{source:'media-extraction-v1',entrypoint:'extract',secrets:{},files:{'media.dat':Buffer.from(input.bytes)},parameters:{mimeType:input.mimeType,mode:input.mode,language:input.language,sha256:createHash('sha256').update(input.bytes).digest('hex')}}});
  if(result.outcome!=='ok')throw new MediaExtractionError(result.outcome==='timeout'?'timeout':['oom','cpu','output_limit'].includes(result.outcome)?'limit':result.outcome==='infra'?'unavailable':'failed');
  const body=result.value as {extractionError?:unknown;segments?:unknown;extractorVersion?:unknown}|null;
  if(body?.extractionError){const code=body.extractionError;throw new MediaExtractionError(code==='unsupported'||code==='limit'||code==='timeout'||code==='unavailable'?code:'failed');}
  if(!body||!Array.isArray(body.segments)||body.extractorVersion!=='media-v1')throw new MediaExtractionError('failed');
  return {segments:body.segments,extractorVersion:`media-v1/${profile.digest}`};
 }};
}

export type ParsedElement={index:number;page:number|null;type:string;text:string;markdown:string;method:'embedded'|'ocr'|'docx'};
export type ParseIncomplete={error:'time budget exceeded'|'text limit exceeded';fromPage?:number;fromElement?:number};
export type ParseOutcome={ok:true;elements:ParsedElement[];extractorVersion:string;incomplete?:ParseIncomplete}|{ok:false;error:'unsupported'|'limit'|'timeout'|'unavailable'|'ocr_unavailable'|'failed'};
/** AIM-02: a file per closed sandbox; a file failure turns its outcome and never drops the batch. */
export function documentParsingSandbox(runner:SandboxRunner,profile:RuntimeProfile|undefined,worker:string,signal?:AbortSignal){
 return async(input:{bytes:Uint8Array;mimeType:string;mode:'auto'|'ocr';language:'auto'|'pt'|'en'}):Promise<ParseOutcome>=>{
  if(!profile)return {ok:false,error:'unavailable'};
  const result=await runner({profile,attempt:`parse-${randomUUID()}`,worker,memoryBytes:512*1024**2,timeoutMs:210000,cpuSeconds:200,outputBytes:1024*1024,signal,
   job:{source:'document-parsing-v1',entrypoint:'parse',secrets:{},files:{'doc.dat':Buffer.from(input.bytes)},parameters:{mimeType:input.mimeType,mode:input.mode,language:input.language,sha256:createHash('sha256').update(input.bytes).digest('hex')}}});
  if(result.outcome!=='ok')return {ok:false,error:result.outcome==='timeout'?'timeout':['oom','cpu','output_limit'].includes(result.outcome)?'limit':result.outcome==='infra'?'unavailable':'failed'};
  const body=result.value as {extractionError?:unknown;elements?:unknown;extractorVersion?:unknown;incomplete?:{error?:unknown;fromPage?:unknown;fromElement?:unknown}}|null;
  if(body?.extractionError){const c=body.extractionError;return {ok:false,error:c==='unsupported'||c==='limit'||c==='timeout'||c==='unavailable'||c==='ocr_unavailable'?c:'failed'};}
  if(!body||!Array.isArray(body.elements)||body.extractorVersion!=='docparse-v1')return {ok:false,error:'failed'};
  const inc=body.incomplete,incomplete:ParseIncomplete|undefined=inc&&(inc.error==='time budget exceeded'||inc.error==='text limit exceeded')?{error:inc.error as ParseIncomplete['error'],...(typeof inc.fromPage==='number'?{fromPage:inc.fromPage}:{}),...(typeof inc.fromElement==='number'?{fromElement:inc.fromElement}:{})}:undefined;
  return {ok:true,elements:body.elements as ParsedElement[],extractorVersion:`docparse-v1/${profile.digest}`,...(incomplete?{incomplete}:{})};
 };
}

interface Options {db:Database;catalog:CatalogService;storage:Storage;reader:SnapshotReader;policyKey:Uint8Array;systemUrl:string;subject:string;worker:string;client:DockerClient;profiles:RuntimeProfile[];reserve(id:string,bytes:number):Promise<boolean>;release(id:string):void;gate?:{check():Promise<{open:boolean}>};ingestion?:IngestionService}
export function createMediaRuntime(o:Options){
 // pg belongs to the workspace platform, as well as the other dispatcher dependencies.
 const {Pool}=createRequire(new URL('../../../platform/package.json',import.meta.url))('pg');
 const pool=new Pool({connectionString:o.systemUrl,max:1,idleTimeoutMillis:30000,connectionTimeoutMillis:5000,statement_timeout:5000});
 const policy={versionKey:o.policyKey},ontology=createOntologyService({catalog:o.catalog,reader:o.reader,policy,cursorKey:randomBytes(32)});
 const volumes=createVolumesService({policy,catalog:o.catalog,s3:o.storage.s3});
 const source:MediaSourcePort={resolve:(s,i,id,p,c)=>ontology.resolveMediaSource(s,i,id,p,c),async read(s,i,src,c){const v=src.value.value,file=await volumes.readFile(s,i,v.volume.id,v.path,c);return file instanceof Denied?file:{bytes:file.bytes,mimeType:file.contentType};}};
 const mediaWorker=mediaWorkerOf(o.worker);
 const physical=managedMediaSandbox(o.client,mediaWorker);
 const clean=async(signal:AbortSignal)=>{while(true){if(await physical.reconcile())return true;if(signal.aborted)return false;await delay(2000,undefined,{signal}).catch(()=>{});}};
 return {recover:clean,async run(signal:AbortSignal){
  const extractor=mediaSandboxExtractor(physical.runner,o.profiles.find(p=>p.engineId==='media-extraction'),mediaWorker,signal);
  while(!signal.aborted){
   try{if(await physical.reconcile()&&(!o.gate||(await o.gate.check()).open)){
    const tenants=await scanMediaExtractionTenants((sql,values)=>pool.query(sql,values));
    for(const tenantId of tenants){
     if(signal.aborted||o.gate&&!(await o.gate.check()).open)break;
     const reservation=`media-${randomUUID()}`;
     if(!await o.reserve(reservation,512*1024**2))break;
     try{await processMediaExtraction({db:o.db,tenantId,subject:o.subject,source,extractor,...(o.gate?{gate:o.gate}:{}),identityFor:(s,p)=>executionIdentity(s,p,{refreshPrincipal:true})});}
     finally{if(await clean(signal))o.release(reservation);}
    }
    // AIM-02: Document Parsing of Volume files, in the same closed sandbox and in the same memory reserve.
    if(o.ingestion){
     const ingestion=o.ingestion,parse=documentParsingSandbox(physical.runner,o.profiles.find(p=>p.engineId==='media-extraction'),mediaWorker,signal);
     for(const tenantId of await scanDocumentParsingTenants((sql,values)=>pool.query(sql,values))){
      if(signal.aborted||o.gate&&!(await o.gate.check()).open)break;
      const reservation=`media-${randomUUID()}`;
      if(!await o.reserve(reservation,512*1024**2))break;
      try{await processDocumentParsing({db:o.db,tenantId,subject:o.subject,...(o.gate?{gate:o.gate}:{}),identityFor:(s,p)=>executionIdentity(s,p,{refreshPrincipal:true}),
       read:async(s,i,volume,path,c)=>{const file=await volumes.readFile(s,i,volume,path,c);return file;},
       parse,
       async publish(s,i,{jobId,destination,jsonl},c){
        const connector=await ingestion.createConnector(s,i,{name:`Document Parsing ${destination.table}`.slice(0,120),adapter:'file',classification:'internal',dedupeKeys:[],schemaDrift:'reject',file:{format:'json',columns:DOCUMENT_PARSING_COLUMNS.map(column=>({column}))},destination},`docparse-${jobId}-connector`,c);
        if(connector instanceof Denied)return connector;
        const sent=await ingestion.upload(s,i,{connectorId:connector.ref.id,fileName:`${jobId}.json`,bytes:jsonl,key:`docparse-${jobId}-upload`},c);
        return sent instanceof Denied?sent:{connectorId:connector.ref.id,importId:sent.receipt.ref.id};
       }});}
      finally{if(await clean(signal))o.release(reservation);}
     }
    }
   }}catch{console.warn('media_extraction_worker_unavailable');}
   await delay(2000,undefined,{signal}).catch(()=>{});
  }
 },close:()=>pool.end()};
}
