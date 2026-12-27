import {createLogicService} from '@datacube/ai-tess/logic';
import {modelRouterWithVault} from '@datacube/ai-router';
import {Refusal} from '@datacube/contracts-ts';
import type {ApiContext} from './module.ts';
import {semanticFor} from './semantic-runtime.ts';

/** Every read recomposes the proprietary ports; there is no ACL/fontes cache. */
export function logicFor(context:ApiContext){
  const security=context.security;
  if(!security||!context.db)throw new Refusal(503,'dependency_unavailable');
  return createLogicService({
    router:context.models??modelRouterWithVault({policy:security.policy,db:context.db},context.secrets),
    ontology:security.ontology,actions:security.actions,semantic:semanticFor(context),cursorKey:security.policy.versionKey,
  });
}
