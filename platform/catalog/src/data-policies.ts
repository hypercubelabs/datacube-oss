import { record } from '@datacube/audit';
import { digest, isValid, Refusal, uid } from '@datacube/contracts-ts';
import type { DataPolicy, DataPolicyRequest, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { abacDeniesAccessControl, currentPolicyVersion, decideAndAudit,catalogBindingAccess, operationsFor,ownsPermissionTarget } from '@datacube/policy';
import type { DecideOptions, PermissionKind, PermissionTarget, TagCondition } from '@datacube/policy';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
import { catalogPermissionTarget } from './permissions.ts';
import { governedTagDefinitions, bumpGovernance,isMetastoreAdmin,isGovernedKey,metastoreScope } from './governed-tags.ts';
import { catalogFunctionRow, functionPythonMessage } from './functions.ts';
import { parsePolicyExpression } from './policy-expression.ts';
import type { Expression } from './policy-expression.ts';
import { policyExpressionSql } from './policy-expression-sql.ts';
import { isSystemMask, systemMaskFunction } from './data-classification/mask-function.ts';
export interface SqlPolicyFunction {ref:ResourceRef;parameters:string[];expression:string;returnType:string;digest:string}
export type SqlPolicyFunctions=(s:TenantSession,ws:string,name:string,version?:string)=>Promise<SqlPolicyFunction|null>;
export interface GovernanceOptions {policy:DecideOptions;functions?:SqlPolicyFunctions;now?:()=>Date}
export interface PolicyExecutable {expression:Expression;function?:SqlPolicyFunction;table?:Expression;matches:Array<{alias:string;condition:Expression}>;governedKeys:string[];tagCondition?:TagCondition}
export interface DataPolicyRow {policy_id:string;securable_kind:string;securable_id:string;name:string;definition:DataPolicyRequest;executable:PolicyExecutable;created_by:string;revision:number;deleted_at:Date|null;updated_at:Date}
const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const hidden=()=>new Refusal(404,'not_found');
export function parseSecurable(s:TenantSession,value:string):{kind:string;id:string;label:string}{
  const split=value.indexOf(':'),kind=value.slice(0,split);let id=value.slice(split+1);
  if(!['metastore','catalog','schema','dataset','volume'].includes(kind)||!id||id.length>256)throw invalid('securable');
  if(kind==='metastore'){if(!['default',s.tenantId].includes(id))throw hidden();id=s.tenantId;}
  return {kind,id,label:kind+':'+id};
}
/** Target of scope permission. The volume is not active in the Catalog: reads owner and revision of the volume line (read only), alive and in a schema. */
async function policyTarget(s:TenantSession,ws:string,kind:string,id:string):Promise<PermissionTarget|null>{
  if(kind!=='volume')return catalogPermissionTarget(s,ws,kind as PermissionKind,id);
  const r=(await s.query<{owner_subject_id:string;owner_kind:PermissionTarget['ownerKind'];revision:number}>('SELECT owner_subject_id,owner_kind,revision FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL AND catalog_name IS NOT NULL AND schema_name IS NOT NULL',[s.tenantId,ws,id])).rows[0];
  return r?{id,ownerSubjectId:r.owner_subject_id,ownerKind:r.owner_kind,resourceKind:'volume',revision:String(r.revision),columns:[]}:null;
}
async function canonicalSecurable(s:TenantSession,i:ResolvedIdentity,value:string){
  const parsed=parseSecurable(s,value);if(parsed.kind==='metastore')return parsed;
  const target=await policyTarget(s,i.principal.workspaceId,parsed.kind,parsed.id);if(!target)throw hidden();
  if(target.workspaceId&&target.workspaceId!==i.principal.workspaceId)throw new Refusal(422,'capability_unsupported',[{field:'securable',reason:'unsupported'}],{message:'Configure políticas no workspace de origem do catálogo.'});
  const id=target.id??parsed.id;return {kind:parsed.kind,id,label:parsed.kind+':'+id};
}
export async function governanceAccess(o:GovernanceOptions,s:TenantSession,i:ResolvedIdentity,kind:string,id:string,manage:boolean,ctx:{requestId:string}):Promise<void>{
  if(i.principal.tenantId!==s.tenantId)throw hidden();
  if(kind==='metastore'){
    const allowed=await isMetastoreAdmin(s,i)&&id===s.tenantId;
    await record(s,{principal:i.principal,operation:manage?'governance.manage':'governance.read',resource:{kind:'metastore',id:s.tenantId},decision:allowed?'allowed':'denied',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,o.policy.versionKey),requestId:ctx.requestId,payload:{}});
    if(!allowed)throw hidden();return;
  }
  const target=await policyTarget(s,i.principal.workspaceId,kind,id);if(!target)throw hidden();
  if(target.workspaceId&&target.workspaceId!==i.principal.workspaceId)throw new Refusal(422,'capability_unsupported',[{field:'securable',reason:'unsupported'}],{message:'Configure políticas no workspace de origem do catálogo.'});
  if(!await catalogBindingAccess(s,i,{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind,id:target.id??id,version:target.revision},manage?'write':'read'))throw hidden();
  // DENY MANAGE ACCESS CONTROL wins the owner (the metastore administrator is free).
  if(manage&&await abacDeniesAccessControl(s,i,i.principal.workspaceId,kind,target.id??id))throw hidden();
  const own=!i.delegate&&(ownsPermissionTarget(i,target)||i.principal.groups.includes('admin'));
  if(own){await record(s,{principal:i.principal,operation:manage?'governance.manage':'governance.read',resource:{kind,id},decision:'allowed',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,o.policy.versionKey),requestId:ctx.requestId,payload:{owner:target.ownerSubjectId===i.principal.subjectId}});return;}
  const check=async(operation:string)=>{const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind,id:target.id??id,version:target.revision},operation,purpose:i.principal.purpose},ctx,o.policy);return decision;};
  if(!manage){/* See = READ METADATA, MANAGE or owner */if((await check('read_metadata')).allow||(await check('grant')).allow)return;throw hidden();}
  for(const operation of operationsFor(kind as PermissionKind,'manage')){const d=await check(operation);if(!d.allow||d.rowFilterDigest!==null||operation==='read'&&target.columns.some(c=>!d.allowedColumns.includes(c)))throw hidden();}
}
const view=(r:DataPolicyRow,inheritedFrom?:string):DataPolicy=>({...r.definition,id:r.policy_id,revision:r.revision,updatedAt:new Date(r.updated_at).toISOString(),...(inheritedFrom?{inheritedFrom}:{})});
function walk(node:Expression,fn:(e:Expression)=>void):void{fn(node);if(node.kind==='call')node.args.forEach(n=>walk(n,fn));else if(node.kind==='not')walk(node.value,fn);else if(node.kind==='binary'){walk(node.left,fn);walk(node.right,fn);}else if(node.kind==='case'){node.branches.forEach(b=>{walk(b.when,fn);walk(b.then,fn);});walk(node.otherwise,fn);}}
const grantTypes=['model','model_service','model_provider_service','agent_service','mcp_service','skill'],grantPrivileges=['EXECUTE','APPLY TAG','READ METADATA','MANAGE','READ VOLUME','WRITE VOLUME'],skillPrivileges=['APPLY TAG','READ METADATA','READ VOLUME','WRITE VOLUME','MANAGE'];
const denyTypes=['table','volume','model','function','secret','schema','catalog'];
export const policyQuotas={table:50,schema:100,catalog:100,metastore:100,total:10000,principals:20,matchFilter:6,matchMask:3} as const;
const quota=()=>new Refusal(429,'quota_exceeded');
function tagCondition(node:Expression,defs:ReadonlyMap<string,unknown>,keys:Set<string>):TagCondition{
  if(node.kind==='literal'&&node.value.type==='boolean'&&node.value.value===true)return {op:'true'};
  if(node.kind==='not')return {op:'not',value:tagCondition(node.value,defs,keys)};
  if(node.kind==='binary'&&(node.op==='and'||node.op==='or'))return {op:node.op,left:tagCondition(node.left,defs,keys),right:tagCondition(node.right,defs,keys)};
  if(node.kind==='call'&&(node.name==='has_tag'||node.name==='has_tag_value')){
    const [k,v]=node.args;if(k?.kind!=='literal'||k.value.type!=='string'||!isGovernedKey(defs,k.value.value))throw invalid('when');
    keys.add(k.value.value);
    if(node.name==='has_tag')return {op:'tag',key:k.value.value};
    if(v?.kind!=='literal'||v.value.type!=='string')throw invalid('when');return {op:'tag',key:k.value.value,value:v.value.value};
  }
  throw invalid('when');
}
/** GRANT and DENY: no function or columns; only scope (metastore, catalog, schema), main, object type, privileges and condition by tag. */
async function accessPolicy(s:TenantSession,i:ResolvedIdentity,b:DataPolicyRequest):Promise<PolicyExecutable>{
  if(!/^(metastore|catalog|schema):/.test(b.securable))throw invalid('securable');
  if(b.direct||b.functionName||b.expression||b.columns?.length||b.matchColumns?.length||b.using?.length)throw invalid();
  if(!b.toPrincipals?.length)throw invalid('toPrincipals');
  if(b.type==='grant'){
    if(!b.forType||!grantTypes.includes(b.forType)||!b.privileges?.length||!b.privileges.every(p=>(b.forType==='skill'?skillPrivileges:grantPrivileges.filter(g=>g!=='READ VOLUME'&&g!=='WRITE VOLUME')).includes(p))||new Set(b.privileges).size!==b.privileges.length)throw invalid('privileges');
  }else{
    if(!b.forType||!denyTypes.includes(b.forType))throw invalid('forType');
    if(!b.privileges)b.privileges=['MANAGE ACCESS CONTROL'];
    if(b.privileges.length!==1||b.privileges[0]!=='MANAGE ACCESS CONTROL')throw invalid('privileges');
  }
  if((b.toPrincipals.length)+(b.exceptPrincipals?.length??0)>policyQuotas.principals)throw quota();
  const defs=await governedTagDefinitions(s,i.principal.workspaceId),keys=new Set<string>(),source=b.when??b.tableCondition;
  const cond=source?tagCondition(parsePolicyExpression(source),defs,keys):({op:'true'} as TagCondition);
  return {expression:{kind:'literal',value:{type:'boolean',value:true}},matches:[],governedKeys:[...keys].sort(),tagCondition:cond};
}
async function executable(o:GovernanceOptions,s:TenantSession,i:ResolvedIdentity,b:DataPolicyRequest,ctx:{requestId:string}):Promise<PolicyExecutable>{
  if(b.type==='grant'||b.type==='deny')return accessPolicy(s,i,b);
  if(b.forType||b.privileges)throw invalid('forType');
  if((b.matchColumns?.length??0)>(b.type==='row_filter'?policyQuotas.matchFilter:policyQuotas.matchMask))throw quota();
  if((b.toPrincipals?.length??0)+(b.exceptPrincipals?.length??0)>policyQuotas.principals)throw quota();
  if(b.type==='column_mask'&&(b.matchColumns?.length??0)>3||new Set(b.matchColumns?.map(c=>c.alias)).size!==(b.matchColumns?.length??0)||new Set(b.using?.map(c=>c.param)).size!==(b.using?.length??0))throw invalid();
  if(b.direct&&(b.scopeLevel&&b.scopeLevel!=='dataset'||!b.securable.startsWith('dataset:')))throw invalid();
  if(b.direct&&b.type==='column_mask'&&b.columns?.length!==1)throw invalid('columns');
  let source=b.expression,fn:SqlPolicyFunction|undefined;
  if(b.functionName&&isSystemMask(b.functionName)){
    // Classification system function: the type of return depends on the column and is resolved in the policy application (data-policy-guard).
    fn={...systemMaskFunction,ref:{...systemMaskFunction.ref,tenantId:s.tenantId,workspaceId:i.principal.workspaceId}} as SqlPolicyFunction;
    source=fn.expression;if(b.type==='row_filter')throw invalid('functionName');
    if(!b.using?.length)b.using=fn.parameters.map((param,n)=>({param,alias:b.columns?.[n]??param}));
  }else if(b.functionName){
    if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(b.functionName))throw invalid('functionName');
    const fnName=b.functionName.toLowerCase(),named=fnName.split('.'),listed=named.length===3?await catalogFunctionRow(s,i.principal.workspaceId,named[0]!,named[1]!,named[2]!):null;
    const executeOn=async(id:string)=>{const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'function',id,version:b.functionVersion??'current'},operation:'execute',purpose:i.principal.purpose},ctx,o.policy);return decision.allow&&decision.rowFilterDigest===null;};
    const owner=!!listed&&!i.delegate&&listed.owner_subject_id===i.principal.subjectId&&listed.owner_kind===i.principal.subjectKind;
    if(!owner&&!await executeOn(listed?fnName:b.functionName)&&!(listed&&await executeOn(listed.artifact_id)))throw hidden();
    fn=await o.functions?.(s,i.principal.workspaceId,b.functionName,b.functionVersion)??undefined;
    if(!fn){if(listed?.language==='python')throw new Refusal(422,'capability_unsupported',[{field:'functionName',reason:'unsupported'}],{errorClass:'unsupported_statement',message:functionPythonMessage});throw new Refusal(422,'capability_unsupported',[{field:'functionName',reason:'unsupported'}]);}
    source=fn.expression;if(b.type==='row_filter'&&fn.returnType!=='boolean')throw invalid('functionName');
    if(!b.using?.length)b.using=fn.parameters.map((param,n)=>({param,alias:b.columns?.[n]??param}));
  }
  if(!source)throw invalid('expression');
  const result:PolicyExecutable={expression:parsePolicyExpression(source),...(fn?{function:fn}:{}),...((b.tableCondition??b.when)?{table:parsePolicyExpression((b.tableCondition??b.when)!)}:{}),matches:(b.matchColumns??[]).map(m=>({alias:m.alias,condition:parsePolicyExpression(m.condition)})),governedKeys:[]};
  if(b.type==='column_mask'&&!b.columns?.length&&!result.matches.length)throw invalid('columns');
  const tags=await governedTagDefinitions(s,i.principal.workspaceId),keys=new Set<string>();
  for(const node of [result.expression,...(result.table?[result.table]:[]),...result.matches.map(m=>m.condition)])walk(node,e=>{
    if(e.kind==='call'&&['has_tag','has_tag_value'].includes(e.name)){
      const key=e.args[0];if(key?.kind==='literal'&&key.value.type==='string'&&!isGovernedKey(tags,key.value.value))throw new Refusal(400,'invalid_schema',[{field:'matchColumns',reason:'invalid'}],{errorClass:'catalog',message:"[ErrorClass=INVALID_PARAMETER_VALUE.UC_INVALID_POLICY_CONDITION] Invalid condition in policy '"+String((b as {name?:string}).name??'')+"'. Compilation error with message 'Unknown tag policy key `"+key.value.value+"`'."});
      if(key?.kind!=='literal'||key.value.type!=='string'||!isGovernedKey(tags,key.value.value))throw invalid('matchColumns');keys.add(key.value.value);
    }
  });
  const scope={subject:i.principal.subjectId,groups:i.principal.groups,tags:new Map<string,string|null>()};
  const conditions:Array<[Expression|undefined,string[]]>=[[result.table,['name','catalog','schema','owner']],...result.matches.map(m=>[m.condition,['name','type','nullable']] as [Expression,string[]])];
  for(const [expr,columns] of conditions){
    if(!expr)continue;const schema={schemaVersion:'v1',columns:columns.map(name=>({name,type:name==='nullable'?'boolean' as const:'string' as const,nullable:false}))};
    const type=policyExpressionSql(expr,schema,()=>'$1',scope).type;if(!['boolean','null'].includes(type))throw invalid('when');
  }
  result.governedKeys=[...keys].sort();return result;
}
/** The previous generation follows the successor; DROP leaves the historical generation without readable bond. */
export async function governanceTable(s:TenantSession,ws:string,dataset:string):Promise<{catalog_name:string;schema_name:string;dataset_id:string}|null>{
  return (await s.query<{catalog_name:string;schema_name:string;dataset_id:string}>(`WITH RECURSIVE chain(id,seen,depth) AS (
    SELECT $3::text,ARRAY[$3::text],0
    UNION ALL SELECT d.superseded_by,c.seen||d.superseded_by,c.depth+1 FROM chain c
      JOIN LATERAL(SELECT superseded_by FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=c.id ORDER BY version_no DESC LIMIT 1) d ON true
      WHERE d.superseded_by IS NOT NULL AND NOT d.superseded_by=ANY(c.seen) AND c.depth<1000
  ) SELECT n.catalog_name,n.schema_name,n.dataset_id FROM chain c JOIN dados.table_names n ON n.dataset_id=c.id
    WHERE n.tenant_id=$1 AND n.workspace_id=$2 ORDER BY c.depth DESC LIMIT 1`,[s.tenantId,ws,dataset])).rows[0]??null;
}
export async function policyAncestors(s:TenantSession,ws:string,kind:string,id:string):Promise<string[]>{
  const out=[kind+':'+id];
  if(kind==='dataset'){
    const row=await governanceTable(s,ws,id);
    if(row){if(row.dataset_id!==id)out.push('dataset:'+row.dataset_id);out.push('schema:'+row.catalog_name+'.'+row.schema_name,'catalog:'+row.catalog_name);}
  }else if(kind==='schema')out.push('catalog:'+id.split('.')[0]);
  else if(kind==='volume'){
    // CAT-24: the volume inherits from the schema and catalogue in which it is (policies are not created in volume, as in reference).
    const row=(await s.query<{catalog_name:string;schema_name:string}>('SELECT catalog_name,schema_name FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3',[s.tenantId,ws,id])).rows[0];
    if(row)out.push('schema:'+row.catalog_name+'.'+row.schema_name,'catalog:'+row.catalog_name);
  }
  if(kind!=='metastore')out.push('metastore:'+s.tenantId);return out;
}
async function enforceQuotas(s:TenantSession,ws:string,target:{kind:string;id:string},type:string){
  const group=type==='grant'||type==='deny'?[type]:['row_filter','column_mask'];
  const limit=target.kind==='dataset'?policyQuotas.table:target.kind==='schema'?policyQuotas.schema:target.kind==='catalog'?policyQuotas.catalog:policyQuotas.metastore;
  const here=(await s.query<{n:number}>("SELECT count(*)::int n FROM dados.data_policies WHERE tenant_id=$1 AND workspace_id=$2 AND securable_kind=$3 AND securable_id=$4 AND deleted_at IS NULL AND coalesce(definition->>'direct','false')<>'true' AND definition->>'type'=ANY($5::text[])",[s.tenantId,ws,target.kind,target.id,group])).rows[0]!.n;
  const total=(await s.query<{n:number}>("SELECT count(*)::int n FROM dados.data_policies WHERE tenant_id=$1 AND deleted_at IS NULL AND coalesce(definition->>'direct','false')<>'true'",[s.tenantId])).rows[0]!.n;
  if(here>=limit||total>=policyQuotas.total)throw quota();
}
export function createDataPoliciesService(o:GovernanceOptions){return {
  async list(s:TenantSession,i:ResolvedIdentity,label:string,inherited:boolean,type:string|undefined,ctx:{requestId:string}){
    const target=await canonicalSecurable(s,i,label);await governanceAccess(o,s,i,target.kind,target.id,false,ctx);
    const ancestors=inherited?await policyAncestors(s,i.principal.workspaceId,target.kind,target.id):[target.label];
    const rows=(await s.query<DataPolicyRow>(`SELECT * FROM dados.data_policies WHERE tenant_id=$1 AND (workspace_id=$2 OR workspace_id='metastore' AND securable_kind='metastore') AND deleted_at IS NULL
      AND securable_kind||':'||securable_id=ANY($3::text[]) AND ($4::text IS NULL OR definition->>'type'=$4) ORDER BY name,policy_id LIMIT 1001`,[s.tenantId,i.principal.workspaceId,ancestors,type??null])).rows;
    if(rows.length>1000)throw new Refusal(429,'quota_exceeded');
    const items:DataPolicy[]=[];
    // CAT-24: in volume only the access policies made for volumes (DENY ... FOR VOLUMES); filters and masks are table.
    const applies=(row:DataPolicyRow)=>target.kind!=='volume'||row.definition.forType==='volume'&&(row.definition.type==='deny'||row.definition.type==='grant');
    for(const row of rows.filter(applies)){const source=row.securable_kind+':'+row.securable_id;
      try{if(source!==target.label)await governanceAccess(o,s,i,row.securable_kind,row.securable_id,false,ctx);}
      catch(e){if(e instanceof Refusal&&e.status===404)continue;throw e;}
      items.push(view(row,source!==target.label?source:undefined));
    }
    return {items};
  },
  async save(s:TenantSession,i:ResolvedIdentity,id:string|null,raw:unknown,expected:number|null,key:string,ctx:{requestId:string}):Promise<DataPolicy>{
    if(!isValid('DataPolicyRequest',raw))throw invalid();const body={...raw as DataPolicyRequest},target=await canonicalSecurable(s,i,body.securable);
    if(body.scopeLevel&&body.scopeLevel!==target.kind)throw invalid('scopeLevel');body.securable=target.label;
    if(target.kind==='volume')throw invalid('securable');
    assertIdempotencyKey(key);const ws=target.kind==='metastore'?metastoreScope:i.principal.workspaceId;
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${ws}`]);
    await governanceAccess(o,s,i,target.kind,target.id,true,ctx);
    const prior=id?(await s.query<DataPolicyRow>('SELECT * FROM dados.data_policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3',[s.tenantId,ws,id])).rows[0]:undefined;
    if(id&&(!prior||prior.deleted_at||prior.securable_kind!==target.kind||prior.securable_id!==target.id))throw hidden();
    if(prior&&(body.name!==prior.name||body.type!==prior.definition.type))throw invalid('name');
    const hash=digest({ws,id,body,expected}),operation='data-policy.save';
    const receipt=await beginIdempotent<DataPolicy>(s,i.principal.subjectId,operation,key,hash);if(receipt.replay)return receipt.replay;
    if((prior?.revision??null)!==expected)throw new Refusal(409,'revision_conflict');
    const conflict=await s.query('SELECT 1 FROM dados.data_policies WHERE tenant_id=$1 AND workspace_id=$2 AND securable_kind=$3 AND securable_id=$4 AND name=$5 AND deleted_at IS NULL AND ($6::text IS NULL OR policy_id<>$6)',[s.tenantId,ws,target.kind,target.id,body.name,id]);
    if(conflict.rowCount)throw new Refusal(409,'revision_conflict');
    const exec=await executable(o,s,i,body,ctx);
    if(!id&&!body.direct)await enforceQuotas(s,ws,target,body.type);
    if(body.direct){
      const others=(await s.query<{definition:DataPolicyRequest}>(`SELECT definition FROM dados.data_policies WHERE tenant_id=$1 AND workspace_id=$2 AND securable_kind=$3 AND securable_id=$4 AND deleted_at IS NULL AND definition->>'direct'='true' AND ($5::text IS NULL OR policy_id<>$5)`,[s.tenantId,ws,target.kind,target.id,id])).rows;
      if(others.some(r=>r.definition.type===body.type&&(body.type==='row_filter'||r.definition.columns?.some(c=>body.columns?.includes(c)))))throw new Refusal(409,'invalid_transition');
    }
    const row:DataPolicyRow={policy_id:id??uid(),securable_kind:target.kind,securable_id:target.id,name:body.name,definition:body,executable:exec,created_by:prior?.created_by??i.principal.subjectId,revision:(prior?.revision??0)+1,deleted_at:null,updated_at:(o.now??(()=>new Date()))()};
    await s.query(`INSERT INTO dados.data_policies(tenant_id,workspace_id,policy_id,securable_kind,securable_id,name,definition,executable,created_by,revision,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(tenant_id,workspace_id,policy_id) DO UPDATE SET name=EXCLUDED.name,definition=EXCLUDED.definition,executable=EXCLUDED.executable,revision=EXCLUDED.revision,updated_at=EXCLUDED.updated_at`,[s.tenantId,ws,row.policy_id,target.kind,target.id,body.name,JSON.stringify(body),JSON.stringify(exec),row.created_by,row.revision,row.updated_at]);
    await bumpGovernance(s,ws);
    await record(s,{principal:i.principal,operation:'data-policy.save',resource:{kind:'data-policy',id:row.policy_id},decision:'allowed',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,o.policy.versionKey),requestId:ctx.requestId,payload:{revision:row.revision,digest:hash}});
    const result=view(row);await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
  },
  async remove(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,ctx:{requestId:string}){
    assertIdempotencyKey(key);const ws=i.principal.workspaceId;
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${ws}`]);
    const row=(await s.query<DataPolicyRow>("SELECT * FROM dados.data_policies WHERE tenant_id=$1 AND (workspace_id=$2 OR workspace_id='metastore' AND securable_kind='metastore') AND policy_id=$3",[s.tenantId,ws,id])).rows[0];if(!row)throw hidden();
    await governanceAccess(o,s,i,row.securable_kind,row.securable_id,true,ctx);
    const hash=digest({ws:row.securable_kind==='metastore'?metastoreScope:ws,id,expected}),operation='data-policy.delete',receipt=await beginIdempotent<DataPolicy>(s,i.principal.subjectId,operation,key,hash);if(receipt.replay)return receipt.replay;
    if(row.deleted_at)throw hidden();if(row.revision!==expected)throw new Refusal(409,'revision_conflict');
    const storage=row.securable_kind==='metastore'?metastoreScope:ws;
    row.revision++;await s.query('UPDATE dados.data_policies SET deleted_at=clock_timestamp(),revision=$4,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3',[s.tenantId,storage,id,row.revision]);
    await bumpGovernance(s,storage);await record(s,{principal:i.principal,operation:'data-policy.delete',resource:{kind:'data-policy',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,o.policy.versionKey),requestId:ctx.requestId,payload:{revision:row.revision}});
    const result=view(row);await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
  },
};}
