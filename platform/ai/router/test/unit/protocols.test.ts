// The RoutingChoice (contracts/fixtures/protocols.json) vectors against actual implementation: the same input needs to give the same verdict and
// the same oracle code of F0. And the decision that the core of rules produces passes in the same protocol (it confers it before returning).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { choose, routingChoice } from '../../src/index.ts';
import type { RoutingChoiceInput } from '../../src/index.ts';
import { request, stateFor } from '../../src/testing.ts';

interface Vector { protocol: string; name: string; input: unknown; accepted: boolean; code: string }
const vectors = (JSON.parse(readFileSync(new URL('../../../../../contracts/fixtures/protocols.json', import.meta.url), 'utf8')) as Vector[]).filter(vector => vector.protocol === 'RoutingChoice');

test('vectors exist: accepted and refused RoutingChoice', () => {
  assert.ok(vectors.some(vector => vector.accepted));
  assert.ok(vectors.filter(vector => !vector.accepted).map(vector => vector.code).includes('model_not_allowed'));
  assert.ok(vectors.filter(vector => !vector.accepted).map(vector => vector.code).includes('provider_policy'));
});

for (const vector of vectors) {
  test(`RoutingChoice: ${vector.name}`, () => {
    assert.deepEqual(routingChoice(vector.input as RoutingChoiceInput), { accepted: vector.accepted, code: vector.code });
  });
}

test('every decision of the core rules passes in protocol, and the automatic decision maker only goes if it is on the list', () => {
  const state = stateFor({ allowed: 'http://127.0.0.1:1/v1', forbidden: 'http://127.0.0.1:2/v1', decider: 'http://127.0.0.1:3/v1' });
  for (const mode of ['ask', 'explain', 'act'] as const) {
    const choice = choose(state, request({ mode }));
    assert.deepEqual(routingChoice({ decision: choice.decision, policy: state.policy, model: choice.selected, provider: choice.provider }), { accepted: true, code: 'accepted' });
  }
  const choice = choose(state, request());
  const automatic = { ...choice.decision, reason: 'automatic' as const, decider: state.decider!.ref };
  assert.equal(routingChoice({ decision: automatic, policy: state.policy, model: choice.selected, provider: choice.provider }).code, 'decider_not_allowed');
  assert.equal(routingChoice({ decision: automatic, policy: { ...state.policy, mode: 'automatic', automaticEnabled: true }, model: choice.selected, provider: choice.provider }).code, 'accepted');
});
