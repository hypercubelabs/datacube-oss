// Platform configuration (DAT-179 T7) with PostgreSQL and real safe: present and missing .env, concurrent editing, rotation, invalid credentials,
// restart, rollback and Serving that does not mess with Tess. Sentinel secret never appears in response, history, audit or log.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { createSecrets, keyEntryOf, platformVault } from '@datacube/secrets';
import { createPlatformConfig } from '../../src/index.ts';

const T = 'installation';
const KEY1 = 'sk-sentinela-env-1a2b3c4d5e6f';
const KEY2 = 'sk-sentinela-admin-9f8e7d6c5b4a';
const KEY3 = 'sk-sentinela-girada-0a1b2c3d4e5f';
const installer = { tenantId: T, workspaceId: 'default', subjectId: 'installation-cli', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() } as Principal;
const admin = { ...installer, subjectId: 'morgan', subjectKind: 'human', groups: [] } as Principal;
const revokedAdmin = { ...installer, subjectId: 'bia', subjectKind: 'human', groups: ['installation-admin', 'admin'] } as Principal;
const workspaceAdmin = { ...installer, subjectId: 'ana', subjectKind: 'human', groups: ['admin'] } as Principal;

let db: TestDb; let app: Database;
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
const config = createPlatformConfig({ vault: platformVault(secrets), verify: async (_field, secret) => secret !== 'invalida-propositalmente' });
const run = <R>(fn: (s: any) => Promise<R>) => app.withTenant(T, fn);
const status = (promise: Promise<unknown>) => promise.then(() => 0, (e: any) => e?.status ?? -1);

before(async () => {
  db = await createTestDb(); app = db.openApp(8);
  // Installation administrator role: explicit concession (not from group). Ana is only workspace admin; Bia had the role revoked.
  await db.admin.query("INSERT INTO fundacao.installation_admins (tenant_id,subject_id,origin,granted_by) VALUES ($1,'morgan','bootstrap','installation-cli'),($1,'bia','grant','morgan')", [T]);
  await db.admin.query("UPDATE fundacao.installation_admins SET revoked_at=now() WHERE subject_id='bia'");
});
after(async () => db.drop());

test('role: workspace admin does not manage the platform; installation admin yes', async () => {
  assert.equal(await status(run(s => config.list(s, workspaceAdmin))), 403);
  assert.equal(await status(run(s => config.list(s, revokedAdmin))), 403);
  assert.equal(await status(run(s => config.list(s, { ...admin, subjectKind: 'service' } as Principal))), 403);
  assert.equal(await status(run(s => config.set(s, workspaceAdmin, 'r1', 'email.smtp_host', { value: 'smtp.exemplo.invalid', expectedVersion: 0 }))), 403);
  const list = await run(s => config.list(s, admin));
  assert.ok(list.items.length >= 25 && list.items.every(i => i.version === 0 && i.origin === null));
});

