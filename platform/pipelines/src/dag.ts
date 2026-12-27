// Pure structural validation. The topological order is stable; no user code/SQL runs here.
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { PipelineDraftRequest, PipelineStep, ResourceRef, SnapshotRef } from '@datacube/contracts-ts';

export const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

export function assertScope(ref: ResourceRef, tenantId: string, workspaceId: string): void {
  if (ref.tenantId !== tenantId || ref.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
}

export function validateDraft(value: unknown, tenantId: string, workspaceId: string): PipelineDraftRequest {
  if (!isValid('PipelineDraftRequest', value)) throw invalid('body');
  const draft = value as PipelineDraftRequest;
  assertScope(draft.runtime, tenantId, workspaceId);
  if (draft.runtime.kind !== 'runtime') throw invalid('runtime');
  for (const step of draft.steps) {
    assertScope(step.definition, tenantId, workspaceId);
    if (step.runtime) {
      assertScope(step.runtime, tenantId, workspaceId);
      if (step.runtime.kind !== 'runtime') throw invalid('steps.runtime');
    }
    for (const input of step.inputs) {
      assertScope(input.resource, tenantId, workspaceId);
      if (input.resource.kind !== 'dataset') throw invalid('steps.inputs');
    }
    const datasets = [...step.inputs.map(input => input.resource.id), ...(step.bindings ?? []).map(binding => binding.dataset)];
    if (new Set(datasets).size !== datasets.length) throw invalid('steps.inputs');
    const columns = new Set(step.outputSchema.columns.map(column => column.name));
    if (columns.size !== step.outputSchema.columns.length) throw invalid('steps.outputSchema');
    if (step.materialization?.keyColumns.some(column => !columns.has(column))) throw invalid('steps.materialization');
    const rules = step.quality ?? [];
    if (new Set(rules.map(rule => rule.id)).size !== rules.length || rules.some(rule => rule.column !== undefined && !columns.has(rule.column))) throw invalid('steps.quality');
    if (!['notebook', 'sql'].includes(step.kind)) throw new Refusal(422, 'capability_unsupported', [{ field: 'steps.kind', reason: 'unsupported' }]);
  }
  topological(draft.steps);
  return draft;
}

/** Refuse cycle, duplicada/desconhecida dependency and binding that does not declare dependence. */
export function topological(steps: readonly PipelineStep[]): PipelineStep[] {
  const byId = new Map(steps.map(step => [step.id, step]));
  if (byId.size !== steps.length) throw invalid('steps.id');
  for (const step of steps) {
    if (new Set(step.dependsOn).size !== step.dependsOn.length || step.dependsOn.some(id => !byId.has(id) || id === step.id)) throw invalid('steps.dependsOn');
    if ((step.bindings ?? []).some(binding => !step.dependsOn.includes(binding.fromStep))) throw invalid('steps.bindings');
  }
  const result: PipelineStep[] = [];
  const completed = new Set<string>();
  while (result.length < steps.length) {
    const next = steps.find(step => !completed.has(step.id) && step.dependsOn.every(id => completed.has(id)));
    if (!next) throw invalid('steps.dependsOn');
    completed.add(next.id);
    result.push(next);
  }
  return result;
}

/** Only confirmed receipt snapshots; never the dataset changeable head. */
export function resolveInputs(step: PipelineStep, outputs: ReadonlyMap<string, readonly SnapshotRef[]>): SnapshotRef[] {
  return [...step.inputs, ...(step.bindings ?? []).map(binding => {
    const matches = (outputs.get(binding.fromStep) ?? []).filter(snapshot => snapshot.resource.id === binding.dataset);
    if (matches.length !== 1) throw new Refusal(409, 'invalid_transition', [{ field: 'steps.bindings', reason: 'conflict' }]);
    return matches[0]!;
  })];
}
