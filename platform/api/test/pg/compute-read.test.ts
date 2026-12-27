// Focal proof of public contract, real status, permission and insulation in disposable PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { ContractName } from '@datacube/contracts-ts';
import { registerComputePool, registerEngine, setEngineState, updateComputePool } from '@datacube/runs';
import { adminContext, loadPythonAdapter, poolCeiling, requestFor, seedDuckdbEngine } from '@datacube/runs/testing';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS, buildRunsWorld } from './runs-world.ts';
import type { Reply, RunsWorld } from './runs-world.ts';

const actor = { subjectId: 'svc-dispatcher', workerId: 'worker-compute' };
const submit = async (w: RunsWorld, key: string, subject = 'ana') => {
  const reply = await w.req('POST', '/v1/runs', await w.user(subject), {
    body: requestFor({ tenantId: A, workspaceId: WS, kind: 'action', id: 'fn-sum', version: '1' }, w.seeded[A]!.runtime, { budget: { timeoutSeconds: 60 } }),
    headers: { 'idempotency-key': key },
  });
  assert.equal(reply.status, 202, reply.raw);
  return reply.body;
};
const checked = (reply: Reply, schema: ContractName) => {
  assert.equal(reply.status, 200, reply.raw);
  assert.ok(isValid(schema, reply.body), reply.raw);
  assert.equal(reply.headers['cache-control'], 'no-store');
  return reply.body;
};

test('compute: heartbeat/lease/fila produce living and historical state uses the reading of run', async t => {
  const w = await buildRunsWorld();
  t.after(() => w.close());
  const ana = await w.user('ana');
  const url = '/v1/compute-pools/pool-default';
  const detail = async () => checked(await w.req('GET', url, ana), 'ComputePool');
  const initial = await detail();
  assert.deepEqual([initial.name, initial.state, initial.liveState, initial.runningRuns, initial.queuedRuns, initial.lastHeartbeatAt], ['pool-default', 'ready', 'unavailable', 0, 0, null]);
  assert.deepEqual(initial.profile, { memoryBytes: poolCeiling.memoryBytes, cpuMillis: poolCeiling.cpuMillis, timeoutSeconds: poolCeiling.timeoutSeconds });

  const run = await submit(w, 'compute-first');
  w.advance(1);
  await submit(w, 'compute-private', 'carol');
  let pool = await detail();
  assert.deepEqual([pool.liveState, pool.runningRuns, pool.queuedRuns], ['unavailable', 0, 2]);
  assert.deepEqual(pool.recentRuns.items.map((item: any) => item.ref.id), [run.ref.id], 'reading pool does not allow reading run others');
  const claim = (await w.app.withTenant(A, s => w.runs.claim(s, actor, { requestId: 'compute-claim' })))!;
  assert.equal(claim.run.ref.id, run.ref.id);
  pool = await detail();
  assert.deepEqual([pool.liveState, pool.runningRuns, pool.queuedRuns], ['busy', 1, 1]);
  const before = await w.req('GET', url, ana);
  w.advance(5);
  const heartbeat = await w.req('POST', `/v1/internal/runs/${run.ref.id}/heartbeat`, await w.service(), { body: claim.attempt.lease });
  assert.equal(heartbeat.status, 201, heartbeat.raw);
  const after = await w.req('GET', url, ana);
  assert.equal(after.body.lastHeartbeatAt, w.clock.current.toISOString());
  assert.equal(after.headers.etag, before.headers.etag, 'Administrative etag does not change with heartbeat');

  // The lease wins before the reconciler clears running: he cannot keep saying ocupado/pronto.
  w.advance(30);
  pool = await detail();
  assert.deepEqual([pool.liveState, pool.runningRuns, pool.queuedRuns], ['unavailable', 0, 1]);
  await w.app.withTenant(A, s => w.runs.reconcile(s, { requestId: 'compute-reconcile' }));
  assert.equal((await detail()).queuedRuns, 2, 'Retry without worker is part of the queue');

  // Clear the queue by the cancellation API and perform a new job for real operations.
  for (const subject of ['ana', 'carol']) {
    const token = await w.user(subject);
    const page = checked(await w.req('GET', '/v1/runs', token), 'RunPage');
    for (const item of page.items) {
      const result = await w.req('POST', `/v1/runs/${item.ref.id}/cancel`, token, { body: { reason: 'user', expectedRevision: item.revision }, headers: { 'idempotency-key': `cancel-${item.ref.id}`, 'if-match': `"${item.revision}"` } });
      assert.equal(result.status, 202, result.raw);
    }
  }
  const final = await submit(w, 'compute-final');
  const last = (await w.app.withTenant(A, s => w.runs.claim(s, actor, { requestId: 'compute-final-claim' })))!;
  assert.equal(last.run.ref.id, final.ref.id);
  await w.app.withTenant(A, s => w.runs.heartbeat(s, actor, WS, final.ref.id, last.attempt.lease));
  await w.app.withTenant(A, s => w.runs.finish(s, actor, WS, final.ref.id, { attemptId: last.attempt.id, fencingToken: last.attempt.lease.fencingToken, outcome: 'user_error' }, { requestId: 'compute-final-finish' }));
  assert.deepEqual([(await detail()).liveState, (await detail()).runningRuns, (await detail()).queuedRuns], ['ready', 0, 0]);
  await w.app.withTenant(A, s => setEngineState(s, adminContext(A, WS), WS, 'python-sandbox', 'disabled'));
  assert.equal((await detail()).liveState, 'unavailable');
  const engines = checked(await w.req('GET', '/v1/engines', ana), 'EnginePage');
  assert.deepEqual([engines.items[0].state, engines.items[0].revision, engines.items[0].engine.ref.version], ['disabled', 2, '2']);
  assert.deepEqual(engines.items[0].engine.methods, loadPythonAdapter().engine.methods);
  assert.equal((await detail()).engine.version, '2');
  const firstPage = checked(await w.req('GET', `${url}?limit=1`, ana), 'ComputePool').recentRuns;
  assert.equal(firstPage.items[0].ref.id, final.ref.id);
  const nextPage = checked(await w.req('GET', `${url}?limit=1&cursor=${firstPage.nextCursor}`, ana), 'ComputePool').recentRuns;
  assert.deepEqual(nextPage.items.map((item: any) => item.ref.id), [run.ref.id]);
  await w.app.withTenant(A, async s => {
    await setEngineState(s, adminContext(A, WS), WS, 'python-sandbox', 'enabled');
    await updateComputePool(s, adminContext(A, WS), WS, 'pool-default', { state: 'draining' });
  });
  assert.equal((await detail()).liveState, 'unavailable');
  assert.deepEqual(w.unexpected, []);
});

