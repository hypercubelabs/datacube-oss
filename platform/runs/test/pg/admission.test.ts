// Admission (POST /v1/runs and internal submission) with PostgreSQL: server spec, idempotence, politics, limits 429.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { digest, isValid } from '@datacube/contracts-ts';
import { A, B, WS, buildWorld, identityOf, must, refused } from './world.ts';
import type { World } from './world.ts';
import { adminContext, publishFunction, requestFor, testBudget } from '../../src/testing.ts';

let w: World;
before(async () => { w = await buildWorld(); });
after(async () => { await w.close(); });

const ana = () => identityOf(A, 'ana');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sqlOne = async (tenant: string, sql: string, values: unknown[] = []): Promise<any[]> => (await w.app.withTenant(tenant, s => s.query(sql, values))).rows;
const count = async (tenant: string, sql: string, values: unknown[] = []): Promise<number> => (await sqlOne(tenant, sql, values))[0]!.n;

test('submit: 202 with Run Queued, server mounted spec and saved only with what the server decided', async () => {
  const who = ana();
  const run = await w.accepted(A, 'adm-1', { parameters: { n: { type: 'integer', value: '10' } } }, who);
  assert.ok(isValid('Run', run));
  assert.deepEqual([run.state, run.revision, run.attemptIds, run.activeAttemptId], ['queued', 2, [], null]);
  assert.equal(run.ref.tenantId, A);
  const row = (await sqlOne(A, 'SELECT spec, spec_digest, subject_id, engine_id, pool_id, state FROM fundacao.runs WHERE run_id = $1', [run.ref.id]))[0]!;
  assert.equal(row.spec_digest, run.specDigest);
  assert.equal(digest(row.spec), run.specDigest);
  assert.ok(isValid('ExecutionSpec', row.spec));
  assert.deepEqual([row.subject_id, row.engine_id, row.pool_id], ['ana', 'python-sandbox', 'pool-default']);
  // Main and political come from the server, not the body; the version of the policy is the current one.
  assert.deepEqual(row.spec.principal, who.principal);
  assert.match(row.spec.policyVersion, /^pv[a-f0-9]{16}$/);
  assert.equal(row.spec.engineCapability, 'python');
  assert.equal(row.spec.idempotencyKey, 'adm-1');
  assert.deepEqual([row.spec.secrets, row.spec.outputs, row.spec.externalEffects], [[], [], 'forbidden']);
  // The digest of runtime in spec is that of the image of the adapter, and that of the code is that of the published definition.
  const art = (await sqlOne(A, "SELECT manifest ->> 'digest' AS d FROM fundacao.artifacts WHERE artifact_id = 'fn-sum'"))[0]!;
  assert.equal(row.spec.definitionDigest, art.d);
  assert.match(row.spec.runtimeDigest, /^sha256:c00fc7b4/);
  // Two events in the outbox (accepted and Queued) and the audit of admission, in the same transaction.
  const events = await sqlOne(A, 'SELECT event_type FROM fundacao.outbox WHERE aggregate_id = $1 ORDER BY sequence', [run.ref.id]);
  assert.deepEqual(events.map(e => e.event_type), ['run.accepted', 'run.queued']);
  assert.equal(await count(A, "SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'run.submit' AND resource_id = $1 AND decision = 'allowed'", [run.ref.id]), 1);
});

test('idempotence: same key and even payload returns the same run; different payload is 409; goes per subject', async () => {
  const first = await w.accepted(A, 'idem-1');
  const again = must(await w.submit(A, 'idem-1'));
  assert.equal(again.replay, true);
  assert.equal(again.run.ref.id, first.ref.id);
  await refused(w.submit(A, 'idem-1', { parameters: { n: { type: 'integer', value: '2' } } }), 409, 'idempotency_conflict');
  // Another subject with the same key is another scope: it creates another run.
  const other = identityOf(A, 'dana');
  const second = must(await w.submit(A, 'idem-1', {}, other));
  assert.equal(second.replay, false);
  assert.notEqual(second.run.ref.id, first.ref.id);
  assert.equal(await count(A, "SELECT count(*)::int AS n FROM fundacao.runs WHERE spec ->> 'idempotencyKey' = 'idem-1'"), 2);
});

