// DAT-287: snippets belong to Transformation. ACL is the common policy, never metadata sent by screen.
import {randomUUID} from 'node:crypto';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {record} from '@datacube/audit';
import {Denied,hidden,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import type {QuerySnippet,QuerySnippetRequest,QuerySnippetPage} from '@datacube/contracts-ts';
import {currentPolicyVersion,decideAndAudit,ownsPermissionTarget} from '@datacube/policy';
import type {DecideOptions,PermissionTarget} from '@datacube/policy';
import {signCursor,verifyCursor} from '@datacube/search';

type Context={requestId:string};
interface Row {snippet_id:string;owner_subject_id:string;trigger:string;description:string;code:string;revision:number;created_at:Date;updated_at:Date;deleted_at:Date|null}
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'body',reason:'invalid'}]);
const conflict=()=>new Refusal(409,'revision_conflict');
async function load(s:TenantSession,ws:string,id:string):Promise<Row|null>{return (await s.query<Row>('SELECT * FROM transformacao.query_snippets WHERE tenant_id=$1 AND workspace_id=$2 AND snippet_id=$3',[s.tenantId,ws,id])).rows[0]??null;}
export async function snippetPermissionTarget(s:TenantSession,ws:string,id:string):Promise<PermissionTarget|null>{
 const r=await load(s,ws,id);return r&&!r.deleted_at?{ownerSubjectId:r.owner_subject_id,ownerKind:'human',resourceKind:'query_snippet',revision:String(r.revision),columns:[]}:null;
}
export function createQuerySnippetsService(options:{policy:DecideOptions;cursorKey:Uint8Array}){
 const {policy,cursorKey}=options;
 const scope=(s:TenantSession,i:ResolvedIdentity)=>[s.tenantId,i.principal.workspaceId] as const;
 async function audit(s:TenantSession,i:ResolvedIdentity,id:string,operation:string,allowed:boolean,c:Context){await record(s,{principal:i.principal,operation,resource:{kind:'query_snippet',id},decision:allowed?'allowed':'denied',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,policy.versionKey),requestId:c.requestId,payload:{}});}
 async function allowed(s:TenantSession,i:ResolvedIdentity,r:Row,op:string,c:Context){
  if(ownsPermissionTarget(i,{ownerSubjectId:r.owner_subject_id,ownerKind:'human'})){await audit(s,i,r.snippet_id,`snippets.${op}`,true,c);return true;}
  const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'query_snippet',id:r.snippet_id,version:'current'},operation:op,purpose:i.principal.purpose},c,policy);
  return decision.allow&&decision.rowFilterDigest===null;
 }
 async function project(s:TenantSession,i:ResolvedIdentity,r:Row,c:Context):Promise<QuerySnippet>{return {id:r.snippet_id,trigger:r.trigger,description:r.description,code:r.code,ownerSubjectId:r.owner_subject_id,revision:r.revision,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString(),deletedAt:r.deleted_at?.toISOString()??null,canEdit:await allowed(s,i,r,'write',c),canDelete:await allowed(s,i,r,'delete',c)};}
 async function readable(s:TenantSession,i:ResolvedIdentity,id:string,c:Context){const r=await load(s,i.principal.workspaceId,id);return r&&await allowed(s,i,r,'read',c)?r:null;}
 function fields(body:unknown):QuerySnippetRequest{
  if(!isValid('QuerySnippetRequest',body))throw invalid();
  const v=body as QuerySnippetRequest;if(!v.code.trim()||/[\u0000]/.test(v.code+v.description))throw invalid();return v;
 }
 // Receipts keep only ID; repetition always reauthorizes and projects the current state, without private old text.
 async function mutate(s:TenantSession,i:ResolvedIdentity,id:string|null,body:unknown,expected:number|null,key:string,action:'create'|'update'|'delete'|'restore',c:Context):Promise<QuerySnippet|Denied>{
  const input=action==='create'||action==='update'?fields(body):null;
  const [t,ws]=scope(s,i),op=`snippets.${action}:${ws}`,hash=digest({id,input,expected});
  const own=i.principal.subjectKind==='human'&&!i.delegate;
  if(action==='create'&&!own){await audit(s,i,'new','snippets.create',false,c);return new Denied(403,'forbidden');}
  // Same order of permission service: policy before item, including on replay.
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${t}\nmetastore`]);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${t}\n${ws}`]);
  const prior=await beginIdempotent<{id:string}>(s,i.principal.subjectId,op,key,hash);
  let r=id?await readable(s,i,id,c):null;
  if(id&&(!r||!await allowed(s,i,r,action==='update'?'write':'delete',c)))return hidden();
  if(prior.replay){const current=await readable(s,i,prior.replay.id,c);return current&&(action==='create'||await allowed(s,i,current,action==='update'?'write':'delete',c))?project(s,i,current,c):hidden();}
  if(r&&(r.revision!==expected||Boolean(r.deleted_at)!==(action==='restore')))throw conflict();
  if(input||action==='restore'){
   const trigger=input?.trigger??r!.trigger,owner=r?.owner_subject_id??i.principal.subjectId;
   // Serializes names of the same author; another author may have the same place.
   await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`snippet-name:${t}:${ws}:${owner}`]);
   if((await s.query('SELECT 1 FROM transformacao.query_snippets WHERE tenant_id=$1 AND workspace_id=$2 AND owner_subject_id=$3 AND lower(trigger)=lower($4) AND deleted_at IS NULL AND snippet_id<>$5',[t,ws,owner,trigger,id??''])).rows.length)throw conflict();
  }
  if(action==='create'){
   const count=(await s.query<{n:string}>('SELECT count(*) AS n FROM transformacao.query_snippets WHERE tenant_id=$1 AND workspace_id=$2 AND owner_subject_id=$3',[t,ws,i.principal.subjectId])).rows[0]!.n;
   if(Number(count)>=1000)throw new Refusal(429,'quota_exceeded');
   id=randomUUID();await s.query('INSERT INTO transformacao.query_snippets(tenant_id,workspace_id,snippet_id,owner_subject_id,trigger,description,code) VALUES($1,$2,$3,$4,$5,$6,$7)',[t,ws,id,i.principal.subjectId,input!.trigger,input!.description,input!.code]);
  }else{
   const result=await s.query(`UPDATE transformacao.query_snippets SET trigger=$4,description=$5,code=$6,revision=revision+1,updated_at=clock_timestamp(),deleted_at=${action==='delete'?'clock_timestamp()':action==='restore'?'NULL':'deleted_at'} WHERE tenant_id=$1 AND workspace_id=$2 AND snippet_id=$3 AND revision=$7 RETURNING snippet_id`,[t,ws,id,input?.trigger??r!.trigger,input?.description??r!.description,input?.code??r!.code,expected]);
   if(!result.rows.length)throw conflict();
  }
  await audit(s,i,id!,`snippets.${action}`,true,c);
  await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id});
  return project(s,i,(await load(s,ws,id!))!,c);
 }
 return {
  async get(s:TenantSession,i:ResolvedIdentity,id:string,c:Context):Promise<QuerySnippet|Denied>{const r=await readable(s,i,id,c);return r?project(s,i,r,c):hidden();},
  async list(s:TenantSession,i:ResolvedIdentity,q:{limit?:number;cursor?:string;includeDeleted?:boolean;prefix?:string},c:Context):Promise<QuerySnippetPage>{
   const limit=q.limit??10;if(!Number.isInteger(limit)||limit<1||limit>100)throw invalid();
   const [t,ws]=scope(s,i),binding={t,w:ws,s:i.principal.subjectId,p:await currentPolicyVersion(s,ws,policy.versionKey),f:digest({deleted:!!q.includeDeleted,prefix:q.prefix??'',groups:i.principal.groups,purpose:i.principal.purpose}),l:String(limit)};
   const offset=q.cursor?verifyCursor(cursorKey,'workspace-cursor',q.cursor,binding,Date.now(),{staleKeys:['p']}):0;
   const items:QuerySnippet[]=[];let position=offset,more=false;
   // Cursor is position in the ID set; each item remains authorized in this request.
   outer:while(true){const rows=(await s.query<Row>('SELECT * FROM transformacao.query_snippets WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::boolean OR deleted_at IS NULL) AND lower(left(trigger,length($5)))=lower($5) ORDER BY lower(trigger),snippet_id OFFSET $4 LIMIT 100',[t,ws,!!q.includeDeleted,position,q.prefix??''])).rows;
    for(const r of rows){if(await allowed(s,i,r,'read',c)){if(items.length===limit){more=true;break outer;}items.push(await project(s,i,r,c));}position++;}
    if(rows.length<100)break;
   }
   return {items,nextCursor:more?signCursor(cursorKey,'workspace-cursor',binding,position,Date.now()+600000):null};
  },
  create:(s:TenantSession,i:ResolvedIdentity,b:unknown,k:string,c:Context)=>mutate(s,i,null,b,null,k,'create',c),
  update:(s:TenantSession,i:ResolvedIdentity,id:string,b:unknown,e:number,k:string,c:Context)=>mutate(s,i,id,b,e,k,'update',c),
  remove:(s:TenantSession,i:ResolvedIdentity,id:string,e:number,k:string,c:Context)=>mutate(s,i,id,null,e,k,'delete',c),
  restore:(s:TenantSession,i:ResolvedIdentity,id:string,e:number,k:string,c:Context)=>mutate(s,i,id,null,e,k,'restore',c),
 };
}
