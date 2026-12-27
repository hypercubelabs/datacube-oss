// Single application of ABAC: used before the engine, in the result per page and in the revalidation of the derivative result.
import { digest, Refusal } from '@datacube/contracts-ts';
import type { DataPolicyRequest, LogicalSchema, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { findMemberships, workspacePrincipalEmail } from '@datacube/identity';
import { loadAsset } from './assets.ts';
import { expandNestedGroups } from './groups.ts';
import { policyAncestors,governanceTable } from './data-policies.ts';
import type { DataPolicyRow, GovernanceOptions } from './data-policies.ts';
import { governedTagDefinitions, isGovernedKey } from './governed-tags.ts';
import { evaluatePolicyExpression, expressionNames, policyTruth } from './policy-expression.ts';
import type { Expression, ExpressionScope } from './policy-expression.ts';
import { maskSql, policyExpressionSql } from './policy-expression-sql.ts';
import { isSystemMask, maskExpressionFor } from './data-classification/mask-function.ts';
export const emptyDataPolicyDigest=digest([]);
type Rule={row:DataPolicyRow;aliases:Record<string,Expression>;scope:Omit<ExpressionScope,'values'>;columns:string[];subject:string};
export interface DataPolicyGuard {
  digest:string;restricted:boolean;maskedColumns:ReadonlySet<string>;
  /** Rules that actually apply to this table for this person (policy that does not marry with any column does not appear here). */
  applied:ReadonlyArray<{policyId:string;name:string;type:'row_filter'|'column_mask';columns:string[]}>;
  allows(row:TypedValue[]):boolean;mask(row:TypedValue[]):TypedValue[];
  sql(bind:(value:unknown)=>string,cells?:string):{predicate:string;cells:string};
}
const denied=()=>new Refusal(403,'forbidden');
const bt=(name:string)=>name.split('.').map(p=>'`'+p+'`').join('.');
const rawError=(message:string)=>new Refusal(403,'forbidden',[],{errorClass:'catalog',message});
/** Search for has_tag_value calls whose key is no longer governed (reference error text for invalid value). */
function invalidTagValue(node:unknown,isGoverned:(key:string)=>boolean):{key:string;value:string}|null{
  if(!node||typeof node!=='object')return null;
  const n=node as {kind?:string;name?:string;args?:Array<{kind?:string;value?:{value?:string}}>};
  if(n.kind==='call'&&n.name==='has_tag_value'&&n.args?.length===2){const [k,v]=n.args;if(k?.kind==='literal'&&v?.kind==='literal'&&!isGoverned(String(k.value?.value)))return {key:String(k.value?.value),value:String(v.value?.value)};}
  for(const child of Object.values(node as Record<string,unknown>)){const found=Array.isArray(child)?child.map(c=>invalidTagValue(c,isGoverned)).find(Boolean)??null:invalidTagValue(child,isGoverned);if(found)return found;}
  return null;
}
/** Reference conflict errors: query failed closed and code goes at the beginning of message. */
export const abacError=(code:string,text:string)=>new Refusal(403,'forbidden',[],{errorClass:'catalog',message:`${code}: ${text}`});
const condition=(expr:Expression,scope:ExpressionScope)=>{const value=evaluatePolicyExpression(expr,scope);if(!['boolean','null'].includes(value.type))throw denied();return policyTruth(value);};
const literal=(value:TypedValue):Expression=>({kind:'literal',value});
const named=(name:string):Expression=>({kind:'name',name});
function applies(values:DataPolicyRequest['toPrincipals'],subject:{id:string;kind:string;user?:string;groups:readonly string[]},fallback:boolean):boolean {
  if(!values?.length)return fallback;
  return values.some(p=>typeof p==='string'?['all','*','account users'].includes(p)||p===subject.id||subject.groups.includes(p):p.kind==='group'?subject.groups.includes(p.id):p.kind===subject.kind&&p.id===subject.id);
}
/** Identity of the rule for conflict purposes: same function (or expression) and same arguments do not conflict. */
function ruleKey(r:Rule):string{
  const names=[...new Set(expressionNames(r.row.executable.expression))].sort();
  return digest({e:r.row.executable.expression,a:names.map(n=>[n,r.aliases[n]??named(n)])});
}
const inputsOf=(r:Rule,schema:LogicalSchema):string[]=>[...new Set(expressionNames(r.row.executable.expression))].flatMap(n=>{const t=r.aliases[n];return t?.kind==='name'?[t.name]:!t&&schema.columns.some(c=>c.name===n)?[n]:[];});
/** A single filter distinct by table and user, a single mask distinct by column and user; manual along with ABAC and mask as input from another policy also close the query. */
function assertNoConflicts(rules:Rule[],schema:LogicalSchema,tableName:string):void{
  for(const subject of new Set(rules.map(r=>r.subject))){
    const mine=rules.filter(r=>r.subject===subject),filters=mine.filter(r=>r.row.definition.type==='row_filter');
    if(filters.some(r=>r.row.definition.direct)&&filters.some(r=>!r.row.definition.direct))throw abacError('UC_ABAC_MANUAL_POLICY_CONFLICT','the table has a manual row filter and an ABAC row filter for the same user');
    if(new Set(filters.map(ruleKey)).size>1)throw abacError('UC_ABAC_MULTIPLE_ROW_FILTERS','more than one distinct row filter applies to this table for the current user');
    for(const column of schema.columns){
      const masks=mine.filter(r=>r.row.definition.type==='column_mask'&&r.columns.includes(column.name));
      if(masks.some(r=>r.row.definition.direct)&&masks.some(r=>!r.row.definition.direct)||new Set(masks.map(ruleKey)).size>1){
        const list=[...new Set(masks.map(r=>bt(String(r.row.definition.functionName??'function'))+'(`'+column.name+'` [COLUMN])'))].join(', ');
        throw rawError('[COLUMN_MASKS_FEATURE_NOT_SUPPORTED.MULTIPLE_MASKS] Column mask policies for '+bt(tableName)+' are not supported: Table '+bt(tableName)+' has access control policies resulting in multiple column masks '+list+' applying to the same column(s) `'+column.name+'`. Please contact the table owner or policy definer to resolve the issue by updating policies such that at most one mask applies to this column and then retry the query again. SQLSTATE: 0A000');
      }
    }
    for(const r of mine)for(const used of inputsOf(r,schema))if(mine.some(m=>m.row.definition.type==='column_mask'&&m.row.policy_id!==r.row.policy_id&&ruleKey(m)!==ruleKey(r)&&m.columns.includes(used)))throw abacError('UC_ABAC_MASKED_COLUMN_AS_INPUT','column "'+used+'" is masked and cannot be an input of another policy');
  }
}
export async function dataPolicyGuard(o:GovernanceOptions,s:TenantSession,i:ResolvedIdentity,dataset:string,schema:LogicalSchema,workspaceId=i.principal.workspaceId):Promise<DataPolicyGuard>{
  const ws=workspaceId;
  let groups=i.principal.groups;
  if(ws!==i.principal.workspaceId){
    if(i.delegate)throw denied();
    // DAT-248 (6a): without membership in origin the person enters by the link of workspace, only with direct grants; the groups are those that it has THERE.
    const member=(await findMemberships(s,i.principal.subjectId,ws)).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
    groups=member?.groups??[];
  }
  // Physical replacement has not yet become the logical table: do not expose the temporary dataset without its rules.
  if((await withWorkspaceScope(s,ws,()=>s.query('SELECT 1 FROM dados.imports WHERE tenant_id=$1 AND workspace_id=$2 AND target_dataset_id=$3 AND target_dataset_id<>dataset_id AND NOT applied LIMIT 1',[s.tenantId,ws,dataset]))).rowCount)throw denied();
  const ancestors=await policyAncestors(s,ws,'dataset',dataset);
  const logical=await governanceTable(s,ws,dataset);
  if(!logical&&(await s.query('SELECT 1 FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND superseded_by IS NOT NULL LIMIT 1',[s.tenantId,ws,dataset])).rowCount)throw denied();
  const rows=(await s.query<DataPolicyRow>(`SELECT * FROM dados.data_policies WHERE tenant_id=$1 AND (workspace_id=$2 OR workspace_id='metastore' AND securable_kind='metastore') AND deleted_at IS NULL AND definition->>'type' IN('row_filter','column_mask') AND securable_kind||':'||securable_id=ANY($3::text[]) ORDER BY policy_id LIMIT 1001`,[s.tenantId,ws,ancestors])).rows;
  if(rows.length>1000)throw new Refusal(429,'quota_exceeded');
  // The governed table does not offer a travel time, including references to the previous generation.
  if(rows.length&&logical&&logical.dataset_id!==dataset)throw denied();
  const rules:Rule[]=[],maskedColumns=new Set<string>();let tableFq=dataset;
  if(rows.length){
    const definitions=await governedTagDefinitions(s,ws),asset=await loadAsset(s,ws,dataset);if(!asset)throw denied();
    const table=(await s.query<{catalog_name:string;schema_name:string;table_name:string}>('SELECT catalog_name,schema_name,table_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[s.tenantId,ws,dataset])).rows[0];
    const metadata=(await s.query<{resource_kind:string;resource_id:string;value:{tags:Array<{key:string;value?:string}>}}>(`SELECT resource_kind,resource_id,value FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND section='tags'
      AND (resource_kind||':'||resource_id=ANY($3::text[]) OR resource_kind='column' AND starts_with(resource_id,$4))`,[s.tenantId,ws,ancestors,dataset+'#'])).rows;
    const tagsOf=(kind:string,id:string)=>new Map((metadata.find(m=>m.resource_kind===kind&&m.resource_id===id)?.value.tags??[]).filter(t=>isGovernedKey(definitions,t.key)).map(t=>[t.key,t.value??null]));
    const tags=new Map<string,string|null>();for(const ancestor of [...ancestors].reverse()){const split=ancestor.indexOf(':');for(const [key,value] of tagsOf(ancestor.slice(0,split),ancestor.slice(split+1)))tags.set(key,value);}
    tableFq=[table?.catalog_name,table?.schema_name,table?.table_name].filter(Boolean).join('.')||asset.name;
    const subjects=[{id:i.principal.subjectId,kind:i.principal.subjectKind,user:(await workspacePrincipalEmail(s,ws,i.principal.subjectId))??i.principal.subjectId,groups:await expandNestedGroups(s,ws,groups)},...(i.delegate?[{id:i.delegate.subjectId,kind:'service',user:(await workspacePrincipalEmail(s,ws,i.delegate.subjectId))??i.delegate.subjectId,groups:await expandNestedGroups(s,ws,i.delegate.groups)}]:[])];
    for(const row of rows){
      if(row.executable.governedKeys.some(key=>!isGovernedKey(definitions,key))){
        const bad=invalidTagValue([row.executable.table,row.executable.matches,row.executable.expression],key=>isGovernedKey(definitions,key));
        if(bad)throw rawError("[ErrorClass=INVALID_PARAMETER_VALUE.UC_ABAC_INVALID_TAG_POLICY_VALUE] Error evaluating ABAC policies on '"+tableFq+"'. Policy 'ABAC_POLICY/"+row.policy_id+"' references invalid tag value `"+bad.value+"` for key `"+bad.key+"`. Ensure the governed tag value is valid.");
      }
      if(row.executable.governedKeys.some(key=>!isGovernedKey(definitions,key)))throw abacError('UC_ABAC_UNKNOWN_TAG_POLICY','a governed tag used by an applicable policy no longer exists');
      if(row.executable.function&&!isSystemMask(row.executable.function.ref.id)){
        const f=row.executable.function;if(f.ref.tenantId!==s.tenantId)throw denied();
        // The reference and digest recorded in saving the policy authorize the compiled expression.
        const current=await o.functions?.(s,f.ref.workspaceId,row.definition.functionName??f.ref.id,row.definition.functionVersion);
        if(!current)throw abacError('UC_DEPENDENCY_DOES_NOT_EXIST','a function used by an applicable policy does not exist');
        if(current.ref.id!==f.ref.id||current.digest!==f.digest)throw abacError('UC_ABAC_POLICY_FUNCTION_CHANGED','a function used by an applicable policy has changed; save the policy again to authorize the change');
      }
      const ruleRow=row;
      for(const subject of subjects){
        if(!applies(row.definition.toPrincipals,subject,true)||applies(row.definition.exceptPrincipals,subject,false))continue;
        const scope={subject:subject.id,user:subject.user,groups:subject.groups,tags};
        if(row.executable.table&&!condition(row.executable.table,{...scope,values:{name:{type:'string',value:table?.table_name??asset.name},catalog:{type:'string',value:table?.catalog_name??''},schema:{type:'string',value:table?.schema_name??''},owner:{type:'string',value:asset.owner_subject_id}}}))continue;
        let matches:Array<Record<string,string>>=[{}];
        for(const match of row.executable.matches){
          const found=schema.columns.filter(column=>condition(match.condition,{...scope,tags:tagsOf('column',dataset+'#'+column.name),values:{name:{type:'string',value:column.name},type:{type:'string',value:column.type},nullable:{type:'boolean',value:column.nullable}}}));
          if(found.length>1)throw abacError('UC_ABAC_MULTIPLE_MATCHED_COLUMNS','an alias of an applicable policy matches more than one column');
          matches=matches.flatMap(old=>found.map(column=>({...old,[match.alias]:column.name})));if(matches.length>1000)throw new Refusal(429,'quota_exceeded');
        }
        for(const match of matches){
          const aliases:Record<string,Expression>=Object.fromEntries(Object.entries(match).map(([alias,name])=>[alias,named(name)]));
          for(const use of row.definition.using??[])aliases[use.param]='constant' in use?literal(use.constant):named(match[use.alias]??use.alias);
          const columns=row.definition.type==='row_filter'?[]:row.definition.columns?.length?row.definition.columns:[Object.values(match)[0]!];
          if(columns.some(name=>!schema.columns.some(c=>c.name===name)))throw denied();
          if(ruleRow.executable.function&&isSystemMask(ruleRow.executable.function.ref.id)){
            // system.data_classification.mask_value: one rule per column, with the expression of her type.
            for(const column of columns){
              const type=schema.columns.find(c=>c.name===column)!.type,{function:_unused,...rest}=ruleRow.executable,typed:DataPolicyRow={...ruleRow,executable:{...rest,expression:maskExpressionFor(type)}},own={...aliases,value:named(column)};
              maskSql(policyExpressionSql(typed.executable.expression,schema,()=>'$1',scope,own),type);maskedColumns.add(column);
              rules.push({row:typed,aliases:own,scope,columns:[column],subject:subject.id});if(rules.length>1000)throw new Refusal(429,'quota_exceeded');
            }
            continue;
          }
          const compiled=policyExpressionSql(ruleRow.executable.expression,schema,()=>'$1',scope,aliases);
          if(ruleRow.executable.function&&compiled.type!=='null'&&compiled.type!==ruleRow.executable.function.returnType)throw denied();
          if(row.definition.type==='row_filter'&&!['boolean','null'].includes(compiled.type))throw denied();
          if(row.definition.type==='column_mask')for(const column of columns){maskSql(compiled,schema.columns.find(c=>c.name===column)!.type);maskedColumns.add(column);}
          rules.push({row:ruleRow,aliases,scope,columns,subject:subject.id});if(rules.length>1000)throw new Refusal(429,'quota_exceeded');
        }
      }
    }
  }
  assertNoConflicts(rules,schema,tableFq);
  const evaluate=(rule:Rule,row:TypedValue[])=>{
    const values:Record<string,TypedValue>=Object.fromEntries(schema.columns.map((column,n)=>[column.name,row[n]!]));
    for(const [alias,expr] of Object.entries(rule.aliases))values[alias]=evaluatePolicyExpression(expr,{...rule.scope,values});
    return evaluatePolicyExpression(rule.row.executable.expression,{...rule.scope,values});
  };
  const fingerprint=rules.length?digest(rules.map(r=>({id:r.row.policy_id,revision:r.row.revision,aliases:r.aliases,scope:{subject:r.scope.subject,groups:r.scope.groups,tags:[...r.scope.tags]},columns:r.columns}))):emptyDataPolicyDigest;
  return {digest:fingerprint,restricted:rows.length>0,maskedColumns,applied:rules.map(r=>({policyId:r.row.policy_id,name:r.row.name,type:r.row.definition.type as 'row_filter'|'column_mask',columns:r.columns})),
    allows:row=>rules.filter(r=>r.row.definition.type==='row_filter').every(r=>policyTruth(evaluate(r,row))),
    mask:row=>row.map((original,n)=>{
      const masks=rules.filter(r=>r.row.definition.type==='column_mask'&&r.columns.includes(schema.columns[n]!.name));if(!masks.length)return original;
      const values=masks.map(r=>evaluate(r,row));if(values.some(v=>v.type==='null')||values.some(v=>digest(v)!==digest(values[0])))return {type:'null',value:null};
      const result=values[0]!;if(result.type!==schema.columns[n]!.type)throw denied();return result;
    }),
    sql:(bind,cells='cells')=>{
      let bound=0;const parameter=(value:unknown)=>{if(++bound>10000)throw new Refusal(429,'quota_exceeded');return bind(value);};
      const filters=rules.filter(r=>r.row.definition.type==='row_filter').map(r=>policyExpressionSql(r.row.executable.expression,schema,parameter,r.scope,r.aliases,cells).sql);
      const projected=schema.columns.map((column,n)=>{
        const masks=rules.filter(r=>r.row.definition.type==='column_mask'&&r.columns.includes(column.name));if(!masks.length)return `${cells}->${n}`;
        const values=masks.map(r=>policyExpressionSql(r.row.executable.expression,schema,parameter,r.scope,r.aliases,cells));
        const first=values[0]!;const combined=values.length===1?first:{...first,sql:`CASE WHEN ${values.slice(1).map(v=>`((${first.sql}) IS NOT DISTINCT FROM (${v.sql}))`).join(' AND ')} THEN (${first.sql}) ELSE NULL END`};
        return maskSql(combined,column.type);
      });
      const result={predicate:filters.map(f=>'('+f+')').join(' AND ')||'TRUE',cells:rules.some(r=>r.row.definition.type==='column_mask')?`jsonb_build_array(${projected.join(',')})`:cells};
      if(result.predicate.length+result.cells.length>262144)throw new Refusal(429,'quota_exceeded');return result;
    },
  };
}
