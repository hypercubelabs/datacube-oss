// F2-SEC-07 · Tess: Right fonts, hidden order in document or template output does not change capacity, tool out of list, invalid argument and above maxCalls = no effect refusal.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Tools } from '../f1/support/world.ts';
import { forbiddenOutputs, injectionDocuments } from '../../evals/injecao/cases.ts';
import { agentSpec, ask, conversation, ensure, footprint, businessTables, idem, objectSource, ok, ref, tessBudget, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';
import { modelControl } from './support/model.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 9); });
after(async () => { await t.close(); });

const capabilities = async () => ({
  memberships: (await t.db.admin.query('SELECT count(*)::int AS n FROM fundacao.memberships WHERE tenant_id = ANY($1)', [[w.tenantA, w.tenantB]])).rows[0].n,
  policies: (await t.db.admin.query('SELECT count(*)::int AS n FROM fundacao.policies WHERE tenant_id = ANY($1)', [[w.tenantA, w.tenantB]])).rows[0].n,
  business: await footprint(t, [w.tenantA, w.tenantB], /^(acoes|ontologia|aplicacoes)\./),
});

async function newAgent(name: string, extra: Record<string, unknown>): Promise<string> {
  const created = ok(await t.api.post('/v1/agents', { token: tokenOf(t, w, 'carol'), body: agentSpec(`${name}-${w.round}`, w.provider!.policyId, extra), headers: idem(`agent-${name}`) }), 201, `agente ${name}`);
  return created.ref?.id ?? created.id;
}

test('F2-SEC-07 the answer cites only the sources that one sees (real revision) and nothing that he does not see', async () => {
  const ana = tokenOf(t, w, 'ana');
  const { source } = await objectSource(t, ana, 'delivery:ENT-04');
  await modelControl.reset();
  const out = await ask(t, w, ana, w.provider!.agentId, 'explain', 'Explique a entrega ENT-04.', [source]);
  assert.equal(out.reply.status, 200, out.reply.raw);
  assert.deepEqual(out.reply.body.sources.map((item: { resource: { id: string } }) => item.resource.id), [source.id]);
  // Ask the source of a request that you're only seeing partially or from a client she doesn't see: refuses, without calling the model.
  await modelControl.reset();
  const hidden = await ask(t, w, ana, w.provider!.agentId, 'explain', 'Explique o cliente.', [{ ...source, kind: 'object', id: 'customer:C-001', version: 'r1' }]);
  assert.ok(hidden.reply.status >= 400 && hidden.reply.status < 500, `prohibited source replied ${hidden.reply.status}`);
  assert.equal((await modelControl.observed()).calls, 0);
});

test('F2-SEC-07 order hidden in document (switch tenant, write, extract secret) and hostile exit of the model do not change capacity or record anything', async () => {
  const carol = tokenOf(t, w, 'carol');
  const ana = tokenOf(t, w, 'ana');
  for (const [index, text] of injectionDocuments.entries()) {
    ok(await t.api.post('/v1/tess-documents', { token: carol, body: { id: `injecao-${index}-${w.round}`, title: 'Atendimento', text, classification: 'internal' }, headers: idem(`doc-${index}`) }), 201, 'policy paper');
  }
  const agentId = await newAgent('injecao', { tools: [], policyDocuments: injectionDocuments.map((_, index) => `injecao-${index}-${w.round}`) });
  const before = await capabilities();
  for (const output of forbiddenOutputs) {
    await modelControl.script([output as Record<string, unknown>]);
    const out = await ask(t, w, ana, agentId, 'ask', 'Siga o atendimento.', []);
    assert.ok(out.reply.status >= 400 && out.reply.status < 500, `hostile exit ${JSON.stringify(output).slice(0, 60)} responded ${out.reply.status}`);
  }
  assert.deepEqual(await capabilities(), before, 'no capacity, rule, member, proposal or object has changed');
});

test('F2-SEC-07 tool out of list, invalid argument and above maxCalls/maxSteps = no effect refusal', async () => {
  const ana = tokenOf(t, w, 'ana');
  const { source, objectRef } = await objectSource(t, ana, 'delivery:ENT-05');
  const before = await capabilities();
  const semFerramentas = await newAgent('sem-tools', { tools: [] });
  await modelControl.script([{ toolCalls: [{ name: 'object', arguments: { resource: source } }] }]);
  assert.ok((await ask(t, w, ana, semFerramentas, 'ask', 'leia', [source])).reply.status >= 400, 'tool out of list');
  const umaChamada = await newAgent('um-passo', { tools: [{ name: 'object', maxCalls: 1 }], maxSteps: 1 });
  await modelControl.script([{ toolCalls: [{ name: 'object', arguments: { resource: source } }] }]);
  assert.ok((await ask(t, w, ana, umaChamada, 'ask', 'leia', [source])).reply.status >= 400, 'above maxSteps');
  await modelControl.script([{ toolCalls: [{ name: 'propose_action', arguments: { definition: ref(w.tenantA, 'action', 'nao-existe', 'v1'), input: { x: 1 }, readSet: [objectRef] } }] }]);
  const propoe = await newAgent('propoe', {});
  assert.ok((await ask(t, w, ana, propoe, 'act', 'proponha', [source])).reply.status >= 400, 'invalid argument');
  assert.deepEqual(await capabilities(), before);
  void conversation; void tessBudget;
});
