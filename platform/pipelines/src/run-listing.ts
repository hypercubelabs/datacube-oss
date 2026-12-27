import { assertValid, Refusal } from '@datacube/contracts-ts';
import type { WorkflowRun } from '@datacube/contracts-ts';
import { searchWorkspacePrincipals } from '@datacube/identity';
import { listingWhere, listingArgs } from '@datacube/runs';
import type { RunListingSource } from '@datacube/runs';
import { pipelineAccess } from './runtime.ts';
import type { Runtime } from './runtime.ts';
import { loadExecution, loadVersion, ref } from './store.ts';
import { loadUpdate, loadPipeline } from './declarative-store.ts';
import { stopDeclarative } from './declarative.ts';
import { describePipeline } from './describe.ts';

export function pipelineRunListings(rt:Runtime):RunListingSource[]{
  return ['pipeline-execution','declarative-update'].map(kind=>{
    const declarative=kind==='declarative-update';
    const source:RunListingSource={kind,
      async scan(s,i,after,window,limit,c){
        const table=declarative?'declarative_updates':'pipeline_executions',id=declarative?'update_id':'execution_id';
        const rows=(await s.query<{id:string;created_at:Date}>(`SELECT ${id} AS id,created_at FROM transformacao.${table} WHERE ${listingWhere(id,kind)}`,listingArgs(s,i,after,window,limit))).rows;
        return rows.map(r=>({position:{at:r.created_at.toISOString(),id:r.id,kind},read:()=>source.get(s,i,r.id,c)}));
      },
      async get(s,i,id,c){
        const ws=i.principal.workspaceId;
        const row=declarative?await loadUpdate(s,ws,id):await loadExecution(s,ws,id);
        if(!row)return null;
        const decision=await pipelineAccess(rt,s,i,row.pipeline_id,'read',c);
        if(!decision.ok){if(decision.refusal.status===404||decision.refusal.status===403)return null;throw decision.refusal;}
        const isUpdate='update_id' in row;
        if(isUpdate){const parent=await loadPipeline(s,ws,row.pipeline_id);if(!parent||parent.deleted)return null;}
        const version=isUpdate?null:await loadVersion(s,ws,row.pipeline_id,row.version_no);
        if(!isUpdate&&!version)return null;
        const described=isUpdate?null:await describePipeline(s,i,row.pipeline_id,c,rt.catalog);
        if(!isUpdate&&!described)return null;
        const actor=isUpdate?row.principal.subjectId:row.run_as?.subjectId??null;
        const directory=actor?await searchWorkspacePrincipals(s,ws,actor):null;
        const state=isUpdate?(row.state==='completed'?'succeeded':row.state==='stopping'?'cancel_requested':row.state):row.stop_requested?(row.state==='running'?'cancel_requested':'canceled'):row.state;
        return assertValid<WorkflowRun>('WorkflowRun',{
          ref:ref(s,ws,kind,id,'1'),type:'pipeline',pipelineType:'etl',pipelineId:row.pipeline_id,
          name:isUpdate?row.definition.name:row.display_name??described!.name,state,runAs:actor,runAsName:directory?.items.find(p=>p.id===actor)?.displayName??null,
          trigger:row.launch_trigger??null,createdAt:row.created_at.toISOString(),startedAt:row.created_at.toISOString(),finishedAt:row.finished_at?.toISOString()??null,
          errorCode:row.failure_code??null,parameters:isUpdate?{}:Object.fromEntries(Object.entries(row.request.parameters).map(([k,v])=>[k,typeof v.value==='string'?v.value:JSON.stringify(v.value??null)])),
          revision:row.revision,attemptIds:[],activeAttemptId:null,canCancel:isUpdate&&row.state==='running'&&(await pipelineAccess(rt,s,i,row.pipeline_id,'execute',c)).ok,
        });
      },
    };
    if(declarative)source.cancel=async(s,i,id,revision,key,c)=>{
      const found=await source.get(s,i,id,c);
      if(!found||!('pipelineId' in found)||!found.pipelineId)throw new Refusal(404,'not_found');
      await stopDeclarative(rt,s,i,found.pipelineId,id,revision,key,c);
      return (await source.get(s,i,id,c))!;
    };
    return source;
  });
}
