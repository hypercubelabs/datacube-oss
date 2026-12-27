import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '../../src/index.ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { A, B, WS, buildWorld, ctx, datasetIdsOf, human, modeler, refusalOf } from './world.ts';

async function setup() {
  const w = await buildWorld();
  try {
    await w.seedDatasets(A); await w.seedTypes(A);
    await w.rule(A, { policyId: 'modelers-branch', subject: {kind: 'group', id: 'modelers'}, resource: {kind: 'ontology-branch'}, operations: ['create'] });
    await w.rule(A, { policyId: 'branch-admin', subject: {kind: 'group', id: 'admin'}, resource: {kind: 'ontology-branch'}, operations: ['read', 'write', 'approve', 'grant'] });
    await w.run(A, async s => {
      for (const [id, groups] of [['modeler', ['modelers']], ['manager', ['admin', 'modelers']]] as const)
        await s.query("INSERT INTO fundacao.memberships(tenant_id,workspace_id,subject_id,subject_kind,groups) VALUES($1,$2,$3,'human',$4)", [A, WS, id, groups]);
    });
    return w;
  } catch (error) { await w.close(); throw error; }
}

test('self-approval: only current admin with grant changes; manual pattern, CAS and revocation prevail', async () => {
  const w = await setup();
  try {
    const o = w.ontology, me = modeler(), admin = human('manager', A, ['admin', 'modelers']);
    const run = <T>(f: Parameters<typeof w.run<T>>[1]) => w.run(A, f);
    let b = unwrap(await run(s => o.createBranch(s, me, {name: 'Manual by default'}, ctx)));
    assert.equal(b.autoApproveProposals, false); assert.equal(b.canManageAutoApproval, false);
    assert.equal((await refusalOf(run(s => o.setBranchSettings(s, me, b.ref.id, {autoApproveProposals: true, expectedRevision: b.revision}, ctx)))).status, 403, 'owner with grant is not admin');
    assert.equal((await refusalOf(run(s => o.setBranchSettings(s, human('modeler', A, ['admin']), b.ref.id, {autoApproveProposals: true, expectedRevision: b.revision}, ctx)))).status, 403, 'forjado/stale group does not grant paper');
    const draft = fixtureTypes({tenantId: A, workspaceId: WS}, datasetIdsOf(A)).order;
    draft.description = 'Manual branch change';
    unwrap(await run(s => o.putBranchResource(s, me, b.ref.id, 'object-type', 'order', draft, ctx)));
    b = unwrap(await run(s => o.openBranchProposal(s, me, b.ref.id, {title: 'Manual review'}, ctx)));
    assert.equal(b.state, 'in_review'); assert.deepEqual(b.approvals, []);
    assert.equal((await refusalOf(run(s => o.mergeBranch(s, me, b.ref.id, ctx)))).status, 409);
    const before = b.revision;
    b = unwrap(await run(s => o.setBranchSettings(s, admin, b.ref.id, {autoApproveProposals: true, expectedRevision: before}, ctx)));
    assert.equal(b.autoApproveProposals, true); assert.equal(b.state, 'in_review', 'does not approve old proposal retroactively');
    assert.equal((await refusalOf(run(s => o.setBranchSettings(s, admin, b.ref.id, {autoApproveProposals: false, expectedRevision: before}, ctx)))).status, 409);
    await w.run(A, s => s.query("UPDATE fundacao.memberships SET state='revoked',revoked_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id='manager'", [A, WS]));
    assert.equal((await refusalOf(run(s => o.setBranchSettings(s, admin, b.ref.id, {autoApproveProposals: false, expectedRevision: b.revision}, ctx)))).status, 403);
    assert.equal((await refusalOf(w.run(B, s => o.setBranchSettings(s, human('manager', B, ['admin']), b.ref.id, {autoApproveProposals: false, expectedRevision: b.revision}, ctx)))).status, 403);
    assert.equal(unwrap(await run(s => o.getBranch(s, me, b.ref.id, ctx))).autoApproveProposals, true);
  } finally { await w.close(); }
});

test('self-approval: only valid proposal gets identified approval, without merge; disconnect invalid', async () => {
  const w = await setup();
  try {
    const o = w.ontology, me = modeler(), admin = human('manager', A, ['admin', 'modelers']);
    const run = <T>(f: Parameters<typeof w.run<T>>[1]) => w.run(A, f);
    const requests = fixtureTypes({tenantId: A, workspaceId: WS}, datasetIdsOf(A));
    let b = unwrap(await run(s => o.createBranch(s, me, {name: 'Automatic when valid'}, ctx)));
    const draft = structuredClone(requests.order); draft.description = 'Automatically reviewed branch';
    unwrap(await run(s => o.putBranchResource(s, me, b.ref.id, 'object-type', 'order', draft, ctx)));
    b = unwrap(await run(s => o.getBranch(s, admin, b.ref.id, ctx)));
    assert.equal(b.canManageAutoApproval, true);
    b = unwrap(await run(s => o.setBranchSettings(s, admin, b.ref.id, {autoApproveProposals: true, expectedRevision: b.revision}, ctx)));
    b = unwrap(await run(s => o.openBranchProposal(s, me, b.ref.id, {title: 'Auto policy'}, ctx)));
    assert.equal(b.state, 'approved'); assert.equal(b.approvals.length, 1); assert.equal(b.approvals[0]!.automatic, true);
    assert.equal(unwrap(await run(s => o.getTypeVersion(s, me, 'order', 'current', ctx))).ref.version, 'v1', 'approve non merge');
    assert.ok(unwrap(await run(s => o.listBranchActivity(s, me, b.ref.id, {}, ctx))).items.some(a => a.kind === 'auto_approved'));
    assert.equal((await run(s => s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='ontology.branch.auto_approve'"))).rows[0]!.n, 1);
    b = unwrap(await run(s => o.setBranchSettings(s, admin, b.ref.id, {autoApproveProposals: false, expectedRevision: b.revision}, ctx)));
    assert.equal(b.state, 'in_review'); assert.deepEqual(b.approvals, []);
    assert.equal((await refusalOf(run(s => o.mergeBranch(s, me, b.ref.id, ctx)))).status, 409);
    const approved = unwrap(await run(s => o.reviewBranch(s, me, b.ref.id, {decision: 'approve'}, ctx)));
    assert.equal(approved.state, 'approved'); assert.notEqual(approved.approvals[0]!.automatic, true);

    let invalid = unwrap(await run(s => o.createBranch(s, me, {name: 'Invalid draft'}, ctx)));
    const ghost = structuredClone(requests.supplier); ghost.typeId = 'ghost'; ghost.projection.dataset.id = 'no-such-dataset';
    unwrap(await run(s => o.putBranchResource(s, me, invalid.ref.id, 'object-type', 'ghost', ghost, ctx)));
    invalid = unwrap(await run(s => o.getBranch(s, admin, invalid.ref.id, ctx)));
    invalid = unwrap(await run(s => o.setBranchSettings(s, admin, invalid.ref.id, {autoApproveProposals: true, expectedRevision: invalid.revision}, ctx)));
    invalid = unwrap(await run(s => o.openBranchProposal(s, me, invalid.ref.id, {title: 'Still needs review'}, ctx)));
    assert.equal(invalid.state, 'in_review'); assert.deepEqual(invalid.approvals, []);
  } finally { await w.close(); }
});
