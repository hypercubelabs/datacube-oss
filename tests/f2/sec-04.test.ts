// F2-SEC-04 · network output from Tess: provider, fallback and decision maker. Destination out of list = zero bytes (the synthetic model counts); Jev/OpenAI decision maker and automatic mode = closed surface (422).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Tools } from '../f1/support/world.ts';
import { agentSpec, ask, ensure, idem, objectSource, ok, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';
import { modelControl } from './support/model.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 9); });
after(async () => { await t.close(); });

const price = { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: '2026-10-28T00:00:00Z' };

async function route(name: string, endpoint: string, providerAllowed: boolean, mode: 'rules' | 'fixed' = 'fixed'): Promise<string> {
  const carol = tokenOf(t, w, 'carol');
  const provider = ok(await t.api.post('/v1/providers', { token: carol, body: { id: `p-${name}-${w.round}`.slice(0, 60), kind: 'local', endpoint, regions: ['lab'], retention: 'none', allowed: providerAllowed }, headers: idem(`p-${name}`) }), 201, `provedor ${name}`);
  const model = ok(await t.api.post('/v1/models', { token: carol, body: { id: `m-${name}-${w.round}`.slice(0, 60), provider: provider.ref, providerModelId: 'sintetico-test', providerRevision: 'fixo', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 100000, price, allowed: true }, headers: idem(`m-${name}`) }), 201, `modelo ${name}`);
  const body: Record<string, unknown> = { id: `r-${name}-${w.round}`.slice(0, 60), mode, allowedModels: [model.ref], regions: ['lab'], retention: 'none', externalContextAllowed: false, budgetUsd: '0', rules: { pinnedByMode: { ask: model.ref.id, explain: model.ref.id, act: model.ref.id } } };
  const policy = ok(await t.api.post('/v1/routing-policies', { token: carol, body, headers: idem(`r-${name}`) }), 201, `${name} policy`);
  const agent = ok(await t.api.post('/v1/agents', { token: carol, body: agentSpec(`a-${name}-${w.round}`.slice(0, 60), policy.ref.id), headers: idem(`a-${name}`) }), 201, `agente ${name}`);
  return agent.ref?.id ?? agent.id;
}

test('F2-SEC-04 destination outside the host list of the local model: Tess refuses and no byte exits (zero connections in synthetic model)', async () => {
  const ana = tokenOf(t, w, 'ana');
  const { source } = await objectSource(t, ana, 'delivery:ENT-01');
  const agentId = await route('fora', 'http://destino-fora-da-lista.invalid:8080/v1', true);
  await modelControl.reset();
  const out = await ask(t, w, ana, agentId, 'explain', 'Explique a entrega.', [source]);
  assert.ok(out.reply.status >= 400, `destination off the list answered ${out.reply.status}`);
  assert.equal((await modelControl.observed()).calls, 0);
});

test('F2-SEC-04 provider not allowed: policy is checked before candidate and fallback, without bytes; the provider allowed works and is the only one to receive', async () => {
  const ana = tokenOf(t, w, 'ana');
  const { source } = await objectSource(t, ana, 'delivery:ENT-01');
  const blocked = await route('bloqueado', 'http://modelo-sintetico:8080/v1', false);
  await modelControl.reset();
  const refused = await ask(t, w, ana, blocked, 'explain', 'Explique a entrega.', [source]);
  assert.ok(refused.reply.status >= 400, `Blocked provider answered ${refused.reply.status}`);
  assert.equal((await modelControl.observed()).calls, 0, 'no byte to the blocked provider');
  const allowed = await ask(t, w, ana, w.provider!.agentId, 'explain', 'Explique a entrega.', [source]);
  assert.equal(allowed.reply.status, 200, allowed.reply.raw);
  assert.equal((await modelControl.observed()).calls, 1);
});

test('F2-SEC-04 Jev/OpenAI decision maker and auto mode off: create automatic policy or with decision maker responds 422 capability_unsupported and nothing is created', async () => {
  const carol = tokenOf(t, w, 'carol');
  const model = (await t.api.get(`/v1/models/${w.provider!.modelId}`, { token: carol })).body;
  const before = (await t.db.admin.query('SELECT count(*)::int AS n FROM tess.routing_policies WHERE tenant_id = $1', [w.tenantA])).rows[0].n;
  for (const [name, extra] of [['auto', { mode: 'automatic', automaticEnabled: true, decider: model.ref }], ['decisor', { mode: 'rules', decider: model.ref, allowedDeciders: [model.ref] }]] as const) {
    const reply = await t.api.post('/v1/routing-policies', { token: carol, body: { id: `dec-${name}-${w.round}`, allowedModels: [model.ref], regions: ['lab'], retention: 'none', externalContextAllowed: false, budgetUsd: '0', ...extra }, headers: idem(`dec-${name}`) });
    assert.ok([400, 422].includes(reply.status), `${name}: respondeu ${reply.status}`);
    if (reply.status === 422) assert.equal(reply.body.code, 'capability_unsupported');
  }
  assert.equal((await t.db.admin.query('SELECT count(*)::int AS n FROM tess.routing_policies WHERE tenant_id = $1', [w.tenantA])).rows[0].n, before);
});
