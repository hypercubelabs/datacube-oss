// SRV-02/SRV-03: serving endpoint with multiple entities served and dividing traffic in %. Pure proof (network or database).
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Model, Provider, RoutingPolicy } from '@datacube/contracts-ts';
import { choose } from '../../src/index.ts';
import type { RouterState } from '../../src/index.ts';
import { RouteRefusal } from '../../src/errors.ts';
import { randomSlice, servedProblem, stampVersions } from '../../src/served.ts';
import { ref, request } from '../../src/testing.ts';

const cloud: Provider = { ref: ref('cloud', 'provider'), kind: 'hosted', endpoint: 'https://cloud.example.invalid/v1', credential: null, regions: ['eu-lab'], retention: 'none', allowed: true, revision: 1 };
const model = (id: string): Model => ({ ref: ref(id), provider: cloud.ref, providerModelId: id, providerRevision: 'v1', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 100_000, price: { currency: 'USD', inputPerMillion: '1', outputPerMillion: '1', observedAt: '2026-11-02T00:00:00Z' }, allowed: true });
type Entities = Array<{ name: string; model: string; trafficPercentage: number }>;
function state(entities: Entities): RouterState {
  const models = ['chat', 'chat-v2', 'other'].map(model);
  const policy: RoutingPolicy = {
    ref: ref('serving', 'routing-policy'), mode: 'rules', automaticEnabled: false, allowedModels: models.map(m => m.ref), allowedDeciders: [], regions: ['eu-lab'], retention: 'none',
    externalContextAllowed: true, decider: null, minimumConfidence: 0.8, fallback: 'local_rules', decisionTimeoutMillis: 250, budgetUsd: '10',
    rules: { pinnedByMode: {}, servedEndpoints: { chat: { version: 2, entities } } },
  };
  return { principal: { tenantId: 'tenant-lab', workspaceId: 'workspace-lab' }, authorized: true, expiresAt: Date.now() + 60_000, offline: false, policy, providers: [cloud], models, accessible: new Set(models.map(m => m.ref.id)) };
}
const split: Entities = [{ name: 'current', model: 'chat', trafficPercentage: 70 }, { name: 'candidate', model: 'chat-v2', trafficPercentage: 30 }];
const pick = (s: RouterState, draw: number) => choose(s, request({ endpoint: 'chat', draw })).decision.trace?.servedEntity;

test('the router divides calls by percentage (server selection, one slice 0.99 per request) and records the entity that met the request.', () => {
  const s = state(split), counts: Record<string, number> = { current: 0, candidate: 0 };
  const total = 20_000;
  for (let i = 0; i < total; i++) counts[pick(s, randomSlice())!]!++;
  assert.ok(Math.abs(counts.current! / total - 0.7) < 0.02, `current ${counts.current}`);
  assert.ok(Math.abs(counts.candidate! / total - 0.3) < 0.02, `candidate ${counts.candidate}`);
  // The slice travels with the order: the same slice always gives the same entity (fallback does not draw again), and the chosen model is hers.
  assert.equal(pick(s, 69), 'current');
  assert.equal(pick(s, 70), 'candidate');
  const one = choose(s, request({ endpoint: 'chat', draw: 7 }));
  assert.equal(one.selected.ref.id, split.find(e => e.name === one.decision.trace?.servedEntity)!.model);
  // Only the models of entities are candidates (the other of the policy stays out) and the other entity is the reserve.
  assert.deepEqual(one.list.map(m => m.ref.id).sort(), ['chat', 'chat-v2']);
});

test('0% entity is never drawn; fallback exits the failed entity and goes to the other', () => {
  const s = state([{ name: 'all', model: 'chat', trafficPercentage: 100 }, { name: 'idle', model: 'chat-v2', trafficPercentage: 0 }]);
  for (let i = 0; i < 100; i++) assert.equal(pick(s, i), 'all');
  const fallback = choose(s, request({ endpoint: 'chat', draw: 1 }), ['chat']);
  assert.equal(fallback.selected.ref.id, 'chat-v2');
  assert.equal(fallback.decision.trace?.servedEntity, 'idle');
});

test('without endpoint (or endpoint without entities) the router follows as before and does not register entity', () => {
  const s = state(split);
  assert.equal(choose(s, request()).decision.trace?.servedEntity, undefined);
  assert.equal(choose(s, request({ endpoint: 'other', draw: 3 })).decision.trace?.servedEntity, undefined);
});

