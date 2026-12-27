import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {Refusal} from '../../../platform/contracts-ts/src/index.ts';
import {Denied} from '../../../platform/catalog/src/index.ts';
import {createOntologyService} from '../../../platform/ontology/src/index.ts';
import {createVolumesService} from '../../../platform/volumes/src/index.ts';
import {executionIdentity} from '../../../platform/runs/src/index.ts';
import {createSemanticSource,createSemanticTables,processSemanticWork,scanSemanticTenants} from '../../../platform/ai/tess/src/index.ts';
import {SEMANTIC_MODEL_DIGEST,SemanticEmbeddingError} from '../../../platform/ai/tess/src/semantic-model.ts';
import type {SemanticEmbedder,MediaSourcePort} from '../../../platform/ai/tess/src/index.ts';
import type {Database} from '../../../platform/db/src/index.ts';
import type {CatalogService} from '../../../platform/catalog/src/index.ts';
import type {Storage} from '../../../platform/storage/src/index.ts';
import type {SnapshotReader} from '../../../platform/ontology/src/index.ts';
import type {RuntimeProfile} from './profiles.ts';
import type {SandboxRunner} from './sandbox.ts';
import {semanticWorkerOf} from './docker-policy.ts';
import type {DockerClient} from './docker-client.ts';
import {managedMediaSandbox} from './media-extraction.ts';

/** Closed protocol; this port never accepts a model URL, executable or filesystem path. */
export function semanticSandboxEmbedder(runner:SandboxRunner,profile:RuntimeProfile|undefined,worker:string,signal?:AbortSignal):SemanticEmbedder{
 return {async embed(input){
  if(!profile)throw new Refusal(503,'dependency_unavailable');
  if(input.modelDigest!==SEMANTIC_MODEL_DIGEST||input.texts.length<1||input.texts.length>32||!['document','query'].includes(input.purpose))throw new Refusal(422,'invalid_schema');
  if(input.texts.some(t=>typeof t!=='string'||t.length<1||t.length>512)||Buffer.byteLength(input.texts.join(''),'utf8')>32768)throw new Refusal(422,'invalid_schema');
  const result=await runner({profile,attempt:`semantic-${randomUUID()}`,worker,memoryBytes:512*1024**2,timeoutMs:60000,cpuSeconds:55,outputBytes:512*1024,signal,
   job:{source:'semantic-embedding-v1',entrypoint:'embed',secrets:{},parameters:input}});
  if(result.outcome!=='ok')throw new SemanticEmbeddingError(result.outcome==='timeout'?'timeout':['oom','cpu','output_limit'].includes(result.outcome)?'limit':'unavailable');
  const body=result.value as {vectors?:unknown;modelDigest?:unknown;truncated?:unknown;embeddingError?:unknown}|null;
  if(body?.embeddingError)throw new SemanticEmbeddingError(body.embeddingError==='timeout'?'timeout':body.embeddingError==='limit'?'limit':'unavailable');
  if(body?.modelDigest!==SEMANTIC_MODEL_DIGEST||!Array.isArray(body.vectors)||body.vectors.length!==input.texts.length||!Array.isArray(body.truncated)||body.truncated.length!==input.texts.length||body.truncated.some(x=>typeof x!=='boolean'))throw new Refusal(422,'invalid_schema');
  for(const vector of body.vectors){
   if(!Array.isArray(vector)||vector.length!==384||vector.some(x=>typeof x!=='number'||!Number.isFinite(x))||Math.abs(vector.reduce((sum,x)=>sum+x*x,0)-1)>0.002)throw new Refusal(422,'invalid_schema');
  }
  return {vectors:body.vectors,modelDigest:SEMANTIC_MODEL_DIGEST,truncated:body.truncated};
 }};
}

