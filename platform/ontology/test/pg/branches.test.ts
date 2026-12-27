import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '../../src/index.ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { A, B, WS, buildWorld, ctx, datasetIdsOf, human, modeler, refusalOf } from './world.ts';

test('title in branch: clean persists between edits, pre-isola and merge does not record null in the definition', async () => {
  const w = await buildWorld();
  try {
    await w.seedDatasets(A); await w.seedTypes(A);
    await w.rule(A, { policyId: 'title-branches', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'ontology-branch' }, operations: ['create'] });
    const o = w.ontology, me = modeler(), run = <T>(fn: (s: Parameters<Parameters<typeof w.run>[1]>[0]) => Promise<T>) => w.run(A, fn);
    const body = fixtureTypes({ tenantId: A, workspaceId: WS }, datasetIdsOf(A)).order;
    unwrap(await run(s => o.createTypeVersion(s, me, 'order', { ...body, titleProperty: 'orderId' }, 1, 'title-initial', ctx)));
    const id = unwrap(await run(s => o.createBranch(s, me, { name: 'Clear title' }, ctx))).ref.id;
    unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'order', { ...body, titleProperty: null }, ctx)));
    assert.equal(unwrap(await run(s => o.branchType(s, me, id, 'order', {}, ctx))).publishedVersion.titleProperty, undefined);
    assert.equal(unwrap(await run(s => o.getTypeVersion(s, me, 'order', 'current', ctx))).titleProperty, 'orderId');
    unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'order', { ...body, description: 'Edited after clear' }, ctx)));
    const preview = unwrap(await run(s => o.branchType(s, me, id, 'order', {}, ctx))).publishedVersion;
    assert.equal(Object.hasOwn(preview, 'titleProperty'), false); assert.equal(preview.description, 'Edited after clear');
    assert.equal(unwrap(await run(s => o.previewBranch(s, me, id, { typeId: 'order', limit: 1 }, ctx))).rows.length, 1);
    unwrap(await run(s => o.createTypeVersion(s, me, 'order', { ...body, description: 'Main moved' }, 2, 'title-main-moved', ctx)));
    unwrap(await run(s => o.rebaseBranch(s, me, id, { resolutions: [{ resourceKind: 'object-type', resourceId: 'order', choice: 'keep-branch' }] }, ctx)));
    assert.equal(Object.hasOwn(unwrap(await run(s => o.branchType(s, me, id, 'order', {}, ctx))).publishedVersion, 'titleProperty'), false);
    unwrap(await run(s => o.openBranchProposal(s, me, id, { title: 'Clear title' }, ctx)));
    unwrap(await run(s => o.reviewBranch(s, me, id, { decision: 'approve' }, ctx)));
    unwrap(await run(s => o.mergeBranch(s, me, id, ctx)));
    assert.equal(Object.hasOwn(unwrap(await run(s => o.getTypeVersion(s, me, 'order', 'current', ctx))), 'titleProperty'), false);
    assert.equal(unwrap(await run(s => o.getTypeVersion(s, me, 'order', 'v2', ctx))).titleProperty, 'orderId');
    assert.equal((await run(s => s.query("SELECT 1 FROM ontologia.object_type_versions WHERE type_id='order' AND definition ? 'titleProperty' AND definition->'titleProperty'='null'::jsonb"))).rowCount, 0);
  } finally { await w.close(); }
});

