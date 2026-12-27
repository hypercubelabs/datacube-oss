import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { assertValid,isValid,digest,Refusal } from '@datacube/contracts-ts';
import type { AccessRequestDestination,AccessRequestDestinations,AccessRequestDestinationsRequest } from '@datacube/contracts-ts';
import { record } from '@datacube/audit';
import { currentPolicyVersion,decideAndAudit,decideCatalogAndAudit,catalogBindingAccess } from './index.ts';
import type { DecideOptions } from './index.ts';
import { createObjectMetadataService } from './object-metadata.ts';
import type { MetadataTargetPort,MetadataTarget } from './object-metadata.ts';
import { ownsPermissionTargetAt } from './permissions.ts';
import { operationsFor } from './permission-levels.ts';

type Kind='catalog'|'schema'|'dataset'|'function'|'metastore';
type Context={requestId:string};
type Local={destinations:AccessRequestDestination[];sendToOwners?:boolean;revision:number};
export interface AccessDestinationPorts {
 target:MetadataTargetPort;
 isAdmin(s:TenantSession,i:ResolvedIdentity):Promise<boolean>;
 ownerEmail(s:TenantSession,ws:string,subject:string):Promise<string|null>;
 notification(s:TenantSession,ws:string,id:string):Promise<{revision:string}|null>;
 metastoreWorkspace:string;
 adminIdentity(s:TenantSession,i:ResolvedIdentity,ws:string):Promise<ResolvedIdentity|null>;
}
const invalid=()=>new Refusal(400,'invalid_schema');
const section='access-request-destinations';

