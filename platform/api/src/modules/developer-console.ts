import type { ApiModule } from '../module.ts';
import type { FastifyRequest } from 'fastify';
import type { IdentityScope } from '../auth.ts';
import { decideAndAudit } from '@datacube/policy';
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey } from '@datacube/catalog';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { createCredential, listCredentials, listWorkspaceCredentials, revokeCredential, revokeWorkspaceCredential } from '../../../apps/src/credentials.ts';
import { createServicePrincipal, deleteServicePrincipal, listServicePrincipals, requireHuman, servicePrincipal } from '../../../identity/src/api-principals.ts';
const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const uuid={type:'string',pattern:'^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'};
const query={type:'object',additionalProperties:false,properties:{cursor:{type:'string',maxLength:128,pattern:'^[A-Za-z0-9_.:-]*$'}}};
const params=(properties:Record<string,unknown>)=>({type:'object',required:Object.keys(properties),properties,additionalProperties:false});
// Including unexpected driver errors: do not forward valores/verificador to diagnostics/onError.
async function safe<T>(fn:()=>Promise<T>):Promise<T>{try{return await fn();}catch(error){throw error instanceof Refusal?error:new Refusal(503,'dependency_unavailable');}}
const developerConsole:ApiModule={name:'developer-console',register(app,context){
 const auth={onRequest:authenticate(context)};
 const run=async<T>(r:FastifyRequest,admin:boolean,fn:(scope:IdentityScope)=>Promise<T>):Promise<T>=>{
  const result=await withIdentity(context,r,sessionRequirement,async scope=>{
   if(admin){
    try{await requireHuman(scope.session,scope.identity,true);}catch(error){if(error instanceof Refusal)return {refusal:error};throw error;}
    for(const operation of r.method==='GET'?['read']:['read','write']){
     const p=scope.identity.principal;
     const {decision}=await decideAndAudit(scope.session,scope.identity,{resource:{tenantId:p.tenantId,workspaceId:p.workspaceId,kind:'workspace-identity',id:p.workspaceId,version:'1'},operation,purpose:p.purpose},{requestId:r.id},scope.security.policy);
     if(!decision.allow||decision.rowFilterDigest!==null)return {refusal:new Refusal(404,'not_found')};
    }
   }
   return {value:await fn(scope)};
  });
  if('refusal' in result)throw result.refusal;return result.value;
 };
 for(const service of [false,true]){
  const base=service?'/v1/service-principals/:id/tokens':'/v1/access-tokens';
  app.get<{Params:{id?:string};Querystring:{cursor?:string}}>(base,{...auth,schema:{querystring:query,...(service?{params:params({id})}:{})}},r=>safe(()=>run(r,service,({session,identity})=>listCredentials(session,identity,service?r.params.id:undefined,r.query.cursor))));
  app.post<{Params:{id?:string}}>(base,{...auth,schema:service?{params:params({id})}:{}},async(r,reply)=>{
   const key=assertIdempotencyKey(r.headers['idempotency-key']);
   const value=await safe(()=>run(r,service,({session,identity})=>createCredential(session,identity,r.body,key,r.id,service?r.params.id:undefined,r.headers['if-match'])));
   return reply.code(value.replayed?200:201).header('etag',value.token.etag).send(value);
  });
  app.delete<{Params:{id:string;tokenId?:string}}>(base+(service?'/:tokenId':'/:id'),{...auth,schema:{params:params(service?{id,tokenId:uuid}:{id:uuid})}},async(r,reply)=>{
   const key=assertIdempotencyKey(r.headers['idempotency-key']);
   const value=await safe(()=>run(r,service,({session,identity})=>revokeCredential(session,identity,service?r.params.tokenId!:r.params.id,r.headers['if-match'],key,r.id,service?r.params.id:undefined)));
   return reply.header('etag',value.etag).send(value);
  });
 }
 // Settings › Workspace admin › Identity and access › Personal access tokens (DAT-272): the tokens of all workspace, only for the administrator.
 app.get<{Querystring:{cursor?:string}}>('/v1/workspace-tokens',{...auth,schema:{querystring:query}},r=>safe(()=>run(r,true,({session,identity})=>listWorkspaceCredentials(session,identity,r.query.cursor))));
 app.delete<{Params:{id:string}}>('/v1/workspace-tokens/:id',{...auth,schema:{params:params({id:uuid})}},async(r,reply)=>{
  const key=assertIdempotencyKey(r.headers['idempotency-key']);
  const value=await safe(()=>run(r,true,({session,identity})=>revokeWorkspaceCredential(session,identity,r.params.id,r.headers['if-match'],key,r.id)));
  return reply.header('etag',value.etag).send(value);
 });
 app.get<{Querystring:{cursor?:string}}>('/v1/service-principals',{...auth,schema:{querystring:query}},r=>safe(()=>run(r,true,({session,identity})=>listServicePrincipals(session,identity,r.query.cursor))));
 app.post('/v1/service-principals',auth,async(r,reply)=>{
  const key=assertIdempotencyKey(r.headers['idempotency-key']);
  const value=await safe(()=>run(r,true,({session,identity})=>createServicePrincipal(session,identity,r.body,key,r.id)));
  return reply.code(201).header('etag',value.etag).send(value);
 });
 app.get<{Params:{id:string}}>('/v1/service-principals/:id',{...auth,schema:{params:params({id})}},async(r,reply)=>{
  const value=await safe(()=>run(r,true,async({session,identity})=>servicePrincipal(session,identity.principal.workspaceId,r.params.id)));
  return reply.header('etag',value.etag).send(value);
 });
 app.delete<{Params:{id:string}}>('/v1/service-principals/:id',{...auth,schema:{params:params({id})}},async(r,reply)=>{
  const key=assertIdempotencyKey(r.headers['idempotency-key']);
  const value=await safe(()=>run(r,true,({session,identity})=>deleteServicePrincipal(session,identity,r.params.id,r.headers['if-match'],key,r.id)));
  return reply.header('etag',value.etag).send(value);
 });
}};
export default developerConsole;
