import { randomUUID, createHash } from 'node:crypto';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent, Denied, hidden } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import type { Database, TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { MediaSource } from '@datacube/ontology';
import { record } from '@datacube/audit';
import { signCursor, verifyCursor } from '@datacube/search';

type Mode='auto'|'ocr'|'transcribe';
type Language='auto'|'pt'|'en';
type State='queued'|'running'|'succeeded'|'failed'|'stale';
type ErrorCode='unsupported'|'limit'|'timeout'|'unavailable'|'failed';
export class MediaExtractionError extends Error {
 readonly code:ErrorCode;
 constructor(code:ErrorCode){super('media extraction failed');this.name='MediaExtractionError';this.code=code;}
}
export type MediaSegment={index:number;text:string;method:'embedded'|'ocr'|'asr';page?:number;startMillis?:number;endMillis?:number};
export interface MediaExtractor { extract(input:{bytes:Uint8Array;mimeType:string;mode:Mode;language:Language}):Promise<{segments:MediaSegment[];extractorVersion:string}> }
export interface MediaSourcePort {
 resolve(s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,ctx:{requestId:string;lock?:boolean}):Promise<MediaSource|Denied>;
 read(s:TenantSession,i:ResolvedIdentity,source:MediaSource,ctx:{requestId:string}):Promise<{bytes:Uint8Array;mimeType:string}|Denied>;
}
type Row={workspace_id:string;extraction_id:string;object_id:string;property_name:string;source:MediaSource;source_digest:string;binding_digest:string;mode:Mode;language:Language;requester_id:string;requester_kind:'human'|'service';purpose:string;state:State;attempts:number;fence:number;extractor_version:string|null;error_code:ErrorCode|null;created_at:Date;updated_at:Date;completed_at:Date|null};
type Page={limit?:number;cursor?:string;q?:string};
type Request={expectedDigest:string;mode:Mode;language:Language};
type Context={requestId:string;lock?:boolean};
const view=(r:Row)=>({id:r.extraction_id,objectId:r.object_id,property:r.property_name,sourceDigest:r.source_digest,mode:r.mode,language:r.language,state:r.state,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString(),completedAt:r.completed_at?.toISOString()??null,extractorVersion:r.extractor_version,error:r.error_code});
const binding=(s:MediaSource)=>digest(s.value);
const scope=(s:TenantSession,i:ResolvedIdentity)=>[s.tenantId,i.principal.workspaceId];
const invalid=()=>new Refusal(400,'invalid_schema');
const sourceOf=async(port:MediaSourcePort,s:TenantSession,i:ResolvedIdentity,id:string,property:string,ctx:Context)=>port.resolve(s,i,id,property,ctx);

export function createMediaExtractionService(options:{source:MediaSourcePort;cursorKey:Uint8Array}) {
 if(options.cursorKey.length<32)throw new RangeError('cursorKey');
 const getRow=async(s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,id:string,src:MediaSource)=>{
  const row=(await s.query<Row>('SELECT * FROM tess.media_extractions WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=$3 AND property_name=$4 AND extraction_id=$5 AND binding_digest=$6',[...scope(s,i),objectId,property,id,binding(src)])).rows[0];
  return row??null;
 };
 const page=(s:TenantSession,i:ResolvedIdentity,src:MediaSource,query:Page,kind:string,objectId:string,property:string,extractionId:string|null,generation:string|null=null)=>{
  const limit=query.limit??50;if(!Number.isInteger(limit)||limit<1||limit>100||typeof query.q==='string'&&query.q.length>256)throw invalid();
  const b={u:'media-extraction',t:s.tenantId,w:i.principal.workspaceId,s:i.principal.subjectId,d:i.delegate?.subjectId??null,p:src.policyVersion,m:digest({binding:binding(src),generation}),f:digest({kind,objectId,property,extractionId,q:query.q??null,limit,purpose:i.principal.purpose})};
  const now=Date.now(),offset=query.cursor?verifyCursor(options.cursorKey,'ontology-cursor',query.cursor,b,now,{staleKeys:['p','m']}):0;
  return {limit,offset,next:(more:boolean)=>more?signCursor(options.cursorKey,'ontology-cursor',b,offset+limit,Math.min(now+300000,Date.parse(i.principal.sessionExpiresAt))):null};
 };
 return {
  async create(s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,input:unknown,expected:number,key:string,ctx:Context){
   if(i.delegate||i.principal.delegatedSubjectId!==undefined)return hidden();
   if(!isValid('MediaExtractionRequest' as never,input)||!Number.isSafeInteger(expected)||expected<1)throw invalid();
   const body=input as Request;assertIdempotencyKey(key);const op='tess.media-extraction.create',hash=digest({workspaceId:i.principal.workspaceId,objectId,property,expected,body});
   const prior=await beginIdempotent<{id:string}>(s,i.principal.subjectId,op,key,hash);
   const src=await sourceOf(options.source,s,i,objectId,property,prior.replay?ctx:{...ctx,lock:true});if(src instanceof Denied)return hidden();
   if(prior.replay){const row=await getRow(s,i,objectId,property,prior.replay.id,src);return row?view(row):hidden();}
   if(src.revision!==expected)throw new Refusal(409,'revision_conflict');
   if(src.value.value.digest!==body.expectedDigest)throw new Refusal(409,'revision_conflict');
   const id=`extract-${randomUUID()}`;
   const row=(await s.query<Row>(`INSERT INTO tess.media_extractions (tenant_id,workspace_id,extraction_id,object_id,property_name,source,source_digest,binding_digest,mode,language,requester_id,requester_kind,purpose,state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'queued') RETURNING *`,[...scope(s,i),id,objectId,property,JSON.stringify(src),body.expectedDigest,binding(src),body.mode,body.language,i.principal.subjectId,i.principal.subjectKind,i.principal.purpose])).rows[0]!;
   await record(s,{principal:i.principal,operation:op,resource:{kind:'media-extraction',id},decision:'allowed',policyVersion:src.policyVersion,requestId:ctx.requestId,payload:{objectId,property,digest:body.expectedDigest,mode:body.mode,language:body.language}});
   await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id});return view(row);
  },
  async get(s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,id:string,ctx:Context){const src=await sourceOf(options.source,s,i,objectId,property,ctx);if(src instanceof Denied)return hidden();const row=await getRow(s,i,objectId,property,id,src);return row?view(row):hidden();},
  async list(s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,q:Page,ctx:Context){const src=await sourceOf(options.source,s,i,objectId,property,ctx);if(src instanceof Denied)return hidden();const args=[...scope(s,i),objectId,property,binding(src)];const generation=(await s.query<{generation:string}>('SELECT count(*)::text AS generation FROM tess.media_extractions WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=$3 AND property_name=$4 AND binding_digest=$5',args)).rows[0]!.generation;const p=page(s,i,src,q,'list',objectId,property,null,generation);const rows=(await s.query<Row>('SELECT * FROM tess.media_extractions WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=$3 AND property_name=$4 AND binding_digest=$5 ORDER BY created_at DESC, extraction_id DESC LIMIT $6 OFFSET $7',[...args,p.limit+1,p.offset])).rows;return {items:rows.slice(0,p.limit).map(view),nextCursor:p.next(rows.length>p.limit)};},
  async segments(s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,id:string,q:Page,ctx:Context){const src=await sourceOf(options.source,s,i,objectId,property,ctx);if(src instanceof Denied)return hidden();const row=await getRow(s,i,objectId,property,id,src);if(!row)return hidden();const p=page(s,i,src,q,'segments',objectId,property,id);const rows=(await s.query<{body:MediaSegment}>(`SELECT body FROM tess.media_extraction_segments WHERE tenant_id=$1 AND workspace_id=$2 AND extraction_id=$3 AND ($4='' OR strpos(lower(body->>'text'),lower($4))>0) ORDER BY segment_index LIMIT $5 OFFSET $6`,[...scope(s,i),id,q.q??'',p.limit+1,p.offset])).rows;return {items:rows.slice(0,p.limit).map(r=>r.body),nextCursor:p.next(rows.length>p.limit)};}
 };
}

