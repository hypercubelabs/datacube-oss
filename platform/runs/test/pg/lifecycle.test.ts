// Tried cycle with PostgreSQL: removing from queue, heartbeat, defeated lease, fencing, retry, commit and unsuccessful end.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid, Refusal } from '@datacube/contracts-ts';
import type { Run, SnapshotCommit } from '@datacube/contracts-ts';
import { A, B, WS, buildWorld, worker } from './world.ts';
import type { World } from './world.ts';
import type { Claim, CommitPublisher, ServiceActor } from '../../src/index.ts';
import { createRunsService, noPublication, selectAttempts, selectRun, toRun } from '../../src/index.ts';
import { testBudget } from '../../src/testing.ts';

const D = `sha256:${'d'.repeat(64)}`;
const other: ServiceActor = { subjectId: 'svc-dispatcher', workerId: 'worker-2' };
const stranger: ServiceActor = { subjectId: 'svc-other', workerId: 'worker-9' };

let w: World;
const published: string[] = [];
const spyPublisher: CommitPublisher = {
  async publish(session, input) {
    published.push(input.run.run_id);
    return noPublication.publish(session, input);
  },
};

// Standard budget with 60 s: the absolute limit (70 s) does not appear before the 30 s lease. Limit tests use short budget.
before(async () => { w = await buildWorld({ config: { maxAttempts: 3, tenantMaxActiveRuns: 3 }, publisher: spyPublisher, budget: { timeoutSeconds: 60 } }); });
const shortBudget = { ...testBudget, timeoutSeconds: 10 };
after(async () => { await w.close(); });

