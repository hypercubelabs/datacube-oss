import { ref, str, en, arr, obj, time, int } from './common.mjs';
const direction = en('upstream', 'downstream');
export const schemas = {
  LineageGraphNode:obj({id:str(512),kind:en('source','dataset','type','action','function','app','automation','query','run','notebook','job','pipeline','dashboard','analysis','external'),resourceId:str(128),workspaceId:str(128),name:str(4096),version:str(128),state:str(128),lastActivityAt:time,catalog:str(128),schema:str(128),table:str(128),
    columns:arr(str(256),0,1000),quality:en('passed','quarantined','unknown'),classification:en('public','internal','restricted'),properties:int(0,10000),adapter:str(128)},
    ['version','state','lastActivityAt','catalog','schema','table','columns','quality','classification','properties','adapter']),
  LineageGraphEdge:obj({from:str(512),to:str(512),relation:en('dependency','relation','activity'),version:str(128),name:str(256),cardinality:en('one','many')},['version','name','cardinality']),
  LineageGraph:obj({nodes:arr(ref('LineageGraphNode'),0,500),edges:arr(ref('LineageGraphEdge'),0,2000),truncated:{type:'boolean'}}),
  LineageItem: { oneOf: [
    obj({ masked: { const: true }, direction }, ['direction']),
    obj({ kind: en('table','query','run','notebook','job','pipeline','dashboard'), id: str(128), name: str(4096), path: str(1024), direction, lastActivityAt: time,resource:ref('ResourceRef'),
      columns: arr(obj({input:str(256),output:str(256)}),0,1000) }, ['path','columns','resource']),
  ] },
  LineagePage: obj({ items: arr(ref('LineageItem'),0,1000), truncated: { type:'boolean' } }, ['truncated']),
};
export const examples = { LineageGraphNode:{id:'type:example',kind:'type',resourceId:'example',workspaceId:'example',name:'Example'},LineageGraphEdge:{from:'type:example',to:'action:example',relation:'dependency'},LineageGraph:{nodes:[],edges:[],truncated:false},LineageItem:{masked:true}, LineagePage:{items:[]} };
export const rejected = [
  {schema:'LineageGraphEdge',name:'missing-endpoint',data:{from:'type:example',relation:'dependency'}},
  {schema:'LineageGraphNode',name:'unknown-kind',data:{id:'secret:x',kind:'secret',resourceId:'x',workspaceId:'example',name:'Hidden'}},
  {schema:'LineageGraph',name:'missing-edges',data:{nodes:[],truncated:false}},
  {schema:'LineageItem',name:'masked-name',data:{masked:true,name:'private'}},
  {schema:'LineagePage',name:'missing-items',data:{}},
];
export const endpoints = [['get','/v1/lineage-graph','dados','LineageGraph']];
export function decorateOperation(method,path,operation) {
  if(method!=='get'||path!=='/v1/lineage/{id}')return;
  operation.parameters.push(
    {name:'direction',in:'query',schema:en('upstream','downstream','both')},
    {name:'type',in:'query',schema:en('table','dataset','query','run','notebook','job','pipeline','dashboard')},
    {name:'since',in:'query',schema:time},
    {name:'columns',in:'query',schema:arr(str(256),1,256)},
    {name:'rootKind',in:'query',schema:en('dataset','query','run','notebook','job','pipeline','dashboard')},
    {name:'catalog',in:'query',schema:str(120)},
  );
  operation.responses['200'].content['application/json'].schema={oneOf:['Lineage','LineagePage'].map(name=>({$ref:`./datacube.schema.json#/$defs/${name}`}))};
}
