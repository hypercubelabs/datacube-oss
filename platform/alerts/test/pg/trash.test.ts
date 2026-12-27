// Recycle Bin consultation (DAT-55): the alert that depends on it remains and visible, but each evaluation fails with query_in_trash until restoration.
// New alerts keep SQL in an internal query (without Recycle Bin); this case is for alerts created before, which point to a saved query.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AlertRequest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { grantMembership } from '@datacube/identity';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { buildWorld, A, WS, identityOf, ordersSchema, ctx } from '../../../queries/test/pg/world.ts';
import { createAlertsService } from '../../src/index.ts';

test('alert about query in the trash: continues existing, query_in_trash failure and re-evaluate after Restore', async () => {
  const w = await buildWorld();
  try {
    const service = createAlertsService({ policy: { versionKey: w.policyKey }, queries: w.queries, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
    const ana = identityOf(A, 'ana');
    const dataset = await w.dataset(A, 'Pedidos', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, async s => {
      await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      unwrap(await w.queries.save(s, ana, { queryId: 'total', sql: `SELECT count(*) AS n FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null, datasets: [dataset.snapshot.resource] }, 'k-total', ctx));
    });
    const body: AlertRequest = { name: 'Contagem', sql: 'SELECT 3 AS n', parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 },
      condition: { column: 'n', operator: '>', value: { type: 'integer', value: '2' } }, schedule: { startAt: w.clock.current.toISOString(), intervalSeconds: 60 } };
    const alert = unwrap(await w.app.withTenant(A, s => service.create(s, ana, body, 'k-alert', ctx)));
    // Old alert: the definition points to the query saved 'total' (fixed version).
    await w.runs.testDb.admin.query(`UPDATE acoes.automations SET spec=jsonb_set(spec,'{query}',$2::jsonb) WHERE automation_id=$1`, [alert.ref.id, JSON.stringify({ tenantId: A, workspaceId: WS, kind: 'query', id: 'total', version: '1' })]);
    assert.match(unwrap(await w.app.withTenant(A, s => service.get(s, ana, alert.ref.id, ctx))).sql, /count\(\*\)/);
    unwrap(await w.app.withTenant(A, s => w.catalog.trashEntry(s, ana, 'total', undefined, ctx)));

    // It remains visible (get and list) and the evaluation fails with clear motive without opening run.
    assert.equal(unwrap(await w.app.withTenant(A, s => service.get(s, ana, alert.ref.id, ctx))).ref.id, alert.ref.id);
    assert.equal((await w.app.withTenant(A, s => service.list(s, ana, {}, ctx))).items.length, 1);
    await w.app.withTenant(A, s => service.tick(s, ctx));
    let history = unwrap(await w.app.withTenant(A, s => service.history(s, ana, alert.ref.id, {}, ctx)));
    assert.deepEqual(history.items.map(item => [item.status, item.errorCode, item.run]), [['error', 'query_in_trash', null]]);
    assert.equal(unwrap(await w.app.withTenant(A, s => service.get(s, ana, alert.ref.id, ctx))).status, 'error');

    // Restore: The next evaluation opens the run normally.
    unwrap(await w.app.withTenant(A, s => w.catalog.restoreFromTrash(s, ana, 'total', undefined, ctx)));
    w.clock.current = new Date(w.clock.current.getTime() + 120_000);
    await w.app.withTenant(A, s => service.tick(s, ctx));
    history = unwrap(await w.app.withTenant(A, s => service.history(s, ana, alert.ref.id, {}, ctx)));
    assert.deepEqual([history.items[0]!.status, history.items[0]!.errorCode, history.items[0]!.run !== null], ['pending', null, true]);
  } finally { await w.close(); }
});

test('Recycle Bin alert is not evaluated or record history, does not hold others, and re-evaluate after Restore', async () => {
  const w = await buildWorld();
  try {
    const service = createAlertsService({ policy: { versionKey: w.policyKey }, queries: w.queries, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
    const ana = identityOf(A, 'ana');
    const dataset = await w.dataset(A, 'Pedidos', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] }));
    const body = (name: string): AlertRequest => ({ name, sql: 'SELECT 3 AS n', parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 },
      condition: { column: 'n', operator: '>', value: { type: 'integer', value: '2' } }, schedule: { startAt: w.clock.current.toISOString(), intervalSeconds: 60 } });
    const create = (name: string) => w.app.withTenant(A, async s => unwrap(await service.create(s, ana, body(name), `k-${name}`, ctx)));
    const trashed = await create('Apagado'), live = await create('Vivo');
    const statuses = async (id: string) => (await w.runs.testDb.admin.query<{ status: string }>('SELECT status FROM acoes.alert_history WHERE automation_id=$1', [id])).rows.map(r => r.status);
    unwrap(await w.app.withTenant(A, s => w.catalog.trashEntry(s, ana, trashed.ref.id, undefined, ctx)));
    for (let pass = 0; pass < 3; pass++) {
      await w.app.withTenant(A, s => service.tick(s, ctx));
      w.clock.current = new Date(w.clock.current.getTime() + 60_000);
    }
    assert.deepEqual(await statuses(trashed.ref.id), []);
    assert((await statuses(live.ref.id)).length > 0);

    unwrap(await w.app.withTenant(A, s => w.catalog.restoreFromTrash(s, ana, trashed.ref.id, undefined, ctx)));
    await w.app.withTenant(A, s => service.tick(s, ctx));
    assert.deepEqual(await statuses(trashed.ref.id), ['pending']);
  } finally { await w.close(); }
});
