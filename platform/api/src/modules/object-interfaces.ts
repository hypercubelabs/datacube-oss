import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey,unwrap } from '@datacube/catalog';
import type { ApiModule } from '../module.ts';
import { authenticate,sessionRequirement,withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';
const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'} as const;
const page={type:'object',additionalProperties:false,properties:{limit:{type:'string',pattern:'^[1-9][0-9]{0,2}$'},cursor:{type:'string',minLength:1,maxLength:2048}}} as const;
const identifier={type:'object',required:['id'],additionalProperties:false,properties:{id}} as const;
function ontology(security:SecurityRuntime){if(!security.ontology)throw new Refusal(503,'dependency_unavailable');return security.ontology;}
function expected(value:unknown):number{if(typeof value!=='string')throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'required'}]);const m=/^"([1-9][0-9]{0,8})"$/.exec(value);if(!m)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'invalid'}]);return Number(m[1]);}
const pageOf=(q:{limit?:string;cursor?:string})=>({...q.limit?{limit:Number(q.limit)}:{},...q.cursor?{cursor:q.cursor}:{}});
const module:ApiModule={name:'object-interfaces',register(app,context){
 app.get<{Querystring:{limit?:string;cursor?:string;archived?:'true'|'false'}}>('/v1/object-interfaces',{onRequest:authenticate(context),schema:{querystring:{...page,properties:{...page.properties,archived:{type:'string',enum:['true','false']}}}}},async request=>withIdentity(context,request,sessionRequirement,({security,session,identity})=>ontology(security).listInterfaces(session,identity,{...pageOf(request.query),archived:request.query.archived==='true'},{requestId:request.id})));
 app.get<{Params:{id:string};Querystring:{version?:string}}>('/v1/object-interfaces/:id',{onRequest:authenticate(context),schema:{params:identifier,querystring:{type:'object',additionalProperties:false,properties:{version:{type:'string',pattern:'^v[1-9][0-9]{0,8}$'}}}}},async(request,reply)=>{
  const value=unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>ontology(security).getInterface(session,identity,request.params.id,{requestId:request.id},request.query.version)));return reply.header('etag',`"${value.revision}"`).send(value);
 });
 app.post('/v1/object-interfaces',{onRequest:authenticate(context)},async(request,reply)=>{
  const key=assertIdempotencyKey(request.headers['idempotency-key']);const value=unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>ontology(security).saveInterface(session,identity,request.body,null,null,key,{requestId:request.id})));
  return reply.code(201).header('etag',`"${value.revision}"`).header('location',`/v1/object-interfaces/${value.id}`).send(value);
 });
 app.post<{Params:{id:string}}>('/v1/object-interfaces/:id/lifecycle',{onRequest:authenticate(context),schema:{params:identifier}},async(request,reply)=>{
  const key=assertIdempotencyKey(request.headers['idempotency-key']),revision=expected(request.headers['if-match']);
  if(!request.body||typeof request.body!=='object'||!('expectedRevision'in request.body)||request.body.expectedRevision!==revision)throw new Refusal(400,'invalid_schema');
  const value=unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>ontology(security).setInterfaceArchived(session,identity,request.params.id,request.body,key,{requestId:request.id})));
  return reply.code(201).header('etag',`"${value.revision}"`).send(value);
 });
 app.post<{Params:{id:string}}>('/v1/object-interfaces/:id/versions',{onRequest:authenticate(context),schema:{params:identifier}},async(request,reply)=>{
  const key=assertIdempotencyKey(request.headers['idempotency-key']),revision=expected(request.headers['if-match']);const value=unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>ontology(security).saveInterface(session,identity,request.body,revision,request.params.id,key,{requestId:request.id})));
  return reply.code(201).header('etag',`"${value.revision}"`).header('location',`/v1/object-interfaces/${value.id}`).send(value);
 });
 app.post<{Params:{id:string}}>('/v1/object-interfaces/:id/query',{onRequest:authenticate(context),schema:{params:identifier}},async request=>unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>ontology(security).queryInterface(session,identity,request.params.id,request.body,{requestId:request.id}))));
 app.get<{Params:{id:string;objectId:string;link:string};Querystring:{version:string;limit?:string;cursor?:string}}>('/v1/object-interfaces/:id/objects/:objectId/links/:link',{onRequest:authenticate(context),schema:{params:{type:'object',required:['id','objectId','link'],additionalProperties:false,properties:{id,objectId:id,link:id}},querystring:{...page,required:['version'],properties:{...page.properties,version:{type:'string',pattern:'^v[1-9][0-9]{0,8}$'}}}}},async request=>unwrap(await withIdentity(context,request,sessionRequirement,({security,session,identity})=>ontology(security).interfaceLinks(session,identity,request.params.id,request.query.version,request.params.objectId,request.params.link,pageOf(request.query),{requestId:request.id}))));
 app.post('/v1/interface-action-proposals',{onRequest:authenticate(context)},async(request,reply)=>{
  const key=assertIdempotencyKey(request.headers['idempotency-key']);const value=unwrap(await withIdentity(context,request,{scope:'read',callerKind:'any',allowDelegation:true},({security,session,identity})=>{if(!security.actions)throw new Refusal(503,'dependency_unavailable');return security.actions.createInterfaceProposal(session,identity,request.body,key,{requestId:request.id});}));
  return reply.code(201).header('etag',`"${value.revision}"`).header('location',`/v1/action-proposals/${value.value.ref.id}`).send(value.value);
 });
}};
export default module;
