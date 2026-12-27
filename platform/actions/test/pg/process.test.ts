// DAT-270 (front ANL, ANL-03): the Actions process on objects of a type (Vertex Process tab). Each delivery is one case; each Action applied to it
// is an event in the order in which it was applied. The template exits the actual executions, with the same log reading as the action.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionInputs, ActionProcess, ObjectRef, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { isValid } from '@datacube/contracts-ts';
import { Denied, unwrap } from '../../src/index.ts';
import type { ProcessQuery } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, flow, human, modeler, readRef, refusalOf, str } from './world.ts';
import type { World } from './world.ts';

let w: World;
const bia = () => human('bia', A, ['modelers']);
const ana = () => human('ana', A, ['planners']);
const carrierSpec: RulesActionDefinitionRequest = {
  actionId: 'registrar-transportadora', displayName: 'Registrar transportadora', separationOfDuties: true,
  parameters: [{ name: 'delivery', kind: 'object', typeId: 'delivery', required: true }, { name: 'carrier', kind: 'value', column: { name: 'carrier', type: 'string', nullable: false }, required: true }],
  rules: [{ kind: 'modifyObject', target: 'delivery', properties: { carrier: { parameter: 'carrier' } } }],
};
const process = (who: ReturnType<typeof human>, query: ProcessQuery) => w.run(A, s => w.actions.actionProcess(s, who, query, ctx));
const model = async (who: ReturnType<typeof human>, query: ProcessQuery): Promise<ActionProcess> => { const r = await process(who, query); if (r instanceof Denied) throw r.refusal; assert.ok(isValid('ActionProcess', r)); return r; };
const tick = (seconds: number) => { w.clock.current = new Date(w.clock.current.getTime() + seconds * 1000); };

async function changeDate(delivery: string, date: string) {
  const p = await flow(w).propose(ana(), { delivery, date });
  const a = await flow(w).approve(ana(), p);
  await flow(w).invoke(ana(), p, a);
}
async function setCarrier(delivery: string, carrier: string) {
  const ref: ObjectRef = await readRef(w, modeler(), delivery);
  const inputs: ActionInputs[] = [{ delivery: { object: ref }, carrier: str(carrier) }];
  const p = unwrap(await w.run(A, s => w.actions.createProposal(s, modeler(), { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: 'registrar-transportadora', version: 'current' }, input: {}, inputs, readSet: [ref] }, `carrier-${delivery}`, ctx)));
  const a = await flow(w).approve(bia(), p);
  await flow(w).invoke(bia(), p, a);
}

before(async () => {
  w = await buildWorld();
  await w.seed(A);
  await w.rule(A, { policyId: 'modelers-actions', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'action' }, operations: ['create', 'read', 'propose', 'approve', 'invoke'] });
  await w.register(A);
  await w.register(A, carrierSpec);
});
after(async () => { await w.close(); });

test('without execution: empty process, without inventing step', async () => {
  const empty = await model(modeler(), { type: 'delivery' });
  assert.deepEqual({ ...empty, steps: empty.steps.length, transitions: empty.transitions.length, variants: empty.variants.length }, { type: 'delivery', since: null, executions: 0, events: 0, cases: 0, truncated: false, firstAt: null, lastAt: null, steps: 0, transitions: 0, variants: 0, variantCount: 0 });
});

test('cases per object, steps, transitions with medium time and variants come out of the executions applied', async () => {
  const start = w.clock.current.getTime();
  await changeDate('delivery:ENT-01', '2026-10-05');
  tick(60);
  await setCarrier('delivery:ENT-01', 'Transportadora Z');
  tick(60);
  await changeDate('delivery:ENT-02', '2026-10-06');
  tick(180);
  await setCarrier('delivery:ENT-02', 'Transportadora Y');
  tick(60);
  await changeDate('delivery:ENT-03', '2026-10-07');

  const p = await model(modeler(), { type: 'delivery' });
  assert.equal(p.executions, 5);
  assert.equal(p.events, 5);
  assert.equal(p.cases, 3);
  assert.equal(p.truncated, false);
  assert.equal(p.firstAt, new Date(start).toISOString());
  assert.equal(p.lastAt, w.clock.current.toISOString());
  assert.deepEqual(p.steps, [
    { action: 'alterar-data-entrega', name: 'alterar-data-entrega', events: 3, cases: 3, starts: 3, ends: 1, avgSecondsFromPrevious: null },
    { action: 'registrar-transportadora', name: 'Registrar transportadora', events: 2, cases: 2, starts: 0, ends: 2, avgSecondsFromPrevious: 120 },
  ]);
  assert.deepEqual(p.transitions, [{ from: 'alterar-data-entrega', to: 'registrar-transportadora', count: 2, cases: 2, avgSeconds: 120 }]);
  assert.deepEqual(p.variants, [
    { path: ['alterar-data-entrega', 'registrar-transportadora'], cases: 2, avgSeconds: 120 },
    { path: ['alterar-data-entrega'], cases: 1, avgSeconds: 0 },
  ]);
  assert.equal(p.variantCount, 2);

  // From an instant: only executions from it (ENT-02 enters in half).
  const since = new Date(start + 120_000).toISOString();
  const recent = await model(modeler(), { type: 'delivery', since });
  assert.equal(recent.since, since);
  assert.equal(recent.executions, 3);
  assert.deepEqual(recent.variants.map(v => [v.path, v.cases]), [[['alterar-data-entrega'], 1], [['alterar-data-entrega', 'registrar-transportadora'], 1]]);

  // Another guy, no execution on him: empty.
  assert.equal((await model(modeler(), { type: 'supplier' })).cases, 0);
});

test('process follows the policy of those who read: without reading the type is 404; without reading the actions, no event; invalid entry is 400', async () => {
  // Those who read the delivery and actions see the same process.
  assert.equal((await model(human('rita', A, ['readers']), { type: 'delivery' })).cases, 3);
  // Who doesn't read the guy: 404, how to open the guy.
  assert.equal(((await process(human('stranger'), { type: 'delivery' })) as Denied).refusal.status, 404);
  assert.equal(((await process(modeler(), { type: 'nao-existe' })) as Denied).refusal.status, 404);
  // Read the type but no action: the process leaves empty, without leaking execution.
  await w.rule(A, { policyId: 'typeonly-delivery', subject: { kind: 'human', id: 'typeonly' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: ['deliveryId'] });
  const blind = await model(human('typeonly'), { type: 'delivery' });
  assert.deepEqual([blind.executions, blind.cases, blind.steps.length], [0, 0, 0]);
  for (const query of [{ type: '9x' }, { type: 'delivery', since: 'ontem' }, {}] as ProcessQuery[]) assert.equal((await refusalOf(process(modeler(), query))).status, 400, JSON.stringify(query));
});
