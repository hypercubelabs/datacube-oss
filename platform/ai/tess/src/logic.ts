import {randomUUID} from 'node:crypto';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent,unwrap} from '@datacube/catalog';
import {Refusal,isValid,digest} from '@datacube/contracts-ts';
import type {ModelInvocation} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {WithScope} from '@datacube/ai-router';
import {createLogicStore,pagination} from './logic-store.ts';
import type {PageQuery} from './logic-store.ts';
import {createLogicSources} from './logic-sources.ts';
import {executeLogic} from './logic-execute.ts';
import {scope,ref,privateIdentity,missing,bad,conflict,checked} from './logic-types.ts';
import type {Options,Receipt,Context,RunView} from './logic-types.ts';
export type {LogicDefinition,Options} from './logic-types.ts';

type RunRow={logic_run_id:string;logic_function_id:string;subject_id:string;input_digest:string;
  state:RunView['state'];body:Receipt;created_at:Date;updated_at:Date};
export function createLogicService(options:Options={}){
  const store=createLogicStore(options),sources=createLogicSources(options);
  async function row(s:TenantSession,i:ResolvedIdentity,id:string,lock=false){
    privateIdentity(i);
    const r=(await s.query<RunRow>(`SELECT * FROM tess.logic_runs WHERE tenant_id=$1 AND workspace_id=$2 AND logic_run_id=$3 AND subject_id=$4 ${lock?'FOR UPDATE':''}`,
      [...scope(s,i),id,i.principal.subjectId])).rows[0];
    if(!r||!r.body)throw missing();return r;
  }
  async function write(s:TenantSession,i:ResolvedIdentity,receipt:Receipt){
    const changed=await s.query('UPDATE tess.logic_runs SET state=$5,body=$6,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND logic_run_id=$3 AND subject_id=$4 AND state=$7',
      [...scope(s,i),receipt.view.ref.id,i.principal.subjectId,receipt.view.state,JSON.stringify(receipt),'running']);
    if(changed.rowCount!==1)throw conflict();
  }
  async function visible(s:TenantSession,i:ResolvedIdentity,r:RunRow,ctx:Context){
    await store.get(s,i,r.logic_function_id);
    ctx={...ctx,evaluation:r.body.evaluation===true};
    try{
      await sources.revalidate(s,i,r.body.evidence,ctx);
      await sources.revalidateStages(s,i,r.body.stages,ctx);
    }catch(error){if(error instanceof Refusal&&error.status===503)throw error;throw missing();}
    return r.body.view;
  }
  async function interrupt(s:TenantSession,i:ResolvedIdentity,r:RunRow){
    if(r.state==='running'&&Date.now()-r.created_at.getTime()>120000){
      const receipt=r.body;receipt.view.state='interrupted';receipt.view.output=null;receipt.view.error='interrupted';
      receipt.view.debug.blocks=[];receipt.view.proposalReady=false;receipt.view.updatedAt=new Date().toISOString();receipt.stages={};
      await write(s,i,receipt);r.state='interrupted';
    }
    return r;
  }
  async function getRun(auth:WithScope,id:string,ctx:Context){
    return auth(async({session:s,identity:i})=>visible(s,i,await interrupt(s,i,await row(s,i,id)),ctx));
  }
  async function getEvaluationRun(auth:WithScope,id:string,ctx:Context){
    return auth(async({session:s,identity:i})=>{
      if(i.principal.subjectKind!=='human')throw missing();
      const r=await row(s,i,id);
      if(r.body.evaluation!==true||!r.body.published)throw missing();
      return visible(s,i,await interrupt(s,i,r),ctx);
    });
  }
  async function runs(s:TenantSession,i:ResolvedIdentity,id:string,q:PageQuery={},_ctx?:Context){
    await store.get(s,i,id);const page=pagination(options,s,i,'logic-runs:'+id,q);
    const rows=(await s.query<RunRow>('SELECT * FROM tess.logic_runs WHERE tenant_id=$1 AND workspace_id=$2 AND logic_function_id=$3 AND subject_id=$4 ORDER BY created_at DESC,logic_run_id LIMIT $5 OFFSET $6',
      [...scope(s,i),id,i.principal.subjectId,page.limit+1,page.offset])).rows;
    const items=[];
    for(const item of rows.slice(0,page.limit)){
      await interrupt(s,i,item);const v=item.body.view;
      items.push({ref:v.ref,function:v.function,version:v.version,state:v.state,createdAt:v.createdAt,updatedAt:v.updatedAt});
    }
    return {items,nextCursor:page.next(rows.length>page.limit)};
  }
  async function run(auth:WithScope,functionId:string,input:unknown,key:string,ctx:Context){
    assertIdempotencyKey(key);if(!isValid('LogicRunRequest',input))throw bad();
    const body=input as {expectedRevision:number;version?:string;inputs:Record<string,unknown>};
    const prepared=await auth(async({session:s,identity:i})=>{
      privateIdentity(i);const hash=digest({workspace:i.principal.workspaceId,functionId,body,...ctx.evaluation?{executionMode:'evaluation-read-only'}:{}});
      // The execution key never expires: unknown external cost cannot be repeated.
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${s.tenantId}:${i.principal.workspaceId}:${i.principal.subjectId}:logic-run:${key}`]);
      const prior=(await s.query<RunRow>('SELECT * FROM tess.logic_runs WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND idempotency_key=$4',
        [...scope(s,i),i.principal.subjectId,key])).rows[0];
      if(prior){
        if((prior.body.evaluation===true)!==(ctx.evaluation===true))throw new Refusal(409,'idempotency_conflict');
        if(prior.input_digest!==hash)throw new Refusal(409,'idempotency_conflict');
        await interrupt(s,i,prior);
        return {receipt:prior.body,replay:true,running:prior.state==='running'};
      }
      const current=await store.get(s,i,functionId);
      if(current.revision!==body.expectedRevision)throw conflict();
      const published=body.version?await store.version(s,i,functionId,Number(body.version.slice(1))):null;
      const definition=checked(published?.definition??current.definition,true);
      for(const name of Object.keys(body.inputs))if(!definition.inputs.some(v=>v.id===name))throw bad();
      for(const entry of definition.inputs){const value=body.inputs[entry.id] as Record<string,unknown>|undefined;
        if(!value){if(entry.required)throw bad();}else if(entry.kind==='text'?typeof value.text!=='string':typeof value.objectId!=='string')throw bad();}
      const id=randomUUID(),now=new Date().toISOString(),version=published?.version??current.revision;
      const receipt:Receipt={...(ctx.evaluation?{evaluation:true}:{}),definition,revision:current.revision,published:!!published,inputs:body.inputs,evidence:[],stages:{},proposals:{},
        view:{ref:ref(s,i,'logic-run',id),function:published?.function??current.ref,version,state:'running',createdAt:now,updatedAt:now,
          output:null,debug:{blocks:[],durationMs:0,inputTokens:null,outputTokens:null},modelInvocation:null,proposal:null,proposalReady:false,error:null}};
      await s.query(`INSERT INTO tess.logic_runs(tenant_id,workspace_id,logic_run_id,logic_function_id,subject_id,version,idempotency_key,input_digest,state,body)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'running',$9)`,[...scope(s,i),id,functionId,i.principal.subjectId,version,key,hash,JSON.stringify(receipt)]);
      return {receipt,replay:false,running:false};
    });
    if(prepared.running)throw conflict();
    if(prepared.replay)return ctx.evaluation?getEvaluationRun(auth,prepared.receipt.view.ref.id,ctx):getRun(auth,prepared.receipt.view.ref.id,ctx);
    const save=(receipt:Receipt)=>auth(async({session,identity})=>{
      privateIdentity(identity);
      if(receipt.view.state==='succeeded'){
        await sources.revalidate(session,identity,receipt.evidence,ctx);
        await sources.revalidateStages(session,identity,receipt.stages,ctx);
      }
      await write(session,identity,receipt);
    });
    await executeLogic(options,auth,prepared.receipt,ctx,save);
    return ctx.evaluation?getEvaluationRun(auth,prepared.receipt.view.ref.id,ctx):getRun(auth,prepared.receipt.view.ref.id,ctx);
  }
  async function createRunProposal(auth:WithScope,id:string,input:unknown,key:string,ctx:Context){
    assertIdempotencyKey(key);if(!isValid('LogicProposalRequest',input))throw bad();
    const {blockId}=input as {blockId:string};
    return auth(async({session:s,identity:i})=>{
      const r=await row(s,i,id,true);await visible(s,i,r,ctx);
      if(r.body.evaluation)throw missing();
      if(r.state!=='succeeded')throw conflict();
      const receipt=r.body,stage=Object.hasOwn(receipt.stages,blockId)?receipt.stages[blockId]:undefined;
      if(!stage||!options.actions)throw missing();
      const current=await store.get(s,i,r.logic_function_id);
      if(!receipt.published&&current.revision!==receipt.revision)throw conflict();
      if(receipt.published)await store.version(s,i,r.logic_function_id,receipt.view.version);
      const definition=unwrap(await options.actions.getDefinition(s,i,stage.definition.id,ctx)).value;
      if(definition.ref.version!==stage.definition.version)throw conflict();
      if(!await options.actions.canPropose(s,i,stage.definition.id,ctx))throw missing();
      const op='logic.proposal',hash=digest({workspace:i.principal.workspaceId,id,blockId});
      const prior=await beginIdempotent<{id:string}>(s,i.principal.subjectId,op,key,hash);
      if(!ctx.expectedRunUpdatedAt)throw bad();
      if(!prior.replay&&ctx.expectedRunUpdatedAt!==receipt.view.updatedAt)throw conflict();
      const existing=prior.replay?.id??receipt.proposals[blockId]?.id;
      if(existing){
        const proposal=unwrap(await options.actions.getProposal(s,i,existing,ctx)).value;
        if(!prior.replay)await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id:existing});
        return {proposal:proposal.ref};
      }
      const request={definition:stage.definition,input:stage.rules?{}:stage.input,readSet:stage.readSet,...stage.rules?{inputs:[stage.input]}:{}};
      const proposal=unwrap(await options.actions.createProposal(s,i,request,`logic:${id}:${blockId}`,ctx)).value;
      receipt.proposals[blockId]=proposal.ref;receipt.view.proposal=proposal.ref;
      receipt.view.updatedAt=new Date(Math.max(Date.now(),Date.parse(receipt.view.updatedAt)+1)).toISOString();
      await s.query('UPDATE tess.logic_runs SET body=$5,updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND logic_run_id=$3 AND subject_id=$4',
        [...scope(s,i),id,i.principal.subjectId,JSON.stringify(receipt),receipt.view.updatedAt]);
      await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id:proposal.ref.id});return {proposal:proposal.ref};
    });
  }
  async function validateModelInvocation(auth:WithScope,value:ModelInvocation,ctx:Context):Promise<ModelInvocation>{
    if(value.conversation.kind!=='logic-run')throw missing();
    return auth(async({session:s,identity:i})=>{
      const r=await row(s,i,value.conversation.id);
      if(value.conversation.tenantId!==s.tenantId||value.conversation.workspaceId!==i.principal.workspaceId||r.state!=='succeeded'||
        !r.body.view.debug.blocks.some(b=>b.modelInvocation?.id===value.ref.id))throw missing();
      await visible(s,i,r,ctx);return value;
    });
  }
  // Internal door: always fixed publication; the brand prevents converting preview into proposal.
  async function executeEvaluation(auth:WithScope,id:string,version:string,inputs:unknown,key:string,ctx:Context){
    if(!/^v[1-9][0-9]*$/.test(version))throw bad();
    const evaluationAuth:WithScope=fn=>auth(async scope=>{
      privateIdentity(scope.identity);if(scope.identity.principal.subjectKind!=='human')throw missing();
      return fn(scope);
    });
    const revision=await evaluationAuth(async({session,identity})=>{
      privateIdentity(identity);if(identity.principal.subjectKind!=='human')throw missing();
      await store.version(session,identity,id,Number(version.slice(1)));
      return (await store.get(session,identity,id)).revision;
    });
    return run(evaluationAuth,id,{expectedRevision:revision,version,inputs},key,{...ctx,evaluation:true});
  }
  return {...store,run,runs,getRun,createRunProposal,validateModelInvocation,executeEvaluation,getEvaluationRun};
}
