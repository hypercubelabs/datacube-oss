import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Database } from '@datacube/db';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Principal } from '@datacube/contracts-ts';
import { BootstrapRefused, findMemberships, grantMembership, issueBootstrapToken, parseBootstrapToken, redeemBootstrapToken, revokeMembership } from '../../src/index.ts';

const A = 'tenant-a';
const B = 'tenant-b';
let db: TestDb;
let app: Database;

const installer = (tenantId: string): Principal => ({ tenantId, workspaceId: 'ws-1', subjectId: 'system-installer', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: '2099-01-01T00:00:00.000Z' });
const issue = (tenant = A, input: Parameters<typeof issueBootstrapToken>[2] = { workspaceId: 'ws-1' }) =>
  app.withTenant(tenant, s => issueBootstrapToken(s, { actor: installer(tenant), requestId: 'issue-1' }, input));
const redeem = (token: string, subjectId = 'primeira-pessoa') => redeemBootstrapToken(app, { token, subjectId, requestId: 'redeem-1' });
const hashOf = (token: string) => `sha256:${createHash('sha256').update(token.slice(token.lastIndexOf('.') + 1)).digest('hex')}`;

before(async () => {
  db = await createTestDb();
  app = db.openApp();
});
after(async () => { await db.drop(); });

test('issues the token with a 256-bit tenant and secret; only the hash goes to the database', async () => {
  const issued = await issue();
  assert.match(issued.token, /^dcbt1\.tenant-a\.[A-Za-z0-9_-]{43}$/);
  assert.ok(issued.expiresAt.getTime() > Date.now() + 3_000_000 && issued.expiresAt.getTime() < Date.now() + 3_700_000);
  const rows = (await db.admin.query('SELECT * FROM fundacao.bootstrap_tokens WHERE token_id = $1', [issued.tokenId])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, hashOf(issued.token));
  const secret = issued.token.slice(issued.token.lastIndexOf('.') + 1);
  assert.ok(!JSON.stringify(rows).includes(secret));
  assert.ok(!JSON.stringify((await db.admin.query('SELECT * FROM fundacao.audit')).rows).includes(secret));
  assert.equal(rows[0].used_at, null);
  assert.deepEqual(rows[0].groups, ['admin']);
});

test('rescue: creates human membership with the roles of token, consumes token and audited', async () => {
  const issued = await issue(A, { workspaceId: 'ws-1', groups: ['admin', 'owners'] });
  const membership = await redeem(issued.token, 'primeira-admin');
  assert.deepEqual({ ...membership, revision: undefined }, { tenantId: A, workspaceId: 'ws-1', subjectId: 'primeira-admin', subjectKind: 'human', groups: ['admin', 'owners', 'users'], state: 'active', revision: undefined });
  const [stored] = await app.withTenant(A, s => findMemberships(s, 'primeira-admin'));
  assert.equal(stored!.state, 'active');
  const token = (await db.admin.query('SELECT used_at, used_by FROM fundacao.bootstrap_tokens WHERE token_id = $1', [issued.tokenId])).rows[0];
  assert.equal(token.used_by, 'primeira-admin');
  assert.ok(token.used_at instanceof Date);
  const audit = (await db.admin.query("SELECT subject_id, decision, resource_id FROM fundacao.audit WHERE operation = 'identity.bootstrap.redeem'")).rows;
  assert.deepEqual(audit.at(-1), { subject_id: 'primeira-admin', decision: 'allowed', resource_id: issued.tokenId });
});

test('reused token is refused and creates or changes nothing', async () => {
  const issued = await issue();
  await redeem(issued.token, 'quem-usou-primeiro');
  const before = (await db.admin.query('SELECT count(*)::int AS n FROM fundacao.memberships')).rows[0].n;
  await assert.rejects(redeem(issued.token, 'segundo-usuario'), BootstrapRefused);
  await assert.rejects(redeem(issued.token, 'quem-usou-primeiro'), BootstrapRefused);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM fundacao.memberships')).rows[0].n, before);
  assert.equal((await app.withTenant(A, s => findMemberships(s, 'segundo-usuario'))).length, 0);
  assert.equal((await db.admin.query('SELECT used_by FROM fundacao.bootstrap_tokens WHERE token_id = $1', [issued.tokenId])).rows[0].used_by, 'quem-usou-primeiro');
});

test('Simultaneous redemptions: exactly one wins', async () => {
  const issued = await issue();
  const outcomes = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => redeem(issued.token, `corrida-${i}`)));
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  for (const outcome of outcomes) if (outcome.status === 'rejected') assert.ok(outcome.reason instanceof BootstrapRefused);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE subject_id LIKE 'corrida-%'")).rows[0].n, 1);
});

