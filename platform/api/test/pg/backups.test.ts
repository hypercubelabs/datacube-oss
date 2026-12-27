// GET /v1/backups/{id} and GET /v1/restore-plans/{id} by the API with real identity and policy (DAT-35): only administrator (`admin` group)
// with policy rule, track decision, tenant isolation, and the traffic gate of the restored installation (503 with Problem while closed).
// Real database, application role without BYPASSRLS. Requires DATACUBE_TEST_PG_ADMIN_URL.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isValid } from '@datacube/contracts-ts';
import type { Backup, Problem, RestorePlan } from '@datacube/contracts-ts';
import { closedGate, openGate, fileGate, writeGate } from '@datacube/backup';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS1, buildWorld, installer } from './world.ts';
import type { World } from './world.ts';
import { buildApp } from '../../src/index.ts';
import backups from '../../src/modules/backups.ts';
import { sampleManifest } from '../../../backup/test/support/sample.ts';

let w: World;
const manifest = sampleManifest();
const reportDigest = `sha256:${'c'.repeat(64)}`;
// The ledger checkpoint is GLOBAL to the installation (counts the exclusions of all tenants): no receipt can show it to a tenant administrator.
const planCheckpoint = 424242;
const planLedgerSha = 'e'.repeat(64);

const seedBackup = (tenant: string, manifestText: unknown = manifest) => w.testDb.admin.query(
  `INSERT INTO operacao.backups (tenant_id, backup_id, installation_id, state, manifest_digest, manifest, retain_until, created_at)
   VALUES ($1, $2, $3, 'verified', $4, $5::jsonb, '2026-11-21T12:00:00Z', '2026-10-22T12:00:00Z')`,
  [tenant, manifest.backupId, manifest.installation.id, `sha256:${'d'.repeat(64)}`, JSON.stringify(manifestText)],
);
const seedPlan = (tenant: string, id: string, extra: { state: string; reapplied: boolean; report: boolean; traffic: boolean; pending: unknown[] }) => w.testDb.admin.query(
  `INSERT INTO operacao.restore_plans (tenant_id, plan_id, backup_id, target_installation_id, state, deletion_ledger, reapplied_deletion_ledger, reconciliation_report, traffic_allowed, pending)
   VALUES ($1, $2, $3, 'inst-destino', $4, $9::jsonb, $5, $6::jsonb, $7, $8::jsonb)`,
  [tenant, id, manifest.backupId, extra.state, extra.reapplied, extra.report ? JSON.stringify({ id: `rr-${id}`, digest: reportDigest }) : null, extra.traffic, JSON.stringify(extra.pending), JSON.stringify({ checkpoint: planCheckpoint, sha256: planLedgerSha })],
);
const trail = async (tenant: string, decision: string) =>
  (await w.testDb.admin.query('SELECT subject_id, resource_kind, resource_id, operation FROM fundacao.audit WHERE tenant_id = $1 AND decision = $2 AND resource_kind IN ($3, $4)', [tenant, decision, 'backup', 'restore-plan'])).rows;

before(async () => {
  w = await buildWorld();
  // `root` (tenant A) and `chefe` (tenant B) are administrators; `ana` is not, even with policy rule; `sem-regra` is administrator without rule.
  await w.app.withTenant(A, async s => {
    const c = { actor: installer(A), requestId: 'seed-backups' };
    await grantMembership(s, c, { workspaceId: WS1, subjectId: 'root', subjectKind: 'human', groups: ['admin'] });
    await grantMembership(s, c, { workspaceId: WS1, subjectId: 'sem-regra', subjectKind: 'human', groups: ['admin'] });
    await publishPolicy(s, c, { policyId: 'root-backups', workspaceId: WS1, subject: { kind: 'human', id: 'root' }, resource: { kind: 'backup' }, operations: ['read'], purpose: 'backup-read' });
    await publishPolicy(s, c, { policyId: 'root-plans', workspaceId: WS1, subject: { kind: 'human', id: 'root' }, resource: { kind: 'restore-plan' }, operations: ['read'], purpose: 'backup-read' });
    // Too wide a rule for those who are not administrators: the group lock is still worth it.
    await publishPolicy(s, c, { policyId: 'ana-backups', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'backup' }, operations: ['read'], purpose: 'backup-read' });
  });
  await w.app.withTenant(B, async s => {
    const c = { actor: installer(B), requestId: 'seed-backups-b' };
    await grantMembership(s, c, { workspaceId: WS1, subjectId: 'chefe', subjectKind: 'human', groups: ['admin'] });
    await publishPolicy(s, c, { policyId: 'chefe-backups', workspaceId: WS1, subject: { kind: 'human', id: 'chefe' }, resource: { kind: 'backup' }, operations: ['read'], purpose: 'backup-read' });
    await publishPolicy(s, c, { policyId: 'chefe-plans', workspaceId: WS1, subject: { kind: 'human', id: 'chefe' }, resource: { kind: 'restore-plan' }, operations: ['read'], purpose: 'backup-read' });
  });
  await seedBackup(A);
  await seedPlan(A, 'rp-aberto', { state: 'verified', reapplied: true, report: true, traffic: true, pending: [] });
  await seedPlan(A, 'rp-fechado', { state: 'reconciling', reapplied: true, report: false, traffic: false, pending: [{ field: 'reconciliation', reason: 'required' }] });
});
after(async () => { await w.close(); });

