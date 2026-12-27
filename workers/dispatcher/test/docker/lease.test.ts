// Proof with Docker for real: MATAR WORKER wins the lease and is born an attempt with greater fencing; the old one does not confirm.
// The "dying dispatcher" is simulated by cutting off what a dead process would not do: after the first heartbeat it does
// not renew, report and do not confirm. The worker container is killed from outside (docker kill) and the 3-s lease actually wins.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Lease } from '../../../../platform/contracts-ts/src/index.ts';
import type { RunsService } from '../../../../platform/runs/src/index.ts';
import { A, buildHeavyWorld, docker, leftoverContainers, skipLease, until, wait, WS } from './world.ts';

const D = `sha256:${'d'.repeat(64)}`;

test('kill the worker: the lease wins, is born attempt 2 with greater fencing, the old does not confirm and nothing partial is published', { skip: skipLease, timeout: 120_000 }, async () => {
  const w = await buildHeavyWorld();
  try {
    const definition = await w.fn(A, 'fn-dorme', 'import time\ndef main(p, s):\n    time.sleep(3)\n    return {"ok": True}\n');
    // Dispatcher 1: Lives until the first heartbeat (running) and "die" to the database, without reporting or confirming.
    let beats = 0;
    const dead = (): Promise<never> => Promise.reject(new Error('processo morto'));
    const dying = { ...w.runs, heartbeat: (...args: Parameters<RunsService['heartbeat']>) => (++beats === 1 ? w.runs.heartbeat(...args) : dead()), finish: dead, commit: dead } as RunsService;
    const first = w.dispatcher({ workerId: `${w.label}-w1`, runs: dying });
    const runId = await w.submit(A, definition, 'lease-1', { timeoutSeconds: 30 });
    assert.equal((await first.tick()).started, 1);
    const attempt1 = await until(async () => (await w.state(runId)).attempts.find(a => a.state === 'running')?.attempt_id as string | undefined);
    await until(() => docker('ps', '-q', '--filter', `name=dc-${attempt1}`) || undefined);
    // Kill the worker, from the outside.
    docker('kill', `dc-${attempt1}`);
    await first.idle();
    const killed = [...w.results.values()].find(result => result.exitCode === 137);
    assert.ok(killed, 'container died with SIGKILL');
    assert.equal(killed!.outcome, 'infra');
    // The dead dispatcher reported nothing: the run follows running with attempt 1 alive until the lease wins.
    const mid = await w.state(runId);
    assert.deepEqual([mid.state, mid.attempts.length, mid.attempts[0].state], ['running', 1, 'running']);

    // The lease (3s) truly wins. Before any reconciliation the ancient worker no longer renews or confirms.
    await wait(3500);
    const svc = await w.service();
    const staleLease: Lease = { runId, attemptId: attempt1, workerId: `${w.label}-w1`, fencingToken: 1, issuedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() };
    assert.equal((await w.req('POST', `/v1/internal/runs/${runId}/heartbeat`, svc, { body: staleLease })).body.code, 'lease_expired');

    // Second dispatcher: the round reconciles (system role), creates attempt 2 and already removes it.
    const second = w.dispatcher({ workerId: `${w.label}-w2` });
    const round = await second.tick();
    assert.deepEqual(round, { reconciled: 1, started: 1 });
    await second.idle();
    const done = await w.state(runId);
    assert.equal(done.state, 'succeeded');
    assert.deepEqual(done.attempts.map(a => [a.number, Number(a.fencing_token), a.state, a.outcome]), [[1, 1, 'expired', 'lease_expired'], [2, 2, 'succeeded', 'succeeded']]);
    assert.deepEqual([done.receipt.fencingToken, done.receipt.attemptId], [2, done.attempts[1].attempt_id]);

    // The old worker returns and tries confirmar/renovar with the old token: barred, and the receipt of attempt 2 does not change.
    const commit = { dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: attempt1, metadataDigest: D, runId, attemptId: attempt1, fencingToken: 1, idempotencyKey: 'lease-stale', validatedOutputDigest: D };
    const late = await w.req('POST', `/v1/internal/runs/${runId}/commit`, svc, { body: commit, headers: { 'idempotency-key': 'lease-stale' } });
    assert.equal(late.status, 409, late.raw);
    assert.ok(['lease_expired', 'fence_stale'].includes(late.body.code), late.raw);
    assert.equal((await w.req('POST', `/v1/internal/runs/${runId}/heartbeat`, svc, { body: staleLease })).body.code, 'fence_stale');
    assert.equal((await w.state(runId)).receipt.attemptId, done.attempts[1].attempt_id);

    // No partial receipt: a single receipt and a single confirmation event for the run; no container left.
    assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.runs WHERE receipt IS NOT NULL')).rows[0].n, 1);
    assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.outbox WHERE aggregate_id = $1 AND event_type = 'run.committed'", [runId])).rows[0].n, 1);
    assert.deepEqual(leftoverContainers(w.label), []);
    assert.equal(w.proxy.stats.denied, 0, 'Dispatcher only used closed list calls');
    assert.deepEqual(w.unexpected, []);
  } finally {
    await w.stop();
  }
});
