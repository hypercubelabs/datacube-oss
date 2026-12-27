import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { VerifiedToken } from '@datacube/identity';
import { createTestDb } from '../../../db/test/pg/helpers.ts';
import { provisionFirstAdmin, adminKinds } from '../../src/first-admin.ts';
import { usersTessGrants } from '../../src/users-tess.ts';
import { workspaceCatalogDefaults } from '@datacube/catalog';
import { createDatabase } from '@datacube/db';
import { publishPolicy } from '@datacube/policy';
import { bootstrap } from '../../src/bootstrap.ts';

const verified = (subject: string): VerifiedToken => ({ subject, tenantId: null, workspaceId: null, actor: null, scopes: [], jti: null, sid: null, issuedAt: Math.floor(Date.now() / 1000), authenticatedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 600, fingerprint: 'a'.repeat(64) });

test('first admin: atomic association/grants, competition chooses a human and new association is refused', async () => {
  const world = await createTestDb();
  const app = world.openApp();
  try {
    // Failure after the grants needs to undo membership, police and audit together.
    await assert.rejects(app.withTenant('installation', async session => {
      await provisionFirstAdmin(session, verified('rollback-operator'));
      throw new Error('rollback intencional');
    }), /rollback intencional/);
    for (const table of ['memberships', 'policies', 'audit']) {
      assert.equal(Number((await world.admin.query(`SELECT count(*) AS n FROM fundacao.${table} WHERE tenant_id = 'installation'`)).rows[0].n), 0, table);
    }
    const candidates = ['operator-a', 'operator-b'];
    const results = await Promise.allSettled(candidates.map(subject => app.withTenant('installation', session => provisionFirstAdmin(session, verified(subject)))));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter(r => r.status === 'rejected').length, 1);
    const { rows: members } = await world.admin.query("SELECT subject_id, groups FROM fundacao.memberships WHERE tenant_id = 'installation' AND subject_kind = 'human'");
    assert.equal(members.length, 1);
    assert.deepEqual(members[0].groups, ['admin','users']);
    const { rows: policies } = await world.admin.query("SELECT resource_kind, operations, allowed_columns FROM fundacao.policies WHERE tenant_id = 'installation'");
    assert.equal(policies.length, adminKinds.length + usersTessGrants.length);
    for (const kind of ['query', 'connector', 'ingestion']) assert.ok(policies.some(p => p.resource_kind === kind));
    assert.ok(policies.find(p => p.resource_kind === 'runtime').operations.includes('read'));
    assert.ok(policies.find(p => p.resource_kind === 'pipeline').operations.includes('publish'));
    assert.ok(policies.every(p => p.allowed_columns.length === 0));
    await assert.rejects(app.withTenant('installation', session => provisionFirstAdmin(session, verified('another-operator'))));
    await assert.rejects(app.withTenant('installation', session => provisionFirstAdmin(session, { ...verified('delegated'), actor: 'service' })));
    assert.equal(Number((await world.admin.query("SELECT count(*) AS n FROM fundacao.memberships WHERE tenant_id = 'installation' AND subject_kind = 'human'")).rows[0].n), 1);
  } finally { await world.drop(); }
});

