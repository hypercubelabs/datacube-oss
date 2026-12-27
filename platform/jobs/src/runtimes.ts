import {bindRuntimeReference} from '@datacube/runs';
import type {TenantSession} from '@datacube/db';
import type {JobCreateRequest} from '@datacube/contracts-ts';
export async function bindJobRuntimes(s:TenantSession,ws:string,id:string,revision:number,definition:JobCreateRequest){
 for(const task of definition.tasks)if(task.runtime)await bindRuntimeReference(s,{tenantId:s.tenantId,workspaceId:ws,kind:'job',id,version:'r'+revision},task.runtime);
}