test('compute: paging lists revalidate read, tenant/workspace and hidden detail nonexistent and prohibited', async t => {
  const w = await buildRunsWorld();
  t.after(() => w.close());
  const ana = await w.user('ana');
  const bob = await w.user('bob');
  await w.app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    await seedDuckdbEngine(s, ctx, WS, { usersCanUse: false });
    for (const poolId of ['pool-2', 'pool-3']) await registerComputePool(s, ctx, WS, { poolId, engineId: 'python-sandbox', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 5, budget: poolCeiling });
    await registerEngine(s, ctx, 'ws-secret', loadPythonAdapter().engine);
    await registerComputePool(s, ctx, 'ws-secret', { poolId: 'secret', engineId: 'python-sandbox', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 5, budget: poolCeiling });
    await publishPolicy(s, ctx, { workspaceId: WS, policyId: 'bob-one-pool', subject: { kind: 'human', id: 'bob' }, resource: { kind: 'compute_pool', id: 'pool-2' }, operations: ['read'] });
  });
  // Real PostgreSQL microseconds cannot make the Date cursor skip items in the same ms.
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET created_at = '2026-10-23T12:00:00.123456Z'; UPDATE fundacao.engines SET created_at = '2026-10-23T12:00:00.123456Z'");
  for (const [path, schema, expected] of [['/v1/compute-pools', 'ComputePoolPage', 4], ['/v1/engines', 'EnginePage', 2]] as const) {
    const found: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 8; i++) {
      const page = checked(await w.req('GET', `${path}?limit=1${cursor ? `&cursor=${cursor}` : ''}`, ana), schema);
      found.push(...page.items.map((item: any) => (item.engine?.ref ?? item.ref).id));
      cursor = page.nextCursor;
      if (cursor === null) break;
    }
    assert.equal(found.length, expected);
    assert.equal(new Set(found).size, expected);
    assert.ok(!found.includes('secret'));
    assert.equal((await w.req('GET', path, null)).status, 401);
    for (const query of ['limit=0', 'limit=201', 'cursor=invalid', 'other=1']) assert.equal((await w.req('GET', `${path}?${query}`, ana)).status, 400);
  }
  assert.deepEqual(checked(await w.req('GET', '/v1/compute-pools', bob), 'ComputePoolPage').items.map((pool: any) => pool.ref.id), ['pool-2']);
  assert.deepEqual(checked(await w.req('GET', '/v1/engines', bob), 'EnginePage'), { items: [], nextCursor: null });
  for (const id of ['pool-default', 'absent', 'secret']) {
    const denied = await w.req('GET', `/v1/compute-pools/${id}`, bob);
    assert.equal(denied.status, 404, denied.raw);
    assert.ok(isValid('Problem', denied.body));
  }
  assert.equal((await w.req('GET', '/v1/compute-pools/pool-2', await w.user('ana', B))).status, 404);
  // Repeal between pages: the next application does not reuse the cursor's authorization.
  const first = checked(await w.req('GET', '/v1/compute-pools?limit=1', bob), 'ComputePoolPage');
  assert.ok(!Buffer.from(first.nextCursor, 'base64url').toString('utf8').includes('pool-'));
  assert.equal((await w.req('GET', `/v1/engines?cursor=${first.nextCursor}`, bob)).status, 400);
  assert.equal((await w.req('GET', `/v1/compute-pools?cursor=${first.nextCursor}`, ana)).status, 400);
  await w.testDb.admin.query("UPDATE fundacao.policies SET expires_at = $2 WHERE tenant_id = $1 AND policy_id = 'bob-one-pool'", [A, w.clock.current]);
  assert.deepEqual(checked(await w.req('GET', `/v1/compute-pools?cursor=${first.nextCursor}`, bob), 'ComputePoolPage').items, []);
  assert.equal((await w.req('POST', '/v1/compute-pools', ana, { body: {} })).status, 400);
  assert.deepEqual(w.unexpected, []);
});
