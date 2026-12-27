import { record } from '@datacube/audit';
import { Denied, catalogPermissionTarget } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { digest } from '@datacube/contracts-ts';
import type { PipelineDraftRequest, PolicyDecision, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, ownsPermissionTarget, isItemAdmin } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { accept, refuse, getArtifact, parsePythonFunction, executionIdentity } from '@datacube/runs';
import type { Outcome, RequestContext, RunsService } from '@datacube/runs';
import { ref } from './store.ts';

export interface PipelineOptions {
  policy: DecideOptions;
  catalog: CatalogService;
  runs: RunsService;
  now?: () => Date;
}
export type Runtime = PipelineOptions & { now: () => Date };
export type Context = RequestContext & {computePoolId?:string};

export async function authorize(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, resource: ResourceRef, operation: string, ctx: Context): Promise<Outcome<PolicyDecision>> {
  const { decision } = await decideAndAudit(session, identity, { resource, operation, purpose: identity.principal.purpose }, ctx, rt.policy);
  if(resource.kind==='pipeline'&&resource.tenantId===session.tenantId&&resource.workspaceId===identity.principal.workspaceId){
    const target=await catalogPermissionTarget(session,resource.workspaceId,'pipeline',resource.id);
    if(target&&(ownsPermissionTarget(identity,target)||await isItemAdmin(session,identity,'pipeline'))){
      await audit(rt,session,identity,resource.id,'pipeline.authorize',decision.policyVersion,ctx,{operation});
      return accept({...decision,allow:true,reason:'allowed',rowFilterDigest:null});
    }
  }
  return decision.allow && decision.rowFilterDigest === null ? accept(decision) : refuse(404, 'not_found');
}

/** Pipeline is active in the catalog. This reuses deletion, authorized search and backup/restore by the ledger. */
export async function pipelineAccess(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, operation: string, ctx: Context): Promise<Outcome<PolicyDecision>> {
  const decision = await authorize(rt, session, identity, ref(session, identity.principal.workspaceId, 'pipeline', id), operation, ctx);
  if (!decision.ok) return decision;
  const target=await catalogPermissionTarget(session,identity.principal.workspaceId,'pipeline',id);
  if(target&&(ownsPermissionTarget(identity,target)||await isItemAdmin(session,identity,'pipeline')))return decision;
  const asset = await rt.catalog.getAsset(session, identity, id, ctx);
  if (asset instanceof Denied) return { ok: false, refusal: asset.refusal };
  return asset.kind === 'pipeline' ? decision : refuse(404, 'not_found');
}
/** Captures only the identity of the owner; membership and groups are reread in each advance. */
export async function pipelineOwnerIdentity(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string):Promise<ResolvedIdentity|null>{
  if(i.delegate||i.principal.delegatedSubjectId)return null;
  const target=await catalogPermissionTarget(s,i.principal.workspaceId,'pipeline',id);
  if(!target?.ownerSubjectId||!target.ownerKind||target.ownerKind==='group')return null;
  return executionIdentity(s,{...i.principal,subjectId:target.ownerSubjectId,subjectKind:target.ownerKind,groups:[],sessionExpiresAt:new Date(rt.now().getTime()+300000).toISOString()},{refreshPrincipal:true});
}

export async function audit(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, operation: string, policyVersion: string, ctx: Context, payload: object): Promise<void> {
  await record(session, { principal: identity.principal, operation, resource: { kind: 'pipeline', id }, decision: 'allowed', policyVersion, requestId: ctx.requestId, ...(ctx.traceId ? { traceId: ctx.traceId } : {}), payload });
}

/** Validate unchanging versions of artifacts and exact inputs. SQL has no materializable producer at the base: 503, no fictitious run. */
export async function executable(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, draft: PipelineDraftRequest, ctx: Context): Promise<Outcome<void>> {
  const ws = identity.principal.workspaceId;
  const outputs = new Map<string, string>();
  for (const step of draft.steps) {
    // The executor/publicador F1 of this base does not receive materialization or quality in ExecutionSpec.
    // Refuse before publishing the version prevents silently running append without the requested guard.
    if (step.materialization || (step.quality?.length ?? 0) > 0) return refuse(503, 'dependency_unavailable', [{ field: 'steps.materialization', reason: 'unsupported' }]);
    if (step.kind === 'sql') return refuse(503, 'dependency_unavailable', [{ field: 'steps.sql', reason: 'unsupported' }]);
    // The public discriminator v1 is notebook; Python is the language of the artifact, not a new enum value.
    if (step.kind !== 'notebook') return refuse(422, 'capability_unsupported', [{ field: 'steps.kind', reason: 'unsupported' }]);
    const allowed = await authorize(rt, session, identity, step.definition, 'execute', ctx);
    if (!allowed.ok) return allowed;
    const artifact = await getArtifact(session, ws, step.definition.kind, step.definition.id, step.definition.version);
    const runtime = step.runtime ?? draft.runtime;
    const allowedRuntime = await authorize(rt, session, identity, runtime, 'read', ctx);
    if (!allowedRuntime.ok) return allowedRuntime;
    const runtimeArtifact = await getArtifact(session, ws, 'runtime', runtime.id, runtime.version);
    const definition = artifact && ['pipeline', 'notebook'].includes(artifact.kind) && artifact.manifest.state === 'published' ? parsePythonFunction(artifact.content) : null;
    if (!definition || !runtimeArtifact || runtimeArtifact.manifest.state !== 'published') return refuse(422, 'capability_unsupported', [{ field: 'steps.definition', reason: 'unsupported' }]);
    if (definition.outputs.length !== 1 || digest(definition.outputs[0]!.schema) !== digest(step.outputSchema)) return refuse(422, 'capability_unsupported', [{ field: 'steps.outputSchema', reason: 'unsupported' }]);
    outputs.set(step.id, definition.outputs[0]!.dataset);
    for (const snapshot of step.inputs) {
      const dataset = await rt.catalog.getDatasetVersion(session, identity, snapshot.resource.id, snapshot.resource.version, ctx);
      if (dataset instanceof Denied) return { ok: false, refusal: dataset.refusal };
      if (digest(dataset.snapshot) !== digest(snapshot)) return refuse(409, 'snapshot_conflict');
    }
  }
  for (const step of draft.steps) {
    if ((step.bindings ?? []).some(binding => outputs.get(binding.fromStep) !== binding.dataset)) return refuse(400, 'invalid_schema', [{ field: 'steps.bindings', reason: 'invalid' }]);
    const inputIds = [...step.inputs.map(input => input.resource.id), ...(step.bindings ?? []).map(binding => binding.dataset)];
    if (inputIds.includes(outputs.get(step.id)!)) return refuse(422, 'capability_unsupported', [{ field: 'steps.inputs', reason: 'unsupported' }]);
  }
  return accept(undefined);
}