test('the administrator with rule reads the backup of the tenant itself: Backup contract, manifest ETag, keys aside, and reading is on track', async () => {
  const response = await w.get(`/v1/backups/${manifest.backupId}`, await w.token({ sub: 'root' }));
  assert.equal(response.status, 200, response.raw);
  const backup = response.body as Backup;
  assert.ok(isValid('Backup', backup), response.raw);
  assert.deepEqual([backup.ref.tenantId, backup.ref.workspaceId, backup.ref.id, backup.state], [A, WS1, manifest.backupId, 'verified']);
  assert.equal(backup.keysStoredSeparately, true);
  assert.equal(backup.keyBackup.id, `${manifest.backupId}.keys.tar`);
  assert.equal(response.headers.etag, `"sha256:${'d'.repeat(64)}"`);
  assert.ok(backup.resources.length >= 6 && backup.resources.every(resource => resource.resource.tenantId === A));
  assert.ok(!/password|secret_key|signing/i.test(response.raw), 'receipt carries no key or secret');
  // The version of the ledger on the receipt is the hash of the file, never the global checkpoint.
  assert.equal(backup.deletionLedger.version, `sha256:${manifest.ledger.sha256}`);
  assert.ok(!/cp-\d|"checkpoint"/.test(response.raw), 'the receipt does not expose the global checkpoint of ledger');
  assert.ok((await trail(A, 'allowed')).some(row => row.subject_id === 'root' && row.resource_id === manifest.backupId));
  assert.deepEqual(w.unexpected, []);
});

test('who is not administrator receives 403 even with policy rule that allows; administrator without rule also (deny by default); both refusals stay on track', async () => {
  const ana = await w.get(`/v1/backups/${manifest.backupId}`, await w.token({ sub: 'ana' }));
  assert.equal(ana.status, 403);
  assert.equal((ana.body as Problem).code, 'forbidden');
  const semRegra = await w.get(`/v1/backups/${manifest.backupId}`, await w.token({ sub: 'sem-regra' }));
  assert.equal(semRegra.status, 403);
  const bob = await w.get(`/v1/restore-plans/rp-aberto`, await w.token({ sub: 'bob' }));
  assert.equal(bob.status, 403);
  const denied = await trail(A, 'denied');
  for (const subject of ['ana', 'sem-regra', 'bob']) assert.ok(denied.some(row => row.subject_id === subject), `${subject} without refusal record`);
  assert.ok(!ana.raw.includes(manifest.backupId), 'the refusal does not reveal the appeal');
});

test('another tenant and nonexistent are the same 404; each tenant reads only what is his', async () => {
  const chefe = await w.token({ sub: 'chefe', tenant: B });
  const other = await w.get(`/v1/backups/${manifest.backupId}`, chefe);
  const missing = await w.get('/v1/backups/bk-nao-existe', chefe);
  assert.equal(other.status, 404);
  assert.equal(missing.status, 404);
  const shape = (response: typeof other) => ({ ...(response.body as Problem), requestId: '' });
  assert.deepEqual(shape(other), shape(missing), 'without oracle of existence');
  await seedBackup(B);
  assert.equal((await w.get(`/v1/backups/${manifest.backupId}`, chefe)).status, 200);
  assert.equal(((await w.get(`/v1/backups/${manifest.backupId}`, chefe)).body as Backup).ref.tenantId, B);
});

test('restoration plan: open only when checked with reapplied ledger and report; closed shows closed traffic', async () => {
  const root = await w.token({ sub: 'root' });
  const open = await w.get('/v1/restore-plans/rp-aberto', root);
  assert.equal(open.status, 200, open.raw);
  const plan = open.body as RestorePlan;
  assert.ok(isValid('RestorePlan', plan));
  assert.deepEqual([plan.state, plan.reappliedDeletionLedger, plan.trafficAllowed, plan.reconciliationReport?.kind], ['verified', true, true, 'reconciliation-report']);
  assert.match(String(open.headers.etag), /^"sha256:[a-f0-9]{64}"$/);
  assert.equal(plan.deletionLedger.version, `sha256:${planLedgerSha}`);
  assert.ok(!open.raw.includes(String(planCheckpoint)) && !/cp-\d/.test(open.raw), 'the plan does not expose the global checkpoint of ledger');
  const closed = (await w.get('/v1/restore-plans/rp-fechado', root)).body as RestorePlan;
  assert.deepEqual([closed.state, closed.trafficAllowed, closed.reconciliationReport], ['reconciling', false, null]);
  assert.equal((await w.get('/v1/restore-plans/rp-nao-existe', root)).status, 404);
  // Another tenant doesn't see the plan.
  assert.equal((await w.get('/v1/restore-plans/rp-aberto', await w.token({ sub: 'chefe', tenant: B }))).status, 404);
});

