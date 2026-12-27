// DAT-92: Real PostgreSQL, Catalog and DuckDB worker. The only data without
// executable is the input table, persisted by Catalog itself; SQL and the result
// of the first run are calculated by the approved DuckDB artifact.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { digest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { createIdentityService } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { buildApp } from '../../../api/src/index.ts';
import { sessionRequirement } from '../../../api/src/auth.ts';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema, worker } from './world.ts';
import { duck } from './cache-duckdb-real.ts';

const MiB = 1024 ** 2;
const integer = (value: number) => ({ type: 'integer' as const, value: String(value) });
const text = (value: string) => ({ type: 'string' as const, value });
const decimal = (value: string) => ({ type: 'decimal' as const, value });

test('cache: real DuckDB calculus turns origin; hit creates another run without trying and replay keeps the same run', { timeout: 180_000 }, async () => {
  const w = await buildWorld();
  let api: ReturnType<typeof buildApp> | undefined;
  let idp: TestIdp | undefined;
  try {
    idp = await TestIdp.start();
    const identities = createIdentityService({ config: idp.config() });
    const token = await idp.token({ sub: 'ana', tenant: A, workspace: WS, scope: 'datacube.read' });
    const verified = await identities.verify(`Bearer ${token}`);
    const ana = await w.app.withTenant(A, s => identities.resolve(s, verified, sessionRequirement));
    const orders = await w.dataset(A, 'PedidosCache', ordersSchema);
    await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    const source = await w.app.withTenant(A, s => w.catalog.storeResult(s, identityOf(A, 'admin', { groups: ['admins'] }), {
      run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'dc-dat92-isolation-input', version: '1' }, snapshot: orders.snapshot, schema: ordersSchema,
      rows: [[{ type: 'integer', value: '1' }, { type: 'string', value: 'BR' }, { type: 'decimal', value: '10.00' }, { type: 'string', value: 'x' }]],
    }, ctx).then(unwrap));
    const visible = await w.app.withTenant(A, s => w.catalog.readResult(s, ana, source.resultId, { limit: 10 }, ctx).then(unwrap));
    const raw = await w.app.withTenant(A, s => w.catalog.storeResult(s, identityOf(A, 'admin', { groups: ['admins'] }), {
      run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'dc-dat92-input', version: '1' }, snapshot: orders.snapshot, schema: ordersSchema,
      rows: [[integer(1), text('BR'), decimal('10.00'), text('x')], [integer(2), text('BR'), decimal('20.00'), text('y')], [integer(3), text('AR'), decimal('7.00'), text('z')]],
    }, ctx).then(unwrap));
    const input = await w.app.withTenant(A, s => w.catalog.readResult(s, ana, raw.resultId, { limit: 100 }, ctx).then(unwrap));
    const saved = await w.app.withTenant(A, s => w.queries.save(s, ana, {
      queryId: 'dat92-total', sql: `SELECT region, sum(amount) AS total FROM "${orders.id}" GROUP BY region ORDER BY region`, dialect: 'duckdb', parameters: null,
      datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: orders.id, version: 'current' }],
    }, 'dc-dat92-save', ctx).then(unwrap));
    const request = { query: saved.ref, parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } };
    const origin = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'dc-dat92-origin', ctx));
    assert.ok(origin.ok); assert.equal(origin.value.run.state, 'queued');
    const calculated = await duck({ v: 1, source: saved.sql, entrypoint: 'query', parameters: {}, secrets: {}, limits: { cpuSeconds: 5, outputBytes: 65_536, fileBytes: 65_536, memoryBytes: 256 * MiB, threads: 1, maxRows: 100 }, inputs: { [orders.id]: { schema: input.schema, rows: input.rows } } }) as any;
    assert.equal(calculated.ok, true); assert.deepEqual(calculated.result.rows, [['AR', '7.00'], ['BR', '30.00']]);
    const claim = (await w.runs.claim(A, worker))!;
    assert.equal(claim.run.ref.id, origin.value.run.ref.id);
    await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
    const attachment = { columns: calculated.result.columns, rows: calculated.result.rows };
    await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, claim.run.ref.id, {
      dataset: { ...claim.run.ref, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: digest(attachment), runId: claim.run.ref.id,
      attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: 'dc-dat92-origin-commit', validatedOutputDigest: digest(attachment),
    }, { key: 'dc-dat92-origin-commit', requestId: 'dc-dat92-origin-commit', attachment }));
    // The read-out you re-use is through the API and a newly resolved identity:
    // session expiration does not compose the result key.
    api = buildApp({ context: { readiness: [], db: w.app, runs: w.runs.runs, security: {
      identity: identities, catalog: w.catalog,
      policy: { versionKey: w.policyKey, now: () => w.clock.current }, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: w.policyKey }),
    } } });
    await api.ready();
    const call = (url: string, key: string) => api!.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': key }, payload: JSON.stringify(request) });
    const httpHit = await call('/v1/queries', 'dc-dat92-http-hit');
    assert.equal(httpHit.statusCode, 202, httpHit.body);
    const httpRun = httpHit.json();
    assert.equal(httpRun.from_result_cache, true);
    assert.equal(httpRun.cache_origin_statement_id, origin.value.run.ref.id);
    const httpReplay = await call('/v1/queries', 'dc-dat92-http-hit');
    assert.deepEqual([httpReplay.statusCode, httpReplay.json().ref.id], [202, httpRun.ref.id]);
    const pageHttp = await api.inject({ method: 'GET', url: `/v1/results/${httpRun.ref.id}`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(pageHttp.statusCode, 200, pageHttp.body); assert.equal(pageHttp.json().from_result_cache, true);
    assert.deepEqual(pageHttp.json().rows.map((row: any[]) => row.map(cell => cell.value)), [['AR', '7.00'], ['BR', '30.00']]);
    const history = await api.inject({ method: 'GET', url: '/v1/query-history', headers: { authorization: `Bearer ${token}` } });
    assert.equal(history.statusCode, 200, history.body);
    const historyItem = history.json().items.find((item: any) => item.run.id === httpRun.ref.id);
    assert.deepEqual([historyItem.from_result_cache, historyItem.cache_origin_statement_id], [true, origin.value.run.ref.id]);
    const hit = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'dc-dat92-hit', ctx));
    assert.ok(hit.ok); assert.notEqual(hit.value.run.ref.id, origin.value.run.ref.id); assert.equal(hit.value.run.state, 'succeeded');
    assert.deepEqual([hit.value.run.from_result_cache, hit.value.run.cache_origin_statement_id, hit.value.run.attemptIds.length], [true, origin.value.run.ref.id, 0]);
    const same = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'dc-dat92-hit', ctx));
    assert.ok(same.ok); assert.deepEqual([same.value.replay, same.value.run.ref.id], [true, hit.value.run.ref.id]);
    const page = await w.app.withTenant(A, s => w.catalog.readResult(s, ana, hit.value.run.ref.id, { limit: 10 }, ctx).then(unwrap));
    assert.deepEqual(page.rows.map(row => row.map(cell => cell.value)), [['AR', '7.00'], ['BR', '30.00']]);
  } finally { await api?.close(); await idp?.stop(); await w.close(); }
});

