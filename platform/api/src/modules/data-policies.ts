import { assertIdempotencyKey,createDataPoliciesService,createGovernedTagsService,policySql } from '@datacube/catalog';
import { isValid } from '@datacube/contracts-ts';
import type { DataPolicyRequest } from '@datacube/contracts-ts';
import { digest,Refusal } from '@datacube/contracts-ts';
import { resolveSqlPolicyFunction } from '@datacube/runs';
import type { ApiModule } from '../module.ts';
import { authenticate,sessionRequirement,withIdentity } from '../auth.ts';
import { metadataRevision } from './object-metadata.ts';
const byId={type:'object',properties:{id:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}},required:['id'],additionalProperties:false};
const policies:ApiModule={name:'data-policies',register(app,context){
  app.get<{Querystring:{securable:string;includeInherited?:string;type?:string}}>('/v1/policies',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{securable:{type:'string',minLength:3,maxLength:512},includeInherited:{type:'string',enum:['true','false']},type:{type:'string',enum:['row_filter','column_mask','grant','deny']}},required:['securable'],additionalProperties:false}}},async request=>{
    const result=await withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
      try{return await createDataPoliciesService({policy:security.policy,functions:resolveSqlPolicyFunction}).list(session,identity,request.query.securable,request.query.includeInherited==='true',request.query.type,{requestId:request.id});}
      catch(e){if(e instanceof Refusal&&e.status<500)return e;throw e;}
    });if(result instanceof Refusal)throw result;return result;
  });
  for(const method of ['POST','PUT','DELETE'] as const)app.route<{Params:{id?:string}}>({method,url:method==='POST'?'/v1/policies':'/v1/policies/:id',onRequest:authenticate(context),...(method==='POST'?{}:{schema:{params:byId}}),handler:async(request,reply)=>{
    const result=await withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
      try{const service=createDataPoliciesService({policy:security.policy,functions:resolveSqlPolicyFunction}),ctx={requestId:request.id},key=assertIdempotencyKey(request.headers['idempotency-key']);
        return method==='DELETE'?await service.remove(session,identity,request.params.id!,metadataRevision(request.headers['if-match']),key,ctx):await service.save(session,identity,request.params.id??null,request.body,method==='POST'?null:metadataRevision(request.headers['if-match']),key,ctx);
      }catch(e){if(e instanceof Refusal&&e.status<500)return e;throw e;}
    });if(result instanceof Refusal)throw result;
    if(method==='DELETE')return reply.code(204).send();
    return reply.code(method==='POST'?201:200).header('etag',`"${result.revision}"`).send(result);
  }});
  app.post('/v1/policies::preview-sql',{onRequest:authenticate(context)},async request=>{
    if(!isValid('DataPolicyRequest',request.body))throw new Refusal(400,'invalid_schema');
    return {sql:policySql(request.body as DataPolicyRequest)};
  });
  app.get<{Querystring:{type?:'all'|'system'|'user';q?:string}}>('/v1/governed-tags',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{type:{type:'string',enum:['all','system','user']},q:{type:'string',maxLength:256}},additionalProperties:false}}},request=>withIdentity(context,request,sessionRequirement,({security,session,identity})=>createGovernedTagsService(security.policy).list(session,identity,{requestId:request.id},{type:request.query.type??'all',...(request.query.q?{q:request.query.q}:{})})));
  app.get<{Params:{id:string};Querystring:{limit?:number;cursor?:string}}>('/v1/governed-tags/:id',{onRequest:authenticate(context),schema:{params:byId,querystring:{type:'object',properties:{limit:{type:'integer',minimum:1,maximum:200},cursor:{type:'string',maxLength:2048}},additionalProperties:false}}},request=>withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
    try{return await createGovernedTagsService(security.policy).get(session,identity,request.params.id,{...(request.query.limit?{limit:request.query.limit}:{}),...(request.query.cursor?{cursor:request.query.cursor}:{})},{requestId:request.id});}
    catch(e){if(e instanceof Refusal&&e.status<500)return e;throw e;}
  }).then(result=>{if(result instanceof Refusal)throw result;return result;}));
  app.delete<{Params:{id:string}}>('/v1/governed-tags/:id',{onRequest:authenticate(context),schema:{params:byId}},async(request,reply)=>{
    const result=await withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
      try{return await createGovernedTagsService(security.policy).remove(session,identity,request.params.id,metadataRevision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id});}
      catch(e){if(e instanceof Refusal&&e.status<500)return e;throw e;}
    });if(result instanceof Refusal)throw result;return reply.send(result);
  });
  for(const method of ['POST','PUT'] as const)app.route<{Params:{id?:string}}>({method,url:method==='POST'?'/v1/governed-tags':'/v1/governed-tags/:id',onRequest:authenticate(context),...(method==='POST'?{}:{schema:{params:byId}}),handler:async(request,reply)=>{
    const result=await withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
      try{if(request.params.id&&(typeof (request.body as {key?:unknown})?.key!=='string'||digest((request.body as {key:string}).key).slice(7)!==request.params.id))throw new Refusal(400,'invalid_schema');
        const saved=await createGovernedTagsService(security.policy).save(session,identity,request.body,method==='POST'?null:metadataRevision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id});
        return saved;
      }catch(e){if(e instanceof Refusal&&e.status<500)return e;throw e;}
    });if(result instanceof Refusal)throw result;return reply.code(method==='POST'?201:200).header('etag',`"${result.revision}"`).send(result);
  }});
}};
export default policies;
