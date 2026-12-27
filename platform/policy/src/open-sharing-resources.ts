// Durable volume publisher or model authority registered in a Share (CAT-07). Like notebook: normal PUBLICADOR workspace rules,
// checked from the recipient session; never manufactures identity, never grants remote access and never sustains itself in
// concession derived from another Share. The existence of the resource is conferred by the owner (Volumes, ML) by the port; here only rules, groups and ABAC.
import {digest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {withWorkspaceScope} from '@datacube/db';
import {accessControlSubjectState} from './abac-access.ts';
import type {AccessControlSubject} from './abac-access.ts';
import {loadRules,verdictOf} from './rules.ts';
import {restrictedSharingGroups} from './permissions.ts';

export interface OpenSharingResourceSource {
 workspaceId:string;kind:'volume'|'registered-model';id:string;
 publisherId:string;publisherKind:'human'|'service';purpose:string;
 /** Owner of the resource today (subject and type), to dispense restricted groups as at the origin of notebook. */
 owner:{subjectId:string;kind:'human'|'service'|'group'}|null;
}
/** The publisher needs to keep reading by normal rules (without Share-derived concession) in the source workspace. */
export async function openSharingResourceAuthority(s:TenantSession,source:OpenSharingResourceSource):Promise<{allowed:boolean;stamp:string}>{
 return withWorkspaceScope(s,source.workspaceId,()=>authority(s,source));
}
async function authority(s:TenantSession,source:OpenSharingResourceSource):Promise<{allowed:boolean;stamp:string}>{
 const actor:AccessControlSubject={tenantId:s.tenantId,workspaceId:source.workspaceId,subjectId:source.publisherId,subjectKind:source.publisherKind};
 const state=await accessControlSubjectState(s,actor,source.kind,source.id);
 const restricted=await restrictedSharingGroups(s,source.workspaceId);
 const subjects=[{kind:actor.subjectKind,id:actor.subjectId,groups:state.groups}];
 const check={resource:{tenantId:s.tenantId,workspaceId:source.workspaceId,kind:source.kind,id:source.id,version:'current'},operation:'read',purpose:source.purpose};
 const found=await loadRules(s,source.workspaceId,subjects,check,false,true),read=verdictOf(found.rules);
 const selfOwner=source.owner!==null&&source.owner.subjectId===actor.subjectId&&source.owner.kind===actor.subjectKind;
 const free=restricted.length&&!selfOwner?await loadRules(s,source.workspaceId,[{...subjects[0]!,groups:state.groups.filter(g=>!restricted.includes(g))}],check,false,true):found;
 const shareable=verdictOf(free.rules);
 const stamp=digest({source,authority:state.stamp,restricted,rules:found.rules,free:free.rules});
 return {allowed:!state.denied&&read.allow&&read.rowFilterDigest===null&&shareable.allow&&shareable.rowFilterDigest===null,stamp};
}
