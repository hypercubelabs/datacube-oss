import { autoDraft } from './governance-abac.mjs';
import { obj, ref, str, id, arr, int, en, literal, nullable, decimal, bool } from './common.mjs';
const dataset = { ...ref('ResourceRef'), allOf: [{ type:'object', properties:{kind:literal('dataset')} }] };
const shared = { modelPolicy:id, maxOutputTokens:int(64,4096) };
const datasets = arr(dataset,0,16);
const descriptionLanguage={type:'string',pattern:'^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$',maxLength:35};
export const assistantRequests = {
  'notebook.generate':'TessNotebookGenerateRequest',
  'sql.generate':'TessSqlGenerateRequest', 'sql.explain':'TessSqlExplainRequest', 'sql.fix':'TessSqlFixRequest',
  'catalog.describe':'TessCatalogDescribeRequest', 'catalog.ask':'TessCatalogAskRequest', 'dashboard.widget':'TessDashboardWidgetRequest', 'automation.describe':'TessAutomationDescribeRequest',
};
const payloads = {
  'notebook.generate':obj({language:en('python','sql'),code:str(32768),explanation:str(32768)}),
  'sql.generate':obj({sql:str(32768)}), 'sql.fix':obj({sql:str(32768)}), 'sql.explain':obj({explanation:str(32768)}),
  'catalog.describe':obj({description:str(12000),columns:arr(obj({name:id,description:str(2000)}),0,256)},['columns']),
  'catalog.ask':obj({explanation:str(32768)}), 'dashboard.widget':obj({widget:ref('DashboardWidget')}), 'automation.describe':autoDraft,
};
export const tessAssistant = {
  TessNotebookGenerateRequest:obj({...shared,prompt:str(16000),language:en('python','sql'),cellSource:{type:'string',maxLength:16000},neighbors:arr(obj({language:en('python','sql'),source:{type:'string',maxLength:4000}}),0,8),datasets},['neighbors']),
  // execute: at the request of the screen (Ask), the server saves the query generated as internal and the wheel with the permission of the person; the answer only brings the run reference (the lines are read in GET /v1/results/{id}).
  TessSqlGenerateRequest:obj({...shared,prompt:str(16000),datasets,execute:bool},['execute']),
  TessSqlExplainRequest:obj({...shared,sql:str(16000),datasets}),
  TessSqlFixRequest:obj({...shared,sql:str(16000),error:str(8000),datasets}),
  TessCatalogDescribeRequest:{description:'Suggestion requires reading; apply requires writing by the PUT of the owner. language is language tag (pattern en). Dataset reference with columns preserves suggestions of columns in batch; kind/id describes catalog, schema, dataset, qualified column or volume.',oneOf:[obj({...shared,dataset,language:descriptionLanguage,columns:{...arr(id,1,256),uniqueItems:true}},['columns','language']),obj({...shared,kind:en('catalog','schema','dataset','column','volume'),id:str(512),language:descriptionLanguage,columns:{...arr(id,1,256),uniqueItems:true}},['modelPolicy','maxOutputTokens','columns','language'])]},
  TessAutomationDescribeRequest:obj({...shared,prompt:str(16000)}),
  TessCatalogAskRequest:obj({...shared,dataset,resultId:id,prompt:str(16000)}),
  TessDashboardWidgetRequest:obj({...shared,prompt:str(16000),datasets,currentWidget:ref('DashboardWidget')},['currentWidget']),
  TessAssistantResponse:{oneOf:Object.entries(payloads).map(([operation,payload])=>obj({ref:ref('ResourceRef'),operation:literal(operation),answer:str(32768),payload,sources:arr(ref('Source'),0,32),modelInvocation:ref('ResourceRef'),usage:obj({inputTokens:nullable(int()),outputTokens:nullable(int()),costUsd:nullable(decimal),costKind:en('observed','not_measured'),cachedInputTokens:int()},['cachedInputTokens']),...(operation==='sql.generate'?{run:ref('ResourceRef')}:{})},operation==='sql.generate'?['run']:[]))},
  // Prefer: respond-async: 202 with the response id (read later in GET /v1/tess/assistant-responses/{id}) and the invocation receipt, accompanied by events.
  TessAssistantAccepted:obj({assistantResponseId:id,invocation:ref('TessInvocationReceipt')}),
  TessAssistantResponsePage:obj({items:arr(ref('TessAssistantResponse'),0,1),nextCursor:literal(null)}),
};
// A limited response is a collection of cardinality 1; there is no SSE or cursor emitted.
export function tessAssistantPaths(paths){
  const preferAsync={name:'Prefer',in:'header',required:false,schema:{type:'string',pattern:'^respond-async$'},description:'respond-async returns 202 with the invocation receipt instead of waiting for the answer (up to 120 s).'};
  for(const [operation,schema] of Object.entries(assistantRequests)){
    const path='/v1/tess/'+operation.replace('.', '/');
    paths[path]={post:{operationId:'post_'+path.slice(1).replaceAll('/','_'),tags:['tess'],'x-owner':'tess','x-implementation-status':'implemented',security:[{sessionBearer:[]}],parameters:[{$ref:'#/components/parameters/RequestId'},{$ref:'#/components/parameters/IdempotencyKey'},preferAsync],requestBody:{required:true,content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+schema}}}},responses:{...responses('TessAssistantResponse'),202:{description:'Prefer: respond-async. Accepted; follow the call for events and read the answer in GET /v1/tess/assistant-responses/{id}.',headers:{Location:{schema:{type:'string'}}},links:{status:{operationId:'get_v1_tess_assistant_responses_id_status'}},content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/TessAssistantAccepted'}}}}}}};
  }
  paths['/v1/tess/assistant-responses/{id}']={get:{operationId:'get_v1_tess_assistant_responses_id',tags:['tess'],'x-owner':'tess','x-implementation-status':'implemented',security:[{sessionBearer:[]}],parameters:[{$ref:'#/components/parameters/RequestId'},{name:'id',in:'path',required:true,schema:id},{$ref:'#/components/parameters/Cursor'},{$ref:'#/components/parameters/Limit'}],responses:responses('TessAssistantResponsePage')}};
  // 202 monitor: the response id and the current invocation receipt (durationable events come from GET /v1/agent-invocations/{id}/events).
  paths['/v1/tess/assistant-responses/{id}/status']={get:{operationId:'get_v1_tess_assistant_responses_id_status',tags:['tess'],'x-owner':'tess','x-implementation-status':'implemented',security:[{sessionBearer:[]}],parameters:[{$ref:'#/components/parameters/RequestId'},{name:'id',in:'path',required:true,schema:id}],responses:responses('TessAssistantAccepted')}};
}
function responses(name){return {200:{description:'Limited hint; revalidated sources in reading and replay.',content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+name}}}},...Object.fromEntries([400,401,403,404,409,422,429,503].map(n=>[n,{$ref:'#/components/responses/Problem'}]))};}
