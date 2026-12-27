import {arr,bool,digest,en,id,int,literal,nullable,obj,ref,str,time} from './common.mjs';
const variable={type:'string',pattern:'^[A-Za-z][A-Za-z0-9_]{0,63}$'};
const optionalName={name:str(200)};
const named=(fields)=>obj({id:variable,...optionalName,...fields},['name']);
const map=(value,max)=>({type:'object',maxProperties:max,propertyNames:variable,additionalProperties:value});
const path=arr(variable,0,4);
const input={oneOf:[obj({id:variable,name:str(200),kind:literal('text'),required:bool}),obj({id:variable,name:str(200),kind:literal('object'),required:bool,objectType:ref('ResourceRef'),select:arr(id,1,32)})]};
const binding={oneOf:[obj({literal:ref('TypedValue')}),obj({input:variable,path},['path']),obj({blockId:variable,path},['path'])]};
const block={oneOf:[
 named({kind:literal('object-query'),objectType:ref('ResourceRef'),select:arr(id,1,32),limit:int(1,50),filters:arr(obj({property:id,operator:en('eq','lt','gt','contains'),value:ref('TypedValue')}),0,8)}),
 named({kind:literal('semantic-search'),indexIds:arr(ref('ResourceRef'),1,8),query:str(4000),maxChunks:int(1,10)}),
 named({kind:literal('llm'),instruction:{type:'string',maxLength:16000}}),
 named({kind:literal('action-proposal'),definition:ref('ResourceRef'),parameters:map(binding,100)}),
]};
const runMeta={ref:ref('ResourceRef'),function:ref('ResourceRef'),version:int(1),state:en('running','succeeded','failed','interrupted'),createdAt:time,updatedAt:time};
export const logic={
 LogicBinding:binding,
 LogicBlock:block,
 LogicFunctionDefinition:obj({name:str(200),description:{type:'string',maxLength:4000},inputs:arr(input,0,16),blocks:arr(ref('LogicBlock'),0,12),output:obj({blockId:nullable(variable),path},['path'])},['description']),
 LogicFunction:obj({ref:ref('ResourceRef'),ownerSubjectId:id,revision:int(1),definition:ref('LogicFunctionDefinition'),createdAt:time,updatedAt:time}),
 LogicFunctionPage:obj({items:arr(ref('LogicFunction'),0,100),nextCursor:nullable(str(2048))}),
 LogicVersion:obj({ref:ref('ResourceRef'),function:ref('ResourceRef'),version:int(1),definition:ref('LogicFunctionDefinition'),publishedAt:time}),
 LogicVersionPage:obj({items:arr(ref('LogicVersion'),0,100),nextCursor:nullable(str(2048))}),
 LogicPublishRequest:obj({}),
 LogicRunInput:{oneOf:[obj({text:{type:'string',maxLength:32768}}),obj({objectId:id})]},
 LogicRunRequest:obj({expectedRevision:int(1),version:{type:'string',pattern:'^v[1-9][0-9]*$'},inputs:map(ref('LogicRunInput'),16)},['version']),
 LogicTraceBlock:obj({id:variable,kind:en('object-query','semantic-search','llm','action-proposal'),state:en('succeeded','failed','skipped'),durationMs:int(0),inputDigest:digest,outputDigest:digest,input:{type:'string',maxLength:131072},output:{type:'string',maxLength:32768},modelInvocation:ref('ResourceRef'),inputTokens:nullable(int(0)),outputTokens:nullable(int(0))},['outputDigest','input','output','modelInvocation','inputTokens','outputTokens']),
 LogicRunSummary:obj(runMeta),
 LogicRun:obj({...runMeta,output:nullable({type:'string',maxLength:32768}),debug:obj({blocks:arr(ref('LogicTraceBlock'),0,12),durationMs:int(0),inputTokens:nullable(int(0)),outputTokens:nullable(int(0))}),modelInvocation:nullable(ref('ResourceRef')),proposal:nullable(ref('ResourceRef')),proposalReady:bool,error:nullable(en('permission_changed','source_changed','deadline_exceeded','provider_unavailable','invalid_input','limit_exceeded','interrupted'))},['modelInvocation','proposal','error']),
 LogicRunPage:obj({items:arr(ref('LogicRunSummary'),0,100),nextCursor:nullable(str(2048))}),
 LogicProposalRequest:obj({blockId:variable}),
 LogicProposalResult:obj({proposal:ref('ResourceRef')}),
};
const problem={$ref:'#/components/responses/Problem'};
export const logicEndpoints=[
 ['get','/v1/logic-functions','tess','LogicFunctionPage'],
 ['post','/v1/logic-functions','tess','LogicFunction','LogicFunctionDefinition'],
 ['get','/v1/logic-functions/{id}','tess','LogicFunction'],
 ['put','/v1/logic-functions/{id}','tess','LogicFunction','LogicFunctionDefinition'],
 ['post','/v1/logic-functions/{id}/versions','tess','LogicVersion','LogicPublishRequest'],
 ['get','/v1/logic-functions/{id}/versions','tess','LogicVersionPage'],
 ['post','/v1/logic-functions/{id}/runs','tess','LogicRun','LogicRunRequest'],
 ['get','/v1/logic-functions/{id}/runs','tess','LogicRunPage'],
 ['get','/v1/logic-runs/{id}','tess','LogicRun'],
 ['post','/v1/logic-runs/{id}/proposals','tess','LogicProposalResult','LogicProposalRequest'],
];
const response=(schema,code=200)=>({[code]:{description:'Resultado.',content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+schema}}}},...Object.fromEntries([400,401,403,404,409,422,429,503].map(x=>[x,problem]))});
export function logicPaths(paths){
 const auth=[{sessionBearer:[]}],key={$ref:'#/components/parameters/IdempotencyKey'},match={$ref:'#/components/parameters/IfMatch'},param={name:'id',in:'path',required:true,schema:id};
 const paging=[{name:'limit',in:'query',schema:int(1,100)},{name:'cursor',in:'query',schema:str(2048)}];
 const add=(method,url,schema,{body,code=200,cas=false,page=false}={})=>{
  const write=['post','put'].includes(method),parameters=[...(url.includes('{id}')?[param]:[]),...(write?[key]:[]),...(cas?[match]:[]),...(page?paging:[])];
  (paths[url]??={})[method]={operationId:method+'_'+url.replace(/[^A-Za-z0-9]+/g,'_').replace(/^_|_$/g,''),tags:['tess'],'x-owner':'tess',security:auth,...(parameters.length?{parameters}:{}),...(body?{requestBody:{required:true,content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+body}}}}}:{}),responses:response(schema,code)};
 };
 add('get','/v1/logic-functions','LogicFunctionPage',{page:true});
 add('post','/v1/logic-functions','LogicFunction',{body:'LogicFunctionDefinition',code:201});
 add('get','/v1/logic-functions/{id}','LogicFunction');
 add('put','/v1/logic-functions/{id}','LogicFunction',{body:'LogicFunctionDefinition',cas:true});
 add('post','/v1/logic-functions/{id}/versions','LogicVersion',{body:'LogicPublishRequest',code:201,cas:true});
 add('get','/v1/logic-functions/{id}/versions','LogicVersionPage',{page:true});
 add('post','/v1/logic-functions/{id}/runs','LogicRun',{body:'LogicRunRequest',cas:true});
 add('get','/v1/logic-functions/{id}/runs','LogicRunPage',{page:true});
 add('get','/v1/logic-runs/{id}','LogicRun');
 add('post','/v1/logic-runs/{id}/proposals','LogicProposalResult',{body:'LogicProposalRequest',code:201,cas:true});
}
