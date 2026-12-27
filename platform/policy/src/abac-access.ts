// ABAC access policies (DAT-102): GRANT grants privileges over models, services and agents by tag; DENY blocks MANAGE ACCESS CONTROL.
// The Data team owns policy definitions in dados.data_policies. Evaluate them here so decide and the permissions service stay independent of Catalog.
import type { TenantSession } from '@datacube/db';
import { expandNestedGroups } from './nested-groups.ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { findMemberships } from '@datacube/identity';
import { digest } from '@datacube/contracts-ts';

export type TagCondition = {op:'true'}|{op:'tag';key:string;value?:string}|{op:'and'|'or';left:TagCondition;right:TagCondition}|{op:'not';value:TagCondition};
export function evalTagCondition(c:TagCondition|undefined|null,tags:ReadonlyMap<string,string|null>):boolean{
  if(!c||c.op==='true')return true;
  if(c.op==='tag')return c.value===undefined?tags.has(c.key):tags.get(c.key)===c.value;
  if(c.op==='not')return !evalTagCondition(c.value,tags);
  return c.op==='and'?evalTagCondition(c.left,tags)&&evalTagCondition(c.right,tags):evalTagCondition(c.left,tags)||evalTagCondition(c.right,tags);
}
/** GRANT privileges in `decide` operations. */
export const grantOperations:Readonly<Record<string,readonly string[]>>={EXECUTE:['execute','read'],'APPLY TAG':['apply_tag'],'READ METADATA':['read_metadata','read'],'READ VOLUME':['read'],'WRITE VOLUME':['write'],MANAGE:['read','execute','write','delete','publish','grant']};
/** GRANT forType -> Datacube resource types. */
export const grantResourceKinds:Readonly<Record<string,readonly string[]>>={model:['model'],model_service:['model_service','serving_endpoint'],model_provider_service:['provider','model_provider'],agent_service:['tess_agent'],mcp_service:['mcp_service'],skill:['skill']};
/** DENY forType -> resource types. */
export const denyResourceKinds:Readonly<Record<string,readonly string[]>>={table:['dataset'],volume:['volume'],model:['model'],function:['function'],secret:['secret'],schema:['schema'],catalog:['catalog']};
type Principals=Array<string|{kind:string;id:string}>|undefined;
interface AbacRow{policy_id:string;revision:number;securable_kind:string;securable_id:string;definition:{type:'grant'|'deny';forType?:string;privileges?:string[];toPrincipals?:Principals;exceptPrincipals?:Principals};executable:{tagCondition?:TagCondition}}
export function principalApplies(values:Principals,subject:{id:string;kind:string;groups:readonly string[]},fallback:boolean):boolean{
  if(!values?.length)return fallback;
  return values.some(p=>typeof p==='string'?['all','*','account users'].includes(p)||p===subject.id||subject.groups.includes(p):p.kind==='group'?subject.groups.includes(p.id):p.kind===subject.kind&&p.id===subject.id);
}
export async function abacAncestors(s:TenantSession,ws:string,kind:string,id:string):Promise<string[]>{
  const out=['metastore:'+s.tenantId];
  const parts=id.split('.');
  if(kind==='dataset'){
    const r=(await s.query<{catalog_name:string;schema_name:string}>('SELECT catalog_name,schema_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[s.tenantId,ws,id])).rows[0];
    if(r)out.push('catalog:'+r.catalog_name,`schema:${r.catalog_name}.${r.schema_name}`);
  }else if(kind==='schema'&&parts.length===2)out.push('catalog:'+parts[0]);
  else if(kind==='catalog'){/* only the metastore */}
  else if(kind==='volume'){
    const r=(await s.query<{catalog_name:string;schema_name:string}>('SELECT catalog_name,schema_name FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3',[s.tenantId,ws,id])).rows[0];
    if(r)out.push('catalog:'+r.catalog_name,`schema:${r.catalog_name}.${r.schema_name}`);
  }else if(parts.length===3)out.push('catalog:'+parts[0],`schema:${parts[0]}.${parts[1]}`);
  return out;
}
async function resourceTags(s:TenantSession,ws:string,kind:string,id:string,ancestors:string[]):Promise<Map<string,string|null>>{
  const rows=(await s.query<{resource_kind:string;resource_id:string;value:{tags:Array<{key:string;value?:string}>}}>("SELECT resource_kind,resource_id,value FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND section='tags' AND resource_kind||':'||resource_id=ANY($3::text[])",[s.tenantId,ws,[kind+':'+id,...ancestors]])).rows;
  const tags=new Map<string,string|null>();
  // The nearest wins: ancestors first (metastore, catalog, schema), then the resource itself.
  const order=[...ancestors,kind+':'+id];
  for(const key of order)for(const row of rows.filter(r=>r.resource_kind+':'+r.resource_id===key))for(const t of row.value.tags)tags.set(t.key,t.value??null);
  return tags;
}
async function load(s:TenantSession,ws:string,type:'grant'|'deny',ancestors:string[]):Promise<AbacRow[]>{
  return (await s.query<AbacRow>(`SELECT policy_id,revision,securable_kind,securable_id,definition,executable FROM dados.data_policies WHERE tenant_id=$1 AND (workspace_id=$2 OR workspace_id='metastore' AND securable_kind='metastore')
    AND deleted_at IS NULL AND definition->>'type'=$3 AND securable_kind||':'||securable_id=ANY($4::text[]) ORDER BY securable_kind,securable_id,policy_id LIMIT 1001`,[s.tenantId,ws,type,ancestors])).rows;
}
const subjectsOf=async(s:TenantSession,i:ResolvedIdentity)=>[{id:i.principal.subjectId,kind:i.principal.subjectKind,groups:await expandNestedGroups(s,i.principal.workspaceId,i.principal.groups)},...(i.delegate?[{id:i.delegate.subjectId,kind:'service',groups:await expandNestedGroups(s,i.principal.workspaceId,i.delegate.groups)}]:[])];
/** GRANT per tag grants `operation` to those who are in TO and outside EXCEPT, if the feature marries the condition. With delegation, both subjects need to be covered. */
export async function abacGrantAllows(s:TenantSession,i:ResolvedIdentity,ws:string,kind:string,id:string,operation:string):Promise<boolean>{
  const forTypes=Object.entries(grantResourceKinds).filter(([,kinds])=>kinds.includes(kind)).map(([t])=>t);
  if(!forTypes.length)return false;
  const ancestors=await abacAncestors(s,ws,kind,id),rows=(await load(s,ws,'grant',ancestors)).filter(r=>forTypes.includes(r.definition.forType??''));
  if(!rows.length)return false;
  const tags=await resourceTags(s,ws,kind,id,ancestors);
  return (await subjectsOf(s,i)).every(subject=>rows.some(r=>(r.definition.privileges??[]).some(p=>grantOperations[p]?.includes(operation))&&principalApplies(r.definition.toPrincipals,subject,false)&&!principalApplies(r.definition.exceptPrincipals,subject,false)&&evalTagCondition(r.executable.tagCondition,tags)));
}
export async function isInstallationAdmin(s:TenantSession,i:ResolvedIdentity):Promise<boolean>{
  if(i.delegate)return false;
  return (await findMemberships(s,i.principal.subjectId,process.env.DATACUBE_DEFAULT_WORKSPACE??'default')).some(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind&&m.groups.includes('admin'));
}
/** DENY MANAGE ACCESS CONTROL: wins any grant and owner; the metastore administrator is free. */
export async function abacDeniesAccessControl(s:TenantSession,i:ResolvedIdentity,ws:string,kind:string,id:string):Promise<boolean>{
  const forTypes=Object.entries(denyResourceKinds).filter(([,kinds])=>kinds.includes(kind)).map(([t])=>t);
  if(!forTypes.length)return false;
  const ancestors=await abacAncestors(s,ws,kind,id),own=kind+':'+id;
  // The catalog and schema are also DENY (forType catalog/schema) features when the target is itself.
  const rows=(await load(s,ws,'deny',[...ancestors,own])).filter(r=>forTypes.includes(r.definition.forType??''));
  if(!rows.length||await isInstallationAdmin(s,i))return false;
  const tags=await resourceTags(s,ws,kind,id,ancestors);
  return (await subjectsOf(s,i)).some(subject=>rows.some(r=>principalApplies(r.definition.toPrincipals,subject,false)&&!principalApplies(r.definition.exceptPrincipals,subject,false)&&evalTagCondition(r.executable.tagCondition,tags)));
}

/** Internal reference to durable authority. It carries no request identity, token or session. */
export interface AccessControlSubject {tenantId:string;workspaceId:string;subjectId:string;subjectKind:'human'|'service'}
/**
 * * Revalidates authority of those who published a Share without manufacturing ResolvedIdentity or renewing credentials.
 * Groups always come from current membership. The stamp includes only the subject and the ABAC relevant to the target.
 */
export async function accessControlSubjectState(s:TenantSession,actor:AccessControlSubject,kind:string,id:string):Promise<{denied:boolean;stamp:string;groups:string[]}>{
 if(actor.tenantId!==s.tenantId)return {denied:true,stamp:digest('foreign-subject'),groups:[]};
 const member=(await findMemberships(s,actor.subjectId,actor.workspaceId)).find(m=>m.subjectKind===actor.subjectKind);
 if(!member||member.state!=='active')return {denied:true,stamp:digest({actor,membership:member??null}),groups:[]};
 const groups=await expandNestedGroups(s,actor.workspaceId,member.groups);
 const admin=(await findMemberships(s,actor.subjectId,process.env.DATACUBE_DEFAULT_WORKSPACE??'default')).find(m=>m.subjectKind===actor.subjectKind);
 const administrator=admin?.state==='active'&&admin.groups.includes('admin');
 const forTypes=Object.entries(denyResourceKinds).filter(([,kinds])=>kinds.includes(kind)).map(([t])=>t);
 const ancestors=await abacAncestors(s,actor.workspaceId,kind,id),own=kind+':'+id;
 const loaded=forTypes.length?await load(s,actor.workspaceId,'deny',[...ancestors,own]):[];
 const rows=loaded.filter(r=>forTypes.includes(r.definition.forType??''));
 const tags=await resourceTags(s,actor.workspaceId,kind,id,ancestors);
 const overflow=loaded.length>1000;
 const denied=overflow||!administrator&&rows.some(r=>principalApplies(r.definition.toPrincipals,{id:actor.subjectId,kind:actor.subjectKind,groups},false)
  &&!principalApplies(r.definition.exceptPrincipals,{id:actor.subjectId,kind:actor.subjectKind,groups},false)&&evalTagCondition(r.executable.tagCondition,tags));
 const stamp=digest({actor,member,groups:[...groups].sort(),admin:admin??null,policies:rows,tags:[...tags].sort(([a],[b])=>a.localeCompare(b)),overflow});
 return {denied,stamp,groups};
}
