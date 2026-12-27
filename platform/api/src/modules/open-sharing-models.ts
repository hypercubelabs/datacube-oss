// Models registered within a Share (CAT-07): association of versions by Share owner, read by local recipient (session) and
// Open protocol (PAT/OIDC, signed capacity of 60 s for portable artifact). Bytes come from ML port; Nothing runs on the publisher.
import {createOpenSharingModels,assertIdempotencyKey,unwrap,protocolIdentity} from '@datacube/catalog';
import type {OpenSharingContext,Denied} from '@datacube/catalog';
import {createOpenSharingModelPort} from '@datacube/ml';
import {revisionFrom} from '@datacube/notebooks';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {ApiModule,ApiContext} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import {signSharingTicket,readSharingModelTicket} from '../open-sharing-ticket.ts';
import {auditApi,consumeAnonymousRate} from '../../../identity/src/api-tokens.ts';
import {consumeCredentialRate} from '../../../apps/src/credentials.ts';
import type {OpenSharingProtocolGate} from './open-sharing-protocol.ts';

const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const alias={type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,62}$'};
const version={type:'string',pattern:'^[1-9][0-9]{0,8}$'};
type Target={publisher:string;id:string;alias:string};
const services=new WeakMap<ApiContext,ReturnType<typeof createOpenSharingModels>>();
export function openSharingModelsOf(context:ApiContext){
 if(!context.security?.catalog||!context.registeredModels)throw new Refusal(503,'dependency_unavailable');
 let service=services.get(context);
 if(!service){service=createOpenSharingModels(createOpenSharingModelPort(context.registeredModels));services.set(context,service);}
 return service;
}
const sendArtifact=(reply:FastifyReply,a:{bytes:Buffer;digest:string})=>reply.type('application/json; charset=utf-8').header('content-disposition','attachment').header('x-content-type-options','nosniff').header('cache-control','no-store').header('x-content-sha256',a.digest.slice(7)).header('referrer-policy','no-referrer').send(a.bytes);
const module:ApiModule={name:'open-sharing-models',register(app,context){
 const need=()=>openSharingModelsOf(context);
 const schemaOf=(names:string[],query:Record<string,unknown>={})=>({params:{type:'object',required:names,additionalProperties:false,properties:Object.fromEntries(names.map(name=>[name,name==='alias'?alias:name==='version'?version:id]))},querystring:{type:'object',additionalProperties:false,properties:query}});
 const options=(names:string[],query:Record<string,unknown>={})=>({onRequest:authenticate(context),schema:schemaOf(names,query)});
 const paged={q:{type:'string',maxLength:256},cursor:{type:'string',maxLength:2048},limit:{type:'string',pattern:'^(?:[1-9][0-9]?|100)$'}};
 const run=async<T>(r:FastifyRequest,work:(c:OpenSharingContext)=>Promise<T|Denied>):Promise<T>=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>work({session,identity,policy:security.policy,requestId:r.id,deadline:Date.now()+25000})));
 app.get<{Querystring:{q?:string;limit?:string;cursor?:string}}>('/v1/open-sharing/models/received',options([],paged),r=>run(r,c=>need().received(c,{...r.query,limit:r.query.limit===undefined?undefined:Number(r.query.limit)})));
 const root='/v1/open-sharing/shares/:id/models';
 app.get<{Params:{id:string}}>(root,options(['id']),async(r,reply)=>{const value=await run(r,c=>need().list(c,r.params.id));return reply.header('ETag','"'+value.revision+'"').header('Cache-Control','no-store').send(value);});
 app.post<{Params:{id:string}}>(root,options(['id']),async(r,reply)=>{
  if(!isValid('OpenSharingModelAddRequest',r.body))throw new Refusal(400,'invalid_schema');
  const request=r.body as {modelId:string;alias:string;versions?:number[]};
  const value=await run(r,c=>need().add(c,r.params.id,request,revisionFrom(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.code(201).header('ETag','"'+value.revision+'"').header('Cache-Control','no-store').send(value);
 });
 app.delete<{Params:{id:string;alias:string}}>(root+'/:alias',options(['id','alias']),async(r,reply)=>{
  const value=await run(r,c=>need().remove(c,r.params.id,r.params.alias,revisionFrom(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.header('ETag','"'+value.revision+'"').send(value);
 });
 const received='/v1/open-sharing/received/:publisher/:id/models/:alias';
 app.get<{Params:Target}>(received,options(['publisher','id','alias']),async(r,reply)=>{const value=await run(r,c=>need().get(c,r.params.publisher,r.params.id,r.params.alias));return reply.header('Cache-Control','no-store').send(value);});
 app.get<{Params:Target&{version:string}}>(received+'/versions/:version/artifact',options(['publisher','id','alias','version']),async(r,reply)=>{
  const value=await run(r,c=>need().artifact(c,r.params.publisher,r.params.id,r.params.alias,Number(r.params.version)));
  return sendArtifact(reply,value);
 });
}};
export default module;

/** Open protocol routes (registered by the protocol module, with the same PAT/OIDC admission and the same rhythm as the tables). */
export function registerOpenSharingModelProtocol(app:FastifyInstance,context:ApiContext,gate:OpenSharingProtocolGate){
 const {root,secure,admit,page,credentialOf,reresolve,absent,serialized,holder}=gate;
 const params=(keys:string[])=>({type:'object',additionalProperties:false,required:['publisher',...keys],properties:Object.fromEntries(['publisher',...keys].map(k=>[k,k==='alias'?alias:k==='version'?version:id]))});
 type Params={publisher:string;share:string;alias:string;version:string};
 const listQuery={type:'object',additionalProperties:false,properties:{maxResults:{type:'string',pattern:'^(?:0|[1-9][0-9]{0,2}|1000)$'},pageToken:{type:'string',maxLength:2048}}};
 app.get<{Params:Params;Querystring:{maxResults?:string;pageToken?:string}}>(root+'/shares/:share/models',{...secure,schema:{params:params(['share']),querystring:listQuery}},r=>admit(r,async c=>{
  const items=await openSharingModelsOf(context).protocolList(c,r.params.publisher,r.params.share);if(!items.length)throw absent();return page(items,r.query,c,r.params);
 }));
 app.get<{Params:Params}>(root+'/shares/:share/models/:alias/versions/:version/artifact',{...secure,schema:{params:params(['share','alias','version']),querystring:{type:'object',additionalProperties:false}}},async(r,reply)=>{
  const origin=context.sqlGateway?.origin;if(!origin)throw new Refusal(503,'dependency_unavailable');
  const value=await serialized(holder(r),()=>admit(r,async c=>{
   const number=Number(r.params.version),artifact=unwrap(await openSharingModelsOf(context).protocolArtifact(c,r.params.publisher,r.params.share,r.params.alias,number));
   const reference=credentialOf(r,c),fresh={...await reresolve(c.session,reference.id,r.id),deadline:c.deadline};
   const current=await openSharingModelsOf(context).protocolState(fresh,r.params.publisher,r.params.share,r.params.alias);
   if(protocolIdentity(fresh)!==protocolIdentity(c)||!current||current.stamp!==artifact.stamp)throw absent();
   const now=Date.now(),hash=digest(artifact.bytes.toString('base64'));
   const ticket=signSharingTicket(c.policy.versionKey,{kind:'model',tenant:reference.tenantId,credential:reference.id,publisher:r.params.publisher,share:r.params.share,alias:r.params.alias,version:number,identity:protocolIdentity(c),stamp:artifact.stamp,hash,size:artifact.bytes.length},now);
   return {url:origin+'/v1/open-sharing/protocol/'+encodeURIComponent(r.params.publisher)+'/model-files?ticket='+encodeURIComponent(ticket),id:hash.slice(7),size:artifact.bytes.length,digest:artifact.digest,expirationTimestamp:now+60000};
  }));
  return reply.header('Cache-Control','no-store').send(value);
 });
 app.get<{Params:{publisher:string};Querystring:{ticket:string}}>(root+'/model-files',{schema:{params:params([]),querystring:{type:'object',required:['ticket'],additionalProperties:false,properties:{ticket:{type:'string',maxLength:4096}}}}},async(r,reply)=>{
  const {security,db}=context;if(!security?.catalog||!db)throw new Refusal(503,'dependency_unavailable');
  const ticket=readSharingModelTicket(security.policy.versionKey,r.query.ticket);if(ticket.publisher!==r.params.publisher)throw absent();
  if(!await consumeAnonymousRate(db,ticket.tenant+'\n'+ticket.credential))throw new Refusal(429,'quota_exceeded');
  const rate=await db.withTenant(ticket.tenant,async s=>{const c=await reresolve(s,ticket.credential,r.id);if(protocolIdentity(c)!==ticket.identity)throw absent();return ticket.credential.startsWith('oidc:')||consumeCredentialRate(s,ticket.credential);});if(!rate)throw new Refusal(429,'quota_exceeded');
  const outcome=await serialized({tenant:ticket.tenant,id:ticket.credential},()=>db.withTenant(ticket.tenant,async s=>{
   let c:OpenSharingContext|undefined;
   try{c={...await reresolve(s,ticket.credential,r.id),deadline:Date.now()+25000};if(protocolIdentity(c)!==ticket.identity)throw absent();
    const artifact=unwrap(await openSharingModelsOf(context).protocolArtifact(c,ticket.publisher,ticket.share,ticket.alias,ticket.version,ticket.stamp));
    if(Date.now()>=ticket.exp||artifact.bytes.length!==ticket.size||digest(artifact.bytes.toString('base64'))!==ticket.hash)throw absent();
    await auditApi(s,r.id,'allowed',c.identity.principal,ticket.credential);return {artifact};
   }catch(e){if(!(e instanceof Refusal))throw e;await auditApi(s,r.id,'denied',c?.identity.principal,ticket.credential);return {error:e};}
  }));
  if('error' in outcome)throw outcome.error;
  return sendArtifact(reply.header('ETag','"'+ticket.hash+'"'),outcome.artifact);
 });
}
