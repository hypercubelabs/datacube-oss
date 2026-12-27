// DAT-102: functions as the subject of the catalog, Tag Automations and SQL governance commands.
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
const name=str(255);
const fnType=en('string','integer','decimal','double','boolean','date','timestamp');
// DAT-156: `sqlType` is the type SQL declared when thinner than `type` (INT is integer/INTEGER, DECIMAL(10,2) is decimal); additive, non-smandative keeps BIGINT and DECIMAL(38,10).
const fnSqlType={type:'string',pattern:'^(INTEGER|BIGINT|SMALLINT|DECIMAL\\([0-9]{1,2},[0-9]{1,2}\\))$'};
const param=obj({name:id,type:fnType,sqlType:fnSqlType},['sqlType']);
// DAT-156: ENVIRONMENT (dependencies, environment_version) of CREATE FUNCTION; only the dependencies of the closed runtime list are accepted (without dynamic installation).
const fnEnvironment=obj({dependencies:arr({type:'string',minLength:1,maxLength:200},0,50),environmentVersion:{type:'string',pattern:'^(None|[1-9][0-9]{0,1})$'}},['environmentVersion']);
const fnFields={comment:{type:'string',maxLength:2000},parameters:arr(param,0,20),returnType:fnType,language:en('sql','python'),body:str(32768),deterministic:bool,runtime:{type:'string',pattern:'^[a-z0-9][a-z0-9.-]{0,62}@[1-9][0-9]{0,8}$'},parameterStyle:en('row','pandas'),handler:{type:'string',pattern:'^[A-Za-z_][A-Za-z0-9_]{0,127}$'},returnSqlType:fnSqlType,environment:fnEnvironment};
// DAT-110: runtime, parameterStyle and handler only exist in UDF Python (the chosen catalog runtime; PARAMETER STYLE PANDAS requires HANDLER).
const fnOptional=['comment','deterministic','runtime','parameterStyle','handler','returnSqlType','environment'];
const condition=obj({type:en('name','createdAt','updatedAt','description','owner','tag','tagValue','columnTag','lastQueriedAt','readQueryCount','writeQueryCount'),op:en('eq','neq','contains','startsWith','before','after','gt','lt','exists','missing'),key:str(256),value:str(256)},['key','value']);
const action=obj({op:en('add','remove'),key:str(256),value:str(256)},['value']);
const autoFields={name:str(256),scope:obj({catalog:id,schemas:nullable(arr(id,1,100)),assetType:en('table','volume')}),conditions:arr(condition,0,20),actions:arr(action,1,20),schedule:obj({cron:str(120),timezone:str(64)},['timezone']),status:en('active','paused')};
export const autoDraft=obj({scope:autoFields.scope,conditions:autoFields.conditions,actions:autoFields.actions});
export const schemas={
  GroupNesting:obj({parent:id,child:id,createdBy:id,createdAt:time}),
  GroupNestingPage:obj({items:arr(ref('GroupNesting'),0,1000)}),
  TagAutomationDescribeRequest:obj({text:str(16000),catalog:id},['catalog']),
  TagAutomationDraft:autoDraft,
  FunctionRequest:obj(fnFields,fnOptional),
  Function:obj({name,catalog:id,schema:id,...fnFields,owner:nullable(id),revision:int(1),createdAt:time,updatedAt:time},fnOptional),
  FunctionPage:obj({items:arr(ref('Function'),0,1000)}),
  TagAutomationRequest:obj(autoFields,['status']),
  TagAutomation:obj({id,...autoFields,ownerSubjectId:id,revision:int(1),lastRunAt:nullable(time),assetsTargeted:nullable(int()),createdAt:time,updatedAt:time}),
  TagAutomationPage:obj({items:arr(ref('TagAutomation'),0,1000)}),
  TagAutomationRun:obj({id,automationId:id,startedAt:time,finishedAt:time,assetsTargeted:int(),assetsChanged:int()}),
  // DAT-248 (GOV-10): Dry run. Same choice of assets and same execution actions, without recording anything; only the assets that ask can read enter.
  TagAutomationDryRun:obj({assetsTargeted:int(),assetsChanged:int(),truncated:bool,items:arr(obj({kind:en('dataset','volume'),id,name:str(256),schema:str(128),add:arr(obj({key:str(256),value:str(256)},['value']),0,50),remove:arr(obj({key:str(256),value:str(256)},['value']),0,50)}),0,100)}),
  SqlCommandRequest:obj({statement:str(65536),catalog:id,schema:id},['catalog','schema']),
  SqlCommandResult:obj({kind:str(64),columns:arr(obj({name:id,type:en('string')}),0,50),rows:arr(arr(nullable({type:'string',maxLength:100000}),0,50),0,10000),message:nullable(str(500))}),
};
const fnExample={comment:'mascara',parameters:[{name:'v',type:'string'}],returnType:'string',language:'sql',body:"'***'"};
const autoExample={name:'Marcar PII',scope:{catalog:'workspace',schemas:null,assetType:'table'},conditions:[{type:'name',op:'contains',value:'cliente'}],actions:[{op:'add',key:'pii',value:'email'}],schedule:{cron:'0 3 * * *',timezone:'UTC'}};
export const examples={GroupNesting:{parent:'chefes',child:'diretoria',createdBy:'ana',createdAt:'2026-10-28T00:00:00.000Z'},GroupNestingPage:{items:[]},TagAutomationDescribeRequest:{text:'Marcar tabelas com cliente no nome como pii',catalog:'workspace'},TagAutomationDraft:{scope:autoExample.scope,conditions:autoExample.conditions,actions:autoExample.actions},
  FunctionRequest:fnExample,Function:{name:'workspace.default.mask',catalog:'workspace',schema:'default',...fnExample,owner:'ana',revision:1,createdAt:'2026-10-27T00:00:00.000Z',updatedAt:'2026-10-27T00:00:00.000Z'},FunctionPage:{items:[]},
  TagAutomationRequest:autoExample,TagAutomation:{id:'auto-1',...autoExample,status:'active',ownerSubjectId:'ana',revision:1,lastRunAt:null,assetsTargeted:null,createdAt:'2026-10-27T00:00:00.000Z',updatedAt:'2026-10-27T00:00:00.000Z'},TagAutomationPage:{items:[]},
  TagAutomationRun:{id:'run-1',automationId:'auto-1',startedAt:'2026-10-27T00:00:00.000Z',finishedAt:'2026-10-27T00:00:00.000Z',assetsTargeted:0,assetsChanged:0},
  TagAutomationDryRun:{assetsTargeted:1,assetsChanged:1,truncated:false,items:[{kind:'dataset',id:'ds-1',name:'clientes',schema:'default',add:[{key:'pii',value:'email'}],remove:[]}]},
  SqlCommandRequest:{statement:'SHOW FUNCTIONS IN workspace.default'},SqlCommandResult:{kind:'show_functions',columns:[{name:'function',type:'string'}],rows:[],message:null}};
