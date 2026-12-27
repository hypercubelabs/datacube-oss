import {arr,dictionary,digest,en,id,int,nullable,obj,ref,str,time} from './common.mjs';

const error=nullable(en('limit','timeout','unavailable','stale','failed','source_access_denied','invalid_key','invalid_source'));
const tableName={type:'string',pattern:'^[A-Za-z0-9_]{1,63}\\.[A-Za-z0-9_]{1,63}\\.[A-Za-z0-9_]{1,63}$'};
export const semanticSearch={
  SemanticSourceRequest:{oneOf:[
    obj({kind:en('document'),documentId:id}),
    obj({kind:en('object'),objectId:id,properties:arr(id,1,8)}),
    obj({kind:en('type'),typeId:id,properties:arr(id,1,8)}),
    obj({kind:en('media'),objectId:id,property:id,extractionId:id}),
    obj({kind:en('table'),table:tableName,primaryKey:str(128),textColumn:str(128),columns:arr(str(128),0,8),syncMode:en('triggered')},['columns','syncMode']),
  ]},
  SemanticIndexRequest:obj({name:str(160),sources:arr(ref('SemanticSourceRequest'),1,32),endpointId:id},['endpointId']),
  SemanticIndex:obj({ref:ref('ResourceRef'),name:str(160),revision:int(1),generation:int(),state:en('queued','building','ready','failed','stale'),modelDigest:digest,createdAt:time,updatedAt:time,error,errorMessage:nullable(str(512)),sources:arr(ref('SemanticSourceRequest'),1,32),syncMode:en('triggered'),lastSyncedAt:nullable(time),rowCount:nullable(int(0)),chunkCount:int(0)},['errorMessage','sources','syncMode','lastSyncedAt','rowCount','chunkCount']),
  SemanticIndexPage:obj({items:arr(ref('SemanticIndex'),0,100),nextCursor:nullable(str(2048))}),
  SemanticSearchRequest:obj({query:str(256),indexIds:arr(id,1,8),limit:int(1,20)},['indexIds','limit']),
  SemanticResult:obj({source:ref('Source'),origin:ref('ResourceRef'),title:str(160),text:str(2000),score:{type:'number',minimum:-1,maximum:1},location:obj({property:id,page:int(1),startMillis:int(),endMillis:int()},['property','page','startMillis','endMillis']),table:obj({name:tableName,key:str(512),columns:dictionary(ref('TypedValue'))})},['table']),
  SemanticSearch:obj({id,state:en('queued','running','succeeded','failed','canceled'),createdAt:time,updatedAt:time,error,results:arr(ref('SemanticResult'),0,20),sufficiency:en('sufficient','insufficient','conflicting','unavailable'),candidatesChecked:int(0)},['sufficiency','candidatesChecked']),
};

export const semanticEndpoints=[
  ['post','/v1/semantic-indexes','tess','SemanticIndex','SemanticIndexRequest'],
  ['get','/v1/semantic-indexes','tess','SemanticIndexPage'],
  ['get','/v1/semantic-indexes/{id}','tess','SemanticIndex'],
  ['post','/v1/semantic-indexes/{id}/rebuild','tess','SemanticIndex'],
  ['delete','/v1/semantic-indexes/{id}','tess','SemanticIndex'],
  ['post','/v1/semantic-searches','tess','SemanticSearch','SemanticSearchRequest'],
  ['get','/v1/semantic-searches/{id}','tess','SemanticSearch'],
  ['post','/v1/semantic-searches/{id}/cancel','tess','SemanticSearch'],
];

export function semanticPaths(paths){
 for(const [method,path] of semanticEndpoints){
  const operation=paths[path][method];
  if(method==='delete'){
   operation.description='Deletes the index, its vectors and chunks. Requires writing in the index, If-Match with revision and Idempotency-Key; refuses (409) if an endpoint or App still uses it.';
   for(const name of ['IdempotencyKey','IfMatch'])if(!operation.parameters.some(p=>p.$ref?.endsWith('/'+name)))operation.parameters.push({$ref:'#/components/parameters/'+name});
   operation.responses['204']={description:'Index deleted.'};delete operation.responses['200'];delete operation.responses['201'];
   continue;
  }
  operation.description='Index derived from Tess. Sources and properties are reauthorized before scoring and in each leitura/replay; without counts of hidden candidates. Unsupported delegation is refused.';
  if(method==='post'){
   const code=path.endsWith('/cancel')?'200':'202';
   const response=operation.responses['201']??operation.responses['200']??operation.responses['202'];
   delete operation.responses['201'];delete operation.responses['200'];delete operation.responses['202'];
   operation.responses[code]=response;
   if(!operation.parameters.some(p=>p.$ref?.endsWith('/IdempotencyKey')))operation.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
   if((path.endsWith('/rebuild')||path.endsWith('/cancel'))&&!operation.parameters.some(p=>p.$ref?.endsWith('/IfMatch')))operation.parameters.push({$ref:'#/components/parameters/IfMatch'});
   if(code==='202'){
    response.headers={...response.headers,Location:{description:'Authorised indexing or query monitor.',schema:{type:'string',format:'uri-reference'}}};
    const index=path.startsWith('/v1/semantic-indexes');
    const monitor=paths[index?'/v1/semantic-indexes/{id}':'/v1/semantic-searches/{id}'].get;
    response.links={status:{operationId:monitor.operationId,parameters:{id:index?'$response.body#/ref/id':'$response.body#/id'}}};
   }
  }
  if(path==='/v1/semantic-indexes'&&method==='get')operation.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100,default:50}});
 }
}