export function createAccessRequestDestinationsService(policy:DecideOptions,ports:AccessDestinationPorts){
 const metadata=createObjectMetadataService(policy,ports.target);
 async function local(s:TenantSession,ws:string,kind:string,id:string):Promise<Local>{
  const row=(await s.query<{value:Omit<Local,'revision'>;revision:number}>('SELECT value,revision FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4 AND section=$5',[s.tenantId,ws,kind,id,section])).rows[0];
  return {...(row?.value??{destinations:[]}),revision:row?.revision??1};
 }
 async function authorize(s:TenantSession,i:ResolvedIdentity,kind:Kind,id:string,write:boolean,ctx:Context):Promise<MetadataTarget|null>{
  if(i.principal.tenantId!==s.tenantId)throw new Refusal(404,'not_found');
  if(kind==='metastore'){
   if(id!==s.tenantId&&id!=='default'||!await ports.isAdmin(s,i))throw new Refusal(404,'not_found');
   await record(s,{principal:i.principal,operation:'access-destinations.metastore.'+(write?'manage':'read'),resource:{kind,id:s.tenantId},decision:'allowed',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,policy.versionKey),requestId:ctx.requestId,payload:{}});return null;
  }
  const target=await metadata.authorize(s,i,kind,id,false,ctx);
  const ws=target.workspaceId??i.principal.workspaceId,canonicalId=target.id??id;
  if(write&&!await catalogBindingAccess(s,i,{tenantId:s.tenantId,workspaceId:ws,kind,id:canonicalId,version:target.revision},'write'))throw new Refusal(403,'forbidden');
  if(!write||await ownsPermissionTargetAt(s,i,target)||await ports.isAdmin(s,i))return target;
  for(const operation of operationsFor(kind,'manage')){
   const {decision}=await decideCatalogAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws,kind,id:canonicalId,version:target.revision},operation,purpose:i.principal.purpose},ctx,policy);
   if(!decision.allow||decision.rowFilterDigest!==null||operation==='read'&&target.columns.some(c=>!decision.allowedColumns.includes(c)))throw new Refusal(403,'forbidden');
  }
  return target;
 }
 async function live(s:TenantSession,ws:string,destinations:AccessRequestDestination[]):Promise<AccessRequestDestination[]>{
  const values:AccessRequestDestination[]=[];
  for(const d of destinations)if(d.type!=='notification_destination'||await ports.notification(s,ws,d.value))values.push(d);
  return values;
 }
 async function get(s:TenantSession,i:ResolvedIdentity,kind:Kind,rawId:string,ctx:Context):Promise<AccessRequestDestinations>{
  const item=await authorize(s,i,kind,rawId,false,ctx),ws=item?.workspaceId??i.principal.workspaceId,id=kind==='metastore'?s.tenantId:item?.storageId??item?.id??rawId;
  const own=await local(s,kind==='metastore'?'default':ws,kind,id),config=kind==='metastore'?own:await local(s,'default','metastore',s.tenantId);
  const response=(effective:AccessRequestDestination[],source:AccessRequestDestinations['source'],inheritedFrom:AccessRequestDestinations['inheritedFrom']=null)=>assertValid<AccessRequestDestinations>('AccessRequestDestinations',{destinations:own.destinations,effective,source,inheritedFrom,revision:own.revision,canRequest:effective.length>0,...(kind==='metastore'?{sendToOwners:own.sendToOwners??true}:{})});
  const explicit=await live(s,kind==='metastore'?ports.metastoreWorkspace:ws,own.destinations);
  if(explicit.length)return response(explicit,'explicit');
  const parents=[...(item?.tagParents??[])].reverse().filter(p=>p.kind==='schema'||p.kind==='catalog');
  // Documented order: local explicit, local human Owner, then each parent (explicit or owner).
  if(kind!=='metastore')for(const scope of [{kind,id,target:item},...parents.map(p=>({...p,target:null}))]){
   if(scope.id!==id){const value=await live(s,ws,(await local(s,ws,scope.kind,scope.id)).destinations);if(value.length)return response(value,'inherited',{kind:scope.kind as 'catalog'|'schema',id:scope.id});}
   const owner=scope.target??await ports.target(s,ws,scope.kind,scope.id);
   if((config.sendToOwners??true)&&owner?.ownerKind==='human'&&owner.ownerSubjectId){const email=await ports.ownerEmail(s,ws,owner.ownerSubjectId);if(email&&isValid('AccessRequestDestination',{type:'email',value:email}))return response([{type:'email',value:email}],'owner',scope.id===id?null:{kind:scope.kind as 'catalog'|'schema',id:scope.id});}
  }
  return response(kind==='metastore'?[]:await live(s,ports.metastoreWorkspace,config.destinations),'default',kind==='metastore'?null:{kind:'metastore',id:s.tenantId});
 }
 return {get,async put(s:TenantSession,i:ResolvedIdentity,kind:Kind,rawId:string,body:AccessRequestDestinationsRequest,expected:number,key:string,ctx:Context):Promise<AccessRequestDestinations>{
  if(!isValid('AccessRequestDestinationsRequest',body)||!Number.isSafeInteger(expected)||expected<1||!/^[\x21-\x7e]{1,128}$/.test(key))throw invalid();
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${i.principal.workspaceId}`]);
  const item=await authorize(s,i,kind,rawId,true,ctx);
  if(kind!=='metastore'&&body.sendToOwners!==undefined)throw invalid();
  const ws=kind==='metastore'?'default':item?.workspaceId??i.principal.workspaceId,id=kind==='metastore'?s.tenantId:item?.storageId??item?.id??rawId;
  if(ws!==i.principal.workspaceId)await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${ws}`]);
  const unique=new Set<string>();
  for(const d of body.destinations){
   const fingerprint=d.type+':'+(d.type==='email'?d.value.toLowerCase():d.value);if(unique.has(fingerprint))throw invalid();unique.add(fingerprint);
   if(d.type==='redirect_url'){let url:URL;try{url=new URL(d.value);}catch{throw invalid();}if(!url.hostname||!['http:','https:'].includes(url.protocol)||url.username||url.password||/[\u0000-\u0020\u007f]/.test(d.value))throw invalid();}
   if(d.type==='notification_destination'){
    if(kind!=='metastore'&&ws!==i.principal.workspaceId)throw new Refusal(422,'capability_unsupported',[{field:'destinations',reason:'unsupported'}],{message:'Configure destinos de notificação no workspace de origem do catálogo.'});
    const destinationWorkspace=kind==='metastore'?ports.metastoreWorkspace:ws;
    const destinationIdentity=kind==='metastore'?await ports.adminIdentity(s,i,destinationWorkspace):i;
    const target=await ports.notification(s,destinationWorkspace,d.value);if(!target||!destinationIdentity)throw new Refusal(404,'not_found');
    for(const operation of operationsFor('notification_destination','run')){const {decision}=await decideAndAudit(s,destinationIdentity,{resource:{tenantId:s.tenantId,workspaceId:destinationWorkspace,kind:'notification_destination',id:d.value,version:target.revision},operation,purpose:destinationIdentity.principal.purpose},ctx,policy);if(!decision.allow||decision.rowFilterDigest!==null)throw new Refusal(404,'not_found');}
   }
  }
  const operation='access-destinations.'+digest({ws,kind,id}).slice(7,39),hash=digest({body,expected,...(kind!=='metastore'&&ws!==i.principal.workspaceId?{consumerWorkspaceId:i.principal.workspaceId}:{})});
  const receipt=(await s.query<{payload_digest:string;receipt:{result:AccessRequestDestinations}}>('SELECT payload_digest,receipt FROM fundacao.idempotency WHERE tenant_id=$1 AND subject_id=$2 AND operation=$3 AND key=$4 AND expires_at>clock_timestamp()',[s.tenantId,i.principal.subjectId,operation,key])).rows[0];
  if(receipt){if(receipt.payload_digest!==hash)throw new Refusal(409,'idempotency_conflict');return receipt.receipt.result;}
  const before=await local(s,ws,kind,id);if(before.revision!==expected)throw new Refusal(409,'revision_conflict');
  const value={destinations:body.destinations,...(kind==='metastore'?{sendToOwners:body.sendToOwners??before.sendToOwners??true}:{})};
  await s.query(`INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
   ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,section) DO UPDATE SET value=EXCLUDED.value,revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,[s.tenantId,ws,kind,id,section,JSON.stringify(value),expected+1,i.principal.subjectId]);
  const result=await get(s,i,kind,rawId,ctx);
  await record(s,{principal:i.principal,operation:'access-destinations.write',resource:{kind,id},decision:'allowed',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,policy.versionKey),requestId:ctx.requestId,payload:{digest:hash,revision:result.revision}});
  await s.query('DELETE FROM fundacao.idempotency WHERE tenant_id=$1 AND subject_id=$2 AND operation=$3 AND key=$4 AND expires_at<=clock_timestamp()',[s.tenantId,i.principal.subjectId,operation,key]);
  await s.query("INSERT INTO fundacao.idempotency(tenant_id,subject_id,operation,key,payload_digest,receipt,expires_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '24 hours')",[s.tenantId,i.principal.subjectId,operation,key,hash,JSON.stringify({result})]);
  return result;
 }};
}
