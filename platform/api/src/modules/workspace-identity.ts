import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Refusal } from '@datacube/contracts-ts';
import { createIdentityManagement } from '@datacube/identity';
import { decideAndAudit } from '@datacube/policy';
import type { ApiContext } from '../module.ts';
import { authenticate,sessionRequirement,withIdentity } from '../auth.ts';
const params={type:'object',required:['id'],additionalProperties:false,properties:{id:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'},subjectId:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}}};
const querystring={type:'object',additionalProperties:false,properties:{q:{type:'string',maxLength:128},cursor:{type:'string',maxLength:2048},limit:{type:'string',pattern:'^(?:[1-9][0-9]?|100)$'}}};
export function registerWorkspaceIdentity(app:FastifyInstance,context:ApiContext){
 const auth={onRequest:authenticate(context)};
 const headers=(r:FastifyRequest,mutation=false)=>{const key=r.headers['idempotency-key'],match=r.headers['if-match'];if(typeof key!=='string'||!key||key.length>128)throw new Refusal(400,'invalid_schema',[{field:'idempotency-key',reason:'required'}]);if(mutation&&(typeof match!=='string'||!/^"[a-f0-9]{64}"$/.test(match)))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'required'}]);return {key,match:match as string};};
 const run=<T>(r:FastifyRequest,fn:(service:ReturnType<typeof createIdentityManagement>,scope:Parameters<Parameters<typeof withIdentity>[3]>[0])=>Promise<T>)=>withIdentity(context,r,sessionRequirement,scope=>{
  const service=createIdentityManagement({signingKey:scope.security.policy.versionKey,origin:context.browserAuth?.origin,authorize:async(s,i,op,requestId)=>{const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'workspace-identity',id:i.principal.workspaceId,version:'1'},operation:op,purpose:i.principal.purpose},{requestId},scope.security.policy);return decision.allow&&decision.rowFilterDigest===null?decision.policyVersion:null;}});
  return fn(service,scope);
 });
 type P={id:string;subjectId:string};type Q={q?:string;cursor?:string;limit?:string}; const page=(q:Q)=>({...q,...(q.limit?{limit:Number(q.limit)}:{limit:undefined})});
 app.get<{Querystring:Q}>('/v1/workspace-users',{...auth,schema:{querystring}},r=>run(r,(v,{session,identity})=>v.listUsers(session,identity,page(r.query),{requestId:r.id})));
 app.patch<{Params:P}>('/v1/workspace-users/:id',{...auth,schema:{params}},async(r,reply)=>{const h=headers(r,true);const value=await run(r,(v,{session,identity})=>v.patchUser(session,identity,r.params.id,r.body,h.match,h.key,{requestId:r.id}));return reply.header('etag',value.etag).send(value);});
 // DAT-272: reset of another person's MFA by the administrator (read user If-Match, Idempotency-Key, no body).
 app.delete<{Params:P}>('/v1/workspace-users/:id/mfa',{...auth,schema:{params}},async(r,reply)=>{const h=headers(r,true);if(r.body!==undefined)throw new Refusal(400,'invalid_schema');const value=await run(r,(v,{session,identity})=>v.resetMfa(session,identity,r.params.id,h.match,h.key,{requestId:r.id}));return reply.header('etag',value.etag).send(value);});
 app.get<{Querystring:Q}>('/v1/workspace-groups',{...auth,schema:{querystring}},r=>run(r,(v,{session,identity})=>v.listGroups(session,identity,page(r.query),{requestId:r.id})));
 app.post('/v1/workspace-groups',auth,async(r,reply)=>{const h=headers(r);const value=await run(r,(v,{session,identity})=>v.createGroup(session,identity,r.body,h.key,{requestId:r.id}));return reply.code(201).header('etag',value.etag).send(value);});
 app.get<{Params:P;Querystring:Q}>('/v1/workspace-groups/:id',{...auth,schema:{params,querystring}},async(r,reply)=>{const value=await run(r,(v,{session,identity})=>v.getGroup(session,identity,r.params.id,page(r.query),{requestId:r.id}));return reply.header('etag',value.group.etag).send(value);});
 app.delete<{Params:P}>('/v1/workspace-groups/:id',{...auth,schema:{params}},async(r,reply)=>{const h=headers(r,true);const value=await run(r,(v,{session,identity})=>v.deleteGroup(session,identity,r.params.id,h.match,h.key,{requestId:r.id}));return reply.header('etag',value.etag).send(value);});
 for(const method of ['PUT','DELETE'] as const)app.route<{Params:P}>({method,url:'/v1/workspace-groups/:id/members/:subjectId',...auth,schema:{params:{...params,required:['id','subjectId']}},handler:async(r,reply)=>{const h=headers(r,true);if(r.body!==undefined)throw new Refusal(400,'invalid_schema');const value=await run(r,(v,{session,identity})=>v.member(session,identity,r.params.id,r.params.subjectId,method==='PUT',h.match,h.key,{requestId:r.id}));return reply.header('etag',value.etag).send(value);}});
 app.get<{Querystring:Q}>('/v1/workspace-invitations',{...auth,schema:{querystring}},r=>run(r,(v,{session,identity})=>v.listInvitations(session,identity,page(r.query),{requestId:r.id})));
 app.post('/v1/workspace-invitations',auth,async(r,reply)=>{const h=headers(r);const value=await run(r,(v,{session,identity})=>v.invite(session,identity,r.body,h.key,{requestId:r.id}));return reply.code(201).header('etag',value.etag).header('Cache-Control','no-store').header('Referrer-Policy','no-referrer').send(value);});
 // SET-12: Temporary Support Access (Settings > Advanced). The registration link comes only in POST response, no cache.
 app.get('/v1/workspace-support-access',auth,r=>run(r,(v,{session,identity})=>v.supportAccess(session,identity,{requestId:r.id})));
 app.post('/v1/workspace-support-access',auth,async(r,reply)=>{const h=headers(r);const value=await run(r,(v,{session,identity})=>v.enableSupportAccess(session,identity,r.body,h.key,{requestId:r.id}));return reply.code(201).header('Cache-Control','no-store').header('Referrer-Policy','no-referrer').send(value);});
 app.delete('/v1/workspace-support-access',auth,async(r,reply)=>{const h=headers(r);if(r.body!==undefined)throw new Refusal(400,'invalid_schema');return reply.header('Cache-Control','no-store').send(await run(r,(v,{session,identity})=>v.disableSupportAccess(session,identity,h.key,{requestId:r.id})));});
}
