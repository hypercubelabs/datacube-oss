import type {FastifyRequest} from 'fastify';
import {workspaceOption} from '@datacube/settings';
import {Refusal} from '@datacube/contracts-ts';
import {assertIdempotencyKey,unwrap} from '@datacube/catalog';
import {modelRouterWithVault,RouteRefusal,refusalOf} from '@datacube/ai-router';
import type {WithScope} from '@datacube/ai-router';
import type {ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';

const playground:ApiModule={name:'playground',register(app,context){
 const service=context.models??(context.security&&context.db?modelRouterWithVault({policy:context.security.policy,db:context.db},context.secrets):undefined);
 const need=()=>{if(!service)throw new Refusal(503,'dependency_unavailable');return service;};
 const auth=(request:FastifyRequest):WithScope=>fn=>withIdentity(context,request,sessionRequirement,({session,identity})=>fn({session,identity}));
 const enforced=(request:FastifyRequest)=>auth(request)(({session,identity})=>workspaceOption(session,identity.principal.workspaceId,'enforceUnityGateway'));
 const run=async<T>(fn:()=>Promise<T>):Promise<T>=>{try{return await fn();}catch(error){throw error instanceof RouteRefusal?refusalOf(error):error;}};
 app.get<{Querystring:{model?:string;policy?:string}}>('/v1/playground/models',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{model:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'},policy:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}},additionalProperties:false}}},request=>run(async()=>{
  const restricted=await enforced(request);
  if(restricted&&request.query.policy==='serving')return {items:[]};
  const result=await need().playgroundModels(auth(request),{requestId:request.id},request.query.model?{model:request.query.model,...(request.query.policy?{policy:request.query.policy}:{})}:undefined);
  return restricted?{items:result.items.filter(item=>item.policy!=='serving')}:result;
 }));
 app.get<{Params:{key:string}}>('/v1/playground/requests/:key',{onRequest:authenticate(context)},request=>run(async()=>unwrap(await need().playgroundRead(auth(request),assertIdempotencyKey(request.params.key),{requestId:request.id}))));
 app.post('/v1/playground/requests',{onRequest:authenticate(context)},async(request,reply)=>{
  const key=assertIdempotencyKey(request.headers['idempotency-key']),controller=new AbortController();
  const legacy=(request.body as {policy?:unknown}|null)?.policy==='serving';
  const submitScope:WithScope=fn=>auth(request)(async scope=>{
   if(legacy&&await workspaceOption(scope.session,scope.identity.principal.workspaceId,'enforceUnityGateway'))throw new Refusal(403,'forbidden');
   return fn(scope);
  });
  const cancel=()=>controller.abort();
  const closed=()=>{if(!reply.raw.writableEnded)cancel();};
  request.raw.once('aborted',cancel);reply.raw.once('close',closed);
  try{return reply.code(201).send(await run(async()=>unwrap(await need().playgroundSubmit(submitScope,request.body,key,{requestId:request.id},{signal:controller.signal}))));}
  finally{request.raw.off('aborted',cancel);reply.raw.off('close',closed);}
 });
}};
export default playground;
