// API execution routes with real PostgreSQL and IdP test: contract, Problem Details, internal routes only for service,
// idempotence, ETag, HTTP fencing and tenant isolation.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { Lease, Run, SnapshotCommit } from '@datacube/contracts-ts';
import { A, B, WS, buildRunsWorld } from './runs-world.ts';
import type { RunsWorld } from './runs-world.ts';
import { adminContext, requestFor } from '@datacube/runs/testing';
import { publishPolicy } from '@datacube/policy';

let w: RunsWorld;
before(async () => {
  w = await buildRunsWorld();
  await w.testDb.admin.query('UPDATE fundacao.compute_pools SET max_queued_runs = 100, max_concurrent_runs = 10');
});
after(async () => {
  assert.deepEqual(w.unexpected, [], 'no unexpected 5xx error');
  await w.close();
});

const D = `sha256:${'d'.repeat(64)}`;
const body = (tenant = A) => requestFor({ tenantId: tenant, workspaceId: WS, kind: 'action', id: 'fn-sum', version: '1' }, w.seeded[tenant]!.runtime, { budget: { timeoutSeconds: 60 } });
const idem = (key: string, extra: Record<string, string> = {}) => ({ 'idempotency-key': key, ...extra });
const submit = async (key: string, token?: string, payload: unknown = body()) => w.req('POST', '/v1/runs', token ?? await w.user('ana'), { body: payload, headers: idem(key) });
const problem = (reply: { status: number; body: any; headers: Record<string, any> }, status: number, code: string) => {
  assert.equal(reply.status, status, JSON.stringify(reply.body));
  assert.match(String(reply.headers['content-type']), /^application\/problem\+json/);
  assert.ok(isValid('Problem', reply.body), JSON.stringify(reply.body));
  assert.equal(reply.body.code, code);
  assert.equal(reply.body.requestId, reply.headers['x-request-id']);
};
/** Take out the line what previous tests left, so the clan can get exactly the run of the test. */
const drain = () => w.testDb.admin.query("UPDATE fundacao.runs SET state = 'canceled', finished_at = clock_timestamp() WHERE state = 'queued'");
const claim = (tenant = A) => w.app.withTenant(tenant, s => w.runs.claim(s, { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, { requestId: 'req-claim' }));
const heartbeatUrl = (id: string) => `/v1/internal/runs/${id}/heartbeat`;
const commitBody = (run: Run, attemptId: string, fencingToken: number, key: string): SnapshotCommit => ({
  dataset: { tenantId: run.ref.tenantId, workspaceId: WS, kind: 'run', id: run.ref.id, version: '1' }, expectedSnapshotId: null, newSnapshotId: attemptId, metadataDigest: D,
  runId: run.ref.id, attemptId, fencingToken, idempotencyKey: key, validatedOutputDigest: D,
});

test('POST /v1/runs: 202 with Location and ETag, Run of contract in queued; same key repeats; other payload is 409', async () => {
  const reply = await submit('api-1');
  assert.equal(reply.status, 202, reply.raw);
  assert.ok(isValid('Run', reply.body));
  assert.deepEqual([reply.body.state, reply.body.ref.tenantId, reply.body.revision], ['queued', A, 2]);
  assert.equal(reply.headers.location, `/v1/runs/${reply.body.ref.id}`);
  assert.equal(reply.headers.etag, `"${reply.body.revision}"`);
  assert.equal(reply.headers['cache-control'], 'no-store');
  const again = await submit('api-1');
  assert.deepEqual([again.status, again.body.ref.id], [202, reply.body.ref.id]);
  problem(await submit('api-1', undefined, { ...body(), parameters: { n: { type: 'integer', value: '3' } } }), 409, 'idempotency_conflict');
});

test('POST /v1/runs: client does not choose image, command, tenant, main or secrets; invalid headers and body are 400', async () => {
  const ana = await w.user('ana');
  for (const extra of [{ image: 'evil' }, { command: ['sh'] }, { mounts: ['/'] }, { flags: ['--privileged'] }, { principal: { subjectId: 'root' } }, { tenantId: B }, { secrets: [] }]) {
    problem(await submit(`api-bad-${Object.keys(extra)[0]}`, ana, { ...body(), ...extra }), 400, 'invalid_schema');
  }
  problem(await w.req('POST', '/v1/runs', ana, { body: body() }), 400, 'invalid_schema'); // without Idempotency-Key
  problem(await w.req('POST', '/v1/runs', ana, { body: body(), headers: idem('x'.repeat(129)) }), 400, 'invalid_schema');
  problem(await w.req('POST', '/v1/runs', ana, { body: '{não é json', headers: idem('api-json') }), 400, 'invalid_schema');
  problem(await w.req('POST', '/v1/runs', ana, { body: {}, headers: idem('api-vazio') }), 400, 'invalid_schema');
  problem(await submit('api-ref', ana, { ...body(), definition: { ...body().definition, tenantId: B } }), 403, 'forbidden');
  problem(await submit('api-unk', ana, { ...body(), definition: { ...body().definition, id: 'fn-nao-existe' } }), 404, 'not_found');
  problem(await submit('api-bob', await w.user('bob')), 403, 'forbidden');
});

test('authentication: no invalid token or token is 401; no execution route accepts anonymous', async () => {
  const run = (await submit('api-auth')).body as Run;
  for (const [method, url] of [['GET', `/v1/runs/${run.ref.id}`], ['POST', '/v1/runs'], ['POST', `/v1/runs/${run.ref.id}/cancel`], ['GET', `/v1/runs/${run.ref.id}/attempts/x`], ['GET', '/v1/engines/python-sandbox/capabilities'], ['GET', '/v1/compute-pools/pool-default'], ['POST', '/v1/internal/engines/python-sandbox/submit'], ['POST', heartbeatUrl(run.ref.id)], ['POST', `/v1/internal/runs/${run.ref.id}/commit`]] as const) {
    problem(await w.req(method, url, null), 401, 'unauthenticated');
    problem(await w.req(method, url, 'token.invalido.xx'), 401, 'unauthenticated');
  }
});

test('GET /v1/runs/{id}: the owner reads with ETag; another user and other tenant receive 404; invalid id is 400', async () => {
  const run = (await submit('api-get')).body as Run;
  const mine = await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('ana'));
  assert.equal(mine.status, 200);
  assert.deepEqual([mine.body.ref.id, mine.headers.etag], [run.ref.id, `"${run.revision}"`]);
  problem(await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('carol')), 404, 'not_found');
  problem(await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('bob')), 404, 'not_found');
  problem(await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('ana', B)), 404, 'not_found');
  problem(await w.req('GET', '/v1/runs/nao-existe', await w.user('ana')), 404, 'not_found');
  problem(await w.req('GET', '/v1/runs/espa%C3%A7o%20ruim', await w.user('ana')), 400, 'invalid_schema');
});

