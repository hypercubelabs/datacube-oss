import {request,mutate,segment} from '../real/api.js';
import {typeVersion} from './ontology-api.js';
import {SOURCES as t} from '../core/ontology-source-strings.js';
export const writebackState=new Map();
export const sourceError=e=>[403,404].includes(e?.status)?t.denied:[409,412].includes(e?.status)?t.changed:t.failed;
export const sourcesApi={
  async createWriteback(id,body,version){return typeVersion((await mutate(`/v1/object-types/${segment(id)}/writeback`,body,{etag:`"${String(version).replace(/^v/,'')}"`})).body);},
  async status(id,signal){return (await request(`/v1/object-types/${segment(id)}/writeback`,{signal})).body;},
};
export async function loadWritebackStatus(id,signal){
  const entry={status:'loading',value:null};writebackState.set(id,entry);
  try{const value=await sourcesApi.status(id,signal);if(!signal?.aborted&&writebackState.get(id)===entry)Object.assign(entry,{status:'ready',value});}
  catch{if(!signal?.aborted&&writebackState.get(id)===entry)entry.status='error';}
}
