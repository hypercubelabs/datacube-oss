import {createObjectMetadataService} from '@datacube/policy';
import {objectTarget} from '../object-target.ts';
import {Refusal,assertValid} from '@datacube/contracts-ts';
import {assertIdempotencyKey,createDiscoverService,discoverOverview} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {FastifyRequest} from 'fastify';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {ApiModule} from '../module.ts';
type Svc=ReturnType<typeof createDiscoverService>;
type Work<T>=(svc:Svc,session:TenantSession,identity:ResolvedIdentity,ctx:{requestId:string})=>Promise<T>;
const idPattern='^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParams={type:'object',properties:{id:{type:'string',pattern:idPattern}},required:['id'],additionalProperties:false};
const flag={type:'string',enum:['true','false']};
const listQuery={type:'object',additionalProperties:false,properties:{includeDeleted:flag}};
const pagesQuery={type:'object',additionalProperties:false,properties:{includeDeleted:flag,q:{type:'string',maxLength:256},domain:{type:'string',pattern:idPattern}}};
/** If-Match with the read revision ("N"); the unlined sections are still in revision 0. */
function revisionOf(raw:unknown,zero=false):number{
 const match=typeof raw==='string'&&(zero?/^"(0|[1-9][0-9]{0,8})"$/:/^"([1-9][0-9]{0,8})"$/).exec(raw);
 if(!match)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:raw===undefined?'required':'invalid'}]);
 return Number(match[1]);
}
/** Refusals have seen value until the trail is confirmed (the audited denial is recorded), as on the other routes of the catalog. */
const guarded=async<T>(work:()=>Promise<T>):Promise<T|Refusal>=>{try{return await work();}catch(e){if(e instanceof Refusal&&e.status<500)return e;throw e;}};
const discover:ApiModule={name:'discover',register(app,context){
 const auth={onRequest:authenticate(context)};
 app.get('/v1/discover',{...auth,schema:{querystring:{type:'object',additionalProperties:false}}},request=>withIdentity(context,request,sessionRequirement,async({session,identity})=>{
  if(!context.security?.catalog)throw new Refusal(503,'dependency_unavailable');
  const ctx={requestId:request.id},metadata=createObjectMetadataService(context.security.policy,objectTarget);
  return assertValid('DiscoverOverview',await discoverOverview(context.security.catalog,session,identity,ctx,async(resource,legacy)=>(await metadata.get(session,identity,'tags','dataset',resource.id,{tags:legacy.map(key=>({key}))},ctx,resource.workspaceId)).tags));
 }));
 // DAT-248 (GOV-03 to GOV-07): Manage Discover. Read is from any member; write is from whom you manage Discover (403 to others).
 async function run<T>(request:FastifyRequest,work:Work<T>):Promise<T>{
  const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>work(createDiscoverService(security.policy),session,identity,{requestId:request.id})));
  if(result instanceof Refusal)throw result;return result;
 }
 const writeKey=(request:FastifyRequest)=>assertIdempotencyKey(request.headers['idempotency-key']);
 app.get<{Querystring:{includeDeleted?:'true'|'false'}}>('/v1/discover/domains',{...auth,schema:{querystring:listQuery}},async request=>
  assertValid('DiscoverDomainPage',await run(request,(svc,s,i,ctx)=>svc.listDomains(s,i,{includeDeleted:request.query.includeDeleted==='true'},ctx))));
 app.post('/v1/discover/domains',auth,async(request,reply)=>{
  const key=writeKey(request),result=await run(request,(svc,s,i,ctx)=>svc.createDomain(s,i,request.body,key,ctx));
  return reply.code(201).header('etag',`"${result.revision}"`).send(assertValid('DiscoverDomainItem',result));
 });
 app.get<{Params:{id:string}}>('/v1/discover/domains/:id',{...auth,schema:{params:idParams}},async(request,reply)=>{
  const result=await run(request,(svc,s,i,ctx)=>svc.getDomain(s,i,request.params.id,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverDomainItem',result));
 });
 app.put<{Params:{id:string}}>('/v1/discover/domains/:id',{...auth,schema:{params:idParams}},async(request,reply)=>{
  const key=writeKey(request),revision=revisionOf(request.headers['if-match']);
  const result=await run(request,(svc,s,i,ctx)=>svc.updateDomain(s,i,request.params.id,request.body,revision,key,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverDomainItem',result));
 });
 for(const action of ['trash','restore'] as const)app.post<{Params:{id:string}}>(`/v1/discover/domains/:id/${action}`,{...auth,schema:{params:idParams}},async(request,reply)=>{
  const key=writeKey(request),revision=revisionOf(request.headers['if-match']);
  const result=await run(request,(svc,s,i,ctx)=>svc.trashDomain(s,i,request.params.id,action==='restore',revision,key,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverDomainItem',result));
 });
 app.get('/v1/discover/settings',auth,async(request,reply)=>{
  const result=await run(request,(svc,s,i,ctx)=>svc.getSettings(s,i,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverSettings',result));
 });
 app.put('/v1/discover/settings',auth,async(request,reply)=>{
  const key=writeKey(request),revision=revisionOf(request.headers['if-match'],true);
  const result=await run(request,(svc,s,i,ctx)=>svc.saveSettings(s,i,request.body,revision,key,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverSettings',result));
 });
 app.get<{Querystring:{includeDeleted?:'true'|'false';q?:string;domain?:string}}>('/v1/discover/pages',{...auth,schema:{querystring:pagesQuery}},async request=>{
  const q=request.query;
  return assertValid('DiscoverKnowledgePagePage',await run(request,(svc,s,i,ctx)=>svc.listPages(s,i,{includeDeleted:q.includeDeleted==='true',...(q.q!==undefined?{q:q.q}:{}),...(q.domain?{domain:q.domain}:{})},ctx)));
 });
 app.post('/v1/discover/pages',auth,async(request,reply)=>{
  const key=writeKey(request),result=await run(request,(svc,s,i,ctx)=>svc.createPage(s,i,request.body,key,ctx));
  return reply.code(201).header('etag',`"${result.revision}"`).send(assertValid('DiscoverKnowledgePage',result));
 });
 app.get<{Params:{id:string}}>('/v1/discover/pages/:id',{...auth,schema:{params:idParams}},async(request,reply)=>{
  const result=await run(request,(svc,s,i,ctx)=>svc.getPage(s,i,request.params.id,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverKnowledgePage',result));
 });
 app.put<{Params:{id:string}}>('/v1/discover/pages/:id',{...auth,schema:{params:idParams}},async(request,reply)=>{
  const key=writeKey(request),revision=revisionOf(request.headers['if-match']);
  const result=await run(request,(svc,s,i,ctx)=>svc.updatePage(s,i,request.params.id,request.body,revision,key,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverKnowledgePage',result));
 });
 app.post<{Params:{id:string}}>('/v1/discover/pages/:id/trash',{...auth,schema:{params:idParams}},async(request,reply)=>{
  const key=writeKey(request),revision=revisionOf(request.headers['if-match']);
  const result=await run(request,(svc,s,i,ctx)=>svc.trashPage(s,i,request.params.id,revision,key,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverKnowledgePage',result));
 });
 for(const action of ['publish','unpublish'] as const)app.post<{Params:{id:string}}>(`/v1/discover/pages/:id/${action}`,{...auth,schema:{params:idParams}},async(request,reply)=>{
  const key=writeKey(request),revision=revisionOf(request.headers['if-match']);
  const result=await run(request,(svc,s,i,ctx)=>svc.setPageState(s,i,request.params.id,action==='publish',revision,key,ctx));
  return reply.header('etag',`"${result.revision}"`).send(assertValid('DiscoverKnowledgePage',result));
 });
}};
export default discover;
