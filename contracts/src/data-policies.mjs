import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
const principal=obj({kind:en('human','service','group'),id});
const principals=arr({anyOf:[principal,str(128)]},0,100);
export const policyTypes=['row_filter','column_mask','grant','deny'];
export const forTypes=['model','model_service','model_provider_service','agent_service','mcp_service','skill','table','volume','function','secret','schema','catalog'];
const fields={name:str(256),type:en(...policyTypes),securable:{type:'string',pattern:'^(metastore|catalog|schema|dataset):.+$',maxLength:512},
  scopeLevel:en('metastore','catalog','schema','dataset'),description:{type:'string',maxLength:2000},comment:{type:'string',maxLength:2000},
  toPrincipals:principals,exceptPrincipals:principals,tableCondition:str(8192),when:str(8192),
  matchColumns:arr(obj({alias:id,condition:str(8192)}),0,6),
  using:arr({oneOf:[obj({param:id,alias:id}),obj({param:id,constant:ref('TypedValue')})]},0,20),
  columns:arr(id,0,1000),functionName:str(256),functionVersion:id,expression:str(8192),direct:bool,
  forType:en(...forTypes),privileges:arr(en('EXECUTE','APPLY TAG','READ METADATA','MANAGE','MANAGE ACCESS CONTROL','READ VOLUME','WRITE VOLUME'),1,7),forTables:bool};
const optional=Object.keys(fields).filter(k=>!['name','type','securable'].includes(k));
const request=obj(fields,optional);
const exclusive={oneOf:[{required:['expression'],not:{required:['functionName']}},{required:['functionName'],not:{required:['expression']}}]};
// Filter and mask carry expression or function; grant and deny carry forType and privileges.
const executable={if:{properties:{type:{enum:['row_filter','column_mask']}},required:['type']},then:exclusive};
const directFields={functionName:fields.functionName,functionVersion:fields.functionVersion,expression:fields.expression,columns:fields.columns,using:fields.using};
const directRow={...obj(directFields,Object.keys(directFields)),allOf:[exclusive]};
const tagValue={type:'string',maxLength:256};
const tagBody={description:{type:'string',maxLength:4096},allowedValues:nullable(arr(tagValue,1,500)),propagation:bool};
const taggedAsset=obj({kind:en('catalog','schema','dataset','column','volume','function','model','view'),id:str(512),name:str(512),location:str(512),value:nullable(tagValue)});
export const schemas={
  DirectRowFilterRequest:directRow,
  DirectColumnMaskRequest:{...obj({column:id,...directFields},Object.keys(directFields)),allOf:[exclusive]},
  DirectRowFilter:obj({functionName:str(512),expression:str(8192),columns:arr(id,0,1000)},['functionName','expression']),
  DirectColumnMask:obj({functionName:str(512),expression:str(8192),using:arr({oneOf:[obj({param:id,alias:id}),obj({param:id,constant:ref('TypedValue')})]},0,20)},['functionName','expression']),
  DataPolicyRequest:{...request,description:'ABAC policy (row_filter, column_mask, grant, deny). A filter distinct by table and user and a mask distinct by column and user: two different block the query (UC_ABAC_MULTIPLE_ROW_FILTERS, UC_ABAC_MULTIPLE_COLUMN_MASKS); equals do not conflict. Name and object do not change after created. Closed scalar expressions, without subconsultation or effects. lower/upper use invariable ASCII conversion. governed metastore and tags belong to the tenant; only the installation admin manages them. Reading definitions requires READ METADATA, MANAGE or owner. Protected reading of historical snapshot or object without complete schema is refused.',allOf:[executable]},
  DataPolicy:{...obj({...fields,id,revision:int(1),inheritedFrom:nullable(str(512)),updatedAt:time},[...optional,'inheritedFrom','updatedAt']),allOf:[executable]},
  DataPolicyPage:obj({items:arr(ref('DataPolicy'),0,1000)}),
  PolicySqlPreview:obj({sql:str(32768)}),
  GovernedTagRequest:obj({key:str(256),...tagBody,assignTo:arr(principal,0,100)},['allowedValues','assignTo','description','propagation']),
  GovernedTag:obj({id,key:str(256),description:nullable(str(4096)),allowedValues:nullable(arr(tagValue,0,500)),ownerSubjectId:nullable(id),revision:int(1),system:bool,propagation:bool,createdAt:nullable(time),updatedAt:nullable(time)},['createdAt','updatedAt','ownerSubjectId']),
  GovernedTagPage:obj({items:arr(ref('GovernedTag'),0,1000)}),
  TaggedAsset:taggedAsset,
  GovernedTagDetail:obj({id,key:str(256),description:nullable(str(4096)),allowedValues:nullable(arr(tagValue,0,500)),ownerSubjectId:nullable(id),revision:int(1),system:bool,propagation:bool,createdAt:nullable(time),updatedAt:nullable(time),
    taggedAssets:obj({items:arr(ref('TaggedAsset'),0,200),nextCursor:nullable(str(2048))})},['createdAt','updatedAt','ownerSubjectId']),
};
const example={name:'Região permitida',type:'row_filter',securable:'catalog:workspace',expression:"region = 'BR'",toPrincipals:['all'],exceptPrincipals:[]};
const tag={id:'tag-1',key:'pii',description:null,allowedValues:['email'],ownerSubjectId:'ana',revision:1,system:false,propagation:false};
export const examples={DirectRowFilterRequest:{expression:"region = 'BR'"},DirectColumnMaskRequest:{column:'email',expression:'NULL'},DirectRowFilter:{functionName:'workspace.default.only_br',columns:['region']},DirectColumnMask:{functionName:'workspace.default.mask',using:[]},
  DataPolicyRequest:example,DataPolicy:{...example,id:'policy-1',revision:1},DataPolicyPage:{items:[]},PolicySqlPreview:{sql:'CREATE OR REPLACE POLICY x ON CATALOG workspace ROW FILTER f TO `account users` FOR TABLES'},
  GovernedTagRequest:{key:'pii',allowedValues:['email'],assignTo:[]},GovernedTag:tag,GovernedTagPage:{items:[]},
  TaggedAsset:{kind:'dataset',id:'dataset-1',name:'pedidos',location:'workspace.default',value:'email'},GovernedTagDetail:{...tag,taggedAssets:{items:[],nextCursor:null}}};
