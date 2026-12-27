import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Database } from '@datacube/db';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Principal } from '@datacube/contracts-ts';
import { createIdentityService, findMemberships, grantMembership, isRevoked, purgeExpiredRevocations, referenceHash, refsOf, revocationRetentionMarginSeconds, revoke, revokeMembership } from '../../src/index.ts';
import type { VerifiedToken } from '../../src/index.ts';

const A = 'tenant-a';
const B = 'tenant-b';
let db: TestDb;
let app: Database;

const actor = (tenantId: string): Principal => ({ tenantId, workspaceId: 'ws', subjectId: 'system-installer', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: '2099-01-01T00:00:00.000Z' });
const context = (tenantId = A) => ({ actor: actor(tenantId), requestId: 'req-m' });

before(async () => {
  db = await createTestDb();
  app = db.openApp();
});
after(async () => { await db.drop(); });

test('grants human membership and service; groups have seen ordered set and without repetition', async () => {
  const human = await app.withTenant(A, s => grantMembership(s, context(), { workspaceId: 'ws', subjectId: 'ana', subjectKind: 'human', groups: ['b', 'a', 'b'] }));
  assert.deepEqual([human.groups, human.state, human.revision, human.subjectKind], [['a', 'b', 'users'], 'active', 1, 'human']);
  const service = await app.withTenant(A, s => grantMembership(s, context(), { workspaceId: 'ws', subjectId: 'svc-1', subjectKind: 'service' }));
  assert.equal(service.subjectKind, 'service');
  const audit = (await db.admin.query("SELECT operation, decision, policy_version FROM fundacao.audit WHERE operation = 'identity.membership.grant'")).rows;
  assert.equal(audit.length, 2);
  assert.ok(audit.every(row => row.decision === 'allowed' && row.policy_version === 'none'));
});

test('regant updates groups and increases revision; the type of subject does not change', async () => {
  const again = await app.withTenant(A, s => grantMembership(s, context(), { workspaceId: 'ws', subjectId: 'ana', subjectKind: 'human', groups: ['c'] }));
  assert.deepEqual([again.groups, again.revision], [['c', 'users'], 2]);
  await assert.rejects(app.withTenant(A, s => grantMembership(s, context(), { workspaceId: 'ws', subjectId: 'ana', subjectKind: 'service' })), /outro tipo/);
  assert.equal((await app.withTenant(A, s => findMemberships(s, 'ana', 'ws')))[0]!.subjectKind, 'human');
});

test('revoke and reactivate: state, date and review follow', async () => {
  assert.equal(await app.withTenant(A, s => revokeMembership(s, context(), { workspaceId: 'ws', subjectId: 'svc-1' })), true);
  assert.equal(await app.withTenant(A, s => revokeMembership(s, context(), { workspaceId: 'ws', subjectId: 'svc-1' })), false);
  assert.equal(await app.withTenant(A, s => revokeMembership(s, context(), { workspaceId: 'ws', subjectId: 'ninguem' })), false);
  const [revoked] = await app.withTenant(A, s => findMemberships(s, 'svc-1'));
  assert.equal(revoked!.state, 'revoked');
  const row = (await db.admin.query("SELECT revoked_at FROM fundacao.memberships WHERE subject_id = 'svc-1'")).rows[0];
  assert.ok(row.revoked_at instanceof Date);
  const back = await app.withTenant(A, s => grantMembership(s, context(), { workspaceId: 'ws', subjectId: 'svc-1', subjectKind: 'service' }));
  assert.equal(back.state, 'active');
  assert.equal((await db.admin.query("SELECT revoked_at FROM fundacao.memberships WHERE subject_id = 'svc-1'")).rows[0].revoked_at, null);
});

test('revoke cleans the "last used" person when pointing to this workspace (DAT-248, #776) review', async () => {
  await app.withTenant(A, s => grantMembership(s, context(), { workspaceId: 'ws', subjectId: 'lia', subjectKind: 'human' }));
  await app.withTenant(A, s => grantMembership(s, context(), { workspaceId: 'ws-outro', subjectId: 'lia', subjectKind: 'human' }));
  await db.admin.query("INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending,last_workspace) VALUES ($1,'lia@example.invalid','user-lia','lia',false,false,'ws')", [A]);
  const last = async () => (await db.admin.query("SELECT last_workspace FROM fundacao.local_accounts WHERE tenant_id=$1 AND subject_id='lia'", [A])).rows[0].last_workspace;
  assert.equal(await app.withTenant(A, s => revokeMembership(s, context(), { workspaceId: 'ws-outro', subjectId: 'lia' })), true);
  assert.equal(await last(), 'ws', 'other revoked workspace: the last used is');
  assert.equal(await app.withTenant(A, s => revokeMembership(s, context(), { workspaceId: 'ws', subjectId: 'lia' })), true);
  assert.equal(await last(), null);
});

test('off-default groups are refused before playing the database', async () => {
  for (const groups of [['a b'], [''], ['x'.repeat(129)]]) {
    await assert.rejects(app.withTenant(A, s => grantMembership(s, context(), { workspaceId: 'ws', subjectId: 'zz', subjectKind: 'human', groups })), RangeError);
  }
  assert.equal((await app.withTenant(A, s => findMemberships(s, 'zz'))).length, 0);
});

