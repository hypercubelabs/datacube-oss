// DAT-92: filtro/mascara real before DuckDB. The derived origin is
// unreadable when politics change; the source is reread under the new policy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDataPoliciesService, Denied, unwrap } from '@datacube/catalog';
import { digest } from '@datacube/contracts-ts';
import { testBudget } from '@datacube/runs/testing';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema, worker } from './world.ts';
import { duck } from './cache-duckdb-real.ts';

const int = (value: number) => ({ type: 'integer' as const, value: String(value) });
const text = (value: string) => ({ type: 'string' as const, value });
const decimal = (value: string) => ({ type: 'decimal' as const, value });

test('mask/filter precede aggregation; bypass governed and alteration invalidate the derived origin', { timeout: 120000 }, async () => {
  const w = await buildWorld();
  try {
    const ana = identityOf(A, 'ana'), admin = identityOf(A, 'admin', { groups: ['admins'] });
    const dataset = await w.dataset(A, 'PedidosGovernados', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    const seedInput = async () => unwrap(await w.app.withTenant(A, s => w.catalog.storeResult(s, admin, {
      run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'dc-dat92-input', version: '1' },
      snapshot: dataset.snapshot, schema: ordersSchema,
      rows: [[int(1), text('BR'), decimal('10.00'), text('a')], [int(2), text('AR'), decimal('20.00'), text('b')], [int(3), text('BR'), decimal('30.00'), text('c')]],
    }, ctx)));
    const policies = createDataPoliciesService({ policy: { versionKey: w.policyKey, now: () => w.clock.current } });
    const filterBody = { name: 'linha-regiao', type: 'row_filter', securable: `dataset:${dataset.id}`, expression: "region = 'BR'", toPrincipals: ['ana'] };
    const filter = await w.app.withTenant(A, async s => {
      const row = await policies.save(s, admin, null, filterBody, null, 'filter-br', ctx);
      await policies.save(s, admin, null, { name: 'oculta-amount', type: 'column_mask', securable: `dataset:${dataset.id}`, expression: 'NULL', columns: ['amount'], toPrincipals: ['ana'] }, null, 'mask-null', ctx);
      return row;
    });
    const query = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, {
      queryId: 'dat92-governed', sql: `SELECT sum(amount) AS total, count(id) AS n FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null,
      datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: dataset.id, version: 'current' }],
    }, 'governed-save', ctx)));
    const request = { query: query.ref, parameters: {}, inputs: [dataset.snapshot], budget: { ...testBudget, memoryBytes: 268435456, outputBytes: 65536 } };
    const one = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'governed-one', ctx));
    assert.ok(one.ok); assert.equal(one.value.run.state, 'queued');
    const calculate = async () => {
      // New physical sample under current policy; previous samples are
      // invalidated by Catalog when the global envelope changes.
      const raw = await seedInput();
      const input = unwrap(await w.app.withTenant(A, s => w.catalog.readResult(s, ana, raw.resultId, { limit: 10 }, ctx)));
      assert.ok(input.rows.every(row => row[2]!.type === 'null'));
      const output = await duck({ v: 1, source: query.sql, entrypoint: 'query', parameters: {}, secrets: {},
        limits: { cpuSeconds: 5, outputBytes: 65536, fileBytes: 65536, memoryBytes: 268435456, threads: 1, maxRows: 10 },
        inputs: { [dataset.id]: { schema: input.schema, rows: input.rows } },
      }) as { ok: boolean; result: { columns: unknown[]; rows: unknown[][] } };
      assert.equal(output.ok, true);
      return output.result;
    };
    const output = await calculate();
    assert.deepEqual(output.rows, [[null, '2']]);
    const claim = (await w.runs.claim(A, worker))!;
    assert.equal(claim.run.ref.id, one.value.run.ref.id);
    await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
    const hash = digest(output);
    await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, claim.run.ref.id, {
      dataset: { ...claim.run.ref, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: hash,
      runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken,
      idempotencyKey: 'governed-commit', validatedOutputDigest: hash,
    }, { key: 'governed-commit', requestId: 'governed-commit', attachment: output }));
    const first = unwrap(await w.app.withTenant(A, s => w.catalog.readResult(s, ana, one.value.run.ref.id, {}, ctx)));
    assert.deepEqual(first.rows.map(row => row.map(cell => cell.value)), [[null, '2']]);
    const two = await w.app.withTenant(A, s => w.queries.run(s, ana, request, 'governed-two', ctx));
    assert.ok(two.ok); assert.equal(two.value.run.state, 'queued'); assert.equal(two.value.run.from_result_cache, false);
    await w.app.withTenant(A, s => policies.save(s, admin, filter.id, { ...filterBody, expression: "region = 'AR'" }, filter.revision, 'filter-ar', ctx));
    const old = await w.app.withTenant(A, s => w.catalog.readResult(s, ana, one.value.run.ref.id, {}, ctx));
    assert.ok(old instanceof Denied && [403, 404].includes(old.refusal.status));
    assert.deepEqual((await calculate()).rows, [[null, '1']]);
  } finally { await w.close(); }
});
