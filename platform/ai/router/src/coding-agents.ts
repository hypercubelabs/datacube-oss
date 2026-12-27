// AI Gateway for programming programs (AIM-06, DAT-285): Claude Code for Messages API and Codex for API Responses. The program speaks to
// Datacube in its protocol; here the request is checked, loses what cannot go to the provider and follows by the same engine of other calls
// (person permission, limits, guardrails, safe, receipt and audit). Nothing is translated: Anthropic model meets Claude Code, Cloud
// model with API Responses meets Codex and Tess meets both.
import {createHmac} from 'node:crypto';
import {uid} from '@datacube/contracts-ts';
import type {CodingAgents,ResourceRef} from '@datacube/contracts-ts';
import {Denied} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import {RouteRefusal} from './errors.ts';
import {allowedModel} from './playground.ts';
import {getModel,getRoutingPolicy} from './registry.ts';
import type {RegistryRuntime} from './registry.ts';
import {hostOf,ordered} from './rules.ts';
import {loadState} from './state.ts';
import {livePolicyIds} from './store.ts';
import {gatewayPolicy} from './gateway.ts';
import type {InvokeExecution} from './engine.ts';
import type {InvokeInput,RouterContext,WithScope} from './service.ts';
import type {AgentProtocol,ChatMessage} from './transport.ts';

export type CodingAgentId='claude-code'|'codex';
export const codingAgents:Record<CodingAgentId,AgentProtocol>={'claude-code':'anthropic-messages',codex:'openai-responses'};

type Json=Record<string,unknown>;
const isRecord=(value:unknown):value is Json=>typeof value==='object'&&value!==null&&!Array.isArray(value);

/** Request that the program sent and AI Gateway does not accept. The message is fixed (never repeats content) and returns in the program format. */
export class AgentRequestError extends Error{
 constructor(message:string){super(message);this.name='AgentRequestError';}
}

// Fields that don't follow. The rest passes: programs gain new fields every version and a cut field breaks the function that uses it.
// Those who identify the person or machine, those who change price, region or model without going through politics, and those who make the provider
// reach other services, are left out.
const dropped:Record<AgentProtocol,readonly string[]>={
 'anthropic-messages':['metadata','mcp_servers','container','fallbacks','speed','service_tier','inference_geo','user_profile_id'],
 'openai-responses':['metadata','client_metadata','user','safety_identifier','service_tier','background'],
};
// Status saved in provider: AI Gateway does not check who it is, so does not accept.
const stateful:Record<AgentProtocol,readonly string[]>={
 'anthropic-messages':['thread'],
 'openai-responses':['previous_response_id','conversation','prompt'],
};
/** Messages API tools that the program itself runs; the others with `type` run on the provider. */
const clientTool=/^(?:custom|bash_|text_editor_|computer_|memory_|tool_search_tool_)/;
const codexTools=new Set(['function','custom','local_shell','shell','apply_patch','namespace','tool_search']);

/** Resource names only; `oauth-*` is from claude.ai login, which is not valid with the provider key. */
export function cleanBeta(header:string|string[]|undefined):string|undefined{
 const names=(Array.isArray(header)?header.join(','):header??'').split(',').map(name=>name.trim()).filter(name=>/^[A-Za-z0-9._-]{1,128}$/.test(name)&&!name.startsWith('oauth-'));
 return names.length?[...new Set(names)].slice(0,64).join(','):undefined;
}

// Identifiers, encrypted and binary data are not text for guardrail. Reason block is signed: messing with it invalidates the request.
const skipKeys=new Set(['id','type','role','name','status','phase','namespace','tool_use_id','call_id','signature','encrypted_content','media_type','cache_control','file_id','detail']);
const skipTypes=new Set(['thinking','redacted_thinking','reasoning','compaction']);
const dataUrl=/^data:[^,]{0,256};base64,/;
interface Slot{holder:Json|unknown[];key:string|number;role:ChatMessage['role']}

