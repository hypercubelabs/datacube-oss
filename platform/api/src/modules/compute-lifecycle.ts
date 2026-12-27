// The same scheduler that Jobs/Trash already uses; no screen query is required for auto stop.
import { createRunsService } from '@datacube/runs';
import type { ApiModule } from '../module.ts';
const computeLifecycle:ApiModule={name:'compute-lifecycle',register(_app,context){
 const service=context.runs??(context.security?createRunsService({policy:context.security.policy}):undefined);
 if(service)(context.schedulables??=[]).push({kind:'compute-lifecycle',tick:(session,ctx)=>service.reconcile(session,ctx)});
}};
export default computeLifecycle;
