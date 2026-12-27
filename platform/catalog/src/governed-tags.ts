import { record } from '@datacube/audit';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { GovernedTag, GovernedTagRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { workspaceActorExists,findMemberships } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { abacAncestors, currentPolicyVersion, decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { beginIdempotent, finishIdempotent, assertIdempotencyKey } from './idempotency.ts';
import { isSystemTagKey, reservedPrefix, systemTags, validSystemValue, validTagKey, validTagValue } from './governed-tag-rules.ts';
export type TagAssignment={key:string;value?:string};
interface TagRow {tag_key:string;definition:GovernedTagRequest;owner_subject_id:string;owner_kind:'human'|'service';revision:number;propagation?:boolean;created_at?:Date;updated_at?:Date}
export interface GovernedTagDetail extends GovernedTag {taggedAssets:{items:TaggedAsset[];nextCursor:string|null}}
export interface TaggedAsset {kind:string;id:string;name:string;location:string;value:string|null}
export const idOf=(key:string)=>digest(key).slice(7);
const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
export const metastoreScope='metastore';
/** The current workspace administrator does not become metastore administrator. The link is installation administrator. */
export async function isMetastoreAdmin(s:TenantSession,i:ResolvedIdentity):Promise<boolean>{
  if(i.principal.tenantId!==s.tenantId||i.delegate)return false;
  const active=(await findMemberships(s,i.principal.subjectId,process.env.DATACUBE_DEFAULT_WORKSPACE??'default')).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
  if(!active)return false;
  if(active.groups.includes('admin'))return true;
  // DAT-248 (CAT-10): the metastore owner (person, service or group) also manages it.
  const owner=(await s.query<{owner_kind:string;owner_subject_id:string}>('SELECT owner_kind,owner_subject_id FROM dados.metastores WHERE tenant_id=$1',[s.tenantId])).rows[0];
  if(!owner)return false;
  return owner.owner_kind==='group'?active.groups.includes(owner.owner_subject_id):owner.owner_kind===i.principal.subjectKind&&owner.owner_subject_id===i.principal.subjectId;
}
export async function bumpGovernance(s:TenantSession,ws:string):Promise<void>{
  await s.query('INSERT INTO fundacao.policy_epochs(tenant_id,workspace_id,revision) VALUES($1,$2,1) ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET revision=fundacao.policy_epochs.revision+1',[s.tenantId,ws]);
}
export async function governedTagDefinitions(s:TenantSession,ws:string):Promise<Map<string,TagRow>>{
  void ws;
  const rows=(await s.query<TagRow>('SELECT tag_key,definition,owner_subject_id,owner_kind,revision,propagation,created_at,updated_at FROM dados.governed_tags WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY tag_key LIMIT 1001',[s.tenantId,metastoreScope])).rows;
  if(rows.length>1000)throw new Refusal(429,'quota_exceeded');return new Map(rows.map(row=>[row.tag_key,row]));
}
/** Guided: user defined (and still alive) or system tag. Delete setting returns key to the group of common tags. */
export const isGovernedKey=(definitions:ReadonlyMap<string,unknown>,key:string)=>definitions.has(key)||isSystemTagKey(key);
/** Account and tag operations to a level. MANAGE includes ASSIGN; CREATE is account only. */
export const tagLevelOperations={MANAGE:['read','assign','write','delete','grant'],ASSIGN:['read','assign'],CREATE:['create']} as const;
/** Who has MANAGE tag (or account): creator, installation administrator or published rule. */
export async function canOnTag(s:TenantSession,i:ResolvedIdentity,policy:DecideOptions,row:Pick<TagRow,'tag_key'|'owner_subject_id'|'owner_kind'|'revision'>,operation:string,ctx:{requestId:string}):Promise<boolean>{
  if(!i.delegate&&row.owner_subject_id===i.principal.subjectId&&row.owner_kind===i.principal.subjectKind)return true;
  if(await isMetastoreAdmin(s,i))return true;
  const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'governed_tag',id:idOf(row.tag_key),version:String(row.revision)},operation,purpose:i.principal.purpose},ctx,policy);
  return decision.allow&&decision.rowFilterDigest===null;
}
export async function canCreateTags(s:TenantSession,i:ResolvedIdentity,policy:DecideOptions,ctx:{requestId:string}):Promise<boolean>{
  if(await isMetastoreAdmin(s,i))return true;
  const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'governed_tag',id:'account',version:'1'},operation:'create',purpose:i.principal.purpose},ctx,policy);
  return decision.allow&&decision.rowFilterDigest===null;
}
export async function checkTagAssignments(s:TenantSession,i:ResolvedIdentity,policy:DecideOptions,kind:string,id:string,assignments:TagAssignment[],ctx:{requestId:string},workspaceId=i.principal.workspaceId):Promise<void>{
  if(i.principal.tenantId!==s.tenantId)throw new Refusal(404,'not_found');
  const tags=await governedTagDefinitions(s,workspaceId);
  const before=(await s.query<{value:{tags:TagAssignment[]}}>("SELECT value FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4 AND section='tags'",[s.tenantId,workspaceId,kind,id])).rows[0]?.value.tags??[];
  const old=new Map(before.map(t=>[t.key,t])),next=new Map(assignments.map(t=>[t.key,t]));
  for(const key of new Set([...old.keys(),...next.keys()])){
    if(!validTagKey(key)||[...next.values()].some(t=>t.value!==undefined&&!validTagValue(t.value)))throw invalid('tags');
    const changed=digest(old.get(key)??null)!==digest(next.get(key)??null);
    const governed=tags.get(key);
    if(!changed)continue;
    const value=next.get(key);
    if(!governed){
      // `system.*` is written only by the server (certification); `class.*` and `ai.*` are applicable system tags with validated value.
      if(key.startsWith('system.'))continue;
      if(reservedPrefix.test(key)){if(!isSystemTagKey(key)||value&&!validSystemValue(key,value.value))throw invalid('tags');}
      continue;
    }
    if(!await canOnTag(s,i,policy,governed,'assign',ctx))throw new Refusal(403,'forbidden');
    // Only new assignments are validated: old values outside the list remain where they are.
    if(value&&governed.definition.allowedValues!==null&&governed.definition.allowedValues!==undefined&&!governed.definition.allowedValues.includes(value.value??''))throw invalid('tags');
  }
}
export async function checkLegacyTagAssignments(s:TenantSession,i:ResolvedIdentity,policy:DecideOptions,kind:string,id:string,labels:string[],ctx:{requestId:string},workspaceId=i.principal.workspaceId):Promise<void>{
  const old=(await s.query<{value:{tags:TagAssignment[]}}>("SELECT value FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4 AND section='tags'",[s.tenantId,workspaceId,kind,id])).rows[0]?.value.tags??[];
  const map=new Map(old.map(t=>[t.key,t]));await checkTagAssignments(s,i,policy,kind,id,[...labels.map(key=>map.get(key)??{key}),...old.filter(t=>t.key.startsWith('system.')&&!labels.includes(t.key))],ctx,workspaceId);
}
/** Catalog and schema pass the governing tags to the children (not to the columns). The closest parent wins; the tag of the object itself is never overwritten. */
export async function inheritedGovernedTags(s:TenantSession,ws:string,kind:string,id:string,own:ReadonlyArray<{key:string}>):Promise<Array<{key:string;value?:string;inheritedFrom:{kind:string;id:string}}>>{
  if(!['dataset','schema','volume','function','view'].includes(kind))return [];
  const parents=(await abacAncestors(s,ws,kind==='view'?'dataset':kind,id)).filter(a=>!a.startsWith('metastore:')&&a!==kind+':'+id);
  if(!parents.length)return [];
  const defs=await governedTagDefinitions(s,ws),rows=(await s.query<{resource_kind:string;resource_id:string;value:{tags:Array<{key:string;value?:string}>}}>("SELECT resource_kind,resource_id,value FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND section='tags' AND resource_kind||':'||resource_id=ANY($3::text[])",[s.tenantId,ws,parents])).rows;
  const taken=new Set(own.map(t=>t.key)),out=new Map<string,{key:string;value?:string;inheritedFrom:{kind:string;id:string}}>();
  for(const parent of parents){const row=rows.find(r=>r.resource_kind+':'+r.resource_id===parent);if(!row)continue;
    const at=parent.indexOf(':');
    for(const t of row.value.tags)if(isGovernedKey(defs,t.key)&&!taken.has(t.key))out.set(t.key,{key:t.key,...(t.value!==undefined?{value:t.value}:{}),inheritedFrom:{kind:parent.slice(0,at),id:parent.slice(at+1)}});}
  return [...out.values()];
}
/**
 * * Tag propagation: with the propagation linked in the tag definition, the table created or updated from another marked inherits the assignment (by registered lineage). It is the effect
 * of the system, not editing of person: does not require ASSIGN, never exchange value already placed in the derivative and only adds what is missing.
 */
