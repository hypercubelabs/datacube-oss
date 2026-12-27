// Governmentd tags permissions: by tag (MANAGE, ASSIGN) and account permissions (CREATE, MANAGE, ASSIGN for all). Design of metastore rules; without parallel ACL.
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ItemPermissions, PermissionGrant, PermissionsRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { withAccountScope } from '@datacube/db';
import { workspaceActorExists } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { PermissionDenied, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { beginIdempotent, finishIdempotent } from './idempotency.ts';
import { bumpGovernance, canOnTag, governedTagDefinitions, idOf, isMetastoreAdmin, metastoreScope, tagLevelOperations } from './governed-tags.ts';
type Level='MANAGE'|'ASSIGN'|'CREATE';
interface RuleRow{policy_id:string;subject_kind:'human'|'service'|'group';subject_id:string;resource_id:string|null;operations:string[]}
const levelOf=(ops:string[]):Level|null=>ops.includes('create')?'CREATE':ops.includes('grant')?'MANAGE':ops.includes('assign')?'ASSIGN':null;
const hash=(v:unknown)=>digest(v).slice(7);
export function createGovernedTagPermissions(policy:DecideOptions){
  async function target(s:TenantSession,kind:string,id:string){
    if(kind==='governed_tags')return id==='account'?{account:true as const,tag:null}:null;
    const tag=[...(await governedTagDefinitions(s,metastoreScope)).values()].find(r=>idOf(r.tag_key)===id);
    return tag?{account:false as const,tag}:null;
  }
  async function authorized(s:TenantSession,i:ResolvedIdentity,t:NonNullable<Awaited<ReturnType<typeof target>>>,ctx:{requestId:string}){
    if(t.tag)return canOnTag(s,i,policy,t.tag,'grant',ctx);
    if(await isMetastoreAdmin(s,i))return true;
    return canOnTag(s,i,policy,{tag_key:'account',owner_subject_id:'',owner_kind:'human',revision:1},'grant',ctx);
  }
  async function rules(s:TenantSession,t:NonNullable<Awaited<ReturnType<typeof target>>>):Promise<RuleRow[]>{
    const id=t.tag?idOf(t.tag.tag_key):null;
    // Policy of governed tags lives on pseudo-workspace 'metastore' (of account, not the workspace of identity).
    return (await withAccountScope(s,()=>s.query<RuleRow>(`SELECT policy_id,subject_kind,subject_id,resource_id,operations FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id='metastore' AND resource_kind='governed_tag'
      AND (expires_at IS NULL OR expires_at>clock_timestamp()) AND ($2::text IS NULL AND resource_id IS NULL OR $2::text IS NOT NULL AND (resource_id=$2 OR resource_id IS NULL)) ORDER BY policy_id`,[s.tenantId,id]))).rows;
  }
  async function view(s:TenantSession,kind:string,id:string,t:NonNullable<Awaited<ReturnType<typeof target>>>):Promise<ItemPermissions>{
    const current=await rules(s,t);
    const names=new Map((await s.query<{subject_id:string;email:string}>('SELECT subject_id,email FROM fundacao.local_accounts WHERE tenant_id=$1',[s.tenantId])).rows.map(r=>[r.subject_id,r.email]));
    const grants:PermissionGrant[]=[];
    if(t.tag)grants.push({policyId:'owner',principal:{kind:t.tag.owner_kind,id:t.tag.owner_subject_id,displayName:names.get(t.tag.owner_subject_id)??t.tag.owner_subject_id},level:'MANAGE',operations:[...tagLevelOperations.MANAGE],allowedColumns:[],rowFilterDigest:null,purpose:null,inheritedFrom:null,owner:true,editable:false});
    for(const r of current){
      // The creator already appears as an owner; legacy ASSIGN rules (assignTo) appear as ASSIGN.
      const inherited=t.tag&&r.resource_id===null;
      grants.push({policyId:r.policy_id,principal:{kind:r.subject_kind,id:r.subject_id,displayName:r.subject_kind==='group'?r.subject_id:names.get(r.subject_id)??r.subject_id},level:levelOf(r.operations),operations:r.operations,allowedColumns:[],rowFilterDigest:null,purpose:null,inheritedFrom:inherited?{kind:'governed_tags',id:null}:null,owner:false,editable:!inherited});
    }
    return assertValid<ItemPermissions>('ItemPermissions',{kind:kind as ItemPermissions['kind'],id,ownerSubjectId:t.tag?.owner_subject_id??null,etag:`"${hash({kind,id,current,owner:t.tag?.owner_subject_id??null})}"`,grants});
  }
  return {
    async get(s:TenantSession,i:ResolvedIdentity,kind:string,id:string,ctx:{requestId:string}):Promise<ItemPermissions|PermissionDenied>{
      const t=await target(s,kind,id);if(!t||!await authorized(s,i,t,ctx))return new PermissionDenied(404);
      return view(s,kind,id,t);
    },
    async put(s:TenantSession,i:ResolvedIdentity,kind:string,id:string,body:unknown,match:string,key:string,ctx:{requestId:string}):Promise<ItemPermissions|PermissionDenied>{
      if(!isValid('PermissionsRequest',body))throw new Refusal(400,'invalid_schema');
      const request=body as PermissionsRequest;
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${metastoreScope}`]);
      const t=await target(s,kind,id);if(!t||!await authorized(s,i,t,ctx))return new PermissionDenied(404);
      const levels:Array<Level|null>=t.account?['CREATE','MANAGE','ASSIGN',null]:['MANAGE','ASSIGN',null];
      for(const change of request.changes)if(!levels.includes(change.level as Level|null))throw new Refusal(400,'invalid_schema',[{field:'level',reason:'invalid'}]);
      const operation=`permissions.${kind}.${hash(id)}`,payload=digest({kind,id,body,match}),receipt=await beginIdempotent<ItemPermissions>(s,i.principal.subjectId,operation,key,payload);
      if(receipt.replay)return receipt.replay;
      const before=await view(s,kind,id,t);if(match!==before.etag)throw new Refusal(409,'revision_conflict');
      const ws=i.principal.workspaceId,seen=new Set<string>();
      for(const change of request.changes){
        const subject=change.principal;
        if(!await workspaceActorExists(s,ws,subject.kind,subject.id))throw new Refusal(400,'invalid_schema');
        if(t.tag&&subject.id===t.tag.owner_subject_id&&subject.kind===t.tag.owner_kind)throw new Refusal(400,'invalid_schema',[{field:'principal',reason:'denied'}]);
        const policyId=change.policyId??`gt-${hash({scope:t.tag?idOf(t.tag.tag_key):'account',subject})}`;
        if(seen.has(policyId))throw new Refusal(400,'invalid_schema');seen.add(policyId);
        const old=before.grants.find(g=>g.policyId===policyId);
        if(change.policyId&&(!old||!old.editable||old.principal.id!==subject.id||old.principal.kind!==subject.kind))return new PermissionDenied(403);
        if(change.level===null&&!old)continue;
        await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{workspaceId:metastoreScope,policyId,subject,resource:{kind:'governed_tag',...(t.tag?{id:idOf(t.tag.tag_key)}:{})},
          operations:change.level===null?old!.operations:[...tagLevelOperations[change.level as Level]],...(change.level===null?{expiresAt:new Date(0)}:{})});
      }
      await bumpGovernance(s,metastoreScope);
      const result=await view(s,kind,id,t);await finishIdempotent(s,i.principal.subjectId,operation,key,payload,result);return result;
    },
  };
}
