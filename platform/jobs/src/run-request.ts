import { assertValid, Refusal } from '@datacube/contracts-ts';
import type { JobCreateRequest, JobRunStartRequest } from '@datacube/contracts-ts';

/** The saved configuration does not change when the caller chooses parameters/tasks from an occurrence. */
export function runRequest(value:unknown):JobRunStartRequest {
  const body=assertValid<JobRunStartRequest>('JobRunStartRequest',value??{});
  if(body.performanceOptimized)throw new Refusal(422,'capability_unsupported',[{field:'performanceOptimized',reason:'unsupported'}]);
  return {...body,...(body.onlyTasks?{onlyTasks:[...body.onlyTasks].sort()}: {})};
}
export function selectedDefinition(saved:JobCreateRequest,request:JobRunStartRequest):JobCreateRequest {
  const definition=structuredClone(saved);
  const parameters=new Map((definition.parameters??[]).map(p=>[p.name,p.default]));
  for(const [name,value] of Object.entries(request.parameters??{}))parameters.set(name,value);
  if(parameters.size>100)throw new Refusal(400,'invalid_schema',[{field:'parameters',reason:'invalid'}]);
  if(request.parameters!==undefined)definition.parameters=[...parameters].map(([name,value])=>({name,default:value}));
  if(request.onlyTasks){
    const chosen=new Set(request.onlyTasks);
    if(chosen.size!==request.onlyTasks.length||request.onlyTasks.some(id=>!definition.tasks.some(t=>t.id===id)))throw new Refusal(400,'invalid_schema',[{field:'onlyTasks',reason:'invalid'}]);
    // The order remains the definition; explicitly choosing allows you to perform a disabled task.
    definition.tasks=definition.tasks.filter(t=>chosen.has(t.id)).map(t=>({...t,disabled:false}));
  }
  return definition;
}
