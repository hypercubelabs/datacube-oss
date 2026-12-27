// The same AST used by the object reader becomes SQL parameterized in the results reader.
import { Refusal } from '@datacube/contracts-ts';
import type { LogicalSchema, TypedValue } from '@datacube/contracts-ts';
import { evaluatePolicyExpression, expressionNames } from './policy-expression.ts';
import type { Expression, ExpressionScope } from './policy-expression.ts';
export type ScalarType=LogicalSchema['columns'][number]['type']|'null';
export interface PolicySql {sql:string;type:ScalarType}
const invalid=()=>new Refusal(422,'capability_unsupported',[{field:'expression',reason:'unsupported'}]);
const cast:Record<string,string>={string:'text',integer:'numeric',decimal:'numeric',boolean:'boolean',date:'date',timestamp:'timestamptz',double:'double precision'};
const numeric=(t:string)=>['integer','decimal','double'].includes(t);
const compatible=(a:string,b:string)=>a===b||a==='null'||b==='null'||numeric(a)&&numeric(b);

export function policyExpressionSql(node:Expression,schema:LogicalSchema,bind:(value:unknown)=>string,scope:Omit<ExpressionScope,'values'>,aliases:Record<string,Expression>={},cells='cells'):PolicySql {
  const compile=(e:Expression):PolicySql=>policyExpressionSql(e,schema,bind,scope,aliases,cells);
  const literal=(v:TypedValue):PolicySql=>{if(v.type==='null')return {sql:'NULL',type:'null'};if(!cast[v.type])throw invalid();return {sql:`${bind(v.value)}::${cast[v.type]}${v.type==='string'?' COLLATE "C"':''}`,type:v.type as ScalarType};};
  const boolean=(value:PolicySql)=>{if(!['boolean','null'].includes(value.type))throw invalid();return value.sql;};
  if(node.kind==='literal')return literal(node.value);
  if(node.kind==='name'){
    if(aliases[node.name])return policyExpressionSql(aliases[node.name]!,schema,bind,scope,{},cells);
    const n=schema.columns.findIndex(c=>c.name===node.name),column=schema.columns[n];if(n<0||!column||!cast[column.type])throw invalid();
    return {sql:`((${cells}->${n}->>'value')::${cast[column.type]})${column.type==='string'?' COLLATE "C"':''}`,type:column.type};
  }
  if(node.kind==='not')return {sql:`NOT (${boolean(compile(node.value))})`,type:'boolean'};
  if(node.kind==='binary'){
    const a=compile(node.left),b=compile(node.right);
    if(['and','or'].includes(node.op))return {sql:`((${boolean(a)}) ${node.op.toUpperCase()} (${boolean(b)}))`,type:'boolean'};
    if(['is_null','is_not_null'].includes(node.op))return {sql:`(${a.sql} IS ${node.op==='is_not_null'?'NOT ':''}NULL)`,type:'boolean'};
    if(!compatible(a.type,b.type))throw invalid();
    if(!['=','<>','!=','<','>','<=','>='].includes(node.op))throw invalid();
    return {sql:`((${a.sql}) ${node.op} (${b.sql}))`,type:'boolean'};
  }
  if(node.kind==='case'){
    const branches=node.branches.map(b=>({when:compile(b.when),then:compile(b.then)})),other=compile(node.otherwise);
    const types=[...branches.map(b=>b.then.type),other.type].filter(t=>t!=='null');const type=types[0]??'null';
    if(types.some(t=>type!==t))throw invalid();
    return {sql:`CASE ${branches.map(b=>`WHEN ${boolean(b.when)} THEN ${b.then.sql}`).join(' ')} ELSE ${other.sql} END`,type};
  }
  if(['current_user','session_user','is_member','is_account_group_member','has_tag','has_tag_value'].includes(node.name)){
    if(expressionNames(node).length)throw invalid();
    return literal(evaluatePolicyExpression(node,{...scope,values:{}}));
  }
  const args=node.args.map(compile),text=(n:number)=>{if(!['string','null'].includes(args[n]!.type))throw invalid();return args[n]!.sql;};
  if(node.name==='sha256')return {sql:`encode(sha256(convert_to(${text(0)},'UTF8')),'hex')`,type:'string'};
  if(['lower','upper'].includes(node.name))return {sql:`translate(${text(0)},'${node.name==='lower'?'ABCDEFGHIJKLMNOPQRSTUVWXYZ':'abcdefghijklmnopqrstuvwxyz'}','${node.name==='lower'?'abcdefghijklmnopqrstuvwxyz':'ABCDEFGHIJKLMNOPQRSTUVWXYZ'}')`,type:'string'};
  if(['length'].includes(node.name))return {sql:`${node.name}(${text(0)})`,type:node.name==='length'?'integer':'string'};
  if(node.name==='concat')return {sql:`(${args.map((_,n)=>text(n)).join(' || ')})`,type:'string'};
  if(['coalesce','nullif'].includes(node.name)){
    const type=args.find(a=>a.type!=='null')?.type??'null';if(args.some(a=>a.type!=='null'&&type!==a.type))throw invalid();
    return {sql:`${node.name}(${args.map(a=>a.sql).join(',')})`,type};
  }
  if(['left','right'].includes(node.name)){
    const n=node.args[1];if(n?.kind!=='literal'||n.value.type!=='integer'||!Number.isSafeInteger(Number(n.value.value))||Number(n.value.value)<0||Number(n.value.value)>2147483647)throw invalid();
    return {sql:`${node.name}(${text(0)},(${args[1]!.sql})::integer)`,type:'string'};
  }
  if(['substr','substring'].includes(node.name)){
    if(node.args.slice(1).some(a=>a.kind!=='literal'||a.value.type!=='integer'||!Number.isSafeInteger(Number(a.value.value))||Math.abs(Number(a.value.value))>2147483647)||node.args[2]?.kind==='literal'&&Number(node.args[2].value.value)<0)throw invalid();
    return {sql:`substring(${text(0)} FROM (${args[1]!.sql})::integer${args[2]?` FOR (${args[2].sql})::integer`:''})`,type:'string'};
  }
  throw invalid();
}

export function maskSql(value:PolicySql,type:ScalarType):string {
  if(value.type!==type&&value.type!=='null')throw invalid();
  const scalar=type==='boolean'?`(${value.sql})::boolean`:type==='timestamp'?`to_char((${value.sql}) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`:type==='date'?`to_char((${value.sql}),'YYYY-MM-DD')`:`(${value.sql})::text`;
  return `CASE WHEN (${value.sql}) IS NULL THEN jsonb_build_object('type','null','value',NULL) ELSE jsonb_build_object('type','${type}','value',${scalar})${type==='timestamp'?"||jsonb_build_object('timezone','UTC')":''} END`;
}
