// Volumes within a Share (CAT-07): association by Share owner, read by local recipient (session) and Open protocol
// (PAT/OIDC, signed capacity of 60 s for file). Bytes come from Volume port; the normal volume editor remains separate.
import {createHmac} from 'node:crypto';
import {createOpenSharingVolumes,assertIdempotencyKey,unwrap,protocolIdentity} from '@datacube/catalog';
import type {OpenSharingContext,Denied} from '@datacube/catalog';
import {createVolumesService,createOpenSharingVolumePort} from '@datacube/volumes';
import {revisionFrom} from '@datacube/notebooks';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {ApiModule,ApiContext} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import {signSharingTicket,readSharingVolumeTicket} from '../open-sharing-ticket.ts';
import {auditApi,consumeAnonymousRate} from '../../../identity/src/api-tokens.ts';
import {consumeCredentialRate} from '../../../apps/src/credentials.ts';
import type {OpenSharingProtocolGate} from './open-sharing-protocol.ts';

const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const alias={type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,62}$'};
const path={type:'string',minLength:1,maxLength:1024};
type Target={publisher:string;id:string;alias:string};
const services=new WeakMap<ApiContext,ReturnType<typeof createOpenSharingVolumes>>();
/** A API context service: Open protocol reads the same volumes through the same Volume port. */
export function openSharingVolumesOf(context:ApiContext){
 const security=context.security;if(!security?.catalog||!security.storage?.s3)throw new Refusal(503,'dependency_unavailable');
 let service=services.get(context);
 if(!service){
  const volumes=createVolumesService({policy:security.policy,s3:security.storage.s3,catalog:security.catalog});
  const cursorKey=createHmac('sha256',security.policy.versionKey).update('datacube/open-sharing/volume-entries/v1').digest();
  service=createOpenSharingVolumes(createOpenSharingVolumePort({volumes,s3:security.storage.s3,cursorKey}));services.set(context,service);
 }return service;
}
const sendFile=(reply:import('fastify').FastifyReply,f:{bytes:Buffer;contentType:string;sha256:string})=>reply.type('application/octet-stream').header('content-disposition','attachment').header('x-content-type-options','nosniff').header('cache-control','no-store').header('x-content-sha256',f.sha256).header('referrer-policy','no-referrer').send(f.bytes);
const module:ApiModule={name:'open-sharing-volumes',register(app,context){
 const need=()=>openSharingVolumesOf(context);
 const options=(names:string[],query:Record<string,unknown>={})=>({onRequest:authenticate(context),schema:{params:{type:'object',required:names,additionalProperties:false,properties:Object.fromEntries(names.map(name=>[name,name==='alias'?alias:id]))},
  querystring:{type:'object',additionalProperties:false,properties:query}}});
 const paged={q:{type:'string',maxLength:256},cursor:{type:'string',maxLength:2048},limit:{type:'string',pattern:'^(?:[1-9][0-9]?|100)$'}};
 const entriesQuery={path,cursor:{type:'string',maxLength:2048},limit:{type:'string',pattern:'^(?:[1-9][0-9]?|1[0-9]{2}|200)$'}};
 const run=async<T>(r:FastifyRequest,work:(c:OpenSharingContext)=>Promise<T|Denied>):Promise<T>=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>work({session,identity,policy:security.policy,requestId:r.id,deadline:Date.now()+25000})));
 app.get<{Querystring:{q?:string;limit?:string;cursor?:string}}>('/v1/open-sharing/volumes/received',options([],paged),r=>run(r,c=>need().received(c,{...r.query,limit:r.query.limit===undefined?undefined:Number(r.query.limit)})));
 const root='/v1/open-sharing/shares/:id/volumes';
 app.get<{Params:{id:string}}>(root,options(['id']),async(r,reply)=>{const value=await run(r,c=>need().list(c,r.params.id));return reply.header('ETag','"'+value.revision+'"').header('Cache-Control','no-store').send(value);});
 app.post<{Params:{id:string}}>(root,options(['id']),async(r,reply)=>{
  if(!isValid('OpenSharingVolumeAddRequest',r.body))throw new Refusal(400,'invalid_schema');
  const request=r.body as {volumeId:string;alias:string};
  const value=await run(r,c=>need().add(c,r.params.id,request,revisionFrom(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.code(201).header('ETag','"'+value.revision+'"').header('Cache-Control','no-store').send(value);
 });
 app.delete<{Params:{id:string;alias:string}}>(root+'/:alias',options(['id','alias']),async(r,reply)=>{
  const value=await run(r,c=>need().remove(c,r.params.id,r.params.alias,revisionFrom(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.header('ETag','"'+value.revision+'"').send(value);
 });
 const received='/v1/open-sharing/received/:publisher/:id/volumes/:alias';
 app.get<{Params:Target;Querystring:{path?:string;limit?:string;cursor?:string}}>(received+'/entries',options(['publisher','id','alias'],entriesQuery),async(r,reply)=>{
  const value=await run(r,c=>need().entries(c,r.params.publisher,r.params.id,r.params.alias,{path:r.query.path??'',...(r.query.limit===undefined?{}:{limit:Number(r.query.limit)}),...(r.query.cursor===undefined?{}:{cursor:r.query.cursor})}));
  return reply.header('Cache-Control','no-store').send(value);
 });
 app.get<{Params:Target;Querystring:{path:string}}>(received+'/files',{...options(['publisher','id','alias'],{path}),schema:{...options(['publisher','id','alias'],{path}).schema,querystring:{type:'object',required:['path'],additionalProperties:false,properties:{path}}}},async(r,reply)=>{
  const value=await run(r,c=>need().read(c,r.params.publisher,r.params.id,r.params.alias,r.query.path));
  return sendFile(reply,value);
 });
}};
export default module;

/** Open protocol routes (registered by the protocol module, with the same PAT/OIDC admission and the same rhythm as the tables). */
export function registerOpenSharingVolumeProtocol(app:FastifyInstance,context:ApiContext,gate:OpenSharingProtocolGate){
 const {root,secure,admit,page,credentialOf,reresolve,absent,serialized,holder}=gate;
 const params=(keys:string[])=>({type:'object',additionalProperties:false,required:['publisher',...keys],properties:Object.fromEntries(['publisher',...keys].map(k=>[k,k==='alias'?alias:id]))});
 type Params={publisher:string;share:string;alias:string};
 const listQuery={type:'object',additionalProperties:false,properties:{maxResults:{type:'string',pattern:'^(?:0|[1-9][0-9]{0,2}|1000)$'},pageToken:{type:'string',maxLength:2048}}};
 app.get<{Params:Params;Querystring:{maxResults?:string;pageToken?:string}}>(root+'/shares/:share/volumes',{...secure,schema:{params:params(['share']),querystring:listQuery}},r=>admit(r,async c=>{
  const items=await openSharingVolumesOf(context).protocolList(c,r.params.publisher,r.params.share);if(!items.length)throw absent();return page(items,r.query,c,r.params);
 }));
 // Inputs: the page comes from the port (signed cursor), translated to pageToken as other lists of the protocol.
 app.get<{Params:Params;Querystring:{path?:string;maxResults?:string;pageToken?:string}}>(root+'/shares/:share/volumes/:alias/entries',{...secure,schema:{params:params(['share','alias']),querystring:{type:'object',additionalProperties:false,properties:{path,maxResults:{type:'string',pattern:'^(?:[1-9][0-9]?|1[0-9]{2}|200)$'},pageToken:{type:'string',maxLength:2048}}}}},async(r,reply)=>{
  const value=await admit(r,async c=>unwrap(await openSharingVolumesOf(context).protocolEntries(c,r.params.publisher,r.params.share,r.params.alias,{path:r.query.path??'',...(r.query.maxResults===undefined?{}:{limit:Number(r.query.maxResults)}),...(r.query.pageToken===undefined?{}:{cursor:r.query.pageToken})})));
  return reply.header('Cache-Control','no-store').send({items:value.items,...(value.nextCursor?{nextPageToken:value.nextCursor}:{})});
 });
 // File: reads the already authorized bytes, signs the capacity (60 s) tied to tenant, credential, share, volume and path and returns only the URL of Datacube.
 app.get<{Params:Params;Querystring:{path:string}}>(root+'/shares/:share/volumes/:alias/files',{...secure,schema:{params:params(['share','alias']),querystring:{type:'object',required:['path'],additionalProperties:false,properties:{path}}}},async(r,reply)=>{
  const origin=context.sqlGateway?.origin;if(!origin)throw new Refusal(503,'dependency_unavailable');
  const value=await serialized(holder(r),()=>admit(r,async c=>{
   const file=unwrap(await openSharingVolumesOf(context).protocolRead(c,r.params.publisher,r.params.share,r.params.alias,r.query.path));
   const reference=credentialOf(r,c),fresh={...await reresolve(c.session,reference.id,r.id),deadline:c.deadline};
   const current=await openSharingVolumesOf(context).protocolState(fresh,r.params.publisher,r.params.share,r.params.alias);
   if(protocolIdentity(fresh)!==protocolIdentity(c)||!current||current.stamp!==file.stamp)throw absent();
   const now=Date.now(),hash=digest(file.bytes.toString('base64'));
   const ticket=signSharingTicket(c.policy.versionKey,{kind:'volume',tenant:reference.tenantId,credential:reference.id,publisher:r.params.publisher,share:r.params.share,alias:r.params.alias,path:r.query.path,identity:protocolIdentity(c),stamp:file.stamp,hash,size:file.bytes.length},now);
   return {url:origin+'/v1/open-sharing/protocol/'+encodeURIComponent(r.params.publisher)+'/volume-files?ticket='+encodeURIComponent(ticket),id:hash.slice(7),size:file.bytes.length,digest:'sha256:'+file.sha256,expirationTimestamp:now+60000};
  }));
  return reply.header('Cache-Control','no-store').send(value);
 });
 app.get<{Params:{publisher:string};Querystring:{ticket:string}}>(root+'/volume-files',{schema:{params:params([]),querystring:{type:'object',required:['ticket'],additionalProperties:false,properties:{ticket:{type:'string',maxLength:4096}}}}},async(r,reply)=>{
  const {security,db}=context;if(!security?.catalog||!db)throw new Refusal(503,'dependency_unavailable');
  const ticket=readSharingVolumeTicket(security.policy.versionKey,r.query.ticket);if(ticket.publisher!==r.params.publisher)throw absent();
  if(!await consumeAnonymousRate(db,ticket.tenant+'\n'+ticket.credential))throw new Refusal(429,'quota_exceeded');
  const rate=await db.withTenant(ticket.tenant,async s=>{const c=await reresolve(s,ticket.credential,r.id);if(protocolIdentity(c)!==ticket.identity)throw absent();return ticket.credential.startsWith('oidc:')||consumeCredentialRate(s,ticket.credential);});if(!rate)throw new Refusal(429,'quota_exceeded');
  const outcome=await serialized({tenant:ticket.tenant,id:ticket.credential},()=>db.withTenant(ticket.tenant,async s=>{
   let c:OpenSharingContext|undefined;
   try{c={...await reresolve(s,ticket.credential,r.id),deadline:Date.now()+25000};if(protocolIdentity(c)!==ticket.identity)throw absent();
    const file=unwrap(await openSharingVolumesOf(context).protocolRead(c,ticket.publisher,ticket.share,ticket.alias,ticket.path,ticket.stamp));
    if(Date.now()>=ticket.exp||file.bytes.length!==ticket.size||digest(file.bytes.toString('base64'))!==ticket.hash)throw absent();
    await auditApi(s,r.id,'allowed',c.identity.principal,ticket.credential);return {file};
   }catch(e){if(!(e instanceof Refusal))throw e;await auditApi(s,r.id,'denied',c?.identity.principal,ticket.credential);return {error:e};}
  }));
  if('error' in outcome)throw outcome.error;
  return sendFile(reply.header('ETag','"'+ticket.hash+'"'),outcome.file);
 });
}