export const rejected=Object.keys(schemas).map(schema=>({schema,name:schema+': obrigatório',data:{}}));
export const endpoints=[['get','/v1/functions','dados','FunctionPage'],['get','/v1/functions/{catalog}/{schema}/{function}','dados','Function'],['put','/v1/functions/{catalog}/{schema}/{function}','dados','Function','FunctionRequest'],['delete','/v1/functions/{catalog}/{schema}/{function}','dados','Function'],
  ['get','/v1/tag-automations','dados','TagAutomationPage'],['post','/v1/tag-automations','dados','TagAutomation','TagAutomationRequest'],['put','/v1/tag-automations/{id}','dados','TagAutomation','TagAutomationRequest'],['delete','/v1/tag-automations/{id}','dados','TagAutomation'],['post','/v1/tag-automations/{id}/run','dados','TagAutomationRun'],
  ['post','/v1/sql-commands','dados','SqlCommandResult','SqlCommandRequest'],
  ['get','/v1/group-nesting','dados','GroupNestingPage'],['put','/v1/group-nesting/{parent}/{child}','dados','GroupNesting'],['delete','/v1/group-nesting/{parent}/{child}','dados','GroupNesting'],
  ['post','/v1/tag-automations:describe','dados','TagAutomationDraft','TagAutomationDescribeRequest'],
  ['post','/v1/tag-automations:dry-run','dados','TagAutomationDryRun','TagAutomationRequest']];
export function decorateOperation(method,path,op){
  if(path==='/v1/tags/{kind}/{id}'&&method==='get')op.parameters=[...(op.parameters??[]),{name:'includeInherited',in:'query',schema:bool}];
  if(path==='/v1/functions'&&method==='get')op.parameters=[{name:'catalog',in:'query',required:true,schema:id},{name:'schema',in:'query',required:true,schema:id}];
  if(path.startsWith('/v1/functions/')||path.startsWith('/v1/tag-automations')||path==='/v1/sql-commands'||path.startsWith('/v1/group-nesting/')){
    if(method!=='get'){
      const need=['IdempotencyKey',...(method==='delete'||method==='put'&&path.startsWith('/v1/tag-automations')?['IfMatch']:[])];
      for(const n of need)if(!op.parameters.some(p=>p.$ref?.endsWith('/'+n)))op.parameters.push({$ref:'#/components/parameters/'+n});
    }
  }
}
