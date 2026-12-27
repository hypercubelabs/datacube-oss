import type {ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';

/** Internal owner bondary. No client may choose an execution receiver. */
export type EvaluationAuth = <T>(fn:(scope:{session:TenantSession;identity:ResolvedIdentity})=>Promise<T>)=>Promise<T>;
export type EvalTarget = {kind:'logic'|'studio';id:string;version:`v${number}`};
export type EvalCtx = {requestId:string;deadlineAt:number};
export type EvalError = 'unsupported_tool'|'target_unavailable'|'execution_failed'|'budget_exceeded'|'interrupted';
export type EvalReceipt = {owner:'logic'|'studio';target:EvalTarget;execution:ResourceRef;conversation?:ResourceRef};
export type EvalOutput = {
  receipt:EvalReceipt;output:string;durationMs:number;
  inputTokens:number|null;outputTokens:number|null;modelInvocations:ResourceRef[];
  state:'succeeded'|'failed'|'interrupted';error:EvalError|null;
};
export interface EvaluationTargetPort {
  resolve(auth:EvaluationAuth,target:EvalTarget,ctx:EvalCtx):Promise<void>;
  execute(auth:EvaluationAuth,target:EvalTarget,input:unknown,key:string,ctx:EvalCtx):Promise<EvalOutput>;
  read(auth:EvaluationAuth,receipt:EvalReceipt,ctx:EvalCtx):Promise<EvalOutput>;
}
