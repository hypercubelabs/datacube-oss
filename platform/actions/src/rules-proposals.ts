import { mediaReadable, proposalMediaReadable } from './media-access.ts';
import { randomUUID } from 'node:crypto';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest, assertValid } from '@datacube/contracts-ts';
import type { ActionProposal, ActionProposalRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ActionRow, ProposalRow, Versioned } from './model.ts';
import { inputDigestOf, previewDigestOf, proposalColumns, readSetDigestOf } from './model.ts';
import type { RulesSpec } from './rules-model.ts';
import { planRules, rulesProposalVisible } from './rules.ts';
import { resolveFunctionRuns } from './function-rules.ts';
import { audit, authorize, trail } from './runtime.ts';
import type { Runtime, ActionsContext } from './runtime.ts';
import { loadProposal } from './store.ts';
import { effectiveProposalState } from './views.ts';
import { proposalResponse } from './proposal-lifecycle.ts';

export async function createRulesProposal(rt:Runtime,s:TenantSession,who:ResolvedIdentity,action:ActionRow,spec:RulesSpec,body:ActionProposalRequest,key:string,ctx:ActionsContext):Promise<Versioned<ActionProposal>|Denied>{
  if(!body.inputs || Object.keys(body.input).length)throw new Refusal(400,'invalid_schema',[{field:'inputs',reason:'invalid'}]);
  const decision=await authorize(rt,s,who,action.action_id,'propose',ctx);if(decision instanceof Denied)return decision;
  const payload=digest({workspaceId:who.principal.workspaceId,action:[action.action_id,action.version_no],body});
  const start=await beginIdempotent<Versioned<ActionProposal>>(s,who.principal.subjectId,'action.propose',key,payload);
  if(start.replay){const row=await loadProposal(s,who.principal.workspaceId,start.replay.value.ref.id);return row&&!row.archived_at?proposalResponse(rt,s,who,row,ctx):hidden();}
  if (!await mediaReadable(rt,s,who,[spec,body],ctx)) return hidden();
  const runs=await resolveFunctionRuns(rt,s,who,spec,body.inputs,(body as {functionRuns?:Record<string,string>}).functionRuns,ctx);
  const plan=await planRules(rt,s,who,spec,body.inputs,body.readSet,ctx,true,runs);if(plan instanceof Denied)return plan;
  if(!plan.edits.length)throw new Refusal(422,'invalid_schema',[{field:'rules',reason:'invalid'}],{message:'The rules produced no changes for these values.'});
  if (!await mediaReadable(rt,s,who,[plan.inputs,plan.edits],ctx)) return hidden();
  const simulation=await rt.ontology.applyActionEdits(s,who,plan.edits,true,trail(ctx));if(simulation instanceof Denied)return simulation;
  const readSet=body.readSet.map(r=>({objectId:r.objectId,typeId:r.typeId,revision:r.revision}));
  const inputDigest=inputDigestOf({},plan.inputs);
  const preview=previewDigestOf({actionId:action.action_id,versionNo:action.version_no,inputDigest,readSet,effects:[],edits:plan.edits});
  const now=rt.now(),id='prop-'+randomUUID();
  const row=(await s.query<ProposalRow>("INSERT INTO acoes.proposals (tenant_id,workspace_id,proposal_id,action_id,action_version_no,input,input_digest,read_set,read_set_digest,effects,preview_digest,proposed_by,origin_subject_id,delegate_subject_id,state,policy_version,expires_at,revision,created_at,updated_at,rules_input,edits,read_properties,function_runs) VALUES ($1,$2,$3,$4,$5,'{}',$6,$7,$8,'[]',$9,$10,$11,$12,'preview',$13,$14,1,$15,$15,$16,$17,$18,$19) RETURNING "+proposalColumns,
    [s.tenantId,who.principal.workspaceId,id,action.action_id,action.version_no,inputDigest,JSON.stringify(readSet),readSetDigestOf(readSet),preview,who.delegate?'tess':'human',who.principal.subjectId,who.delegate?.subjectId??null,decision.policyVersion,new Date(now.getTime()+spec.proposalTtlSeconds*1000),now,JSON.stringify(plan.inputs),JSON.stringify(plan.edits),JSON.stringify(plan.readProperties),Object.keys(runs).length?JSON.stringify(runs):null])).rows[0]!;
  await audit(s,who,ctx,{operation:'actions.proposal.create',resource:{kind:'action-proposal',id,version:'r1'},decision:'allowed',policyVersion:decision.policyVersion,payload:{action:action.action_id,preview,input:inputDigest,entries:plan.inputs.length,edits:plan.edits.length}});
  const view=await proposalResponse(rt,s,who,row,ctx);if(view instanceof Denied)return view;
  await finishIdempotent(s,who.principal.subjectId,'action.propose',key,payload,view);return view;
}

export async function rulesProposalView(rt:Runtime,s:TenantSession,who:ResolvedIdentity,row:ProposalRow,ctx:ActionsContext):Promise<Versioned<ActionProposal>|Denied>{
  if (!await proposalMediaReadable(rt,s,who,row,ctx)) return hidden();
  const allowed=await rulesProposalVisible(rt,s,who,row,ctx);if(allowed instanceof Denied)return hidden();
  const refs=[];
  for(const entry of row.read_set){const r=await rt.ontology.getObject(s,who,entry.objectId,trail(ctx));if(r instanceof Denied)return hidden();refs.push({...r.object,revision:entry.revision,resource:{...r.object.resource,version:'r'+entry.revision}});}
  const resource=(kind:string,id:string,version:string)=>({tenantId:s.tenantId,workspaceId:who.principal.workspaceId,kind,id,version});
  const byId=new Map(refs.map(ref=>[ref.objectId,ref]));
  const inputs=row.rules_input!.map(input=>Object.fromEntries(Object.entries(input).map(([name,value])=>[name,'object' in value?{object:byId.get(value.object.objectId)!}:'objects' in value?{objects:value.objects.map(ref=>byId.get(ref.objectId)!)}:value])));
  return {revision:row.revision,value:assertValid<ActionProposal>('ActionProposal',{ref:resource('action-proposal',row.proposal_id,'r'+row.revision),definition:resource('action',row.action_id,'v'+row.action_version_no),input:row.input,inputs,inputDigest:row.input_digest,readSet:refs,effects:[],edits:row.edits!,proposedBy:row.proposed_by,proposerSubjectId:row.origin_subject_id,createdAt:row.created_at.toISOString(),state:effectiveProposalState(row,rt.now()),policyVersion:row.policy_version,expiresAt:row.expires_at.toISOString(),previewDigest:row.preview_digest,...(row.function_runs?{functionRuns:Object.entries(row.function_runs).map(([k,v])=>({entry:Number(k.split(':')[0]),rule:Number(k.split(':')[1]),functionId:v.functionId,version:v.version,executionId:v.executionId,edits:v.edits.length}))}:{})})};
}
