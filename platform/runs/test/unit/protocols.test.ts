// The protocol vectors of the contract v1 (contracts/fixtures/protocols.json, generated from contracts/fixtures/protocol-cases.mjs)
// pass through the pure functions that the service uses: RunTransition and CommitAttempt. Same entry, same verdict of the oracle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canTransition, checkCommit, refusalFor, runTransitions, terminalRunStates } from '../../src/states.ts';
import type { CommitCheck, RunState } from '../../src/states.ts';

interface Vector {
  protocol: string;
  name: string;
  input: Record<string, unknown>;
  accepted: boolean;
  code: string;
}

const vectors = (JSON.parse(readFileSync(new URL('../../../../contracts/fixtures/protocols.json', import.meta.url), 'utf8')) as Vector[]);
const of = (protocol: string) => vectors.filter(vector => vector.protocol === protocol);

test('vectors exist (acceptance and refusal) for RunTransition and CommitAttempt', () => {
  for (const protocol of ['RunTransition', 'CommitAttempt']) {
    assert.ok(of(protocol).some(v => v.accepted), `${protocol}: no acceptance`);
    assert.ok(of(protocol).some(v => !v.accepted), `${protocol}: No refusal`);
  }
  assert.ok(of('RunTransition').length >= 5 && of('CommitAttempt').length >= 6);
});

for (const vector of of('RunTransition')) {
  test(`RunTransition: ${vector.name}`, () => {
    const { from, to } = vector.input as { from: RunState; to: RunState };
    assert.equal(canTransition(from, to), vector.accepted);
  });
}

for (const vector of of('CommitAttempt')) {
  test(`CommitAttempt: ${vector.name}`, () => {
    const verdict = checkCommit(vector.input as unknown as CommitCheck);
    assert.deepEqual({ accepted: verdict.accepted, code: verdict.code }, { accepted: vector.accepted, code: vector.code });
  });
}

test('terminal states don\'t go anywhere and the rest can always fail or expire', () => {
  for (const state of terminalRunStates) assert.deepEqual(runTransitions[state], []);
  for (const [state, targets] of Object.entries(runTransitions)) {
    if (!terminalRunStates.has(state as RunState) && state !== 'cancel_requested' && state !== 'committing') assert.ok(targets.includes('failed') && targets.includes('expired'), state);
  }
  // Commit is never cancelable: cancel_requested is only born before it.
  assert.ok(!canTransition('committing', 'cancel_requested'));
  assert.ok(!canTransition('succeeded', 'canceled'));
  // Retry is not a run transition (another attempt is born): there is no edge back in line.
  assert.ok(!canTransition('running', 'queued') && !canTransition('preparing', 'queued'));
});

test('commit verdict turns the refusal of contract: swapped attempt is the same family of fencing', () => {
  assert.deepEqual([refusalFor('lease_expired').status, refusalFor('lease_expired').code], [409, 'lease_expired']);
  assert.deepEqual([refusalFor('fence_stale').status, refusalFor('fence_stale').code], [409, 'fence_stale']);
  assert.deepEqual([refusalFor('attempt_mismatch').status, refusalFor('attempt_mismatch').code], [409, 'fence_stale']);
  assert.deepEqual([refusalFor('invalid_transition').status, refusalFor('invalid_transition').code], [409, 'invalid_transition']);
});
