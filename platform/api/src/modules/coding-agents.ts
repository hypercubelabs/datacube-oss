// Entrance of Claude Code and Codex in AI Gateway (AIM-06, DAT-285). The program speaks its protocol (Messages API or API Responses) with the
// personal access token of those who use it; answers and errors return in that same protocol. The rule of each call stays on the router.
import type {ServerResponse} from 'node:http';
import type {FastifyReply,FastifyRequest} from 'fastify';
import {Refusal} from '@datacube/contracts-ts';
import {AgentRequestError,cleanBeta,modelRouterWithVault,RouteRefusal,refusalOf} from '@datacube/ai-router';
import type {CodingAgentId,WithScope} from '@datacube/ai-router';
import {workspaceOption} from '@datacube/settings';
import type {ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';

const bodyLimit=32*1024*1024;
const heartbeatMs=15_000;
/** What the program shows the person. Fixed and English, like the messages of the programs themselves. */
interface Failure{status:number;message:string;retryAfter?:number}

function failureOf(error:unknown):Failure|null{
 if(error instanceof AgentRequestError)return {status:400,message:error.message};
 if(error instanceof RouteRefusal){
  switch(error.code){
   case 'provider_rejected':{
    const missing=error.providerStatus===404||error.providerStatus===405;
    return {status:error.providerStatus===413?413:400,message:error.providerMessage??(missing?'The model provider does not have this model or does not support this API.':'The model provider rejected the request.')};
   }
   case 'guardrail_blocked':return {status:400,message:error.detail==='pii'?'Blocked by AI Guardrails: the content has personal data.':'Blocked by AI Guardrails: the content is not allowed.'};
   case 'guardrail_unavailable':return {status:error.detail==='too_large'?400:503,message:error.detail==='too_large'?'AI Guardrails could not check this request because it is too large, so nothing was sent. Start a new conversation or use a model without the guardrail.':'AI Guardrails could not check the content, so nothing was sent. Try again.'};
   case 'rate_limited':return {status:429,message:'The rate limit of this model was reached. Try again in a moment.',retryAfter:error.retryAfterSeconds??1};
   case 'secret_unavailable':return {status:503,message:'The key of the model provider is not available. Ask your administrator to check it in AI Gateway.'};
   case 'attempts_exhausted':return {status:503,message:'The model provider did not answer. Try again.'};
   case 'policy_unavailable':case 'policy_changed':case 'no_allowed_candidate':
    if(error.detail==='context')return {status:400,message:'This request is too long for the context window of this model. Start a new conversation or use a model with a larger context window.'};
    return {status:403,message:'You are not allowed to use this model, or its routing policy does not accept this request.'};
   default:break;
  }
  return failureOf(refusalOf(error));
 }
 if(error instanceof Refusal){
  const messages:Record<number,string>={400:'The request is not valid.',401:'The access token is missing, expired or revoked. Create a new one in Settings > Developer.',403:'Your access token does not allow this. It needs the Tess scope with Write access.',404:'Not found.',429:'Too many requests. Try again in a moment.'};
  return {status:error.status,message:messages[error.status]??'The service is not available. Try again.',...(error.status===429?{retryAfter:error.retryAfterSeconds??1}:{})};
 }
 const status=(error as {statusCode?:unknown}|null)?.statusCode;
 if(status===413)return {status:413,message:'The request is larger than 32 MB.'};
 if(typeof status==='number'&&status>=400&&status<500)return {status:400,message:'The request body is not valid JSON.'};
 return null;
}

const anthropicType=(status:number):string=>({400:'invalid_request_error',401:'authentication_error',403:'permission_error',404:'not_found_error',413:'request_too_large',429:'rate_limit_error'} as Record<number,string>)[status]??'api_error';
const openaiType=(status:number):string=>status===401?'authentication_error':status===403?'permission_error':status===429?'rate_limit_error':status<500?'invalid_request_error':'server_error';
export function nativeError(agent:CodingAgentId,failure:Failure,requestId:string):Record<string,unknown>{
 return agent==='claude-code'?{type:'error',error:{type:anthropicType(failure.status),message:failure.message},request_id:requestId}
  :{error:{type:openaiType(failure.status),code:/context|too long|maximum.*tokens/i.test(failure.message)&&failure.status===400?'context_length_exceeded':null,message:failure.message,param:null}};
}
/** Error after response started: protocol failure event. */
function nativeErrorEvent(agent:CodingAgentId,failure:Failure,requestId:string):[string,Record<string,unknown>]{
 const body=nativeError(agent,failure,requestId);
 if(agent==='claude-code')return ['error',body];
 const {code,message}=body.error as {code:string|null;message:string};
 return ['response.failed',{type:'response.failed',response:{id:requestId,object:'response',status:'failed',error:{code:code??(failure.status===429?'rate_limit_exceeded':'server_error'),message},output:[]}}];
}

const internal:Failure={status:503,message:'The service is not available. Try again.'};

/** Writes the stream at the customer's pace; client who does not read for long is turned off without keeping the entire answer in memory. */
class Stream{
 readonly #raw:ServerResponse;readonly #reply:FastifyReply;readonly #agent:CodingAgentId;readonly #abort:()=>void;
 #timer:NodeJS.Timeout|undefined;
 failed=false;
 constructor(reply:FastifyReply,agent:CodingAgentId,abort:()=>void){this.#raw=reply.raw;this.#reply=reply;this.#agent=agent;this.#abort=abort;}
 get open():boolean{return this.#raw.headersSent;}
 /** The first sign of life opens the stream: until then a refusal still comes out with the right status. */
 arm():void{this.#timer=setInterval(()=>{this.#write(this.#agent==='claude-code'?'event: ping\ndata: {"type":"ping"}\n\n':': keep-alive\n\n');},heartbeatMs);this.#timer.unref();}
 event(type:string,data:unknown):void{if(type==='error'||type==='response.failed')this.failed=true;this.#write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);}
 close():void{if(this.#timer)clearInterval(this.#timer);if(this.open&&!this.#raw.writableEnded)this.#raw.end();}
 stop():void{if(this.#timer)clearInterval(this.#timer);}
 #write(text:string):void{
  if(this.#raw.destroyed||this.#raw.writableEnded)return;
  if(!this.open){
   this.#reply.hijack();
   for(const [name,value] of Object.entries(this.#reply.getHeaders()))if(value!==undefined)this.#raw.setHeader(name,value);
   this.#raw.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store','x-accel-buffering':'no',connection:'keep-alive'});
   this.#raw.socket?.setNoDelay(true);this.#raw.socket?.setTimeout(0);
  }
  this.#raw.write(text);
  if(this.#raw.writableLength>32*1024*1024)this.#abort();
 }
}

const codingAgentsModule:ApiModule={name:'coding-agents',register(app,context){
 const service=context.models??(context.security&&context.db?modelRouterWithVault({policy:context.security.policy,db:context.db},context.secrets):undefined);
 const need=()=>{if(!service)throw new Refusal(503,'dependency_unavailable');return service;};
 const auth=(request:FastifyRequest):WithScope=>fn=>withIdentity(context,request,sessionRequirement,({session,identity})=>fn({session,identity}));
 // Workspace that only accepts AI Gateway: the Serving policy, before it, does not apply (the same Playground rule).
 const legacy=async(request:FastifyRequest)=>!(await auth(request)(({session,identity})=>workspaceOption(session,identity.principal.workspaceId,'enforceUnityGateway')));
 app.get('/v1/ai-gateway/coding-agents',{onRequest:authenticate(context)},async request=>{
  try{return await need().codingAgents(auth(request),{requestId:request.id},await legacy(request));}
  catch(error){throw error instanceof RouteRefusal?refusalOf(error):error;}
 });
 const route=(path:string,agent:CodingAgentId)=>app.post(path,{
  onRequest:authenticate(context),bodyLimit,
  errorHandler(error,request,reply){
   const failure=failureOf(error);
   // Unexpected failure follows for the API handle, which records it.
   if(failure===null)throw error;
   if(failure.retryAfter!==undefined)reply.header('retry-after',String(Math.min(3600,Math.max(1,Math.ceil(failure.retryAfter)))));
   reply.header('cache-control','no-store').code(failure.status).type('application/json').send(nativeError(agent,failure,request.id));
  },
 },async(request,reply)=>{
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const closed=()=>{if(!reply.raw.writableFinished)cancel();};
  request.raw.once('aborted',cancel);reply.raw.once('close',closed);
  const stream=new Stream(reply,agent,cancel);
  let answer:Record<string,unknown>|undefined;
  try{
   if((request.body as {stream?:unknown}|null)?.stream===true)stream.arm();
   await need().codingAgentCall(auth(request),agent,request.body,cleanBeta(request.headers['anthropic-beta']),{requestId:request.id},{
    signal:controller.signal,onEvent:(type,data)=>stream.event(type,data),onBody:body=>{answer=body;},
   },await legacy(request));
  }catch(error){
   stream.stop();
   if(!stream.open){if(controller.signal.aborted){reply.hijack();reply.raw.destroy();return;}throw error;}
   // The provider already sent his error event: a second would confuse the program.
   if(!controller.signal.aborted&&!stream.failed){const failure=failureOf(error);if(failure===null)request.log?.error?.({requestId:request.id},'coding-agent stream failed');stream.event(...nativeErrorEvent(agent,failure??internal,request.id));}
  }finally{request.raw.off('aborted',cancel);reply.raw.off('close',closed);stream.close();}
  if(stream.open)return;
  return reply.header('cache-control','no-store').send(answer);
 });
 route('/v1/ai-gateway/anthropic/v1/messages','claude-code');
 route('/v1/ai-gateway/codex/v1/responses','codex');
}};
export default codingAgentsModule;
