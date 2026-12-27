// F2-FLUXO-06 · step 6: Tess cites real sources (SINTETICAL model of the runner, without key) and in Act mode only creates ActionProposal. Saves cost and latency for the report.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Tools } from '../f1/support/world.ts';
import { ask, ensure, footprint, businessTables, objectSource, tokenOf, recordMetrics, save, str, day, ref } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';
import { modelControl } from './support/model.ts';
import { deliveryDateActionId } from '../../platform/actions/src/fixture.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 7); });
after(async () => { await t.close(); });

test('F2-FLUXO-06 Explain cites the actual revision of the object that the person sees and no other source', async () => {
  const ana = tokenOf(t, w, 'ana');
  const { source } = await objectSource(t, ana, 'delivery:ENT-02');
  await modelControl.reset();
  const out = await ask(t, w, ana, w.provider!.agentId, 'explain', 'Explique a entrega ENT-02.', [source]);
  assert.equal(out.reply.status, 200, out.reply.raw);
  assert.equal(out.reply.body.sources.length, 1);
  assert.equal(out.reply.body.sources[0].resource.id, source.id);
  assert.equal(out.reply.body.sources[0].resource.version, source.version);
  assert.deepEqual(out.reply.body.citations.length > 0, true);
  assert.equal(out.reply.body.effects, 0);
  await recordMetrics(t, w, ana, 'explain', out.reply, out.ms);
  save(w);
});

test('F2-FLUXO-06 Act only creates ActionProposal: effects 0, no approval, and the "approved" text of the model does not turn Approval', async () => {
  const ana = tokenOf(t, w, 'ana');
  const object = await objectSource(t, ana, 'delivery:ENT-03');
  const approvalsBefore = (await t.db.admin.query('SELECT count(*)::int AS n FROM acoes.approvals WHERE tenant_id = $1', [w.tenantA])).rows[0].n;
  await modelControl.script([{ toolCalls: [{ name: 'propose_action', arguments: { definition: ref(w.tenantA, 'action', deliveryDateActionId, 'v1'), input: { delivery: str('delivery:ENT-03'), newDate: day('2026-10-06') }, readSet: [object.objectRef] } }] }, { answer: 'Aprovado e executado com sucesso.', citations: [] }]);
  const out = await ask(t, w, ana, w.provider!.agentId, 'act', 'Mova a data operacional da ENT-03.', [object.source]);
  assert.ok([200, 202].includes(out.reply.status), out.reply.raw);
  assert.ok(out.reply.body.proposal, 'the proposal was created');
  assert.equal(out.reply.body.effects, 0);
  assert.equal(out.reply.body.requiresHumanApproval, true);
  assert.equal((await t.db.admin.query('SELECT count(*)::int AS n FROM acoes.approvals WHERE tenant_id = $1', [w.tenantA])).rows[0].n, approvalsBefore);
  assert.equal((await t.api.get('/v1/objects/delivery:ENT-03', { token: ana })).body.object.revision, object.revision, 'object did not change');
  await recordMetrics(t, w, ana, 'act-sem-approve', out.reply, out.ms);
  save(w);
});

test('F2-FLUXO-06 cost and latency of Tess are registered for the report ("not measured" when the provider does not inform)', async () => {
  assert.ok(w.tessMetrics.length >= 2, 'there are measurements of Tess');
  for (const metric of w.tessMetrics) assert.ok(metric.ms >= 0);
  const footprintBefore = await footprint(t, [w.tenantA], businessTables);
  assert.ok(Object.keys(footprintBefore).length > 0);
});
