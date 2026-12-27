import {createHash} from 'node:crypto';
import type {GatewayModelCreated,ModelRequest} from '@datacube/contracts-ts';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent,unwrap} from '@datacube/catalog';
import {modelRouterWithVault,RouteRefusal,refusalOf} from '@datacube/ai-router';
import type {ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
const gateway:ApiModule={name:'ai-gateway',register(app,context){
 const service=context.models??(context.security&&context.db?modelRouterWithVault({policy:context.security.policy,db:context.db},context.secrets):undefined);
 const need=()=>{if(!service)throw new Refusal(503,'dependency_unavailable');return service;};
 const run=async<T>(fn:()=>Promise<T>):Promise<T>=>{try{return await fn();}catch(error){throw error instanceof RouteRefusal?refusalOf(error):error;}};
 app.get<{Querystring:{q?:string}}>('/v1/ai-gateway/registry',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{q:{type:'string',maxLength:256}},additionalProperties:false}}},request=>run(()=>withIdentity(context,request,sessionRequirement,({session,identity})=>need().gatewayRegistry(session,identity,request.query.q??'',{requestId:request.id}))));
 app.get<{Params:{id:string}}>('/v1/ai-gateway/models/:id',{onRequest:authenticate(context)},request=>run(async()=>unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().gatewayModel(session,identity,request.params.id,{requestId:request.id})))));
 app.get<{Params:{id:string};Querystring:{period?:string}}>('/v1/ai-gateway/models/:id/activity',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{period:{type:'string',maxLength:8}},additionalProperties:false}}},request=>run(async()=>unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().gatewayActivity(session,identity,request.params.id,request.query.period??'7d',{requestId:request.id})))));
 app.get<{Querystring:{model?:string;agent?:string;state?:string;limit?:string}}>('/v1/ai-gateway/invocations',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{model:{type:'string',maxLength:128},agent:{type:'string',maxLength:128},state:{type:'string',maxLength:16},limit:{type:'string',maxLength:4}},additionalProperties:false}}},request=>run(()=>withIdentity(context,request,sessionRequirement,({session,identity})=>need().gatewayInvocations(session,identity,request.query,{requestId:request.id}))));
 app.delete<{Params:{id:string}}>('/v1/ai-gateway/models/:id',{onRequest:authenticate(context)},async(request,reply)=>{
  const key=assertIdempotencyKey(request.headers['idempotency-key']),match=/^"([1-9][0-9]{0,8})"$/.exec(String(request.headers['if-match']??''));
  if(!match)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:request.headers['if-match']===undefined?'required':'invalid'}]);
  await run(async()=>unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().gatewayDeleteModel(session,identity,request.params.id,Number(match[1]),key,{requestId:request.id}))));
  return reply.code(204).send();
 });
 app.post('/v1/ai-gateway/models',{onRequest:authenticate(context)},async(request,reply)=>reply.code(201).send(await run(async()=>unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().gatewayCreateModel(session,identity,request.body,assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id}))))));
 app.post('/v1/ai-gateway/external-models',{onRequest:authenticate(context)},async(request,reply)=>{
  const key=assertIdempotencyKey(request.headers['idempotency-key']);
  if(!isValid('ModelRequest',request.body))throw new Refusal(400,'invalid_schema');
  const body=request.body as ModelRequest;
  const id=body.id;
  if(!id||id.length>110||!body.allowed)throw new Refusal(400,'invalid_schema');
  const result=await run(()=>withIdentity(context,request,sessionRequirement,async({session,identity})=>{
   const principal=identity.principal,ctx={requestId:request.id};
   // The same lock of access rules serializes the creation composed with repeals.
   await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${principal.workspaceId}`]);
   const fingerprint=digest({workspaceId:principal.workspaceId,request:body});
   const operation='gateway.external-model.create';
   const started=await beginIdempotent<GatewayModelCreated>(session,principal.subjectId,operation,key,fingerprint);
   if(started.replay){
    unwrap(await need().getModel(session,identity,id,ctx));
    unwrap(await need().getRoutingPolicy(session,identity,'gateway.'+id,ctx));
    return started.replay;
   }
   const provider=unwrap(await need().getProvider(session,identity,body.provider.id,ctx));
   if(provider.ref.tenantId!==body.provider.tenantId||provider.ref.workspaceId!==body.provider.workspaceId||
     provider.ref.kind!==body.provider.kind||provider.ref.version!==body.provider.version||!provider.allowed)throw new Refusal(409,'revision_conflict');
   const suffix=createHash('sha256').update(key).digest('hex');
   const model=unwrap(await need().createModel(session,identity,body,'gateway-external-model-'+suffix,ctx));
   const policy=unwrap(await need().createRoutingPolicy(session,identity,{
    id:'gateway.'+id,mode:'fixed',allowedModels:[model.ref],regions:provider.regions,retention:provider.retention,
    externalContextAllowed:false,budgetUsd:'100',rules:{pinnedByMode:{ask:id,explain:id,act:id}}
   },'gateway-external-policy-'+suffix,ctx));
   const created={model,policy};
   await finishIdempotent(session,principal.subjectId,operation,key,fingerprint,created);
   return created;
  }));
  return reply.code(201).send(result);
 });
}};
export default gateway;
