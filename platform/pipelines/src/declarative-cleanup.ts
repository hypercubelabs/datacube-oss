import { record } from '@datacube/audit';
import { Refusal } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { readUpdate } from './declarative.ts';
import type { TenantSession } from '@datacube/db';
import { currentPolicyVersion } from '@datacube/policy';
import { executionIdentity, systemPrincipal } from '@datacube/runs';
import { loadPipeline, loadUpdate, saveUpdate, event } from './declarative-store.ts';
import type { Runtime, Context } from './runtime.ts';

/** Internal door linked to the captured initiator. Never admits new materialization. */
export async function cleanupDeclarative(rt: Runtime, s: TenantSession, ws: string, id: string, caller: Pick<Principal,'subjectId'|'subjectKind'>, c: Context, failure?: string, message?: string): Promise<boolean|null> {
  const initial = await loadUpdate(s,ws,id);
  if (!initial) return null;
  await loadPipeline(s,ws,initial.pipeline_id,true);
  const u = await loadUpdate(s,ws,id,true);
  const initiator = u?.initiator ?? u?.principal;
  if (!u || !initiator || initiator.subjectId!==caller.subjectId || initiator.subjectKind!==caller.subjectKind) return null;
  if (['completed','failed','canceled'].includes(u.state)) return false;
  if(u.state!=='stopping')event(u,rt.now(),'stopping');
  u.state='stopping';
  if(!u.failure_code&&failure){u.failure_code=failure;u.failure_message=message??null;}
  const executor=await executionIdentity(s,{...u.principal,sessionExpiresAt:new Date(rt.now().getTime()+60000).toISOString()},{refreshPrincipal:true});
  const terminal=new Set(['succeeded','failed','canceled','expired']);
  let pending=false;
  for(const node of u.nodes){
    if(!node.runId){node.state='canceled';continue;}
    let state:string|null=null;
    if(!executor)state=await rt.runs.cancelRevoked(s,ws,node.runId,u.principal,c);
    else{
      const found=await rt.runs.getRun(s,executor,node.runId,c);
      if(found.ok){
        state=found.value.state;
        if(!terminal.has(state)&&!['committing','cancel_requested'].includes(state)){
          const stopped=await rt.runs.cancel(s,executor,node.runId,{reason:'user',expectedRevision:found.value.revision},{...c,key:`dp-clean-${id}-${node.runId}`,ifMatch:found.value.revision});
          state=stopped.ok?stopped.value.run.state:null;
        }
      }
    }
    if(!state||!terminal.has(state))pending=true;
    else node.state=state==='succeeded'?'completed':state==='canceled'?'canceled':'failed';
  }
  if(!pending){u.state=u.failure_code?'failed':'canceled';u.finished_at=rt.now();event(u,rt.now(),u.state);}
  await saveUpdate(s,ws,u);
  await record(s,{principal:systemPrincipal(s.tenantId,ws,'declarative-cleanup',rt.now()),operation:'declarative.cleanup',resource:{kind:'pipeline',id:u.pipeline_id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,rt.policy.versionKey),requestId:c.requestId,payload:{updateId:id,pending}});
  return pending;
}

/** Design only the timeout cause, without exposing the private pipeline owner runs. */
export async function declarativeTimedOut(rt:Runtime,s:TenantSession,i:ResolvedIdentity,pipelineId:string,id:string,c:Context):Promise<boolean>{
  const u=await readUpdate(rt,s,i,pipelineId,id,c);
  const executor=await executionIdentity(s,{...u.principal,sessionExpiresAt:new Date(rt.now().getTime()+60000).toISOString()},{refreshPrincipal:true});
  if(!executor)throw new Refusal(404,'not_found');
  for(const node of u.nodes){
    if(!node.runId)continue;
    const result=await rt.runs.timedOut(s,executor,node.runId,c);
    if(!result.ok)throw result.refusal;
    if(result.value)return true;
  }
  return false;
}
