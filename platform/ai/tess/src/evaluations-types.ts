import {Refusal,isValid} from '@datacube/contracts-ts';
import type {ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {EvalTarget,EvalReceipt,EvalError,EvaluationTargetPort} from './evaluation-target.ts';

export type Definition={name:string;target:{kind:'logic'|'studio';id:string};cases:Array<{
  id:string;name:string;input:{kind:'logic';inputs:Record<string,unknown>}|{kind:'studio';prompt:string;variables:unknown[]};
  evaluator:{kind:'exact'|'contains';expected:string}}>} ;
export type Result={caseId:string;state:'pending'|'running'|'passed'|'failed'|'error'|'interrupted'|'cancelled';
  output:string|null;score:boolean|null;durationMs:number|null;inputTokens:number|null;outputTokens:number|null;
  modelInvocations:ResourceRef[];error:EvalError|null};
export type CaseBody={result:Result;receipt:EvalReceipt|null;blocked?:'not_found'|'dependency'};
export type RunRow={evaluation_run_id:string;evaluation_id:string;subject_id:string;suite_revision:number;
  definition:Definition;target:EvalTarget;case_ids:string[];fingerprint:string;input_digest:string;
  revision:number;state:'pending'|'running'|'completed'|'cancelled';created_at:Date;updated_at:Date};
export type CaseRow={case_id:string;state:Result['state'];body:CaseBody;deadline_at:Date|null};
export type Options={targets:EvaluationTargetPort;cursorKey?:Uint8Array};
export const missing=()=>new Refusal(404,'not_found');
export const bad=()=>new Refusal(400,'invalid_schema');
export const conflict=()=>new Refusal(409,'revision_conflict');
export function privateScope(s:TenantSession,i:ResolvedIdentity){
  if(i.delegate||i.principal.delegatedSubjectId!==undefined||i.principal.subjectKind!=='human'||i.principal.tenantId!==s.tenantId)throw missing();
  return [s.tenantId,i.principal.workspaceId,i.principal.subjectId];
}
export const ref=(s:TenantSession,i:ResolvedIdentity,kind:string,id:string,revision:number):ResourceRef=>
  ({tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind,id,version:`r${revision}`});
export function checked(input:unknown):Definition{
  if(!isValid('UserEvaluationSuiteDefinition',input)||Buffer.byteLength(JSON.stringify(input))>262144)throw bad();
  const definition=input as Definition,ids=new Set<string>();
  for(const c of definition.cases){
    if(ids.has(c.id)||c.input.kind!==definition.target.kind||c.evaluator.kind==='contains'&&!c.evaluator.expected.length)throw bad();
    ids.add(c.id);
  }
  return structuredClone(definition);
}
export const emptyResult=(caseId:string):Result=>({caseId,state:'pending',output:null,score:null,durationMs:null,
  inputTokens:null,outputTokens:null,modelInvocations:[],error:null});
export const terminal=(state:Result['state'])=>state!=='pending'&&state!=='running';
export function metrics(cases:Result[]){
  const done=cases.filter(c=>terminal(c.state)&&c.state!=='cancelled');
  const sum=(key:'inputTokens'|'outputTokens')=>done.length&&done.every(c=>c[key]!==null)?done.reduce((n,c)=>n+c[key]!,0):null;
  return {total:cases.length,completed:done.length,passed:done.filter(c=>c.state==='passed').length,
    failed:done.filter(c=>c.state==='failed').length,errors:done.filter(c=>c.state==='error'||c.state==='interrupted').length,
    durationMs:done.reduce((n,c)=>n+(c.durationMs??0),0),inputTokens:sum('inputTokens'),outputTokens:sum('outputTokens')};
}