/** All the text of the request, with the place it came from. */
function slotsOf(body:Json,protocol:AgentProtocol):{slots:Slot[];media:number;mediaChars:number}{
 const slots:Slot[]=[];let media=0,mediaChars=0;
 const walk=(holder:Json|unknown[],key:string|number,role:ChatMessage['role'],depth:number):void=>{
  if(depth>64)throw new AgentRequestError('The request is nested too deeply.');
  const value=(holder as Json)[key as string];
  if(typeof value==='string'){
   if(value==='')return;
   if(dataUrl.test(value)){media++;mediaChars+=value.length;return;}
   slots.push({holder,key,role});return;
  }
  if(Array.isArray(value)){for(let i=0;i<value.length;i++)walk(value,i,role,depth+1);return;}
  if(!isRecord(value))return;
  if(typeof value.type==='string'&&skipTypes.has(value.type))return;
  if(value.type==='base64'&&typeof value.data==='string'){media++;mediaChars+=value.data.length;return;}
  for(const name of Object.keys(value))if(!skipKeys.has(name))walk(value,name,role,depth+1);
 };
 const describe=(tools:unknown):void=>{
  if(!Array.isArray(tools))return;
  for(const tool of tools)if(isRecord(tool)){if(typeof tool.description==='string')walk(tool,'description','system',0);describe(tool.tools);}
 };
 const [system,turns]=protocol==='anthropic-messages'?['system','messages'] as const:['instructions','input'] as const;
 if(body[system]!==undefined)walk(body,system,'system',0);
 describe(body.tools);
 const list=body[turns];
 if(Array.isArray(list))for(let i=0;i<list.length;i++){const role=isRecord(list[i])?(list[i] as Json).role:undefined;walk(list,i,role==='assistant'?'assistant':role==='system'||role==='developer'?'system':'user',0);}
 else walk(body,turns,'user',0);
 return {slots,media,mediaChars};
}

export interface AgentRequest{
 model:string;stream:boolean;
 body:Json;
 /** Text view for the guardrails, in the order of places. */
 messages:ChatMessage[];
 /** Estimate: one token every 4 bytes, and a fixed value per image or file. The right account is the provider's. */
 inputTokens:number;
 /** The most the program asked for; null when it didn't. */
 outputTokens:number|null;
 render(messages:readonly ChatMessage[]):Json;
}

/** Checks and clears the program request. Launch AgentRequestError. The body received is not reused by callers. */
export function prepareAgentRequest(protocol:AgentProtocol,input:unknown):AgentRequest{
 if(!isRecord(input))throw new AgentRequestError('The request body must be a JSON object.');
 const body:Json={...input};
 if(typeof body.model!=='string'||body.model.length<1||body.model.length>256)throw new AgentRequestError('model is required.');
 const model=body.model;
 if(body.stream!==undefined&&typeof body.stream!=='boolean')throw new AgentRequestError('stream must be true or false.');
 const stream=body.stream===true;
 for(const name of stateful[protocol])if(body[name]!==undefined&&body[name]!==null)throw new AgentRequestError(`${name} is not supported by the AI Gateway. Send the whole conversation in each request.`);
 for(const name of dropped[protocol])delete body[name];
 delete body.model;delete body.stream;
 if(body.tools!==undefined&&!Array.isArray(body.tools))throw new AgentRequestError('tools must be a list.');
 let requested:unknown;
 if(protocol==='anthropic-messages'){
  if(!Array.isArray(body.messages)||body.messages.length<1)throw new AgentRequestError('messages is required.');
  requested=body.max_tokens;
  if(requested===undefined)throw new AgentRequestError('max_tokens is required.');
  for(const tool of (body.tools as unknown[]|undefined)??[])if(!isRecord(tool)||(tool.type!==undefined&&(typeof tool.type!=='string'||!clientTool.test(tool.type))))
   throw new AgentRequestError('Tools that run on the model provider, such as web search, are not available through the AI Gateway.');
 }else{
  if(!(typeof body.input==='string'&&body.input!=='')&&!(Array.isArray(body.input)&&body.input.length>0))throw new AgentRequestError('input is required.');
  requested=body.max_output_tokens??undefined;
  body.store=false;
  // Codex offers search on the provider's web on every request: the tool comes out and the rest of the order follows.
  if(Array.isArray(body.tools)){
   body.tools=body.tools.filter(tool=>isRecord(tool)&&typeof tool.type==='string'&&codexTools.has(tool.type)&&!(tool.type==='shell'&&isRecord(tool.environment)&&tool.environment.type!=='local'));
   if(isRecord(body.tool_choice)&&!codexTools.has(String(body.tool_choice.type)))body.tool_choice='auto';
   if((body.tools as unknown[]).length===0){delete body.tools;delete body.tool_choice;}
  }
 }
 if(requested!==undefined&&(!Number.isSafeInteger(requested)||(requested as number)<1||(requested as number)>200_000))throw new AgentRequestError('The maximum number of output tokens must be between 1 and 200000.');
 const {slots,media,mediaChars}=slotsOf(body,protocol);
 if(slots.length===0&&media===0)throw new AgentRequestError('The request has no content.');
 const texts=slots.map(slot=>(slot.holder as Json)[slot.key as string] as string);
 // Request only with image: the text view cannot be empty for the engine.
 const messages:ChatMessage[]=slots.length?slots.map((slot,i)=>({role:slot.role,content:texts[i]!})):[{role:'user',content:'[media]'}];
 return {
  model,stream,body,messages,
  inputTokens:Math.max(1,Math.ceil((Buffer.byteLength(JSON.stringify(body),'utf8')-mediaChars)/4)+media*1600),
  outputTokens:requested===undefined?null:requested as number,
  render(current){
   if(slots.length)for(const [i,slot] of slots.entries())(slot.holder as Json)[slot.key as string]=current[i]!.content;
   return body;
  },
 };
}