export interface MediaWorkerOptions {db:Pick<Database,'withTenant'>;tenantId:string;subject:string;identityFor(s:TenantSession,p:Principal):Promise<ResolvedIdentity|null>;source:MediaSourcePort;extractor:MediaExtractor;gate?:{check():Promise<{open:boolean}>}}
function principal(tenantId:string,r:Row):Principal{return {tenantId,workspaceId:r.workspace_id,subjectId:r.requester_id,subjectKind:r.requester_kind,groups:[],purpose:r.purpose,sessionExpiresAt:new Date(Date.now()+60000).toISOString()};}
const same=(a:MediaSource,b:MediaSource)=>binding(a)===binding(b);
const validateResult=(out:{segments:MediaSegment[];extractorVersion:string})=>{
 if(!out||typeof out.extractorVersion!=='string'||out.extractorVersion.length<1||out.extractorVersion.length>256||!Array.isArray(out.segments)||out.segments.length>100000)throw new Error('invalid result');
 let size=0;for(let n=0;n<out.segments.length;n++){const seg=out.segments[n]!;if(!isValid('MediaExtractionSegment' as never,seg)||seg.index!==n)throw new Error('invalid segment');size+=Buffer.byteLength(seg.text,'utf8');if(size>512*1024)throw new Error('result limit');}
};
/** Scanner receives system role connection; only tenant_id leaves the table. */
export async function scanMediaExtractionTenants(query:(sql:string,values?:unknown[])=>Promise<{rows:{tenant_id:string}[]}>):Promise<string[]>{return (await query(`SELECT DISTINCT tenant_id FROM tess.media_extractions WHERE (state='queued' AND (retry_at IS NULL OR retry_at<=clock_timestamp())) OR (state='running' AND lease_until<=clock_timestamp()) ORDER BY tenant_id`)).rows.map(r=>r.tenant_id);}
/** Claim and publication are distinct transactions; an unsuccessful attempt never publishes. */
export async function processMediaExtraction(o:MediaWorkerOptions):Promise<'idle'|'succeeded'|'failed'|'stale'>{
 const tx=<T>(fn:(s:TenantSession)=>Promise<T>)=>o.db.withTenant(o.tenantId,async s=>{if(o.gate&&!(await o.gate.check()).open)throw new Refusal(503,'dependency_unavailable');return fn(s);},{subject:o.subject});
 await tx(async s=>{await s.query(`UPDATE tess.media_extractions SET state='failed',error_code='failed',lease_until=NULL,updated_at=clock_timestamp(),completed_at=clock_timestamp() WHERE tenant_id=$1 AND state='running' AND attempts>=3 AND lease_until<=clock_timestamp()`,[o.tenantId]);});
 const claimed=await tx(async s=>(await s.query<Row>(`UPDATE tess.media_extractions SET state='running',attempts=attempts+1,fence=fence+1,lease_until=clock_timestamp()+interval '240 seconds',updated_at=clock_timestamp() WHERE (tenant_id,workspace_id,extraction_id)=(SELECT tenant_id,workspace_id,extraction_id FROM tess.media_extractions WHERE tenant_id=$1 AND ((state='queued' AND (retry_at IS NULL OR retry_at<=clock_timestamp())) OR (state='running' AND lease_until<=clock_timestamp())) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,[o.tenantId])).rows[0]);
 if(!claimed)return 'idle';const ctx={requestId:`media-${randomUUID()}`};
 try{
  const ready=await tx(async s=>{const i=await o.identityFor(s,principal(o.tenantId,claimed));if(!i)return null;const src=await o.source.resolve(s,i,claimed.object_id,claimed.property_name,ctx);if(src instanceof Denied||!same(src,claimed.source))return null;const content=await o.source.read(s,i,src,ctx);if(content instanceof Denied)return null;if(content.bytes.byteLength>16*1024*1024||`sha256:${createHash('sha256').update(content.bytes).digest('hex')}`!==claimed.source_digest)throw new Error('invalid bytes');return content;});
  if(!ready){await tx(async s=>{await s.query(`UPDATE tess.media_extractions SET state='stale',lease_until=NULL,updated_at=clock_timestamp(),completed_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND extraction_id=$3 AND fence=$4 AND state='running' AND lease_until>clock_timestamp()`,[o.tenantId,claimed.workspace_id,claimed.extraction_id,claimed.fence]);});return 'stale';}
  const output=await o.extractor.extract({...ready,mode:claimed.mode,language:claimed.language});validateResult(output);
  return await tx(async s=>{const lock=(await s.query<Row>(`SELECT * FROM tess.media_extractions WHERE tenant_id=$1 AND workspace_id=$2 AND extraction_id=$3 AND fence=$4 AND state='running' AND lease_until>clock_timestamp() FOR UPDATE`,[o.tenantId,claimed.workspace_id,claimed.extraction_id,claimed.fence])).rows[0];if(!lock)return 'stale';const i=await o.identityFor(s,principal(o.tenantId,claimed));const src=i?await o.source.resolve(s,i,claimed.object_id,claimed.property_name,{...ctx,lock:true}):null;if(!i||!src||src instanceof Denied||!same(src,claimed.source)){await s.query(`UPDATE tess.media_extractions SET state='stale',lease_until=NULL,updated_at=clock_timestamp(),completed_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND extraction_id=$3`,[o.tenantId,claimed.workspace_id,claimed.extraction_id]);return 'stale';}await s.query(`INSERT INTO tess.media_extraction_segments (tenant_id,workspace_id,extraction_id,segment_index,body) SELECT $1,$2,$3,(entry->>'index')::integer,entry FROM jsonb_array_elements($4::jsonb) AS entry`,[o.tenantId,claimed.workspace_id,claimed.extraction_id,JSON.stringify(output.segments)]);const completed=await s.query(`UPDATE tess.media_extractions SET state='succeeded',lease_until=NULL,error_code=NULL,extractor_version=$4,updated_at=clock_timestamp(),completed_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND extraction_id=$3 AND fence=$5 AND state='running' AND lease_until>clock_timestamp() RETURNING extraction_id`,[o.tenantId,claimed.workspace_id,claimed.extraction_id,output.extractorVersion,claimed.fence]);if(!completed.rowCount)throw new Error('lease expired');await record(s,{principal:i.principal,operation:'tess.media-extraction.complete',resource:{kind:'media-extraction',id:claimed.extraction_id},decision:'allowed',policyVersion:src.policyVersion,requestId:ctx.requestId,payload:{segments:output.segments.length,extractorVersion:output.extractorVersion}});return 'succeeded';});
 }catch(error){const code=error instanceof MediaExtractionError?error.code:'failed',terminal=['unsupported','limit','timeout'].includes(code);await tx(async s=>{await s.query(`UPDATE tess.media_extractions SET state=CASE WHEN $6 OR attempts>=3 THEN 'failed' ELSE 'queued' END,error_code=$5,lease_until=NULL,retry_at=CASE WHEN $6 OR attempts>=3 THEN NULL ELSE clock_timestamp()+interval '30 seconds' END,updated_at=clock_timestamp(),completed_at=CASE WHEN $6 OR attempts>=3 THEN clock_timestamp() ELSE NULL END WHERE tenant_id=$1 AND workspace_id=$2 AND extraction_id=$3 AND fence=$4 AND state='running' AND lease_until>clock_timestamp()`,[o.tenantId,claimed.workspace_id,claimed.extraction_id,claimed.fence,code,terminal]);});return 'failed';}
}
