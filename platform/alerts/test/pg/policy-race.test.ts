// DAT-244: the result is stuck to the upload policy version. Any workspace permission that changes between sending and reading changes the version;
// the alert executes the query again in the same evaluation, instead of saying that the owner lost access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import type { AlertRequest, SnapshotCommit } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { buildWorld, A, WS, identityOf, ordersSchema, ctx, worker } from '../../../queries/test/pg/world.ts';
import { createAlertsService } from '../../src/index.ts';

test('permission from others changes between sending and reading: the same evaluation runs again; those who lost access receive access_denied', async () => {
  const w = await buildWorld();
  try {
    const service = createAlertsService({ policy: { versionKey: w.policyKey }, queries: w.queries, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
    const ana = identityOf(A, 'ana', { groups: ['analysts'] });
    const dataset = await w.dataset(A, 'Pedidos', ordersSchema), other = await w.dataset(A, 'Clientes', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] }));
    const body: AlertRequest = { name: 'Contagem', sql: 'SELECT 3 AS n', parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 },
      condition: { column: 'n', operator: '>', value: { type: 'integer', value: '2' } }, schedule: { startAt: w.clock.current.toISOString(), intervalSeconds: 3600 } };
    const alert = unwrap(await w.app.withTenant(A, s => service.create(s, ana, body, 'k-alert', ctx)));
    // The table enters by the internal id, in a saved query: the test world does not record names.
    unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'total', sql: `SELECT count(*) AS n FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null, datasets: [dataset.snapshot.resource] }, 'k-total', ctx)));
    await w.runs.testDb.admin.query(`UPDATE acoes.automations SET spec=jsonb_set(spec,'{query}',$2::jsonb) WHERE automation_id=$1`, [alert.ref.id, JSON.stringify({ tenantId: A, workspaceId: WS, kind: 'query', id: 'total', version: '1' })]);
    const tick = () => w.app.withTenant(A, s => service.tick(s, ctx));
    const history = async () => unwrap(await w.app.withTenant(A, s => service.history(s, ana, alert.ref.id, {}, ctx))).items;
    async function complete(runId: string, rows: string[][]) {
      const claim = (await w.runs.claim(A, worker))!;
      assert.equal(claim.run.ref.id, runId);
      await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, runId, claim.attempt.lease));
      const attachment = { columns: [{ name: 'n', type: 'integer', nullable: true }], rows };
      const sum = digest(attachment);
      const commit: SnapshotCommit = { dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: sum, runId, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${runId}`, validatedOutputDigest: sum };
      await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, runId, commit, { key: commit.idempotencyKey, requestId: 'commit-alert', attachment }));
    }

    await tick();
    const first = (await history())[0]!;
    await complete(first.run!.id, [['3']]);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }, { id: other.id, columns: ['id'] }]);
    await tick();
    const again = await history();
    assert.equal(again.length, 1);
    assert.deepEqual([again[0]!.id, again[0]!.status, again[0]!.errorCode], [first.id, 'pending', null]);
    assert.notEqual(again[0]!.run!.id, first.run!.id);
    await complete(again[0]!.run!.id, [['3']]);
    await tick();
    assert.deepEqual((await history()).map(h => [h.id, h.status, h.errorCode]), [[first.id, 'triggered', null]]);

    w.clock.current = new Date(w.clock.current.getTime() + 3_600_000);
    await tick();
    const second = (await history())[0]!;
    await complete(second.run!.id, [['3']]);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: `analysts-read-${dataset.id}`, workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: dataset.id }, operations: ['write'], allowedColumns: [] }));
    await tick();
    // Without the table, the person himself fails to see the history; the record is read directly.
    const { rows } = await w.runs.testDb.admin.query('SELECT status, error_code FROM acoes.alert_history WHERE evaluation_id=$1', [second.id]);
    assert.deepEqual(rows, [{ status: 'error', error_code: 'access_denied' }]);
  } finally { await w.close(); }
});
