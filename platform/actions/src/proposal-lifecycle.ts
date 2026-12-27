import {Denied,hidden,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import type {ActionProposal} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {workspaceAdminIdentity} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {loadProposal,loadInvocationOf} from './store.ts';
import {proposalView,effectiveProposalState} from './views.ts';
import {audit,authorize} from './runtime.ts';
import type {Runtime,ActionsContext} from './runtime.ts';
import type {ProposalRow,Versioned} from './model.ts';
export async function ownsProposal(s:TenantSession,i:ResolvedIdentity,row:ProposalRow):Promise<boolean>{return !i.delegate&&!i.principal.delegatedSubjectId&&((i.principal.subjectKind==='human'&&row.origin_subject_id===i.principal.subjectId)||!!await workspaceAdminIdentity(s,i,i.principal.workspaceId));}
/** The proposal as every route returns it (create, repeat creation, read, list): the readable content for those who ask for more archiving.
 * A function only, so that POST and GET never differ in the fields. */
export async function proposalResponse(rt:Runtime,s:TenantSession,i:ResolvedIdentity,row:ProposalRow,c:ActionsContext,known?:Parameters<typeof proposalView>[5]):Promise<Versioned<ActionProposal>|Denied>{
 const view=await proposalView(rt,s,i,row,c,known);return view instanceof Denied?view:proposalLifecycleView(s,i,row,view);
}
export async function proposalLifecycleView(s:TenantSession,i:ResolvedIdentity,row:ProposalRow,view:Versioned<ActionProposal>):Promise<Versioned<ActionProposal>>{return {...view,value:{...view.value,archived:!!row.archived_at,archiveRevision:row.archive_revision,canArchive:await ownsProposal(s,i,row)}};}
export async function deliveriesPending(rt:Runtime,s:TenantSession,ws:string,id:string){
 const rows=(await s.query<{deliveries:string[]}>('SELECT deliveries FROM acoes.action_effects WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id=$3',[s.tenantId,ws,id])).rows;
 const ids=rows.flatMap(r=>r.deliveries);if(!ids.length)return false;if(!rt.notifications)return true;
 const status=await rt.notifications.status(s,ws,ids);return ids.some(id=>!['delivered','failed'].includes(status.get(id)?.state??''));
}
export async function setProposalArchived(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,input:unknown,expected:number,key:string,c:ActionsContext):Promise<Versioned<ActionProposal>|Denied>{
 if(!isValid('ProposalLifecycleCommand',input)||!Number.isSafeInteger(expected)||expected<1)throw new Refusal(400,'invalid_schema');
 const body=input as {archived:boolean;expectedProposalRevision:number},ws=i.principal.workspaceId,row=await loadProposal(s,ws,id,true);if(!row)return hidden();
 const decision=await authorize(rt,s,i,row.action_id,'read',c);if(decision instanceof Denied)return decision;
 if(!await ownsProposal(s,i,row))return new Denied(403,'forbidden');
 const read=await proposalView(rt,s,i,row,c);if(read instanceof Denied)return read;
 const op='actions.proposal.lifecycle',hash=digest({ws,id,body,expected}),receipt=await beginIdempotent<Versioned<ActionProposal>>(s,i.principal.subjectId,op,key,hash);
 if(receipt.replay){if(receipt.replay.value.archiveRevision!==row.archive_revision||!!row.archived_at!==body.archived)throw new Refusal(409,'revision_conflict');return proposalLifecycleView(s,i,row,read);}
 if(row.revision!==body.expectedProposalRevision||row.archive_revision!==expected||!!row.archived_at===body.archived)throw new Refusal(409,'revision_conflict');
 if(body.archived){
  const invocation=await loadInvocationOf(s,ws,id),state=effectiveProposalState(row,rt.now());
  const terminal=['rejected','expired','invalidated'].includes(state)||invocation?.state==='committed';
  if(!terminal||invocation&&['accepted','validating'].includes(invocation.state))throw new Refusal(409,'invalid_transition',[{field:'proposal',reason:'conflict'}]);
  if(invocation&&await deliveriesPending(rt,s,ws,invocation.invocation_id))throw new Refusal(409,'invalid_transition',[{field:'effects',reason:'conflict'}]);
 }
 row.archived_at=body.archived?rt.now():null;row.archived_by=body.archived?i.principal.subjectId:null;row.archive_revision++;
 await s.query('UPDATE acoes.proposals SET archived_at=$4,archived_by=$5,archive_revision=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND proposal_id=$3',[s.tenantId,ws,id,row.archived_at,row.archived_by,row.archive_revision]);
 await audit(s,i,c,{operation:body.archived?'actions.proposal.archived':'actions.proposal.restored',resource:{kind:'action-proposal',id,version:`r${row.revision}`},decision:'allowed',policyVersion:decision.policyVersion,payload:{archiveRevision:row.archive_revision}});
 const result=await proposalLifecycleView(s,i,row,read);await finishIdempotent(s,i.principal.subjectId,op,key,hash,result);return result;
}