const rows = async (tenant: string, sql: string, values: unknown[] = []): Promise<Array<Record<string, any>>> => (await w.app.withTenant(tenant, s => s.query(sql, values))).rows;
const run = (tenant: string, id: string): Promise<Run> => w.app.withTenant(tenant, async s => toRun(tenant, (await selectRun(s, WS, id))!, await selectAttempts(s, WS, id)));
const heartbeat = (tenant: string, claim: Claim, actor: ServiceActor = worker, ifMatch?: number) => w.app.withTenant(tenant, s => w.runs.heartbeat(s, actor, WS, claim.run.ref.id, claim.attempt.lease, ifMatch));
const reconcile = (tenant: string) => w.app.withTenant(tenant, s => w.runs.reconcile(s, { requestId: 'req-reconcile' }));
const commitBody = (claim: Claim, key: string, patch: Partial<SnapshotCommit> = {}): SnapshotCommit => ({
  dataset: { tenantId: claim.run.ref.tenantId, workspaceId: WS, kind: 'run', id: claim.run.ref.id, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: D,
  runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: key, validatedOutputDigest: D, ...patch,
});
const commit = (tenant: string, claim: Claim, key: string, patch: Partial<SnapshotCommit> = {}, actor: ServiceActor = worker) =>
  w.app.withTenant(tenant, s => w.runs.commit(s, actor, WS, claim.run.ref.id, commitBody(claim, key, patch), { key, requestId: `req-${key}` }));
const finish = (tenant: string, claim: Claim, outcome: Parameters<World['runs']['finish']>[4]['outcome'], actor: ServiceActor = worker, fencingToken = claim.attempt.lease.fencingToken) =>
  w.app.withTenant(tenant, s => w.runs.finish(s, actor, WS, claim.run.ref.id, { attemptId: claim.attempt.id, fencingToken, outcome }, { requestId: 'req-finish' }));
/** The promise is rejected with this Refusal of the contract (status and code). */
const rejects = (promise: Promise<unknown>, status: number, code: string) => assert.rejects(promise, (error: unknown) => {
  assert.ok(error instanceof Refusal, `I was waiting for Refusal ${status} ${code}, came: ${String(error)}`);
  assert.deepEqual([error.status, error.code], [status, code]);
  return true;
});

/** Submit and withdraw: Return the clan from attempt 1. */
async function claimed(tenant: string, key: string, request: Parameters<World['accepted']>[2] = {}): Promise<Claim> {
  await w.accepted(tenant, key, request);
  const claim = await w.claim(tenant);
  assert.ok(claim, 'I was hoping for a job in line.');
  return claim;
}

test('clay: attempt 1 with fencing 1, 30 s lease in the name of who removed; empty queue returns null', async () => {
  assert.equal(await w.claim(A), null);
  const submitted = await w.accepted(A, 'cl-1');
  const claim = (await w.claim(A))!;
  assert.equal(claim.run.ref.id, submitted.ref.id);
  assert.deepEqual([claim.run.state, claim.attempt.number, claim.attempt.state, claim.attempt.lease.fencingToken, claim.attempt.lease.workerId], ['preparing', 1, 'preparing', 1, 'worker-1']);
  assert.equal(claim.attempt.lease.expiresAt, new Date(w.clock.current.getTime() + 30_000).toISOString());
  assert.ok(isValid('Attempt', claim.attempt) && isValid('Lease', claim.attempt.lease) && isValid('Run', claim.run));
  assert.equal(claim.run.activeAttemptId, claim.attempt.id);
  assert.equal(claim.spec.principal.subjectId, 'ana');
  const [stored] = await rows(A, 'SELECT claimed_by, worker_id, deadline_at FROM fundacao.run_attempts WHERE attempt_id = $1', [claim.attempt.id]);
  assert.deepEqual([stored!.claimed_by, stored!.worker_id], ['svc-dispatcher', 'worker-1']);
  assert.equal(stored!.deadline_at.toISOString(), new Date(w.clock.current.getTime() + 70_000).toISOString());
  assert.equal(await w.claim(A), null);
  await finish(A, claim, 'user_error');
});

test('clay respects the order of the queue and the limit of pool executions (2) without affecting another tenant', async () => {
  const first = await w.accepted(A, 'q-1');
  w.advance(1);
  const second = await w.accepted(A, 'q-2');
  w.advance(1);
  await w.accepted(A, 'q-3');
  const one = (await w.claim(A))!;
  const two = (await w.claim(A))!;
  assert.deepEqual([one.run.ref.id, two.run.ref.id], [first.ref.id, second.ref.id]);
  assert.equal(await w.claim(A), null, 'pool with 2 active executions does not remove the third');
  // Another tenant has a pool and a line of his own.
  await w.accepted(B, 'q-b');
  const claimB = (await w.claim(B))!;
  assert.ok(claimB);
  await finish(A, one, 'user_error');
  const three = (await w.claim(A))!;
  assert.equal(three.attempt.number, 1);
  await finish(A, two, 'user_error');
  await finish(A, three, 'user_error');
  await w.app.withTenant(B, s => w.runs.finish(s, worker, WS, claimB.run.ref.id, { attemptId: claimB.attempt.id, fencingToken: 1, outcome: 'user_error' }, { requestId: 'r' }));
});

test('heartbeat: the first renewal leads to running; only the one who has withdrawn renews; wrong token is fence_stale', async () => {
  const claim = await claimed(A, 'hb-1', { budget: shortBudget });
  const start = w.clock.current.getTime();
  w.advance(10);
  const beat = await heartbeat(A, claim);
  assert.equal(beat.status, 'renewed');
  if (beat.status !== 'renewed') return;
  assert.equal(beat.run.state, 'running');
  // The absolute limit (timeout 10 s + clearance 10 s = 20 s since withdrawal) limits the renewal: 30 s of lease are not more than it.
  assert.equal(beat.lease.expiresAt, new Date(start + 20_000).toISOString());
  assert.ok(isValid('Lease', beat.lease));
  w.advance(8);
  const late = await heartbeat(A, claim);
  assert.equal(late.status, 'renewed');
  if (late.status === 'renewed') assert.equal(late.lease.expiresAt, new Date(start + 20_000).toISOString());
  await rejects(heartbeat(A, claim, stranger), 403, 'forbidden');
  await rejects(heartbeat(A, { ...claim, attempt: { ...claim.attempt, lease: { ...claim.attempt.lease, fencingToken: 9 } } }), 409, 'fence_stale');
  await rejects(heartbeat(A, { ...claim, attempt: { ...claim.attempt, lease: { ...claim.attempt.lease, workerId: 'worker-x' } } }), 403, 'forbidden');
  await rejects(heartbeat(A, claim, worker, 1), 409, 'revision_conflict');
  w.advance(3);
  await rejects(heartbeat(A, claim), 409, 'lease_expired');
  await reconcile(A);
});

test('kill the worker: defeated lease -> new attempt with greater fencing; the old does not renew or confirm; the new concludes', async () => {
  const claim = await claimed(A, 'kill-1');
  await heartbeat(A, claim);
  w.advance(31);
  // Without reconciling yet, the defeated lease already blocks renewal and commit of the morto/lento worker.
  await rejects(heartbeat(A, claim), 409, 'lease_expired');
  await rejects(commit(A, claim, 'kill-1-c1'), 409, 'lease_expired');
  const report = await reconcile(A);
  assert.deepEqual(report, { expired: 1, retried: 1, canceled: 0, timedOut: 0, exhausted: 0, recovered: 0, deferred: 0, reverted: 0, refused: 0, gaveUp: 0 });
  assert.deepEqual(await reconcile(A), { expired: 0, retried: 0, canceled: 0, timedOut: 0, exhausted: 0, recovered: 0, deferred: 0, reverted: 0, refused: 0, gaveUp: 0 }, 'Reconciliation does not repeat anything');
  const attempts = await rows(A, 'SELECT attempt_id, number, fencing_token, state, outcome, worker_id FROM fundacao.run_attempts WHERE run_id = $1 ORDER BY number', [claim.run.ref.id]);
  assert.deepEqual(attempts.map(a => [a.number, Number(a.fencing_token), a.state, a.outcome, a.worker_id]), [[1, 1, 'expired', 'lease_expired', 'worker-1'], [2, 2, 'preparing', null, null]]);
  const state = await run(A, claim.run.ref.id);
  assert.deepEqual([state.state, state.attemptIds.length, state.activeAttemptId], ['running', 2, attempts[1]!.attempt_id]);
  // The old working man (fencing 1) tries everything and confirms nothing.
  await rejects(heartbeat(A, claim), 409, 'fence_stale');
  await rejects(commit(A, claim, 'kill-1-c2'), 409, 'lease_expired');
  await rejects(finish(A, claim, 'user_error'), 409, 'fence_stale');
  // Another worker takes off attempt 2 (retry takes priority over the queue) and concludes.
  const retry = (await w.claim(A, other))!;
  assert.deepEqual([retry.attempt.id, retry.attempt.number, retry.attempt.lease.fencingToken, retry.attempt.lease.workerId], [attempts[1]!.attempt_id, 2, 2, 'worker-2']);
  assert.equal((await w.app.withTenant(A, s => w.runs.heartbeat(s, other, WS, claim.run.ref.id, retry.attempt.lease))).status, 'renewed');
  // The old one comes back to life and tries with the old token: it's still barred.
  await rejects(commit(A, claim, 'kill-1-c3'), 409, 'lease_expired');
  await rejects(commit(A, { ...claim, attempt: { ...retry.attempt, lease: { ...retry.attempt.lease, fencingToken: 1 } } }, 'kill-1-c4'), 409, 'fence_stale');
  assert.deepEqual(published.filter(id => id === claim.run.ref.id), [], 'nothing was published by the person who lost the lease');
  const done = await commit(A, retry, 'kill-1-ok', {}, other);
  assert.equal(done.replay, false);
  assert.ok(isValid('CommitReceipt', done.receipt));
  assert.deepEqual([done.receipt.fencingToken, done.receipt.attemptId, done.run.state], [2, retry.attempt.id, 'succeeded']);
  assert.deepEqual(done.receipt.outputs, []);
  const final = await rows(A, 'SELECT state, receipt FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]);
  assert.equal(final[0]!.state, 'succeeded');
  assert.equal(final[0]!.receipt.lineageEventId, (await rows(A, "SELECT event_id FROM fundacao.outbox WHERE aggregate_id = $1 AND event_type = 'run.committed'", [claim.run.ref.id]))[0]!.event_id);
  assert.deepEqual(published.filter(id => id === claim.run.ref.id), [claim.run.ref.id], 'the publisher runs once, just for the winning attempt');
  // After success: the same key returns the same receipt; another key does not start anything again.
  const replay = await commit(A, retry, 'kill-1-ok', {}, other);
  assert.deepEqual([replay.replay, replay.receipt.id], [true, done.receipt.id]);
  await rejects(commit(A, retry, 'kill-1-outra', {}, other), 409, 'invalid_transition');
  await rejects(commit(A, claim, 'kill-1-c5'), 409, 'lease_expired');
});

test('commit follows the contract oracle: fencing, attempted swap, state and owner of the attempt', async () => {
  const claim = await claimed(A, 'cm-1');
  await rejects(commit(A, claim, 'cm-1-a'), 409, 'invalid_transition'); // still preparing: no heartbeat no commit
  await heartbeat(A, claim);
  await rejects(commit(A, claim, 'cm-1-b', { fencingToken: 2 }), 409, 'fence_stale');
  await rejects(commit(A, claim, 'cm-1-c', { runId: 'outro-run' }), 409, 'fence_stale');
  await rejects(commit(A, claim, 'cm-1-d', { attemptId: 'attempt-inexistente' }), 404, 'not_found');
  await rejects(commit(A, claim, 'cm-1-e', {}, stranger), 403, 'forbidden');
  await rejects(commit(A, claim, 'cm-1-f', { idempotencyKey: 'diferente-do-cabecalho' }), 400, 'invalid_schema');
  // No refusal left a trail: the run follows running and no receipt.
  const state = await run(A, claim.run.ref.id);
  assert.deepEqual([state.state, state.receipt], ['running', undefined]);
  // Asking to publish a real snapshot is 422 until DAT-36 and also leaves no partial receipt.
  const dataset = { tenantId: A, workspaceId: WS, kind: 'dataset', id: 'ds-1', version: '1' };
  await rejects(commit(A, claim, 'cm-1-g', { dataset, expectedSnapshotId: 's0' }), 422, 'capability_unsupported');
  const after = await rows(A, 'SELECT state, receipt FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]);
  assert.deepEqual([after[0]!.state, after[0]!.receipt], ['running', null]);
  const ok = await commit(A, claim, 'cm-1-ok');
  assert.equal(ok.run.state, 'succeeded');
});

test('DAT-36 extension: the publisher runs in the commit transaction; if failed, nothing persists', async () => {
  const claim = await claimed(A, 'ext-1');
  await heartbeat(A, claim);
  const boom: CommitPublisher = { async publish() { throw new Error('publisher failure'); } };
  const failing = createRunsService({ now: () => w.clock.current, policy: { versionKey: Buffer.alloc(32, 7), now: () => w.clock.current }, publisher: boom });
  await assert.rejects(w.app.withTenant(A, s => failing.commit(s, worker, WS, claim.run.ref.id, commitBody(claim, 'ext-1-a'), { key: 'ext-1-a', requestId: 'r' })), /falha do publicador/);
  const state = await rows(A, "SELECT r.state, r.receipt, a.state AS attempt_state FROM fundacao.runs r JOIN fundacao.run_attempts a USING (tenant_id, workspace_id, run_id) WHERE r.run_id = $1", [claim.run.ref.id]);
  assert.deepEqual([state[0]!.state, state[0]!.receipt, state[0]!.attempt_state], ['running', null, 'running']);
  assert.equal((await rows(A, "SELECT count(*)::int AS n FROM fundacao.outbox WHERE aggregate_id = $1 AND event_type IN ('run.committing', 'run.succeeded', 'run.committed')", [claim.run.ref.id]))[0]!.n, 0);
  // With a publisher returning exits, the receipt loads them.
  const output = { resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id: 'ds-out', version: '1' }, snapshotId: 'snap-1', digest: D };
  const publishing = createRunsService({ now: () => w.clock.current, policy: { versionKey: Buffer.alloc(32, 7), now: () => w.clock.current }, publisher: { async publish() { return { outputs: [output], outputChecksums: [D], lineageEventId: 'lineage-777' }; } } });
  const done = await w.app.withTenant(A, s => publishing.commit(s, worker, WS, claim.run.ref.id, commitBody(claim, 'ext-1-b'), { key: 'ext-1-b', requestId: 'r' }));
  assert.deepEqual([done.receipt.outputs, done.receipt.outputChecksums, done.receipt.lineageEventId], [[output], [D], 'lineage-777']);
});

test('unsuccessful end: user error, limits and timeout close run without receipt and without retry', async () => {
  const expected: Array<[Parameters<typeof finish>[2], string, number, string]> = [
    ['user_error', 'failed', 422, 'invalid_schema'],
    ['oom', 'failed', 429, 'quota_exceeded'],
    ['cpu', 'failed', 429, 'quota_exceeded'],
    ['output_limit', 'failed', 429, 'quota_exceeded'],
    ['timeout', 'expired', 409, 'lease_expired'],
  ];
  for (const [outcome, state, status, code] of expected) {
    const claim = await claimed(A, `fin-${outcome}`);
    await heartbeat(A, claim);
    const after = await finish(A, claim, outcome);
    assert.deepEqual([after.state, after.failure?.status, after.failure?.code, after.receipt], [state, status, code, undefined], outcome);
    assert.equal(after.attemptIds.length, 1, `${outcome}: no retry`);
    assert.ok(isValid('Run', after));
    const attempt = (await rows(A, 'SELECT outcome FROM fundacao.run_attempts WHERE attempt_id = $1', [claim.attempt.id]))[0]!;
    assert.equal(attempt.outcome, outcome);
    // Report again, or confirm later, nothing resuscitates.
    await rejects(finish(A, claim, 'user_error'), 409, outcome === 'timeout' ? 'lease_expired' : 'fence_stale');
    await rejects(commit(A, claim, `fin-${outcome}-c`), 409, 'invalid_transition');
  }
});

test('infrastructure failure opens another attempt (fencing larger) to the limit; then run fails', async () => {
  let claim = await claimed(A, 'inf-1');
  await heartbeat(A, claim);
  for (const n of [2, 3]) {
    const after = await finish(A, claim, 'infra');
    assert.equal(after.state, 'running');
    assert.equal(after.attemptIds.length, n);
    claim = (await w.claim(A))!;
    assert.deepEqual([claim.attempt.number, claim.attempt.lease.fencingToken], [n, n]);
    await heartbeat(A, claim);
  }
  const last = await finish(A, claim, 'infra');
  assert.deepEqual([last.state, last.failure?.code, last.failure?.status, last.attemptIds.length], ['failed', 'dependency_unavailable', 503, 3]);
  assert.equal(last.receipt, undefined);
});

test('absolute limit won is timeout: run expires without retry; loss lost in all attempts expires run', async () => {
  const slow = await claimed(A, 'dl-1', { budget: shortBudget });
  await heartbeat(A, slow);
  w.advance(15);
  await heartbeat(A, slow);
  w.advance(10); // passed the 20-s limit since withdrawal, even with heartbeat in day
  await rejects(heartbeat(A, slow), 409, 'lease_expired');
  assert.deepEqual(await reconcile(A), { expired: 1, retried: 0, canceled: 0, timedOut: 1, exhausted: 0, recovered: 0, deferred: 0, reverted: 0, refused: 0, gaveUp: 0 });
  const timedOut = await run(A, slow.run.ref.id);
  assert.deepEqual([timedOut.state, timedOut.failure?.code, timedOut.attemptIds.length], ['expired', 'lease_expired', 1]);
  // Three lost lions in a row exhaust the attempts.
  let claim = await claimed(A, 'dl-2');
  for (let n = 1; n <= 3; n++) {
    if (n > 1) claim = (await w.claim(A))!;
    await heartbeat(A, claim);
    w.advance(31);
    const report = await reconcile(A);
    assert.deepEqual([report.retried, report.exhausted], n < 3 ? [1, 0] : [0, 1]);
  }
  const exhausted = await run(A, claim.run.ref.id);
  assert.deepEqual([exhausted.state, exhausted.failure?.code, exhausted.attemptIds.length, exhausted.receipt], ['expired', 'lease_expired', 3, undefined]);
});

test('the active executions limit of the tenant also applies: with 1 active and pool with vacancy, the next waiting', async () => {
  const small = await buildWorld({ config: { tenantMaxActiveRuns: 1 } });
  try {
    await small.accepted(A, 't-1');
    await small.accepted(A, 't-2');
    const first = await small.claim(A);
    assert.ok(first);
    assert.equal(await small.claim(A), null);
    await small.app.withTenant(A, s => small.runs.finish(s, worker, WS, first.run.ref.id, { attemptId: first.attempt.id, fencingToken: 1, outcome: 'user_error' }, { requestId: 'r' }));
    assert.ok(await small.claim(A));
  } finally {
    await small.close();
  }
});

test('SQL query error: the engine reason goes to Run Problem without changing code; no reason, the generic error of always', async () => {
  await w.accepted(A, 'motivo-1');
  const withReason = (await w.claim(A))!;
  const detail = { errorClass: 'binder', message: 'Binder Error: Referenced column "x" not found in FROM clause!' } as const;
  const failed = await w.app.withTenant(A, s => w.runs.finish(s, worker, WS, withReason.run.ref.id, { attemptId: withReason.attempt.id, fencingToken: withReason.attempt.lease.fencingToken, outcome: 'user_error', error: detail }, { requestId: 'req-finish' }));
  assert.deepEqual([failed.failure?.status, failed.failure?.code, failed.failure?.details, failed.failure?.errorClass, failed.failure?.message], [422, 'invalid_schema', [{ field: 'run.function', reason: 'invalid' }], 'binder', detail.message]);
  assert.ok(isValid('Run', failed));
  await w.accepted(A, 'motivo-2');
  const bare = (await w.claim(A))!;
  const plain = await finish(A, bare, 'user_error');
  assert.deepEqual([plain.failure?.code, plain.failure?.errorClass, plain.failure?.message], ['invalid_schema', undefined, undefined]);
  await w.accepted(A, 'motivo-3');
  const big = (await w.claim(A))!;
  const quota = await w.app.withTenant(A, s => w.runs.finish(s, worker, WS, big.run.ref.id, { attemptId: big.attempt.id, fencingToken: big.attempt.lease.fencingToken, outcome: 'output_limit', error: { errorClass: 'result_too_large', message: 'Resultado grande.' } }, { requestId: 'req-finish' }));
  assert.deepEqual([quota.failure?.code, quota.failure?.errorClass], ['quota_exceeded', 'result_too_large']);
});