export async function propagateGovernedTags(s:TenantSession,ws:string,derivedId:string,sourceIds:string[],actor:string):Promise<number>{
  if(!sourceIds.length)return 0;
  const propagating=new Set([...(await governedTagDefinitions(s,ws)).values()].filter(r=>r.propagation).map(r=>r.tag_key));
  if(!propagating.size)return 0;
  const sources=(await s.query<{resource_id:string;value:{tags:TagAssignment[]}}>("SELECT resource_id,value FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND section='tags' AND resource_kind='dataset' AND resource_id=ANY($3::text[]) ORDER BY resource_id",[s.tenantId,ws,sourceIds])).rows;
  const wanted=new Map<string,TagAssignment>();
  for(const row of sources)for(const t of row.value.tags)if(propagating.has(t.key)&&!wanted.has(t.key))wanted.set(t.key,t);
  if(!wanted.size)return 0;
  const own=(await s.query<{value:{tags:TagAssignment[]};revision:number}>("SELECT value,revision FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND section='tags' AND resource_kind='dataset' AND resource_id=$3",[s.tenantId,ws,derivedId])).rows[0];
  const current=own?.value.tags??[],have=new Set(current.map(t=>t.key)),add=[...wanted.values()].filter(t=>!have.has(t.key));
  if(!add.length||current.length+add.length>50)return 0;
  await s.query(`INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by) VALUES($1,$2,'dataset',$3,'tags',$4,1,$5)
    ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,section) DO UPDATE SET value=EXCLUDED.value,revision=fundacao.object_metadata.revision+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,[s.tenantId,ws,derivedId,JSON.stringify({tags:[...current,...add]}),actor]);
  return add.length;
}
const iso=(d?:Date|null)=>d?new Date(d).toISOString():null;
const view=(row:TagRow):GovernedTag=>({id:idOf(row.tag_key),key:row.tag_key,description:row.definition.description??null,allowedValues:row.definition.allowedValues??null,ownerSubjectId:row.owner_subject_id,revision:row.revision,system:false,propagation:row.propagation??false,createdAt:iso(row.created_at),updatedAt:iso(row.updated_at)});
const systemView=(key:string):GovernedTag=>{const t=systemTags.get(key)!;return {id:idOf(key),key,description:t.description,allowedValues:t.allowedValues,ownerSubjectId:null,revision:1,system:true,propagation:false,createdAt:null,updatedAt:null};};
export const systemGovernedTags=():GovernedTag[]=>[...systemTags.keys()].sort().map(systemView);
async function readable(s:TenantSession,i:ResolvedIdentity,policy:DecideOptions,row:TagRow,ctx:{requestId:string}){
  if(!i.delegate&&row.owner_subject_id===i.principal.subjectId&&row.owner_kind===i.principal.subjectKind||await isMetastoreAdmin(s,i))return true;
  const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'governed_tag',id:idOf(row.tag_key),version:String(row.revision)},operation:'read',purpose:i.principal.purpose},ctx,policy);
  return decision.allow;
}
const locationOf=async(s:TenantSession,ws:string,kind:string,id:string):Promise<{name:string;location:string}|null>=>{
  if(kind==='catalog')return {name:id,location:''};
  if(kind==='schema'){const [c,sc]=id.split('.');return {name:sc??id,location:c??''};}
  if(kind==='dataset'||kind==='column'){
    const ds=kind==='column'?id.split('#')[0]!:id,r=(await s.query<{catalog_name:string;schema_name:string;table_name:string}>('SELECT catalog_name,schema_name,table_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[s.tenantId,ws,ds])).rows[0];
    if(!r)return null;return kind==='column'?{name:id.split('#')[1]??id,location:`${r.catalog_name}.${r.schema_name}.${r.table_name}`}:{name:r.table_name,location:`${r.catalog_name}.${r.schema_name}`};
  }
  if(kind==='volume'){const r=(await s.query<{catalog_name:string;schema_name:string;name:string}>('SELECT catalog_name,schema_name,name FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL',[s.tenantId,ws,id])).rows[0];return r?{name:r.name,location:`${r.catalog_name}.${r.schema_name}`}:null;}
  if(kind==='function'){const p=id.split('.');return {name:p[2]??id,location:p.slice(0,2).join('.')};}
  return {name:id,location:''};
};
export function createGovernedTagsService(policy:DecideOptions){
  async function load(s:TenantSession,id:string):Promise<TagRow|undefined>{
    return [...(await governedTagDefinitions(s,metastoreScope)).values()].find(r=>idOf(r.tag_key)===id);
  }
  return {
  async list(s:TenantSession,i:ResolvedIdentity,ctx:{requestId:string},filter:{type?:'all'|'system'|'user';q?:string}={}){
    if(i.principal.tenantId!==s.tenantId)throw new Refusal(404,'not_found');
    const items:GovernedTag[]=[],type=filter.type??'user';
    if(type!=='system')for(const row of (await governedTagDefinitions(s,i.principal.workspaceId)).values())if(await readable(s,i,policy,row,ctx))items.push(view(row));
    if(type!=='user')items.push(...systemGovernedTags());
    const q=filter.q?.toLowerCase();
    return {items:items.filter(t=>!q||t.key.toLowerCase().includes(q)||(t.description??'').toLowerCase().includes(q)).slice(0,1000)};
  },
  async byKey(s:TenantSession,i:ResolvedIdentity,key:string,ctx:{requestId:string}):Promise<GovernedTag|null>{
    if(isSystemTagKey(key))return systemView(key);
    const row=(await governedTagDefinitions(s,i.principal.workspaceId)).get(key);
    return row&&await readable(s,i,policy,row,ctx)?view(row):null;
  },
  async get(s:TenantSession,i:ResolvedIdentity,id:string,page:{limit?:number;cursor?:string},ctx:{requestId:string}):Promise<GovernedTagDetail>{
    if(i.principal.tenantId!==s.tenantId)throw new Refusal(404,'not_found');
    const sys=[...systemTags.keys()].find(k=>idOf(k)===id),row=sys?undefined:await load(s,id);
    if(!sys&&(!row||!await readable(s,i,policy,row,ctx)))throw new Refusal(404,'not_found');
    const key=sys??row!.tag_key,base=sys?systemView(sys):view(row!),limit=Math.min(Math.max(page.limit??50,1),200);
    const admin=await isMetastoreAdmin(s,i),ws=i.principal.workspaceId,items:TaggedAsset[]=[];
    let after=['',''];if(page.cursor){try{after=JSON.parse(Buffer.from(page.cursor,'base64url').toString('utf8')) as string[];}catch{throw invalid('cursor');}if(!Array.isArray(after)||after.length!==2||after.some(x=>typeof x!=='string'))throw invalid('cursor');}
    let nextCursor:string|null=null,scanned=0;
    while(items.length<=limit&&scanned<20){
      const rows=(await s.query<{resource_kind:string;resource_id:string;tag:{key:string;value?:string}}>(`SELECT resource_kind,resource_id,tag FROM fundacao.object_metadata m CROSS JOIN LATERAL jsonb_array_elements(m.value->'tags') tag
        WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.section='tags' AND tag->>'key'=$3 AND (m.resource_kind,m.resource_id)>($4,$5) ORDER BY m.resource_kind,m.resource_id LIMIT 200`,[s.tenantId,ws,key,after[0],after[1]])).rows;
      scanned++;
      for(const r of rows){
        after=[r.resource_kind,r.resource_id];
        const place=await locationOf(s,ws,r.resource_kind,r.resource_id);if(!place)continue;
        if(!admin){
          const target=r.resource_kind==='column'?{kind:'dataset',id:r.resource_id.split('#')[0]!}:{kind:r.resource_kind,id:r.resource_id};
          const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws,kind:target.kind,id:target.id,version:'current'},operation:'read',purpose:i.principal.purpose},ctx,policy);
          if(!decision.allow)continue;
        }
        items.push({kind:r.resource_kind,id:r.resource_id,...place,value:r.tag.value??null});
        if(items.length>limit)break;
      }
      if(rows.length<200||items.length>limit)break;
    }
    if(items.length>limit){items.length=limit;const last=items[limit-1]!;nextCursor=Buffer.from(JSON.stringify([last.kind,last.id])).toString('base64url');}
    return {...base,taggedAssets:{items,nextCursor}};
  },
  async save(s:TenantSession,i:ResolvedIdentity,raw:unknown,expected:number|null,key:string,ctx:{requestId:string}):Promise<GovernedTag>{
    if(!isValid('GovernedTagRequest',raw))throw invalid();const body=raw as GovernedTagRequest;
    if(!validTagKey(body.key)||reservedPrefix.test(body.key)||isSystemTagKey(body.key))throw invalid('key');
    const values=body.allowedValues??null;
    if(values&&(new Set(values).size!==values.length||values.some(v=>v.length<1||!validTagValue(v))))throw invalid('allowedValues');
    if(i.principal.tenantId!==s.tenantId)throw new Refusal(404,'not_found');
    assertIdempotencyKey(key);const ws=i.principal.workspaceId;
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${metastoreScope}`]);
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`governed-tag/${s.tenantId}/${metastoreScope}/${body.key}`]);
    const definitions=await governedTagDefinitions(s,ws),prior=definitions.get(body.key);
    const allowed=prior?await canOnTag(s,i,policy,prior,'write',ctx):await canCreateTags(s,i,policy,ctx);
    if(!allowed){
      await record(s,{principal:i.principal,operation:'governed-tag.save',resource:{kind:'governed_tag',id:idOf(body.key)},decision:'denied',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,policy.versionKey),requestId:ctx.requestId,payload:{}});throw new Refusal(403,'forbidden');
    }
    const hash=digest({ws,body,expected}),operation='governed-tag.save';
    const receipt=await beginIdempotent<GovernedTag>(s,i.principal.subjectId,operation,key,hash);if(receipt.replay)return receipt.replay;
    if(!prior&&definitions.size>=1000)throw new Refusal(429,'quota_exceeded');
    if(prior&&expected===null)throw new Refusal(409,'revision_conflict',[],{errorClass:'catalog',message:'ALREADY_EXISTS: A governed tag with this name already exists in this account. Choose a different name, or use the existing tag.'});
    if((prior?.revision??null)!==expected)throw new Refusal(409,'revision_conflict');
    for(const subject of body.assignTo??[])if(!await workspaceActorExists(s,ws,subject.kind,subject.id))throw invalid('assignTo');
    // Changing the list of values is always accepted: assignments outside the new list stay; only new ones are validated.
    const revision=(prior?.revision??0)+1,stored={...body,allowedValues:values,description:body.description??prior?.definition.description,assignTo:body.assignTo??prior?.definition.assignTo??[]};
    const propagation=body.propagation??prior?.propagation??false;
    await s.query(`INSERT INTO dados.governed_tags(tenant_id,workspace_id,tag_key,definition,owner_subject_id,owner_kind,revision,propagation) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(tenant_id,workspace_id,tag_key) DO UPDATE SET definition=EXCLUDED.definition,propagation=EXCLUDED.propagation,updated_at=clock_timestamp(),
        -- Recriar uma tag apagada é uma tag nova: novo dono e nova data, sem voltar a revisão.
        revision=CASE WHEN dados.governed_tags.deleted_at IS NULL THEN EXCLUDED.revision ELSE dados.governed_tags.revision+1 END,
        owner_subject_id=CASE WHEN dados.governed_tags.deleted_at IS NULL THEN dados.governed_tags.owner_subject_id ELSE EXCLUDED.owner_subject_id END,
        owner_kind=CASE WHEN dados.governed_tags.deleted_at IS NULL THEN dados.governed_tags.owner_kind ELSE EXCLUDED.owner_kind END,
        created_at=CASE WHEN dados.governed_tags.deleted_at IS NULL THEN dados.governed_tags.created_at ELSE clock_timestamp() END,
        deleted_at=NULL`,[s.tenantId,metastoreScope,body.key,JSON.stringify(stored),prior?.owner_subject_id??i.principal.subjectId,prior?.owner_kind??i.principal.subjectKind,revision,propagation]);
    const subjects=new Map([...(prior?.definition.assignTo??[]),...(body.assignTo??[])].map(p=>[p.kind+'/'+p.id,p]));
    for(const subject of subjects.values())await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{workspaceId:metastoreScope,policyId:'assign-'+digest({key:body.key,subject}).slice(7),subject,resource:{kind:'governed_tag',id:idOf(body.key)},operations:[...tagLevelOperations.ASSIGN],...(body.assignTo?.some(p=>p.kind===subject.kind&&p.id===subject.id)?{}:{expiresAt:new Date(0)})});
    await bumpGovernance(s,metastoreScope);
    await record(s,{principal:i.principal,operation:'governed-tag.save',resource:{kind:'governed_tag',id:idOf(body.key)},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{revision,digest:hash}});
    const fresh=(await governedTagDefinitions(s,ws)).get(body.key)!;
    const result=view(fresh);
    await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
  },
  /** DROP: the key and values stay on objects such as common tag; policy that used closed fault (UC_ABAC_UNKNOWN_TAG_POLICY). */
  async remove(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,ctx:{requestId:string}):Promise<GovernedTag>{
    assertIdempotencyKey(key);
    if(i.principal.tenantId!==s.tenantId)throw new Refusal(404,'not_found');
    if([...systemTags.keys()].some(k=>idOf(k)===id))throw new Refusal(403,'forbidden');
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${metastoreScope}`]);
    const prior=await load(s,id);if(!prior||!await readable(s,i,policy,prior,ctx))throw new Refusal(404,'not_found');
    const hash=digest({id,expected}),operation='governed-tag.delete';
    const receipt=await beginIdempotent<GovernedTag>(s,i.principal.subjectId,operation,key,hash);if(receipt.replay)return receipt.replay;
    if(!await canOnTag(s,i,policy,prior,'delete',ctx))throw new Refusal(403,'forbidden');
    if(prior.revision!==expected)throw new Refusal(409,'revision_conflict');
    const revision=prior.revision+1;
    await s.query('UPDATE dados.governed_tags SET deleted_at=clock_timestamp(),revision=$4,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND tag_key=$3',[s.tenantId,metastoreScope,prior.tag_key,revision]);
    await bumpGovernance(s,metastoreScope);
    await record(s,{principal:i.principal,operation:'governed-tag.delete',resource:{kind:'governed_tag',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,policy.versionKey),requestId:ctx.requestId,payload:{revision}});
    const result=view({...prior,revision});await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
  },
};}