/** Unprivate loop error: only code and class. The message only enters for product itself errors (Refusal, SemanticEmbeddingError, RangeError reserve); pg errors and generics can load line values. */
export function describeWorkerError(error:unknown):{code:string;name:string;message?:string}{
 const e=error as {code?:unknown;status?:unknown;name?:unknown;constructor?:{name?:unknown}}|null;
 const name=String(typeof e?.constructor?.name==='string'&&e.constructor.name?e.constructor.name:'unknown').slice(0,64);
 const code=(typeof e?.code==='string'?e.code:typeof e?.status==='number'?String(e.status):name).slice(0,64);
 const known=error instanceof Refusal||error instanceof SemanticEmbeddingError||error instanceof RangeError;
 return known&&error instanceof Error?{code,name,message:error.message.slice(0,120)}:{code,name};
}
/** 1 s without failure; folds with each failure followed up to 60 s. */
export function semanticBackoffMs(failures:number):number{return failures<1?1000:Math.min(60000,1000*2**Math.min(failures,6));}

interface Options {db:Database;catalog:CatalogService;storage:Storage;reader:SnapshotReader;policyKey:Uint8Array;systemUrl:string;subject:string;worker:string;client:DockerClient;profiles:RuntimeProfile[];reserve(id:string,bytes:number):Promise<boolean>;release(id:string):void;gate?:{check():Promise<{open:boolean}>}}
export function createSemanticRuntime(o:Options){
 const {Pool}=createRequire(new URL('../../../platform/package.json',import.meta.url))('pg');
 const pool=new Pool({connectionString:o.systemUrl,max:1,idleTimeoutMillis:30000,connectionTimeoutMillis:5000,statement_timeout:5000});
 const policy={versionKey:o.policyKey},ontology=createOntologyService({catalog:o.catalog,reader:o.reader,policy,cursorKey:randomBytes(32)});
 const volumes=createVolumesService({policy,catalog:o.catalog,s3:o.storage.s3});
 const media:MediaSourcePort={resolve:(s,i,id,p,c)=>ontology.resolveMediaSource(s,i,id,p,c),async read(s,i,source,c){const value=source.value.value,file=await volumes.readFile(s,i,value.volume.id,value.path,c);return file instanceof Denied?file:{bytes:file.bytes,mimeType:file.contentType};}};
 const source=createSemanticSource({policy,ontology,media,tables:createSemanticTables({catalog:o.catalog,reader:o.reader}),cursorKey:o.policyKey});
 const worker=semanticWorkerOf(o.worker);
 const physical=managedMediaSandbox(o.client,worker);
 const clean=async(signal:AbortSignal)=>{while(true){if(await physical.reconcile())return true;if(signal.aborted)return false;await delay(2000,undefined,{signal}).catch(()=>{});}};
 return {
  recover:clean,
  async run(signal:AbortSignal){
   const embedder=semanticSandboxEmbedder(physical.runner,o.profiles.find(p=>p.engineId==='semantic-embedding'),worker,signal);
   let failures=0;
   while(!signal.aborted){
    try{if(await physical.reconcile()&&(!o.gate||(await o.gate.check()).open)){
     const tenants=await scanSemanticTenants((sql,values)=>pool.query(sql,values));
     for(const tenantId of tenants){
      if(signal.aborted||o.gate&&!(await o.gate.check()).open)break;
      const reservation=`semantic-${randomUUID()}`;
      if(!await o.reserve(reservation,512*1024**2))break;
      try{await processSemanticWork({db:o.db,tenantId,subject:o.subject,source,embedder,policy,cursorKey:o.policyKey,modelDigest:SEMANTIC_MODEL_DIGEST,...(o.gate?{gate:o.gate}:{}),identityFor:(s,p)=>executionIdentity(s,p,{refreshPrincipal:true})});}
      finally{if(await clean(signal))o.release(reservation);}
     }
    }failures=0;}catch(error){failures++;console.warn(JSON.stringify({source:'semantic',event:'worker_unavailable',failures,...describeWorkerError(error)}));}
    await delay(semanticBackoffMs(failures),undefined,{signal}).catch(()=>{});
   }
  },
  close:()=>pool.end(),
 };
}