// DAT-131: ontology branches. Proof: the branch does not leak to the main, the previous reads without recording, the diff is by resource, the conflict is
// detected and resolved by branch update, the merge is atomic and audited, Discarding leaves no rest and everything respects permission and tenant.
test('ontology branch: isolation, prior, diff, conflict, atomic mixing, discard, permissions and tenants', async () => {
  const w = await buildWorld();
  try {
    await w.seedDatasets(A); await w.seedTypes(A); await w.project(A);
    await w.seedDatasets(B); await w.seedTypes(B);
    await w.rule(A, { policyId: 'modelers-branch', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'ontology-branch' }, operations: ['create'] });
    await w.rule(A, { policyId: 'modelers-interface', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'object-interface' }, operations: ['create'] });
    const run = <T>(fn: (s: Parameters<Parameters<typeof w.run>[1]>[0]) => Promise<T>, tenant = A) => w.run(tenant, fn);
    const requests = fixtureTypes({ tenantId: A, workspaceId: WS }, datasetIdsOf(A));
    const o = w.ontology, me = modeler();
    const typesBefore = async () => (await run(s => s.query('SELECT type_id, version_no FROM ontologia.object_type_versions ORDER BY 1,2'))).rows;
    const objectsBefore = async () => (await run(s => s.query('SELECT count(*)::int AS n FROM ontologia.objects'))).rows[0]!.n;
    const mainBefore = await typesBefore(), objects0 = await objectsBefore();

    // --- create and edit in branch without affecting main
    const branch = unwrap(await run(s => o.createBranch(s, me, { name: 'Add Client type' }, ctx)));
    assert.equal(branch.state, 'open');
    const id = branch.ref.id;
    const orderDraft = structuredClone(requests.order); orderDraft.displayName = 'Order (in branch)';
    const clientDraft = structuredClone(requests.customer); clientDraft.typeId = 'client'; clientDraft.displayName = 'Client';
    const iface = { id: 'acervo', displayName: 'Acervo', properties: [{ column: { name: 'code', type: 'string', nullable: false }, required: true }], links: [], actions: [] };
    const putOrder = unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'order', orderDraft, ctx)));
    assert.equal(putOrder.change?.change, 'update'); assert.equal(putOrder.change?.baseVersion, 1);
    assert.equal((putOrder.view as { displayName: string }).displayName, 'Order (in branch)');
    assert.equal(unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'client', clientDraft, ctx))).change?.change, 'create');
    unwrap(await run(s => o.putBranchResource(s, me, id, 'interface', 'acervo', iface, ctx)));
    await refusalOf(run(s => o.putBranchResource(s, me, id, 'object-type', 'order', { ...orderDraft, typeId: 'other' }, ctx)));
    assert.deepEqual(await typesBefore(), mainBefore, 'the main one did not win version');
    const mainOrder = unwrap(await run(s => o.getTypeVersion(s, me, 'order', 'current', ctx)));
    assert.notEqual((mainOrder as { displayName?: string }).displayName, 'Order (in branch)');
    assert.ok(await run(s => o.getType(s, me, 'client', {}, ctx)) instanceof Denied);
    assert.ok(!(await run(s => o.listTypes(s, me, {}, ctx))).items.some(t => t.publishedVersion.ref.id === 'client'));
    const inBranch = unwrap(await run(s => o.branchTypes(s, me, id, ctx)));
    assert.ok(inBranch.items.some(t => t.publishedVersion.ref.id === 'client'));
    assert.equal(inBranch.items.find(t => t.publishedVersion.ref.id === 'order')!.publishedVersion.displayName, 'Order (in branch)');
    assert.equal(unwrap(await run(s => o.branchType(s, me, id, 'client', {}, ctx))).publishedVersion.ref.id, 'client');

    // --- prior: reads the source by draft and does not record object
    const preview = unwrap(await run(s => o.previewBranch(s, me, id, { typeId: 'client', limit: 3 }, ctx)));
    assert.equal(preview.rows.length, 3); assert.equal(preview.truncated, true); assert.deepEqual(preview.issues, []);
    assert.ok(preview.rows[0]!.properties.name);
    assert.equal(await objectsBefore(), objects0);
    const broken = structuredClone(clientDraft); broken.properties.push({ column: { name: 'nope', type: 'string', nullable: true }, owner: 'source', derivation: null });
    unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'client', broken, ctx)));
    assert.match(unwrap(await run(s => o.previewBranch(s, me, id, { typeId: 'client', limit: 3 }, ctx))).issues[0]!.message, /no column "nope"/);
    unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'client', clientDraft, ctx)));

    // --- diff per resource
    const diff = unwrap(await run(s => o.branchDiff(s, me, id, ctx)));
    assert.equal(diff.mergeable, true);
    const orderDiff = diff.resources.find(r => r.resourceId === 'order')!;
    assert.ok(orderDiff.fields.some(f => f.path === 'displayName' && f.after === '"Order (in branch)"'));
    assert.ok(diff.resources.find(r => r.resourceId === 'client')!.fields.length > 3);
    assert.equal(diff.resources.find(r => r.resourceId === 'acervo')!.change, 'create');

    // --- conflict: the main changes the same order after the starting point
    const moved = structuredClone(requests.order); moved.description = 'changed on main';
    unwrap(await run(s => o.createTypeVersion(s, me, 'order', moved, 1, 'main-moves', ctx)));
    const conflicted = unwrap(await run(s => o.branchDiff(s, me, id, ctx)));
    const c = conflicted.resources.find(r => r.resourceId === 'order')!;
    assert.equal(c.conflict, true); assert.equal(conflicted.mergeable, false);
    assert.ok(c.mainChanges.some(f => f.path === 'description'));
    assert.match(c.check.message ?? '', /Update the branch/);
    assert.equal((await refusalOf(run(s => o.openBranchProposal(s, me, id, { title: 'Client' }, ctx)))).status, 409);
    const rebased = unwrap(await run(s => o.rebaseBranch(s, me, id, { resolutions: [{ resourceKind: 'object-type', resourceId: 'order', choice: 'keep-branch' }] }, ctx)));
    assert.equal(rebased.conflictCount, 0); assert.equal(rebased.changes.find(x => x.resourceId === 'order')!.baseVersion, 2);

    // --- proposal, comment, review and permissions
    const reviewer = human('reviewer', A, []);
    await w.rule(A, { policyId: 'reviewer-branch', subject: { kind: 'human', id: 'reviewer' }, resource: { kind: 'ontology-branch', id }, operations: ['read', 'approve'] });
    const proposal = unwrap(await run(s => o.openBranchProposal(s, me, id, { title: 'Add Client type', description: 'Test first' }, ctx)));
    assert.equal(proposal.state, 'in_review');
    const outsider = human('outsider', A, []);
    assert.ok(await run(s => o.getBranch(s, outsider, id, ctx)) instanceof Denied);
    assert.ok(await run(s => o.mergeBranch(s, outsider, id, ctx)) instanceof Denied);
    assert.ok(await run(s => o.createBranch(s, outsider, { name: 'x' }, ctx)) instanceof Denied);
    assert.ok(await run(s => o.getBranch(s, human('modeler', B, ['modelers']), id, ctx), B) instanceof Denied);
    assert.equal((await run(s => o.listBranches(s, human('modeler', B, ['modelers']), {}, ctx), B)).items.length, 0);
    assert.equal((await run(s => s.query('SELECT 1 FROM ontologia.ontology_branches'), B)).rowCount, 0);
    unwrap(await run(s => o.commentBranch(s, reviewer, id, { message: 'Should code be required?', resourceKind: 'object-type', resourceId: 'client' }, ctx)));
    assert.ok(await run(s => o.reviewBranch(s, outsider, id, { decision: 'approve' }, ctx)) instanceof Denied);
    assert.ok(await run(s => o.mergeBranch(s, me, id, ctx)).then(() => false, () => true), 'merge without approval is refused');
    const requested = unwrap(await run(s => o.reviewBranch(s, reviewer, id, { decision: 'request-changes', message: 'Rename it' }, ctx)));
    assert.equal(requested.state, 'changes_requested');
    unwrap(await run(s => o.openBranchProposal(s, me, id, { title: 'Add Client type' }, ctx)));
    const approved = unwrap(await run(s => o.reviewBranch(s, reviewer, id, { decision: 'approve' }, ctx)));
    assert.equal(approved.state, 'approved'); assert.equal(approved.approvals[0]!.subjectId, 'reviewer');
    const activity = unwrap(await run(s => o.listBranchActivity(s, me, id, {}, ctx)));
    assert.deepEqual(activity.items.filter(a => a.kind === 'comment').map(a => a.subjectId), ['reviewer']);

    // --- merge: new versions in main, atomic and audited
    const receipt = unwrap(await run(s => o.mergeBranch(s, me, id, ctx)));
    assert.deepEqual(receipt.versions.map(v => `${v.resourceKind}:${v.resourceId}:${v.version}`).sort(), ['interface:acervo:1', 'object-type:client:1', 'object-type:order:3']);
    assert.equal(unwrap(await run(s => o.getTypeVersion(s, me, 'order', 'current', ctx))).ref.version, 'v3');
    assert.equal(unwrap(await run(s => o.getTypeVersion(s, me, 'client', 'current', ctx))).displayName, 'Client');
    assert.equal(unwrap(await run(s => o.getBranch(s, me, id, ctx))).state, 'merged');
    assert.equal((await run(s => s.query("SELECT 1 FROM fundacao.audit WHERE operation = 'ontology.branch.merge'"))).rowCount, 1);
    await refusalOf(run(s => o.mergeBranch(s, me, id, ctx)));

    // --- atomic blending: an invalid change prevents all
    const second = unwrap(await run(s => o.createBranch(s, me, { name: 'Atomic' }, ctx))).ref.id;
    unwrap(await run(s => o.putBranchResource(s, me, second, 'interface', 'other', { ...iface, id: 'other' }, ctx)));
    const ghost = structuredClone(requests.supplier); ghost.typeId = 'ghost'; ghost.projection.dataset = { ...ghost.projection.dataset, id: 'no-such-table' };
    unwrap(await run(s => o.putBranchResource(s, me, second, 'object-type', 'ghost', ghost, ctx)));
    const bad = unwrap(await run(s => o.branchDiff(s, me, second, ctx)));
    assert.equal(bad.mergeable, false); assert.equal(bad.resources.find(r => r.resourceId === 'ghost')!.check.ok, false);
    unwrap(await run(s => o.openBranchProposal(s, me, second, { title: 'Atomic' }, ctx)));
    unwrap(await run(s => o.reviewBranch(s, me, second, { decision: 'approve' }, ctx)));
    const failed = await refusalOf(run(s => o.mergeBranch(s, me, second, ctx)));
    assert.ok([400, 409].includes(failed.status));
    assert.equal((await run(s => s.query("SELECT 1 FROM ontologia.object_interface_versions WHERE interface_id = 'other'"))).rowCount, 0, 'nada foi mesclado');
    assert.equal(unwrap(await run(s => o.getBranch(s, me, second, ctx))).state, 'approved');
    assert.ok(unwrap(await run(s => o.listBranchActivity(s, me, second, {}, ctx))).items.some(a => a.kind === 'merge_failed'));

    // --- Discarding leaves no rest
    const third = unwrap(await run(s => o.createBranch(s, me, { name: 'Throwaway' }, ctx))).ref.id;
    unwrap(await run(s => o.putBranchResource(s, me, third, 'object-type', 'order', structuredClone(requests.order), ctx)));
    const before = (await typesBefore()).length;
    assert.equal(unwrap(await run(s => o.discardBranch(s, me, third, ctx))).state, 'discarded');
    assert.equal((await run(s => s.query('SELECT 1 FROM ontologia.ontology_branch_changes WHERE branch_id = $1', [third]))).rowCount, 0);
    assert.equal((await typesBefore()).length, before);
    await refusalOf(run(s => o.putBranchResource(s, me, third, 'object-type', 'order', structuredClone(requests.order), ctx)));
    assert.equal(await objectsBefore(), objects0);
  } finally { await w.close(); }
});