test('token is denied', async () => {
  const issued = await issue();
  await db.admin.query("UPDATE fundacao.bootstrap_tokens SET expires_at = clock_timestamp() - interval '1 second', created_at = clock_timestamp() - interval '1 hour' WHERE token_id = $1", [issued.tokenId]);
  await assert.rejects(redeem(issued.token, 'tarde-demais'), BootstrapRefused);
  assert.equal((await app.withTenant(A, s => findMemberships(s, 'tarde-demais'))).length, 0);
});

test('invented, tampered with, other tenant or out of format is rejected in the same way', async () => {
  const issued = await issue();
  const secret = issued.token.slice(issued.token.lastIndexOf('.') + 1);
  const wrongTenant = `dcbt1.${B}.${secret}`;
  const flipped = `${issued.token.slice(0, -1)}${issued.token.endsWith('A') ? 'B' : 'A'}`;
  const bad = [wrongTenant, flipped, 'dcbt1.tenant-a.curto', `dcbt2.${A}.${secret}`, `${A}.${secret}`, secret, '', 'dcbt1..', `dcbt1.${'x'.repeat(200)}.${secret}`, `dcbt1.${A}.${secret}.extra`];
  for (const token of bad) await assert.rejects(redeem(token, 'intruso'), BootstrapRefused, token);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE subject_id = 'intruso'")).rows[0].n, 0);
  // The legitimate token remains intact after attempts.
  await redeem(issued.token, 'legitima');
});

test('subject out of pattern does not rescue', async () => {
  const issued = await issue();
  for (const subject of ['', 'a b', "x'; DROP TABLE fundacao.audit; --"]) await assert.rejects(redeem(issued.token, subject), BootstrapRefused);
  await redeem(issued.token, 'valida');
});

test('existing membership: refusal and token is NOT consumed', async () => {
  await app.withTenant(A, s => grantMembership(s, { actor: installer(A), requestId: 'g' }, { workspaceId: 'ws-1', subjectId: 'ja-membro', subjectKind: 'human' }));
  const issued = await issue();
  await assert.rejects(redeem(issued.token, 'ja-membro'), BootstrapRefused);
  assert.equal((await db.admin.query('SELECT used_at FROM fundacao.bootstrap_tokens WHERE token_id = $1', [issued.tokenId])).rows[0].used_at, null);
  // Repealed also counts as existing: reactivation is administrative decision, not bootstrap.
  await app.withTenant(A, s => revokeMembership(s, { actor: installer(A), requestId: 'r' }, { workspaceId: 'ws-1', subjectId: 'ja-membro' }));
  await assert.rejects(redeem(issued.token, 'ja-membro'), BootstrapRefused);
  await redeem(issued.token, 'outra-pessoa');
});

test('If the rescue audit fails, nothing changes and the token remains valid', async () => {
  const issued = await issue();
  await db.admin.query('REVOKE INSERT ON fundacao.audit FROM datacube_app');
  try {
    await assert.rejects(redeem(issued.token, 'sem-trilha'));
  } finally {
    await db.admin.query('GRANT INSERT ON fundacao.audit TO datacube_app');
  }
  assert.equal((await app.withTenant(A, s => findMemberships(s, 'sem-trilha'))).length, 0);
  assert.equal((await db.admin.query('SELECT used_at FROM fundacao.bootstrap_tokens WHERE token_id = $1', [issued.tokenId])).rows[0].used_at, null);
  await redeem(issued.token, 'com-trilha');
});

test('validity and role in the issue are limited', async () => {
  for (const ttlSeconds of [0, 59, 86_401, 1.5, Number.NaN]) await assert.rejects(issue(A, { workspaceId: 'ws-1', ttlSeconds }), RangeError, String(ttlSeconds));
  for (const groups of [[], ['a b'], ['']]) await assert.rejects(issue(A, { workspaceId: 'ws-1', groups }), RangeError);
  const short = await issue(A, { workspaceId: 'ws-1', ttlSeconds: 60 });
  assert.ok(short.expiresAt.getTime() < Date.now() + 61_000);
});

test('different tenant tokens are independent (RLS)', async () => {
  const issuedB = await issue(B, { workspaceId: 'ws-1' });
  assert.match(issuedB.token, /^dcbt1\.tenant-b\./);
  const membership = await redeem(issuedB.token, 'admin-b');
  assert.equal(membership.tenantId, B);
  assert.equal((await app.withTenant(A, s => findMemberships(s, 'admin-b'))).length, 0);
});

test('parseBootstrapToken: formato estrito', () => {
  const secret = 'A'.repeat(43);
  assert.deepEqual(parseBootstrapToken(`dcbt1.tenant.com.pontos.${secret}`), { tenantId: 'tenant.com.pontos', secret });
  for (const value of [undefined, null, 7, {}, 'dcbt1.', `dcbt1.${secret}`, `dcbt1.tenant.${'A'.repeat(42)}`, `dcbt1.tenant.${'A'.repeat(44)}`, `dcbt1.-tenant.${secret}`]) assert.equal(parseBootstrapToken(value), null, String(value));
});
