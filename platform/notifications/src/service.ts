import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { NotificationDestination, NotificationDelivery, NotificationAttempt, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { withAccountScope } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decide, decideAndAudit, currentPolicyVersion, publishPolicy } from '@datacube/policy';
import type { DecideOptions, PermissionTarget } from '@datacube/policy';
import { operationsFor } from '@datacube/policy';
import type { NotificationConfig, NotificationEvent, NotificationTransport } from './transport.ts';
import type { NotificationVault } from './vault.ts';
export type NotificationContext = { requestId: string };
export type NotificationSourceRef = { kind:'alert'|'job'|'data_quality'|'action'|'automation'|'budget'|'dashboard'|'model'|'open_sharing_activation'; id:string;runId?:string;event?:string;
 dashboardSnapshot?: { subjectId: string; version: string };
 /** Only for internal sources (data quality): e-mails that replaces the recipients of a e-mail type destination. Never accepted by the public route. */
 to?:string[] };
/** The owner checks read and dono/execute before returning only name, status and link. */
export interface NotificationSource { read(s:TenantSession,i:ResolvedIdentity,source:NotificationSourceRef,ctx:NotificationContext):Promise<NotificationEvent|null> }
export interface NotificationsOptions { policy:DecideOptions; source:NotificationSource; vault:NotificationVault; transport:Pick<NotificationTransport,'validate'>;
 /** Limit of shipments lined per person (subject) per minute, adding all the destinations of workspace. Standard 30. */
 enqueuePerMinute?:number }
type DestinationRow={destination_id:string;name:string;type:NotificationConfig['type'];secret_ref:SecretRef;revision:number;deleted_at:Date|null;created_at:Date;updated_at:Date};
type DeliveryRow={delivery_id:string;destination_id:string;source:Omit<NotificationSourceRef,'kind'>&{kind:NotificationSourceRef['kind']|'test'};state:NotificationDelivery['state'];attempts:number;created_at:Date;updated_at:Date};
type AttemptRow={attempt_id:string;delivery_id:string;attempt_no:number;state:NotificationAttempt['state'];occurred_at:Date;finished_at:Date|null;error_code:NotificationAttempt['errorCode']};
const hidden=():never=>{throw new Refusal(404,'not_found');};
const invalid=():never=>{throw new Refusal(400,'invalid_schema');};
const view=(r:DestinationRow):NotificationDestination=>assertValid('NotificationDestination',{id:r.destination_id,name:r.name,type:r.type,revision:r.revision,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString()});
const delivery=(r:DeliveryRow,attemptLog:NotificationAttempt[]=[]):NotificationDelivery=>{
 const {dashboardSnapshot: _snapshot, ...source}=r.source;
 return assertValid<NotificationDelivery>('NotificationDelivery',{id:r.delivery_id,destinationId:r.destination_id,source,state:r.state,attempts:r.attempts,attemptLog,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString()});
};
export async function authorizeNotificationAdmin(s:TenantSession,i:ResolvedIdentity,op:string,ctx:NotificationContext,policy:DecideOptions){
 if(i.delegate||i.principal.tenantId!==s.tenantId||!i.principal.groups.includes('admin'))return hidden();
 if(op!=='read')await authorizeNotificationAdmin(s,i,'read',ctx,policy);
 // Workspace administration uses existing project policy without creating parallel ACL.
 const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'project',id:i.principal.workspaceId,version:'current'},operation:op,purpose:i.principal.purpose},ctx,policy);
 if(!decision.allow||decision.rowFilterDigest!==null)return hidden();return decision.policyVersion;
}
/**
 * * Permission port per item (kind notification_destination), such as compute_pool: only the policy grants power, including to those who created it. Can use = run (read+execute) queue
 * upload; Can manage includes granting. Owner appears only as author.
 */
