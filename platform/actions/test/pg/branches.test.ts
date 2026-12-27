// DAT-131: Action types in ontology branch: the draft does not become a major version until merge, and the merge uses owner (Actions).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { unwrap } from '../../src/index.ts';
import { A, ctx, buildWorld, modeler, human, str, refusalOf } from './world.ts';

test('Branch action type: main intact until merge; merge creates next version', async () => {
  const w = await buildWorld();
  try {
    await w.seed(A);
    await w.rule(A, { policyId: 'modelers-branch', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'ontology-branch' }, operations: ['create'] });
    const spec = (actionId: string): RulesActionDefinitionRequest => ({ actionId, parameters: [{ name: 'key', kind: 'value', column: { name: 'key', type: 'string', nullable: false }, required: true }], rules: [{ kind: 'createObject', typeId: 'supplier', primaryKey: { parameter: 'key' }, properties: { name: { static: str('Novo') }, country: { static: str('BR') }, rating: { static: { type: 'integer', value: '5' } } } }] });
    const me = modeler();
    await w.register(A, spec('make-supplier'));
    const versions = async () => (await w.testDb.admin.query("SELECT action_id, version_no FROM acoes.actions ORDER BY 1,2")).rows.map(r => `${r.action_id}:${r.version_no}`);
    const before = await versions();
    const branch = unwrap(await w.run(A, s => w.ontology.createBranch(s, me, { name: 'Action edits' }, ctx))).ref.id;
    const changed = { ...spec('make-supplier'), proposalTtlSeconds: 600 };
    const put = unwrap(await w.run(A, s => w.ontology.putBranchResource(s, me, branch, 'action-type', 'make-supplier', changed, ctx)));
    assert.equal(put.change?.change, 'update'); assert.equal(put.change?.baseVersion, 1);
    unwrap(await w.run(A, s => w.ontology.putBranchResource(s, me, branch, 'action-type', 'make-other', spec('make-other'), ctx)));
    assert.deepEqual(await versions(), before, 'main without new version');
    const diff = unwrap(await w.run(A, s => w.ontology.branchDiff(s, me, branch, ctx)));
    assert.ok(diff.resources.find(r => r.resourceId === 'make-supplier')!.fields.some(f => f.path === 'proposalTtlSeconds' && f.after === '600'));
    assert.equal(diff.mergeable, true);
    assert.deepEqual(await versions(), before, 'Checking doesn\'t leave any rest');
    unwrap(await w.run(A, s => w.ontology.openBranchProposal(s, me, branch, { title: 'Action edits' }, ctx)));
    unwrap(await w.run(A, s => w.ontology.reviewBranch(s, me, branch, { decision: 'approve' }, ctx)));
    unwrap(await w.run(A, s => w.ontology.mergeBranch(s, me, branch, ctx)));
    assert.deepEqual(await versions(), ['make-other:1', 'make-supplier:1', 'make-supplier:2', ...before.filter(v => !v.startsWith('make-supplier'))].sort());
    // Without permission to read the action, the draft is not even born.
    const other = unwrap(await w.run(A, s => w.ontology.createBranch(s, me, { name: 'Hidden' }, ctx))).ref.id;
    await refusalOf(w.run(A, s => w.ontology.putBranchResource(s, human('nobody'), other, 'action-type', 'make-supplier', changed, ctx)));
  } finally { await w.close(); }
});
