import test from 'node:test';
import assert from 'node:assert/strict';
import { createDispatcher } from '../../src/dispatcher.ts';
import type { DispatcherOptions } from '../../src/dispatcher.ts';

test('closed gate prevents until varredura/reconciliation; open allows next round', async () => {
  let open = false, scans = 0;
  const dispatcher = createDispatcher({
    gate: { check: async () => ({ open }) },
    scanner: { scan: async () => { scans++; return []; }, close: async () => {} },
    db: {} as DispatcherOptions['db'], runs: {} as DispatcherOptions['runs'], secrets: null,
    sandbox: async () => { throw new Error('you must not execute'); }, profiles: [],
    actor: { subjectId: 'dispatcher', workerId: 'test' }, maxParallel: 1,
  });
  assert.deepEqual(await dispatcher.tick(), { reconciled: 0, started: 0 });
  assert.equal(scans, 0);
  open = true;
  await dispatcher.tick();
  assert.equal(scans, 1);
});