test('POST /v1/runs/{id}/cancel: requires Idempotency-Key and If-Match; old ETag is 409; success is 202 with run cancelled', async () => {
  const run = (await submit('api-cancel')).body as Run;
  const ana = await w.user('ana');
  const url = `/v1/runs/${run.ref.id}/cancel`;
  const payload = { reason: 'user', expectedRevision: run.revision };
  problem(await w.req('POST', url, ana, { body: payload, headers: { 'if-match': `"${run.revision}"` } }), 400, 'invalid_schema');
  problem(await w.req('POST', url, ana, { body: payload, headers: idem('api-cancel-1') }), 400, 'invalid_schema');
  problem(await w.req('POST', url, ana, { body: payload, headers: idem('api-cancel-1', { 'if-match': 'sem-aspas' }) }), 400, 'invalid_schema');
  problem(await w.req('POST', url, ana, { body: { reason: 'user' }, headers: idem('api-cancel-1', { 'if-match': `"${run.revision}"` }) }), 400, 'invalid_schema');
  problem(await w.req('POST', url, ana, { body: payload, headers: idem('api-cancel-2', { 'if-match': '"1"' }) }), 409, 'revision_conflict');
  problem(await w.req('POST', url, await w.user('carol'), { body: payload, headers: idem('api-cancel-3', { 'if-match': `"${run.revision}"` }) }), 404, 'not_found');
  const ok = await w.req('POST', url, ana, { body: payload, headers: idem('api-cancel-4', { 'if-match': `"${run.revision}"` }) });
  assert.equal(ok.status, 202, ok.raw);
  assert.deepEqual([ok.body.state, ok.headers.location], ['canceled', `/v1/runs/${run.ref.id}`]);
  assert.equal(ok.headers.etag, `"${ok.body.revision}"`);
  problem(await w.req('POST', url, ana, { body: { reason: 'user', expectedRevision: ok.body.revision }, headers: idem('api-cancel-5', { 'if-match': `"${ok.body.revision}"` }) }), 409, 'invalid_transition');
});

