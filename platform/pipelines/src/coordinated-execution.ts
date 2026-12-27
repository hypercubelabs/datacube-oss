import { record } from '@datacube/audit';
import type { Principal, ProblemCode } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { accept, refuse, executionIdentity, systemPrincipal } from '@datacube/runs';
import { pipelineAccess } from './runtime.ts';
import type { Runtime, Context } from './runtime.ts';
import { loadExecution, loadVersion, executionColumns } from './store.ts';
import type { ExecutionRow } from './store.ts';

const terminal = new Set(['succeeded','failed','canceled','expired']);

/** The coordinator sees only progress and cause; the runs remain deprived of the executor. */
export async function observeExecution(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,c:Context){
  const row=await loadExecution(s,i.principal.workspaceId,id);
  if(!row)return refuse(404,'not_found');
  const allowed=await pipelineAccess(rt,s,i,row.pipeline_id,'read',c);
  if(!allowed.ok)return allowed;
  const executor=row.run_as?await executionIdentity(s,{...row.run_as,sessionExpiresAt:new Date(rt.now().getTime()+60000).toISOString()},{refreshPrincipal:true}):null;
  if(!executor)return refuse(404,'not_found');
  let ready=true, timedOut=false, failureCode:ProblemCode|null=null;
  for(const link of new Map(row.steps.map(step=>[step.stepId,step])).values()){
    const found=await rt.runs.getRun(s,executor,link.run.id,c);
    if(!found.ok)return found;
    ready &&= terminal.has(found.value.state);
    if(['failed','canceled','expired'].includes(found.value.state))failureCode??=found.value.failure?.code??(found.value.state==='expired'?'lease_expired':'invalid_transition');
    const timeout=await rt.runs.timedOut(s,executor,link.run.id,c);
    if(!timeout.ok)return timeout;
    timedOut ||= timeout.value;
  }
  const version=await loadVersion(s,i.principal.workspaceId,row.pipeline_id,row.version_no);
  if(!version)return refuse(404,'not_found');
  const terminalOnly=ready&&(failureCode!==null||version.definition.steps.every(step=>row.steps.some(link=>link.stepId===step.id)));
  return accept({readyToAdvance:ready,failureCode,timedOut,terminalOnly});
}

/** Internal door, no public route. Only the captured call coordinator can ask
 * for its cleaning. He does not admit work, reveals data or grants identity. */
export async function cancelCoordinatedExecution(rt:Runtime,s:TenantSession,workspace:string,id:string,caller:Pick<Principal,'subjectId'|'subjectKind'>,c:Context):Promise<boolean|null>{
  const row=(await s.query<ExecutionRow>(`SELECT ${executionColumns} FROM transformacao.pipeline_executions WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 FOR UPDATE`,[s.tenantId,workspace,id])).rows[0];
  if(!row||row.subject_id!==caller.subjectId||!row.run_as)return null;
  // Serializes with advance and keeps the lock even if the executable has been revoked.
  await s.query('UPDATE transformacao.pipeline_executions SET stop_requested=true WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3',[s.tenantId,workspace,id]);
  const executor=await executionIdentity(s,{...row.run_as,sessionExpiresAt:new Date(rt.now().getTime()+60000).toISOString()},{refreshPrincipal:true});
  let pending=false;
  for(const link of row.steps){
    if(!executor){
      const state=await rt.runs.cancelRevoked(s,workspace,link.run.id,row.run_as,c);
      pending ||= !state||!terminal.has(state);
      continue;
    }
    const found=await rt.runs.getRun(s,executor,link.run.id,c);
    if(!found.ok){pending=true;continue;}
    if(terminal.has(found.value.state))continue;
    if(['committing','cancel_requested'].includes(found.value.state)){pending=true;continue;}
    const canceled=await rt.runs.cancel(s,executor,link.run.id,{reason:'user',expectedRevision:found.value.revision},{...c,key:`pipeline-stop-${id}-${link.run.id}`,ifMatch:found.value.revision});
    pending ||= !canceled.ok||!terminal.has(canceled.value.run.state);
  }
  if(!pending&&row.state==='running')await s.query("UPDATE transformacao.pipeline_executions SET state='failed',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3",[s.tenantId,workspace,id]);
  await record(s,{principal:systemPrincipal(s.tenantId,workspace,'pipeline-job-cleanup',rt.now()),operation:'pipeline.execution.stop',resource:{kind:'pipeline',id:row.pipeline_id},decision:'allowed',policyVersion:await currentPolicyVersion(s,workspace,rt.policy.versionKey),requestId:c.requestId,payload:{executionId:id,pending}});
  return pending;
}
