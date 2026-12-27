import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import type { PipelineDraftRequest, ResourceRef, SnapshotRef } from '@datacube/contracts-ts';
import { resolveInputs, topological, validateDraft } from '../../src/dag.ts';
import { orders } from '../fixtures/orders.ts';

const ref = (kind: string, id: string): ResourceRef => ({ tenantId: 'tenant-a', workspaceId: 'ws', kind, id, version: 'v1' });
const schema = { schemaVersion: '1', columns: [{ name: 'id', type: 'string' as const, nullable: false }] };
const draft = (): PipelineDraftRequest => ({ pipelineId: 'pipe', runtime: ref('runtime', 'python'), steps: [
  { id: 'second', kind: 'notebook', definition: ref('pipeline', 'second-code'), dependsOn: ['first'], inputs: [], bindings: [{ fromStep: 'first', dataset: 'model' }], outputSchema: schema },
  { id: 'first', kind: 'notebook', definition: ref('pipeline', 'first-code'), dependsOn: [], inputs: [], outputSchema: schema },
] });

test('orders DAG and resolves entry only by snapshot of the receipt of the predecessor', () => {
  const body = validateDraft(draft(), 'tenant-a', 'ws');
  assert.deepEqual(topological(body.steps).map(step => step.id), ['first', 'second']);
  const snapshot: SnapshotRef = { resource: ref('dataset', 'model'), snapshotId: 'committed-1', digest: `sha256:${'a'.repeat(64)}` };
  assert.deepEqual(resolveInputs(body.steps[0]!, new Map([['first', [snapshot]]])), [snapshot]);
  assert.deepEqual(topological(validateDraft(orders, 'fixture-tenant', 'fixture-workspace').steps).map(step => step.id), ['normalize-ids-dates', 'tables', 'orders-at-risk']);
  assert.throws(() => resolveInputs(body.steps[0]!, new Map()), (error: unknown) => error instanceof Refusal && error.code === 'invalid_transition');
});

test('cycle refusal, unknown step, binding without dependency and entry out of scope', () => {
  const cycle = draft(); cycle.steps[1]!.dependsOn = ['second'];
  const missing = draft(); missing.steps[0]!.dependsOn = ['absent'];
  const unbound = draft(); unbound.steps[0]!.dependsOn = [];
  const foreign = draft(); foreign.steps[1]!.inputs = [{ resource: { ...ref('dataset', 'raw'), tenantId: 'tenant-b' }, snapshotId: 's1', digest: `sha256:${'a'.repeat(64)}` }];
  for (const body of [cycle, missing, unbound]) assert.throws(() => validateDraft(body, 'tenant-a', 'ws'), (error: unknown) => error instanceof Refusal && error.code === 'invalid_schema');
  assert.throws(() => validateDraft(foreign, 'tenant-a', 'ws'), (error: unknown) => error instanceof Refusal && error.status === 403);
  const unknownKind = { ...draft(), steps: [{ ...draft().steps[1], kind: 'python' }] };
  assert.throws(() => validateDraft(unknownKind, 'tenant-a', 'ws'), (error: unknown) => error instanceof Refusal && error.code === 'invalid_schema');
});
