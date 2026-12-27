import test from 'node:test';
import assert from 'node:assert/strict';
import { phaseTimer } from '../../src/timing.ts';
import type { OntologyTimingObserver } from '../../src/timing.ts';

test('times emit only fixed step and duration, including failure, without replacing the original error', async () => {
  const events: Parameters<OntologyTimingObserver>[] = [];
  const original = new Error('private content of the operation');
  await assert.rejects(async () => {
    const timing = phaseTimer((...args) => events.push(args), 'join.lock');
    try {
      timing.next('join.read_validate');
      throw original;
    } finally { timing.finish(); timing.finish(); }
  }, error => error === original);
  assert.deepEqual(events.map(([stage]) => stage), ['join.lock', 'join.read_validate']);
  for (const event of events) {
    assert.equal(event.length, 2);
    assert.ok(Number.isFinite(event[1]) && event[1] >= 0);
  }
  assert.ok(!JSON.stringify(events).includes(original.message));
});

test('Launching observer does not prevent success or replace refusal of operation', async () => {
  const observer: OntologyTimingObserver = () => { throw new Error('logger failure'); };
  const run = async (failure?: Error) => {
    const timing = phaseTimer(observer, 'version.workspace_lock');
    try {
      timing.next('version.insert');
      if (failure) throw failure;
      return 'preservado';
    } finally { timing.finish(); }
  };
  assert.equal(await run(), 'preservado');
  const refusal = new Error('original refusal');
  await assert.rejects(run(refusal), error => error === refusal);
});
