import {arr,bool,digest,en,id,int,literal,nullable,obj,ref,str,time} from './common.mjs';
import {logic} from './logic.mjs';
const text = maxLength => ({type:'string',maxLength});
const version = {type:'string',pattern:'^v[1-9][0-9]*$',maxLength:32};
const caseIds = {...arr(id,1,5),uniqueItems:true};
const target = obj({kind:en('logic','studio'),id});
const fixedTarget = obj({...target.properties,version});
const input = {oneOf:[
  obj({kind:literal('logic'),inputs:logic.LogicRunRequest.properties.inputs}),
  obj({kind:literal('studio'),prompt:str(16000),variables:arr(ref('StudioVariableValue'),0,8)}),
]};
const evaluator = {oneOf:[obj({kind:literal('exact'),expected:text(32768)}),obj({kind:literal('contains'),expected:str(32768)})]};
const error = nullable(en('unsupported_tool','target_unavailable','execution_failed','budget_exceeded','interrupted','cancelled'));
const metadata = {
  ref:ref('ResourceRef'),suite:ref('ResourceRef'),target:fixedTarget,revision:int(1),
  state:en('pending','running','completed','cancelled'),caseIds,createdAt:time,updatedAt:time,
};
export const userEvaluations = {
  UserEvaluationTarget:target,
  UserEvaluationInput:input,
  UserEvaluationEvaluator:evaluator,
  UserEvaluationCase:obj({id,name:str(200),input,evaluator}),
  UserEvaluationSuiteDefinition:obj({name:str(200),target,cases:arr(ref('UserEvaluationCase'),0,5)}),
  UserEvaluationSuite:obj({ref:ref('ResourceRef'),revision:int(1),definition:ref('UserEvaluationSuiteDefinition'),createdAt:time,updatedAt:time}),
  UserEvaluationSuitePage:obj({items:arr(ref('UserEvaluationSuite'),0,100),nextCursor:nullable(str(2048))}),
  UserEvaluationRunRequest:obj({version,caseIds},['caseIds']),
  UserEvaluationCommand:obj({}),
  UserEvaluationRunSummary:obj(metadata),
  UserEvaluationCaseResult:obj({
    caseId:id,state:en('pending','running','passed','failed','error','interrupted','cancelled'),
    output:nullable(text(32768)),score:nullable(bool),durationMs:nullable(int()),
    inputTokens:nullable(int()),outputTokens:nullable(int()),modelInvocations:arr(ref('ResourceRef'),0,100),error,
  }),
  UserEvaluationMetrics:obj({total:int(1,5),completed:int(0,5),passed:int(0,5),failed:int(0,5),errors:int(0,5),durationMs:int(),inputTokens:nullable(int()),outputTokens:nullable(int())}),
  UserEvaluationRun:obj({...metadata,definition:ref('UserEvaluationSuiteDefinition'),fingerprint:digest,cases:arr(ref('UserEvaluationCaseResult'),1,5),metrics:ref('UserEvaluationMetrics')}),
  UserEvaluationRunPage:obj({items:arr(ref('UserEvaluationRunSummary'),0,100),nextCursor:nullable(str(2048))}),
};

export const evaluationEndpoints = [
  ['post','/v1/evaluation-suites','tess','UserEvaluationSuite','UserEvaluationSuiteDefinition'],
  ['get','/v1/evaluation-suites','tess','UserEvaluationSuitePage'],
  ['get','/v1/evaluation-suites/{id}','tess','UserEvaluationSuite'],
  ['put','/v1/evaluation-suites/{id}','tess','UserEvaluationSuite','UserEvaluationSuiteDefinition'],
  ['post','/v1/evaluation-suites/{id}/runs','tess','UserEvaluationRun','UserEvaluationRunRequest'],
  ['get','/v1/evaluation-suites/{id}/runs','tess','UserEvaluationRunPage'],
  ['get','/v1/evaluation-runs/{id}','tess','UserEvaluationRun'],
  ['post','/v1/evaluation-runs/{id}/cases/{caseId}/execute','tess','UserEvaluationRun','UserEvaluationCommand'],
  ['post','/v1/evaluation-runs/{id}/cancel','tess','UserEvaluationRun','UserEvaluationCommand'],
];
export function evaluationPaths(paths) {
  const r = name => ({$ref:'./datacube.schema.json#/$defs/'+name});
  const problem = {description:'Refuse without private content.',content:{'application/problem+json':{schema:r('Problem')}}};
  for (const [method,url,owner,schema,body] of evaluationEndpoints) {
    const write = ['post','put'].includes(method);
    const parameters = [...url.matchAll(/\{(\w+)\}/g)].map(([,name])=>({name,in:'path',required:true,schema:id}));
    if(write)parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
    if(write&&url.includes('{id}'))parameters.push({$ref:'#/components/parameters/IfMatch'});
    if(method==='get'&&url==='/v1/evaluation-suites')parameters.push(
      {name:'targetKind',in:'query',schema:en('logic','studio')},{name:'targetId',in:'query',schema:id});
    if(method==='get'&&['/v1/evaluation-suites','/v1/evaluation-suites/{id}/runs'].includes(url))parameters.push(
      {name:'limit',in:'query',schema:int(1,100)},{name:'cursor',in:'query',schema:str(2048)});
    const code=method==='post'&&['/v1/evaluation-suites','/v1/evaluation-suites/{id}/runs'].includes(url)?201:200;
    (paths[url]??={})[method]={
      operationId:method+'_'+url.replace(/[^A-Za-z0-9]+/g,'_').replace(/^_|_$/g,''),
      tags:[owner],'x-owner':owner,security:[{sessionBearer:[]}],parameters,
      ...(body?{requestBody:{required:true,content:{'application/json':{schema:r(body)}}}}:{}),
      responses:{[code]:{description:'Private result authorized at the time of reading.',content:{'application/json':{schema:r(schema)}}},
        ...Object.fromEntries([400,401,403,404,409,422,429,503].map(code=>[code,problem]))},
    };
  }
}
