// Installation administrator role (DAT-179 T7): is born from the first administrator (trace proof), is distinct from the workspace admin and the `admin` group,
// the old installation backfill only promotes with single proof and never by fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../../db/test/pg/helpers.ts';
import { grantMembership } from '@datacube/identity';
import type { VerifiedToken } from '@datacube/identity';
import { randomBytes } from 'node:crypto';
import { bootstrap } from '../../src/bootstrap.ts';
import { provisionFirstAdmin } from '../../src/first-admin.ts';
import { backfillInstallationAdmin } from '../../src/installation-admin.ts';

const verified = (subject: string): VerifiedToken => ({ subject, tenantId: null, workspaceId: null, actor: null, scopes: [], jti: null, sid: null, issuedAt: Math.floor(Date.now() / 1000), authenticatedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 3600, fingerprint: 'f'.repeat(64) } as unknown as VerifiedToken);
const roles = async (world: any) => (await world.admin.query("SELECT subject_id, origin, revoked_at FROM fundacao.installation_admins WHERE tenant_id = 'installation' ORDER BY subject_id")).rows;

test('the first administrator receives the role of the installation; another workspace admin does not', async () => {
  const world = await createTestDb(); const app = world.openApp();
  try {
    await app.withTenant('installation', s => provisionFirstAdmin(s, verified('morgan')));
    const actor = { tenantId: 'installation', workspaceId: 'default', subjectId: 'morgan', subjectKind: 'human' as const, groups: ['admin'], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() };
    await app.withTenant('installation', s => grantMembership(s, { actor, requestId: 'r-outro' }, { workspaceId: 'default', subjectId: 'bruno', subjectKind: 'human', groups: ['admin'] }));
    assert.deepEqual((await roles(world)).map((r: any) => [r.subject_id, r.origin, r.revoked_at]), [['morgan', 'bootstrap', null]]);
    assert.equal(await app.withTenant('installation', s => backfillInstallationAdmin(s)), 'exists');
  } finally { await world.drop(); }
});

test('old installation: the backfill promotes only those who track proves (only and active); without proof or ambiguous, no one', async () => {
  const world = await createTestDb(); const app = world.openApp();
  try {
    await app.withTenant('installation', s => provisionFirstAdmin(s, verified('morgan')));
    await world.admin.query("DELETE FROM fundacao.installation_admins");
    assert.equal(await app.withTenant('installation', s => backfillInstallationAdmin(s)), 'granted');
    assert.deepEqual((await roles(world)).map((r: any) => r.subject_id), ['morgan']);
    // Idempotente.
    assert.equal(await app.withTenant('installation', s => backfillInstallationAdmin(s)), 'exists');
    // Repealed: not reactive alone.
    await world.admin.query("UPDATE fundacao.installation_admins SET revoked_at = now()");
    assert.equal(await app.withTenant('installation', s => backfillInstallationAdmin(s)), 'exists');
    // No evidence on the trail: no one is promoted by the `admin` group.
    await world.admin.query("DELETE FROM fundacao.installation_admins");
    await world.admin.query("UPDATE fundacao.audit SET request_id = 'outro' WHERE request_id = 'installation-first-admin'");
    assert.equal(await app.withTenant('installation', s => backfillInstallationAdmin(s)), 'no_proof');
    assert.deepEqual(await roles(world), []);
  } finally { await world.drop(); }
});

test('bootstrap (up and dev update) grants the role to the old installation by track; without proof it grants no one', async () => {
  const world = await createTestDb(); const app = world.openApp();
  const password = randomBytes(24).toString('hex');
  try {
    await app.withTenant('installation', s => provisionFirstAdmin(s, verified('morgan')));
    // Installation that existed before role: empty table.
    await world.admin.query('DELETE FROM fundacao.installation_admins');
    assert.equal((await bootstrap(world.adminUrl, password)).installationAdmin, 'granted');
    assert.deepEqual((await roles(world)).map((r: any) => [r.subject_id, r.origin, r.revoked_at]), [['morgan', 'bootstrap', null]]);
    assert.equal((await bootstrap(world.adminUrl, password)).installationAdmin, 'exists');
    // No evidence on the trail: no one gets the role.
    await world.admin.query('DELETE FROM fundacao.installation_admins');
    await world.admin.query("UPDATE fundacao.audit SET request_id = 'outro' WHERE request_id = 'installation-first-admin'");
    assert.equal((await bootstrap(world.adminUrl, password)).installationAdmin, 'no_proof');
    assert.deepEqual(await roles(world), []);
  } finally { await world.drop(); }
});
