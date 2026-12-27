// Projection worker (DAT-39): a call of `projectPending` by tenant with event, in loop, until exhausted; tenant that fails does not overthrow others; the loop obeys the sign.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectionWorker } from '../../src/index.ts';
import type { ProjectionWorkerEvent } from '../../src/index.ts';
import { fixtureRows, fixtureSchemas } from '../../src/fixture.ts';
import { A, B, buildWorld, datasetIdOf, int, str } from './world.ts';
import type { World } from './world.ts';

async function boot(): Promise<{ w: World; events: ProjectionWorkerEvent[]; objects(tenant: string, type: string): Promise<number> }> {
  const w = await buildWorld();
  for (const tenant of [A, B]) {
    await w.seedDatasets(tenant);
    await w.seedTypes(tenant);
  }
  const events: ProjectionWorkerEvent[] = [];
  return { w, events, objects: async (tenant, type) => (await w.testDb.admin.query('SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id = $1 AND type_id = $2', [tenant, type])).rows[0].n };
}

test('a pass projects what is pending from each tenant found and the next does nothing', async () => {
  const { w, events, objects } = await boot();
  try {
    const worker = createProjectionWorker({ db: w.app, ontology: w.ontology, tenants: async () => [B, A, A], subject: 'svc-dispatcher', log: event => events.push(event) });
    assert.equal(await objects(A, 'order'), 0);
    const first = await worker.sweep();
    // Four types per tenant (customer, supplier, order, delivery), each with the event of the first snapshot of the source dataset.
    assert.deepEqual(first, { tenants: 2, processed: 8, failed: 0, errors: 0 });
    assert.equal(await objects(A, 'order'), fixtureRows().orders.length);
    assert.equal(await objects(B, 'order'), fixtureRows().orders.length);
    assert.deepEqual(events.map(event => [event.type, event.tenantId, event.detail]), [['projected', A, '4'], ['projected', B, '4']]);
    assert.deepEqual(await worker.sweep(), { tenants: 2, processed: 0, failed: 0, errors: 0 });
    // Only the tenants that the scan returns are played: a new event in The waits for it.
    const more = [...fixtureRows().suppliers, [str('S-03'), str('Fornecedor Três'), str('CL'), int(4)]];
    await w.commit(A, datasetIdOf(A, 'suppliers'), { expected: 's1', next: 's2', rows: more, schema: fixtureSchemas.suppliers, digestChar: '3' });
    const onlyB = createProjectionWorker({ db: w.app, ontology: w.ontology, tenants: async () => [B], subject: 'svc-dispatcher' });
    assert.equal((await onlyB.sweep()).processed, 0);
    assert.equal(await objects(A, 'supplier'), 2);
    assert.equal((await createProjectionWorker({ db: w.app, ontology: w.ontology, tenants: async () => [A], subject: 'svc-dispatcher' }).sweep()).processed, 1);
    assert.equal(await objects(A, 'supplier'), 3);
  } finally {
    await w.close();
  }
});

test('exhausts the pendant in rounds of the limit size, inside the limit of rounds by passing', async () => {
  const { w, objects } = await boot();
  try {
    const rounds: number[] = [];
    const counting = { projectPending: (...args: Parameters<World['ontology']['projectPending']>) => { rounds.push(args[1].limit ?? 0); return w.ontology.projectPending(...args); } };
    const worker = createProjectionWorker({ db: w.app, ontology: counting, tenants: async () => [A], subject: 'svc-dispatcher', limit: 1 });
    assert.equal((await worker.sweep()).processed, 4);
    // 4 pairs with limit 1: 4 rounds full and the fifth, empty, which confirms that it has exhausted.
    assert.deepEqual(rounds, [1, 1, 1, 1, 1]);
    assert.equal(await objects(A, 'order'), fixtureRows().orders.length);
    // Round limit: what's left is for the next one.
    rounds.length = 0;
    await w.commit(A, datasetIdOf(A, 'suppliers'), { expected: 's1', next: 's2', rows: fixtureRows().suppliers, schema: fixtureSchemas.suppliers, digestChar: '3' });
    await w.commit(A, datasetIdOf(A, 'suppliers'), { expected: 's2', next: 's3', rows: fixtureRows().suppliers, schema: fixtureSchemas.suppliers, digestChar: '4' });
    const capped = createProjectionWorker({ db: w.app, ontology: counting, tenants: async () => [A], subject: 'svc-dispatcher', limit: 1, maxRounds: 1 });
    assert.equal((await capped.sweep()).processed, 1);
    assert.equal(rounds.length, 1);
  } finally {
    await w.close();
  }
});

test('Tenant that fails does not overturn others; failure of a type (reader) is told and the rest follows', async () => {
  const { w, events, objects } = await boot();
  try {
    const flaky = { projectPending: (...args: Parameters<World['ontology']['projectPending']>) => (args[0].tenantId === A ? Promise.reject(new Error('banco fora')) : w.ontology.projectPending(...args)) };
    const worker = createProjectionWorker({ db: w.app, ontology: flaky, tenants: async () => [A, B], subject: 'svc-dispatcher', log: event => events.push(event) });
    assert.deepEqual(await worker.sweep(), { tenants: 2, processed: 4, failed: 0, errors: 1 });
    assert.equal(await objects(A, 'order'), 0);
    assert.equal(await objects(B, 'order'), fixtureRows().orders.length);
    assert.ok(events.some(event => event.type === 'error' && event.tenantId === A && event.detail === 'Error'));
    // Reader failure in one type: isolated in projectPending (recue by type), the other three are designed.
    w.reader.failNext(new Error('unreadable snapshot'));
    const second = await createProjectionWorker({ db: w.app, ontology: w.ontology, tenants: async () => [A], subject: 'svc-dispatcher', log: event => events.push(event) }).sweep();
    assert.deepEqual([second.processed, second.failed, second.errors], [3, 1, 0]);
    assert.ok(events.some(event => event.type === 'failed' && event.tenantId === A && event.detail === 'unexpected'));
  } finally {
    await w.close();
  }
});

test('the loop projects what comes after, survives the failure of the tenants discovery and stops at the signal.', async () => {
  const { w, events, objects } = await boot();
  try {
    let calls = 0;
    const worker = createProjectionWorker({
      db: w.app, ontology: w.ontology, subject: 'svc-dispatcher', intervalMs: 20, log: event => events.push(event),
      tenants: async () => { calls += 1; if (calls === 1) throw new Error('system paper out'); return [A]; },
    });
    const stop = new AbortController();
    const loop = worker.run(stop.signal);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && (await objects(A, 'order')) === 0) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(await objects(A, 'order'), fixtureRows().orders.length, 'the bond continued after the failure of discovery');
    assert.ok(events.some(event => event.type === 'error' && event.tenantId === undefined));
    const started = Date.now();
    stop.abort();
    await loop;
    assert.ok(Date.now() - started < 2000, 'The loop stopped at the signal');
  } finally {
    await w.close();
  }
});
