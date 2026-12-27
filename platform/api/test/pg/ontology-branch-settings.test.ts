import test from 'node:test';
import assert from 'node:assert/strict';
import { grantMembership, revokeMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS1, buildWorld, installer } from './world.ts';

test('HTTP: self-approval configuration requires verified admin; owner, anonymous, other tenant and revoked do not change', async () => {
  const w = await buildWorld();
  try {
    const seed = {actor: installer(A), requestId: 'branch-settings-seed'};
    await w.app.withTenant(A, async s => {
      await grantMembership(s, seed, {workspaceId: WS1, subjectId: 'branch-owner', subjectKind: 'human', groups: ['modelers']});
      await grantMembership(s, seed, {workspaceId: WS1, subjectId: 'manager', subjectKind: 'human', groups: ['admin']});
      await publishPolicy(s, seed, {policyId: 'branch-create', workspaceId: WS1, subject: {kind: 'group', id: 'modelers'}, resource: {kind: 'ontology-branch'}, operations: ['create']});
      await publishPolicy(s, seed, {policyId: 'branch-manage', workspaceId: WS1, subject: {kind: 'group', id: 'admin'}, resource: {kind: 'ontology-branch'}, operations: ['read', 'grant']});
    });
    const owner = await w.token({sub: 'branch-owner', workspace: WS1});
    const admin = await w.token({sub: 'manager', workspace: WS1});
    const created = await w.post('/v1/ontology-branches', {name: 'HTTP settings'}, owner);
    assert.equal(created.status, 201, created.raw);
    assert.equal(created.body.autoApproveProposals, false);
    const url = `/v1/ontology-branches/${created.body.ref.id}/settings`;
    const body = {autoApproveProposals: true, expectedRevision: created.body.revision};
    const put = (token?: string, payload = body) => w.fastify.inject({method: 'PUT', url, headers: {...(token ? {authorization: `Bearer ${token}`} : {}), 'content-type': 'application/json'}, payload: JSON.stringify(payload)});
    assert.equal((await put()).statusCode, 401);
    assert.equal((await put(owner)).statusCode, 403);
    assert.equal((await put(await w.token({sub: 'zed', tenant: B, workspace: WS1}))).statusCode, 403);
    const saved = await put(admin);
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().autoApproveProposals, true);
    assert.equal((await w.get(`/v1/ontology-branches/${created.body.ref.id}`, owner)).body.canManageAutoApproval, false);
    assert.equal((await put(admin)).statusCode, 409, 'old revision does not record');
    await w.app.withTenant(A, s => revokeMembership(s, seed, {workspaceId: WS1, subjectId: 'manager'}));
    assert.equal((await put(admin, {autoApproveProposals: false, expectedRevision: saved.json().revision})).statusCode, 403);
    assert.equal((await w.get(`/v1/ontology-branches/${created.body.ref.id}`, owner)).body.autoApproveProposals, true);
    assert.deepEqual(w.unexpected, []);
  } finally { await w.close(); }
});