test('cache: same permission does not cross subjects; revocation leaves next request out of cache', { timeout: 180_000 }, async () => {
  const w = await buildWorld();
  try {
    const ana = identityOf(A, 'ana'); const bia = identityOf(A, 'bia', { groups: ['analysts'] });
    const orders = await w.dataset(A, 'PedidosIsolamento', ordersSchema);
    await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    const raw = await w.app.withTenant(A, s => w.catalog.storeResult(s, identityOf(A, 'admin', { groups: ['admins'] }), {
      run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'dc-dat92-isolation-input', version: '1' },
      snapshot: orders.snapshot, schema: ordersSchema,
      rows: [[integer(1), text('BR'), decimal('10.00'), text('segredo-isolado')]],
    }, ctx).then(unwrap));
    const visible = await w.app.withTenant(A, s => w.catalog.readResult(s, ana, raw.resultId, {}, ctx).then(unwrap));
    const q = await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'dat92-isolamento', sql: `SELECT count(*) AS n FROM "${orders.id}"`, dialect: 'duckdb', parameters: null, datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: orders.id, version: 'current' }] }, 'dc-dat92-isolamento-save', ctx).then(unwrap));
    const request = { query: q.ref, parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } };
    const first = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'dc-dat92-ana', ctx)); assert.ok(first.ok);
    const calculation = await duck({ v: 1, source: q.sql, entrypoint: 'query', parameters: {}, secrets: {}, limits: { cpuSeconds: 5, outputBytes: 65_536, fileBytes: 65_536, memoryBytes: 256 * MiB, threads: 1, maxRows: 10 }, inputs: { [orders.id]: { schema: visible.schema, rows: visible.rows } } }) as any;
    assert.deepEqual(calculation.result.rows, [['1']]);
    const claim = (await w.runs.claim(A, worker))!; assert.equal(claim.run.ref.id, first.value.run.ref.id);
    await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
    const attachment = { columns: calculation.result.columns, rows: calculation.result.rows };
    await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, claim.run.ref.id, { dataset: { ...claim.run.ref, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: digest(attachment), runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: 'dc-dat92-isolation-commit', validatedOutputDigest: digest(attachment) }, { key: 'dc-dat92-isolation-commit', requestId: 'dc-dat92-isolation-commit', attachment }));
    const anaHit = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'dc-dat92-ana-hit', ctx)); assert.ok(anaHit.ok); assert.equal(anaHit.value.run.from_result_cache, true);
    // Bia has the same grants, but the subject is part of the key; she does not receive the result of Anna.
    const other = await w.app.withTenant(A, s => w.queries.run(s, bia, request, 'dc-dat92-bia', ctx)); assert.ok(other.ok); assert.equal(other.value.run.state, 'queued'); assert.equal(other.value.run.from_result_cache, false);
    await w.app.withTenant(A, s => w.catalog.readResult(s, bia, first.value.run.ref.id, {}, ctx).then(value => assert.equal((value as any).refusal?.status, 404)));
    const disabled = await w.app.withTenant(A, s => w.queries.run(s, ana, { ...request, use_cached_result: false }, 'dc-dat92-cache-disabled', ctx)); assert.ok(disabled.ok); assert.equal(disabled.value.run.state, 'queued');
    // New grant review, same set of columns, invalidates fingerprint and execution force.
    await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }], 'analysts');
    await w.app.withTenant(A, s => w.catalog.readResult(s, ana, anaHit.value.run.ref.id, {}, ctx).then(value => assert.ok((value as any).refusal, 'Previous cached result does not survive grant review')));
    const revokedReplay = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'dc-dat92-ana-hit', ctx));
    assert.ok(!revokedReplay.ok && [403, 404].includes(revokedReplay.refusal.status));
    const revoked = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'dc-dat92-revoked', ctx)); assert.ok(revoked.ok); assert.equal(revoked.value.run.state, 'queued');
    const advanced = await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, identityOf(A, 'svc-writer', { kind: 'service', groups: [] }), {
      commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: orders.id, version: 'r1' }, expectedSnapshotId: orders.snapshot.snapshotId, newSnapshotId: 'snap-dat92-next', metadataDigest: `sha256:${'3'.repeat(64)}`, runId: 'seed-dat92-next', attemptId: 'attempt-2', fencingToken: 2, idempotencyKey: 'commit-dat92-next', validatedOutputDigest: `sha256:${'4'.repeat(64)}` },
      schema: ordersSchema, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${orders.id}`, version: 'v1' },
    }, ctx).then(unwrap));
    const snapshotMiss = await w.app.withTenant(A, s => w.queries.run(s, ana, { ...request, inputs: [advanced.outputs[0]!] }, 'dc-dat92-snapshot-miss', ctx));
    assert.ok(snapshotMiss.ok); assert.equal(snapshotMiss.value.run.state, 'queued');
    await w.allow(A, [{ id: orders.id, columns: [] }], 'analysts');
    const denied = await w.app.withTenant(A, s => w.queries.run(s, ana, { ...request, inputs: [advanced.outputs[0]!] }, 'dc-dat92-grant-revoked', ctx));
    // Existing admission may be lined up before reading by the dispatcher;
    // no policy without columns allows you to complete by cache or read data.
    if (denied.ok) {
      assert.equal(denied.value.run.state, 'queued');
      assert.equal(denied.value.run.from_result_cache, false);
    } else assert.ok([403, 404].includes(denied.refusal.status));
    const old = await w.app.withTenant(A, s => w.catalog.readResult(s, ana, anaHit.value.run.ref.id, {}, ctx));
    assert.ok((old as any).refusal); assert.equal('schema' in (old as any), false); assert.equal('rows' in (old as any), false);
    assert.equal(JSON.stringify(old).includes('segredo-isolado'), false);
  } finally { await w.close(); }
});

