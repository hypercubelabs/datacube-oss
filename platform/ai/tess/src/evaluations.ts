import {randomUUID} from 'node:crypto';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {EvaluationAuth,EvalCtx,EvalTarget,EvalOutput} from './evaluation-target.ts';
import {pagination} from './logic-store.ts';
import type {PageQuery} from './logic-store.ts';
import {createEvaluationStore} from './evaluations-store.ts';
import {runRow,caseRows,writeCase,bumpRun,interruptExpired,metadata} from './evaluations-run-store.ts';
import {privateScope,missing,bad,conflict,emptyResult,terminal,metrics} from './evaluations-types.ts';
import type {Options,RunRow,CaseBody,Result} from './evaluations-types.ts';

export function createEvaluationsService(options:Options){
  const store=createEvaluationStore(options);
  async function getRun(auth:EvaluationAuth,id:string,ctx:EvalCtx){
    const snapshot=await auth(async({session:s,identity:i})=>{
      const r=await interruptExpired(s,i,await runRow(s,i,id,true));
      return {r,cases:await caseRows(s,i,id),meta:metadata(s,i,r)};
    });
    // No results, aggregate or fingerprint leave before all owners authorize.
    try{
      await options.targets.resolve(auth,snapshot.r.target,ctx);
      for(const c of snapshot.cases){
        if(c.body.blocked==='not_found')throw missing();
        if(c.body.blocked==='dependency')throw new Refusal(503,'dependency_unavailable');
        if(!c.body.receipt)continue;
        const fresh=await options.targets.read(auth,c.body.receipt,ctx);
        if(c.body.result.output!==null&&(fresh.state!=='succeeded'||fresh.output!==c.body.result.output))throw missing();
      }
    }catch(error){
      if(error instanceof Refusal&&error.status===503)throw error;
      if(error instanceof Refusal)throw missing();
      throw new Refusal(503,'dependency_unavailable');
    }
    const cases=snapshot.r.case_ids.map(id=>snapshot.cases.find(c=>c.case_id===id)!.body.result);
    return {...snapshot.meta,definition:snapshot.r.definition,fingerprint:snapshot.r.fingerprint,cases,metrics:metrics(cases)};
  }
  async function runs(s:TenantSession,i:ResolvedIdentity,id:string,q:PageQuery={}){
    await store.get(s,i,id);const page=pagination(options,s,i,'evaluation-runs:'+id,q);
    const rows=(await s.query<RunRow>('SELECT * FROM tess.evaluation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_id=$4 ORDER BY created_at DESC,evaluation_run_id LIMIT $5 OFFSET $6',
      [...privateScope(s,i),id,page.limit+1,page.offset])).rows;
    return {items:rows.slice(0,page.limit).map(r=>metadata(s,i,r)),nextCursor:page.next(rows.length>page.limit)};
  }
  async function createRun(auth:EvaluationAuth,id:string,input:unknown,expected:number,key:string,ctx:EvalCtx){
    assertIdempotencyKey(key);if(!isValid('UserEvaluationRunRequest',input))throw bad();
    const body=input as {version:`v${number}`;caseIds?:string[]};
    const lookup=await auth(async({session:s,identity:i})=>{
      const suite=await store.get(s,i,id),scope=privateScope(s,i);
      const hash=digest({workspace:i.principal.workspaceId,id,expected,body});
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${scope.join(':')}:evaluation:${key}`]);
      const prior=(await s.query<RunRow>('SELECT * FROM tess.evaluation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND idempotency_key=$4',[...scope,key])).rows[0];
      if(prior&&prior.input_digest!==hash)throw new Refusal(409,'idempotency_conflict');
      return {suite,priorId:prior?.evaluation_run_id};
    });
    // Replay uses the snapshot and original receipts even after editing the suite target.
    if(lookup.priorId)return getRun(auth,lookup.priorId,ctx);
    const suite=lookup.suite;
    const target:EvalTarget={...suite.definition.target,version:body.version};
    await options.targets.resolve(auth,target,ctx);
    const runId=await auth(async({session:s,identity:i})=>{
      const scope=privateScope(s,i),hash=digest({workspace:i.principal.workspaceId,id,expected,body});
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${scope.join(':')}:evaluation:${key}`]);
      const prior=(await s.query<RunRow>('SELECT * FROM tess.evaluation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND idempotency_key=$4',[...scope,key])).rows[0];
      if(prior){if(prior.input_digest!==hash)throw new Refusal(409,'idempotency_conflict');return prior.evaluation_run_id;}
      const current=await store.row(s,i,id,true);if(current.revision!==expected||current.revision!==suite.revision)throw conflict();
      const definition=current.definition,caseIds=body.caseIds??definition.cases.map(c=>c.id);
      if(!caseIds.length||new Set(caseIds).size!==caseIds.length||caseIds.some(id=>!definition.cases.some(c=>c.id===id)))throw bad();
      const runId=randomUUID(),fingerprint=digest({target:definition.target,cases:caseIds.map(id=>definition.cases.find(c=>c.id===id))});
      await s.query(`INSERT INTO tess.evaluation_runs(tenant_id,workspace_id,subject_id,evaluation_run_id,evaluation_id,suite_revision,definition,target,case_ids,fingerprint,idempotency_key,input_digest,state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending')`,
        [...scope,runId,id,current.revision,JSON.stringify(definition),JSON.stringify(target),JSON.stringify(caseIds),fingerprint,key,hash]);
      for(const caseId of caseIds)await s.query(`INSERT INTO tess.evaluation_case_runs(tenant_id,workspace_id,subject_id,evaluation_run_id,case_id,state,body)
        VALUES($1,$2,$3,$4,$5,'pending',$6)`,[...scope,runId,caseId,JSON.stringify({result:emptyResult(caseId),receipt:null})]);
      return runId;
    });
    return getRun(auth,runId,ctx);
  }
  async function executeCase(auth:EvaluationAuth,id:string,caseId:string,expected:number,key:string,ctx:EvalCtx){
    assertIdempotencyKey(key);
    const prepared=await auth(async({session:s,identity:i})=>{
      const r=await interruptExpired(s,i,await runRow(s,i,id,true)),cases=await caseRows(s,i,id);
      const c=cases.find(c=>c.case_id===caseId);if(!c)throw missing();
      if(terminal(c.state))return {r,replay:true};
      if(r.revision!==expected||r.state==='cancelled'||cases.some(c=>c.state==='running'))throw conflict();
      c.body.result.state='running';await writeCase(s,i,id,c.body,ctx.deadlineAt);await bumpRun(s,i,r);
      return {r,replay:false};
    });
    if(prepared.replay)return getRun(auth,id,ctx);
    const definition=prepared.r.definition.cases.find(c=>c.id===caseId)!;
    let executionConflict:Refusal|undefined;
    let body:CaseBody={result:{...emptyResult(caseId),state:'error',error:'execution_failed'},receipt:null};
    try{
      await options.targets.resolve(auth,prepared.r.target,ctx);
      const output=await options.targets.execute(auth,prepared.r.target,definition.input,`evaluation:${digest({id,caseId}).slice(7)}`,ctx);
      body=resultOf(caseId,definition.evaluator,output);
    }catch(error){
      if(error instanceof Refusal&&error.code==='idempotency_conflict')executionConflict=error;
      if(error instanceof Refusal&&[401,403,404,409].includes(error.status))body.blocked='not_found';
      if(error instanceof Refusal&&error.status===503)body.blocked='dependency';
      body.result.error=error instanceof Refusal&&[403,404].includes(error.status)?'target_unavailable':'execution_failed';
      if(Date.now()>=ctx.deadlineAt){body.result.state='interrupted';body.result.error='interrupted';}
    }
    await auth(async({session:s,identity:i})=>{
      const r=await runRow(s,i,id,true),c=(await caseRows(s,i,id)).find(c=>c.case_id===caseId)!;
      if(c.state!=='running')return;
      if(Date.now()>=ctx.deadlineAt)body={result:{...emptyResult(caseId),state:'interrupted',error:'interrupted'},receipt:body.receipt};
      await writeCase(s,i,id,body);await bumpRun(s,i,r);
    });
    if(executionConflict)throw executionConflict;
    return getRun(auth,id,ctx);
  }
  async function cancel(auth:EvaluationAuth,id:string,expected:number,key:string,ctx:EvalCtx){
    assertIdempotencyKey(key);
    await auth(async({session:s,identity:i})=>{
      const r=await interruptExpired(s,i,await runRow(s,i,id,true));
      const hash=digest({workspace:i.principal.workspaceId,id,expected});
      const prior=await beginIdempotent(s,i.principal.subjectId,'evaluation.cancel',key,hash);
      if(prior.replay)return;
      if(r.revision!==expected)throw conflict();
      await finishIdempotent(s,i.principal.subjectId,'evaluation.cancel',key,hash,{id});
      if(r.state==='completed'||r.state==='cancelled')return;
      for(const c of await caseRows(s,i,id))if(c.state==='pending'){
        c.body.result.state='cancelled';await writeCase(s,i,id,c.body);
      }
      r.state='cancelled';await bumpRun(s,i,r);
    });
    return getRun(auth,id,ctx);
  }
  return {...store,getRun,runs,createRun,executeCase,cancel};
}
function resultOf(caseId:string,evaluator:{kind:'exact'|'contains';expected:string},value:EvalOutput):CaseBody{
  const score=value.state==='succeeded'?(evaluator.kind==='exact'?value.output===evaluator.expected:value.output.includes(evaluator.expected)):null;
  const state:Result['state']=value.state==='interrupted'?'interrupted':value.state==='failed'?'error':score?'passed':'failed';
  return {receipt:value.receipt,result:{caseId,state,score,output:value.state==='succeeded'?value.output:null,durationMs:value.durationMs,
    inputTokens:value.inputTokens,outputTokens:value.outputTokens,modelInvocations:value.modelInvocations,error:value.error}};
}
