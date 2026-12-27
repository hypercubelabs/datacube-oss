// Durable notebook publisher authority. It is not a request identity and does not grant remote access to the editor.
import {digest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {withWorkspaceScope} from '@datacube/db';
import {accessControlSubjectState} from './abac-access.ts';
import type {AccessControlSubject} from './abac-access.ts';
import {loadRules,verdictOf} from './rules.ts';
import {restrictedSharingGroups} from './permissions.ts';

export interface OpenSharingNotebookSource {
 workspaceId:string;notebookId:string;version:string;digest:string;
 publisherId:string;publisherKind:'human'|'service';purpose:string;
}
/** The published version needs to continue to exist and the publisher needs to keep reading by normal rules. */
export async function openSharingNotebookAuthority(s:TenantSession,source:OpenSharingNotebookSource):Promise<{allowed:boolean;stamp:string}>{
 if(!/^v[1-9][0-9]{0,8}$/.test(source.version))return {allowed:false,stamp:digest('invalid-notebook-version')};
 // The authority is from the PUBLICADOR workspace and is conferred from the recipient session (DAT-248 3b): active, version, groups and rules live there.
 return withWorkspaceScope(s,source.workspaceId,()=>authority(s,source));
}
async function authority(s:TenantSession,source:OpenSharingNotebookSource):Promise<{allowed:boolean;stamp:string}>{
 const actor:AccessControlSubject={tenantId:s.tenantId,workspaceId:source.workspaceId,subjectId:source.publisherId,subjectKind:source.publisherKind};
 const authority=await accessControlSubjectState(s,actor,'notebook',source.notebookId);
 const asset=(await s.query<{revision:number;owner_subject_id:string;owner_kind:string|null;manifest_digest:string;state:string}>(`SELECT a.revision,a.owner_subject_id,a.owner_kind,v.manifest_digest,v.state
  FROM fundacao.assets a JOIN fundacao.versions v ON v.tenant_id=a.tenant_id AND v.workspace_id=a.workspace_id AND v.asset_id=a.asset_id AND v.version_no=$4
  WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.asset_id=$3 AND a.kind='notebook' AND a.deleted_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger d WHERE d.tenant_id=a.tenant_id AND d.workspace_id=a.workspace_id AND d.resource_kind='notebook' AND d.resource_id=a.asset_id)`,
 [s.tenantId,source.workspaceId,source.notebookId,Number(source.version.slice(1))])).rows[0];
 const restricted=await restrictedSharingGroups(s,source.workspaceId);
 const subjects=[{kind:actor.subjectKind,id:actor.subjectId,groups:authority.groups}];
 const check={resource:{tenantId:s.tenantId,workspaceId:source.workspaceId,kind:'notebook',id:source.notebookId,version:source.version},operation:'read',purpose:source.purpose};
 // The origin never supports itself in concession derived from another Share.
 const found=await loadRules(s,source.workspaceId,subjects,check,false,true),read=verdictOf(found.rules);
 const selfOwner=asset?.owner_subject_id===actor.subjectId&&(asset.owner_kind??'human')===actor.subjectKind;
 const free=restricted.length&&!selfOwner?await loadRules(s,source.workspaceId,[{...subjects[0]!,groups:authority.groups.filter(g=>!restricted.includes(g))}],check,false,true):found;
 const shareable=verdictOf(free.rules);
 // Markings/checkpoints/ABAC notebooks follow the native Policy support; the scope of dataset types is not extended.
 const stamp=digest({source,authority:authority.stamp,asset:asset??null,restricted,rules:found.rules,free:free.rules});
 return {allowed:!authority.denied&&!!asset&&asset.state==='published'&&asset.manifest_digest===source.digest&&read.allow&&read.rowFilterDigest===null&&shareable.allow&&shareable.rowFilterDigest===null,stamp};
}
