import {expireModelTraces} from '../../../ml/src/model-traces.ts';
import {Refusal} from '@datacube/contracts-ts';
import {assertIdempotencyKey,unwrap,Denied} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import {workspacePrincipalEmail} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {notificationEnabled,workspaceOption} from '@datacube/settings';
import type {ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import {notificationsRuntime} from '../notifications-runtime.ts';
const invalid=(field:string)=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const revision=(value:unknown)=>{if(typeof value!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(value))throw invalid('if-match');return Number(value.slice(1,-1));};
const query={type:'object',properties:{limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',maxLength:2048}},additionalProperties:false};
const module:ApiModule={name:'registered-models',register(app,context){
 const need=()=>{if(!context.registeredModels)throw new Refusal(503,'dependency_unavailable');return context.registeredModels;};
 const auth=authenticate(context);
 if(context.db)(context.schedulables??=[]).push({kind:'model-traces-retention',tick:expireModelTraces});
 app.get<{Params:{id:string}}>('/v1/model-endpoints/:id',{onRequest:auth},async request=>
  unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().servingEndpoint(session,identity,request.params.id,{requestId:request.id}))));
 app.post<{Params:{id:string}}>('/v1/model-endpoints/:id/invocations',{onRequest:auth,bodyLimit:131072},async request=>
  unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().invokeServing(session,identity,request.params.id,request.body,revision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id}))));
 /**
  * * DAT-272 (SET-26) "MLflow model registry email notifications", as in the reference: with the workspace option on (default), the new version
  * registered by another person sends a e-mail to the owner of the model. It exits by the e-mail (SMTP) destination that the logger can use, by queue
  * and by the notification output gateway; no e-mail destination, no e-mail from the owner or with the option turned off, nothing is queued and the
  * version log is the same. The idempotence key is the version: repeating the request does not send another e-mail.
  */
 const notifyOwner=async(s:TenantSession,i:ResolvedIdentity,id:string,number:number,ctx:{requestId:string})=>{
  if(!await workspaceOption(s,i.principal.workspaceId,'modelRegistryEmails'))return;
  const model=await need().getMetadata(s,i,id,ctx);if(model instanceof Denied||model.ownerSubjectId===i.principal.subjectId)return;
  // DAT-248 (SET-05): the owner turned this warning off in Settings › User › Notifications: nothing is queued and the record remains the same.
  if(!await notificationEnabled(s,i.principal.workspaceId,model.ownerSubjectId,'modelVersions'))return;
  const to=await workspacePrincipalEmail(s,i.principal.workspaceId,model.ownerSubjectId);if(!to)return;
  const mail=notificationsRuntime(context).service;if(!await mail.mailDestination(s,i,ctx))return;
  // Like the e-mail of quality monitors: refusal of queue (teto per minute) does not undo the version record.
  try{await mail.enqueueMail(s,i,{to:[to],source:{kind:'model',id,runId:String(number)}},`model-version-mail:${id}:${number}`,ctx);}
  catch(e){if(!(e instanceof Refusal))throw e;}
 };
 // DAT-248: only the Catalog record (E6-23); Filters and Relevance of the Models screen (MLX-08, MLX-10).
 type ListQuery={registry?:'catalog';q?:string;trash?:string;mine?:string;owner?:string;sort?:'relevance'|'name'|'modified';schema?:string;location?:string;certification?:'certified'|'deprecated';domain?:string;tag?:string;limit?:string;cursor?:string};
 const listQuery={...query,properties:{...query.properties,registry:{enum:['catalog']},q:{type:'string',maxLength:256},trash:{enum:['true','false']},mine:{enum:['true','false']},owner:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$'},sort:{enum:['relevance','name','modified']},schema:{type:'string',pattern:'^[a-z0-9][a-z0-9_]{0,62}\\.[a-z0-9][a-z0-9_]{0,62}$'},location:{type:'string',pattern:'^[a-z0-9][a-z0-9_]{0,62}(\\.[a-z0-9][a-z0-9_]{0,62})?$'},certification:{enum:['certified','deprecated']},domain:{type:'string',minLength:1,maxLength:255},tag:{type:'string',minLength:1,maxLength:128}}};
 app.get<{Querystring:ListQuery}>('/v1/registered-models',{onRequest:auth,schema:{querystring:listQuery}},request=>withIdentity(context,request,sessionRequirement,({session,identity})=>{
  const r=request.query;
  return need().list(session,identity,{registry:'catalog',q:r.q??'',trash:r.trash==='true',mine:r.mine==='true',sort:r.sort??'modified',...(r.owner?{owner:r.owner}:{}),...(r.schema?{schema:r.schema}:{}),...(r.location?{location:r.location}:{}),...(r.certification?{certification:r.certification}:{}),...(r.domain?{domain:r.domain}:{}),...(r.tag?{tag:r.tag}:{}),...(r.limit?{limit:Number(r.limit)}:{}),...(r.cursor?{cursor:r.cursor}:{})},{requestId:request.id});
 }));
 app.post('/v1/registered-models',{onRequest:auth},async(request,reply)=>reply.code(201).send(unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().create(session,identity,request.body,assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id})))));
 app.get<{Params:{id:string}}>('/v1/registered-models/:id',{onRequest:auth},async request=>unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().get(session,identity,request.params.id,{requestId:request.id}))));
 app.post<{Params:{id:string}}>('/v1/registered-models/:id/commands',{onRequest:auth},async request=>unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().command(session,identity,request.params.id,request.body,revision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id}))));
 app.get<{Params:{id:string};Querystring:{limit?:string;cursor?:string}}>('/v1/registered-models/:id/versions',{onRequest:auth,schema:{querystring:query}},async request=>unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().versions(session,identity,request.params.id,{...(request.query.limit?{limit:Number(request.query.limit)}:{}),...(request.query.cursor?{cursor:request.query.cursor}:{})},{requestId:request.id}))));
 app.post<{Params:{id:string}}>('/v1/registered-models/:id/versions',{onRequest:auth},async(request,reply)=>reply.code(201).send(unwrap(await withIdentity(context,request,sessionRequirement,async({session,identity})=>{
  const version=await need().registerVersion(session,identity,request.params.id,request.body,revision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id});
  if(!(version instanceof Denied))await notifyOwner(session,identity,request.params.id,version.number,{requestId:request.id});
  return version;
 }))));
 app.get<{Params:{id:string};Querystring:{version?:string;limit?:string;cursor?:string}}>('/v1/registered-models/:id/activity',{
  onRequest:auth,schema:{querystring:{type:'object',properties:{...query.properties,version:{type:'string',pattern:'^[1-9][0-9]{0,8}$'}},additionalProperties:false}},
 },async request=>unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>
  need().activity(session,identity,request.params.id,{...(request.query.version?{version:Number(request.query.version)}:{}),...(request.query.limit?{limit:Number(request.query.limit)}:{}),...(request.query.cursor?{cursor:request.query.cursor}:{})},{requestId:request.id}))));
 app.get<{Params:{id:string;version:string};Querystring:{traceId?:string}}>('/v1/registered-models/:id/versions/:version/traces',{
  onRequest:auth,schema:{querystring:{type:'object',properties:{traceId:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}},additionalProperties:false}},
 },async request=>{
  const {id,version}=request.params;
  if(!/^[1-9][0-9]{0,8}$/.test(version))throw invalid('version');
  return unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>
   need().traces(session,identity,id,Number(version),request.query.traceId??null,{requestId:request.id})));
 });
 app.get<{Params:{id:string;version:string}}>('/v1/registered-models/:id/versions/:version',{onRequest:auth},async request=>{if(!/^[1-9][0-9]{0,8}$/.test(request.params.version))throw invalid('version');return unwrap(await withIdentity(context,request,sessionRequirement,async({session,identity})=>{
  const ctx={requestId:request.id};
  const version=await need().version(session,identity,request.params.id,Number(request.params.version),ctx);
  if(version instanceof Denied||version.state!=='registered')return version;
  const lineage=await context.experiments?.modelLineage(session,identity,request.params.id,version.number,ctx);
  return lineage?{...version,lineage}:version;
 }));});
}};
export default module;
