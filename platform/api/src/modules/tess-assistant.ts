import type { FastifyRequest } from 'fastify';
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { createModelRouter } from '@datacube/ai-router';
import type { WithScope } from '@datacube/ai-router';
import { createAssistantService, assistantSchemas, assistantSurfaces as surfaces } from '@datacube/ai-tess';
import type { AssistantOperation } from '@datacube/ai-tess';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { tessFor } from '../tess-runtime.ts';
import { volumeDescriptionContext } from '@datacube/volumes';
import type { ApiModule } from '../module.ts';
import { apiScopedContext, authenticate, withIdentity } from '../auth.ts';
const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const assistant:ApiModule={name:'tess-assistant',register(app,context){
 const auth=(r:FastifyRequest):WithScope=>fn=>withIdentity(context,r,{scope:'read',callerKind:'any',allowDelegation:true},({session,identity})=>fn({session,identity}));
 const service=()=>{
  const s=context.security;if(!s||!context.db)throw new Refusal(503,'dependency_unavailable');
  const router=context.models??=createModelRouter({policy:s.policy,db:context.db});
  const queries=s.catalog?createQueriesService({runs:context.runs??createRunsService({policy:s.policy}),catalog:s.catalog,policy:s.policy}):undefined;
  return createAssistantService({policy:s.policy,catalog:s.catalog,describeVolume:({session,identity},id,ctx)=>volumeDescriptionContext(session,identity,id,ctx,s.policy),queries,search:s.search,tess:tessFor(context)});
 };
 // Source surface (prompt style only): optional header; unknown value is 400 and never becomes authority.
 const surfaceOf=(r:FastifyRequest)=>{const value=r.headers['x-datacube-surface'];if(value===undefined)return undefined;if(typeof value!=='string'||!surfaces.includes(value as never))throw new Refusal(400,'invalid_schema',[{field:'x-datacube-surface',reason:'invalid'}]);return value as typeof surfaces[number];};
 const languageOf=(r:FastifyRequest)=>{const value=r.headers['x-datacube-language'];if(value===undefined)return undefined;if(typeof value!=='string'||!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(value)||value.length>35)throw new Refusal(400,'invalid_schema',[{field:'x-datacube-language',reason:'invalid'}]);return value;};
 for(const operation of Object.keys(assistantSchemas) as AssistantOperation[])app.post('/v1/tess/'+operation.replace('.','/'),{onRequest:authenticate(context)},async(r,p)=>{
  const key=assertIdempotencyKey(r.headers['idempotency-key']),execution={signal:undefined,surface:surfaceOf(r),language:languageOf(r)};
  const prefer=r.headers.prefer;
  // Prefer: respond-async (optional): 202 with the answer id and the invocation receipt; the answer exits from GET after the invocation ends.
  if(typeof prefer==='string'&&prefer.split(',').map(x=>x.trim().toLowerCase()).includes('respond-async')){
   const accepted=await service().accept(auth(r),operation,r.body,key,apiScopedContext(r),{...execution});
   return p.code(202).header('Location',`/v1/tess/assistant-responses/${accepted.assistantResponseId}/status`).header('Preference-Applied','respond-async').send(accepted);
  }
  const value=await service().generate(auth(r),operation,r.body,key,apiScopedContext(r),{...execution});
  return p.header('Location',`/v1/tess/assistant-responses/${value.ref.id}`).send(value);
 });
 // Tag Automation 'Describe your automation' box: returns only the draft {scope, conditions, actions}; save remains POST /v1/tag-automations.
 // Without Tess/modelo set the route answers capability_unsupported (the front hides the box).
 app.post('/v1/tag-automations::describe',{onRequest:authenticate(context)},async r=>{
  const body=r.body as {text?:unknown;catalog?:unknown};
  if(!body||typeof body.text!=='string'||!body.text.trim()||body.catalog!==undefined&&typeof body.catalog!=='string')throw new Refusal(400,'invalid_schema');
  const prompt=(typeof body.catalog==='string'&&body.catalog?'Catálogo padrão: '+body.catalog+'. ':'')+body.text;
  try{
   const value=await service().generate(auth(r),'automation.describe',{modelPolicy:'default',maxOutputTokens:1024,prompt},assertIdempotencyKey(r.headers['idempotency-key']),apiScopedContext(r));
   if(value.operation!=='automation.describe')throw new Refusal(422,'capability_unsupported');
   return value.payload;
  }catch(error){
   if(error instanceof Refusal&&[404,422,503].includes(error.status))throw new Refusal(422,'capability_unsupported');
   throw error;
  }
 });
 app.get<{Params:{id:string}}>('/v1/tess/assistant-responses/:id/status',{onRequest:authenticate(context),schema:{params:{type:'object',properties:{id},required:['id'],additionalProperties:false}}},r=>service().status(auth(r),r.params.id,apiScopedContext(r)));
 app.get<{Params:{id:string};Querystring:{cursor?:string;limit?:string}}>('/v1/tess/assistant-responses/:id',{onRequest:authenticate(context),schema:{params:{type:'object',properties:{id},required:['id'],additionalProperties:false},querystring:{type:'object',properties:{cursor:{type:'string',maxLength:2048},limit:{type:'string',pattern:'^(?:[1-9][0-9]?|100)$'}},additionalProperties:false}}},r=>service().get(auth(r),r.params.id,{...r.query,...(r.query.limit===undefined?{}:{limit:Number(r.query.limit)})} as {cursor?:string;limit?:number},apiScopedContext(r)));
}};
export default assistant;