// DAT-299: The draft is the whole definition. Anyone who reads only part of the type does not see it by any path of the branch, and those who do not read the dataset receive the opaque font.
test('type draft: partial reader does not see the definition and those who do not read the dataset do not see the source', async () => {
  const w = await buildWorld();
  try {
    await w.seedDatasets(A); await w.seedTypes(A);
    await w.rule(A, { policyId: 'modelers-branch', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'ontology-branch' }, operations: ['create'] });
    const o = w.ontology, me = modeler(), run = <T>(fn: (s: Parameters<Parameters<typeof w.run>[1]>[0]) => Promise<T>) => w.run(A, fn);
    const body = fixtureTypes({ tenantId: A, workspaceId: WS }, datasetIdsOf(A)).order, source = body.projection.dataset.id;
    const columns = body.properties.map(p => p.column.name), secret = columns.find(name => name !== body.identifierProperty)!;
    const id = unwrap(await run(s => o.createBranch(s, me, { name: 'Draft' }, ctx))).ref.id;
    unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'order', { ...body, description: 'Only in the draft' }, ctx)));
    const clientBody = { ...body, typeId: 'pedidoNovo' };
    unwrap(await run(s => o.putBranchResource(s, me, id, 'object-type', 'pedidoNovo', clientBody, ctx)));
    const reads = (who: string, allowedColumns: string[], operations: string[]) => w.rule(A, { policyId: `${who}-types`, subject: { kind: 'human', id: who }, resource: { kind: 'object-type' }, operations, allowedColumns });
    await reads('parcial', columns.filter(name => name !== secret), ['read']);
    await reads('semfonte', columns, ['read', 'write']);
    for (const who of ['parcial', 'semfonte']) await w.rule(A, { policyId: `${who}-branch`, subject: { kind: 'human', id: who }, resource: { kind: 'ontology-branch' }, operations: ['read', 'write', 'approve'] });
    const branchReads = async (who: ReturnType<typeof human>) => ({
      branch: unwrap(await run(s => o.getBranch(s, who, id, ctx))), diff: unwrap(await run(s => o.branchDiff(s, who, id, ctx))),
      list: unwrap(await run(s => o.branchTypes(s, who, id, ctx))), detail: unwrap(await run(s => o.branchType(s, who, id, 'order', {}, ctx))),
    });

    const partial = human('parcial'), seen = await branchReads(partial);
    assert.deepEqual(seen.branch.changes.map(c => c.resourceId), ['pedidoNovo']);
    assert.deepEqual(seen.diff.resources.map(r => r.resourceId), ['pedidoNovo']);
    for (const order of [seen.detail.publishedVersion, seen.list.items.find(t => t.publishedVersion.ref.id === 'order')!.publishedVersion]) {
      assert.ok(!order.properties.some(p => p.column.name === secret)); assert.notEqual(order.description, 'Only in the draft');
    }
    assert.ok(await run(s => o.branchResource(s, partial, id, 'object-type', 'order', ctx)) instanceof Denied);
    assert.ok(await run(s => o.previewBranch(s, partial, id, { typeId: 'order', limit: 1 }, ctx)) instanceof Denied);

    const noSource = human('semfonte'), blind = await branchReads(noSource);
    const resource = unwrap(await run(s => o.branchResource(s, noSource, id, 'object-type', 'order', ctx)));
    assert.equal(blind.detail.publishedVersion.description, 'Only in the draft');
    assert.ok(!JSON.stringify([blind, resource]).includes(`"${source}"`) && !JSON.stringify(blind.diff).includes(source), 'dataset id does not appear');
    assert.equal((unwrap(await run(s => o.branchResource(s, me, id, 'object-type', 'order', ctx))).draft as typeof body).projection.dataset.id, source, 'who reads the dataset sees the source');
    // Edit from the opaque reference does not change the draft source.
    unwrap(await run(s => o.putBranchResource(s, noSource, id, 'object-type', 'order', { ...(resource.draft as object), description: 'Edited blind' }, ctx)));
    const after = unwrap(await run(s => o.branchResource(s, me, id, 'object-type', 'order', ctx))).draft as typeof body & { description: string };
    assert.deepEqual([after.projection.dataset, after.description], [body.projection.dataset, 'Edited blind']);

    // After the merge, the draft that created the guy follows the rule of the type that was born.
    unwrap(await run(s => o.openBranchProposal(s, me, id, { title: 'Draft' }, ctx)));
    unwrap(await run(s => o.reviewBranch(s, me, id, { decision: 'approve' }, ctx)));
    unwrap(await run(s => o.mergeBranch(s, me, id, ctx)));
    assert.deepEqual(unwrap(await run(s => o.getBranch(s, partial, id, ctx))).changes, []);
  } finally { await w.close(); }
});
