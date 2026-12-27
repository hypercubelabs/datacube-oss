import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { createIdentityService } from '@datacube/identity';
import type { VerifiedToken } from '@datacube/identity';
import type { Database } from '@datacube/db';
import { createTestDb } from '../../../db/test/pg/helpers.ts';
import { createBrowserStore } from '../../src/browser-store.ts';
import { localSubject } from '../../src/dex-admin.ts';
import type { DexAdmin, LocalPassword } from '../../src/dex-admin.ts';
import { adminKinds, provisionFirstAdmin } from '../../src/first-admin.ts';
import { usersTessGrants } from '../../src/users-tess.ts';

const random = () => randomBytes(32).toString('base64url');
const identity = () => createIdentityService({ config: { issuer: 'http://127.0.0.1:8470/auth/identity', audience: 'datacube-api', jwksUri: 'http://127.0.0.1:8470/auth/identity/keys', allowInsecureHttp: true, defaultTenantId: 'installation', defaultWorkspaceId: 'default', scopes: { read: null, internal: null } } });
const verified = (subject: string, issuedAt = Math.floor(Date.now() / 1000)): VerifiedToken => ({ subject, issuedAt, authenticatedAt: issuedAt, expiresAt: issuedAt + 600, tenantId: null, workspaceId: null, scopes: [], actor: null, jti: null, sid: null, fingerprint: randomBytes(32).toString('hex') });
function dexDouble() {
  const users = new Map<string, LocalPassword>();
  let failUpdate = false;
  const dex: DexAdmin = {
    // Real Dex omits hash in ListPasswords; do not hide this limitation in the stunt.
    async list() { return [...users.values()].map(p => ({ ...p, hash: Buffer.alloc(0) })); },
    async create(p) { if (users.has(p.email)) return false; users.set(p.email, p); return true; },
    async update(email, hash) { if (failUpdate) throw new Error('induced RPC failure'); const p = users.get(email); if (!p) throw Error(); users.set(email, { ...p, hash }); },
    async verify(email, password) { const p = users.get(email); return !!p && bcrypt.compare(password, p.hash.toString()); },
    close() {},
  };
  return { dex, users, fail: (value: boolean) => { failUpdate = value; } };
}

