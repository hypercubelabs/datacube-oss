import { id, str, int, obj, en, arr, bool, nullable, ref } from './common.mjs';
import { computePoolTags, computePoolChannel, computeSizeNames } from './compute.mjs';
const profile = obj({memoryBytes:int(1,Number.MAX_SAFE_INTEGER),cpuMillis:int(1),timeoutSeconds:int(1,86400)});
// DAT-279 (CMP-08): SQL warehouse form tags and channel (Advanced options), optional in creation.
const fields = {name:str(256),profile,maxConcurrentRuns:int(1,10000),maxQueuedRuns:int(0,100000),autoStopMinutes:int(0,10080),minProcesses:int(0,10000),tags:computePoolTags,channel:computePoolChannel};
export const schemas = {
  ComputePoolCreateRequest: obj({engineId:id,...fields},['minProcesses','tags','channel']),
  ComputePoolUpdateRequest: {...obj(fields,Object.keys(fields)),minProperties:1},
  // DAT-279 (CMP-09): "Assign new owner" of the permissions dialog. Only person or service account of workspace; group is not owner.
  ComputePoolOwnerRequest: obj({owner:obj({kind:en('human','service'),id})}),
  // DAT-279 (CMP-07): the form sizes, with the memory of a query and what this installation accepts for the engine.
  ComputeSize: obj({name:en(...computeSizeNames),memoryBytes:int(1,Number.MAX_SAFE_INTEGER),available:bool,limit:nullable(en('engine','installation'))}),
  ComputeSizePage: obj({engineId:id,minMemoryBytes:int(1,Number.MAX_SAFE_INTEGER),maxMemoryBytes:int(1,Number.MAX_SAFE_INTEGER),items:arr(ref('ComputeSize'),1,20)}),
};
export const examples = {
  ComputePoolCreateRequest:{engineId:'duckdb',name:'Warehouse SQL',profile:{memoryBytes:268435456,cpuMillis:30000,timeoutSeconds:60},maxConcurrentRuns:1,maxQueuedRuns:10,autoStopMinutes:10},
  ComputePoolUpdateRequest:{name:'Warehouse principal',autoStopMinutes:0,tags:[{key:'equipe',value:'financas'}],channel:'CHANNEL_NAME_PREVIEW'},
  ComputePoolOwnerRequest:{owner:{kind:'human',id:'ana'}},
  ComputeSize:{name:'Large',memoryBytes:4294967296,available:false,limit:'engine'},
  ComputeSizePage:{engineId:'duckdb',minMemoryBytes:268435456,maxMemoryBytes:268435456,items:[{name:'2X-Small',memoryBytes:268435456,available:true,limit:null},{name:'X-Small',memoryBytes:536870912,available:false,limit:'installation'}]},
};
export const rejected = Object.entries(examples).map(([schema,data])=>({name:`${schema}: objeto fechado`,schema,data:{...data,unexpected:true}}));
export const endpoints = [
  ['post','/v1/compute-pools','fundacao','ComputePool','ComputePoolCreateRequest'],
  ['patch','/v1/compute-pools/{id}','fundacao','ComputePool','ComputePoolUpdateRequest'],
  ['delete','/v1/compute-pools/{id}','fundacao','ComputePool'],
  ['post','/v1/compute-pools/{id}/start','fundacao','ComputePool'],
  ['post','/v1/compute-pools/{id}/stop','fundacao','ComputePool'],
  ['put','/v1/compute-pools/{id}/owner','fundacao','ComputePool','ComputePoolOwnerRequest'],
  ['get','/v1/engines/{id}/sizes','fundacao','ComputeSizePage'],
];
export function decorateOperation(method,path,operation) {
  if(path.startsWith('/v1/permissions/')) operation.parameters.find(p=>p.name==='kind')?.schema.enum.push('compute_pool');
  if(!path.startsWith('/v1/compute-pools')) return;
  if(method!=='get') {
    for(const name of ['IdempotencyKey',...(path.includes('{id}')?['IfMatch']:[])])
      if(!operation.parameters.some(p=>p.$ref?.endsWith('/'+name))) operation.parameters.push({$ref:'#/components/parameters/'+name});
    operation.parameters = operation.parameters.filter(p=>!['limit','cursor'].includes(p.name));
  }
  if(path.endsWith('/owner')) operation.responses['200'].description='New saved owner: Only the current owner or the workspace administrator; the new owner is a workspace active person or service account. The owner management rule passes to him; the other permissions of not change. Requirements If-Match (pool revision) and Idempotency-Key.';
  if(method==='delete') operation.responses['204'].description='Pool stopped logically deleted; authorized replay returns 204. No reading, absent or deleted with another chave:404.';
  if(path.endsWith('/start')||path.endsWith('/stop')) { operation.responses['200']=operation.responses['201']; delete operation.responses['201']; }
}
