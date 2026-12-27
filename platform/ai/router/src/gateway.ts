// AI Gateway is a projection of the router's record and ledger, never a second
// catalog. Metrics do not read messages and respect ACL of each receipt.
import {createHash} from 'node:crypto';
import {Denied,assertIdempotencyKey,hidden,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {Refusal,isValid,digest} from '@datacube/contracts-ts';
import type {GatewayRegistry,GatewayModelRequest,GatewayModelCreated,GatewayModelDetail,GatewayUsage,GatewayActivity,GatewayInvocationPage,GatewayInvocationSummary,ResourceRef,Model,RoutingPolicy,ModelInvocation} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {decideAndAudit} from '@datacube/policy';
import * as registry from './registry.ts';
import type {RegistryRuntime,RegistryContext} from './registry.ts';
import {sameRef} from './refs.ts';
import {usd} from './money.ts';
import {RouteRefusal} from './errors.ts';
import {loadState} from './state.ts';
import {livePolicyIds} from './store.ts';
import {ordered} from './rules.ts';

const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const conflict=()=>new Refusal(409,'revision_conflict');
// The ledger guard cost per token with up to18 houses; money() is for PRICE/1M (12
// houses). Convert without float and without reducing the receipt accuracy.
const costUnits=(value:string)=>{if(!/^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/.test(value)||value.length>128)throw new RouteRefusal('invalid_money');const [whole,fraction='']=value.split('.');return BigInt(whole!)*10n**18n+BigInt(fraction.padEnd(18,'0'));};
export const gatewayPolicy=(id:string)=>/^gateway\.[A-Za-z0-9][A-Za-z0-9_.:-]{0,109}$/.test(id);
// Model Service Permissions (DAT-248, AIM-09): The policy feature is the model (kind 'model'); the owner is the one who recorded the first version.
export async function modelPermissionTarget(s:TenantSession,ws:string,id:string){
 if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id))return null;
 const row=(await s.query<{version:number;created_by:string;deleted:boolean}>("SELECT version,deleted,(SELECT f.created_by FROM tess.models f WHERE f.tenant_id=m.tenant_id AND f.workspace_id=m.workspace_id AND f.model_id=m.model_id ORDER BY f.version LIMIT 1) AS created_by FROM tess.models m WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.model_id=$3 ORDER BY m.version DESC LIMIT 1",[s.tenantId,ws,id])).rows[0];
 return row&&!row.deleted?{ownerSubjectId:row.created_by,ownerKind:'human' as const,resourceKind:'model',revision:'v'+row.version,columns:[] as string[]}:null;
}
const periods={'24h':{span:86400_000,bucket:3600},'7d':{span:7*86400_000,bucket:21600},'30d':{span:30*86400_000,bucket:86400}} as const;
// Latency of the call = that of the attempt that responded (the last); without recorded attempt there is no measured latency.
const latencyOf=(attempts:Array<{latencyMillis?:number}>|null)=>{const last=attempts?.length?attempts[attempts.length-1]!.latencyMillis:undefined;return typeof last==='number'?last:null;};
const ROW_CAP=1000;
export function createGatewayPort(runtime:RegistryRuntime,offline:()=>boolean){
 // Batch readings of invocations (Metrics, Lineage, Traces): the `model-invocation` rule is by role (read = own, read-any = all), then
 // decides once and filters in SQL by the author — without a decision audited by line and without LIMIT hiding its own calls.
 async function invocationScope(session:TenantSession,identity:ResolvedIdentity,context:RegistryContext):Promise<{own:boolean;requester:string|null}>{
  if(await permit(session,identity,'model-invocation','gateway-list','read-any',context))return {own:true,requester:null};
  return {own:await permit(session,identity,'model-invocation','gateway-list','read',context),requester:identity.principal.subjectId};
 }
 async function permit(session:TenantSession,identity:ResolvedIdentity,kind:string,id:string,operation:string,context:RegistryContext){
  const p=identity.principal;
  return (await decideAndAudit(session,identity,{resource:{tenantId:session.tenantId,workspaceId:p.workspaceId,kind,id,version:'current'},operation,purpose:p.purpose},context,{...runtime.policy,now:runtime.now})).decision.allow;
 }
 const policyIds=(session:TenantSession,workspace:string)=>livePolicyIds(session,workspace,1001);
 async function readablePolicies(session:TenantSession,identity:ResolvedIdentity,context:RegistryContext){
  const ids=await policyIds(session,identity.principal.workspaceId);if(ids.length>1000)throw new Refusal(429,'quota_exceeded');
  const out:RoutingPolicy[]=[];for(const id of ids){const value=await registry.getRoutingPolicy(runtime,session,identity,id,context);if(!(value instanceof Denied))out.push(value);}return out;
 }
 return {
  async gatewayRegistry(session:TenantSession,identity:ResolvedIdentity,query:unknown,context:RegistryContext):Promise<GatewayRegistry>{
   if(typeof query!=='string'||query.length>256)throw invalid('query');
   const ws=identity.principal.workspaceId,pattern='%'+query.replace(/[\\%_]/g,'\\$&')+'%';
   const modelIds=(await session.query<{id:string}>("SELECT DISTINCT m.model_id AS id FROM tess.models m WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND (m.model_id ILIKE $3 OR m.provider_model_id ILIKE $3) AND NOT EXISTS(SELECT FROM tess.models x WHERE x.tenant_id=m.tenant_id AND x.workspace_id=m.workspace_id AND x.model_id=m.model_id AND x.deleted) ORDER BY m.model_id LIMIT 1001",[session.tenantId,ws,pattern])).rows;
   const providerIds=(await session.query<{id:string}>("SELECT DISTINCT provider_id AS id FROM tess.providers WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id ILIKE $3 ORDER BY provider_id LIMIT 1001",[session.tenantId,ws,pattern])).rows;
   if(modelIds.length>1000||providerIds.length>1000)throw new Refusal(429,'quota_exceeded');
   const models:GatewayRegistry['models']=[],providers:GatewayRegistry['providers']=[];
   for(const row of modelIds){const value=await registry.getModel(runtime,session,identity,row.id,context);if(!(value instanceof Denied))models.push(value);}
   for(const row of providerIds){const value=await registry.getProvider(runtime,session,identity,row.id,context);if(!(value instanceof Denied))providers.push(value);}
   const policies=await readablePolicies(session,identity,context),sources:GatewayRegistry['sources']=[];
   for(const policy of policies){try{const state=await loadState({policy:{...runtime.policy,now:runtime.now},offline},session,identity,policy.ref.id);for(const model of ordered(state,{mode:'ask',classification:'internal',inputTokens:32,outputTokens:1,hasContext:false},[],new Set(Object.keys(runtime.transports) as Array<'local'|'hosted'>))){if(models.some(m=>sameRef(m.ref,model.ref))&&(['explain','act'] as const).every(mode=>ordered(state,{mode,classification:'internal',inputTokens:32,outputTokens:1,hasContext:false},[],new Set(Object.keys(runtime.transports) as Array<'local'|'hosted'>)).some(candidate=>sameRef(candidate.ref,model.ref))))sources.push({id:model.ref.id,name:model.providerModelId,model:model.ref,policy:policy.ref.id,contextTokens:model.contextTokens,parameters:['temperature','topP'],maxOutputTokens:Math.min(25000,Math.max(1,model.contextTokens-32))});}}catch(error){if(!(error instanceof RouteRefusal))throw error;}}
   if(sources.length>1000)throw new Refusal(429,'quota_exceeded');
   return {models,providers,policies,sources,canCreateProvider:await permit(session,identity,'provider','new','create',context),canCreateModel:await permit(session,identity,'model','new','create',context)&&await permit(session,identity,'routing-policy','new','create',context)};
  },
  async gatewayModel(session:TenantSession,identity:ResolvedIdentity,id:string,context:RegistryContext):Promise<GatewayModelDetail|Denied>{
   const model=await registry.getModel(runtime,session,identity,id,context);if(model instanceof Denied)return model;
   const through=runtime.now(),since=new Date(through.getTime()-7*86400_000);
   const scope=await invocationScope(session,identity,context);const rows=!scope.own?[]:(await session.query<{invocation_id:string;requester_id:string;usage:ModelInvocation['usage']}>("SELECT invocation_id,requester_id,usage FROM tess.invocations WHERE tenant_id=$1 AND workspace_id=$2 AND model->>'id'=$3 AND created_at>=$4 AND created_at<=$5 AND ($6::text IS NULL OR requester_id=$6) ORDER BY created_at DESC,invocation_id LIMIT 1001",[session.tenantId,identity.principal.workspaceId,id,since,through,scope.requester])).rows;
   let calls=0,inputTokens=0,outputTokens=0,cost=0n,unmeasured=0;
   for(const row of rows.slice(0,1000)){
    calls++;inputTokens+=row.usage.inputTokens??0;outputTokens+=row.usage.outputTokens??0;
    if(row.usage.inputTokens===null||row.usage.outputTokens===null||row.usage.costUsd===null)unmeasured++;
    if(row.usage.costUsd!==null)cost+=costUnits(row.usage.costUsd);
   }
   // The clipping is announced SEMPRE; it does not expose if hidden lines have exceeded the limit.
   const usage:GatewayUsage={since:since.toISOString(),through:through.toISOString(),calls,inputTokens:unmeasured?null:inputTokens,outputTokens:unmeasured?null:outputTokens,costUsd:unmeasured?null:usd(cost),unmeasuredCalls:unmeasured,partial:true};
   return {model,policies:(await readablePolicies(session,identity,context)).filter(p=>p.allowedModels.some(m=>sameRef(m,model.ref))),usage};
  },
  async gatewayActivity(session:TenantSession,identity:ResolvedIdentity,id:string,periodName:unknown,context:RegistryContext):Promise<GatewayActivity|Denied>{
   if(typeof periodName!=='string'||!Object.hasOwn(periods,periodName))throw invalid('period');
   const model=await registry.getModel(runtime,session,identity,id,context);if(model instanceof Denied)return model;
   const period=periods[periodName as keyof typeof periods],through=runtime.now(),since=new Date(through.getTime()-period.span),bucketMs=period.bucket*1000;
   const scope=await invocationScope(session,identity,context);const rows=!scope.own?[]:(await session.query<{invocation_id:string;requester_id:string;usage:ModelInvocation['usage'];state:string;attempts:Array<{latencyMillis?:number}>;agent:ResourceRef;created_at:Date}>("SELECT invocation_id,requester_id,usage,state,attempts,agent,created_at FROM tess.invocations WHERE tenant_id=$1 AND workspace_id=$2 AND model->>'id'=$3 AND created_at>=$4 AND created_at<=$5 AND ($7::text IS NULL OR requester_id=$7) ORDER BY created_at DESC,invocation_id DESC LIMIT $6",[session.tenantId,identity.principal.workspaceId,id,since,through,ROW_CAP+1,scope.requester])).rows;
   const partial=rows.length>ROW_CAP;
   const buckets=new Map<number,{calls:number;errors:number;input:number;output:number;latencies:number[]}>();
   for(let t=Math.floor(since.getTime()/bucketMs)*bucketMs;t<=through.getTime();t+=bucketMs)buckets.set(t,{calls:0,errors:0,input:0,output:0,latencies:[]});
   const callers=new Map<string,{agent:ResourceRef;calls:number;last:number}>();
   let calls=0,errors=0,inputTokens=0,outputTokens=0,cost=0n,unmeasured=0;
   for(const row of rows.slice(0,ROW_CAP)){
    calls++;inputTokens+=row.usage.inputTokens??0;outputTokens+=row.usage.outputTokens??0;
    if(row.usage.inputTokens===null||row.usage.outputTokens===null||row.usage.costUsd===null)unmeasured++;
    if(row.usage.costUsd!==null)cost+=costUnits(row.usage.costUsd);
    const failed=row.state==='failed';if(failed)errors++;
    const b=buckets.get(Math.floor(row.created_at.getTime()/bucketMs)*bucketMs);
    if(b){b.calls++;if(failed)b.errors++;b.input+=row.usage.inputTokens??0;b.output+=row.usage.outputTokens??0;const l=latencyOf(row.attempts);if(l!==null)b.latencies.push(l);}
    const key=row.agent.kind+':'+row.agent.id,known=callers.get(key);
    if(known){known.calls++;known.last=Math.max(known.last,row.created_at.getTime());}else callers.set(key,{agent:row.agent,calls:1,last:row.created_at.getTime()});
   }
   const points=[...buckets].sort((a,b)=>a[0]-b[0]).map(([t,b])=>{const sorted=[...b.latencies].sort((x,y)=>x-y);return {start:new Date(t).toISOString(),calls:b.calls,errors:b.errors,inputTokens:b.input,outputTokens:b.output,latencyMillisAvg:sorted.length?Math.round(sorted.reduce((x,y)=>x+y,0)/sorted.length):null,latencyMillisP95:sorted.length?sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*0.95)-1)]!:null};});
   return {period:periodName as GatewayActivity['period'],since:since.toISOString(),through:through.toISOString(),bucketSeconds:period.bucket,points,calls,errors,inputTokens:unmeasured?null:inputTokens,outputTokens:unmeasured?null:outputTokens,costUsd:unmeasured?null:usd(cost),unmeasuredCalls:unmeasured,callers:[...callers.values()].sort((a,b)=>b.calls-a.calls||b.last-a.last).slice(0,50).map(c=>({agent:c.agent,calls:c.calls,lastCalledAt:new Date(c.last).toISOString()})),partial};
  },
  async gatewayInvocations(session:TenantSession,identity:ResolvedIdentity,query:{model?:unknown;agent?:unknown;state?:unknown;limit?:unknown},context:RegistryContext):Promise<GatewayInvocationPage>{
   const idPattern=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/,states=['accepted','running','succeeded','failed','canceled'];
   if(query.model!==undefined&&(typeof query.model!=='string'||!idPattern.test(query.model)))throw invalid('model');
   if(query.agent!==undefined&&(typeof query.agent!=='string'||!idPattern.test(query.agent)))throw invalid('agent');
   if(query.state!==undefined&&(typeof query.state!=='string'||!states.includes(query.state)))throw invalid('state');
   const limit=query.limit===undefined?50:Number(query.limit);if(!Number.isInteger(limit)||limit<1||limit>100)throw invalid('limit');
   const scope=await invocationScope(session,identity,context);const rows=!scope.own?[]:(await session.query<{invocation_id:string;requester_id:string;usage:ModelInvocation['usage'];state:string;attempts:Array<{latencyMillis?:number}>;agent:ResourceRef;model:ResourceRef;mode:'ask'|'explain'|'act';created_at:Date}>("SELECT invocation_id,requester_id,usage,state,attempts,agent,model,mode,created_at FROM tess.invocations WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::text IS NULL OR model->>'id'=$3) AND ($4::text IS NULL OR agent->>'id'=$4) AND ($5::text IS NULL OR state=$5) AND created_at>=current_timestamp-interval '30 days' AND ($7::text IS NULL OR requester_id=$7) ORDER BY created_at DESC,invocation_id DESC LIMIT $6",[session.tenantId,identity.principal.workspaceId,query.model??null,query.agent??null,query.state??null,ROW_CAP+1,scope.requester])).rows;
   const items:GatewayInvocationSummary[]=[];
   for(const row of rows.slice(0,ROW_CAP)){
    if(items.length>=limit)break;
    items.push({id:row.invocation_id,createdAt:row.created_at.toISOString(),model:row.model,agent:row.agent,requestedBy:row.requester_id,mode:row.mode,state:row.state as GatewayInvocationSummary['state'],attempts:row.attempts.length,latencyMillis:latencyOf(row.attempts),inputTokens:row.usage.inputTokens,outputTokens:row.usage.outputTokens,costUsd:row.usage.costUsd});
   }
   return {items,partial:rows.length>ROW_CAP};
  },
  gatewayDeleteModel:(session:TenantSession,identity:ResolvedIdentity,id:string,expectedVersion:number,key:string,context:RegistryContext)=>registry.deleteModel(runtime,session,identity,id,expectedVersion,assertIdempotencyKey(key),context),
  async gatewayCreateModel(session:TenantSession,identity:ResolvedIdentity,body:unknown,key:string,context:RegistryContext):Promise<GatewayModelCreated|Denied>{
   assertIdempotencyKey(key);if(!isValid('GatewayModelRequest',body))throw invalid();
   const input=body as GatewayModelRequest,p=identity.principal;
   for(const [ref,kind] of [[input.sourceModel,'model'],[input.sourcePolicy,'routing-policy']] as const)if(ref.kind!==kind||ref.tenantId!==session.tenantId||ref.workspaceId!==p.workspaceId)return hidden();
   // The same lock of the publication of ACL linearizes repeal and composite creation.
   await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${p.workspaceId}`]);
   const source=await registry.getModel(runtime,session,identity,input.sourceModel.id,context);if(source instanceof Denied)return source;
   const policy=await registry.getRoutingPolicy(runtime,session,identity,input.sourcePolicy.id,context);if(policy instanceof Denied)return policy;
   if(!sameRef(source.ref,input.sourceModel)||!sameRef(policy.ref,input.sourcePolicy))throw conflict();
   if(!policy.allowedModels.some(m=>sameRef(m,source.ref)))throw invalid('sourcePolicy');
   const state=await loadState({policy:{...runtime.policy,now:runtime.now},offline},session,identity,policy.ref.id);
   for(const mode of ['ask','explain','act'] as const)if(!ordered(state,{mode,classification:'internal',inputTokens:32,outputTokens:1,hasContext:false},[],new Set(Object.keys(runtime.transports) as Array<'local'|'hosted'>)).some(model=>sameRef(model.ref,source.ref)))return new Denied(403,'forbidden');
   const policyId='gateway.'+input.id;
   if(!await permit(session,identity,'model',input.id,'create',context)||!await permit(session,identity,'routing-policy',policyId,'create',context))return new Denied(403,'forbidden');
   const fingerprint=digest({workspaceId:p.workspaceId,request:input});
   const started=await beginIdempotent<GatewayModelCreated>(session,p.subjectId,'gateway.model.create',key,fingerprint);if(started.replay)return started.replay;
   const suffix=createHash('sha256').update(key).digest('hex');
   const {ref:_,createdBy:_by,createdByName:_name,...definition}=source;
   const model=await registry.createModel(runtime,session,identity,{id:input.id,...definition},'gateway-model-'+suffix,context);if(model instanceof Denied)throw model.refusal;
   const created=await registry.createRoutingPolicy(runtime,session,identity,{id:policyId,mode:'fixed',allowedModels:[model.ref],regions:policy.regions,retention:policy.retention,externalContextAllowed:policy.externalContextAllowed,budgetUsd:policy.budgetUsd,rules:{pinnedByMode:{ask:model.ref.id,explain:model.ref.id,act:model.ref.id}}},'gateway-policy-'+suffix,context);
   if(created instanceof Denied)throw created.refusal; // Undo the model together, never half service
   const result={model,policy:created};await finishIdempotent(session,p.subjectId,'gateway.model.create',key,fingerprint,result);return result;
  }
 };
}