test('without .env: the installer edits; old version gives 409; concurrent edition leaves one winner only', async () => {
  const first = await run(s => config.set(s, admin, 'r2', 'tess.model.base_url', { value: 'https://modelo.exemplo.invalid/v1', expectedVersion: 0 }));
  assert.deepEqual([first.version, first.origin, first.locked, first.pendingAction], [1, 'admin', false, 'reload']);
  assert.equal(await status(run(s => config.set(s, admin, 'r3', 'tess.model.base_url', { value: 'https://outro.exemplo.invalid/v1', expectedVersion: 0 }))), 409);
  const settled = await Promise.allSettled([1, 2].map(n => run(s => config.set(s, admin, 'r4-' + n, 'tess.model.name', { value: 'modelo-' + n, expectedVersion: 0 }))));
  assert.equal(settled.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(settled.filter(r => r.status === 'rejected' && (r.reason as any).status === 409).length, 1);
  assert.equal(await status(run(s => config.set(s, admin, 'r5', 'tess.model.base_url', { value: 'ftp://nao.invalido', expectedVersion: 1 }))), 422);
  assert.equal(await status(run(s => config.set(s, admin, 'r5', 'email.smtp_port', { value: '99999', expectedVersion: 0 }))), 422);
  assert.equal(await status(run(s => config.set(s, admin, 'r5', 'campo.inexistente', { value: 'x', expectedVersion: 0 }))), 404);
});

test('restart: e-mail field is pending from restart until the process warns; reload only read', async () => {
  const mail = await run(s => config.set(s, admin, 'r6', 'email.smtp_host', { value: 'smtp.exemplo.invalid', expectedVersion: 0 }));
  assert.deepEqual([mail.apply, mail.pendingApply, mail.pendingAction], ['restart', true, 'restart']);
  await run(s => config.markApplied(s, ['email.smtp_host']));
  const item = (await run(s => config.list(s, admin))).items.find(i => i.key === 'email.smtp_host')!;
  assert.deepEqual([item.pendingApply, item.pendingAction, item.version], [false, null, 1]);
});

test('invalid credentials: does not enter, does not spend version and leaves no secret in the vault', async () => {
  assert.equal(await status(run(s => config.set(s, admin, 'r7', 'decision.api_key', { value: 'invalida-propositalmente', expectedVersion: 0 }))), 422);
  assert.equal(await status(run(s => config.set(s, admin, 'r7', 'decision.api_key', { value: 'tem espaço', expectedVersion: 0 }))), 422);
  const item = (await run(s => config.list(s, admin))).items.find(i => i.key === 'decision.api_key')!;
  assert.deepEqual([item.version, item.secretConfigured], [0, false]);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.secrets WHERE secret_id LIKE 'platform.decision%'")).rows[0].n, 0);
});

test('rotation and revocation: the previous revision is revoked and the value never appears in response, history or audit', async () => {
  const a = await run(s => config.set(s, admin, 'r8', 'tess.model.api_key', { value: KEY2, expectedVersion: 0 }));
  assert.deepEqual([a.secretConfigured, a.value, a.version], [true, null, 1]);
  assert.equal(await run(s => config.secret(s, admin, 'r8b', 'tess.model.api_key')), KEY2);
  const b = await run(s => config.set(s, admin, 'r9', 'tess.model.api_key', { value: KEY3, expectedVersion: 1 }));
  assert.equal(b.version, 2);
  assert.equal(await run(s => config.secret(s, admin, 'r9b', 'tess.model.api_key')), KEY3);
  const revoked = await db.admin.query("SELECT revision, revoked_at IS NOT NULL AS revoked FROM fundacao.secrets WHERE secret_id='platform.tess.model.api_key' ORDER BY revision::int");
  assert.deepEqual(revoked.rows.map(r => r.revoked), [true, false]);
  const history = await run(s => config.history(s, admin, 'tess.model.api_key'));
  assert.deepEqual(history.items.map(i => i.action), ['rotate', 'set']);
  for (const sentinel of [KEY2, KEY3]) {
    for (const table of ['fundacao.platform_settings', 'fundacao.platform_settings_history', 'fundacao.audit']) {
      const dump = (await db.admin.query(`SELECT row_to_json(t)::text AS j FROM ${table} t`)).rows.map(r => r.j).join('\n');
      assert.ok(!dump.includes(sentinel), `${table} cannot contain the secret`);
    }
  }
  assert.ok(!JSON.stringify([a, b, history]).includes('sk-sentinela'));
  const gone = await run(s => config.revoke(s, admin, 'r10', 'tess.model.api_key', 2));
  assert.deepEqual([gone.secretConfigured, gone.version], [false, 3]);
  assert.equal(await run(s => config.secret(s, admin, 'r10b', 'tess.model.api_key')), null);
  assert.equal(await status(run(s => config.revoke(s, admin, 'r10c', 'tess.model.api_key', 3))), 409);
});

test('DAT-303: Template key only enters with address; address does not leave while key is set', async () => {
  const item = async (key: string) => (await run(s => config.list(s, admin))).items.find(i => i.key === key)!;
  // Here the address is already recorded (previous test) and the key has been revoked: the key enters.
  assert.ok((await item('tess.model.base_url')).value);
  assert.equal((await item('tess.model.api_key')).secretConfigured, false);
  const key0 = await item('tess.model.api_key');
  await run(s => config.set(s, admin, 'dat303a', 'tess.model.api_key', { value: KEY2, expectedVersion: key0.version }));
  assert.equal((await item('tess.model.api_key')).secretConfigured, true);
  // With the key configured the address does not exit (409); without the address the key does not enter (422).
  const url = await item('tess.model.base_url');
  assert.equal(await status(run(s => config.revoke(s, admin, 'dat303b', 'tess.model.base_url', url.version))), 409);
  const key = await item('tess.model.api_key');
  await run(s => config.revoke(s, admin, 'dat303c', 'tess.model.api_key', key.version));
  await run(s => config.revoke(s, admin, 'dat303d', 'tess.model.base_url', url.version));
  assert.equal((await item('tess.model.base_url')).value, null);
  const key2 = await item('tess.model.api_key');
  assert.equal(await status(run(s => config.set(s, admin, 'dat303e', 'tess.model.api_key', { value: KEY3, expectedVersion: key2.version }))), 422, 'key without address is refused');
  assert.equal((await item('tess.model.api_key')).secretConfigured, false);
  // Return the address for the following tests.
  const url2 = await item('tess.model.base_url');
  await run(s => config.set(s, admin, 'dat303f', 'tess.model.base_url', { value: 'https://modelo.exemplo.invalid/v1', expectedVersion: url2.version }));
});

test('rollback: value returns as new version; secret revoked does not return', async () => {
  await run(s => config.set(s, admin, 'r11', 'email.from', { value: 'um@exemplo.invalid', expectedVersion: 0 }));
  await run(s => config.set(s, admin, 'r12', 'email.from', { value: 'dois@exemplo.invalid', expectedVersion: 1 }));
  const back = await run(s => config.rollback(s, admin, 'r13', 'email.from', 1, 2));
  assert.deepEqual([back.value, back.version], ['um@exemplo.invalid', 3]);
  assert.equal(await status(run(s => config.rollback(s, admin, 'r14', 'email.from', 1, 2))), 409, 'old expected version');
  assert.equal(await status(run(s => config.rollback(s, admin, 'r14', 'email.from', 9, 3))), 404);
  assert.equal(await status(run(s => config.rollback(s, admin, 'r15', 'tess.model.api_key', 1, 3))), 409, 'the review 1 of the secret was revoked in rotation of the');
  assert.equal((await run(s => config.history(s, admin, 'email.from'))).items[0]!.action, 'rollback');
});

test('with .env: the value wins, it locks the field, goes to the vault, is idempotent and frees itself when leaving the .env', async () => {
  const env = { DATACUBE_PLATFORM_DECISION_BASE_URL: 'https://decisao.exemplo.invalid/api', DATACUBE_PLATFORM_DECISION_API_KEY: KEY1, DATACUBE_PLATFORM_EMAIL_SMTP_PORT: 'abc' };
  const first = await run(s => config.syncFromEnv(s, installer, 'up-1', env));
  assert.deepEqual([first.applied.sort(), first.invalid], [['decision.api_key', 'decision.base_url'], ['email.smtp_port']]);
  const view = (await run(s => config.list(s, admin))).items.filter(i => i.group === 'decision_api');
  assert.ok(view.every(i => i.origin === 'env' && i.locked && i.version === 1));
  assert.equal(await run(s => config.secret(s, admin, 'u1', 'decision.api_key')), KEY1);
  assert.equal(await status(run(s => config.set(s, admin, 'e1', 'decision.api_key', { value: KEY2, expectedVersion: 1 }))), 409, 'locked by .env');
  assert.equal(await status(run(s => config.revoke(s, admin, 'e2', 'decision.api_key', 1))), 409);
  const again = await run(s => config.syncFromEnv(s, installer, 'up-2', env));
  assert.deepEqual([again.applied, again.unchanged.sort()], [[], ['decision.api_key', 'decision.base_url']]);
  const rotated = await run(s => config.syncFromEnv(s, installer, 'up-3', { ...env, DATACUBE_PLATFORM_DECISION_API_KEY: KEY3 }));
  assert.deepEqual(rotated.applied, ['decision.api_key']);
  assert.equal(await run(s => config.secret(s, admin, 'u2', 'decision.api_key')), KEY3);
  const viaFile = await run(s => config.syncFromEnv(s, installer, 'up-4', { ...env, DATACUBE_PLATFORM_DECISION_API_KEY: undefined, DATACUBE_PLATFORM_DECISION_API_KEY_FILE: '/segredo' }, undefined, () => KEY1 + '\n'));
  assert.deepEqual(viaFile.applied, ['decision.api_key']);
  const released = await run(s => config.syncFromEnv(s, installer, 'up-5', {}));
  assert.deepEqual(released.released.sort(), ['decision.api_key', 'decision.base_url']);
  const free = (await run(s => config.list(s, admin))).items.find(i => i.key === 'decision.base_url')!;
  assert.deepEqual([free.origin, free.locked, free.value], ['admin', false, 'https://decisao.exemplo.invalid/api']);
  const edited = await run(s => config.set(s, admin, 'e3', 'decision.base_url', { value: 'https://novo.exemplo.invalid', expectedVersion: free.version }));
  assert.equal(edited.value, 'https://novo.exemplo.invalid');
  for (const sentinel of [KEY1, KEY3]) {
    const dump = (await db.admin.query('SELECT row_to_json(t)::text AS j FROM fundacao.platform_settings_history t UNION ALL SELECT row_to_json(a)::text FROM fundacao.audit a')).rows.map(r => r.j).join('\n');
    assert.ok(!dump.includes(sentinel));
  }
});

test('serving settings leave the Tess platform configuration and provider registry unchanged', async () => {
  await run(s => config.set(s, admin, 's0', 'tess.model.name', { value: 'modelo-da-tess', expectedVersion: 1 }).catch(() => undefined));
  const before = await run(s => config.tessModel(s, admin, 's2'));
  // The registration of providers and models of IA/ML screens can be emptied or changed: Tess does not change.
  await db.admin.query('DELETE FROM tess.models');
  await db.admin.query('DELETE FROM tess.providers');
  assert.deepEqual(await run(s => config.tessModel(s, admin, 's3')), before);
  // And the Tess reading never consults tess.providers or tess.models.
  const queries: string[] = [];
  await run(async s => {
    const spy = new Proxy(s, { get: (t, k) => k === 'query' ? (sql: string, p?: unknown[]) => { queries.push(String(sql)); return (t as any).query(sql, p); } : (t as any)[k] });
    await config.tessModel(spy, admin, 's4');
  });
  assert.ok(queries.length > 0 && queries.every(q => !/tess\.(providers|models)/.test(q)));
});

test('RLS: another tenant does not see the configuration', async () => {
  const other = await app.withTenant('outro-tenant', (s: any) => s.query('SELECT count(*)::int AS n FROM fundacao.platform_settings'));
  assert.equal(other.rows[0].n, 0);
});

test('clear field that is not secret: goes back to "unconfigured", enters history, 403 paperless and 409 old version', async () => {
  const key = 'help.docs_url';
  const set = await run(s => config.set(s, admin, 'c1', key, { value: 'https://docs.exemplo.invalid/ajuda', expectedVersion: 0 }));
  assert.deepEqual([set.value, set.version], ['https://docs.exemplo.invalid/ajuda', 1]);
  assert.equal(await status(run(s => config.revoke(s, workspaceAdmin, 'c2', key, 1))), 403);
  assert.equal(await status(run(s => config.revoke(s, admin, 'c3', key, 0))), 409);
  const cleared = await run(s => config.revoke(s, admin, 'c4', key, 1));
  assert.deepEqual([cleared.value, cleared.version, cleared.secretConfigured, cleared.pendingApply, cleared.pendingAction], [null, 2, false, true, 'reload']);
  assert.equal(await run(s => config.value(s, key)), null);
  assert.equal(await status(run(s => config.revoke(s, admin, 'c5', key, 2))), 409);
  const history = await run(s => config.history(s, admin, key));
  assert.deepEqual(history.items.map(i => [i.version, i.action, i.value]), [[2, 'revoke', null], [1, 'set', 'https://docs.exemplo.invalid/ajuda']]);
  const back = await run(s => config.rollback(s, admin, 'c6', key, 1, 2));
  assert.deepEqual([back.value, back.version], ['https://docs.exemplo.invalid/ajuda', 3]);
});