export const rejected=Object.keys(schemas).map(schema=>({schema,name:schema+': obrigatório',data:{}}));
export const endpoints=[['get','/v1/policies','dados','DataPolicyPage'],['post','/v1/policies','dados','DataPolicy','DataPolicyRequest'],['put','/v1/policies/{id}','dados','DataPolicy','DataPolicyRequest'],['delete','/v1/policies/{id}','dados','DataPolicy'],
  ['post','/v1/policies:preview-sql','dados','PolicySqlPreview','DataPolicyRequest'],
  ['get','/v1/governed-tags','dados','GovernedTagPage'],['post','/v1/governed-tags','dados','GovernedTag','GovernedTagRequest'],['get','/v1/governed-tags/{id}','dados','GovernedTagDetail'],['put','/v1/governed-tags/{id}','dados','GovernedTag','GovernedTagRequest'],['delete','/v1/governed-tags/{id}','dados','GovernedTag']];
export function extendDataSchemas(data){
  for(const key of ['description','tags'])data.TableMetadataRequest.required=data.TableMetadataRequest.required.filter(k=>k!==key);
  data.TableMetadataRequest.minProperties=1;
  Object.assign(data.TableMetadataRequest.properties,{rowFilter:nullable(ref('DirectRowFilterRequest')),columnMasks:arr(ref('DirectColumnMaskRequest'),0,1000)});
  Object.assign(data.TableDetail.properties,{rowFilter:nullable(ref('DirectRowFilterRequest')),columnMasks:arr(ref('DirectColumnMaskRequest'),0,1000)});
}
export function decorateOperation(method,path,operation){
  if(path==='/v1/policies'&&method==='get')operation.parameters=[{name:'securable',in:'query',required:true,schema:fields.securable},{name:'includeInherited',in:'query',schema:{type:'boolean'}},{name:'type',in:'query',schema:fields.type}];
  if(path==='/v1/governed-tags'&&method==='get')operation.parameters=[{name:'type',in:'query',schema:en('all','system','user')},{name:'q',in:'query',schema:{type:'string',maxLength:256}}];
  if(path==='/v1/governed-tags/{id}'&&method==='get')operation.parameters=[...(operation.parameters??[]),{name:'limit',in:'query',schema:int(1,200)},{name:'cursor',in:'query',schema:{type:'string',maxLength:2048}}];
  if(path.startsWith('/v1/policies')||path.startsWith('/v1/governed-tags'))if(method!=='get'&&path!=='/v1/policies:preview-sql'){
    for(const name of ['IdempotencyKey',...(path.includes('{id}')?['IfMatch']:[])])if(!operation.parameters.some(p=>p.$ref?.endsWith('/'+name)))operation.parameters.push({$ref:'#/components/parameters/'+name});
  }
}
