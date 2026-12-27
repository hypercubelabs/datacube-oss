// DAT-272 (SET-06): The workspace administrator resets another person's MFA via the actual HTTP route in the actual Postgres.
// Covers the list with MFA status, refuses anyone who is not administrator, the delegate token, another tenant, the account itself and
// without headers; reset deletes the factor and verified tokens, stays in the audit without secret and the person enters only with the password.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createIdentityService, grantMembership } from '../../src/index.ts';
import { TestIdp } from '../../src/testing.ts';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { buildApp } from '../../../api/src/app.ts';
import { createInstallationModule } from '../../../api/src/modules/installation.ts';

const key = randomBytes(32);
const actor = (tenantId: string, workspaceId: string) => ({ subjectId: 'installer', tenantId, workspaceId, subjectKind: 'human' as const, groups: ['admin'], purpose: 'interactive', sessionExpiresAt: '2099-01-01T00:00:00.000Z' });
const policy = (workspaceId: string, operations: string[]) => ({ workspaceId, policyId: 'identity-admin', subject: { kind: 'group' as const, id: 'admin' }, resource: { kind: 'workspace-identity' }, operations });

test('Real HTTP: MFA reset by administrator, with list status, refusals and audit', async () => {
  const w = await createTestDb(), db = w.openApp(), idp = await TestIdp.start();
  const errors: unknown[] = [];
  let api: ReturnType<typeof buildApp> | undefined;
  try {
    const identity = createIdentityService({ config: idp.config() });
    const seed: [string, string, string, string[], 'human' | 'service'][] = [
      ['installation', 'default', 'ana', ['admin'], 'human'], ['installation', 'default', 'bia', [], 'human'], ['installation', 'default', 'caio', [], 'human'],
      ['installation', 'default', 'svc', ['admin'], 'service'], ['other', 'default', 'ana', ['admin'], 'human'],
    ];
    for (const [tenant, ws, subjectId, groups, subjectKind] of seed) await db.withTenant(tenant, async s => {
      await grantMembership(s, { actor: actor(tenant, ws), requestId: 'seed' }, { workspaceId: ws, subjectId, subjectKind, groups });
      if (subjectId === 'ana') await publishPolicy(s, { actor: actor(tenant, ws), requestId: 'seed' }, policy(ws, ['read', 'write']));
    });
    // Local accounts: ana (administrator) and bia have active MFA; caio is local account without MFA; svc has no local account.
    for (const [subject, email] of [['ana', 'ana@example.invalid'], ['bia', 'bia@example.invalid'], ['caio', 'caio@example.invalid']]) {
      await w.admin.query("INSERT INTO fundacao.local_accounts(tenant_id,email,user_id,subject_id) VALUES('installation',$1,$2,$3)", [email, subject, subject]);
    }
    const factor = (subject: string) => w.admin.query(`INSERT INTO fundacao.local_mfa(tenant_id,subject_id,factor_id,state,key_id,nonce,ciphertext,recovery_hashes,activated_at)
      VALUES('installation',$1,gen_random_uuid(),'active','0123456789abcdef',$2,$3,$4,clock_timestamp())`, [subject, randomBytes(12), randomBytes(36), ['a'.repeat(64), 'b'.repeat(64)]]);
    await factor('ana'); await factor('bia');
    api = buildApp({ modules: [createInstallationModule({ manifest: () => undefined })], context: { readiness: [], db, security: { identity, policy: { versionKey: key }, search: createSearchService({ cursorKey: key, policyVersionKey: key }) } }, onError: e => errors.push(e) });
    const at = Math.floor(Date.now() / 1000) - 5;
    const local = (sub: string, extra: Record<string, unknown> = {}) => idp.token({ sub, tenant: 'installation', workspace: 'default', issuedAt: -5, claims: { auth_time: at, ...extra } });
    const tokens: Record<string, string> = {
      ana: await local('ana'), bia: await local('bia'), caio: await local('caio'), svc: await idp.token({ sub: 'svc', tenant: 'installation', workspace: 'default' }),
      other: await idp.token({ sub: 'ana', tenant: 'other', workspace: 'default' }), delegated: await local('ana', { act: { sub: 'svc' } }),
    };
    // The ana session passed by the second factor (the login records the fingerprint of the token); the bia, no.
    // The token delegate also passed the code, so the refusal is the delegation, not the MFA. An old token of the bia also passed.
    const remember = async (subject: string, token: string) => { const v = await identity.verify(`Bearer ${token}`); await w.admin.query("INSERT INTO fundacao.mfa_verified_tokens(tenant_id,fingerprint,subject_id,expires_at) VALUES('installation',$1,$2,to_timestamp($3))", [v.fingerprint, subject, v.expiresAt]); };
    await remember('ana', tokens.ana!); await remember('ana', tokens.delegated!); await remember('bia', await local('bia'));
    const call = (method: 'GET' | 'DELETE', url: string, who = 'ana', headers: Record<string, string> = {}, payload?: object) =>
      api!.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}`, ...headers }, ...(payload ? { payload } : {}) });
    const h = (k: string, etag?: string) => ({ 'idempotency-key': k, ...(etag ? { 'if-match': etag } : {}) });
    const list = async () => { const r = await call('GET', '/v1/workspace-users'); assert.equal(r.statusCode, 200, r.body); return Object.fromEntries(r.json().items.map((u: { id: string }) => [u.id, u])) as Record<string, { id: string; etag: string; mfaEnabled: boolean | null }>; };
    // Like the reference user list, the administrator sees who has MFA; those who do not have local account are left without status.
    let users = await list();
    assert.equal(users.ana!.mfaEnabled, true); assert.equal(users.bia!.mfaEnabled, true); assert.equal(users.caio!.mfaEnabled, false);
    // The bia is blocked: her token did not pass the second factor.
    assert.equal((await call('GET', '/v1/workspace-users', 'bia')).statusCode, 401);

    const reset = '/v1/workspace-users/bia/mfa';
    assert.equal((await call('DELETE', reset, 'ana', { 'if-match': users.bia!.etag })).statusCode, 400, 'without Idempotency-Key');
    assert.equal((await call('DELETE', reset, 'ana', h('no-etag'))).statusCode, 400, 'without If-Match');
    assert.equal((await call('DELETE', reset, 'ana', h('stale', users.caio!.etag))).statusCode, 409, 'etag of another user');
    assert.equal((await call('DELETE', reset, 'ana', h('body', users.bia!.etag), { reason: 'x' })).statusCode, 400, 'with body');
    // Those who do not manage do not see the directory (404), token delegate is refused, another tenant does not find the person.
    assert.equal((await call('DELETE', reset, 'caio', h('caio', users.bia!.etag))).statusCode, 404);
    assert.equal((await call('DELETE', reset, 'svc', h('svc', users.bia!.etag))).statusCode, 404);
    assert.equal((await call('DELETE', reset, 'delegated', h('delegated', users.bia!.etag))).statusCode, 403);
    assert.equal((await call('DELETE', reset, 'other', h('other', users.bia!.etag))).statusCode, 404);
    // Without the writing permission of workspace-identity policy, neither does the administrator reset.
    await db.withTenant('installation', s => publishPolicy(s, { actor: actor('installation', 'default'), requestId: 'read-only' }, policy('default', ['read'])));
    assert.equal((await call('DELETE', reset, 'ana', h('read-only', users.bia!.etag))).statusCode, 404);
    await db.withTenant('installation', s => publishPolicy(s, { actor: actor('installation', 'default'), requestId: 'restore' }, policy('default', ['read', 'write'])));
    // The account itself does not pass through here: turning off MFA asks for a code, in Manage MFA. Account without MFA: nothing to reset.
    assert.equal((await call('DELETE', '/v1/workspace-users/ana/mfa', 'ana', h('self', users.ana!.etag))).statusCode, 403);
    assert.equal((await call('DELETE', '/v1/workspace-users/caio/mfa', 'ana', h('none', users.caio!.etag))).statusCode, 409);
    assert.equal((await call('DELETE', '/v1/workspace-users/ghost/mfa', 'ana', h('ghost', users.caio!.etag))).statusCode, 404);
    assert.equal((await w.admin.query("SELECT count(*)::int AS n FROM fundacao.local_mfa WHERE subject_id='bia'")).rows[0].n, 1, 'no refusal deleted the factor');

    const done = await call('DELETE', reset, 'ana', h('reset-bia', users.bia!.etag));
    assert.equal(done.statusCode, 200, done.body);
    assert.equal(done.json().mfaEnabled, false); assert.equal(done.headers.etag, done.json().etag); assert.notEqual(done.json().etag, users.bia!.etag);
    // The same reorder (same key) returns the same answer; with another key, there is no more factor.
    assert.deepEqual((await call('DELETE', reset, 'ana', h('reset-bia', users.bia!.etag))).json(), done.json());
    assert.equal((await call('DELETE', reset, 'ana', h('reset-again', done.json().etag))).statusCode, 409);
    assert.equal((await w.admin.query("SELECT count(*)::int AS n FROM fundacao.local_mfa WHERE subject_id='bia'")).rows[0].n, 0);
    assert.equal((await w.admin.query("SELECT count(*)::int AS n FROM fundacao.mfa_verified_tokens WHERE subject_id='bia'")).rows[0].n, 0);
    assert.equal((await w.admin.query("SELECT count(*)::int AS n FROM fundacao.local_mfa WHERE subject_id='ana'")).rows[0].n, 1, 'the administrator\'s MFA continues');
    const audit = (await w.admin.query("SELECT subject_id, resource_kind, resource_id, decision, row_to_json(a)::text AS text FROM fundacao.audit a WHERE operation='identity.user.mfa.reset'")).rows;
    assert.equal(audit.length, 1);
    assert.deepEqual({ ...audit[0], text: undefined }, { subject_id: 'ana', resource_kind: 'workspace-identity', resource_id: 'bia', decision: 'allowed', text: undefined });
    assert.ok(!audit[0].text.includes('0123456789abcdef'), 'nothing of the audit factor');
    // The bia enters again with only the password (any new token of it is valid) and registers the application again in Manage MFA.
    assert.equal((await call('GET', '/v1/workspace-users', 'bia')).statusCode, 404, 'authenticated but not accessed directory');
    users = await list();
    assert.equal(users.bia!.mfaEnabled, false);
    assert.deepEqual(errors, []);
  } finally { await api?.close(); await idp.stop(); await w.drop(); }
});
