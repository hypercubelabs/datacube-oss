// Reading by Tess, Decision API and e-mail (DAT-179 T7): .env process > record > today's standard; reload relay, restore only with restart; Serving registration does not enter.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { createSecrets, keyEntryOf, platformVault } from '@datacube/secrets';
import { createPlatformConfig, createPlatformReader, platformModelResolver } from '../../src/index.ts';

const T = 'installation';
const KEY = 'sk-sentinela-leitor-1a2b3c4d5e6f';
const installer = { tenantId: T, workspaceId: 'default', subjectId: 'installation-cli', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() } as Principal;
const person = { ...installer, subjectId: 'ana', subjectKind: 'human', workspaceId: 'ws' } as Principal;
let db: TestDb; let app: Database;
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
const config = createPlatformConfig({ vault: platformVault(secrets) });
const run = <R>(fn: (s: any) => Promise<R>) => app.withTenant(T, fn);
before(async () => { db = await createTestDb(); app = db.openApp(8); });
after(async () => db.drop());

test('with nothing set: the reader returns default and the solver returns null (valuate today\'s behavior)', async () => {
  const reader = createPlatformReader({ config, env: {} });
  const m = await run(s => reader.tessModel(s));
  assert.deepEqual([m.baseUrl.source, m.model.source, m.key.source], ['default', 'default', 'default']);
  assert.equal(await run(s => platformModelResolver(reader, config, run)(s, person, 'r0', 'tess')), null);
});

test('record is valid when there is no .env; .env of the process wins the record; reload relay (short cache) and the key is opened only from the vault', async () => {
  await run(s => config.set(s, installer, 'r1', 'tess.model.name', { value: 'modelo-registro', expectedVersion: 0 }));
  await run(s => config.set(s, installer, 'r1', 'tess.model.base_url', { value: 'https://llm.exemplo.com/v1', expectedVersion: 0 }));
  await run(s => config.set(s, installer, 'r1', 'tess.model.api_key', { value: KEY, expectedVersion: 0 }));
  let clock = 1000;
  const reader = createPlatformReader({ config, env: {}, now: () => clock, ttlMs: 2000 });
  const first = await run(s => reader.tessModel(s));
  assert.deepEqual([first.model.value, first.model.source, first.key.source], ['modelo-registro', 'registry', 'registry']);
  assert.equal(await run(s => reader.openSecret(s, person, 'r2', first.key)), KEY);
  // Change in the record: within the short cache still the old one; past the deadline, the new one (reload without restart).
  const cur = (await run(s => config.list(s, installer))).items.find(i => i.key === 'tess.model.name')!;
  await run(s => config.set(s, installer, 'r3', 'tess.model.name', { value: 'modelo-novo', expectedVersion: cur.version }));
  assert.equal((await run(s => reader.tessModel(s))).model.value, 'modelo-registro');
  clock += 2500;
  assert.equal((await run(s => reader.tessModel(s))).model.value, 'modelo-novo');
  // The process .env wins the record (value and key) and the .env key does not pass through the vault.
  const envReader = createPlatformReader({ config, env: { DATACUBE_PLATFORM_TESS_MODEL_NAME: 'modelo-env', DATACUBE_PLATFORM_TESS_MODEL_API_KEY: 'sk-do-env-0123456789' } });
  const e = await run(s => envReader.tessModel(s));
  assert.deepEqual([e.model.value, e.model.source, e.key.source], ['modelo-env', 'env', 'env']);
  assert.equal(await run(s => envReader.openSecret(s, person, 'r4', e.key)), 'sk-do-env-0123456789');
  // The router solver opens the key to the log through the vault once a call.
  const over = await run(async s => { const o = await platformModelResolver(reader, config, run)(s, person, 'r5', 'tess'); return { o, text: o?.secret ? await o.open(o.secret) : null, live: o?.secret ? await o.live(o.secret) : null }; });
  assert.deepEqual([over.o?.model, over.text, over.live], ['modelo-novo', KEY, true]);
  // Repealed key: the solver does not deliver it.
  const item = (await run(s => config.list(s, installer))).items.find(i => i.key === 'tess.model.api_key')!;
  await run(s => config.revoke(s, installer, 'r6', 'tess.model.api_key', item.version));
  const after = await run(async s => { const o = await platformModelResolver(createPlatformReader({ config, env: {} }), config, run)(s, person, 'r7', 'tess'); return o?.secret ?? null; });
  assert.equal(after, null);
});

test('restart: e-mail is frozen in the value seen in the process start; only a new process sees the change', async () => {
  await run(s => config.set(s, installer, 'r8', 'email.smtp_host', { value: 'smtp-1.exemplo.invalid', expectedVersion: 0 }));
  const proc1 = createPlatformReader({ config, env: {}, ttlMs: 0 });
  assert.equal((await run(s => proc1.email(s))).host.value, 'smtp-1.exemplo.invalid');
  const cur = (await run(s => config.list(s, installer))).items.find(i => i.key === 'email.smtp_host')!;
  assert.equal(cur.pendingApply, false);
  await run(s => config.set(s, installer, 'r9', 'email.smtp_host', { value: 'smtp-2.exemplo.invalid', expectedVersion: cur.version }));
  assert.equal((await run(s => config.list(s, installer))).items.find(i => i.key === 'email.smtp_host')!.pendingAction, 'restart');
  assert.equal((await run(s => proc1.email(s))).host.value, 'smtp-1.exemplo.invalid', 'same process: continues the value of departure');
  const proc2 = createPlatformReader({ config, env: {} });
  assert.equal((await run(s => proc2.email(s))).host.value, 'smtp-2.exemplo.invalid', 'restart: the new value');
  assert.equal((await run(s => config.list(s, installer))).items.find(i => i.key === 'email.smtp_host')!.pendingApply, false);
});

test('Serving does not change Tess: emptying tess.providers/tess.models does not change what the reader returns, and it never consults these tables', async () => {
  const reader = createPlatformReader({ config, env: {}, ttlMs: 0 });
  const before = await run(s => reader.tessModel(s));
  await db.admin.query('DELETE FROM tess.models'); await db.admin.query('DELETE FROM tess.providers');
  assert.deepEqual((await run(s => reader.tessModel(s))).model, before.model);
  const queries: string[] = [];
  await run(async s => { const spy = new Proxy(s, { get: (t, k) => k === 'query' ? (sql: string, p?: unknown[]) => { queries.push(String(sql)); return (t as any).query(sql, p); } : (t as any)[k] }); await reader.tessModel(spy); await reader.email(spy); await reader.decision(spy); });
  assert.ok(queries.length > 0 && queries.every(q => !/tess\.(providers|models)/.test(q)));
});
