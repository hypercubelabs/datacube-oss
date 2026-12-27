import type { FastifyRequest } from 'fastify';
import { createTessAgentsService } from '@datacube/ai-agents';
import type { Options as AgentOptions } from '@datacube/ai-agents';
import { createAgentHealthService } from '@datacube/ai-agents/health';
import { createAssistantService } from '@datacube/ai-tess';
import { createModelRouter } from '@datacube/ai-router';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { tessMessageStream } from '../tess-message-stream.ts';
import { tessFor } from '../tess-runtime.ts';
import type { ApiModule } from '../module.ts';
import { apiScopedContext, authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const pageQuery={type:'object',additionalProperties:false,properties:{limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',minLength:1,maxLength:2048}}};
const params=(fields:string[])=>({type:'object',required:fields,additionalProperties:false,properties:Object.fromEntries(fields.map(field=>[field,id]))});
function match(request:FastifyRequest){const value=request.headers['if-match'];if(typeof value!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(value))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'required'}]);return value;}
const module:ApiModule={name:'tess-agents',register(app,context){
 const agentOptions=(request:FastifyRequest):AgentOptions=>{const security=context.security;if(!security||!context.db||!security.catalog)throw new Refusal(503,'dependency_unavailable');const router=context.models??=createModelRouter({policy:security.policy,db:context.db});const runs=context.runs??createRunsService({policy:security.policy});const queries=createQueriesService({runs,catalog:security.catalog,policy:security.policy});const assistant=createAssistantService({policy:security.policy,catalog:security.catalog,queries,tess:tessFor(context)});return ({policy:security.policy,assistant:tessFor(context),queries,runs,catalog:security.catalog,verifyAssistant:async(_session,_identity,id,ctx)=>{await assistant.get(fn=>withIdentity(context,request,sessionRequirement,({session,identity})=>fn({session,identity})),id,{},ctx);},generate:(_session,_identity,body,key,ctx,execution)=>assistant.generate(fn=>withIdentity(context,request,sessionRequirement,({session,identity})=>fn({session,identity})),'sql.generate',body,key,ctx,execution) as Promise<{ref:{id:string};answer:string;payload:{sql:string}}>});};
 const service=(request:FastifyRequest)=>createTessAgentsService(agentOptions(request));
 const health=(request:FastifyRequest)=>createAgentHealthService(agentOptions(request));
 const runHealth=<T>(request:FastifyRequest,fn:(s:ReturnType<typeof health>,session:Parameters<Parameters<typeof withIdentity>[3]>[0]['session'],identity:Parameters<Parameters<typeof withIdentity>[3]>[0]['identity'])=>Promise<T>)=>withIdentity(context,request,sessionRequirement,({session,identity})=>fn(health(request),session,identity));
 const run=<T>(request:FastifyRequest,fn:(s:ReturnType<typeof service>,session:Parameters<Parameters<typeof withIdentity>[3]>[0]['session'],identity:Parameters<Parameters<typeof withIdentity>[3]>[0]['identity'])=>Promise<T>)=>withIdentity(context,request,sessionRequirement,({session,identity})=>fn(service(request),session,identity));
 const ctx=apiScopedContext;
 app.get<{Querystring:{limit?:string;cursor?:string}}>('/v1/tess-conversations',{onRequest:authenticate(context),schema:{querystring:pageQuery}},request=>run(request,(s,session,identity)=>s.recentConversations(session,identity,ctx(request),{...(request.query.limit?{limit:Number(request.query.limit)}:{}),...(request.query.cursor?{cursor:request.query.cursor}:{})})));
 app.get<{Querystring:{limit?:string;cursor?:string}}>('/v1/tess-agents',{onRequest:authenticate(context),schema:{querystring:pageQuery}},request=>run(request,(s,session,identity)=>s.list(session,identity,ctx(request),request.query.limit===undefined?50:Number(request.query.limit),request.query.cursor)));
 app.post('/v1/tess-agents',{onRequest:authenticate(context)},async(request,reply)=>{const value=await run(request,(s,session,identity)=>s.create(session,identity,request.body,assertIdempotencyKey(request.headers['idempotency-key']),ctx(request)));return reply.code(201).header('etag',safely(value.revision)).header('location',`/v1/tess-agents/${value.ref.id}`).send(value);});
 app.get<{Params:{id:string}}>('/v1/tess-agents/:id',{onRequest:authenticate(context),schema:{params:params(['id'])}},async(request,reply)=>{const value=await run(request,(s,session,identity)=>s.get(session,identity,request.params.id,ctx(request)));return reply.header('etag',safely(value.revision)).send(value);});
 app.put<{Params:{id:string}}>('/v1/tess-agents/:id',{onRequest:authenticate(context),schema:{params:params(['id'])}},async(request,reply)=>{const value=await run(request,(s,session,identity)=>s.update(session,identity,request.params.id,request.body,match(request),assertIdempotencyKey(request.headers['idempotency-key']),ctx(request)));return reply.header('etag',safely(value.revision)).send(value);});
 app.get<{Params:{id:string};Querystring:{limit?:string;cursor?:string}}>('/v1/tess-agents/:id/conversations',{onRequest:authenticate(context),schema:{params:params(['id']),querystring:pageQuery}},request=>run(request,(s,session,identity)=>s.conversations(session,identity,request.params.id,ctx(request),{...(request.query.limit?{limit:Number(request.query.limit)}:{}),...(request.query.cursor?{cursor:request.query.cursor}:{})})));
 app.post<{Params:{id:string}}>('/v1/tess-agents/:id/conversations',{onRequest:authenticate(context),schema:{params:params(['id'])}},async(request,reply)=>{const value=await run(request,(s,session,identity)=>s.createConversation(session,identity,request.params.id,request.body,match(request),assertIdempotencyKey(request.headers['idempotency-key']),ctx(request)));return reply.code(201).header('etag',safely(value.revision)).send(value);});
 app.get<{Params:{id:string;conversationId:string}}>('/v1/tess-agents/:id/conversations/:conversationId',{onRequest:authenticate(context),schema:{params:params(['id','conversationId'])}},async(request,reply)=>{const value=await run(request,(s,session,identity)=>s.conversation(session,identity,request.params.id,request.params.conversationId,ctx(request)));return reply.header('etag',safely(value.revision)).send(value);});
 app.get<{Params:{id:string;conversationId:string;messageId:string}}>('/v1/tess-agents/:id/conversations/:conversationId/messages/:messageId',{onRequest:authenticate(context),schema:{params:params(['id','conversationId','messageId'])}},request=>run(request,(s,session,identity)=>s.getMessage(session,identity,request.params.id,request.params.conversationId,request.params.messageId,ctx(request))));
 app.get<{Params:{id:string;conversationId:string;messageId:string};Querystring:{limit?:string;cursor?:string}}>('/v1/tess-agents/:id/conversations/:conversationId/messages/:messageId/result',{onRequest:authenticate(context),schema:{params:params(['id','conversationId','messageId']),querystring:pageQuery}},request=>run(request,(s,session,identity)=>s.result(session,identity,request.params.id,request.params.conversationId,request.params.messageId,{...(request.query.limit?{limit:Number(request.query.limit)}:{}),...(request.query.cursor?{cursor:request.query.cursor}:{})},ctx(request))));
 app.post<{Params:{id:string;conversationId:string}}>('/v1/tess-agents/:id/conversations/:conversationId/messages',{onRequest:authenticate(context),schema:{params:params(['id','conversationId'])}},async(request,reply)=>{
  const revision=match(request),key=assertIdempotencyKey(request.headers['idempotency-key']);
  if(request.headers.accept!=='text/event-stream'){
   const value=await run(request,(s,session,identity)=>s.message(session,identity,request.params.id,request.params.conversationId,request.body,revision,key,ctx(request)));
   return reply.header('etag',safely(value.conversationRevision??Number(revision.slice(1,-1))+1)).send(value);
  }
  const stream=tessMessageStream(request,reply);
  try{
   const value=await run(request,async(s,session,identity)=>{
    const result=await s.message(session,identity,request.params.id,request.params.conversationId,request.body,revision,key,ctx(request),{signal:stream.signal,onProgress:stream.progress});
    stream.signal.throwIfAborted();return result;
   });
   stream.signal.throwIfAborted();
   // The first withIdentity has already confirmed. Replay also passes through this reader, with current identity and ACL.
   const current=await run(request,(s,session,identity)=>s.getMessage(session,identity,request.params.id,request.params.conversationId,value.id,ctx(request)));
   stream.finish(current.message);
  }catch(error){stream.fail(error);}finally{stream.dispose();}
  return reply;
 });
 app.post<{Params:{id:string;conversationId:string}}>('/v1/tess-agents/:id/conversations/:conversationId/forget',{onRequest:authenticate(context),schema:{params:params(['id','conversationId'])}},async request=>run(request,(s,session,identity)=>s.forget(session,identity,request.params.id,request.params.conversationId,match(request),assertIdempotencyKey(request.headers['idempotency-key']),ctx(request))));
 app.put<{Params:{id:string;conversationId:string;messageId:string}}>('/v1/tess-agents/:id/conversations/:conversationId/messages/:messageId/feedback',{onRequest:authenticate(context),schema:{params:params(['id','conversationId','messageId'])}},async(request,reply)=>{const value=await run(request,(s,session,identity)=>s.feedback(session,identity,request.params.id,request.params.conversationId,request.params.messageId,request.body,match(request),assertIdempotencyKey(request.headers['idempotency-key']),ctx(request)));return reply.header('etag',safely(value.conversationRevision??Number(match(request).slice(1,-1))+1)).send(value);});

 // DAT-178 T6: Monitor and Benchmark from the agent's room. Only those who manage the agent (403 for others); ACL from those who read is worth in detail.
 const healthQuery={type:'object',additionalProperties:false,properties:{range:{type:'string',enum:['1d','7d']},rating:{type:'string',enum:['all','good','bad','none']},status:{type:'string',enum:['all','ok','fallback','error']}}};
 app.get<{Params:{id:string};Querystring:{range?:'1d'|'7d';rating?:'all'|'good'|'bad'|'none';status?:'all'|'ok'|'fallback'|'error'}}>('/v1/tess-agents/:id/health',{onRequest:authenticate(context),schema:{params:params(['id']),querystring:healthQuery}},request=>runHealth(request,(h,session,identity)=>h.health(session,identity,request.params.id,request.query,ctx(request))));
 app.get<{Params:{id:string;responseId:string}}>('/v1/tess-agents/:id/health/questions/:responseId',{onRequest:authenticate(context),schema:{params:params(['id','responseId'])}},request=>runHealth(request,(h,session,identity)=>h.detail(session,identity,request.params.id,request.params.responseId,ctx(request))));
 app.get<{Params:{id:string}}>('/v1/tess-agents/:id/benchmarks',{onRequest:authenticate(context),schema:{params:params(['id'])}},request=>runHealth(request,(h,session,identity)=>h.benchmarks(session,identity,request.params.id,ctx(request))));
 app.post<{Params:{id:string}}>('/v1/tess-agents/:id/benchmarks',{onRequest:authenticate(context),schema:{params:params(['id'])}},async(request,reply)=>{const value=await runHealth(request,(h,session,identity)=>h.addCase(session,identity,request.params.id,request.body,assertIdempotencyKey(request.headers['idempotency-key']),ctx(request)));return reply.code(201).send(value);});
 app.post<{Params:{id:string}}>('/v1/tess-agents/:id/benchmark-runs',{onRequest:authenticate(context),schema:{params:params(['id'])}},async(request,reply)=>{
  const started=await runHealth(request,(h,session,identity)=>h.startRun(session,identity,request.params.id,request.body,assertIdempotencyKey(request.headers['idempotency-key']),ctx(request)));
  // The execution follows after the answer, with the identity of the one who clicked (it is remade to each case by the same accreditation of the request).
  void started.execute(fn=>withIdentity(context,request,sessionRequirement,({session,identity})=>fn(session,identity))).catch(error=>request.log.error({err:error},'benchmark run failed'));
  return reply.code(201).send(started.evaluation);
 });
}};
function safely(revision:number){return `"${revision}"`;}
export default module;
