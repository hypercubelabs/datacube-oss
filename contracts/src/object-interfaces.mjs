import { ref, str, en, arr, int, bool, obj, id, nullable, dictionary, resource, time } from './common.mjs';
export const interfaceFields = {
  id: {type:'string',pattern:'^[A-Za-z][A-Za-z0-9_]{0,63}$'}, displayName: str(256), description: {type:'string',maxLength:2000},
  properties: arr(obj({column:ref('OntologyColumn'),required:bool}),0,100),
  links: arr(obj({name:id,target:ref('ResourceRef'),cardinality:en('one','many'),required:bool}),0,100),
  actions: arr(obj({name:id,parameters:arr(obj({column:ref('OntologyColumn'),required:bool}),0,100),required:bool}),0,100),
};
export const implementation = obj({interface:ref('ResourceRef'),properties:dictionary(id),links:dictionary(id),actions:dictionary(obj({definition:ref('ResourceRef'),receiverParameter:id,parameters:dictionary(id)}))});
export const interfaceRequests = {
  InterfaceLifecycleCommand: obj({archived:bool,expectedRevision:int(1),expectedLifecycleRevision:int(1)}),
  ObjectInterfaceRequest: obj(interfaceFields,['description']),
  InterfaceQueryRequest: obj({interface:ref('ResourceRef'),filters:arr(obj({property:id,operator:en('eq','lt','gt','contains'),value:ref('TypedValue')}),0,8),orderBy:arr(obj({property:id,direction:en('asc','desc')}),0,4),limit:int(1,100),cursor:nullable(str(2048)),q:str(256)},['filters','orderBy','limit','cursor','q']),
  InterfaceActionProposalRequest: obj({interface:ref('ResourceRef'),action:id,object:ref('ObjectRef'),implementationVersion:id,input:ref('ParameterValues')}),
};
export const interfaceResponses = {
  ObjectInterface: resource({...interfaceFields,revision:int(1),createdAt:time,updatedAt:time,archived:bool,lifecycleRevision:int(1),canArchive:bool},['description','archived','lifecycleRevision','canArchive']),
  ObjectInterfacePage: obj({items:arr(ref('ObjectInterface'),0,100),nextCursor:nullable(str(2048))}),
  // matchedCount: How many objects of all types that implement the interface meet the search and filters (Object Explorer counter).
  InterfaceObjectPage: obj({items:arr(obj({object:ref('ObjectRef'),properties:ref('ParameterValues'),implementation:ref('ResourceRef')}),0,100),nextCursor:nullable(str(2048)),matchedCount:int(0)}),
};