export interface AgentHandlers{signal:AbortSignal;onEvent(type:string,data:Json):void;onBody(body:Json):void}

export function createCodingAgentsPort({runtime,offline,invoke}:{runtime:RegistryRuntime;offline:()=>boolean;invoke:(auth:WithScope,input:InvokeInput,context:RouterContext,execution?:InvokeExecution)=>Promise<unknown>}){
 const probe={mode:'ask' as const,classification:'internal' as const,inputTokens:32,outputTokens:1,hasContext:false};
 const protocolsOf=(provider:{kind:'local'|'hosted';endpoint:string}):readonly AgentProtocol[]=>runtime.transports[provider.kind]?.agentProtocols?.(provider.endpoint)??[];
 const policiesFor=(legacy:boolean)=>legacy?['serving','default']:['default'];
 type Found={id:string;name:string;contextTokens:number;policy:string;protocols:readonly AgentProtocol[]};

 /** Models that a person can use now and that speak with some program. `legacy` = Serving policy is worth in this workspace. */
 async function usable(auth:WithScope,context:RouterContext,legacy:boolean):Promise<Found[]>{
  const found=new Map<string,Found>();
  const gateway=await auth(async({session,identity})=>(await livePolicyIds(session,identity.principal.workspaceId,1000,'gateway.')).filter(gatewayPolicy));
  for(const policy of [...gateway,...policiesFor(legacy)]){
   try{
    await auth(async({session,identity})=>{
     if(await getRoutingPolicy(runtime,session,identity,policy,context) instanceof Denied)return;
     const state=await loadState({policy:{...runtime.policy,now:runtime.now},offline},session,identity,policy);
     for(const model of ordered(state,probe,[],new Set(Object.keys(runtime.transports) as Array<'local'|'hosted'>))){
      if(found.has(model.ref.id))continue;
      const provider=state.providers.find(p=>p.ref.id===model.provider.id),protocols=provider?protocolsOf(provider):[];
      if(!protocols.length||await getModel(runtime,session,identity,model.ref.id,context) instanceof Denied)continue;
      found.set(model.ref.id,{id:model.ref.id,name:model.providerModelId,contextTokens:model.contextTokens,policy,protocols});
     }
    });
   }catch(error){if(!(error instanceof RouteRefusal))throw error;}
  }
  return [...found.values()];
 }

 /** The name the program sent: the model's name in AI Gateway or, if none has that name, the model's name in the provider. */
 async function resolve(auth:WithScope,name:string,protocol:AgentProtocol,context:RouterContext,legacy:boolean){
  const attempt=async(id:string,policy:string)=>{
   try{const access=await allowedModel(runtime,offline,probe,auth,{id},policy,context);return protocolsOf(access.provider).includes(protocol)?{...access,policyId:policy}:null;}
   catch(error){if(error instanceof Refusal||error instanceof RouteRefusal)return null;throw error;}
  };
  if(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(name))for(const policy of ['gateway.'+name,...policiesFor(legacy)]){const access=await attempt(name,policy);if(access)return access;}
  const other=(await usable(auth,context,legacy)).find(m=>m.name===name&&m.protocols.includes(protocol));
  return other?attempt(other.id,other.policy):null;
 }

 return {
  /** Models that each program can use with the permission of the person. */
  async codingAgents(auth:WithScope,context:RouterContext,legacy=true):Promise<CodingAgents>{
   const models=await usable(auth,context,legacy);
   return {items:(Object.entries(codingAgents) as Array<[CodingAgentId,AgentProtocol]>).map(([id,protocol])=>({id,models:models.filter(m=>m.protocols.includes(protocol)).slice(0,256).map(m=>({id:m.id,name:m.name,contextTokens:m.contextTokens}))}))};
  },
  /** A call from the program. The answer exits by `handlers`; launches AgentRequestError (request) or RouteRefusal (authorization, limit, provider). */
  async codingAgentCall(auth:WithScope,agent:CodingAgentId,input:unknown,beta:string|undefined,context:RouterContext,handlers:AgentHandlers,legacy=true):Promise<void>{
   const protocol=codingAgents[agent],request=prepareAgentRequest(protocol,input);
   const access=await resolve(auth,request.model,protocol,context,legacy);
   if(!access)throw new AgentRequestError('This model does not exist, you do not have access to it, or it does not work with this program. Choose a model in AI Gateway > Agent Integrations.');
   const {model,policy,providers,policyId}=access,window=model.contextTokens;
   // The maximum request may not fit in the registered window: no space for the question any model would be candidate.
   const outputTokens=Math.min(request.outputTokens??32_000,Math.max(1,Math.floor(window/2)));
   if(request.outputTokens!==null&&outputTokens<request.outputTokens)request.body[protocol==='anthropic-messages'?'max_tokens':'max_output_tokens']=outputTokens;
   const base={tenantId:model.ref.tenantId,workspaceId:model.ref.workspaceId,version:'v1'};
   const hosts=[...new Set(providers.filter(p=>protocolsOf(p).includes(protocol)).map(p=>hostOf(p.endpoint)))].slice(0,1000);
   const digested='sha256:'+createHmac('sha256',runtime.policy.versionKey).update(JSON.stringify(request.messages)).digest('hex');
   await invoke(auth,{
    policy:policyId,model:model.ref as ResourceRef,mode:'ask',classification:'internal',hasContext:false,messages:request.messages,maxOutputTokens:outputTokens,
    // The account is approximate: when she passes the window the provider decides, and the program receives his warning and compacts the conversation.
    nativeRequest:{protocol,inputTokens:Math.min(request.inputTokens,Math.max(1,window-outputTokens))},
    agent:{...base,kind:'coding-agent',id:agent},conversation:{...base,kind:'coding-agent-request',id:uid()},promptTemplate:{...policy.ref},sources:[],memoryIds:[],parameters:{},
    budget:{cpuMillis:1000,memoryBytes:1048576,timeoutSeconds:3600,inputBytes:33_554_432,outputBytes:67_108_864,egressHosts:hosts,maxCalls:3},
   },context,{signal:handlers.signal,promptDigest:digested,raw:{protocol,stream:request.stream,...(beta===undefined?{}:{beta}),render:request.render,onEvent:handlers.onEvent,onBody:handlers.onBody}});
  },
 };
}
