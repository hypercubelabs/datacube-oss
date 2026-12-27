// Cancellation, policy readings and work discovery among tenants (system role).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid, Refusal } from '@datacube/contracts-ts';
import type { CancelRequest, Run } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS, buildWorld, identityOf, must, refused, worker } from './world.ts';
import type { World } from './world.ts';
import { adminContext } from '../../src/testing.ts';
import { createWorkScanner } from '../../src/index.ts';
import type { Claim } from '../../src/index.ts';

let w: World;
before(async () => { w = await buildWorld({ budget: { timeoutSeconds: 60 } }); });
after(async () => { await w.close(); });

const ana = identityOf(A, 'ana');
const cancel = (run: Run, key: string, patch: Partial<CancelRequest> & { ifMatch?: number } = {}, who = ana) =>
  w.app.withTenant(A, s => w.runs.cancel(s, who, run.ref.id, { reason: 'user', expectedRevision: run.revision, ...patch }, { key, ifMatch: patch.ifMatch ?? run.revision, requestId: `req-${key}` }));
const heartbeat = (claim: Claim) => w.app.withTenant(A, s => w.runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
const finish = (claim: Claim, outcome: 'user_error' | 'canceled' | 'infra' = 'canceled') => w.app.withTenant(A, s => w.runs.finish(s, worker, WS, claim.run.ref.id, { attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, outcome }, { requestId: 'r' }));
const getRun = (run: Run, who = ana) => w.app.withTenant(A, s => w.runs.getRun(s, who, run.ref.id, { requestId: 'r' }));
const rows = async (tenant: string, sql: string, values: unknown[] = []): Promise<Array<Record<string, any>>> => (await w.app.withTenant(tenant, s => s.query(sql, values))).rows;
const rejects = (promise: Promise<unknown>, status: number, code: string) => assert.rejects(promise, (error: unknown) => {
  assert.ok(error instanceof Refusal, String(error));
  assert.deepEqual([error.status, error.code], [status, code]);
  return true;
});

test('Run in queue: cancel ends in cancelled on time, with events and without attempt', async () => {
  const run = await w.accepted(A, 'c-q1');
  const outcome = must(await cancel(run, 'c-q1-k'));
  assert.equal(outcome.replay, false);
  assert.deepEqual([outcome.run.state, outcome.run.attemptIds, outcome.run.activeAttemptId], ['canceled', [], null]);
  assert.ok(isValid('Run', outcome.run));
  assert.equal(outcome.run.revision, run.revision + 2);
  const events = await rows(A, 'SELECT event_type FROM fundacao.outbox WHERE aggregate_id = $1 ORDER BY sequence', [run.ref.id]);
  assert.deepEqual(events.map(e => e.event_type), ['run.accepted', 'run.queued', 'run.cancel_requested', 'run.canceled']);
  const [row] = await rows(A, 'SELECT cancel_reason, finished_at, receipt FROM fundacao.runs WHERE run_id = $1', [run.ref.id]);
  assert.deepEqual([row!.cancel_reason, row!.finished_at !== null, row!.receipt], ['user', true, null]);
  assert.equal(await w.claim(A), null, 'run cancelled is not withdrawn');
});

test('idempotence and review: same key repeats, another payload is 409, old ETag is 409', async () => {
  const run = await w.accepted(A, 'c-id');
  const first = must(await cancel(run, 'c-id-k'));
  const again = must(await cancel(run, 'c-id-k'));
  assert.deepEqual([again.replay, again.run.state, again.run.revision], [true, 'canceled', first.run.revision]);
  await refused(cancel(run, 'c-id-k', { reason: 'quota' }), 409, 'idempotency_conflict');
  const second = await w.accepted(A, 'c-rev');
  await refused(cancel(second, 'c-rev-1', { ifMatch: second.revision - 1 }), 409, 'revision_conflict');
  await refused(cancel(second, 'c-rev-2', { expectedRevision: second.revision + 5 }), 409, 'revision_conflict');
  assert.equal((await rows(A, 'SELECT state FROM fundacao.runs WHERE run_id = $1', [second.ref.id]))[0]!.state, 'queued');
  must(await cancel(second, 'c-rev-3'));
});

test('who can cancel: the owner; another subject with only policy rule; without rule is 404 (does not reveal run)', async () => {
  const run = await w.accepted(A, 'c-own');
  const intruder = identityOf(A, 'bob', { groups: ['outsiders'] });
  await refused(cancel(run, 'c-own-1', {}, intruder), 404, 'not_found');
  await refused(getRun(run, intruder), 404, 'not_found');
  assert.equal((await rows(A, 'SELECT state FROM fundacao.runs WHERE run_id = $1', [run.ref.id]))[0]!.state, 'queued');
  // The refusals are on the trail (decision denied).
  assert.ok((await rows(A, "SELECT 1 FROM fundacao.audit WHERE operation = 'policy.check' AND subject_id = 'bob' AND decision = 'denied'")).length >= 2);
  await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ops-cancel-runs', workspaceId: WS, subject: { kind: 'group', id: 'ops' }, resource: { kind: 'run' }, operations: ['cancel', 'read'] }));
  const ops = identityOf(A, 'olga', { groups: ['ops'] });
  assert.equal(must(await getRun(run, ops)).state, 'queued');
  assert.equal(must(await cancel(run, 'c-own-2', {}, ops)).run.state, 'canceled');
  // Another tenant with the same run id: nothing.
  await refused(w.app.withTenant(B, s => w.runs.getRun(s, identityOf(B, 'ana'), run.ref.id, { requestId: 'r' })), 404, 'not_found');
});

test('run running: cancel_requested, the heartbeat warns, commit is refused and the worker confirms cancellation', async () => {
  await w.accepted(A, 'c-run');
  const claim = (await w.claim(A))!;
  await heartbeat(claim);
  const current = must(await getRun(claim.run));
  const out = must(await cancel(current, 'c-run-k'));
  assert.deepEqual([out.run.state, out.run.activeAttemptId], ['cancel_requested', claim.attempt.id]);
  const beat = await heartbeat(claim);
  assert.equal(beat.status, 'cancel_requested');
  // Neither the lease is renewed nor the commit passes: the cancellation wins.
  const lease = (await rows(A, 'SELECT expires_at FROM fundacao.run_attempts WHERE attempt_id = $1', [claim.attempt.id]))[0]!.expires_at as Date;
  w.advance(5);
  await heartbeat(claim);
  assert.equal(((await rows(A, 'SELECT expires_at FROM fundacao.run_attempts WHERE attempt_id = $1', [claim.attempt.id]))[0]!.expires_at as Date).getTime(), lease.getTime());
  await rejects(w.app.withTenant(A, s => w.runs.commit(s, worker, WS, claim.run.ref.id, {
    dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: claim.run.ref.id, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: `sha256:${'a'.repeat(64)}`,
    runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: 1, idempotencyKey: 'c-run-commit', validatedOutputDigest: `sha256:${'a'.repeat(64)}`,
  }, { key: 'c-run-commit', requestId: 'r' })), 409, 'invalid_transition');
  const done = await finish(claim);
  assert.deepEqual([done.state, done.receipt], ['canceled', undefined]);
  assert.equal((await rows(A, 'SELECT state, outcome FROM fundacao.run_attempts WHERE attempt_id = $1', [claim.attempt.id]))[0]!.state, 'canceled');
  // Canceling a run already cancelled does not undo or repeat: 409.
  await refused(cancel(done, 'c-run-again'), 409, 'invalid_transition');
});

test('worker disappeared with pending cancellation: the reconciler confirms cancelled, no retry', async () => {
  await w.accepted(A, 'c-gone');
  const claim = (await w.claim(A))!;
  await heartbeat(claim);
  const current = must(await getRun(claim.run));
  must(await cancel(current, 'c-gone-k'));
  w.advance(31);
  const report = await w.app.withTenant(A, s => w.runs.reconcile(s, { requestId: 'rc' }));
  assert.deepEqual([report.expired, report.canceled, report.retried], [1, 1, 0]);
  const run = must(await getRun(claim.run));
  assert.deepEqual([run.state, run.attemptIds.length, run.activeAttemptId], ['canceled', 1, null]);
});

test('retry without worker also cancels direct; commit in progress and run closed do not cancel', async () => {
  await w.accepted(A, 'c-retry');
  const claim = (await w.claim(A))!;
  await heartbeat(claim);
  w.advance(31);
  await w.app.withTenant(A, s => w.runs.reconcile(s, { requestId: 'rc' }));
  const waiting = must(await getRun(claim.run));
  assert.equal(waiting.attemptIds.length, 2);
  const out = must(await cancel(waiting, 'c-retry-k'));
  assert.deepEqual([out.run.state, out.run.activeAttemptId], ['canceled', null]);
  assert.deepEqual((await rows(A, 'SELECT state FROM fundacao.run_attempts WHERE run_id = $1 ORDER BY number', [claim.run.ref.id])).map(r => r.state), ['expired', 'canceled']);
  // committing: forces the state by the administrator (the actual commit is a transaction only) and the cancellation is refused.
  const run = await w.accepted(A, 'c-commit');
  await w.testDb.admin.query("UPDATE fundacao.runs SET state = 'committing' WHERE run_id = $1", [run.ref.id]);
  await refused(cancel({ ...run, revision: run.revision }, 'c-commit-k'), 409, 'invalid_transition');
  await w.testDb.admin.query("UPDATE fundacao.runs SET state = 'queued' WHERE run_id = $1", [run.ref.id]);
  must(await cancel(run, 'c-commit-k2'));
});

test('readings: run, try, engine and pool require politics; the owner reads the run itself', async () => {
  await w.accepted(A, 'r-1');
  const claim = (await w.claim(A))!;
  const run = claim.run;
  const attemptId = claim.attempt.id;
  const read = must(await getRun(claim.run));
  assert.equal(read.state, 'preparing');
  const attempt = must(await w.app.withTenant(A, s => w.runs.getAttempt(s, ana, run.ref.id, attemptId, { requestId: 'r' })));
  assert.deepEqual([attempt.id, attempt.number, attempt.lease.fencingToken, attempt.lease.workerId], [attemptId, 1, 1, 'worker-1']);
  await refused(w.app.withTenant(A, s => w.runs.getAttempt(s, ana, run.ref.id, 'attempt-fantasma', { requestId: 'r' })), 404, 'not_found');
  await refused(w.app.withTenant(A, s => w.runs.getAttempt(s, identityOf(A, 'bob', { groups: [] }), run.ref.id, attemptId, { requestId: 'r' })), 404, 'not_found');
  const engine = must(await w.app.withTenant(A, s => w.runs.getEngineCapabilities(s, ana, 'python-sandbox', { requestId: 'r' })));
  assert.ok(isValid('EngineAdapter', engine.engine));
  assert.deepEqual([engine.engine.dialect, engine.engine.isolation, engine.engine.tableOperations, engine.revision], ['python', 'sandbox', ['read', 'append', 'replace_snapshot', 'snapshot_cas'], 1]);
  const pool = must(await w.app.withTenant(A, s => w.runs.getComputePool(s, ana, 'pool-default', { requestId: 'r' })));
  assert.ok(isValid('ComputePool', pool.pool));
  assert.deepEqual([pool.pool.state, pool.pool.fairness, pool.pool.maxConcurrentRuns], ['ready', 'tenant_weighted', 2]);
  const nobody = identityOf(A, 'bob', { groups: [] });
  await refused(w.app.withTenant(A, s => w.runs.getEngineCapabilities(s, nobody, 'python-sandbox', { requestId: 'r' })), 403, 'forbidden');
  await refused(w.app.withTenant(A, s => w.runs.getComputePool(s, nobody, 'pool-default', { requestId: 'r' })), 404, 'not_found');
  await refused(w.app.withTenant(A, s => w.runs.getEngineCapabilities(s, ana, 'motor-fantasma', { requestId: 'r' })), 404, 'not_found');
  // Pool without reading permission answers 404, without revealing that there is (computing management, DAT-79). Another tenant: the same id exists there, but it is his.
  await refused(w.app.withTenant(B, s => w.runs.getComputePool(s, identityOf(B, 'bob', { groups: [] }), 'pool-default', { requestId: 'r' })), 404, 'not_found');
  await finish(claim, 'user_error');
});

test('discovery between tenants with the role of system: see queue and defeated lions, only numbers per tenant', async () => {
  const scanner = createWorkScanner({ connectionString: w.testDb.systemUrl });
  try {
    assert.deepEqual(await scanner.scan(w.clock.current), []);
    await w.accepted(A, 's-a1');
    await w.accepted(A, 's-a2');
    await w.accepted(B, 's-b1');
    assert.deepEqual(await scanner.scan(w.clock.current), [{ tenantId: A, claimable: 2, stale: 0 }, { tenantId: B, claimable: 1, stale: 0 }]);
    const claim = (await w.claim(A))!;
    await heartbeat(claim);
    assert.deepEqual(await scanner.scan(w.clock.current), [{ tenantId: A, claimable: 1, stale: 0 }, { tenantId: B, claimable: 1, stale: 0 }]);
    w.advance(31);
    assert.deepEqual(await scanner.scan(w.clock.current), [{ tenantId: A, claimable: 1, stale: 1 }, { tenantId: B, claimable: 1, stale: 0 }]);
    await w.app.withTenant(A, s => w.runs.reconcile(s, { requestId: 'rc' }));
    // The retry without worker counts as work to be taken out.
    assert.deepEqual(await scanner.scan(w.clock.current), [{ tenantId: A, claimable: 2, stale: 0 }, { tenantId: B, claimable: 1, stale: 0 }]);
  } finally {
    await scanner.close();
  }
});
