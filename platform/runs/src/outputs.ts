// Run publishing scope, decided on admission (DAT-36). The published definition states the datasets you write; the server checks each (there
// is, the main can write, is not also input) and saves the result to `ExecutionSpec.outputs` with current snapshot as the base of the
// compare-and-swap of commit. From then on the commit only publishes what is on that list: the spec is the only authority, never the body of commit.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ExecutionRequest, ExecutionSpec, ResourceRef } from '@datacube/contracts-ts';
import { authorize } from './access.ts';
import { decideCatalogAndAudit } from '@datacube/policy';
import { accept, refuse } from './deps.ts';
import type { Deps, Outcome, RequestContext } from './deps.ts';
import type { DeclaredOutput } from './profiles.ts';

/** ResourceRef version of the dataset in scope: the dataset itself, not a version of it (each commit generates yours). */
export const datasetVersion = 'current';

export const datasetRef = (tenantId: string, workspaceId: string, id: string): ResourceRef => ({ tenantId, workspaceId, kind: 'dataset', id, version: datasetVersion });

/**
 * * Entries and table outputs of the order in: (1) Every entry is a dataset of the scope and Main can LEE-LA (`read` policy);
 * (2) The engine declares the required operations; (3) No output is also input (F1-SEC-06: "input used as output"); (4) Main
 * can ESCREVER each output (`write` policy, audited); (5) output exists and its current snapshot turns `expectedSnapshot`.
 */
export async function resolveTables(
  deps: Deps, session: TenantSession, identity: ResolvedIdentity, engine: { tableOperations: readonly string[] }, request: ExecutionRequest, declared: DeclaredOutput[], ctx: RequestContext,
): Promise<Outcome<ExecutionSpec['outputs']>> {
  const { principal } = identity;
  const unsupported = (field: string) => refuse(422, 'capability_unsupported', [{ field, reason: 'unsupported' }]);
  if (request.inputs.some(input => input.resource.kind !== 'dataset')) return unsupported('body.inputs');
  if (request.inputs.length > 0 && !engine.tableOperations.includes('read')) return unsupported('body.inputs');
  // The job takes the entries by dataset id (a dictionary): two entries of the same dataset would overwrite while the lineage would list both. Refusal to admission.
  if (new Set(request.inputs.map(input => input.resource.id)).size !== request.inputs.length) return unsupported('body.inputs');
  if (request.inputs.length > deps.config.maxTableInputs) return refuse(429, 'quota_exceeded', [{ field: 'body.inputs', reason: 'denied' }]);
  for (const input of request.inputs) {
    const {decision}=await decideCatalogAndAudit(session,identity,{resource:input.resource,operation:'read',purpose:principal.purpose},ctx,{...deps.policy,now:deps.now});
    if(!decision.allow)return refuse(403,'forbidden');
  }
  if (declared.length === 0) return accept([]);
  // Physical operation comes from the definition; the engine needs to declare this operation and snapshot_cas.
  if (!engine.tableOperations.includes('snapshot_cas') || !deps.outputs) return unsupported('body.definition');
  const readIds = new Set(request.inputs.map(input => input.resource.id));
  const outputs: ExecutionSpec['outputs'] = [];
  for (const output of declared) {
    if (readIds.has(output.dataset)) return unsupported('body.definition');
    const resource = output.resource??datasetRef(session.tenantId, principal.workspaceId, output.dataset);
    if(resource.tenantId!==session.tenantId)return refuse(403,'forbidden');
    const operation = output.operation ?? 'append';
    if (!engine.tableOperations.includes(operation)) return unsupported('body.definition');
    const {decision} = await decideCatalogAndAudit(session,identity,{resource,operation:operation==='append'?'write':operation,purpose:principal.purpose},ctx,{...deps.policy,now:deps.now,...(operation==='replace_snapshot'?{allowExplicitSnapshotWrite:true}:{})});
    if (!decision.allow) return refuse(403, 'forbidden');
    if(operation==='replace_snapshot'&&decision.rowFilterDigest!==null)return refuse(403,'forbidden');
    const head = await deps.outputs.head(session, resource.workspaceId, output.dataset);
    if (!head) return refuse(404, 'not_found');
    outputs.push({ resource, schema: output.schema, expectedSnapshot: head.snapshotId, ...(output.operation ? { operation } : {}) });
  }
  return accept(outputs);
}