test('try readings, engine and pool: contract, ETag and policy', async () => {
  await drain();
  const run = (await submit('api-read')).body as Run;
  const c = (await claim())!;
  const ana = await w.user('ana');
  const attempt = await w.req('GET', `/v1/runs/${run.ref.id}/attempts/${c.attempt.id}`, ana);
  assert.equal(attempt.status, 200, attempt.raw);
  assert.ok(isValid('Attempt', attempt.body));
  assert.deepEqual([attempt.body.number, attempt.body.lease.fencingToken, attempt.body.partialArtifacts], [1, 1, []]);
  assert.match(attempt.headers.etag, /^"[a-f0-9]{24}"$/);
  problem(await w.req('GET', `/v1/runs/${run.ref.id}/attempts/outra`, ana), 404, 'not_found');
  const engine = await w.req('GET', '/v1/engines/python-sandbox/capabilities', ana);
  assert.equal(engine.status, 200, engine.raw);
  assert.ok(isValid('EngineAdapter', engine.body));
  assert.deepEqual([engine.body.dialect, engine.body.isolation, engine.headers.etag], ['python', 'sandbox', '"1"']);
  const pool = await w.req('GET', '/v1/compute-pools/pool-default', ana);
  assert.equal(pool.status, 200, pool.raw);
  assert.ok(isValid('ComputePool', pool.body));
  problem(await w.req('GET', '/v1/engines/python-sandbox/capabilities', await w.user('bob')), 403, 'forbidden');
  problem(await w.req('GET', '/v1/compute-pools/pool-default', await w.user('bob')), 404, 'not_found');
  problem(await w.req('GET', '/v1/compute-pools/nao-existe', ana), 404, 'not_found');
  await w.app.withTenant(A, s => w.runs.finish(s, { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, WS, run.ref.id, { attemptId: c.attempt.id, fencingToken: 1, outcome: 'user_error' }, { requestId: 'r' }));
});

test('internal routes: only service account; common user receives 403 before any body validation', async () => {
  const ana = await w.user('ana');
  for (const url of ['/v1/internal/engines/python-sandbox/submit', '/v1/internal/runs/qualquer/heartbeat', '/v1/internal/runs/qualquer/commit']) {
    problem(await w.req('POST', url, ana, { body: {}, headers: idem('int-user') }), 403, 'forbidden');
    problem(await w.req('POST', url, await w.user('bob'), { body: { lixo: true }, headers: idem('int-user') }), 403, 'forbidden');
  }
  // Invalid body service: 400 (you have already passed the caller check).
  problem(await w.req('POST', '/v1/internal/runs/qualquer/heartbeat', await w.service(), { body: {} }), 400, 'invalid_schema');
  problem(await w.req('POST', '/v1/internal/runs/qualquer/commit', await w.service(), { body: {}, headers: idem('int-svc') }), 400, 'invalid_schema');
  problem(await w.req('POST', '/v1/internal/engines/python-sandbox/submit', await w.service(), { body: {} }), 400, 'invalid_schema');
});

test('internal submission: the service forwards the server mounted spec (with delegation); tampered spec is refused', async () => {
  const run = (await submit('int-base')).body as Run;
  const spec = (await w.testDb.admin.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [run.ref.id])).rows[0].spec;
  const svc = await w.service();
  const url = '/v1/internal/engines/python-sandbox/submit';
  // Without delegation the Principal is the account of service, different from that in the spec: 403.
  problem(await w.req('POST', url, svc, { body: { ...spec, idempotencyKey: 'int-1' }, headers: idem('int-1') }), 403, 'forbidden');
  // With delegation (sub = ana, act = service) the Main is that of the ana + service, and the effective permission is the intersection.
  const delegated = await w.token({ sub: 'ana', tenant: A, scope: 'datacube.internal', actor: 'svc-dispatcher' });
  const exp = JSON.parse(Buffer.from(delegated.split('.')[1]!, 'base64url').toString()).exp as number;
  const principal = { ...spec.principal, delegatedSubjectId: 'svc-dispatcher', sessionExpiresAt: new Date(exp * 1000).toISOString() };
  const send = (patch: Record<string, unknown>, key: string, headers: Record<string, string> = {}) => w.req('POST', url, delegated, { body: { ...spec, principal, idempotencyKey: key, ...patch }, headers: idem(key, headers) });
  problem(await send({}, 'int-2'), 403, 'forbidden'); // service cannot perform actions yet
  await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'svc-execute', workspaceId: WS, subject: { kind: 'service', id: 'svc-dispatcher' }, resource: { kind: 'action' }, operations: ['execute'] }));
  await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'svc-use-pool', workspaceId: WS, subject: { kind: 'service', id: 'svc-dispatcher' }, resource: { kind: 'compute_pool' }, operations: ['read','execute'] }));
  // The policy version has changed: the old spec differs from what the server now mounts.
  problem(await send({}, 'int-3'), 400, 'invalid_schema');
  const currentVersion = (await w.req('GET', '/v1/session', await w.user('ana'))).body.policyVersion as string;
  const ok = await send({ policyVersion: currentVersion }, 'int-4');
  assert.equal(ok.status, 202, ok.raw);
  assert.ok(isValid('Run', ok.body));
  assert.equal(ok.headers.location, `/v1/runs/${ok.body.ref.id}`);
  assert.equal(ok.body.state, 'queued');
  assert.deepEqual((await send({ policyVersion: currentVersion }, 'int-4')).body.ref.id, ok.body.ref.id, 'Same key, same spec: same run');
  // Adulterations: budget above the limit, secrets, external effects, engine, engine review and unknown digest.
  // The budget is the service request and passes through the same limits of the customer's admission.
  problem(await send({ policyVersion: currentVersion, budget: { ...spec.budget, memoryBytes: 4 * 1024 ** 3 } }, 'int-5'), 429, 'quota_exceeded');
  problem(await send({ policyVersion: currentVersion, secrets: [{ provider: 'local', id: 'extra', revision: '1' }] }, 'int-6'), 400, 'invalid_schema');
  problem(await send({ policyVersion: currentVersion, externalEffects: 'idempotent_adapter' }, 'int-7'), 400, 'invalid_schema');
  problem(await send({ policyVersion: currentVersion }, 'int-8', { 'if-match': '"9"' }), 409, 'revision_conflict');
  problem(await w.req('POST', '/v1/internal/engines/outro-motor/submit', delegated, { body: { ...spec, principal, idempotencyKey: 'int-9', policyVersion: currentVersion }, headers: idem('int-9') }), 422, 'capability_unsupported');
  problem(await send({ policyVersion: currentVersion, definitionDigest: `sha256:${'7'.repeat(64)}` }, 'int-10'), 404, 'not_found');
});

