import {semanticFor} from './semantic-runtime.ts';
import { createConnectorRuntime, createMcpRuntime, createTessService } from '@datacube/ai-tess';
import type { ConnectorRuntime, McpRuntime } from '@datacube/ai-tess';
import { connectionVault, mcpVault } from '@datacube/secrets';
import type { CapabilityPorts } from '@datacube/ai-tess';
import { createPipelinesService } from '@datacube/pipelines';
import { resolveRunActivity } from './run-listing.ts';
import { createModelRouter } from '@datacube/ai-router';
import { Refusal } from '@datacube/contracts-ts';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { createFunctionsService } from '@datacube/functions';
import type { ApiContext } from './module.ts';
import { tessLiveFor } from './tess-live.ts';
import { volumeDescriptionContext } from '@datacube/volumes';
const mcpRuntimes = new WeakMap<object, McpRuntime>();
/** DAT-206: Single MCP client, narrow safe (`mcp.*` only) and data policy. Output by explicit installation gateway when configured (DATACUBE_MCP_EGRESS_PROXY). */
export function mcpRuntimeFor(context:ApiContext):McpRuntime|undefined{
  const s=context.security;if(!s)return undefined;
  let rt=mcpRuntimes.get(context);
  if(!rt){const proxy=process.env.DATACUBE_MCP_EGRESS_PROXY;rt=createMcpRuntime({catalog:s.catalog,policy:s.policy,vault:context.secrets?mcpVault(context.secrets):null,...proxy?{client:{proxy}}:{}});mcpRuntimes.set(context,rt);}
  return rt;
}
const connectorRuntimes = new WeakMap<object, ConnectorRuntime>();
/** DAT-207: Single client of the work connectors (Google, GitHub), narrow safe (`connection.*` only) and data policy. Same output gateway of MCP. */
export function connectorRuntimeFor(context:ApiContext):ConnectorRuntime|undefined{
  const s=context.security;if(!s)return undefined;
  let rt=connectorRuntimes.get(context);
  if(!rt){const proxy=process.env.DATACUBE_MCP_EGRESS_PROXY;rt=createConnectorRuntime({policy:s.policy,vault:context.secrets?connectionVault(context.secrets):null,...proxy?{client:{proxy}}:{}});connectorRuntimes.set(context,rt);}
  return rt;
}
/** Owners' doors to Tess (DAT-176) capabilities: always with the identity of the person; without access returns null. */
export function capabilityPortsFor(context:ApiContext):CapabilityPorts{
  const s=context.security;
  if(!s)return {};
  const mcp=mcpRuntimeFor(context),connectors=connectorRuntimeFor(context);
  const runs=context.runs??createRunsService({policy:s.policy});
  const pipelines=context.pipelines??(s.catalog?createPipelinesService({policy:s.policy,catalog:s.catalog,runs}):undefined);
  const refused=(error:unknown):null=>{if(error instanceof Refusal&&[403,404].includes(error.status))return null;throw error;};
  return {
    ...mcp?{mcp}:{},
    ...connectors?{connectors}:{},
    runs:{
      resolve:async(se,id,runId,kind,ctx)=>{try{return (await resolveRunActivity(se,id,[runs.listingSource,...context.runListingSources??[]],runId,kind,ctx.requestId))?.item??null;}catch(error){return refused(error);}},
      attempt:async(se,id,runId,attemptId,ctx)=>{const read=await runs.getAttempt(se,id,runId,attemptId,{requestId:ctx.requestId});return read.ok?read.value:refused(read.refusal);},
    },
    ...pipelines?{pipelines:{version:async(se,id,pipelineId,version,ctx)=>{const read=await pipelines.getVersion(se,id,pipelineId,version,{requestId:ctx.requestId,launchTrigger:'manual'});return read.ok?read.value:refused(read.refusal);}}}:{},
  };
}
/** Unique composition also in readings: restarting API does not dispense ACL from receipt sources. */
export function tessFor(context:ApiContext){
  if(context.tess)return context.tess;
  const s=context.security;if(!s||!context.db)throw new Refusal(503,'dependency_unavailable');
  const runs=context.runs??createRunsService({policy:s.policy});
  return context.tess=createTessService({live:tessLiveFor(context).bus,semantic:semanticFor(context),policy:s.policy,router:context.models??createModelRouter({policy:s.policy,db:context.db}),catalog:s.catalog,describeVolume:({session,identity},id,ctx)=>volumeDescriptionContext(session,identity,id,ctx,s.policy),ontology:s.ontology,actions:s.actions,functions:s.ontology?createFunctionsService({runs,ontology:s.ontology,policy:s.policy}):undefined,capabilities:{ports:capabilityPortsFor(context)},runs:s.catalog?{getRun:(se,id,runId,ctx)=>runs.getRun(se,id,runId,ctx),cancelRun:async(se,id,runId,ctx)=>{const read=await runs.getRun(se,id,runId,ctx);if(!read.ok)return;const run=read.value;if(['succeeded','failed','canceled','expired','committing','cancel_requested'].includes(run.state))return;const revision=run.revision;await runs.cancel(se,id,runId,{reason:'user',expectedRevision:revision},{...ctx,key:`tess-cancel-${runId}`.slice(0,128),ifMatch:revision});}}:undefined,queries:s.catalog?createQueriesService({runs,catalog:s.catalog,policy:s.policy}):undefined});
}