test('bootstrap enables scanner with own password without superuser or BYPASSRLS', async () => {
  const world = await createTestDb({ migrate: false });
  const systemPassword = randomBytes(24).toString('hex');
  try {
    await bootstrap(world.adminUrl, randomBytes(24).toString('hex'), { systemPassword });
    const url = new URL(world.adminUrl); url.username = 'datacube_system'; url.password = systemPassword;
    const scanner = new pg.Client({ connectionString: url.toString() });
    await scanner.connect();
    try {
      const { rows } = await scanner.query('SELECT current_user AS name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
      assert.deepEqual(rows[0], { name: 'datacube_system', rolsuper: false, rolbypassrls: false });
      await assert.rejects(scanner.query('SELECT * FROM fundacao.secrets'), /permission denied|permissão/i);
    } finally { await scanner.end(); }
  } finally { await world.drop(); }
});

test('new admin receives ingest on connector; old installation wins ingest on bootstrap, with audit and idempotence', async () => {
  const world = await createTestDb();
  const password = randomBytes(24).toString('hex');
  const count = async (sql: string) => Number((await world.admin.query(sql)).rows[0].n);
  try {
    // No admin: nothing to do but the standard concessions of the `workspace` catalog to the users group (they are born with the catalog).
    assert.deepEqual((await bootstrap(world.adminUrl, password)).adminPoliciesUpdated, []);
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.policies WHERE tenant_id = 'installation'"), workspaceCatalogDefaults.length);
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.policies WHERE tenant_id = 'installation' AND NOT (subject_kind = 'group' AND subject_id = 'users' AND 'read' <> ALL(operations))"), 0);
    const app = createDatabase({ connectionString: world.adminUrl, max: 1 });
    await app.withTenant('installation', session => provisionFirstAdmin(session, verified('operator-new')));
    const ops = async (kind: string) => (await world.admin.query("SELECT operations FROM fundacao.effective_policies WHERE tenant_id = 'installation' AND resource_kind = $1", [kind])).rows[0].operations as string[];
    assert.ok((await ops('connector')).includes('ingest'));
    assert.ok(!(await ops('ingestion')).includes('ingest'));
    // Complete: bootstrap does not publish new version.
    assert.deepEqual((await bootstrap(world.adminUrl, password)).adminPoliciesUpdated, []);
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.policies WHERE tenant_id = 'installation'"), adminKinds.length + usersTessGrants.length + workspaceCatalogDefaults.length);
    // Old installation: connector without ingest (version 2 with the 8 old operations).
    await createDatabase({ connectionString: world.adminUrl, max: 1 }).withTenant('installation', session => publishPolicy(session, { actor: { tenantId: 'installation', workspaceId: 'default', subjectId: 'old', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() }, requestId: 'old' }, { policyId: 'installation-admin-connector', workspaceId: 'default', subject: { kind: 'group', id: 'admin' }, resource: { kind: 'connector' }, operations: ['create', 'read', 'write', 'delete', 'execute', 'cancel', 'invoke', 'publish'] }));
    assert.ok(!(await ops('connector')).includes('ingest'));
    const audits = await count("SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = 'installation' AND operation = 'policy.publish'");
    assert.deepEqual((await bootstrap(world.adminUrl, password)).adminPoliciesUpdated, ['installation-admin-connector']);
    assert.ok((await ops('connector')).includes('ingest'));
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = 'installation' AND operation = 'policy.publish'"), audits + 1);
    assert.equal(await count("SELECT max(policy_version) AS n FROM fundacao.policies WHERE policy_id = 'installation-admin-connector'"), 3);
    assert.deepEqual((await bootstrap(world.adminUrl, password)).adminPoliciesUpdated, []);
    assert.equal(await count("SELECT max(policy_version) AS n FROM fundacao.policies WHERE policy_id = 'installation-admin-connector'"), 3);
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.policies WHERE tenant_id = 'installation' AND cardinality(allowed_columns) > 0"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.memberships WHERE tenant_id = 'installation'"), 1);
  } finally { await world.drop(); }
});