test('no token 401, invalid token 401, non-standard identifier 400, and unsecured configured 503', async () => {
  assert.equal((await w.get(`/v1/backups/${manifest.backupId}`)).status, 401);
  assert.equal((await w.get(`/v1/restore-plans/rp-aberto`, 'isto.nao.e-um-jwt')).status, 401);
  assert.equal((await w.get("/v1/backups/1'; DROP TABLE operacao.backups;--", await w.token({ sub: 'root' }))).status, 400);
  const closed = buildApp({ context: { readiness: [], db: w.app }, modules: [backups] });
  assert.equal((await closed.inject({ url: `/v1/backups/${manifest.backupId}`, headers: { authorization: `Bearer ${await w.token({ sub: 'root' })}` } })).statusCode, 503);
  assert.equal((await closed.inject('/v1/restore-plans/rp-aberto')).statusCode, 503);
});

test('the application does not write in these tables or API: there is no route that creates backup or plan', async () => {
  const root = await w.token({ sub: 'root' });
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH'] as const) {
    const response = await w.fastify.inject({ method, url: `/v1/backups/${manifest.backupId}`, headers: { authorization: `Bearer ${root}`, 'content-type': 'application/json' }, payload: '{}' });
    assert.equal(response.statusCode, 404, method);
  }
  assert.equal((await w.fastify.inject({ method: 'POST', url: '/v1/backups', headers: { authorization: `Bearer ${root}`, 'content-type': 'application/json' }, payload: '{}' })).statusCode, 404);
});

test('traffic gate: closed, everything (less /healthz) responds 503 with Problem and the reasons; open, API returns to normal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dc-api-gate-'));
  try {
    const path = join(dir, 'gate.json');
    const pending = [
      { field: 'deletionLedger', reason: 'required' as const, message: 'texto só do operador' },
      { field: 'reconciliation', reason: 'required' as const, message: 'idem' },
    ];
    writeGate(path, closedGate(pending, { planId: 'rp-1' }));
    const gated = buildApp({
      context: { readiness: [], db: w.app, gate: fileGate(path, { ttlMs: 0 }) },
      modules: [backups, { name: 'health', register: app => { app.get('/healthz', async () => ({ status: 'ok' })); app.get('/readyz', async () => ({ status: 'ready' })); } }],
    });
    // /healthz responds; the other routes, including those that do not exist and those with valid credentials, are closed.
    assert.equal((await gated.inject('/healthz')).statusCode, 200);
    const token = await w.token({ sub: 'root' });
    for (const url of ['/readyz', `/v1/backups/${manifest.backupId}`, '/v1/restore-plans/rp-aberto', '/v1/search', '/qualquer-coisa']) {
      const response = await gated.inject({ url, headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.statusCode, 503, url);
      assert.ok(String(response.headers['content-type']).startsWith('application/problem+json'));
      const problem = JSON.parse(response.body) as Problem;
      assert.ok(isValid('Problem', problem));
      assert.equal(problem.code, 'dependency_unavailable');
      assert.equal(problem.retryable, true);
      assert.deepEqual(problem.details, [{ field: 'deletionLedger', reason: 'required' }, { field: 'reconciliation', reason: 'required' }]);
      assert.ok(!response.body.includes('texto só do operador'), 'operator message does not exit');
    }
    // Open the gate, the same API responds normally (here without security: 503 of the module, but without gate reasons).
    writeGate(path, openGate({ planId: 'rp-1' }));
    assert.equal((await gated.inject('/readyz')).statusCode, 200);
    const afterOpen = await gated.inject({ url: `/v1/backups/${manifest.backupId}`, headers: { authorization: `Bearer ${token}` } });
    assert.equal((JSON.parse(afterOpen.body) as Problem).details.length, 0);
    // Deleted file = closed again (closed failure).
    rmSync(path);
    const gone = await gated.inject('/readyz');
    assert.equal(gone.statusCode, 503);
    assert.deepEqual((JSON.parse(gone.body) as Problem).details, [{ field: 'gate', reason: 'required' }]);
    await gated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
