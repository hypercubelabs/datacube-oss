import {createHash} from 'node:crypto';
import type {FastifyRequest} from 'fastify';
import {Refusal,isValid} from '@datacube/contracts-ts';
import type {DocumentAgentInput,DocumentAgentTrace,DocumentAgentVersion} from '@datacube/contracts-ts';
import {unwrap,assertIdempotencyKey} from '@datacube/catalog';
import {createDocumentAgentsService,documentAgentReply,documentAgentInstructions} from '@datacube/ml';
import type {DocumentAgentsService,DocumentAgentQuery} from '@datacube/ml';
import {modelRouterWithVault,RouteRefusal,refusalOf,sameRef,estimateInputTokens} from '@datacube/ai-router';
import type {WithScope} from '@datacube/ai-router';
import {expireDocumentAgentTraces} from '../../../ml/src/document-agent-traces.ts';
import type {ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
type Params={id:string;version:string;key:string};type Q={limit?:string;cursor?:string;q?:string;kind?:'ie'|'tc';mine?:string;trash?:string;sort?:'name'|'modified'};
const page={limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',maxLength:2048}},query=(q:Q):DocumentAgentQuery=>({...q,limit:q.limit?Number(q.limit):25,mine:q.mine==='true',trash:q.trash==='true'});
const revision=(v:unknown)=>{if(typeof v!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(v))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'invalid'}]);return Number(v.slice(1,-1));};
const number=(v:string)=>{if(!/^[1-9][0-9]{0,8}$/.test(v))throw new Refusal(400,'invalid_schema');return Number(v);};
const module:ApiModule={name:'document-agents',register(app,context){
 const router=context.models??(context.security&&context.db?modelRouterWithVault({policy:context.security.policy,db:context.db},context.secrets):undefined);
 let service:DocumentAgentsService|undefined;if(context.security?.catalog&&router)service=createDocumentAgentsService({catalog:context.security.catalog,policy:context.security.policy,cursorKey:context.security.policy.versionKey,validateModel:async(session,identity,v,c)=>{const choices=await router.documentRequests(v.ref,v.source.classification).playgroundModels(fn=>fn({session,identity}),c,{model:v.spec.model.id,policy:v.spec.policy});return choices.items.some(m=>m.policy===v.spec.policy&&sameRef(m.model,v.spec.model)&&v.spec.maxOutputTokens<=m.maxOutputTokens&&v.spec.maxOutputTokens+estimateInputTokens([{role:'system',content:documentAgentInstructions(v.spec)},{role:'user',content:'x'}])<=m.contextTokens);}});
 const need=()=>{if(!service||!router)throw new Refusal(503,'dependency_unavailable');return {service,router};};
 const auth=(r:FastifyRequest):WithScope=>fn=>withIdentity(context,r,sessionRequirement,scope=>fn(scope));
 const safe=async<T>(fn:()=>Promise<T>)=>{try{return await fn();}catch(e){throw e instanceof RouteRefusal?refusalOf(e):e;}};
 const options={onRequest:authenticate(context)};
 if(context.db)(context.schedulables??=[]).push({kind:'document-agent-traces-retention',tick:expireDocumentAgentTraces});
 const traceId=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
 app.get<{Querystring:{traceId?:string;agentId?:string}}>('/v1/document-agents/traces',{...options,schema:{querystring:{type:'object',properties:{traceId:{type:'string',pattern:traceId.source},agentId:{type:'string',pattern:traceId.source}},additionalProperties:false}}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.traces(session,identity,r.query.agentId??null,r.query.traceId??null,{requestId:r.id}))));
 app.get('/v1/document-agents/trace-storage',options,async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.traceStorage(session,identity))));
 app.post('/v1/document-agents/sources/resolve',options,async r=>{assertIdempotencyKey(r.headers['idempotency-key']);return unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.resolve(session,identity,r.body,{requestId:r.id})));});
 app.get<{Querystring:Q}>('/v1/document-agents',{...options,schema:{querystring:{type:'object',properties:{...page,q:{type:'string',maxLength:1024},kind:{enum:['ie','tc']},mine:{enum:['true','false']},trash:{enum:['true','false']},sort:{enum:['name','modified']}},additionalProperties:false}}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.list(session,identity,query(r.query),{requestId:r.id}))));
 app.post('/v1/document-agents',options,async(r,reply)=>reply.code(201).send(unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.create(session,identity,r.body,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id})))));
 app.get<{Params:Params}>('/v1/document-agents/:id',options,async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.get(session,identity,r.params.id,{requestId:r.id}))));
 app.post<{Params:Params}>('/v1/document-agents/:id/commands',options,async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.command(session,identity,r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}))));
 app.get<{Params:Params;Querystring:Q}>('/v1/document-agents/:id/versions',{...options,schema:{querystring:{type:'object',properties:page,additionalProperties:false}}},r=>safe(async()=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.versions(session,identity,r.params.id,query(r.query),{requestId:r.id})))));
 app.post<{Params:Params}>('/v1/document-agents/:id/versions',options,async(r,reply)=>reply.code(201).send(await safe(async()=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.publish(session,identity,r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}))))));
 app.get<{Params:Params}>('/v1/document-agents/:id/versions/:version',options,r=>safe(async()=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().service.version(session,identity,r.params.id,number(r.params.version),{requestId:r.id})))));
 async function runScope(r:FastifyRequest<{Params:Params}>,seen?:(v:DocumentAgentVersion)=>void){
  const n=number(r.params.version),c={requestId:r.id},owner=need(),authOf=auth(r),version=unwrap(await authOf(({session,identity})=>owner.service.version(session,identity,r.params.id,n,c,'write')));seen?.(version);if(version.state!=='current')throw new Refusal(409,'revision_conflict',[{field:'source',reason:'conflict'}]);
  const guarded:WithScope=fn=>authOf(async scope=>{const current=unwrap(await owner.service.version(scope.session,scope.identity,r.params.id,n,c,'write'));if(current.state!=='current'||current.source.classification!==version.source.classification)throw new Refusal(404,'not_found');return fn(scope);});return {version,guarded,port:owner.router.documentRequests(version.ref,version.source.classification),c};
 }
 app.get<{Params:Params}>('/v1/document-agents/:id/versions/:version/requests/:key',options,r=>safe(async()=>{const v=await runScope(r);return documentAgentReply(v.version.spec,unwrap(await v.port.playgroundRead(v.guarded,assertIdempotencyKey(r.params.key),v.c)));}));
 app.post<{Params:Params}>('/v1/document-agents/:id/versions/:version/requests',options,async(r,reply)=>safe(async()=>{
  if(!isValid('DocumentAgentInput',r.body))throw new Refusal(400,'invalid_schema');const input=r.body as DocumentAgentInput;if(!input.text.trim())throw new Refusal(400,'invalid_schema');const key=assertIdempotencyKey(r.headers['idempotency-key']),controller=new AbortController(),cancel=()=>controller.abort(),closed=()=>{if(!reply.raw.writableEnded)cancel();};r.raw.once('aborted',cancel);reply.raw.once('close',closed);if(r.raw.aborted||reply.raw.destroyed)cancel();
  // DAT-248 (MLX-02): execution trace (spans and times; input text is never saved). Saved at the end, including in refusal and cancellation.
  const startedAt=new Date(),t0=performance.now(),spans:DocumentAgentTrace['spans']=[],micros=(ms:number)=>Math.round(ms*1000);
  let output:ReturnType<typeof documentAgentReply>|undefined,seenVersion:DocumentAgentVersion|undefined,status:DocumentAgentTrace['status']='refused',usage:{modelCalls:number;inputTokens:number|null;outputTokens:number|null}={modelCalls:0,inputTokens:null,outputTokens:null};
  try{controller.signal.throwIfAborted();const v=await runScope(r,x=>{seenVersion=x;});const authorized=performance.now();spans.push({name:'authorize',offsetMicros:0,durationMicros:micros(authorized-t0)});controller.signal.throwIfAborted();status='failed';const result=unwrap(await v.port.playgroundSubmit(v.guarded,{model:v.version.spec.model,policy:v.version.spec.policy,messages:[{role:'system',content:documentAgentInstructions(v.version.spec)},{role:'user',content:input.text}],maxOutputTokens:v.version.spec.maxOutputTokens,parameters:{temperature:0}},key,v.c,{signal:controller.signal}));const called=performance.now();spans.push({name:'model_call',offsetMicros:micros(authorized-t0),durationMicros:micros(called-authorized)});const out=documentAgentReply(v.version.spec,result);spans.push({name:'parse_output',offsetMicros:micros(called-t0),durationMicros:micros(performance.now()-called)});
   status=out.state==='succeeded'||out.state==='failed'||out.state==='canceled'||out.state==='invalid_output'?out.state:'unfinished';usage={modelCalls:out.invocation.attempts.length,inputTokens:out.invocation.usage.inputTokens,outputTokens:out.invocation.usage.outputTokens};output=out;}
  catch(e){if(controller.signal.aborted)status='canceled';throw e;}
  finally{r.raw.off('aborted',cancel);reply.raw.off('close',closed);
   const version=seenVersion;if(version){if(!spans.length)spans.push({name:'authorize',offsetMicros:0,durationMicros:micros(performance.now()-t0)});const trace:DocumentAgentTrace={id:'dat-'+createHash('sha256').update(JSON.stringify([version.ref.tenantId,version.ref.workspaceId,version.agent.id,version.number,key])).digest('hex').slice(0,32),agent:version.agent,version:version.number,kind:version.spec.kind,model:version.spec.model,requestedBy:'',startedAt:startedAt.toISOString(),durationMicros:micros(performance.now()-t0),status,inputChars:input.text.length,inputTokensEstimate:estimateInputTokens([{role:'system',content:documentAgentInstructions(version.spec)},{role:'user',content:input.text}]),...usage,spans};
    try{await auth(r)(({session,identity})=>need().service.recordTrace(session,identity,{...trace,requestedBy:identity.principal.subjectId}));}catch(error){r.log.warn({err:error},'document-agent trace not recorded');}}}
  // The answer only leaves after the recorded trace: whoever receives 201 already finds the trace in the list.
  return reply.code(201).send(output);
 }));
}};export default module;