test('heartbeat and commit by HTTP: renewed lease, run running, receipt 201; the old worker (minor fencing) does not confirm', async () => {
  await drain();
  const run = (await submit('hb-1')).body as Run;
  const c1 = (await claim())!;
  assert.equal(c1.run.ref.id, run.ref.id);
  const svc = await w.service();
  const lease = c1.attempt.lease;
  const beat = await w.req('POST', heartbeatUrl(run.ref.id), svc, { body: lease });
  assert.equal(beat.status, 201, beat.raw);
  assert.ok(isValid('Lease', beat.body));
  assert.equal(Date.parse(beat.body.expiresAt) - w.clock.current.getTime(), 30_000);
  const state = await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('ana'));
  assert.equal(state.body.state, 'running');
  assert.equal(beat.headers.etag, state.headers.etag);
  // Another subject's service does not renew the attempt; token of another tenant nor sees it.
  problem(await w.req('POST', heartbeatUrl(run.ref.id), await w.service('svc-other'), { body: lease }), 403, 'forbidden');
  problem(await w.req('POST', heartbeatUrl(run.ref.id), await w.service('svc-dispatcher', B), { body: lease }), 404, 'not_found');
  problem(await w.req('POST', heartbeatUrl(run.ref.id), svc, { body: { ...lease, fencingToken: 7 } }), 409, 'fence_stale');
  problem(await w.req('POST', heartbeatUrl('outro-run'), svc, { body: lease }), 400, 'invalid_schema');
  problem(await w.req('POST', heartbeatUrl(run.ref.id), svc, { body: lease, headers: { 'if-match': '"1"' } }), 409, 'revision_conflict');

  // Worker dies: the lease wins, the reconciler creates attempt 2 (fencing 2) and another worker concludes.
  w.advance(31);
  problem(await w.req('POST', heartbeatUrl(run.ref.id), svc, { body: lease }), 409, 'lease_expired');
  const report = await w.app.withTenant(A, s => w.runs.reconcile(s, { requestId: 'rc' }));
  assert.deepEqual([report.expired, report.retried], [1, 1]);
  const c2 = (await claim())!;
  assert.deepEqual([c2.attempt.number, c2.attempt.lease.fencingToken], [2, 2]);
  assert.equal((await w.req('POST', heartbeatUrl(run.ref.id), svc, { body: c2.attempt.lease })).status, 201);
  // The old one comes back and tries everything: nothing goes by.
  problem(await w.req('POST', heartbeatUrl(run.ref.id), svc, { body: lease }), 409, 'fence_stale');
  problem(await w.req('POST', `/v1/internal/runs/${run.ref.id}/commit`, svc, { body: commitBody(run, c1.attempt.id, 1, 'hb-old'), headers: idem('hb-old') }), 409, 'lease_expired');
  problem(await w.req('POST', `/v1/internal/runs/${run.ref.id}/commit`, svc, { body: commitBody(run, c2.attempt.id, 1, 'hb-old2'), headers: idem('hb-old2') }), 409, 'fence_stale');
  problem(await w.req('POST', `/v1/internal/runs/${run.ref.id}/commit`, svc, { body: commitBody(run, c2.attempt.id, 2, 'outra-chave'), headers: idem('hb-hdr') }), 400, 'invalid_schema');
  assert.equal((await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('ana'))).body.receipt, undefined);
  const done = await w.req('POST', `/v1/internal/runs/${run.ref.id}/commit`, svc, { body: commitBody(run, c2.attempt.id, 2, 'hb-ok'), headers: idem('hb-ok') });
  assert.equal(done.status, 201, done.raw);
  assert.ok(isValid('CommitReceipt', done.body));
  assert.deepEqual([done.body.fencingToken, done.body.attemptId, done.body.outputs, done.body.idempotencyKey], [2, c2.attempt.id, [], 'hb-ok']);
  const replay = await w.req('POST', `/v1/internal/runs/${run.ref.id}/commit`, svc, { body: commitBody(run, c2.attempt.id, 2, 'hb-ok'), headers: idem('hb-ok') });
  assert.deepEqual([replay.status, replay.body.id], [201, done.body.id]);
  const final = await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('ana'));
  assert.deepEqual([final.body.state, final.body.receipt.id, final.body.attemptIds.length], ['succeeded', done.body.id, 2]);
  // Asking to publish a real dataset snapshot is still 422 (DAT-36): no partial receipt.
  await drain();
  const second = (await submit('hb-2')).body as Run;
  const c3 = (await claim())!;
  await w.req('POST', heartbeatUrl(second.ref.id), svc, { body: c3.attempt.lease });
  const dataset = { ...commitBody(second, c3.attempt.id, 1, 'hb-ds'), dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: 'ds-1', version: '1' }, expectedSnapshotId: 's0' };
  problem(await w.req('POST', `/v1/internal/runs/${second.ref.id}/commit`, svc, { body: dataset, headers: idem('hb-ds') }), 422, 'capability_unsupported');
  assert.equal((await w.req('GET', `/v1/runs/${second.ref.id}`, await w.user('ana'))).body.receipt, undefined);
});

