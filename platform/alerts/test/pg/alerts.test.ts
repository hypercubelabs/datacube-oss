// Focal test of contract, identity, isolation and integrity. Real postgreSQL, no dispatcher Docker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Denied, unwrap } from '@datacube/catalog';
import { digest } from '@datacube/contracts-ts';
import type { AlertRequest, SnapshotCommit } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership, revokeMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { getArtifact } from '@datacube/runs';
import { publishPolicy } from '@datacube/policy';
import { buildApp } from '../../../api/src/app.ts';
import alertsModule from '../../../api/src/modules/alerts.ts';
import jobsModule from '../../../api/src/modules/jobs.ts';
import { buildWorld, A, B, WS, identityOf, ordersSchema, ctx, worker } from '../../../queries/test/pg/world.ts';
import { createAlertsService } from '../../src/index.ts';
import { createJobScanner, createJobsScheduler } from '../../../jobs/src/index.ts';
import type { Schedulable } from '../../../jobs/src/index.ts';
import pg from 'pg';

test('alert set: run of the owner, competition, history, pause, RLS and repeal', async () => {
  const w = await buildWorld();
  const idp = await TestIdp.start();
  const unexpected: unknown[] = [];
  const scanner = createJobScanner({ connectionString: w.runs.testDb.systemUrl });
  const system = new pg.Pool({ connectionString: w.runs.testDb.systemUrl, max: 1 });
  const service = createAlertsService({ policy: { versionKey: w.policyKey }, queries: w.queries, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
  const schedulables: Schedulable[] = [];
  const scheduler = createJobsScheduler({ db: w.app, scanner, schedulables, now: () => w.clock.current, onError: error => unexpected.push(error) });
  const fastify = buildApp({ modules: [alertsModule, jobsModule], context: { readiness: [], db: w.app, runs: w.runs.runs, alerts: service, schedulables,
    security: { identity: createIdentityService({ config: idp.config() }), policy: { versionKey: w.policyKey }, catalog: w.catalog, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: w.policyKey }) } }, onError: error => unexpected.push(error) });
  try {
    await fastify.ready();
    assert.deepEqual(schedulables.map(item => item.kind), ['alerts', 'jobs']);
    const dataset = await w.dataset(A, 'Pedidos', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, async s => {
      for (const subject of ['ana', 'bia']) await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: subject, subjectKind: 'human', groups: ['analysts'] });
    });
    // The SQL is from the alert, as in the reference: the request does not point to saved query.
    const body: AlertRequest = { name: 'Contagem', sql: 'SELECT 3 AS n', parameters: {},
      budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 }, condition: { column: 'n', operator: '>', value: { type: 'integer', value: '2' } }, schedule: { startAt: w.clock.current.toISOString(), intervalSeconds: 60 } };
    const token = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read' });
    const bia = await idp.token({ sub: 'bia', tenant: A, scope: 'datacube.read' });
    const call = async (method: 'GET' | 'POST', url: string, payload?: unknown, bearer = token, headers: Record<string, string> = {}) => fastify.inject({ method, url, headers: { authorization: `Bearer ${bearer}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
    for (const [method, url] of [['GET', '/v1/alerts'], ['GET', '/v1/alerts/a'], ['GET', '/v1/alerts/a/history'], ['POST', '/v1/alerts'], ['POST', '/v1/alerts:preview'], ['POST', '/v1/alerts/a/evaluations'], ['POST', '/v1/alerts/a/pause'], ['POST', '/v1/alerts/a/resume']] as const)
      assert.equal((await fastify.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) })).statusCode, 401);
    assert.equal((await call('POST', '/v1/alerts', body)).statusCode, 400);
    assert.equal((await call('POST', '/v1/alerts', { ...body, query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'total', version: '1' } }, token, { 'idempotency-key': 'invalid' })).statusCode, 400);
    // Editor Run all before the alert exists: 202 with Run; the same SQL reuses the same internal query.
    const preview = await call('POST', '/v1/alerts:preview', { sql: 'SELECT 3 AS n' }, token, { 'idempotency-key': 'preview-1' });
    assert.equal(preview.statusCode, 202, preview.body);
    assert.equal(preview.json().state, 'queued');
    const again = await call('POST', '/v1/alerts:preview', { sql: 'SELECT 3 AS n' }, token, { 'idempotency-key': 'preview-2' });
    assert.equal(again.statusCode, 202);
    assert.equal(Number((await w.runs.testDb.admin.query("SELECT count(*) AS n FROM transformacao.queries WHERE query_id LIKE 'sample-alert-preview-%'")).rows[0]!.n), 1);
    // The runes of the previous one are not evaluated by anyone: they leave the queue so as not to confuse the evaluations below.
    for (const run of [preview.json(), again.json()]) await w.app.withTenant(A, s => w.runs.runs.cancel(s, identityOf(A, 'ana'), run.ref.id, { reason: 'user', expectedRevision: run.revision }, { ...ctx, key: `cancel-${run.ref.id}`, ifMatch: run.revision }));
    const first = await call('POST', '/v1/alerts', body, token, { 'idempotency-key': 'create' });
    assert.equal(first.statusCode, 201, first.body);
    const alert = first.json();
    assert.equal(alert.sql, 'SELECT 3 AS n');
    assert.match(alert.query.id, /^sample-alert-/);
    const pinnedRef = alert.query;
    // The internal query is not user consultation: outside Queries/Drafts and without new version by the public API.
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => w.queries.list(s, identityOf(A, 'ana'), {}, ctx))).items.map(item => item.ref.id).filter(id => id.startsWith('sample-')), []);
    await assert.rejects(w.app.withTenant(A, s => w.queries.saveVersion(s, identityOf(A, 'ana'), pinnedRef.id, { queryId: pinnedRef.id, sql: 'SELECT 9 AS n', dialect: 'duckdb', parameters: null }, 1, 'query-2', ctx)), /invalid_schema/);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bia-alert-view', workspaceId: WS, subject: { kind: 'human', id: 'bia' }, resource: { kind: 'automation', id: alert.ref.id }, operations: ['read'] }));
    const url = `/v1/alerts/${alert.ref.id}`;
    assert.equal(first.headers.etag, '"1"');
    assert.deepEqual((await call('POST', '/v1/alerts', body, token, { 'idempotency-key': 'create' })).json(), alert);
    assert.equal((await call('POST', '/v1/alerts', { ...body, name: 'Outra' }, token, { 'idempotency-key': 'create' })).statusCode, 409);
    assert.equal((await call('GET', '/v1/alerts?limit=1')).json().items.length, 1);
    assert.equal((await call('GET', '/v1/alerts?limit=101')).statusCode, 400);
    assert.equal((await call('POST', `${url}/pause`, {}, bia, { 'idempotency-key': 'bia', 'if-match': '"1"' })).statusCode, 403);
    assert.deepEqual(await scanner.tenants(w.clock.current), [A]);
    await assert.rejects(system.query('SELECT spec FROM acoes.automations'), /permission denied/);
    await assert.rejects(system.query('SELECT run_id FROM acoes.alert_history'), /permission denied/);
    // Two instances of scheduler on the same database: an admission and a history.
    await Promise.all([scheduler.tick(), w.app.withTenant(A, s => service.tick(s, ctx))]);
    let history = unwrap(await w.app.withTenant(A, s => service.history(s, identityOf(A, 'ana'), alert.ref.id, {}, ctx)));
    assert.equal(history.items.length, 1);
    const runId = history.items[0]!.run!.id;
    const spec = (await w.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1', [runId]))).rows[0]!.spec;
    assert.equal(spec.principal.subjectId, 'ana');
    const pinned = await w.app.withTenant(A, s => getArtifact(s, WS, 'query', pinnedRef.id, '1'));
    assert.equal(spec.definitionDigest, pinned!.manifest.digest);
    async function complete(expected: string, values: string[][]) {
      const claim = (await w.runs.claim(A, worker))!;
      assert.equal(claim.run.ref.id, expected);
      await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, expected, claim.attempt.lease));
      const attachment = { columns: [{ name: 'n', type: 'integer', nullable: false }], rows: values };
      const sum = digest(attachment);
      const commit: SnapshotCommit = { dataset: { ...pinnedRef, kind: 'run', id: expected }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: sum, runId: expected, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${expected}`, validatedOutputDigest: sum };
      await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, expected, commit, { key: commit.idempotencyKey, requestId: 'commit-alert', attachment }));
    }
    // The result cache remains intact between the evaluations: each executes again (use_cached_result: false), otherwise the below clan would not find the run.
    // The cache copy inherited the validity of the origin and could win before collection, turning access_denied with the run in succeeded.
    // Only pending history discovers the tenant, even with the next warning in the future.
    assert.deepEqual(await scanner.tenants(w.clock.current), [A]);
    await complete(runId, [['3']]);
    await scheduler.tick();
    history = unwrap(await w.app.withTenant(A, s => service.history(s, identityOf(A, 'ana'), alert.ref.id, {}, ctx)));
    assert.deepEqual([history.items[0]!.status, history.items[0]!.notification?.channel], ['triggered', 'product']);
    assert.equal((await call('GET', url)).json().status, 'triggered');
    // Resumption of the process collects the persisted run. It continues above the threshold: Triggered again, but often "Once" does not notify again.
    w.runs.advance(60);
    await scheduler.tick();
    history = unwrap(await w.app.withTenant(A, s => service.history(s, identityOf(A, 'ana'), alert.ref.id, {}, ctx)));
    await complete(history.items[0]!.run!.id, [['5']]);
    const restarted = createAlertsService({ policy: { versionKey: w.policyKey }, queries: w.queries, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
    await w.app.withTenant(A, s => restarted.tick(s, ctx));
    assert.equal((await call('GET', url)).json().status, 'triggered');
    history = unwrap(await w.app.withTenant(A, s => service.history(s, identityOf(A, 'ana'), alert.ref.id, {}, ctx)));
    assert.deepEqual([history.items[0]!.status, history.items[0]!.notification], ['triggered', null]);
    // Result with multiple lines uses the first one, as the "First value" of the reference: 1 > 2 is false even with 4 on the next line.
    w.runs.advance(60);
    await scheduler.tick();
    history = unwrap(await w.app.withTenant(A, s => service.history(s, identityOf(A, 'ana'), alert.ref.id, {}, ctx)));
    await complete(history.items[0]!.run!.id, [['1'], ['4']]);
    await scheduler.tick();
    const latest = (await call('GET', `${url}/history?limit=1`)).json();
    assert.deepEqual([latest.items[0].status, latest.items[0].errorCode], ['ok', null]);
    assert.ok(latest.nextCursor);
    assert.equal((await call('GET', `${url}/history?limit=1&cursor=${latest.nextCursor}`)).json().items[0].status, 'triggered');
    // Run now: evaluates already by the same path as the agenda; repeat with evaluation in progress returns the same.
    w.runs.advance(1);
    assert.equal((await call('POST', `${url}/evaluations`, {}, token, { 'idempotency-key': 'now-0' })).statusCode, 400);
    assert.equal((await call('POST', `${url}/evaluations`, {}, bia, { 'idempotency-key': 'now-bia', 'if-match': '"1"' })).statusCode, 403);
    const now = await call('POST', `${url}/evaluations`, {}, token, { 'idempotency-key': 'now-1', 'if-match': '"1"' });
    assert.equal(now.statusCode, 201, now.body);
    assert.deepEqual([now.json().status, now.json().errorCode], ['pending', null]);
    assert.equal((await call('POST', `${url}/evaluations`, {}, token, { 'idempotency-key': 'now-2', 'if-match': '"1"' })).json().id, now.json().id);
    await complete(now.json().run.id, [['7']]);
    await scheduler.tick();
    history = unwrap(await w.app.withTenant(A, s => service.history(s, identityOf(A, 'ana'), alert.ref.id, {}, ctx)));
    // He's back from OK to Triggered: notify again.
    assert.deepEqual([history.items[0]!.id, history.items[0]!.status, history.items[0]!.notification?.channel], [now.json().id, 'triggered', 'product']);
    const pauseHeaders = { 'idempotency-key': 'pause', 'if-match': '"1"' };
    const pause = await call('POST', `${url}/pause`, {}, token, pauseHeaders);
    assert.equal(pause.statusCode, 201, pause.body);
    assert.equal((await call('POST', `${url}/pause`, {}, token, pauseHeaders)).json().revision, 2);
    assert.equal((await call('POST', `${url}/resume`, {}, token, { 'idempotency-key': 'stale', 'if-match': '"1"' })).statusCode, 409);
    w.runs.advance(120);
    await scheduler.tick();
    assert.equal(unwrap(await w.app.withTenant(A, s => service.history(s, identityOf(A, 'ana'), alert.ref.id, {}, ctx))).items.length, 4);
    assert.equal((await call('POST', `${url}/resume`, {}, token, { 'idempotency-key': 'resume', 'if-match': '"2"' })).statusCode, 201);
    // Adjusts the test clock to after HTTP resume (which uses real clock).
    w.clock.current = new Date(Date.now() + 120_000);
    await w.app.withTenant(A, s => revokeMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana' }));
    await scheduler.tick();
    const denied = await call('GET', url);
    assert.equal(denied.statusCode, 403);
    const readerHistory = await call('GET', `${url}/history`, undefined, bia);
    assert.equal(readerHistory.json().items[0].status, 'error');
    assert.equal(readerHistory.json().items[0].errorCode, 'access_denied');
    const outsider = await idp.token({ sub: 'bia', tenant: A, workspace: 'ws-other', scope: 'datacube.read' });
    assert.equal((await call('GET', url, undefined, outsider)).statusCode, 403);
    assert.ok(await w.app.withTenant(B, s => service.get(s, identityOf(B, 'ana'), alert.ref.id, ctx)) instanceof Denied);
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT * FROM acoes.automations'))).rows.length, 0);
    const isolation = await w.runs.testDb.admin.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid IN ('acoes.automations'::regclass,'acoes.alert_history'::regclass)");
    assert.ok(isolation.rows.every(row => row.relrowsecurity && row.relforcerowsecurity));
    // SQL is from the alert: query permission does not change who sees the alert. Revoking alert sharing hides definition and history also
    // for reader who is still an active member.
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'analysts-queries', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'query' }, operations: ['create', 'write', 'execute'] }));
    assert.equal((await call('GET', url, undefined, bia)).statusCode, 200);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bia-alert-view', workspaceId: WS, subject: { kind: 'human', id: 'bia' }, resource: { kind: 'automation', id: alert.ref.id }, operations: ['read'], expiresAt: new Date(Date.now() - 1000) }));
    assert.equal((await call('GET', url, undefined, bia)).statusCode, 404);
    assert.equal((await call('GET', `${url}/history`, undefined, bia)).statusCode, 404);
    assert.equal((await call('GET', '/v1/alerts', undefined, bia)).json().items.length, 0);
    assert.deepEqual(unexpected, []);

  } finally {
    await scheduler.close();
    await scanner.close();
    await system.end();
    await fastify.close();
    await idp.stop();
    await w.close();
  }
});
