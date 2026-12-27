// The dispatcher with real PostgreSQL and a lie sandbox: queue -> withdrawal -> execution -> commit/relato, loss of lease,
// cancellation during execution, justice between tenants, parallelism limit and secrets for the ability of the attempt.
// The isolation of the actual container is proven in test/docker (only in the runner).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import { Refusal } from '../../../../platform/contracts-ts/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { createSecrets, keyEntryOf } from '../../../../platform/secrets/src/index.ts';
import { createWorkScanner } from '../../../../platform/runs/src/index.ts';
import type { WorkScanner } from '../../../../platform/runs/src/index.ts';
import { adminContext, publishFunction, testBudget } from '../../../../platform/runs/src/testing.ts';
import { A, B, WS, buildWorld, identityOf, must } from '../../../../platform/runs/test/pg/world.ts';
import type { World } from '../../../../platform/runs/test/pg/world.ts';
import { createDispatcher } from '../../src/dispatcher.ts';
import type { DispatchEvent, Dispatcher, DispatcherOptions } from '../../src/dispatcher.ts';
import { loadProfiles } from '../../src/profiles.ts';
import type { SandboxArgs, SandboxResult, SandboxRunner } from '../../src/sandbox.ts';
import { fileURLToPath } from 'node:url';

const profiles = loadProfiles(fileURLToPath(new URL('../../../../', import.meta.url)));
const secrets = createSecrets({ keyring: { current: keyEntryOf(Buffer.alloc(32, 9)), previous: [] }, now: () => w.clock.current });
let w: World;
let scanner: WorkScanner;
let events: DispatchEvent[] = [];
let calls: SandboxArgs[] = [];
let behavior: (args: SandboxArgs) => Promise<SandboxResult> | SandboxResult = () => ok({});

const ok = (value: unknown): SandboxResult => ({ outcome: 'ok', exitCode: 0, durationMs: 1, value, resultDigest: digest(value) });
const ended = (outcome: SandboxResult['outcome']): SandboxResult => ({ outcome, exitCode: 1, durationMs: 1 });
const sandbox: SandboxRunner = async args => { calls.push(args); return behavior(args); };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => Promise<boolean> | boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await wait(25);
  }
  throw new Error('condition not reached in time');
}

