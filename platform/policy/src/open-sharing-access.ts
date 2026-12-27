// Provenence of OpenSharing reading, without token/JWT and without calling decides recursively.
import {digest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import { withAccountScope } from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {findMemberships} from '@datacube/identity';
import {accessControlSubjectState} from './abac-access.ts';
import type {AccessControlSubject} from './abac-access.ts';
import {loadRules,verdictOf} from './rules.ts';
import type {RuleRow} from './rules.ts';
import {requiredMarkings,markingKey} from './markings.ts';
import {applicableCheckpoint} from './checkpoints.ts';

interface GrantState {
 policy_id:string;catalog_id:string;source_workspace_id:string;dataset_id:string;
 publisher_id:string;publisher_kind:'human'|'service';publisher_purpose:string;consumer_workspace_id:string;
 recipient_id:string;recipient_kind:'human'|'service';allowed_columns:string[];
 catalog_name:string;schema_name:string;catalog_owner_id:string;catalog_owner_kind:string|null;
 schema_owner_id:string;schema_owner_kind:string|null;source_access:'read_only'|'read_write'|null;isolation_mode:'open'|'isolated';
 live:boolean;state_stamp:unknown;
}
export interface OpenSharingReadState {policies:ReadonlySet<string>;catalogs:ReadonlySet<string>;stamp:string}
// The loader also brings the global count (n) in SQL; it is not part of the specific authority of the source.
const order=(rows:RuleRow[])=>rows.map(r=>({policy_id:r.policy_id,policy_version:r.policy_version,allowed_columns:r.allowed_columns,row_filter_digest:r.row_filter_digest,expires_at:r.expires_at,expired:r.expired})).sort((a,b)=>a.policy_id.localeCompare(b.policy_id));
const sameOwner=(id:string,kind:string|null,actor:AccessControlSubject,groups:string[])=>id===actor.subjectId&&(kind??'human')===actor.subjectKind||kind==='group'&&groups.includes(id);

export type OpenSharingSource=Pick<GrantState,'source_workspace_id'|'dataset_id'|'publisher_id'|'publisher_kind'|'publisher_purpose'|'allowed_columns'|'catalog_name'|'schema_name'|'catalog_owner_id'|'catalog_owner_kind'|'schema_owner_id'|'schema_owner_kind'|'source_access'|'isolation_mode'>;
/** Only normal rules can sustain the publisher's authority; large Share never self-authorize. */
export async function openSharingSourceAuthority(s:TenantSession,row:OpenSharingSource){
 const actor:AccessControlSubject={tenantId:s.tenantId,workspaceId:row.source_workspace_id,subjectId:row.publisher_id,subjectKind:row.publisher_kind};
 const authority=await Promise.all([
  accessControlSubjectState(s,actor,'dataset',row.dataset_id),accessControlSubjectState(s,actor,'catalog',row.catalog_name),
  accessControlSubjectState(s,actor,'schema',row.catalog_name+'.'+row.schema_name),
 ]);
 const access={denied:authority.some(v=>v.denied),stamp:digest(authority.map(v=>v.stamp))};
 if(access.denied||row.source_access==='read_only'||row.isolation_mode==='isolated'&&!row.source_access)return {allowed:false,stamp:access.stamp};
 const member=(await findMemberships(s,actor.subjectId,actor.workspaceId)).find(m=>m.state==='active'&&m.subjectKind===actor.subjectKind);
 if(!member)return {allowed:false,stamp:access.stamp};
 const need=(await requiredMarkings(s,actor.workspaceId,[{kind:'dataset',id:row.dataset_id}])).get(markingKey('dataset',row.dataset_id))??[];
 const held=(await s.query<{marking_id:string}>(`SELECT m.marking_id FROM dados.marking_members m JOIN dados.markings k ON k.tenant_id=m.tenant_id AND k.workspace_id=m.workspace_id AND k.marking_id=m.marking_id AND k.deleted_at IS NULL
  WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.role='member' AND ((m.principal_kind=$3 AND m.principal_id=$4) OR (m.principal_kind='group' AND m.principal_id=ANY($5::text[])))`,[s.tenantId,actor.workspaceId,actor.subjectKind,actor.subjectId,authority[0]!.groups])).rows.map(r=>r.marking_id).sort();
 const checkpoint=await applicableCheckpoint(s,actor.workspaceId,'dataset',row.dataset_id,'view');
 const justification=checkpoint?(await s.query<{valid:boolean;expires_at:Date|null}>(`SELECT coalesce(max(expires_at)>clock_timestamp(),false) AS valid,max(expires_at) AS expires_at FROM dados.checkpoint_justifications
  WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind=$3 AND subject_id=$4 AND resource_kind='dataset' AND resource_id=$5 AND action='view' AND granted_at<=clock_timestamp()`,[s.tenantId,actor.workspaceId,actor.subjectKind,actor.subjectId,row.dataset_id])).rows[0]:null;
 // Local increment only accepts sources without mask/filter policies. It does not transfer a broader view than that of the publisher.
 const restrictive=(await s.query<{policy_id:string;revision:number}>(`SELECT policy_id,revision FROM dados.data_policies WHERE tenant_id=$1 AND (workspace_id=$2 OR workspace_id='metastore' AND securable_kind='metastore')
  AND deleted_at IS NULL AND definition->>'type' IN('row_filter','column_mask') AND securable_kind||':'||securable_id=ANY($3::text[]) ORDER BY policy_id LIMIT 1`,[s.tenantId,actor.workspaceId,['dataset:'+row.dataset_id,'schema:'+row.catalog_name+'.'+row.schema_name,'catalog:'+row.catalog_name,'metastore:'+s.tenantId]])).rows;
 const safeguards={need:[...need].sort(),held,checkpoint,justification,restrictive};
 if(need.some(m=>!held.includes(m))||checkpoint&&!justification?.valid||restrictive.length)return {allowed:false,stamp:digest({access:access.stamp,safeguards})};
 const subjects=[{kind:actor.subjectKind,id:actor.subjectId,groups:member.groups}],checks:RuleRow[][]=[];
 const check=async(kind:'catalog'|'schema'|'dataset',id:string,operation:string)=>{
  const found=await loadRules(s,actor.workspaceId,subjects,{resource:{tenantId:s.tenantId,workspaceId:actor.workspaceId,kind,id,version:'current'},purpose:row.publisher_purpose,operation},false,true);
  checks.push(found.rules);return verdictOf(found.rules);
 };
 const read=await check('dataset',row.dataset_id,'read');
 let allowed=read.allow&&read.rowFilterDigest===null&&row.allowed_columns.every(c=>read.allowedColumns.includes(c));
 // The same alternatives as USE CATALOG/SCHEMA, including owner and admin, without identity manufactured.
 if(allowed&&actor.subjectKind==='human'){
  const admin=(await findMemberships(s,actor.subjectId,process.env.DATACUBE_DEFAULT_WORKSPACE??'default')).some(m=>m.state==='active'&&m.subjectKind===actor.subjectKind&&m.groups.includes('admin'));
  const catalogOwned=admin||sameOwner(row.catalog_owner_id,row.catalog_owner_kind,actor,member.groups);
  if(!catalogOwned)allowed=(await check('catalog',row.catalog_name,'use_catalog')).allow||(await check('catalog',row.catalog_name,'read')).allow;
  const schemaOwned=catalogOwned||sameOwner(row.schema_owner_id,row.schema_owner_kind,actor,member.groups);
  if(allowed&&!schemaOwned)allowed=(await check('schema',row.catalog_name+'.'+row.schema_name,'use_schema')).allow
   ||(await check('catalog',row.catalog_name,'use_schema')).allow||(await check('schema',row.catalog_name+'.'+row.schema_name,'read')).allow;
 }
 return {allowed,stamp:digest({access:access.stamp,rules:checks.map(order),member,safeguards})};
}

/** Valid only for the actual consumer subject, the origin and IDs of effectively candidates policies. */
export async function openSharingReadState(s:TenantSession,i:ResolvedIdentity,sourceWorkspaceId:string,options:{policyIds?:readonly string[];catalogId?:string;datasetId?:string;schemaName?:string}={}):Promise<OpenSharingReadState>{
 const empty=(stamp=''):OpenSharingReadState=>({policies:new Set(),catalogs:new Set(),stamp});
 if(i.principal.tenantId!==s.tenantId||i.delegate||i.principal.delegatedSubjectId)return empty(digest('share-delegation-denied'));
 if(options.policyIds?.length===0)return empty();
 // Account reading: policy published in the workspace of origin of the share and read from the recipient's workspace (DAT-248 3b).
 const rows=(await withAccountScope(s,()=>s.query<GrantState>(`SELECT g.policy_id,a.catalog_id,a.source_workspace_id,a.dataset_id,a.owner_subject_id AS publisher_id,a.owner_kind AS publisher_kind,
  r.consumer_workspace_id,r.subject_id AS recipient_id,r.subject_kind AS recipient_kind,a.publisher_purpose,a.allowed_columns,a.catalog_name,n.schema_name,
  c.owner_subject_id AS catalog_owner_id,c.owner_kind AS catalog_owner_kind,ns.owner_subject_id AS schema_owner_id,ns.owner_kind AS schema_owner_kind,
  c.isolation_mode,pb.access AS source_access,
  coalesce(g.active AND sh.state='active' AND a.active AND ar.active AND b.active AND r.revoked_at IS NULL
   AND (r.authentication_type='local' OR EXISTS(SELECT 1 FROM dados.metastores sharing_meta WHERE sharing_meta.tenant_id=r.tenant_id AND sharing_meta.external_sharing_enabled))
   AND g.policy_workspace_id=a.source_workspace_id AND a.workspace_id=a.source_workspace_id
   AND sh.owner_subject_id=a.owner_subject_id AND sh.owner_kind=a.owner_kind
   AND f.kind='dataset' AND f.deleted_at IS NULL AND f.owner_subject_id=a.owner_subject_id AND coalesce(f.owner_kind,'human')=a.owner_kind
   AND h.dataset_id IS NOT NULL AND h.superseded_by IS NULL AND n.dataset_id IS NOT NULL AND ns.schema_name IS NOT NULL
   AND ep.policy_id IS NOT NULL AND (ep.expires_at IS NULL OR ep.expires_at>clock_timestamp())
   AND ep.subject_id=r.subject_id AND ep.subject_kind=r.subject_kind AND ep.resource_kind=g.resource_kind AND ep.resource_id=g.resource_id
   AND (g.resource_kind='dataset' AND g.resource_id=a.dataset_id OR g.resource_kind='catalog' AND g.resource_id=n.catalog_name OR g.resource_kind='schema' AND g.resource_id=n.catalog_name||'.'||n.schema_name)
   AND ep.row_filter_digest IS NULL AND (ep.purpose IS NULL OR ep.purpose=$6)
   AND ep.operations<@ARRAY['read','browse','read_metadata','use_catalog','use_schema']::text[]
   AND (g.resource_kind<>'dataset' OR ep.allowed_columns<@a.allowed_columns AND 'read'=ANY(ep.operations))
   AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger dl WHERE dl.tenant_id=g.tenant_id AND dl.workspace_id=a.source_workspace_id AND dl.resource_kind='dataset' AND dl.resource_id=a.dataset_id),false) AS live,
  jsonb_build_array(g.revision,sh.revision,a.revision,ar.revision,r.revision,b.revision,f.revision,h.version_no,c.binding_revision,pb.access,sh.state,g.active,a.active,ar.active,b.active,ep.policy_version,ep.expires_at) AS state_stamp
 FROM dados.open_share_grants g
 LEFT JOIN dados.open_share_assets a ON a.tenant_id=g.tenant_id AND a.workspace_id=g.workspace_id AND a.share_id=g.share_id AND a.asset_id=g.asset_id
 LEFT JOIN dados.open_shares sh ON sh.tenant_id=g.tenant_id AND sh.workspace_id=g.workspace_id AND sh.share_id=g.share_id
 LEFT JOIN dados.open_share_assignments ar ON ar.tenant_id=g.tenant_id AND ar.workspace_id=g.workspace_id AND ar.share_id=g.share_id AND ar.recipient_id=g.recipient_id
 LEFT JOIN dados.open_share_recipients r ON r.tenant_id=g.tenant_id AND r.workspace_id=g.workspace_id AND r.recipient_id=g.recipient_id
 LEFT JOIN dados.open_share_catalog_bindings b ON b.tenant_id=g.tenant_id AND b.workspace_id=g.workspace_id AND b.share_id=g.share_id AND b.recipient_id=g.recipient_id AND b.catalog_id=a.catalog_id AND b.consumer_workspace_id=r.consumer_workspace_id
 LEFT JOIN fundacao.assets f ON f.tenant_id=g.tenant_id AND f.workspace_id=a.source_workspace_id AND f.asset_id=a.dataset_id
 LEFT JOIN LATERAL(SELECT dataset_id,superseded_by,version_no FROM dados.datasets d WHERE d.tenant_id=g.tenant_id AND d.workspace_id=a.source_workspace_id AND d.dataset_id=a.dataset_id ORDER BY version_no DESC LIMIT 1) h ON true
 LEFT JOIN dados.catalogs c ON c.tenant_id=g.tenant_id AND c.workspace_id=a.source_workspace_id AND c.catalog_id=a.catalog_id
 LEFT JOIN dados.table_names n ON n.tenant_id=g.tenant_id AND n.workspace_id=a.source_workspace_id AND n.dataset_id=a.dataset_id AND n.catalog_name=c.catalog_name
 LEFT JOIN dados.schemas ns ON ns.tenant_id=g.tenant_id AND ns.workspace_id=a.source_workspace_id AND ns.catalog_name=n.catalog_name AND ns.schema_name=n.schema_name
 LEFT JOIN dados.catalog_workspace_bindings pb ON pb.tenant_id=g.tenant_id AND pb.catalog_id=a.catalog_id AND pb.consumer_workspace_id=a.source_workspace_id
 LEFT JOIN fundacao.effective_policies ep ON ep.tenant_id=g.tenant_id AND ep.workspace_id=g.policy_workspace_id AND ep.policy_id=g.policy_id
 WHERE g.tenant_id=$1 AND g.policy_workspace_id=$2 AND ($3::text[] IS NULL OR g.policy_id=ANY($3)) AND ($4::text IS NULL OR a.catalog_id=$4)
 AND ($5::text IS NULL OR a.dataset_id=$5) AND ($3::text[] IS NOT NULL OR g.resource_kind='dataset')
 AND r.subject_id=$7 AND r.subject_kind=$8 AND r.consumer_workspace_id=$9
 AND ($10::text IS NULL OR n.schema_name=$10)
 ORDER BY g.policy_id LIMIT 1001`,[s.tenantId,sourceWorkspaceId,options.policyIds??null,options.catalogId??null,options.datasetId??null,i.principal.purpose,i.principal.subjectId,i.principal.subjectKind,i.principal.workspaceId,options.schemaName??null]))).rows;
 if(!rows.length)return empty();
 if(rows.length>1000)return empty(digest({overflow:true,sourceWorkspaceId}));
 const p=i.principal,consumer=(await findMemberships(s,p.subjectId,p.workspaceId)).find(m=>m.state==='active'&&m.subjectKind===p.subjectKind);
 const source=(await findMemberships(s,p.subjectId,sourceWorkspaceId)).find(m=>m.state==='active'&&m.subjectKind===p.subjectKind);
 const policies=new Set<string>(),catalogs=new Set<string>(),states:unknown[]=[];
 const authority=new Map<string,Awaited<ReturnType<typeof openSharingSourceAuthority>>>();
 for(const row of rows){
  let allowed=!!consumer&&!!source&&row.live&&row.consumer_workspace_id===p.workspaceId&&row.recipient_id===p.subjectId&&row.recipient_kind===p.subjectKind;
  let publisher='';
  if(allowed){
   const key=digest({workspace:row.source_workspace_id,dataset:row.dataset_id,owner:row.publisher_id,kind:row.publisher_kind,columns:row.allowed_columns});
   let state=authority.get(key);if(!state){state=await openSharingSourceAuthority(s,row);authority.set(key,state);}
   allowed=state.allowed;publisher=state.stamp;
  }
  states.push([row.policy_id,row.state_stamp,row.live,allowed,publisher]);
  if(allowed){policies.add(row.policy_id);catalogs.add(row.catalog_id);}
 }
 return {policies,catalogs,stamp:digest({states,consumer:consumer??null,source:source??null})};
}

/** Maintains the optimization of composite decisions for resources without source Share. */
export async function resourceUsesOpenSharing(s:TenantSession,i:ResolvedIdentity,resource:{workspaceId:string;kind:string;id:string}):Promise<boolean>{
 const kind=resource.kind==='column'?'dataset':resource.kind,id=resource.kind==='column'?resource.id.split('#')[0]!:resource.id;
 if(!['catalog','schema','dataset'].includes(kind))return false;
 return (await s.query(`SELECT 1 FROM dados.open_share_grants g JOIN dados.open_share_recipients r
  ON r.tenant_id=g.tenant_id AND r.workspace_id=g.workspace_id AND r.recipient_id=g.recipient_id
  WHERE g.tenant_id=$1 AND g.policy_workspace_id=$2 AND g.resource_kind=$3 AND g.resource_id=$4
  AND r.subject_id=$5 AND r.subject_kind=$6 AND r.consumer_workspace_id=$7 LIMIT 1`,
 [s.tenantId,resource.workspaceId,kind,id,i.principal.subjectId,i.principal.subjectKind,i.principal.workspaceId])).rows.length>0;
}
