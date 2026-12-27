import {createEvaluationsService} from '@datacube/ai-tess/evaluations';
import type {EvaluationTargetPort,EvalOutput,EvalReceipt} from '@datacube/ai-tess/evaluation-target';
import {createStudioService} from '@datacube/ai-studio';
import {Refusal} from '@datacube/contracts-ts';
import {logicFor} from './logic-runtime.ts';
import {tessFor} from './tess-runtime.ts';
import type {ApiContext} from './module.ts';

/** Each owner validates its target, execution and sources; evaluations never read their tables. */
export function evaluationTargetsFor(context:ApiContext):EvaluationTargetPort{
  const security=context.security;
  if(!security||!context.db)throw new Refusal(503,'dependency_unavailable');
  const logic=()=>logicFor(context);
  const studio=()=>{
    if(!security.ontology)throw new Refusal(503,'dependency_unavailable');
    return createStudioService({policy:security.policy,tess:tessFor(context),ontology:security.ontology});
  };
  type LogicRun=Awaited<ReturnType<ReturnType<typeof logic>['getRun']>>;
  const logicOutput=(view:LogicRun,receipt:EvalReceipt):EvalOutput=>({receipt,output:view.output??'',durationMs:view.debug.durationMs,
    inputTokens:view.debug.inputTokens,outputTokens:view.debug.outputTokens,
    modelInvocations:view.debug.blocks.flatMap(b=>b.modelInvocation?[b.modelInvocation]:[]),
    state:view.state==='running'?'interrupted':view.state,error:view.state==='succeeded'?null:
      view.state==='interrupted'||view.state==='running'?'interrupted':view.error==='limit_exceeded'||view.error==='deadline_exceeded'?'budget_exceeded':'execution_failed'});
  return {
    async resolve(auth,target,ctx){
      if(target.kind==='studio')return studio().resolveEvaluationTarget(auth,target,ctx);
      await auth(async({session,identity})=>{
        await logic().version(session,identity,target.id,Number(target.version.slice(1)));
      });
    },
    async execute(auth,target,input,key,ctx){
      if(target.kind==='studio')return studio().executeEvaluation(auth,target,input,key,ctx);
      const value=input as {kind:string;inputs:unknown};
      if(value?.kind!=='logic')throw new Refusal(400,'invalid_schema');
      const view=await logic().executeEvaluation(auth,target.id,target.version,value.inputs,key,ctx);
      return logicOutput(view,{owner:'logic',target,execution:view.ref});
    },
    async read(auth,receipt,ctx){
      if(receipt.owner==='studio')return studio().readEvaluation(auth,receipt,ctx);
      const view=await logic().getEvaluationRun(auth,receipt.execution.id,ctx);
      if(receipt.execution.kind!=='logic-run'||receipt.target.kind!=='logic'||view.function.id!==receipt.target.id||`v${view.version}`!==receipt.target.version||
        view.ref.tenantId!==receipt.execution.tenantId||view.ref.workspaceId!==receipt.execution.workspaceId)throw new Refusal(404,'not_found');
      await auth(async({session,identity})=>{await logic().version(session,identity,receipt.target.id,view.version);});
      return logicOutput(view,receipt);
    },
  };
}
export function evaluationsFor(context:ApiContext){
  return createEvaluationsService({targets:evaluationTargetsFor(context),cursorKey:context.security!.policy.versionKey});
}
