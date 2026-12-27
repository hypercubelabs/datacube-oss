import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { WorkspacePurgeRequest, WorkspacePurgeResult } from '@datacube/contracts-ts';
import { assertIdempotencyKey, loadCatalog, purgeWorkspaceTrash } from '@datacube/catalog';
import { record, NO_POLICY } from '@datacube/audit';
import { decideAndAudit } from '@datacube/policy';
import { purgeNotebookRevisions } from '@datacube/notebooks';
import { purgeComputeLogs } from '@datacube/runs';
import { readPreferences, readWorkspaceSettings, writePreferences, writeWorkspaceSettings } from '../../../settings/src/service.ts';
import type { WorkspaceSettings } from '../../../settings/src/service.ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { identityWorkspace } from '@datacube/identity';
import type { IdentityScope } from '../auth.ts';
const match=(h:unknown)=>{if(typeof h!== 'string'||!/^"[1-9][0-9]{0,8}"$/.test(h))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:h===undefined?'required':'invalid'}]);return Number(h.slice(1,-1));};
const workspaceCheck=(identity:any, operation:'read'|'write')=>({resource:{tenantId:identity.principal.tenantId,workspaceId:identity.principal.workspaceId,kind:'project',id:identity.principal.workspaceId,version:'current'},operation,purpose:identity.principal.purpose});
/** Only the administrator of workspace (administra group, without delegation) with reading (and writing, when changing something) of the project in the policy. Refusal = 404, registered. */
async function adminGate({security,session,identity}:IdentityScope,requestId:string,operation:string,write:boolean):Promise<string|null>{
  if(identity.delegate||!identity.principal.groups.includes('admin')){await record(session,{principal:identity.principal,operation,resource:{kind:'project',id:identity.principal.workspaceId},decision:'denied',policyVersion:NO_POLICY,requestId,payload:{reason:'admin_required'}});return null;}
  let policyVersion=NO_POLICY;
  for(const op of write?['read','write'] as const:['read'] as const){const {decision}=await decideAndAudit(session,identity,workspaceCheck(identity,op),{requestId},security.policy);if(!decision.allow||decision.rowFilterDigest!==null)return null;policyVersion=decision.policyVersion;}
  return policyVersion;
}
/** Conferences of what the screen records and what the rest of the system uses: the default catalog needs to exist; the Personal Access Tokens groups too. */
async function checkOptions(session:IdentityScope['session'],workspaceId:string,next:WorkspaceSettings,current:WorkspaceSettings){
  // fundacao.workspace_groups only appears with the identity workspace fixed in the transaction (RLS 0016); without this all real group was refused.
  await identityWorkspace(session,workspaceId);
  if(next.defaultCatalog!==current.defaultCatalog&&!await loadCatalog(session,workspaceId,next.defaultCatalog))throw new Refusal(400,'invalid_schema',[{field:'defaultCatalog',reason:'invalid'}],{message:`The catalog ${next.defaultCatalog} does not exist in this workspace.`});
  const added=next.tokenUsers.filter(group=>!current.tokenUsers.includes(group)&&!['users','admin'].includes(group));
  if(added.length){const found=await session.query<{group_id:string}>('SELECT group_id FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=ANY($3::text[]) AND NOT deleted',[session.tenantId,workspaceId,added]);if(found.rows.length!==added.length)throw new Refusal(400,'invalid_schema',[{field:'tokenUsers',reason:'invalid'}]);}
  // Restrict sharing (SET-14): as in the reference, system groups (admin, users) do not enter; others need to exist in workspace.
  const restricted=next.restrictSharingGroups.filter(group=>!current.restrictSharingGroups.includes(group));
  if(next.restrictSharingGroups.some(group=>['users','admin'].includes(group)))throw new Refusal(400,'invalid_schema',[{field:'restrictSharingGroups',reason:'invalid'}],{message:'System groups cannot be restricted.'});
  if(restricted.length){const found=await session.query<{group_id:string}>('SELECT group_id FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND group_id=ANY($3::text[]) AND NOT deleted',[session.tenantId,workspaceId,restricted]);if(found.rows.length!==restricted.length)throw new Refusal(400,'invalid_schema',[{field:'restrictSharingGroups',reason:'invalid'}]);}
}
const settings:ApiModule={name:'settings',register(app,context){
  app.get('/v1/preferences',{onRequest:authenticate(context)},async(req,reply)=>withIdentity(context,req,sessionRequirement,async({session,identity})=>{const v=await readPreferences(session,identity.principal.workspaceId,identity.principal.subjectId);await record(session,{principal:identity.principal,operation:'fundacao.preferences.read',resource:{kind:'preferences',id:identity.principal.subjectId},decision:'allowed',policyVersion:NO_POLICY,requestId:req.id,payload:{owner:true}});return reply.header('etag',`"${v.revision}"`).send(v);}));
  app.put('/v1/preferences',{onRequest:authenticate(context)},async(req,reply)=>withIdentity(context,req,sessionRequirement,async({session,identity})=>{const v=await writePreferences(session,identity.principal.workspaceId,identity.principal.subjectId,req.body as any,match(req.headers['if-match']),assertIdempotencyKey(req.headers['idempotency-key']));await record(session,{principal:identity.principal,operation:'fundacao.preferences.write',resource:{kind:'preferences',id:identity.principal.subjectId},decision:'allowed',policyVersion:NO_POLICY,requestId:req.id,payload:{owner:true,revision:v.revision}});return reply.header('etag',`"${v.revision}"`).send(v);}));
  app.get('/v1/workspace-settings',{onRequest:authenticate(context)},async(req,reply)=>{const result=await withIdentity(context,req,sessionRequirement,async scope=>await adminGate(scope,req.id,'fundacao.workspace-settings.read',false)===null?null:readWorkspaceSettings(scope.session,scope.identity.principal.workspaceId));if(!result)throw new Refusal(404,'not_found');return reply.header('etag',`"${result.revision}"`).send(result);});
  app.put('/v1/workspace-settings',{onRequest:authenticate(context)},async(req,reply)=>{const result=await withIdentity(context,req,sessionRequirement,async scope=>{const {session,identity}=scope,ws=identity.principal.workspaceId;const policyVersion=await adminGate(scope,req.id,'fundacao.workspace-settings.write',true);if(policyVersion===null)return null;const updated=await writeWorkspaceSettings(session,ws,identity.principal.subjectId,req.body as any,match(req.headers['if-match']),assertIdempotencyKey(req.headers['idempotency-key']),(next,current)=>checkOptions(session,ws,next,current));await record(session,{principal:identity.principal,operation:'fundacao.workspace-settings.write',resource:{kind:'project',id:ws},decision:'allowed',policyVersion,requestId:req.id,payload:{revision:updated.revision,digest:digest(updated)}});return updated;});if(!result)throw new Refusal(404,'not_found');return reply.header('etag',`"${result.revision}"`).send(result);});
  // Settings › Workspace admin › Advanced › Storage (DAT-272): Final deletion of the administrator. The screen asks for confirmation; repeat finds nothing else (purged 0).
  app.post('/v1/workspace-settings/purge',{onRequest:authenticate(context)},async(req,reply)=>{
    if(!isValid('WorkspacePurgeRequest',req.body))throw new Refusal(400,'invalid_schema');
    const body=req.body as WorkspacePurgeRequest;
    // revision_history (SET-16) requires timeframe; the trash (SET-15) has no timeframe.
    if((body.target==='revision_history')!==(body.timeframe!==undefined))throw new Refusal(400,'invalid_schema',[{field:'timeframe',reason:body.timeframe===undefined?'required':'invalid'}]);
    const result=await withIdentity(context,req,sessionRequirement,async scope=>{
      const {session,identity}=scope,ws=identity.principal.workspaceId;
      const policyVersion=await adminGate(scope,req.id,'fundacao.workspace-settings.purge',true);if(policyVersion===null)return null;
      // cluster_logs (DAT-248, E6-20): pictures of finished execution metrics and recording of the workers who have already left the pools.
      const done=body.target==='revision_history'?await purgeNotebookRevisions(session,ws,body.timeframe!):body.target==='cluster_logs'?await purgeComputeLogs(session,ws):await purgeWorkspaceTrash(session,ws,{principal:identity.principal,requestId:req.id});
      await record(session,{principal:identity.principal,operation:'fundacao.workspace-settings.purge',resource:{kind:'project',id:ws},decision:'allowed',policyVersion,requestId:req.id,payload:{target:body.target,...(body.timeframe?{timeframe:body.timeframe}:{}),...done}});
      return {target:body.target,purged:done.purged} satisfies WorkspacePurgeResult;
    });
    if(!result)throw new Refusal(404,'not_found');return reply.send(result);
  });
}}; export default settings;
