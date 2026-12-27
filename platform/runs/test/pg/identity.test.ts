// Execution Identity (DAT-39): The Main of the spec plus the delegated service of admission, read again in the membership. Delegate revoked, absent or not is service account does not resolve
// (null): whoever executes closed failure instead of using the entire access of the owner.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { grantMembership, revokeMembership } from '@datacube/identity';
import { executionIdentity } from '../../src/index.ts';
import { A, B, WS, buildWorld, identityOf } from './world.ts';
import type { World } from './world.ts';
import { adminContext } from '../../src/testing.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  await w.app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    const grant = (subjectId: string, subjectKind: 'human' | 'service', groups: string[]) => grantMembership(s, { actor: ctx.actor, requestId: 'seed' }, { workspaceId: WS, subjectId, subjectKind, groups });
    await grant('svc-tess', 'service', ['tess', 'leitores']);
    await grant('svc-velho', 'service', ['tess']);
    await grant('pessoa', 'human', ['analysts']);
  });
});
after(async () => { await w.close(); });

const resolve = (tenant: string, delegate?: string) => w.app.withTenant(tenant, s => executionIdentity(s, identityOf(tenant, 'ana', delegate ? { delegate } : {}).principal));

test('without delegation: the main of the spec, without delegate; with active delegation: the service with the AGORA groups', async () => {
  const plain = await resolve(A);
  assert.equal(plain!.delegate, null);
  assert.equal(plain!.principal.subjectId, 'ana');
  const delegated = await resolve(A, 'svc-tess');
  assert.equal(delegated!.delegate!.subjectId, 'svc-tess');
  assert.deepEqual([...delegated!.delegate!.groups].sort(), ['leitores', 'tess']);
  assert.equal(delegated!.principal.delegatedSubjectId, 'svc-tess');
});

test('Delegate who does not solve closed failure: absent, person, revoked after admission and other tenant', async () => {
  assert.equal(await resolve(A, 'svc-nao-existe'), null);
  assert.equal(await resolve(A, 'pessoa'), null, 'Deputy needs to be account of service');
  assert.equal(await resolve(B, 'svc-tess'), null, 'The membership is from the tenant');
  assert.ok(await resolve(A, 'svc-velho'));
  await w.app.withTenant(A, s => revokeMembership(s, { actor: adminContext(A, WS).actor, requestId: 'revoga' }, { workspaceId: WS, subjectId: 'svc-velho' }));
  assert.equal(await resolve(A, 'svc-velho'), null, 'revoking service after admission cuts execution');
  // Main of another tenant that the session never solves.
  assert.equal(await w.app.withTenant(B, s => executionIdentity(s, identityOf(A, 'ana').principal)), null);
});
