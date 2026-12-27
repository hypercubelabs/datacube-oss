import {Denied,hidden,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import type {ActionDefinition} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {indexRemove,indexUpsert} from '@datacube/search';
import {getDefinition,loadAction} from './definitions.ts';
import {actionState,lockActionAdmissions,ownsAction,actionLifecycleView} from './action-lifecycle-state.ts';
import {deliveriesPending} from './proposal-lifecycle.ts';
import {audit,authorize} from './runtime.ts';
import type {Runtime,ActionsContext} from './runtime.ts';
import type {Versioned} from './model.ts';
export async function setActionArchived(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,input:unknown,expected:number,key:string,c:ActionsContext):Promise<Versioned<ActionDefinition>|Denied>{
 if(!isValid('ActionLifecycleCommand',input)||!Number.isSafeInteger(expected)||expected<1)throw new Refusal(400,'invalid_schema');
 const body=input as {archived:boolean;expectedDefinitionVersion:number},ws=i.principal.workspaceId;
 await lockActionAdmissions(s,ws,[id]);const read=await getDefinition(rt,s,i,id,undefined,c,true);if(read instanceof Denied)return read;
 if(!await ownsAction(s,i,id))return new Denied(403,'forbidden');const life=await actionState(s,ws,id),op='actions.definition.lifecycle',hash=digest({ws,id,body,expected}),receipt=await beginIdempotent<Versioned<ActionDefinition>>(s,i.principal.subjectId,op,key,hash);
 if(receipt.replay){if(receipt.replay.value.lifecycleRevision!==life.revision||!!life.archived_at!==body.archived)throw new Refusal(409,'revision_conflict');return actionLifecycleView(s,i,id,read);}
 if(life.revision!==expected||read.revision!==body.expectedDefinitionVersion||!!life.archived_at===body.archived)throw new Refusal(409,'revision_conflict');
 if(body.archived){
  const pending=(await s.query("SELECT 1 FROM acoes.proposals p WHERE tenant_id=$1 AND workspace_id=$2 AND action_id=$3 AND state IN('preview','approved') AND expires_at>$4 AND NOT EXISTS(SELECT 1 FROM acoes.invocations v WHERE v.tenant_id=p.tenant_id AND v.workspace_id=p.workspace_id AND v.proposal_id=p.proposal_id AND v.state='committed') LIMIT 1",[s.tenantId,ws,id,rt.now()])).rows.length;
  if(pending)throw new Refusal(409,'invalid_transition',[{field:'proposals',reason:'conflict'}]);
  const invocations=(await s.query<{invocation_id:string;state:string}>('SELECT v.invocation_id,v.state FROM acoes.invocations v JOIN acoes.proposals p USING(tenant_id,workspace_id,proposal_id) WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.action_id=$3',[s.tenantId,ws,id])).rows;
  for(const v of invocations)if(['accepted','validating'].includes(v.state)||await deliveriesPending(rt,s,ws,v.invocation_id))throw new Refusal(409,'invalid_transition',[{field:'effects',reason:'conflict'}]);
  for(const port of rt.actionLifecycleDependents?.values()??[])await port.beforeArchive(s,ws,id);
 }
 const decision=await authorize(rt,s,i,id,'read',c);if(decision instanceof Denied)return decision;
 await s.query('INSERT INTO acoes.action_lifecycle(tenant_id,workspace_id,action_id,revision,archived_at,archived_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,workspace_id,action_id) DO UPDATE SET revision=EXCLUDED.revision,archived_at=EXCLUDED.archived_at,archived_by=EXCLUDED.archived_by',[s.tenantId,ws,id,life.revision+1,body.archived?rt.now():null,body.archived?i.principal.subjectId:null]);
 if(body.archived)await indexRemove(s,{workspaceId:ws,kind:'action',id});else{const row=(await loadAction(s,ws,id))!;await indexUpsert(s,{workspaceId:ws,kind:'action',id,version:`v${row.version_no}`,title:('displayName' in row.spec&&row.spec.displayName)||id,snippet:'action definition',ownerSubjectId:row.created_by,path:'/Actions',updatedAt:row.created_at,sourceRevision:row.version_no,authorization:{revalidateCheck:'action-definition'}});}
 await audit(s,i,c,{operation:body.archived?'actions.definition.archived':'actions.definition.restored',resource:{kind:'action',id,version:`v${read.revision}`},decision:'allowed',policyVersion:decision.policyVersion,payload:{lifecycleRevision:life.revision+1}});
 const result=await actionLifecycleView(s,i,id,read);await finishIdempotent(s,i.principal.subjectId,op,key,hash,result);return result;
}