function makeDispatcher(options: { maxParallel?: number; maxMemoryBytes?: number; secrets?: typeof secrets | null; prepareSandbox?: DispatcherOptions['prepareSandbox'] } = {}): Dispatcher {
  return createDispatcher({
    db: w.app, runs: w.runs, scanner, secrets: options.secrets === undefined ? secrets : options.secrets, sandbox, profiles,
    actor: { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, maxParallel: options.maxParallel ?? 4, log: event => events.push(event), now: () => w.clock.current,
    ...(options.maxMemoryBytes===undefined?{}:{maxMemoryBytes:options.maxMemoryBytes}),
    ...(options.prepareSandbox ? { prepareSandbox: options.prepareSandbox } : {}),
  });
}
const rows = async (sql: string, values: unknown[] = []): Promise<Array<Record<string, any>>> => (await w.testDb.admin.query(sql, values)).rows;
const runState = async (id: string) => (await rows('SELECT state, receipt, failure, attempt_count FROM fundacao.runs WHERE run_id = $1', [id]))[0]!;
const reset = () => { events = []; calls = []; behavior = () => ok({}); };
/** It closes every run that previous tests left alive (tempt without worker, defeated lease...), so the test round does not reconcile or withdraw it. */
const retireAll = async (): Promise<void> => {
  await rows("UPDATE fundacao.run_attempts SET state = 'failed', outcome = 'infra', finished_at = now() WHERE state IN ('preparing', 'running', 'committing')");
  await rows("UPDATE fundacao.runs SET state = 'failed', failure = '{\"retirado\":true}'::jsonb, finished_at = now() WHERE state IN ('accepted', 'queued', 'preparing', 'running', 'committing', 'cancel_requested')");
};

before(async () => {
  w = await buildWorld({ budget: { timeoutSeconds: 60 }, config: { leaseSeconds: 3, tenantMaxPendingRuns: 50, tenantMaxActiveRuns: 10 }, secrets });
  for (const tenant of [A, B]) await w.app.withTenant(tenant, s => s.query('UPDATE fundacao.compute_pools SET max_concurrent_runs = 10, max_queued_runs = 50'));
  scanner = createWorkScanner({ connectionString: w.testDb.systemUrl });
});
after(async () => {
  await scanner.close();
  await w.close();
});

test('physical reserve aggregates tenants: legacy profile occupies the limit alone and two 256 MiB fit together',async()=>{
 reset();await retireAll();
 const releases:(()=>void)[]=[];
 behavior=()=>new Promise(resolve=>releases.push(()=>resolve(ok({}))));
 const dispatcher=makeDispatcher({maxParallel:2,maxMemoryBytes:512*1024**2});
 await w.accepted(A,'legacy-memory',{budget:{...testBudget,memoryBytes:512*1024**2}});
 try{
  assert.equal((await dispatcher.tick()).started,1);await until(()=>calls.length===1);
  const queued=await w.accepted(B,'waiting-memory',{budget:{...testBudget,memoryBytes:256*1024**2}});
  assert.equal((await dispatcher.tick()).started,0);assert.equal((await runState(queued.ref.id)).state,'queued');
  releases.splice(0).forEach(release=>release());await dispatcher.idle();
  assert.equal((await dispatcher.tick()).started,1);await until(()=>calls.length===2);
  releases.splice(0).forEach(release=>release());await dispatcher.idle();
  for(const tenant of [A,B])await w.accepted(tenant,'parallel-memory',{budget:{...testBudget,memoryBytes:256*1024**2}});
  assert.equal((await dispatcher.tick()).started,2);await until(()=>calls.length===4);
  assert.equal(dispatcher.active(),2);
 }finally{releases.splice(0).forEach(release=>release());await dispatcher.idle();}
});

test('execution bem-sucedida: job only leaves spec and body published; commit with receipt; fake container receives spec budget', async () => {
  reset();
  behavior = () => ok({ soma: 6 });
  const run = await w.accepted(A, 'd-ok', { parameters: { n: { type: 'integer', value: '3' } } });
  const dispatcher = makeDispatcher();
  assert.deepEqual(await dispatcher.tick(), { reconciled: 0, started: 1 });
  await dispatcher.idle();
  const state = await runState(run.ref.id);
  assert.equal(state.state, 'succeeded');
  assert.equal(state.receipt.attemptId, (await rows('SELECT attempt_id FROM fundacao.run_attempts WHERE run_id = $1', [run.ref.id]))[0]!.attempt_id);
  assert.deepEqual([state.receipt.fencingToken, state.receipt.outputs], [1, []]);
  const [call] = calls;
  assert.equal(call!.profile.digest, profiles.find(candidate => candidate.engineId === 'python-sandbox')!.digest);
  assert.deepEqual([call!.memoryBytes, call!.timeoutMs, call!.cpuSeconds, call!.outputBytes], [128 * 1024 ** 2, 60_000, 2, 16_384]);
  assert.equal(call!.job.entrypoint, 'main');
  assert.match(call!.job.source, /def main/);
  assert.deepEqual(call!.job.parameters, { n: { type: 'integer', value: '3' } });
  assert.deepEqual(call!.job.secrets, {});
  assert.equal((await rows('SELECT result_digest FROM fundacao.run_attempts WHERE run_id = $1', [run.ref.id]))[0]!.result_digest, digest({ soma: 6 }));
  assert.ok(events.some(e => e.type === 'committed'));
});

test('output capacity: preparation receives the current attempt and only delivers the secret to sandbox stdin', async () => {
  reset();
  await retireAll();
  const run = await w.accepted(A, 'egress-capability');
  let delivered = false;
  let prepared: Record<string, string> | undefined;
  behavior = args => {
    assert.equal(args.job.secrets.__database_egress, 'test-attempt-capability');
    delivered = true;
    return ok({});
  };
  const dispatcher = makeDispatcher({ prepareSandbox: async (scope, spec, values) => {
    assert.deepEqual([scope.tenantId, scope.workspaceId, scope.runId, scope.fencingToken], [A, WS, run.ref.id, 1]);
    assert.equal(scope.attemptId, (await rows('SELECT attempt_id FROM fundacao.run_attempts WHERE run_id=$1', [run.ref.id]))[0]!.attempt_id);
    assert.equal(spec.ref.tenantId, A);
    values.__database_egress = 'test-attempt-capability';
    prepared = values;
  } });
  await dispatcher.tick();
  await dispatcher.idle();
  assert.equal(delivered, true);
  assert.equal((await runState(run.ref.id)).state, 'succeeded');
  assert.deepEqual(prepared, {}, 'capacidade removida ao encerrar o sandbox');
});

test('output capacity: refused authorization prevents starting sandbox and cleans any partial capacity', async () => {
  reset();
  await retireAll();
  const run = await w.accepted(A, 'egress-denied');
  let prepared: Record<string, string> | undefined;
  const dispatcher = makeDispatcher({ prepareSandbox: async (_scope, _spec, values) => {
    prepared = values;
    values.__database_egress = 'test-never-delivered';
    throw new Refusal(404, 'not_found');
  } });
  await dispatcher.tick();
  await dispatcher.idle();
  assert.equal(calls.length, 0);
  assert.equal((await runState(run.ref.id)).state, 'failed');
  assert.deepEqual(prepared, {});
  assert.ok(!JSON.stringify(events).includes('test-never-delivered'));
});

test('unsuccessful end: each sandbox outcome turns to the right state, without receipt', async () => {
  const expected: Array<[SandboxResult['outcome'], string]> = [['user_error', 'failed'], ['oom', 'failed'], ['cpu', 'failed'], ['output_limit', 'failed'], ['timeout', 'expired']];
  for (const [outcome, state] of expected) {
    reset();
    behavior = () => ended(outcome);
    const run = await w.accepted(A, `d-${outcome}`);
    const dispatcher = makeDispatcher();
    await dispatcher.tick();
    await dispatcher.idle();
    const after = await runState(run.ref.id);
    assert.deepEqual([after.state, after.receipt, after.attempt_count], [state, null, 1], outcome);
    assert.equal(after.failure.status, outcome === 'timeout' ? 409 : outcome === 'user_error' ? 422 : 429);
  }
  // Job larger than the worker's input (input tables in the job): the input quota, not an unexplained function error.
  reset();
  behavior = () => ({ ...ended('user_error'), reason: 'input_too_large' });
  const big = await w.accepted(A, 'd-input-too-large');
  const dispatcher = makeDispatcher();
  await dispatcher.tick();
  await dispatcher.idle();
  const after = await runState(big.ref.id);
  assert.deepEqual([after.state, after.failure.code, after.failure.details], ['failed', 'quota_exceeded', [{ field: 'run.inputs', reason: 'denied' }]]);
});

test('infrastructure failure generates new attempt on the next tick (fencing major) and run concludes', async () => {
  reset();
  let attempt = 0;
  behavior = () => (++attempt === 1 ? ended('infra') : ok({ tentativa: attempt }));
  const run = await w.accepted(A, 'd-infra');
  const dispatcher = makeDispatcher();
  await dispatcher.tick();
  await dispatcher.idle();
  assert.equal((await runState(run.ref.id)).state, 'running', 'Run continues alive with a no-worker attempt');
  await dispatcher.tick();
  await dispatcher.idle();
  const state = await runState(run.ref.id);
  assert.deepEqual([state.state, state.receipt.fencingToken, state.attempt_count], ['succeeded', 2, 2]);
});

test('Lease lost during execution: the dispatcher kills the sandbox, reports nothing and the new attempt concludes', async () => {
  reset();
  behavior = args => (calls.length === 1 ? new Promise<SandboxResult>(resolve => args.signal!.addEventListener('abort', () => resolve(ended(args.signal!.reason === 'lost' ? 'lost' : 'canceled')), { once: true })) : ok({ segunda: true }));
  const run = await w.accepted(A, 'd-lost');
  const dispatcher = makeDispatcher();
  await dispatcher.tick();
  await until(() => calls.length === 1);
  // While the first worker "executs", the lease wins and the reconciler creates attempt 2 (fencing 2).
  w.advance(31);
  assert.equal((await w.app.withTenant(A, s => w.runs.reconcile(s, { requestId: 'rc' }))).retried, 1);
  // The following heartbeat of the first (fencing 1) is refused: it aborts the sandbox as `lost` and confirms nothing.
  await until(() => events.some(e => e.type === 'lost' || e.detail === 'lost'), 6000);
  await dispatcher.idle();
  assert.equal((await runState(run.ref.id)).receipt, null);
  assert.ok(!events.some(e => e.type === 'committed'));
  await dispatcher.tick();
  await dispatcher.idle();
  const state = await runState(run.ref.id);
  assert.deepEqual([state.state, state.receipt.fencingToken, state.attempt_count], ['succeeded', 2, 2]);
  const attempts = await rows('SELECT number, state, outcome FROM fundacao.run_attempts WHERE run_id = $1 ORDER BY number', [run.ref.id]);
  assert.deepEqual(attempts.map(a => [a.number, a.state, a.outcome]), [[1, 'expired', 'lease_expired'], [2, 'succeeded', 'succeeded']]);
});

test('cancellation during execution: heartbeat warns, sandbox is aborted and run ends cancelled without receipt', async () => {
  reset();
  behavior = args => new Promise<SandboxResult>(resolve => args.signal!.addEventListener('abort', () => resolve(ended(args.signal!.reason === 'canceled' ? 'canceled' : 'lost')), { once: true }));
  const run = await w.accepted(A, 'd-cancel');
  const dispatcher = makeDispatcher();
  await dispatcher.tick();
  await until(() => calls.length === 1);
  await until(async () => (await runState(run.ref.id)).state === 'running');
  const current = must(await w.app.withTenant(A, s => w.runs.getRun(s, identityOf(A, 'ana'), run.ref.id, { requestId: 'r' })));
  const outcome = must(await w.app.withTenant(A, s => w.runs.cancel(s, identityOf(A, 'ana'), run.ref.id, { reason: 'user', expectedRevision: current.revision }, { key: 'd-cancel-k', ifMatch: current.revision, requestId: 'r' })));
  assert.equal(outcome.run.state, 'cancel_requested');
  await dispatcher.idle();
  const state = await runState(run.ref.id);
  assert.deepEqual([state.state, state.receipt], ['canceled', null]);
  assert.ok(events.some(e => e.type === 'finished' && e.detail === 'canceled'));
});

test('justice between tenants and physical limit: with 1 wave the rounds alternate A and B; with 2 vacancies only 2 turn at the same time', async () => {
  reset();
  for (const [tenant, key] of [[A, 'f-a1'], [A, 'f-a2'], [B, 'f-b1'], [B, 'f-b2']] as const) await w.accepted(tenant, key);
  const order: string[] = [];
  behavior = args => { order.push(args.attempt); return ok({}); };
  const dispatcher = makeDispatcher({ maxParallel: 1 });
  const tenantOf = async (attempt: string) => (await rows('SELECT tenant_id FROM fundacao.run_attempts WHERE attempt_id = $1', [attempt]))[0]!.tenant_id as string;
  for (let i = 0; i < 4; i++) {
    assert.equal((await dispatcher.tick()).started, 1);
    await dispatcher.idle();
  }
  const served = await Promise.all(order.map(tenantOf));
  assert.equal(served.length, 4);
  assert.deepEqual([served[0] !== served[1], served[1] !== served[2], served[2] !== served[3]], [true, true, true], `alternou entre tenants: ${served.join(',')}`);

  reset();
  for (const key of ['p-1', 'p-2', 'p-3']) await w.accepted(A, key);
  const release: Array<() => void> = [];
  behavior = () => new Promise<SandboxResult>(resolve => { release.push(() => resolve(ok({}))); });
  const parallel = makeDispatcher({ maxParallel: 2 });
  assert.equal((await parallel.tick()).started, 2);
  assert.equal(parallel.active(), 2);
  assert.equal((await parallel.tick()).started, 0, 'no host slot: third queue waiting');
  release.shift()!();
  await until(() => parallel.active() === 1);
  assert.equal((await parallel.tick()).started, 1);
  while (release.length || parallel.active()) { release.shift()?.(); await wait(20); }
  await parallel.idle();
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.runs WHERE state = 'queued'"))[0]!.n, 0);
});

test('the round reconciles defeated leases from other tenants by the role of system and already withdraws the new attempt', async () => {
  reset();
  behavior = args => (calls.length === 1
    ? new Promise<SandboxResult>(resolve => args.signal!.addEventListener('abort', () => resolve(ended('lost')), { once: true }))
    : ok({ depois: true }));
  const run = await w.accepted(B, 'r-1');
  const first = makeDispatcher();
  await first.tick();
  await until(() => calls.length === 1);
  // The first dispatcher "missed" from the database's point of view: passed the lease and another instance makes the round.
  w.advance(31);
  const other = makeDispatcher();
  const report = await other.tick();
  assert.deepEqual(report, { reconciled: 1, started: 1 });
  assert.ok(events.some(e => e.type === 'reconciled' && e.tenantId === B));
  // The first, when trying to renew, is barred by fencing, aborts the sandbox as lost and ends without reporting anything.
  await first.idle();
  await other.idle();
  const state = await runState(run.ref.id);
  assert.deepEqual([state.state, state.receipt.fencingToken, state.attempt_count], ['succeeded', 2, 2]);
  assert.equal(events.filter(e => e.type === 'committed').length, 1, 'Only the winning attempt confirms');
});

test('Secrets: only reach the sandbox by the ability of attempt; revoked or closed safe fail closed', async () => {
  reset();
  await w.app.withTenant(A, async s => {
    await secrets.put(s, adminContext(A, WS), { workspaceId: WS, id: 'db-password', revision: '1', value: 'senha-do-banco' });
    await publishPolicy(s, adminContext(A, WS), { policyId: 'analysts-use-secrets', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'secret' }, operations: ['use'] });
    await publishFunction(s, adminContext(A, WS), WS, { id: 'fn-secret', source: 'def main(p, s):\n    return s["db-password"]\n', secrets: [{ provider: 'local', id: 'db-password', revision: '1' }] });
  });
  const definition = { tenantId: A, workspaceId: WS, kind: 'action', id: 'fn-secret', version: '1' };
  let delivered: Record<string, string> = {};
  behavior = args => { delivered = { ...args.job.secrets }; return ok({}); };
  const run = await w.accepted(A, 's-1', { definition });
  const dispatcher = makeDispatcher();
  await dispatcher.tick();
  await dispatcher.idle();
  assert.equal((await runState(run.ref.id)).state, 'succeeded');
  assert.deepEqual(delivered, { 'db-password': 'senha-do-banco' });
  assert.deepEqual(calls[0]!.job.secrets, {}, 'after execution the dispatcher deletes the memory values');
  const trail = await rows("SELECT operation, decision FROM fundacao.audit WHERE operation IN ('secret.capability', 'secret.resolve') ORDER BY occurred_at");
  assert.deepEqual(trail.map(t => [t.operation, t.decision]), [['secret.capability', 'allowed'], ['secret.resolve', 'allowed']]);
  assert.ok(!JSON.stringify(await rows('SELECT * FROM fundacao.audit')).includes('senha-do-banco'));
  // Repealed between admission and execution: the failed attempt closed, without delivering anything to the sandbox.
  reset();
  const second = await w.accepted(A, 's-2', { definition });
  await w.app.withTenant(A, s => secrets.revoke(s, adminContext(A, WS), WS, { provider: 'local', id: 'db-password', revision: '1' }));
  await dispatcher.tick();
  await dispatcher.idle();
  assert.deepEqual([(await runState(second.ref.id)).state, calls.length], ['failed', 0]);
  // Locked safe in the dispatcher: in the back (retry), never execute without the secret.
  reset();
  const closed = makeDispatcher({ secrets: null });
  await w.app.withTenant(A, s => secrets.put(s, adminContext(A, WS), { workspaceId: WS, id: 'db-password', revision: '2', value: 'nova' }));
  await publishAndRun(closed);
});