test('setup: loss of connection in COMMIT after creating Dex converges in the same ID/hash, with bond, grants and Home', async () => {
  const world = await createTestDb();
  const db = world.openApp(), motor = dexDouble(), auth = identity();
  let induced = false;
  const crashingDb: Database = { ...db, withTenant: (tenant, fn, options) => db.withTenant(tenant, async s => {
    const result = await fn(s);
    if (motor.users.size && !induced) {
      induced = true;
      const pid = (await s.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await world.admin.query('SELECT pg_terminate_backend($1)', [pid]);
    }
    return result;
  }, options) };
  const store = createBrowserStore(crashingDb, motor.dex, auth);
  const ticket = { token: random(), expiresAt: new Date(Date.now() + 60_000).toISOString() }, browser = random(), password = random();
  try {
    await assert.rejects(store.bind(ticket, random(), browser));
    await store.bind(ticket, ticket.token, browser);
    await assert.rejects(store.bind(ticket, ticket.token, random()));
    await assert.rejects(store.setup('operator@example.invalid', password, random()));
    await assert.rejects(store.setup('operator@example.invalid', password, browser));
    assert.equal(motor.users.size, 1);
    const first = motor.users.get('operator@example.invalid')!;
    assert.ok((await world.admin.query('SELECT provision_pending FROM fundacao.local_accounts')).rows[0].provision_pending);
    await assert.rejects(store.setup(first.email, random(), browser));
    assert.deepEqual(motor.users.get(first.email)!.hash, first.hash);
    await store.setup('operator@example.invalid', password, browser);
    assert.equal(motor.users.get(first.email)!.userId, first.userId);
    assert.deepEqual(motor.users.get(first.email)!.hash, first.hash);
    assert.equal(await store.setupRequired(), false);
    await store.finishLogin(verified(localSubject(first.userId)), { email: first.email });
    assert.equal((await world.admin.query("SELECT count(*)::int AS n FROM fundacao.policies WHERE tenant_id='installation'")).rows[0].n, adminKinds.length + usersTessGrants.length + 7); // +2: Repos e Repos/<email> (DAT-248 WSP-01)
    assert.equal((await world.admin.query("SELECT count(*)::int AS n FROM fundacao.assets WHERE workspace_role='home'")).rows[0].n, 1);
    await assert.rejects(store.setup('another@example.invalid', random(), browser));
    assert.equal(motor.users.size, 1);
    // RLS reads zero outside the tenant and the application cannot write account of another tenant.
    await db.withTenant('other', async s => { assert.equal((await s.query('SELECT * FROM fundacao.local_accounts')).rows.length, 0); });
  } finally { await world.drop(); }
});

test('migration preserves subject/membership/hash and marketer prevents restoring old password after recovery', async () => {
  const world = await createTestDb(), motor = dexDouble();
  const db = world.openApp(), auth = identity();
  let induced = false;
  const crashingDb: Database = { ...db, withTenant: (tenant, fn, options) => db.withTenant(tenant, async s => {
    const result = await fn(s);
    if (motor.users.size && !induced) {
      induced = true;
      const pid = (await s.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await world.admin.query('SELECT pg_terminate_backend($1)', [pid]);
    }
    return result;
  }, options) };
  const store = createBrowserStore(crashingDb, motor.dex, auth);
  const oldPassword = random(), user: LocalPassword = { email: 'existing@example.invalid', username: 'Existing operator', userId: 'kept-user-id', hash: Buffer.from(await bcrypt.hash(oldPassword, 12)) };
  const oldToken = verified(localSubject(user.userId));
  try {
    await db.withTenant('installation', s => provisionFirstAdmin(s, oldToken));
    const before = (await world.admin.query('SELECT subject_id,revision FROM fundacao.memberships')).rows;
    await assert.rejects(store.migrate([user]));
    const pending = (await world.admin.query('SELECT migration_digest FROM fundacao.local_accounts')).rows[0].migration_digest;
    assert.match(pending, /^[a-f0-9]{64}$/);
    assert.notEqual(pending, user.hash.toString());
    await assert.rejects(store.authorize(oldToken));
    await store.migrate([user]); await store.migrate([user]);
    assert.deepEqual((await world.admin.query('SELECT subject_id,revision FROM fundacao.memberships')).rows, before);
    assert.deepEqual(motor.users.get(user.email)!.hash, user.hash);
    const key = random(), nextKey = random(), nextPassword = random();
    await store.enroll(oldToken, key);
    await assert.rejects(store.reset(user.email, random(), nextPassword, nextKey));
    motor.fail(true);
    await assert.rejects(store.reset(user.email, key, nextPassword, nextKey));
    await assert.rejects(store.authorize(oldToken), /revoked|revog|unauthenticated/i);
    motor.fail(false);
    await store.reset(user.email, key, nextPassword, nextKey);
    await assert.rejects(store.reset(user.email, key, oldPassword, random()));
    await assert.rejects(store.authorize(oldToken));
    await store.migrate([user]);
    assert.equal(await bcrypt.compare(nextPassword, motor.users.get(user.email)!.hash.toString()), true);
    assert.equal(await bcrypt.compare(oldPassword, motor.users.get(user.email)!.hash.toString()), false);
    const freshToken = verified(oldToken.subject, Math.floor(Date.now() / 1000) + 2);
    // Code finished before reset and changed after: new iat does not renew old auth_time.
    await assert.rejects(store.authorize({ ...freshToken, authenticatedAt: oldToken.authenticatedAt }));
    await assert.rejects(store.authorize({ ...freshToken, authenticatedAt: null }));
    assert.equal((await store.authorize(freshToken)).email, user.email);
    await store.enroll(freshToken, random(), true);
    await assert.rejects(store.enroll({ ...freshToken, authenticatedAt: Math.floor(Date.now() / 1000) - 121 }, random(), true));
    assert.equal((await world.admin.query("SELECT count(*)::int AS n FROM fundacao.policies WHERE tenant_id='installation'")).rows[0].n, adminKinds.length + usersTessGrants.length);
  } finally { await world.drop(); }
});

test('migration refuses identidade/hash conflict and does not assume preexisting user in setup', async () => {
  const world = await createTestDb(), motor = dexDouble(), db = world.openApp();
  const store = createBrowserStore(db, motor.dex, identity());
  const user: LocalPassword = { email: 'conflict@example.invalid', username: 'Harness', userId: 'original', hash: Buffer.from(await bcrypt.hash(random(), 12)) };
  try {
    await motor.dex.create(user);
    await assert.rejects(store.migrate([{ ...user, userId: 'other' }]));
    assert.equal((await world.admin.query('SELECT count(*)::int AS n FROM fundacao.local_accounts')).rows[0].n, 0);
    const ticket = { token: random(), expiresAt: new Date(Date.now() + 60_000).toISOString() }, browser = random();
    await store.bind(ticket, ticket.token, browser);
    await assert.rejects(store.setup(user.email, random(), browser));
    assert.equal(motor.users.get(user.email)!.userId, 'original');
  } finally { await world.drop(); }
});

test('browser session storage: only hash, expires and deletes', async () => {
  const { createTestDb } = await import('../../../db/test/pg/helpers.ts');
  const { createBrowserStore } = await import('../../src/browser-store.ts');
  const world = await createTestDb();
  const db = world.openApp();
  try {
    const store = createBrowserStore(db, {} as never, {} as never);
    const id = 'A'.repeat(43), token = { subject: 'u', expiresAt: 1 } as VerifiedToken;
    await store.sessionSave(id, 'B'.repeat(43), 'bearer', token, Date.now() + 60_000);
    assert.equal((await world.admin.query('SELECT count(*) AS n FROM fundacao.browser_sessions WHERE session_hash = $1', [id])).rows[0].n, '0');
    assert.deepEqual((await store.sessionLoad(id))?.token, token);
    await store.sessionSave(id, 'B'.repeat(43), 'bearer', token, Date.now() - 1000);
    assert.equal(await store.sessionLoad(id), undefined);
    await store.sessionSave(id, 'B'.repeat(43), 'bearer', token, Date.now() + 60_000);
    await store.sessionDelete(id);
    assert.equal(await store.sessionLoad(id), undefined);
  } finally { await world.drop(); }
});
