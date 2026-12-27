import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '../../src/index.ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { A, WS, buildWorld, ctx, datasetIdsOf, human, modeler } from './world.ts';

// Suggest ontology: branch brings several new types that connect with each other. Merge creates the target before those who point to
// it, even when alphabetical order would say otherwise (aorder → zcustomer); before the merge refused for "tipo-alvo nonexistent".
test('branch merge with new types connected together creates the target first', async () => {
  const w = await buildWorld();
  try {
    await w.seedDatasets(A);
    await w.rule(A, { policyId: 'modelers-branch', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'ontology-branch' }, operations: ['create'] });
    const run = <T>(fn: (s: Parameters<Parameters<typeof w.run>[1]>[0]) => Promise<T>) => w.run(A, fn);
    const requests = fixtureTypes({ tenantId: A, workspaceId: WS }, datasetIdsOf(A));
    const o = w.ontology, me = modeler();
    const parent = structuredClone(requests.customer); parent.typeId = 'zcustomer';
    const child = structuredClone(requests.order); child.typeId = 'aorder';
    child.relations = [{ ...child.relations[0]!, targetType: { ...child.relations[0]!.targetType, id: 'zcustomer' } }];
    const id = unwrap(await run(s => o.createBranch(s, me, { name: 'Tess suggestion' }, ctx))).ref.id;
    unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'aorder', child, ctx)));
    unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'zcustomer', parent, ctx)));
    const diff = unwrap(await run(s => o.branchDiff(s, me, id, ctx)));
    assert.equal(diff.mergeable, true, JSON.stringify(diff.resources.map(r => r.check)));
    await w.rule(A, { policyId: 'reviewer-branch', subject: { kind: 'human', id: 'reviewer' }, resource: { kind: 'ontology-branch', id }, operations: ['read', 'approve'] });
    unwrap(await run(s => o.openBranchProposal(s, me, id, { title: 'Tess suggestion' }, ctx)));
    unwrap(await run(s => o.reviewBranch(s, human('reviewer', A, []), id, { decision: 'approve' }, ctx)));
    const receipt = unwrap(await run(s => o.mergeBranch(s, me, id, ctx)));
    assert.deepEqual(receipt.versions.map(v => `${v.resourceId}:${v.version}`).sort(), ['aorder:1', 'zcustomer:1']);
    const relation = unwrap(await run(s => o.getTypeVersion(s, me, 'aorder', 'current', ctx))).relations[0]!;
    assert.equal(relation.targetType.id, 'zcustomer');
  } finally { await w.close(); }
});