async function publishAndRun(closed: Dispatcher): Promise<void> {
  reset();
  await w.app.withTenant(A, s => publishFunction(s, adminContext(A, WS), WS, { id: 'fn-secret2', source: 'def main(p, s):\n    return 1\n', secrets: [{ provider: 'local', id: 'db-password', revision: '2' }] }));
  const run = await w.accepted(A, 's-4', { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: 'fn-secret2', version: '1' } });
  await closed.tick();
  await closed.idle();
  assert.equal(calls.length, 0, 'without a safe the sandbox does not go up (new attempt for infrastructure failure)');
  assert.deepEqual([(await runState(run.ref.id)).state, (await runState(run.ref.id)).attempt_count], ['running', 2]);
}

test('database error in heartbeat is not swallowed: try again inside the lease and, defeated the last leaase confirmed, kills the sandbox', async () => {
  reset();
  behavior = args => new Promise<SandboxResult>(resolve => args.signal!.addEventListener('abort', () => resolve(ended(args.signal!.reason === 'lost' ? 'lost' : 'canceled')), { once: true }));
  let beats = 0;
  const flaky = { ...w.runs, heartbeat: (...args: Parameters<typeof w.runs.heartbeat>) => (++beats === 1 ? w.runs.heartbeat(...args) : Promise.reject(new Error('seat out of the air'))) } as typeof w.runs;
  const run = await w.accepted(A, 'hb-banco');
  const dispatcher = createDispatcher({
    db: w.app, runs: flaky, scanner, secrets, sandbox, profiles, actor: { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, maxParallel: 4,
    log: event => events.push(event), now: () => w.clock.current,
  });
  await dispatcher.tick();
  await until(() => calls.length === 1);
  // An error tick still inside the lease (3 s): the error appears in the log, but the worker follows.
  await until(() => events.some(e => e.type === 'error' && e.detail === 'heartbeat'), 4000);
  assert.equal(calls[0]!.signal!.aborted, false);
  assert.equal(dispatcher.active(), 1);
  // It passed the end of the last lease that the database confirmed without renewal: closed failure, sandbox aborted as lost.
  w.advance(4);
  await dispatcher.idle();
  assert.equal(calls[0]!.signal!.aborted, true);
  assert.equal(calls[0]!.signal!.reason, 'lost');
  assert.ok(!events.some(e => e.type === 'committed'));
  assert.equal((await runState(run.ref.id)).receipt, null);
});

test('heartbeat that locks without error: the deadline conference is in the tic body and the sandbox is aborted as lost', async () => {
  reset();
  await retireAll();
  behavior = args => new Promise<SandboxResult>(resolve => args.signal!.addEventListener('abort', () => resolve(ended(args.signal!.reason === 'lost' ? 'lost' : 'canceled')), { once: true }));
  let beats = 0;
  // The second renewal onward is never solved or failed while the test runs (locked connection): no `catch` can run.
  // In the end, the test releases them, otherwise the trapped transaction would prevent the pool from being closed.
  const stuck: Array<() => void> = [];
  const hung = { ...w.runs, heartbeat: (...args: Parameters<typeof w.runs.heartbeat>) => (++beats === 1 ? w.runs.heartbeat(...args) : new Promise<never>((_, reject) => { stuck.push(() => reject(new Error('liberado'))); })) } as typeof w.runs;
  const run = await w.accepted(A, 'hb-travado');
  const dispatcher = createDispatcher({
    db: w.app, runs: hung, scanner, secrets, sandbox, profiles, actor: { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, maxParallel: 4,
    log: event => events.push(event), now: () => w.clock.current,
  });
  try {
    await dispatcher.tick();
    await until(() => calls.length === 1);
    await until(() => beats >= 2, 4000);
    assert.equal(calls[0]!.signal!.aborted, false, 'within the lease the worker follows, even with the heartbeat pending');
    assert.equal(events.filter(e => e.type === 'error').length, 0, 'The promise you hold on to doesn\'t make any mistake');
    w.advance(4);
    await dispatcher.idle();
    assert.equal(calls[0]!.signal!.aborted, true);
    assert.equal(calls[0]!.signal!.reason, 'lost');
    assert.equal(beats, 2, 'Only one heartbeat is on the flight');
    assert.ok(!events.some(e => e.type === 'committed'));
    assert.equal((await runState(run.ref.id)).receipt, null);
  } finally {
    for (const release of stuck) release();
    await wait(100);
  }
});

test('output 137 without OOM opens a new attempt; the second death of the same run is function failure', async () => {
  const killed = (): SandboxResult => ({ outcome: 'infra', exitCode: 137, durationMs: 1 });
  reset();
  await retireAll();
  behavior = () => killed();
  const hostile = await w.accepted(A, 'k-hostil');
  const dispatcher = makeDispatcher();
  await dispatcher.tick();
  await dispatcher.idle();
  assert.deepEqual([(await runState(hostile.ref.id)).state, (await runState(hostile.ref.id)).attempt_count], ['running', 2], 'the first death opens the second attempt');
  await dispatcher.tick();
  await dispatcher.idle();
  const state = await runState(hostile.ref.id);
  assert.deepEqual([state.state, state.receipt, state.attempt_count, state.failure.status], ['failed', null, 2, 422]);
  assert.ok(events.some(e => e.type === 'rejected' && e.detail === 'worker_killed_again'));
  // An isolated death (the real infrastructure) continues to recover in the next attempt.
  reset();
  let tries = 0;
  behavior = () => (++tries === 1 ? killed() : ok({ recuperou: true }));
  const flaky = await w.accepted(A, 'k-infra');
  await dispatcher.tick();
  await dispatcher.idle();
  await dispatcher.tick();
  await dispatcher.idle();
  assert.deepEqual([(await runState(flaky.ref.id)).state, (await runState(flaky.ref.id)).attempt_count], ['succeeded', 2]);
});

test('only the repeated death of the outside is of function: common infrastructure (Docker out of the air) before a 137 exit does not count, and the run still concludes', async () => {
  reset();
  await retireAll();
  let tries = 0;
  // Attempt 1: Docker out of the air (no exit code). Attempt 2: dead container out (137). Attempt 3: okay.
  behavior = () => (++tries === 1 ? { outcome: 'infra', exitCode: null, durationMs: 1 } : tries === 2 ? { outcome: 'infra', exitCode: 137, durationMs: 1 } : ok({ concluiu: true }));
  const run = await w.accepted(A, 'k-docker-fora');
  const dispatcher = makeDispatcher();
  for (let round = 0; round < 3; round++) {
    await dispatcher.tick();
    await dispatcher.idle();
  }
  const state = await runState(run.ref.id);
  assert.deepEqual([state.state, state.attempt_count], ['succeeded', 3]);
  assert.ok(!events.some(e => e.detail === 'worker_killed_again'));
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'run.worker_killed' AND resource_id = $1", [run.ref.id]))[0]!.n, 1, 'only exit 137 leaves the mark');
});
