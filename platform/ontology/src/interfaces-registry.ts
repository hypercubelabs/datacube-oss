import { createHash } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent,finishIdempotent,Denied,hidden } from '@datacube/catalog';
import { Refusal,digest,isValid,assertValid } from '@datacube/contracts-ts';
import type { OntologyColumn,ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import {workspaceAdminIdentity} from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { indexUpsert, indexRemoveMany } from '@datacube/search';
import { interfaceIndexEntry } from './search.ts';
import { searchVolume } from '@datacube/volumes';
import {lockJoinWorkspace} from './projection.ts';
import { loadHeads,loadType } from './model.ts';
import { canReadType } from './query.ts';
import { assertOntologyColumn } from './rich-columns.ts';
import { listOptions,listPage } from './pagination.ts';
import type {ListOptions} from './pagination.ts';
import { authorize,policyRef } from './runtime.ts';
import type {Runtime,OntologyContext} from './runtime.ts';

export type InterfaceSpec={id:string;displayName:string;description?:string;properties:{column:OntologyColumn;required:boolean}[];links:{name:string;target:ResourceRef;cardinality:'one'|'many';required:boolean}[];actions:{name:string;parameters:{column:OntologyColumn;required:boolean}[];required:boolean}[]};
export type InterfaceValue=InterfaceSpec & {ref:ResourceRef;revision:number;createdAt:string;updatedAt:string;archived?:boolean;lifecycleRevision?:number;canArchive?:boolean};
type Row={interface_id:string;version_no:number;definition:InterfaceSpec;definition_digest:string;created_by:string;created_at:Date};
const invalid=(field:string)=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const pattern=/^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const cols='interface_id,version_no,definition,definition_digest,created_by,created_at';
export async function loadInterface(s:TenantSession,ws:string,id:string,version?:string,includeArchived=false):Promise<Row|null>{
  let v:number|undefined;
  if(version!==undefined){const m=/^v([1-9][0-9]{0,8})$/.exec(version);if(!m)return null;v=Number(m[1]);}
  return (await s.query<Row>(`SELECT ${cols} FROM ontologia.object_interface_versions v WHERE tenant_id=$1 AND workspace_id=$2 AND interface_id=$3 ${includeArchived?'':`AND NOT EXISTS(SELECT 1 FROM ontologia.object_interface_lifecycle l WHERE l.tenant_id=v.tenant_id AND l.workspace_id=v.workspace_id AND l.interface_id=v.interface_id AND l.archived_at IS NOT NULL)`} ${v===undefined?'':'AND version_no=$4'} ORDER BY version_no DESC LIMIT 1`,v===undefined?[s.tenantId,ws,id]:[s.tenantId,ws,id,v])).rows[0]??null;
}
async function view(rt:Runtime,s:TenantSession,i:ResolvedIdentity,row:Row):Promise<InterfaceValue>{
  const ws=i.principal.workspaceId,first=await loadInterface(s,ws,row.interface_id,'v1',true),life=await lifecycle(s,ws,row.interface_id);
  const canArchive=await ownsInterface(s,i,first??row);
  return assertValid('ObjectInterface',{...row.definition,ref:{tenantId:s.tenantId,workspaceId:ws,kind:'object-interface',id:row.interface_id,version:`v${row.version_no}`},revision:row.version_no,archived:!!life.archived_at,lifecycleRevision:life.revision,canArchive,createdAt:(first??row).created_at.toISOString(),updatedAt:row.created_at.toISOString()}) as InterfaceValue;
}
async function refsVisible(rt:Runtime,s:TenantSession,i:ResolvedIdentity,spec:InterfaceSpec,ctx:OntologyContext,restoringId?:string):Promise<boolean>{
  const ws=i.principal.workspaceId;
  const columns=[...spec.properties.map(p=>p.column),...spec.actions.flatMap(a=>a.parameters.map(p=>p.column))];
  for(const column of columns)if(column.type==='media'||column.type==='attachment')for(const ref of column.allowedVolumeIds)if(ref.tenantId!==s.tenantId||ref.workspaceId!==ws||ref.kind!=='volume'||!await searchVolume(s,i,ref.id,ctx,{...rt.policy,now:rt.now}))return false;
  for(const link of spec.links){const ref=link.target;if(ref.tenantId!==s.tenantId||ref.workspaceId!==ws||!/^v[1-9][0-9]*$/.test(ref.version))return false;
    if(ref.kind==='object-type'){if(!await loadType(s,ws,ref.id,Number(ref.version.slice(1)))||!await canReadType(rt,s,i,ref.id,ctx))return false;}
    else if(ref.kind==='object-interface'){const row=await loadInterface(s,ws,ref.id,ref.version,ref.id===restoringId);if(!row||await authorize(rt,s,i,ref,'read',ctx) instanceof Denied)return false;}
    else return false;
  }
  return true;
}
function validate(input:unknown):InterfaceSpec{
  if(input&&typeof input==='object'&&'id' in input&&typeof input.id==='string'&&!pattern.test(input.id))throw new Refusal(400,'invalid_schema',[{field:'id',reason:'invalid'}],{message:'Use an API name beginning with a letter, followed by letters, numbers or underscores (up to 64 characters).'});
  if(!isValid('ObjectInterfaceRequest',input))throw invalid('body');
  const body=input as InterfaceSpec;if(!pattern.test(body.id)||!body.displayName.trim())throw invalid('id');
  for(const group of [body.properties.map(p=>p.column.name),body.links.map(l=>l.name),body.actions.map(a=>a.name)])if(group.some(name=>!pattern.test(name))||new Set(group).size!==group.length)throw invalid('members');
  for(const p of body.properties)assertOntologyColumn(p.column);
  for(const action of body.actions){const names=action.parameters.map(p=>p.column.name);if(names.some(name=>!pattern.test(name))||new Set(names).size!==names.length)throw invalid('actions');for(const param of action.parameters)assertOntologyColumn(param.column);}
  return body;
}
export async function getInterface(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,ctx:OntologyContext,version?:string):Promise<InterfaceValue|Denied>{
  const ws=i.principal.workspaceId,row=await loadInterface(s,ws,id,version);if(!row)return hidden();
  const decision=await authorize(rt,s,i,policyRef(s,ws,'object-interface',id,`v${row.version_no}`),'read',ctx);if(decision instanceof Denied)return decision;
  return await refsVisible(rt,s,i,row.definition,ctx)?view(rt,s,i,row):hidden();
}
export async function listInterfaces(rt:Runtime,s:TenantSession,i:ResolvedIdentity,opts:ListOptions&{archived?:boolean},ctx:OntologyContext):Promise<{items:InterfaceValue[];nextCursor:string|null}>{
  listOptions(opts);const ws=i.principal.workspaceId;
  const rows=(await s.query<Row>(`SELECT DISTINCT ON(interface_id) ${cols} FROM ontologia.object_interface_versions v WHERE tenant_id=$1 AND workspace_id=$2 AND EXISTS(SELECT 1 WHERE COALESCE((SELECT archived_at IS NOT NULL FROM ontologia.object_interface_lifecycle l WHERE l.tenant_id=v.tenant_id AND l.workspace_id=v.workspace_id AND l.interface_id=v.interface_id),false)=$3) ORDER BY interface_id,version_no DESC`,[s.tenantId,ws,opts.archived===true])).rows;
  const visible:{row:Row;policy:string}[]=[];
  for(const row of rows){const decision=await authorize(rt,s,i,policyRef(s,ws,'object-interface',row.interface_id,`v${row.version_no}`),'read',ctx);if(!(decision instanceof Denied)&&(!opts.archived||await ownsInterface(s,i,(await loadInterface(s,ws,row.interface_id,'v1',true))!))&&await refsVisible(rt,s,i,row.definition,ctx,opts.archived?row.interface_id:undefined))visible.push({row,policy:decision.policyVersion});}
  const page=listPage(rt,s,i,opts,{u:'interface-list',p:digest(visible.map(v=>v.policy)),m:digest({archived:opts.archived===true,rows:await Promise.all(visible.map(async v=>[v.row.interface_id,v.row.version_no,(await lifecycle(s,ws,v.row.interface_id)).revision]))})});
  return assertValid('ObjectInterfacePage',{items:await Promise.all(visible.slice(page.offset,page.offset+page.limit).map(v=>view(rt,s,i,v.row))),nextCursor:page.next(visible.length>page.offset+page.limit)}) as {items:InterfaceValue[];nextCursor:string|null};
}
export async function saveInterface(rt:Runtime,s:TenantSession,i:ResolvedIdentity,input:unknown,expected:number|null,id:string|null,key:string,ctx:OntologyContext):Promise<InterfaceValue|Denied>{
  const body=validate(input),{principal}=i,ws=principal.workspaceId;
  if(id!==null&&(body.id!==id||!Number.isSafeInteger(expected)||expected!<1))throw invalid('if-match');
  if(id!==null&&!await loadInterface(s,ws,id))return hidden();
  const decision=await authorize(rt,s,i,policyRef(s,ws,'object-interface',body.id),id===null?'create':'write',ctx,id===null?()=>new Denied(403,'forbidden'):hidden);if(decision instanceof Denied)return decision;
  const op=id===null?'ontology.interface.create':'ontology.interface.version',hash=digest({ws,body,expected});
  await lockJoinWorkspace(s,ws);
  const started=await beginIdempotent<InterfaceValue>(s,principal.subjectId,op,key,hash);
  if(started.replay)return getInterface(rt,s,i,body.id,ctx,started.replay.ref.version);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`ontology-interface\n${s.tenantId}\n${ws}\n${body.id}`]);
  const raw=await loadInterface(s,ws,body.id,undefined,true);
  if(raw&&(await lifecycle(s,ws,body.id)).archived_at)return hidden();
  if(!await refsVisible(rt,s,i,body,ctx))return hidden();
  const current=raw;
  if((current?.version_no??null)!==expected)throw new Refusal(409,'revision_conflict');
  const version=(current?.version_no??0)+1, hashDefinition=digest(body);
  const row=(await s.query<Row>(`INSERT INTO ontologia.object_interface_versions(tenant_id,workspace_id,interface_id,version_no,definition,definition_digest,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING ${cols}`,[s.tenantId,ws,body.id,version,JSON.stringify(body),hashDefinition,principal.subjectId])).rows[0]!;
  if(expected===null)await publishPolicy(s,{actor:principal,requestId:ctx.requestId},{policyId:`owner-interface-${createHash('sha256').update(`${ws}\n${body.id}`).digest('hex').slice(0,40)}`,workspaceId:ws,subject:{kind:principal.subjectKind,id:principal.subjectId},resource:{kind:'object-interface',id:body.id},operations:['read','write','grant']});
  await record(s,{principal,operation:op,resource:{kind:'object-interface',id:body.id,version:`v${version}`},decision:'allowed',policyVersion:decision.policyVersion,requestId:ctx.requestId,payload:{definition:hashDefinition}});
  // The search finds the interface by name; archive takes it from the index and restore returns (setInterfaceArchived).
  await indexUpsert(s,interfaceIndexEntry(ws,row));
  const result=await view(rt,s,i,row);await finishIdempotent(s,principal.subjectId,op,key,hash,result);return result;
}


