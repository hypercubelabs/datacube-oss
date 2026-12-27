import {bindRuntimeReference} from '@datacube/runs';
import type {TenantSession} from '@datacube/db';
import type {ResourceRef} from '@datacube/contracts-ts';
export async function bindPipelineRuntimes(s:TenantSession,ws:string,id:string,version:string,runtimes:readonly ResourceRef[]){
 for(const runtime of runtimes){
  if(runtime.tenantId!==s.tenantId||runtime.workspaceId!==ws||runtime.kind!=='runtime')throw new RangeError('runtime out of scope');
  await bindRuntimeReference(s,{tenantId:s.tenantId,workspaceId:ws,kind:'pipeline',id,version},{name:runtime.id,version:runtime.version});
 }
}
