// Identifier is a public local address, never an accredited one. The directory only serves the administrator who creates recipients.
import {withAccountScope} from '@datacube/db';
import {digest,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingContext as SharingContext} from '@datacube/contracts-ts';
import type {OpenSharingContext} from './open-sharing.ts';
import {sharingAudit} from './open-sharing.ts';
import {isMetastoreAdmin} from './governed-tags.ts';
import {hidden} from './outcome.ts';
import {createMetastoreService} from './metastore.ts';
const identifier=(tenant:string,workspace:string,subject:string,kind:string)=>'local:'+digest({tenant,workspace,subject,kind}).slice(7);
export async function openSharingContext(c:OpenSharingContext,q='',externalAvailable=false){
 const p=c.identity.principal,s=c.session;
 if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId)return hidden();
 if(q.length>256||/[\u0000-\u001f\u007f]/.test(q))throw new Refusal(400,'invalid_schema',[{field:'q',reason:'invalid'}]);
 const canCreate=await isMetastoreAdmin(s,c.identity);
 const metastore=await createMetastoreService({policy:c.policy}).get(s,c.identity);
 // Only the Metastore administrator: CONTA directory with people from other workspaces as recipients (DAT-248 3b).
 const rows=canCreate?(await withAccountScope(s,()=>s.query<{workspace_id:string;subject_id:string;subject_kind:'human'|'service';display_name:string}>(`SELECT m.workspace_id,m.subject_id,m.subject_kind,coalesce(a.email,m.service_name,m.subject_id::text) AS display_name
  FROM fundacao.memberships m JOIN fundacao.memberships publisher ON publisher.tenant_id=m.tenant_id AND publisher.workspace_id=$2
   AND publisher.subject_id=m.subject_id AND publisher.subject_kind=m.subject_kind AND publisher.state='active'
  LEFT JOIN fundacao.local_accounts a ON a.tenant_id=m.tenant_id AND a.subject_id=m.subject_id AND NOT a.provision_pending
  WHERE m.tenant_id=$1 AND m.state='active' AND (strpos(lower(coalesce(a.email,m.service_name,m.subject_id::text)),lower($3))>0 OR strpos(lower(m.workspace_id),lower($3))>0)
  ORDER BY m.workspace_id,m.subject_kind,m.subject_id LIMIT 101`,[s.tenantId,p.workspaceId,q]))).rows:[];
 const value:SharingContext={canCreate,sharingIdentifier:identifier(s.tenantId,p.workspaceId,p.subjectId,p.subjectKind),targets:rows.slice(0,100).map(r=>({workspaceId:r.workspace_id,subjectId:r.subject_id,subjectKind:r.subject_kind,displayName:r.display_name+' · '+r.workspace_id,sharingIdentifier:identifier(s.tenantId,r.workspace_id,r.subject_id,r.subject_kind)})),truncated:rows.length>100};
 Object.assign(value,{externalSharingEnabled:metastore.externalSharingEnabled,externalSharingAvailable:externalAvailable,recipientTokenLifetimeSeconds:metastore.recipientTokenLifetimeSeconds});
 await sharingAudit(c,'recipient','context','directory',true);return value;
}