export async function notificationDestinationPermissionTarget(s:TenantSession,ws:string,id:string):Promise<PermissionTarget|null>{
 // Global destination is in the workspace default (account) and is read by identities of other workspaces (DAT-248 3b).
 const r=(await withAccountScope(s,()=>s.query<{owner_subject_id:string;revision:number}>('SELECT owner_subject_id,revision FROM acoes.notification_destinations WHERE tenant_id=$1 AND workspace_id=$2 AND destination_id=$3 AND deleted_at IS NULL',[s.tenantId,ws,id]))).rows[0];
 return r?{ownerSubjectId:r.owner_subject_id,ownerKind:'human',resourceKind:'notification_destination',revision:String(r.revision),columns:[]}:null;
}
export function createNotificationsService(o:NotificationsOptions){
 const perMinute=o.enqueuePerMinute??30;
 if(!Number.isInteger(perMinute)||perMinute<1||perMinute>600)throw new RangeError('invalid notifications queue ceiling');
 const load=async(s:TenantSession,i:ResolvedIdentity,id:string,deleted=false,lock=false):Promise<DestinationRow>=>{
  const r=(await s.query<DestinationRow>(`SELECT * FROM acoes.notification_destinations WHERE tenant_id=$1 AND workspace_id=$2 AND destination_id=$3 ${deleted?'':'AND deleted_at IS NULL'} ${lock?'FOR UPDATE':''}`,[s.tenantId,i.principal.workspaceId,id])).rows[0];return r??hidden();
 };
 const mutate=async<T>(s:TenantSession,i:ResolvedIdentity,op:string,key:string,payload:unknown,ctx:NotificationContext,effect:()=>Promise<T>):Promise<T>=>{
  const operation=`notifications.${op}.${digest(i.principal.workspaceId).slice(7,39)}`,sum=digest(payload);
  const prior=await beginIdempotent<T>(s,i.principal.subjectId,operation,assertIdempotencyKey(key),sum);if(prior.replay!==null)return prior.replay;
  const result=await effect();
  await record(s,{principal:i.principal,operation:`notifications.${op}`,resource:{kind:'notification-destination',id:i.principal.workspaceId},decision:'allowed',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,o.policy.versionKey),requestId:ctx.requestId,payload:{digest:sum}});
  await finishIdempotent(s,i.principal.subjectId,operation,key,sum,result);return result;
 };
 const input=(schema:string,body:unknown)=>{
  if(!isValid(schema as 'NotificationDestinationCreate',body))return invalid();
  const b=body as {name:string;type:NotificationConfig['type'];config:NotificationConfig};
  if(b.type!==b.config.type)return invalid();o.transport.validate(b.config);return b;
 };
 /** Line requires you to be able to use the destination (read+execut in the item without line filter); without this the destination "does not exist" for the person. */
 const canUse=async(s:TenantSession,i:ResolvedIdentity,d:DestinationRow,ctx:NotificationContext)=>{
  for(const operation of operationsFor('notification_destination','run')){
   const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'notification_destination',id:d.destination_id,version:String(d.revision)},operation,purpose:i.principal.purpose},ctx,o.policy);
   if(!decision.allow||decision.rowFilterDigest!==null)return hidden();
  }
 };
 const queue=async(s:TenantSession,i:ResolvedIdentity,d:DestinationRow,source:DeliveryRow['source'],key:string,ctx:NotificationContext,expected?:number)=>{await canUse(s,i,d,ctx);return mutate(s,i,'enqueue',key,{destinationId:d.destination_id,source,expected:expected??null},ctx,async()=>{
  if(expected!==undefined&&expected!==d.revision)throw new Refusal(409,'revision_conflict');
  // Teto per person and minute, serialized per person (the countdown and the INSERT do not run in parallel).Idempotent replica has returned before here and does not consume.
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`notifications-enqueue/${s.tenantId}/${i.principal.workspaceId}/${i.principal.subjectKind}/${i.principal.subjectId}`]);
  const recent=(await s.query<{count:string}>("SELECT count(*) AS count FROM acoes.notification_deliveries WHERE tenant_id=$1 AND workspace_id=$2 AND created_by=$3 AND created_kind=$4 AND created_at>clock_timestamp()-interval '1 minute'",[s.tenantId,i.principal.workspaceId,i.principal.subjectId,i.principal.subjectKind])).rows[0]!;
  if(Number(recent.count)>=perMinute)throw new Refusal(429,'quota_exceeded');
  const r=(await s.query<DeliveryRow>("INSERT INTO acoes.notification_deliveries(tenant_id,workspace_id,delivery_id,destination_id,source,created_by,created_kind,purpose,state,destination_revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'queued',$9) RETURNING *",[s.tenantId,i.principal.workspaceId,randomUUID(),d.destination_id,JSON.stringify(source),i.principal.subjectId,i.principal.subjectKind,i.principal.purpose,d.revision])).rows[0]!;return delivery(r);
 });};
 return {
  /** First destination of e-mail (SMTP) that one can use; null when there is no registered or released. */
  async mailDestination(s:TenantSession,i:ResolvedIdentity,ctx:NotificationContext):Promise<string|null>{
   if(i.delegate||i.principal.tenantId!==s.tenantId)return null;
   const rows=(await s.query<DestinationRow>("SELECT * FROM acoes.notification_destinations WHERE tenant_id=$1 AND workspace_id=$2 AND type='email' AND deleted_at IS NULL ORDER BY destination_id LIMIT 50",[s.tenantId,i.principal.workspaceId])).rows;
   for(const d of rows){try{await canUse(s,i,d,ctx);return d.destination_id;}catch(e){if(!(e instanceof Refusal))throw e;}}
   return null;
  },
  /** E-mail for arbitrary addresses (monitor failure, user alert) by transporting SMTP from a e-mail destination that the person can use. Internal origin. */
  async enqueueMail(s:TenantSession,i:ResolvedIdentity,body:{to:string[];source:NotificationSourceRef},key:string,ctx:NotificationContext){
   if(i.delegate||i.principal.tenantId!==s.tenantId||!['data_quality','budget','alert','job','dashboard','model','open_sharing_activation'].includes(body.source.kind))return hidden();
   if(!Array.isArray(body.to)||body.to.length<1||body.to.length>50||!body.to.every(a=>typeof a==='string'&&a.length<=254&&/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(a)))return invalid();
   const snapshot=body.source.dashboardSnapshot;
   if(snapshot&&(body.source.kind!=='dashboard'||body.to.length!==1||!/^v[1-9][0-9]{0,8}$/.test(snapshot.version)||!snapshot.subjectId))return invalid();
   if(!await o.source.read(s,i,body.source,ctx))return hidden();
   const id=await this.mailDestination(s,i,ctx);if(!id)throw new Refusal(422,'capability_unsupported',[{field:'destination',reason:'unsupported'}],{message:'Nenhum destino de e-mail (SMTP) cadastrado ou liberado para envio.'});
   return queue(s,i,await load(s,i,id),{...body.source,to:[...new Set(body.to)]},key,ctx);
  },
  /** R2A (ALR-14). Warning of an alert assessment at a destination (internal origin): the message is mounted on the upload with the event and the result of the evaluation. */
  async enqueueAlert(s:TenantSession,i:ResolvedIdentity,body:{destinationId:string;alertId:string;evaluationId:string;event:'triggered'|'ok'},key:string,ctx:NotificationContext):Promise<string>{
   if(i.delegate||i.principal.tenantId!==s.tenantId||!['triggered','ok'].includes(body.event))return hidden();
   const source:NotificationSourceRef={kind:'alert',id:body.alertId,runId:body.evaluationId,event:body.event};
   if(!await o.source.read(s,i,source,ctx))return hidden();
   return (await queue(s,i,await load(s,i,body.destinationId),source,key,ctx)).id;
  },
  /** R3B (DSH-18). Notice of a scheduled dashboard update in a destination (internal origin; owner resolves name, status and link). */
  async enqueueDashboard(s:TenantSession,i:ResolvedIdentity,body:{destinationId:string;dashboardId:string},key:string,ctx:NotificationContext):Promise<string>{
   if(i.delegate||i.principal.tenantId!==s.tenantId)return hidden();
   const source:NotificationSourceRef={kind:'dashboard',id:body.dashboardId};
   if(!await o.source.read(s,i,source,ctx))return hidden();
   return (await queue(s,i,await load(s,i,body.destinationId),source,key,ctx)).id;
  },
  /**
   * * R3B. Destinations that a person can use (Can use: read and run on the item, without line filter), for alert selectors, jobs, query schedule
   * and dashboard signature: as in reference, the destination that the registry administrator is available to those who can use it. Only
   * name and type; configuration and secret never leave. Reading without effect: the decision is not audited here, only in use (row).
   */
  async listUsable(s:TenantSession,i:ResolvedIdentity,q:{cursor?:string;limit?:number}={}){
   if(i.delegate||i.principal.tenantId!==s.tenantId)return hidden();
   const limit=q.limit??100;if(!Number.isInteger(limit)||limit<1||limit>200||q.cursor!==undefined&&!/^[a-f0-9-]{36}$/.test(q.cursor))return invalid();
   const rows=(await s.query<DestinationRow>("SELECT * FROM acoes.notification_destinations WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND ($3::text IS NULL OR destination_id>$3) ORDER BY destination_id LIMIT 500",[s.tenantId,i.principal.workspaceId,q.cursor??null])).rows;
   // Up to 500 destinations per page read; the cursor follows the last destination seen, so no page loses usable destination.
   const items:DestinationRow[]=[];let seen:string|null=null;
   for(const d of rows){
    let allowed=true;
    for(const operation of operationsFor('notification_destination','run')){
     const decision=await decide(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'notification_destination',id:d.destination_id,version:String(d.revision)},operation,purpose:i.principal.purpose},o.policy);
     if(!decision.allow||decision.rowFilterDigest!==null){allowed=false;break;}
    }
    if(allowed){if(items.length===limit)return assertValid('NotificationDestinationPage',{items:items.map(view),nextCursor:seen});items.push(d);}
    seen=d.destination_id;
   }
   return assertValid('NotificationDestinationPage',{items:items.map(view),nextCursor:rows.length===500?seen:null});
  },
  /** DAT-126. Destination type if the person can use it (Can use); null otherwise. */
  async destinationType(s:TenantSession,i:ResolvedIdentity,id:string,ctx:NotificationContext):Promise<NotificationConfig['type']|null>{
   if(i.delegate||i.principal.tenantId!==s.tenantId)return null;
   try{const d=await load(s,i,id);await canUse(s,i,d,ctx);return d.type;}catch(e){if(e instanceof Refusal)return null;throw e;}
  },
  /** DAT-126. Warning of an Action call (internal origin; owner resolves only name, status and link). Returns the delivery id. */
  async enqueueAction(s:TenantSession,i:ResolvedIdentity,body:{destinationId:string;invocationId:string},key:string,ctx:NotificationContext):Promise<string>{
   if(i.delegate||i.principal.tenantId!==s.tenantId)return hidden();
   const source:NotificationSourceRef={kind:'action',id:body.invocationId};
   if(!await o.source.read(s,i,source,ctx))return hidden();
   return (await queue(s,i,await load(s,i,body.destinationId),source,key,ctx)).id;
  },
  /** DAT-132. Warning of an automation execution (internal origin; owner resolves only name, status and link). Returns the delivery id. */
  async enqueueAutomation(s:TenantSession,i:ResolvedIdentity,body:{destinationId:string;runId:string},key:string,ctx:NotificationContext):Promise<string>{
   if(i.delegate||i.principal.tenantId!==s.tenantId)return hidden();
   const source:NotificationSourceRef={kind:'automation',id:body.runId};
   if(!await o.source.read(s,i,source,ctx))return hidden();
   return (await queue(s,i,await load(s,i,body.destinationId),source,key,ctx)).id;
  },
  /** DAT-126. Status, attempts and last error code of deliveries (no destination, secret or body). */
  async deliveryStatus(s:TenantSession,workspaceId:string,ids:string[]):Promise<Map<string,{state:NotificationDelivery['state'];attempts:number;lastError:string|null}>>{
   const out=new Map<string,{state:NotificationDelivery['state'];attempts:number;lastError:string|null}>();if(!ids.length)return out;
   const rows=(await s.query<{delivery_id:string;state:NotificationDelivery['state'];attempts:number;last_error:string|null}>("SELECT q.delivery_id,q.state,q.attempts,(SELECT a.error_code FROM acoes.notification_attempts a WHERE a.tenant_id=q.tenant_id AND a.workspace_id=q.workspace_id AND a.delivery_id=q.delivery_id AND a.state IN ('failed','interrupted') ORDER BY a.attempt_no DESC LIMIT 1) AS last_error FROM acoes.notification_deliveries q WHERE q.tenant_id=$1 AND q.workspace_id=$2 AND q.delivery_id=ANY($3::text[])",[s.tenantId,workspaceId,ids])).rows;
   for(const r of rows)out.set(r.delivery_id,{state:r.state,attempts:r.attempts,lastError:r.state==='delivered'?null:r.last_error});return out;
  },
  async checkUse(s:TenantSession,i:ResolvedIdentity,id:string,ctx:NotificationContext){if(i.delegate||i.principal.tenantId!==s.tenantId)return hidden();await canUse(s,i,await load(s,i,id),ctx);},
  async list(s:TenantSession,i:ResolvedIdentity,ctx:NotificationContext,q:{cursor?:string;limit?:number}={}){
   await authorizeNotificationAdmin(s,i,'read',ctx,o.policy);const limit=q.limit??100;if(!Number.isInteger(limit)||limit<1||limit>200||q.cursor!==undefined&&!/^[a-f0-9-]{36}$/.test(q.cursor))return invalid();
   const rows=(await s.query<DestinationRow>("SELECT * FROM acoes.notification_destinations WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND ($3::text IS NULL OR destination_id>$3) ORDER BY destination_id LIMIT $4",[s.tenantId,i.principal.workspaceId,q.cursor??null,limit+1])).rows;
   return assertValid('NotificationDestinationPage',{items:rows.slice(0,limit).map(view),nextCursor:rows.length>limit?rows[limit-1]!.destination_id:null});
  },
  async get(s:TenantSession,i:ResolvedIdentity,id:string,ctx:NotificationContext){await authorizeNotificationAdmin(s,i,'read',ctx,o.policy);return view(await load(s,i,id));},
  async create(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,ctx:NotificationContext){
   await authorizeNotificationAdmin(s,i,'create',ctx,o.policy);const b=input('NotificationDestinationCreate',body);
   const result=await mutate(s,i,'create',key,body,ctx,async()=>{
    const id=randomUUID(),ref=await o.vault.put(s,{actor:i.principal,requestId:ctx.requestId},{workspaceId:i.principal.workspaceId,id:`notification.${id}`,revision:'1',config:b.config});
    const r=(await s.query<DestinationRow>('INSERT INTO acoes.notification_destinations(tenant_id,workspace_id,destination_id,name,type,secret_ref,owner_subject_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[s.tenantId,i.principal.workspaceId,id,b.name,b.type,JSON.stringify(ref),i.principal.subjectId])).rows[0]!;
    // Whoever creates gets Can manage in the item (creation does not give power by itself; the workspace administrator also has the grant of the type).
    await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:`notification-manager-${id}`,workspaceId:i.principal.workspaceId,subject:{kind:i.principal.subjectKind,id:i.principal.subjectId},resource:{kind:'notification_destination',id},operations:operationsFor('notification_destination','manage')});
    return view(r);
   });await load(s,i,result.id);return result;
  },
  async update(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,ctx:NotificationContext){
   await authorizeNotificationAdmin(s,i,'write',ctx,o.policy);const row=await load(s,i,id,false,true),b=input('NotificationDestinationUpdate',body);if(b.type!==row.type)return invalid();
   return mutate(s,i,'update',key,{id,body,expected},ctx,async()=>{if(expected!==row.revision)throw new Refusal(409,'revision_conflict');
    const revision=row.revision+1,ref=await o.vault.put(s,{actor:i.principal,requestId:ctx.requestId},{workspaceId:i.principal.workspaceId,id:`notification.${id}`,revision:String(revision),config:b.config});
    const r=(await s.query<DestinationRow>('UPDATE acoes.notification_destinations SET name=$4,secret_ref=$5,revision=$6,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND destination_id=$3 RETURNING *',[s.tenantId,i.principal.workspaceId,id,b.name,JSON.stringify(ref),revision])).rows[0]!;return view(r);
   });
  },
  async remove(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,ctx:NotificationContext){
   await authorizeNotificationAdmin(s,i,'delete',ctx,o.policy);const row=await load(s,i,id,true,true);
   await mutate(s,i,'delete',key,{id,expected},ctx,async()=>{if(row.deleted_at)return hidden();if(expected!==row.revision)throw new Refusal(409,'revision_conflict');
    await s.query('UPDATE acoes.notification_destinations SET deleted_at=clock_timestamp(),revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND destination_id=$3',[s.tenantId,i.principal.workspaceId,id]);return {ok:true};
   });
  },
  async enqueue(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,ctx:NotificationContext){
   if(i.delegate||i.principal.tenantId!==s.tenantId)return hidden();if(!isValid('NotificationDeliveryRequest',body))return invalid();
   const b=body as {destinationId:string;source:NotificationSourceRef};if(b.source.to!==undefined)return invalid();if(!!b.source.runId!==!!b.source.event||b.source.runId&&b.source.kind!=='job')return invalid();if(!await o.source.read(s,i,b.source,ctx))return hidden();const d=await load(s,i,b.destinationId);
   return queue(s,i,d,b.source,key,ctx);
  },
  async test(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,ctx:NotificationContext){
   await authorizeNotificationAdmin(s,i,'write',ctx,o.policy);const d=await load(s,i,id);const config=await o.vault.open(s,i.principal,ctx.requestId,d.secret_ref);o.transport.validate(config);
   return queue(s,i,d,{kind:'test',id},key,ctx,expected);
  },
  async getDelivery(s:TenantSession,i:ResolvedIdentity,id:string,ctx:NotificationContext){
   await authorizeNotificationAdmin(s,i,'read',ctx,o.policy);const row=(await s.query<DeliveryRow>('SELECT * FROM acoes.notification_deliveries WHERE tenant_id=$1 AND workspace_id=$2 AND delivery_id=$3',[s.tenantId,i.principal.workspaceId,id])).rows[0];if(!row)return hidden();
   const logs=(await s.query<AttemptRow>('SELECT * FROM acoes.notification_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND delivery_id=$3 ORDER BY attempt_no',[s.tenantId,i.principal.workspaceId,id])).rows;
   return delivery(row,logs.map(a=>({id:a.attempt_id,deliveryId:a.delivery_id,number:a.attempt_no,state:a.state,occurredAt:a.occurred_at.toISOString(),finishedAt:a.finished_at?.toISOString()??null,errorCode:a.error_code})));
  }
 };
}
export type NotificationsService=ReturnType<typeof createNotificationsService>;
