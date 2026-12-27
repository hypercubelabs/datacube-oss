import {createSecretScopesService} from '@datacube/catalog';
import {workspaceSecretVault} from '@datacube/secrets';
import type {ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';

const uuid={type:'string',pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'};
const params={type:'object',properties:{scopeId:uuid},required:['scopeId'],additionalProperties:false};
const keyParams={...params,properties:{scopeId:uuid,key:{type:'string',pattern:'^(?!\\.{1,2}$)[A-Za-z0-9_.-]{1,128}$'}},required:['scopeId','key']};
const query={type:'object',properties:{limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',minLength:1,maxLength:512}},additionalProperties:false};
type Scope={Params:{scopeId:string}};
type Key={Params:{scopeId:string;key:string}};
const module:ApiModule={name:'secret-scopes',register(app,context){
 const auth={onRequest:authenticate(context)};
 const service=(policy:{versionKey:Uint8Array})=>createSecretScopesService({policy,vault:context.secrets?workspaceSecretVault(context.secrets):undefined});
 app.get('/v1/secret-scopes',auth,req=>withIdentity(context,req,sessionRequirement,({session,identity,security})=>service(security.policy).list(session,identity)));
 app.post('/v1/secret-scopes',auth,async(req,reply)=>{
  const body=await withIdentity(context,req,sessionRequirement,({session,identity,security})=>service(security.policy).create(session,identity,req.body,req.headers['idempotency-key'],{requestId:req.id}));
  return reply.code(201).header('etag',`"${body.revision}"`).header('location','/v1/secret-scopes/'+body.id).send(body);
 });
 app.get<Scope>('/v1/secret-scopes/:scopeId',{...auth,schema:{params}},async(req,reply)=>{
  const body=await withIdentity(context,req,sessionRequirement,({session,identity,security})=>service(security.policy).get(session,identity,req.params.scopeId,{requestId:req.id}));
  return reply.header('etag',`"${body.revision}"`).send(body);
 });
 app.delete<Scope>('/v1/secret-scopes/:scopeId',{...auth,schema:{params}},async(req,reply)=>{
  await withIdentity(context,req,sessionRequirement,({session,identity,security})=>service(security.policy).remove(session,identity,req.params.scopeId,req.headers['if-match'],req.headers['idempotency-key'],{requestId:req.id}));
  return reply.code(204).send();
 });
 app.get<Scope&{Querystring:{limit?:string;cursor?:string}}>('/v1/secret-scopes/:scopeId/keys',{...auth,schema:{params,querystring:query}},async(req,reply)=>{
  const body=await withIdentity(context,req,sessionRequirement,({session,identity,security})=>service(security.policy).keys(session,identity,req.params.scopeId,{...(req.query.limit===undefined?{}:{limit:Number(req.query.limit)}),...(req.query.cursor===undefined?{}:{cursor:req.query.cursor})},{requestId:req.id}));
  return reply.header('etag',`"${body.revision}"`).send(body);
 });
 app.put<Key>('/v1/secret-scopes/:scopeId/keys/:key',{...auth,schema:{params:keyParams}},async(req,reply)=>{
  const body=await withIdentity(context,req,sessionRequirement,({session,identity,security})=>service(security.policy).putKey(session,identity,req.params.scopeId,req.params.key,req.body,req.headers['if-match'],req.headers['idempotency-key'],{requestId:req.id}));
  return reply.header('etag',`"${body.revision}"`).send(body);
 });
 app.delete<Key>('/v1/secret-scopes/:scopeId/keys/:key',{...auth,schema:{params:keyParams}},async(req,reply)=>{
  await withIdentity(context,req,sessionRequirement,({session,identity,security})=>service(security.policy).removeKey(session,identity,req.params.scopeId,req.params.key,req.headers['if-match'],req.headers['idempotency-key'],{requestId:req.id}));
  return reply.code(204).send();
 });
}};
export default module;