test('new admin receives replace_snapshot in the dataset; old installation wins in bootstrap, with audit and idempotence (DAT-58)', async () => {
  const world = await createTestDb();
  const password = randomBytes(24).toString('hex');
  const count = async (sql: string) => Number((await world.admin.query(sql)).rows[0].n);
  try {
    const app = createDatabase({ connectionString: world.adminUrl, max: 1 });
    await app.withTenant('installation', session => provisionFirstAdmin(session, verified('operator-replace')));
    const ops = async (kind: string) => (await world.admin.query("SELECT operations FROM fundacao.effective_policies WHERE tenant_id = 'installation' AND resource_kind = $1", [kind])).rows[0].operations as string[];
    assert.ok((await ops('dataset')).includes('replace_snapshot'));
    assert.ok(!(await ops('connector')).includes('replace_snapshot'));
    // Old installation: dataset rule without replace_snapshot (the 8 old operations).
    const actor = { tenantId: 'installation', workspaceId: 'default', subjectId: 'old', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() };
    await createDatabase({ connectionString: world.adminUrl, max: 1 }).withTenant('installation', session => publishPolicy(session, { actor, requestId: 'old' }, { policyId: 'installation-admin-dataset', workspaceId: 'default', subject: { kind: 'group', id: 'admin' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete', 'execute', 'cancel', 'invoke', 'publish'] }));
    assert.ok(!(await ops('dataset')).includes('replace_snapshot'));
    const audits = await count("SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = 'installation' AND operation = 'policy.publish'");
    assert.deepEqual((await bootstrap(world.adminUrl, password)).adminPoliciesUpdated, ['installation-admin-dataset']);
    assert.ok((await ops('dataset')).includes('replace_snapshot'));
    // The first bootstrap also creates the `workspace` catalog and publishes its standard concessions once.
    const published = 1 + workspaceCatalogDefaults.length;
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = 'installation' AND operation = 'policy.publish'"), audits + published);
    assert.deepEqual((await bootstrap(world.adminUrl, password)).adminPoliciesUpdated, []);
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = 'installation' AND operation = 'policy.publish'"), audits + published);
  } finally { await world.drop(); }
});

test('new admin receives app, object-type and propose/approve in action; old installation wins in bootstrap without touching the rest, audited and idempotent', async () => {
  const world = await createTestDb();
  const password = randomBytes(24).toString('hex');
  const count = async (sql: string) => Number((await world.admin.query(sql)).rows[0].n);
  try {
    const app = createDatabase({ connectionString: world.adminUrl, max: 1 });
    await app.withTenant('installation', session => provisionFirstAdmin(session, verified('operator-modules')));
    const ops = async (kind: string) => ((await world.admin.query("SELECT operations FROM fundacao.effective_policies WHERE tenant_id = 'installation' AND resource_kind = $1", [kind])).rows[0]?.operations ?? []) as string[];
    for (const op of ['create', 'read', 'write', 'publish', 'delete']) assert.ok((await ops('app')).includes(op), 'app ' + op);
    for (const op of ['create', 'write']) assert.ok((await ops('object-type')).includes(op), 'object-type ' + op);
    for (const op of ['create', 'read', 'propose', 'approve', 'invoke']) assert.ok((await ops('action')).includes(op), 'action ' + op);
    assert.ok(!(await ops('dataset')).includes('propose'));
    // Old installation: without app and object-type types (rules removed by no revoked version: simply never existed) and action with only 8 base operations.
    await world.admin.query("DELETE FROM fundacao.policies WHERE tenant_id = 'installation' AND policy_id IN ('installation-admin-app', 'installation-admin-object-type')");
    const actor = { tenantId: 'installation', workspaceId: 'default', subjectId: 'old', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() };
    await createDatabase({ connectionString: world.adminUrl, max: 1 }).withTenant('installation', session => publishPolicy(session, { actor, requestId: 'old' }, { policyId: 'installation-admin-action', workspaceId: 'default', subject: { kind: 'group', id: 'admin' }, resource: { kind: 'action' }, operations: ['create', 'read', 'write', 'delete', 'execute', 'cancel', 'invoke', 'publish'] }));
    assert.deepEqual([(await ops('app')).length, (await ops('object-type')).length, (await ops('action')).includes('approve')], [0, 0, false]);
    const audits = await count("SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = 'installation' AND operation = 'policy.publish'");
    assert.deepEqual([...(await bootstrap(world.adminUrl, password)).adminPoliciesUpdated].sort(), ['installation-admin-action', 'installation-admin-app', 'installation-admin-object-type']);
    assert.ok((await ops('app')).includes('publish') && (await ops('object-type')).includes('write') && (await ops('action')).includes('propose') && (await ops('action')).includes('approve'));
    // The first bootstrap also creates the `workspace` catalog and publishes its standard concessions once.
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = 'installation' AND operation = 'policy.publish'"), audits + 3 + workspaceCatalogDefaults.length);
    assert.deepEqual((await bootstrap(world.adminUrl, password)).adminPoliciesUpdated, []);
    assert.equal(await count("SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = 'installation' AND operation = 'policy.publish'"), audits + 3 + workspaceCatalogDefaults.length);
  } finally { await world.drop(); }
});

// DAT-55: admin needed criar/invocar to Tess; no assistant-response grant, agent, conversation and model-invocation POST /v1/tess/sql/generate answered 404 (hidden refuse).
test('admin receives Tess grants on first access and old installation wins them on upgrade without reopening', async () => {
  const { decideAndAudit } = await import('@datacube/policy');
  const { upgradeAdminPolicies } = await import('../../src/admin-policies.ts');
  const world = await createTestDb();
  const app = world.openApp();
  const versionKey = new Uint8Array(32).fill(7);
  const kinds = ['assistant-response', 'agent', 'conversation', 'model-invocation', 'agent-invocation'];
  const identity = { principal: { tenantId: 'installation', workspaceId: 'default', subjectId: 'operator', subjectKind: 'human' as const, groups: ['admin', 'users'], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
  const allowed = (session: any, kind: string, operation: string) => decideAndAudit(session, identity, { resource: { tenantId: 'installation', workspaceId: 'default', kind, id: 'x1', version: 'r1' }, operation, purpose: 'interactive' }, { requestId: 'tess-admin' }, { versionKey }).then(r => r.decision.allow);
  try {
    await app.withTenant('installation', session => provisionFirstAdmin(session, verified('operator')));
    await app.withTenant('installation', async session => {
      for (const kind of kinds) for (const operation of ['create', 'read', 'invoke']) assert.equal(await allowed(session, kind, operation), true, `${kind}:${operation}`);
    });
    // Installation created before correction: without new rules, one of them revoked.
    await world.admin.query("DELETE FROM fundacao.policies WHERE tenant_id='installation' AND policy_id = ANY($1::text[])", [kinds.map(kind => `installation-admin-${kind}`)]);
    await app.withTenant('installation', async session => {
      assert.equal(await allowed(session, 'assistant-response', 'create'), false);
      const updated = await upgradeAdminPolicies(session);
      assert.deepEqual(kinds.filter(kind => !updated.includes(`installation-admin-${kind}`)), []);
      assert.equal(await allowed(session, 'assistant-response', 'create'), true);
      assert.deepEqual(await upgradeAdminPolicies(session), []);
    });
  } finally { await world.drop(); }
});
