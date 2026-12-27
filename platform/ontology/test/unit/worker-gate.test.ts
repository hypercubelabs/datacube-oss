import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectionWorker } from '../../src/worker.ts';
import type { ProjectionWorkerOptions } from '../../src/worker.ts';

test('restor closed or unreadable does not discover tenants or open transaction', async () => {
  for (const check of [async () => ({ open: false }), async () => { throw new Error('unreadable file'); }]) {
    const worker = createProjectionWorker({
      gate: { check }, subject: 'svc-dispatcher',
      tenants: async () => { assert.fail('descobriu tenants com restore fechado'); },
      db: { withTenant: async () => { assert.fail('abriu transação com restore fechado'); } } as ProjectionWorkerOptions['db'],
      ontology: { projectPending: async () => { assert.fail('projetou com restore fechado'); } },
    });
    try { assert.equal((await worker.sweep()).processed, 0); }
    catch (error) { assert.equal((error as Error).message, 'arquivo ilegível'); }
  }
});

test('reconfigures the restre in transaction; open projects, closes during wait does not write', async () => {
  let open = true, closeOnTransaction = false, projected = 0;
  const worker = createProjectionWorker({
    gate: { check: async () => ({ open }) }, subject: 'svc-dispatcher', tenants: async () => ['installation'],
    db: { withTenant: async (_tenant, action) => { if (closeOnTransaction) open = false; return action({} as never); } } as ProjectionWorkerOptions['db'],
    ontology: { projectPending: async () => { projected += 1; return { processed: [], failed: [] }; } },
  });
  await worker.sweep();
  assert.equal(projected, 1);
  closeOnTransaction = true;
  await worker.sweep();
  assert.equal(projected, 1, 'gate closed before projection, no new writing');
});