type Lifecycle={revision:number;archived_at:Date|null;archived_by:string|null};
async function lifecycle(s:TenantSession,ws:string,id:string):Promise<Lifecycle>{return (await s.query<Lifecycle>('SELECT revision,archived_at,archived_by FROM ontologia.object_interface_lifecycle WHERE tenant_id=$1 AND workspace_id=$2 AND interface_id=$3',[s.tenantId,ws,id])).rows[0]??{revision:1,archived_at:null,archived_by:null};}
async function ownsInterface(s:TenantSession,i:ResolvedIdentity,first:Row):Promise<boolean>{return !i.delegate&&!i.principal.delegatedSubjectId&&((i.principal.subjectKind==='human'&&first.created_by===i.principal.subjectId)||!!await workspaceAdminIdentity(s,i,i.principal.workspaceId));}
export async function setInterfaceArchived(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,input:unknown,key:string,ctx:OntologyContext):Promise<InterfaceValue|Denied>{
 if(!isValid('InterfaceLifecycleCommand',input))throw invalid('body');
 const body=input as {archived:boolean;expectedRevision:number;expectedLifecycleRevision:number},ws=i.principal.workspaceId;
 await lockJoinWorkspace(s,ws);
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`ontology-interface\n${s.tenantId}\n${ws}\n${id}`]);
 const row=await loadInterface(s,ws,id,undefined,true),first=await loadInterface(s,ws,id,'v1',true);if(!row||!first)return hidden();
 const decision=await authorize(rt,s,i,policyRef(s,ws,'object-interface',id),'read',ctx);if(decision instanceof Denied)return decision;
 if(!await ownsInterface(s,i,first))return new Denied(403,'forbidden');
 const life=await lifecycle(s,ws,id),op='ontology.interface.lifecycle',hash=digest({ws,id,body}),started=await beginIdempotent<InterfaceValue>(s,i.principal.subjectId,op,key,hash);
 if(started.replay){if(started.replay.lifecycleRevision!==life.revision||!!life.archived_at!==body.archived)throw new Refusal(409,'revision_conflict');return view(rt,s,i,row);}
 if(row.version_no!==body.expectedRevision||life.revision!==body.expectedLifecycleRevision||!!life.archived_at===body.archived)throw new Refusal(409,'revision_conflict');
 if(body.archived){
  const types=await loadHeads(s,ws);
  const used=types.some(t=>t.definition.interfaceImplementations?.some(v=>v.interface.id===id));
  const linked=(await s.query<{definition:InterfaceSpec}>(`SELECT definition FROM ontologia.object_interface_versions v WHERE tenant_id=$1 AND workspace_id=$2 AND interface_id<>$3 AND NOT EXISTS(SELECT 1 FROM ontologia.object_interface_lifecycle l WHERE l.tenant_id=v.tenant_id AND l.workspace_id=v.workspace_id AND l.interface_id=v.interface_id AND l.archived_at IS NOT NULL)`,[s.tenantId,ws,id])).rows.some(v=>v.definition.links.some(l=>l.target.kind==='object-interface'&&l.target.id===id));
  if(used||linked)throw new Refusal(409,'invalid_transition',[{field:'dependents',reason:'conflict'}]);
 }else {
  const versions=(await s.query<{definition:InterfaceSpec}>('SELECT definition FROM ontologia.object_interface_versions WHERE tenant_id=$1 AND workspace_id=$2 AND interface_id=$3',[s.tenantId,ws,id])).rows;
  for(const v of versions)if(!await refsVisible(rt,s,i,v.definition,ctx,id))return hidden();
 }
 await s.query(`INSERT INTO ontologia.object_interface_lifecycle(tenant_id,workspace_id,interface_id,revision,archived_at,archived_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,workspace_id,interface_id) DO UPDATE SET revision=EXCLUDED.revision,archived_at=EXCLUDED.archived_at,archived_by=EXCLUDED.archived_by`,[s.tenantId,ws,id,life.revision+1,body.archived?rt.now():null,body.archived?i.principal.subjectId:null]);
 if(body.archived)await indexRemoveMany(s,{workspaceId:ws,kind:'object-interface',ids:[id]});else await indexUpsert(s,interfaceIndexEntry(ws,row));
 await record(s,{principal:i.principal,operation:body.archived?'ontology.interface.archived':'ontology.interface.restored',resource:{kind:'object-interface',id,version:`v${row.version_no}`},decision:'allowed',policyVersion:decision.policyVersion,requestId:ctx.requestId,payload:{revision:life.revision+1}});
 const result=await view(rt,s,i,row);await finishIdempotent(s,i.principal.subjectId,op,key,hash,result);return result;
}
