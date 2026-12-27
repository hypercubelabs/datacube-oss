// Workspace scopes under the Catalog owner. Answers deliver key metadata.
import {arr,bool,int,obj,ref,str,time} from './common.mjs';
const uuid={type:'string',pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'};
const scopeName={type:'string',pattern:'^[A-Za-z0-9_@.-]{1,128}$'};
const keyName={type:'string',pattern:'^(?!\\.{1,2}$)[A-Za-z0-9_.-]{1,128}$'};
export const schemas={
 SecretScopeName:obj({id:uuid,name:scopeName}),
 SecretScope:obj({id:uuid,name:scopeName,revision:int(1),createdAt:time,updatedAt:time,access:obj({canRead:bool,canWrite:bool,canManage:bool})}),
 SecretScopePage:obj({items:arr(ref('SecretScopeName'),0,1000)}),
 SecretScopeCreateRequest:obj({name:scopeName}),
 SecretScopeKey:obj({id:uuid,name:keyName,revision:int(1),updatedAt:time}),
 SecretScopeKeyPage:obj({items:arr(ref('SecretScopeKey'),0,200),revision:int(1),nextCursor:{anyOf:[str(512),{type:'null'}]}}),
 SecretScopeKeyRequest:obj({value:{type:'string',minLength:1,maxLength:65536}}),
 SecretScopeKeyResult:obj({key:ref('SecretScopeKey'),revision:int(1)}),
};
const at='2026-11-07T00:00:00Z',id='01a19e5d-f46d-7213-8301-df6bbf057187';
const scope={id,name:'app_credentials',revision:1,createdAt:at,updatedAt:at,access:{canRead:true,canWrite:true,canManage:true}};
const key={id:'0659654b-371b-4dc4-b093-1d154ff2dbf3',name:'api_key',revision:1,updatedAt:at};
export const examples={SecretScopeName:{id,name:scope.name},SecretScope:scope,SecretScopePage:{items:[{id,name:scope.name}]},SecretScopeCreateRequest:{name:scope.name},SecretScopeKey:key,SecretScopeKeyPage:{items:[key],revision:2,nextCursor:null},SecretScopeKeyRequest:{value:'fixture-value'},SecretScopeKeyResult:{key,revision:2}};
export const rejected=[
 ...Object.keys(schemas).map(schema=>({schema,name:schema+' obrigatório',data:{}})),
 {schema:'SecretScopeCreateRequest',name:'sem separador de caminho',data:{name:'scope/key'}},
 {schema:'SecretScopeKeyRequest',name:'somente valor',data:{value:'fixture',provider:'local'}},
 {schema:'SecretScopeKey',name:'metadados não entregam valor',data:{...key,value:'fixture'}},
 {schema:'SecretScopeKey',name:'segmento de caminho reservado',data:{...key,name:'..'}},
];
export const endpoints=[
 ['get','/v1/secret-scopes','dados','SecretScopePage'],
 ['post','/v1/secret-scopes','dados','SecretScope','SecretScopeCreateRequest'],
 ['get','/v1/secret-scopes/{scopeId}','dados','SecretScope'],
 ['delete','/v1/secret-scopes/{scopeId}','dados','SecretScope'],
 ['get','/v1/secret-scopes/{scopeId}/keys','dados','SecretScopeKeyPage'],
 ['put','/v1/secret-scopes/{scopeId}/keys/{key}','dados','SecretScopeKeyResult','SecretScopeKeyRequest'],
 ['delete','/v1/secret-scopes/{scopeId}/keys/{key}','dados','SecretScopeKeyResult'],
];
export function decorateOperation(method,path,op){
 if(!path.startsWith('/v1/secret-scopes'))return;
 op['x-implementation-status']='implemented';
 op.parameters=(op.parameters??[]).filter(p=>!['#/components/parameters/IfMatch','#/components/parameters/IdempotencyKey'].includes(p.$ref));
 for(const parameter of op.parameters){
  if(parameter.name==='scopeId')parameter.schema=uuid;
  if(parameter.name==='key')parameter.schema=keyName;
 }
 if(method!=='get')op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
 if(method==='put'||method==='delete')op.parameters.push({$ref:'#/components/parameters/IfMatch'});
 if(method==='get'&&path.endsWith('/keys'))op.parameters.push({name:'limit',in:'query',schema:int(1,200)},{name:'cursor',in:'query',schema:str(512)});
 if(method==='delete'){
  op.responses['204']={description:'Object withdrawn and revisions of the re-operated safe.'};delete op.responses['200'];delete op.responses['201'];
 }else if(method==='get'||method==='put'){
  op.responses['200']={...(op.responses['201']??op.responses['200']),description:'Current metadata, after authorization.'};delete op.responses['201'];
 }
 op.description='Workspace secrets. Scope names are visible to current members. Access to keys and mutations use ACL of the entire scope. If-Match corresponds to scope revision, including when recording or deleting a key. UTF-8 values have up to 65536 bytes and remain encrypted in the safe. Replies and receipts deliver metadata. Rotation revokes the previous revision in the same transaction. Names are unique without box distinction. Recreation receives new UUID.';
}
