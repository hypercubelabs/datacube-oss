import { arr, bool, digest, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

const sourceName = { type:'string', pattern:'^[a-z][a-z0-9_]{0,63}$' };
const optionName = { type:'string', pattern:'^[A-Za-z][A-Za-z0-9_.-]{0,63}$' };
const value = { type:'string', maxLength:4096 };
const options = { type:'object', propertyNames:optionName, maxProperties:64, additionalProperties:value };
const secrets = { ...options, maxProperties:32, additionalProperties:{ oneOf:[ref('SecretRef'),str(4096)] } };
const targetName = { type:'string', pattern:'^[A-Za-z_][A-Za-z0-9_]{0,62}$' };
const target = obj({ catalog:targetName,schema:targetName,table:targetName });
const every = en('continuous','15m','hourly','daily','weekly');
const page = item => obj({ items:arr(ref(item),0,100),nextCursor:nullable(str(2048)) });
const destination = nullable(obj({ host:{type:'string',pattern:'^[a-z0-9][a-z0-9.-]{0,252}$'},port:int(1,65535),tls:bool }));

export const schemas = {
  ZerobusInsert: arr({type:'object',additionalProperties:{anyOf:[{type:'string'},{type:'number'},{type:'boolean'},{type:'null'}]}},1,500),
  ZerobusAccepted: obj({}),
  CustomConnectorParameter:obj({ name:optionName,type:en('string','integer','boolean'),required:bool,secret:bool,description:str(1024),defaultValue:value },['description','defaultValue']),
  CustomConnectorSpec:obj({ displayName:nullable(str(128)),parameters:arr(ref('CustomConnectorParameter'),0,32),externalOptions:arr(optionName,0,64) }),
  CustomConnectorLibraryRequest:obj({ volume:id,path:str(1024) }),
  CustomConnectorLibrary:obj({ volume:id,path:str(1024),revision:int(1),sha256:digest }),
  CustomConnectorRequest:obj({ sourceName,displayName:str(128),connectionSpec:str(16384),source:str(100000),libraries:arr(ref('CustomConnectorLibraryRequest'),0,8) },['displayName','libraries']),
  CustomConnector:obj({ ref:ref('ResourceRef'),sourceName,displayName:str(128),spec:ref('CustomConnectorSpec'),sourceDigest:digest,libraries:arr(ref('CustomConnectorLibrary'),0,8),ownerSubjectId:id,createdAt:time }),
  CustomConnectorPage:page('CustomConnector'),
  CustomConnectionRequest:obj({ connector:id,name:str(128),destination,options,secrets }),
  CustomConnection:obj({ ref:ref('ResourceRef'),connector:ref('ResourceRef'),name:str(128),destination,options,secretNames:arr(optionName,0,32),ownerSubjectId:id,revision:int(1),createdAt:time }),
  CustomConnectionPage:page('CustomConnection'),
  CustomSourceRequest:obj({ table:str(256),tableOptions:options }),
  CustomSourceDescription:obj({ name:str(256),columns:arr(ref('LogicalColumn'),1,200),ingestionType:en('snapshot','append','cdc','cdc_with_deletes'),primaryKeys:arr(str(128),0,200),cursorField:nullable(str(128)) }),
  CustomIngestionRequest:obj({ source:ref('CustomSourceRequest'),discovery:id,target }),
  CustomOperation:obj({
    ref:ref('ResourceRef'),connection:ref('ResourceRef'),kind:en('list','describe','ingest'),state:en('queued','running','succeeded','failed'),run:ref('ResourceRef'),
    tables:nullable(arr(str(256),0,1000)),description:nullable(ref('CustomSourceDescription')),target:nullable(ref('ResourceRef')),snapshot:nullable(ref('SnapshotRef')),rows:nullable(int(0,100000)),failureCode:nullable(en('execution_failed','snapshot_unconfirmed','credential_rejected','egress_denied','provider_unreachable','object_unavailable','response_invalid','limit_exceeded','rate_limited','redirect_denied')),createdAt:time,
  }),
  CustomScheduleRequest:obj({ connection:id,name:str(128),ingestion:ref('CustomIngestionRequest'),every }),
  CustomSchedule:obj({ ref:ref('ResourceRef'),connection:ref('ResourceRef'),name:str(128),ingestion:ref('CustomIngestionRequest'),every,state:en('active','paused'),nextRunAt:time,lastIngestion:nullable(ref('ResourceRef')),failures:int(),revision:int(1),createdAt:time }),
  CustomSchedulePage:page('CustomSchedule'),
};

const r=(kind,id)=>({tenantId:'tenant-a',workspaceId:'ws-1',kind,id,version:'1'});
const at='2026-11-03T13:00:00Z';
const hash='sha256:'+'a'.repeat(64);
const parameter={name:'token',type:'string',required:true,secret:true};
const declaration={displayName:'Pedidos',parameters:[parameter],externalOptions:[]};
const connector={ref:r('custom-connector','custom-1'),sourceName:'orders',displayName:'Pedidos',spec:declaration,sourceDigest:hash,libraries:[],ownerSubjectId:'ana',createdAt:at};
const connection={ref:r('custom-connection','connection-1'),connector:connector.ref,name:'Pedidos',destination:null,options:{},secretNames:['token'],ownerSubjectId:'ana',revision:1,createdAt:at};
const source={table:'orders',tableOptions:{}};
const description={name:'orders',columns:[{name:'id',type:'integer',nullable:false}],ingestionType:'append',primaryKeys:['id'],cursorField:'id'};
const ingestion={source,discovery:'operation-1',target:{catalog:'workspace',schema:'default',table:'orders'}};
const schedule={ref:r('custom-schedule','schedule-1'),connection:connection.ref,name:'Pedidos',ingestion,every:'hourly',state:'active',nextRunAt:at,lastIngestion:null,failures:0,revision:1,createdAt:at};
export const examples={
  ZerobusInsert:[{id:1,amount:2.5}],ZerobusAccepted:{},
  CustomConnectorParameter:parameter,CustomConnectorSpec:declaration,CustomConnectorLibraryRequest:{volume:'volume-1',path:'sdk-1.0-py3-none-any.whl'},CustomConnectorLibrary:{volume:'volume-1',path:'sdk-1.0-py3-none-any.whl',revision:1,sha256:hash},
  CustomConnectorRequest:{sourceName:'orders',connectionSpec:'display_name: Pedidos',source:'class LakeflowConnect: pass'},CustomConnector:connector,CustomConnectorPage:{items:[connector],nextCursor:null},
  CustomConnectionRequest:{connector:connector.ref.id,name:'Pedidos',destination:null,options:{},secrets:{token:'credential-synthetic'}},CustomConnection:connection,CustomConnectionPage:{items:[connection],nextCursor:null},
  CustomSourceRequest:source,CustomSourceDescription:description,CustomIngestionRequest:ingestion,
  CustomOperation:{ref:r('custom-ingestion','operation-1'),connection:connection.ref,kind:'list',state:'queued',run:r('run','run-1'),tables:null,description:null,target:null,snapshot:null,rows:null,failureCode:null,createdAt:at},
  CustomScheduleRequest:{connection:connection.ref.id,name:'Pedidos',ingestion,every:'hourly'},CustomSchedule:schedule,CustomSchedulePage:{items:[schedule],nextCursor:null},
};
export const rejected=Object.entries(examples).map(([schema,data])=>({name:schema+': objeto fechado',schema,data:{...data,unexpected:true}}));
export const endpoints=[
  ['post','/zerobus/v1/tables/{table}/insert','dados','ZerobusAccepted','ZerobusInsert'],
  ['post','/v1/custom-connectors','dados','CustomConnector','CustomConnectorRequest'],
  ['post','/v1/custom-connectors/presets/fhir-r4','dados','CustomConnector','ODataTestRequest'],
  ['post','/v1/custom-connectors/presets/hl7-v2','dados','CustomConnector','ODataTestRequest'],
  ['post','/v1/custom-connectors/presets/dicomweb','dados','CustomConnector','ODataTestRequest'],
  ['post','/v1/custom-connectors/presets/kafka','dados','CustomConnector','ODataTestRequest'],
  ['get','/v1/custom-connectors','dados','CustomConnectorPage'],
  ['get','/v1/custom-connectors/{id}','dados','CustomConnector'],
  ['post','/v1/custom-connections','dados','CustomConnection','CustomConnectionRequest'],
  ['get','/v1/custom-connections','dados','CustomConnectionPage'],
  ['get','/v1/custom-connections/{id}','dados','CustomConnection'],
  ['post','/v1/custom-connections/{id}/test','dados','CustomOperation','ODataTestRequest'],
  ['post','/v1/custom-connections/{id}/describe','dados','CustomOperation','CustomSourceRequest'],
  ['post','/v1/custom-connections/{id}/ingestions','dados','CustomOperation','CustomIngestionRequest'],
  ['get','/v1/custom-ingestions/{id}','dados','CustomOperation'],
  ['post','/v1/custom-schedules','dados','CustomSchedule','CustomScheduleRequest'],
  ['get','/v1/custom-schedules','dados','CustomSchedulePage'],
  ['get','/v1/custom-schedules/{id}','dados','CustomSchedule'],
  ['post','/v1/custom-schedules/{id}/pause','dados','CustomSchedule','ODataTestRequest'],
  ['post','/v1/custom-schedules/{id}/resume','dados','CustomSchedule','ODataTestRequest'],
];
export function decorateOperation(method,path,operation){
  if(path === '/zerobus/v1/tables/{table}/insert'){
    operation.responses['200']={...operation.responses['201'],description:'Batch staged and queued durably.',
      headers:{Location:{schema:{type:'string'},description:'Run status in /v1/runs/{id}.'}}};
    delete operation.responses['201'];
    return;
  }
  if(!path.startsWith('/v1/custom-'))return;
  if(method==='get'&&!path.endsWith('/{id}'))operation.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100,default:50}});
  if(method==='post'&&path.startsWith('/v1/custom-connections/{id}/')){
    operation.responses['202']={
      ...operation.responses['201'],description:'Custom Connector accepted; monitor in /v1/custom-ingestions/{id}.',
      headers:{...operation.responses['201'].headers,Location:{schema:{type:'string'}}},
      links:{status:{operationId:'get__v1_custom_ingestions_id_',parameters:{id:'$response.body#/ref/id'}}},
    };
    delete operation.responses['201'];
  }
  if(method==='post'&&path.startsWith('/v1/custom-schedules/{id}/')){
    operation.responses['200']=operation.responses['201'];
    delete operation.responses['201'];
  }
}