test('members are by tenant: the same subject in B is another line and A does not see B', async () => {
  await app.withTenant(B, s => grantMembership(s, context(B), { workspaceId: 'ws', subjectId: 'ana', subjectKind: 'human', groups: ['so-em-b'] }));
  assert.deepEqual((await app.withTenant(A, s => findMemberships(s, 'ana')))[0]!.groups, ['c', 'users']);
  assert.deepEqual((await app.withTenant(B, s => findMemberships(s, 'ana')))[0]!.groups, ['so-em-b', 'users']);
  // The context of A cannot grant membership in B (RLS), nor through the way of function itself.
  await assert.rejects(app.withTenant(A, s => s.query("INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind) VALUES ('tenant-b', 'ws', 'invasor', 'human')")));
});

const tokenOf = (overrides: Partial<VerifiedToken> = {}): VerifiedToken => ({ subject: 'ana', tenantId: A, workspaceId: 'ws', scopes: [], actor: null, jti: 'jti-1', sid: 'sid-1', issuedAt: null, authenticatedAt: null, expiresAt: Math.floor(Date.now() / 1000) + 600, fingerprint: 'f'.repeat(64), ...overrides });

test('revocation: by token, jti and session; only matters until it wins; cleaning erases the expired', async () => {
  const token = tokenOf();
  assert.equal(await app.withTenant(A, s => isRevoked(s, token)), false);
  const expiresAt = new Date(Date.now() + 600_000);
  assert.equal(await app.withTenant(A, s => revoke(s, context(), { subjectId: 'ana', refs: refsOf(token, 'token'), reason: 'user_request', expiresAt })), 2);
  assert.equal(await app.withTenant(A, s => isRevoked(s, token)), true);
  // Another token with the same jti is also revoked (repeal by jti); another jti and fingerprint not.
  assert.equal(await app.withTenant(A, s => isRevoked(s, tokenOf({ fingerprint: 'e'.repeat(64) }))), true);
  assert.equal(await app.withTenant(A, s => isRevoked(s, tokenOf({ fingerprint: 'd'.repeat(64), jti: 'jti-2', sid: null }))), false);
  // Sid was only revoked by session scope.
  assert.equal(await app.withTenant(A, s => isRevoked(s, tokenOf({ fingerprint: 'd'.repeat(64), jti: 'jti-3' }))), false);
  await app.withTenant(A, s => revoke(s, context(), { subjectId: 'ana', refs: refsOf(token, 'session'), reason: 'security', expiresAt }));
  assert.equal(await app.withTenant(A, s => isRevoked(s, tokenOf({ fingerprint: 'd'.repeat(64), jti: 'jti-3' }))), true);
  // In another tenant the same reference is not worth.
  assert.equal(await app.withTenant(B, s => isRevoked(s, tokenOf({ tenantId: B }))), false);
  // Repeal won no longer matters and cleaning erases it.
  await db.admin.query("UPDATE fundacao.revocations SET expires_at = clock_timestamp() - interval '1 second'");
  assert.equal(await app.withTenant(A, s => isRevoked(s, token)), false);
  assert.ok((await app.withTenant(A, s => purgeExpiredRevocations(s))) >= 3);
});

test('the revocation is up to exp + maximum tolerance (300 s) + slack: at the limit it is still revoked, then disappear', async () => {
  const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000);
  const base = tokenOf({ jti: 'jti-limite', sid: null, fingerprint: 'a1'.repeat(32) });
  // Token has been down for 299 seconds (within the highest configurable watch tolerance): it is still accepted by the verifier, then it is revoked.
  await app.withTenant(A, s => revoke(s, context(), { subjectId: 'ana', refs: refsOf(base, 'token'), reason: 'security', expiresAt: at(299) }));
  assert.equal(await app.withTenant(A, s => isRevoked(s, base)), true);
  // After the margin (360 s), the revocation ceases to import: the token already wins anyway.
  const old = tokenOf({ jti: 'jti-antigo', sid: null, fingerprint: 'b2'.repeat(32) });
  await app.withTenant(A, s => revoke(s, context(), { subjectId: 'ana', refs: refsOf(old, 'token'), reason: 'security', expiresAt: at(361) }));
  assert.equal(await app.withTenant(A, s => isRevoked(s, old)), false);
  assert.equal(revocationRetentionMarginSeconds, 360);
});

test('only the reference hash is recorded', async () => {
  const token = tokenOf({ jti: 'jti-visivel', sid: 'sid-visivel', fingerprint: 'c'.repeat(64) });
  await app.withTenant(A, s => revoke(s, context(), { subjectId: 'ana', refs: refsOf(token, 'session'), reason: 'security', expiresAt: new Date(Date.now() + 60_000) }));
  const dump = JSON.stringify((await db.admin.query('SELECT * FROM fundacao.revocations')).rows);
  assert.ok(!dump.includes('jti-visivel') && !dump.includes('sid-visivel') && !dump.includes('c'.repeat(64)));
  assert.match(referenceHash({ kind: 'jti', value: 'x' }), /^sha256:[a-f0-9]{64}$/);
  assert.notEqual(referenceHash({ kind: 'jti', value: 'x' }), referenceHash({ kind: 'sid', value: 'x' }));
});

test('resolve: different token tenant from session is refused', async () => {
  const service = createIdentityService({ config: { issuer: 'https://idp.test.invalid/dex', audience: 'api', jwksUri: 'https://idp.test.invalid/keys' } });
  await assert.rejects(app.withTenant(B, s => service.resolve(s, tokenOf({ tenantId: A }), { scope: 'read', callerKind: 'any', allowDelegation: false })), (error: unknown) => (error as { reason?: string }).reason === 'tenant');
});