test('policy: without rule is 403 (deny by default) and negative stays on track; notebook only with id rule', async () => {
  const stranger = identityOf(A, 'bob', { groups: ['outsiders'] });
  const before = await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs');
  await refused(w.submit(A, 'pol-1', {}, stranger), 403, 'forbidden');
  assert.equal(await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs'), before);
  const denied = await sqlOne(A, "SELECT decision FROM fundacao.audit WHERE operation = 'policy.check' AND subject_id = 'bob'");
  assert.deepEqual(denied.map(r => r.decision), ['denied']);
  // fn-other (notebook) has a rule by id; another notebook would not exist for anyone who can.
  const ok = must(await w.submit(A, 'pol-2', { definition: w.tenants[A]!.other }));
  assert.equal(ok.run.state, 'queued');
});

test('scope: reference of another tenant or workspace is 403, registered, and creates nothing', async () => {
  const before = await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs');
  const foreign = { ...w.tenants[A]!.sum, tenantId: B };
  await refused(w.submit(A, 'esc-1', { definition: foreign }), 403, 'forbidden');
  await refused(w.submit(A, 'esc-2', { definition: { ...w.tenants[A]!.sum, workspaceId: 'ws-2' } }), 403, 'forbidden');
  await refused(w.submit(A, 'esc-3', { runtime: { ...w.tenants[A]!.seeded.runtime, tenantId: B } }), 403, 'forbidden');
  assert.equal(await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs'), before);
  const trail = await sqlOne(A, "SELECT payload_digest FROM fundacao.audit WHERE operation = 'run.submit' AND decision = 'denied'");
  assert.equal(trail.length, 3);
});

test('definition, runtime or engine missing: 404/422, never a run', async () => {
  const t = w.tenants[A]!;
  const ghost = { ...t.sum, id: 'fn-fantasma' };
  // No rule for nonexistent id? The group rule covers the whole kind: so the refusal is 404 after politics.
  await refused(w.submit(A, 'inex-1', { definition: ghost }), 404, 'not_found');
  await refused(w.submit(A, 'inex-2', { runtime: { ...t.seeded.runtime, id: 'python-9' } }), 404, 'not_found');
  await refused(w.submit(A, 'inex-3', { runtime: { ...t.seeded.runtime, kind: 'dataset' } }), 422, 'capability_unsupported');
  await refused(w.submit(A, 'inex-4', { definition: { ...t.sum, version: '99' } }), 404, 'not_found');
});

test('capacity: table and egress entries are 422 in an engine without reading or network; without pool ready is 409 (stopped) or 404 (invisible)', async () => {
  const t = w.tenants[A]!;
  const input = { resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id: 'ds', version: '1' }, snapshotId: 's1', digest: `sha256:${'1'.repeat(64)}` };
  // The engine declares reading and writing table (DAT-36): the input depends on the policy. No dataset read rule: 403.
  await refused(w.submit(A, 'cap-0', { inputs: [input] }), 403, 'forbidden');
  // In an engine that does not declare table reading, the input remains 422.
  await w.app.withTenant(A, s => s.query(`UPDATE fundacao.engines SET capabilities = jsonb_set(capabilities, '{tableOperations}', '[]') WHERE engine_id = 'python-sandbox'`));
  await refused(w.submit(A, 'cap-1', { inputs: [input] }), 422, 'capability_unsupported');
  await w.app.withTenant(A, s => s.query(`UPDATE fundacao.engines SET capabilities = jsonb_set(capabilities, '{tableOperations}', '["read","append","snapshot_cas"]') WHERE engine_id = 'python-sandbox'`));
  await refused(w.submit(A, 'cap-2', { budget: { ...testBudget, egressHosts: ['example.org'] } }), 422, 'capability_unsupported');
  await w.app.withTenant(A, s => s.query("UPDATE fundacao.compute_pools SET state = 'draining' WHERE pool_id = $1", [t.seeded.poolId]));
  // DAT-101 K-C (compute on demand): without live process the drainage ends in halt, and the request wakes the pool (starting) instead of the 409 of DAT-79.
  // The 409 continues to visible pool that cannot be woken; 404 when the subject does not see any engine pool.
  assert.equal((await w.accepted(A, 'cap-3')).state, 'queued');
  assert.equal((await w.testDb.admin.query('SELECT state FROM fundacao.compute_pools WHERE tenant_id = $1 AND pool_id = $2', [A, t.seeded.poolId])).rows[0]!.state, 'starting');
  // Auto stop at the time of request: the idle pool has started draining and the process is still alive. The request wakes the pool instead of 409.
  await w.app.withTenant(A, s => s.query(`INSERT INTO fundacao.compute_processes(tenant_id,workspace_id,process_id,pool_id,worker_id,generation,fingerprint,memory_bytes,state)
    VALUES ($1,$2,'proc-auto-stop',$3,'worker-1','g1','f',268435456,'ready')`, [A, WS, t.seeded.poolId]));
  await w.app.withTenant(A, s => s.query("UPDATE fundacao.compute_pools SET state = 'draining', stopped_reason = 'auto_stop' WHERE pool_id = $1", [t.seeded.poolId]));
  assert.equal((await w.accepted(A, 'cap-3b')).state, 'queued');
  assert.deepEqual({ ...(await w.testDb.admin.query('SELECT state, stopped_reason FROM fundacao.compute_pools WHERE tenant_id = $1 AND pool_id = $2', [A, t.seeded.poolId])).rows[0] }, { state: 'starting', stopped_reason: null });
  // Manual stop with live process remains 409: whoever stopped the pool decides when it comes back.
  await w.app.withTenant(A, s => s.query("UPDATE fundacao.compute_pools SET state = 'draining', stopped_reason = 'manual' WHERE pool_id = $1", [t.seeded.poolId]));
  await refused(w.submit(A, 'cap-3c'), 409, 'invalid_transition');
  await w.app.withTenant(A, s => s.query("UPDATE fundacao.compute_processes SET state = 'removed' WHERE process_id = 'proc-auto-stop'"));
  await w.app.withTenant(A, s => s.query("UPDATE fundacao.compute_pools SET state = 'ready', stopped_reason = NULL WHERE pool_id = $1", [t.seeded.poolId]));
  await w.app.withTenant(A, s => s.query("UPDATE fundacao.engines SET state = 'disabled' WHERE engine_id = 'python-sandbox'"));
  await refused(w.submit(A, 'cap-4'), 422, 'capability_unsupported');
  await w.app.withTenant(A, s => s.query("UPDATE fundacao.engines SET state = 'enabled' WHERE engine_id = 'python-sandbox'"));
});

test('budget: above the limit is 429, below the floor is 400, and nothing is created', async () => {
  const before = await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs');
  await refused(w.submit(A, 'orc-1', { budget: { ...testBudget, memoryBytes: 4 * 1024 ** 3 } }), 429, 'quota_exceeded');
  await refused(w.submit(A, 'orc-2', { budget: { ...testBudget, timeoutSeconds: 100_000 } }), 429, 'quota_exceeded');
  await refused(w.submit(A, 'orc-3', { budget: { ...testBudget, memoryBytes: 1024 } }), 400, 'invalid_schema');
  await refused(w.submit(A, 'orc-4', { parameters: { s: { type: 'string', value: 'x'.repeat(20_000) } } }), 429, 'quota_exceeded');
  assert.equal(await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs'), before);
});

test('the entire job needs to fit in the worker\'s entrance: refused on admission, before creating run or container', async () => {
  const before = await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs');
  const ctx = adminContext(A, WS);
  const refFor = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'action', id, version: '1' });
  // The source (up to 256 KiB characters in the artifact, 3 bytes each in UTF-8) already occupies a large part of the worker's input (1 MiB):
  // parameters that close the total above the limit are refused (429), even if it fits in the budget inputBytes.
  await w.app.withTenant(A, s => publishFunction(s, ctx, WS, { id: 'fn-fonte-media', source: '€'.repeat(200_000) }));
  const parameters = { texto: { type: 'string' as const, value: 'x'.repeat(600_000) } };
  await refused(w.submit(A, 'job-2', { definition: refFor('fn-fonte-media'), parameters, budget: { ...testBudget, inputBytes: 700_000 } }), 429, 'quota_exceeded');
  // The same request with small parameters fits.
  assert.equal((await w.accepted(A, 'job-3', { definition: refFor('fn-fonte-media') })).state, 'queued');
  // Two SecretRefs with the same id: the definition is invalid (see only one dictionary in the worker).
  await w.app.withTenant(A, s => publishFunction(s, ctx, WS, { id: 'fn-segredo-duplo', source: 'def main(p, s):\n    return 1\n', secrets: [{ provider: 'local', id: 'db', revision: '1' }, { provider: 'local', id: 'db', revision: '2' }] }));
  await refused(w.submit(A, 'job-4', { definition: refFor('fn-segredo-duplo') }), 422, 'capability_unsupported');
  assert.equal(await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs'), before + 1, 'only the request that fit created run');
});

test('admission limits: full pool queue and tenant pendants limit give 429; other tenant is not affected', async () => {
  // The pool accepts 5 in line; the tenant, 6 pending. Already there are run Queued from previous tests in A: fill until the pool denies.
  const queued = await count(A, "SELECT count(*)::int AS n FROM fundacao.runs WHERE state IN ('accepted', 'queued')");
  for (let i = queued; i < 5; i++) await w.accepted(A, `lim-${i}`);
  await refused(w.submit(A, 'lim-pool'), 429, 'quota_exceeded');
  // Increasing the pool is not enough when the tenant's limit (6 pendants) has already been hit.
  await w.app.withTenant(A, s => s.query('UPDATE fundacao.compute_pools SET max_queued_runs = 50'));
  await w.accepted(A, 'lim-tenant-1');
  await refused(w.submit(A, 'lim-tenant'), 429, 'quota_exceeded');
  // Tenant B has his own line and limits.
  const run = await w.accepted(B, 'lim-b-1');
  assert.equal(run.state, 'queued');
  assert.equal(run.ref.tenantId, B);
  // A 429 does not create run or receipt of idempotence: the same key can be sent back later.
  assert.equal(await count(A, "SELECT count(*)::int AS n FROM fundacao.idempotency WHERE key IN ('lim-pool', 'lim-tenant')"), 0);
});

test('tenant B never sees the run, artifacts or the idempotency of A (RLS)', async () => {
  const a = await count(A, 'SELECT count(*)::int AS n FROM fundacao.runs');
  const b = await count(B, 'SELECT count(*)::int AS n FROM fundacao.runs');
  assert.ok(a > b && b >= 1);
  const mine = (await sqlOne(A, 'SELECT run_id FROM fundacao.runs LIMIT 1'))[0]!;
  assert.equal((await sqlOne(B, 'SELECT 1 FROM fundacao.runs WHERE run_id = $1', [mine.run_id])).length, 0);
});

test('requestFor assembles the contract request: the client only sends references, parameters and budget', () => {
  const request = requestFor(w.tenants[A]!.sum, w.tenants[A]!.seeded.runtime);
  assert.deepEqual(Object.keys(request).sort(), ['budget', 'definition', 'inputs', 'parameters', 'runtime']);
  assert.ok(isValid('ExecutionRequest', request));
});