test('cancellation with active worker: the following heartbeat is 409 invalid_transition and the commit also', async () => {
  await drain();
  const run = (await submit('hb-cancel')).body as Run;
  const c = (await claim())!;
  const svc = await w.service();
  assert.equal((await w.req('POST', heartbeatUrl(run.ref.id), svc, { body: c.attempt.lease })).status, 201);
  const current = (await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('ana'))).body as Run;
  const cancelled = await w.req('POST', `/v1/runs/${run.ref.id}/cancel`, await w.user('ana'), { body: { reason: 'user', expectedRevision: current.revision }, headers: idem('hb-cancel-1', { 'if-match': `"${current.revision}"` }) });
  assert.deepEqual([cancelled.status, cancelled.body.state], [202, 'cancel_requested']);
  problem(await w.req('POST', heartbeatUrl(run.ref.id), svc, { body: c.attempt.lease }), 409, 'invalid_transition');
  problem(await w.req('POST', `/v1/internal/runs/${run.ref.id}/commit`, svc, { body: commitBody(run, c.attempt.id, 1, 'hb-cancel-c'), headers: idem('hb-cancel-c') }), 409, 'invalid_transition');
  await w.app.withTenant(A, s => w.runs.finish(s, { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, WS, run.ref.id, { attemptId: c.attempt.id, fencingToken: 1, outcome: 'canceled' }, { requestId: 'r' }));
  assert.equal((await w.req('GET', `/v1/runs/${run.ref.id}`, await w.user('ana'))).body.state, 'canceled');
});