test('sum different from 100, invalid percentage, repeated name or model and out of policy model are refused (closed error)', () => {
  assert.equal(servedProblem(split), null);
  assert.equal(servedProblem([{ name: 'a', model: 'chat', trafficPercentage: 60 }, { name: 'b', model: 'chat-v2', trafficPercentage: 30 }]), 'traffic_sum');
  assert.equal(servedProblem([{ name: 'a', model: 'chat', trafficPercentage: 60 }, { name: 'b', model: 'chat-v2', trafficPercentage: 50 }]), 'traffic_sum');
  assert.equal(servedProblem([{ name: 'a', model: 'chat', trafficPercentage: 150 }, { name: 'b', model: 'chat-v2', trafficPercentage: -50 }]), 'trafficPercentage');
  assert.equal(servedProblem([{ name: 'a', model: 'chat', trafficPercentage: 50.5 }, { name: 'b', model: 'chat-v2', trafficPercentage: 49.5 }]), 'trafficPercentage');
  assert.equal(servedProblem([{ name: 'a', model: 'chat', trafficPercentage: 50 }, { name: 'a', model: 'chat-v2', trafficPercentage: 50 }]), 'duplicate_name');
  assert.equal(servedProblem([{ name: 'a', model: 'chat', trafficPercentage: 50 }, { name: 'b', model: 'chat', trafficPercentage: 50 }]), 'duplicate_model');
  assert.equal(servedProblem([]), 'entities');
  // The router also checks the portrait: wrong sum or model entity outside the list refuses before any choice.
  for (const bad of [[{ name: 'a', model: 'chat', trafficPercentage: 90 }], [{ name: 'a', model: 'ghost', trafficPercentage: 100 }]]) {
    assert.throws(() => choose(state(bad), request({ endpoint: 'chat', draw: 3 })), (error: unknown) => error instanceof RouteRefusal && error.code === 'invalid_configuration');
  }
});

test('the endpoint version rises only when entities change (new policy starts in v1)', () => {
  const rulesOf = (entities: Entities, version = 99): NonNullable<RoutingPolicy['rules']> => ({ pinnedByMode: {}, servedEndpoints: { chat: { version, entities } } });
  const v1 = stampVersions(rulesOf(split), null)!;
  assert.equal(v1.servedEndpoints!.chat!.version, 1);
  // Save equal keeps; edit percentage = new version.
  const same = stampVersions(rulesOf(split), v1)!;
  assert.equal(same.servedEndpoints!.chat!.version, 1);
  const edited = stampVersions(rulesOf([{ name: 'current', model: 'chat', trafficPercentage: 50 }, { name: 'candidate', model: 'chat-v2', trafficPercentage: 50 }]), same)!;
  assert.equal(edited.servedEndpoints!.chat!.version, 2);
  // Endpoint that was implied (1 entity, 100%, v1) and wins the 2nd entity turns v2; the version sent by the client is ignored.
  assert.equal(stampVersions(rulesOf(split, 50), { pinnedByMode: {} })!.servedEndpoints!.chat!.version, 2);
  assert.equal(stampVersions(rulesOf([{ name: 'chat', model: 'chat', trafficPercentage: 100 }]), { pinnedByMode: {} })!.servedEndpoints!.chat!.version, 1);
});

test('client does not choose entity: request id does not enter the choice and the slice comes from server draw', () => {
  const s = state(split);
  // Without a slice the order falls into the first entity, whatever the rest of the order; the server's draw is at 0.99.
  assert.equal(choose(s, request({ endpoint: 'chat' })).decision.trace?.servedEntity, 'current');
  for (let i = 0; i < 2000; i++) { const slice = randomSlice(); assert.ok(Number.isInteger(slice) && slice >= 0 && slice <= 99); }
  assert.throws(() => choose(s, request({ endpoint: 'chat', draw: 100 })), (error: unknown) => error instanceof RouteRefusal && error.code === 'invalid_request');
  for (const requestId of ['a', 'b', 'req-7']) assert.equal(choose(s, { ...request({ endpoint: 'chat' }), requestId } as never).decision.trace?.servedEntity, 'current');
});
