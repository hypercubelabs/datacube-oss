// CAT-07: delete share and delete recipient (Catalog Explorer › Shares/Recipients › Delete).
// Effective removal, non-marking: policies derived from concessions are first expired (the same suspension cut) and
// lines exit in the same transaction, in the order of foreign keys. All reading (local, Open protocol by PAT or OIDC,
// signed capacity of arquivo/volume/modelo, catalog mounted on the recipient) revalidates the share and the live recipient,
// then from the commit everything responds as nonexistent; no leftover line readable. The event is on the audit trail.
// Open credentials already revoked remain in Applications (revoked_at) as historical record, without living link. Credentials
// and independent permissions of the service are preserved, as in revocation.
import {digest,Refusal} from '@datacube/contracts-ts';
import {publishPolicy} from '@datacube/policy';
import type {TenantSession} from '@datacube/db';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from './idempotency.ts';
import {revokeOpenRecipientCredentials} from './open-sharing-activation.ts';
import type {OpenRecipientCredentialsPort} from './open-sharing-activation.ts';
import {sharingAudit,sharingCanManage,sharingLock} from './open-sharing.ts';
import type {OpenSharingContext} from './open-sharing.ts';
import {Denied,hidden} from './outcome.ts';

interface Share {share_id:string;owner_subject_id:string;owner_kind:'human'|'service';revision:number}
interface Recipient {recipient_id:string;consumer_workspace_id:string;subject_id:string;owner_subject_id:string;owner_kind:'human'|'service';authentication_type:'local'|'open'|'oidc';revision:number}
interface Grant {policy_workspace_id:string;policy_id:string;resource_kind:string;resource_id:string;subject_id:string;subject_kind:'human'|'service';operations:string[]}
const conflict=()=>new Refusal(409,'revision_conflict');
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'if-match',reason:'invalid'}]);
function admitted(c:OpenSharingContext){const p=c.identity.principal;return p.tenantId===c.session.tenantId&&!c.identity.delegate&&!p.delegatedSubjectId;}
/** Expires (wins at the time) every living policy derived from the selected concessions: the cut of Policy happens before the provenance disappears. */
async function expireGrants(c:OpenSharingContext,s:TenantSession,where:string,params:unknown[]){
 const rows=(await s.query<Grant>(`SELECT g.policy_workspace_id,g.policy_id,g.resource_kind,g.resource_id,ep.subject_id,ep.subject_kind,ep.operations FROM dados.open_share_grants g
  JOIN fundacao.effective_policies ep ON ep.tenant_id=g.tenant_id AND ep.workspace_id=g.policy_workspace_id AND ep.policy_id=g.policy_id
  WHERE g.tenant_id=$1 AND g.workspace_id=$2 AND ${where} AND (ep.expires_at IS NULL OR ep.expires_at>clock_timestamp()) ORDER BY g.policy_id`,params)).rows;
 for(const g of rows)await publishPolicy(s,{actor:c.identity.principal,requestId:c.requestId},{workspaceId:g.policy_workspace_id,policyId:g.policy_id,subject:{kind:g.subject_kind,id:g.subject_id},resource:{kind:g.resource_kind,id:g.resource_id},operations:g.operations,expiresAt:new Date(0)});
}
export function createOpenSharingRemoval(credentials:OpenRecipientCredentialsPort){return {
 /** Removes the share, all items (tables, notebooks, volumes, templates) and concessions to recipients. Only owner or metastore administrator. */
 async removeShare(c:OpenSharingContext,id:string,revision:number,key:string):Promise<{id:string;revision:number}|Denied>{
  if(!Number.isSafeInteger(revision)||revision<1)throw invalid();assertIdempotencyKey(key);
  const p=c.identity.principal,s=c.session,args=[s.tenantId,p.workspaceId,id];
  // Same order of delivery locks: assigned recipients workspaces enter the lock before any cut.
  const consumers=admitted(c)?(await s.query<{consumer_workspace_id:string}>(`SELECT DISTINCT r.consumer_workspace_id FROM dados.open_share_assignments a JOIN dados.open_share_recipients r
   ON r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.recipient_id=a.recipient_id WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.share_id=$3`,args)).rows.map(r=>r.consumer_workspace_id):[];
  await sharingLock(c,consumers);
  // Replay of the same key returns the recorded receipt before searching for the item (which no longer exists): the receipt is from the subject himself.
  const op='open-sharing.share.delete:'+p.workspaceId,hash=digest({id,revision}),prior=await beginIdempotent<{id:string;revision:number}>(s,p.subjectId,op,key,hash);
  if(prior.replay)return prior.replay;
  const r=admitted(c)?(await s.query<Share>('SELECT share_id,owner_subject_id,owner_kind,revision FROM dados.open_shares WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 FOR UPDATE',args)).rows[0]:undefined;
  if(!r||!await sharingCanManage(c,r)){await sharingAudit(c,'share','delete',id,false);return hidden();}
  if(r.revision!==revision)throw conflict();
  await expireGrants(c,s,'g.share_id=$3',args);
  for(const table of ['open_share_grants','open_share_catalog_bindings','open_share_assignments','open_share_assets','open_share_notebooks','open_share_volumes','open_share_models','open_shares'])
   await s.query(`DELETE FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3`,args);
  const result={id,revision:r.revision+1};
  await finishIdempotent(s,p.subjectId,op,key,hash,result);await sharingAudit(c,'share','delete',id,true);
  return result;
 },
 /** Remove the recipient: revoke Open credentials, activations and OIDC policy, expire and delete its concessions on all shares. Only owner or metastore administrator. */
 async removeRecipient(c:OpenSharingContext,id:string,revision:number,key:string):Promise<{id:string;revision:number}|Denied>{
  if(!Number.isSafeInteger(revision)||revision<1)throw invalid();assertIdempotencyKey(key);
  const p=c.identity.principal,s=c.session,args=[s.tenantId,p.workspaceId,id];
  const target=admitted(c)?(await s.query<{consumer_workspace_id:string}>('SELECT consumer_workspace_id FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3',args)).rows[0]:undefined;
  await sharingLock(c,target?[target.consumer_workspace_id]:[]);
  // Configuration first, in the same order as rotation/repeal; delete is allowed with opt-in off.
  await s.query('SELECT 1 FROM dados.metastores WHERE tenant_id=$1 FOR UPDATE',[s.tenantId]);
  // Replay of the same key returns the recorded receipt before searching for the item (which no longer exists): the receipt is from the subject himself.
  const op='open-sharing.recipient.delete:'+p.workspaceId,hash=digest({id,revision}),prior=await beginIdempotent<{id:string;revision:number}>(s,p.subjectId,op,key,hash);
  if(prior.replay)return prior.replay;
  const r=admitted(c)?(await s.query<Recipient>('SELECT recipient_id,consumer_workspace_id,subject_id,owner_subject_id,owner_kind,authentication_type,revision FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3 FOR UPDATE',args)).rows[0]:undefined;
  if(!r||!await sharingCanManage(c,r)){await sharingAudit(c,'recipient','delete',id,false);return hidden();}
  if(r.revision!==revision)throw conflict();
  // Only the PAT emitted by this flow is revoked (Application Door); OIDC has no Datacube credentials: the bond ceases to exist.
  if(r.authentication_type==='open')await revokeOpenRecipientCredentials(c,id,r.subject_id,credentials);
  await expireGrants(c,s,'g.recipient_id=$3',args);
  for(const table of ['open_share_grants','open_share_catalog_bindings','open_share_assignments','open_share_recipient_activations','open_share_recipient_oidc','open_share_recipients'])
   await s.query(`DELETE FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=$3`,args);
  const result={id,revision:r.revision+1};
  await finishIdempotent(s,p.subjectId,op,key,hash,result);await sharingAudit(c,'recipient','delete',id,true);
  return result;
 },
};}
