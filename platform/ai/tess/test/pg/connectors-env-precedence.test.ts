// DAT-179 T7: The OAuth app of a provider defined in .env wins what the admin registers on the connectors screen (T4.5b/c): the screen shows the locked value and
// source, the editing by admin is refused (409) and without .env, the field is editable again. Simulated Provider; no real app.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import type { WithScope } from '@datacube/ai-router';
import { connectionVault, createSecrets, keyEntryOf, platformVault } from '@datacube/secrets';
import { createPlatformConfig } from '../../../../settings/src/index.ts';
import { A, buildWorld, identityOf } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';
import { providerIds, providers } from '../../src/connectors.ts';
import { applyApp, createConnectorRuntime, listSettings, putApp } from '../../src/work-connections.ts';

let w: QueriesWorld;
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
const rt = createConnectorRuntime({ policy: {} as never, vault: connectionVault(secrets) });
const config = createPlatformConfig({ vault: platformVault(secrets) });
const admin = () => identityOf(A, 'ana', { groups: ['admin'] });
const installer = { tenantId: A, workspaceId: 'ws-1', subjectId: 'installation-cli', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() } as Principal;
const auth = (who = admin()): WithScope => fn => w.app.withTenant(A, session => fn({ session, identity: who }));
const tx = <T>(fn: (s: Parameters<Parameters<WithScope>[0]>[0]) => Promise<T>) => auth()(fn);
const body = (suffix: string) => ({ clientId: 'cliente-' + suffix + '.exemplo.invalid', clientSecret: 'segredo-sentinela-' + suffix, redirectUri: 'http://127.0.0.1:8470/v1/work-connections/slack/callback' });
const slackEnv = (suffix: string) => ({ DATACUBE_PLATFORM_CONNECTOR_SLACK_CLIENT_ID: body(suffix).clientId, DATACUBE_PLATFORM_CONNECTOR_SLACK_CLIENT_SECRET: body(suffix).clientSecret, DATACUBE_PLATFORM_CONNECTOR_SLACK_REDIRECT_URI: body(suffix).redirectUri });
const sync = (env: Record<string, string | undefined>) => w.app.withTenant(A, s => config.syncFromEnv(s, installer, 'up', env, async (app, input) => {
  const provider = providerIds.find(id => providers[id].app === app)!;
  await applyApp(s, { principal: installer } as never, provider, input, 'up', rt);
}));
const settingOf = async (provider: string) => (await tx(({ session, identity }) => listSettings(session, identity.principal.workspaceId))).items.find(i => i.connectorId === provider)!;
const refused = (promise: Promise<unknown>) => assert.rejects(promise, (e: unknown) => e instanceof Refusal && e.status === 409);

before(async () => { w = await buildWorld(); });
after(async () => { await w.close(); });

test('.env gift: the app goes to the connector, the screen shows locked and the source, and the admin does not edit', async () => {
  // Previous registration made by admin on screen.
  await tx(({ session, identity }) => putApp(session, identity, 'slack', body('admin'), 'r1', rt));
  assert.equal((await settingOf('slack')).clientId, body('admin').clientId);
  const report = await sync(slackEnv('env'));
  assert.equal(report.applied.length, 3);
  const slack = await settingOf('slack');
  assert.deepEqual([slack.appLocked, slack.appLockOrigin, slack.clientId, slack.appConfigured], [true, 'env', body('env').clientId, true]);
  assert.ok(slack.appLockSince);
  await refused(tx(({ session, identity }) => putApp(session, identity, 'slack', body('admin2'), 'r2', rt)));
  assert.equal((await settingOf('slack')).clientId, body('env').clientId, 'the value of .env continues');
  // Another provider without .env is editable and unlocked.
  const github = await settingOf('github');
  assert.equal(github.appLocked, false);
  await tx(({ session, identity }) => putApp(session, identity, 'github', { ...body('gh'), redirectUri: 'http://127.0.0.1:8470/v1/work-connections/github/callback' }, 'r3', rt));
  assert.equal((await settingOf('github')).clientId, body('gh').clientId);
  // The secret to the app only exists in the vault.
  const dump = (await w.runs.testDb.admin.query('SELECT row_to_json(t)::text AS j FROM tess.work_connector_settings t UNION ALL SELECT row_to_json(a)::text FROM fundacao.audit a UNION ALL SELECT row_to_json(h)::text FROM fundacao.platform_settings_history h')).rows.map(r => r.j).join('\n');
  assert.ok(!dump.includes('segredo-sentinela'));
});

test('.env missing: field is released, keeps last value and is editable again by admin', async () => {
  const released = await sync({});
  assert.equal(released.released.length, 3);
  const slack = await settingOf('slack');
  assert.deepEqual([slack.appLocked, slack.clientId], [false, body('env').clientId]);
  await tx(({ session, identity }) => putApp(session, identity, 'slack', body('admin3'), 'r4', rt));
  assert.equal((await settingOf('slack')).clientId, body('admin3').clientId);
});
