// History only in the browser. PK stable prevents re-entry after key change;
// fingerprint with HMAC prevents guessing short prompts from the database.
import {createHash,createHmac} from 'node:crypto';
import {Denied,assertIdempotencyKey,hidden,unwrap} from '@datacube/catalog';
import {Refusal,isValid} from '@datacube/contracts-ts';
import type {PlaygroundModels,PlaygroundReply,PlaygroundRequest,ResourceRef} from '@datacube/contracts-ts';
import {decideAndAudit} from '@datacube/policy';
import {RouteRefusal} from './errors.ts';
import {loadInvocation,toInvocation} from './ledger.ts';
import {getModel,getRoutingPolicy} from './registry.ts';
import type {RegistryRuntime} from './registry.ts';
import {hostOf,ordered} from './rules.ts';
import {sameRef} from './refs.ts';
import {loadState} from './state.ts';
import {livePolicyIds} from './store.ts';
import type {InvokeInput,RouterContext,WithScope} from './service.ts';
import type {InvokeExecution} from './engine.ts';
import type {Classification,RouteRequest} from './rules.ts';
export type DocumentRequestScope={agent:ResourceRef;classification:Classification};
import {gatewayPolicy} from './gateway.ts';

const policies=['serving','default'];
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'body',reason:'invalid'}]);
/** Can the model be used by this person now by this policy? Returns the current model, provider and policy, or launches the hidden refusal. */
export async function allowedModel(runtime:RegistryRuntime,offline:()=>boolean,route:RouteRequest,auth:WithScope,model:Pick<ResourceRef,'id'>&Partial<ResourceRef>,policy:string,context:RouterContext){
 return auth(async({session,identity})=>{
  if((!policies.includes(policy)&&!gatewayPolicy(policy))||(model.tenantId!==undefined&&model.tenantId!==session.tenantId)||(model.workspaceId!==undefined&&model.workspaceId!==identity.principal.workspaceId))throw hidden().refusal;
  unwrap(await getRoutingPolicy(runtime,session,identity,policy,context));
  const current=unwrap(await getModel(runtime,session,identity,model.id,context));
  if(model.version!==undefined&&!sameRef(model as ResourceRef,current.ref))throw hidden().refusal;
  const state=await loadState({policy:{...runtime.policy,now:runtime.now},offline},session,identity,policy);
  if(!ordered(state,route,[],new Set(Object.keys(runtime.transports) as Array<'local'|'hosted'>)).some(m=>sameRef(m.ref,current.ref)))throw hidden().refusal;
  return {model:current,provider:state.providers.find(p=>sameRef(p.ref,current.provider))!,policy:state.policy,providers:state.providers};
 });
}
export function createPlaygroundPort({runtime,offline,invoke,document}:{document?:DocumentRequestScope;runtime:RegistryRuntime;offline:()=>boolean;invoke:(auth:WithScope,input:InvokeInput,context:RouterContext,execution?:InvokeExecution)=>Promise<unknown>}){
 const stateRuntime={policy:{...runtime.policy,now:runtime.now},offline};
 const idFor=(tenant:string,workspace:string,subject:string,key:string)=>(document?'da-':'pg-')+createHash('sha256').update(JSON.stringify(document?['document-agent-v1',tenant,workspace,subject,[document.agent.kind,document.agent.id,document.agent.version],key]:['playground-v1',tenant,workspace,subject,key])).digest('hex');
 const requestKind=document?'document-agent-request':'playground-request';
 const fingerprint=(body:PlaygroundRequest)=>(document?'da:':'pg:')+createHmac('sha256',runtime.policy.versionKey).update(JSON.stringify(document?{agent:document.agent,classification:document.classification,body}:body)).digest('hex');
 const requestRoute=()=>({mode:'ask' as const,classification:document?.classification??'internal' as const,inputTokens:32,outputTokens:1,hasContext:!!document});
 const allowed=(auth:WithScope,model:ResourceRef,policy:string,context:RouterContext)=>allowedModel(runtime,offline,requestRoute(),auth,model,policy,context);
 async function read(auth:WithScope,key:string,context:RouterContext,expected?:string):Promise<PlaygroundReply|Denied>{
  assertIdempotencyKey(key);
  const found=await auth(async({session,identity})=>{
   const p=identity.principal,id=idFor(session.tenantId,p.workspaceId,p.subjectId,key);
   const row=await loadInvocation(session,p.workspaceId,id);
   if(!row||row.requester_id!==p.subjectId||row.conversation.kind!==requestKind||document&&!sameRef(row.agent,document.agent))return null;
   const {decision}=await decideAndAudit(session,identity,{resource:{tenantId:session.tenantId,workspaceId:p.workspaceId,kind:'model-invocation',id,version:'v1'},operation:'read',purpose:p.purpose},context,stateRuntime.policy);
   return decision.allow?{row,invocation:toInvocation(session.tenantId,p.workspaceId,row)}:null;
  });
  if(!found)return hidden();
  await allowed(auth,found.row.model,found.row.prompt_template.id,context);
  if(expected&&found.row.request_id!==expected)throw new Refusal(409,'idempotency_conflict');
  const stale=['accepted','running'].includes(found.row.state)&&runtime.now().getTime()-new Date(found.row.updated_at).getTime()>120_000;
  return {state:stale?'unknown':found.row.state,invocation:found.invocation};
 }
 return {
  async playgroundModels(auth:WithScope,context:RouterContext,selection?:{model:string;policy?:string}):Promise<PlaygroundModels>{
   const items:PlaygroundModels['items']=[];
   if(selection){
    if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(selection.model))throw invalid();
    const model=await auth(async({session,identity})=>getModel(runtime,session,identity,selection.model,context));
    if(model instanceof Denied)return {items:[]};
    // Lookup for identity before clipping: deep link never changes for another model.
    for(const policy of selection.policy?[selection.policy]:['gateway.'+selection.model,...policies]){
     if(!policies.includes(policy)&&!gatewayPolicy(policy))continue;
     try{await allowed(auth,model.ref,policy,context);items.push({id:model.ref.id,name:model.providerModelId,model:model.ref,policy,parameters:['temperature','topP'],contextTokens:model.contextTokens,maxOutputTokens:Math.min(25000,Math.max(1,model.contextTokens-32))});break;}
     catch(error){if(!(error instanceof Refusal)&&!(error instanceof RouteRefusal))throw error;}
    }
    if(!items.length)return {items:[]};
   }
   const gateway=await auth(async({session,identity})=>(await livePolicyIds(session,identity.principal.workspaceId,1000,'gateway.')).filter(gatewayPolicy));
   for(const policy of [...policies,...gateway]){
    try{
     const choices=await auth(async({session,identity})=>{
      if(await getRoutingPolicy(runtime,session,identity,policy,context) instanceof Denied)return [];
      const state=await loadState(stateRuntime,session,identity,policy);
      const models=ordered(state,requestRoute(),[],new Set(Object.keys(runtime.transports) as Array<'local'|'hosted'>));
      const result:PlaygroundModels['items']=[];
      for(const model of models){if(await getModel(runtime,session,identity,model.ref.id,context) instanceof Denied)continue;
       result.push({id:model.ref.id,name:model.providerModelId,model:model.ref,policy,contextTokens:model.contextTokens,parameters:['temperature','topP'],maxOutputTokens:Math.min(25000,Math.max(1,model.contextTokens-32))});}
      return result;
     });
     for(const item of choices)if(!items.some(m=>sameRef(m.model,item.model)))items.push(item);
    }catch(error){if(!(error instanceof RouteRefusal))throw error;}
   }
   return {items:items.slice(0,256)};
  },
  playgroundRead:read,
  async playgroundSubmit(auth:WithScope,body:unknown,key:string,context:RouterContext,execution:InvokeExecution={}):Promise<PlaygroundReply|Denied>{
   assertIdempotencyKey(key);
   if(!isValid('PlaygroundRequest',body))throw invalid();
   const input=body as PlaygroundRequest;
   if(!input.messages.some(m=>m.role==='user'&&m.content.trim())||Buffer.byteLength(JSON.stringify(input.messages),'utf8')>80_000)throw invalid();
   const fp=fingerprint(input);
   const prior=await read(auth,key,context,fp);if(!(prior instanceof Denied))return prior;
   const choice=await allowed(auth,input.model,input.policy,context);
   const id=await auth(async({session,identity})=>idFor(session.tenantId,identity.principal.workspaceId,identity.principal.subjectId,key));
   const base={tenantId:input.model.tenantId,workspaceId:input.model.workspaceId,version:'v1'};
   try{
    await invoke(auth,{policy:input.policy,model:input.model,mode:'ask',classification:document?.classification??'internal',hasContext:!!document,messages:input.messages,maxOutputTokens:input.maxOutputTokens,
     agent:document?.agent??{...base,kind:'playground',id:'manual'},conversation:{...base,kind:requestKind,id},promptTemplate:{...choice.policy.ref},sources:[],memoryIds:[],
     parameters:Object.fromEntries(Object.entries(input.parameters).map(([k,v])=>[k,{type:'double',value:String(v)}])),
     budget:{cpuMillis:1000,memoryBytes:1048576,timeoutSeconds:60,inputBytes:100_000,outputBytes:1_000_000,egressHosts:[hostOf(choice.provider.endpoint)],maxCalls:1}},
     {...context,requestId:fp},{...execution,invocationId:id,...(document?{promptDigest:'sha256:'+createHmac('sha256',runtime.policy.versionKey).update(JSON.stringify(input.messages)).digest('hex')}:{})});
   }catch(error){
    // PK is in the leadger for admission before bytes.
    if(!(error instanceof RouteRefusal)&&(error as {code?:string}).code!=='23505')throw error;
    const stored=await read(auth,key,context,fp);if(stored instanceof Denied)throw error;
    // The closed motive of AI Guardrails (PII or security) follows the answer; the ledger only keeps the state.
    if(error instanceof RouteRefusal&&(error.code==='guardrail_blocked'||error.code==='guardrail_unavailable')){const reason=error.detail==='pii'||error.detail==='safety'?error.detail:undefined;return {...stored,guardrail:{code:error.code,...(reason?{reason}:{})}};}
    return stored;
   }
   return read(auth,key,context,fp);
  }
 };
}