test('Tenant B doesn\'t see or touch anything from A, and error responses never leak SQL, paths or secrets', async () => {
  await drain();
  const run = (await submit('iso-1')).body as Run;
  const c = (await claim())!;
  const lease: Lease = c.attempt.lease;
  const bob = await w.user('ana', B);
  for (const reply of [
    await w.req('GET', `/v1/runs/${run.ref.id}`, bob),
    await w.req('GET', `/v1/runs/${run.ref.id}/attempts/${c.attempt.id}`, bob),
    await w.req('POST', heartbeatUrl(run.ref.id), await w.service('svc-dispatcher', B), { body: lease }),
    await w.req('POST', `/v1/internal/runs/${run.ref.id}/commit`, await w.service('svc-dispatcher', B), { body: commitBody(run, c.attempt.id, 1, 'iso-c'), headers: idem('iso-c') }),
  ]) {
    assert.equal(reply.status, 404, reply.raw);
    for (const leak of ['fundacao', 'SELECT', 'tenant-a', 'postgres', 'at node:']) assert.ok(!reply.raw.includes(leak), `${leak} vazou: ${reply.raw}`);
  }
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.runs WHERE tenant_id = 'tenant-b'")).rows[0].n, 0);
  await w.app.withTenant(A, s => w.runs.finish(s, { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, WS, run.ref.id, { attemptId: c.attempt.id, fencingToken: 1, outcome: 'user_error' }, { requestId: 'r' }));
});
