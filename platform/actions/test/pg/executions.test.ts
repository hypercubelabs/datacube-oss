// DAT-245 pilot validation. A rule-based action changes the source property carrier with a second person's approval.
// The receipt stores before and after values. The action log, object history and type usage respect the reader's policy.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionExecutionPage, ActionInputs, ObjectRef, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { isValid } from '@datacube/contracts-ts';
import { Denied, unwrap } from '../../src/index.ts';
import type { ExecutionListQuery } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, day, everyDeliveryColumn, flow, human, modeler, readRef, refusalOf, str } from './world.ts';
import type { World } from './world.ts';

let w: World;
const bia = () => human('bia', A, ['modelers']);
const carrierSpec = (actionId: string): RulesActionDefinitionRequest => ({
  actionId, separationOfDuties: true,
  parameters: [{ name: 'delivery', kind: 'object', typeId: 'delivery', required: true }, { name: 'carrier', kind: 'value', column: { name: 'carrier', type: 'string', nullable: false }, required: true }],
  rules: [{ kind: 'modifyObject', target: 'delivery', properties: { carrier: { parameter: 'carrier' } } }],
});
const list = (who: ReturnType<typeof human>, query: ExecutionListQuery) => w.run(A, s => w.actions.listExecutions(s, who, query, ctx));
const page = async (who: ReturnType<typeof human>, query: ExecutionListQuery): Promise<ActionExecutionPage> => { const r = await list(who, query); if (r instanceof Denied) throw r.refusal; assert.ok(isValid('ActionExecutionPage', r)); return r; };
const tick = () => { w.clock.current = new Date(w.clock.current.getTime() + 1000); };

async function propose(actionId: string, inputs: ActionInputs[], refs: ObjectRef[], key: string) {
  return unwrap(await w.run(A, s => w.actions.createProposal(s, modeler(), { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: actionId, version: 'current' }, input: {}, inputs, readSet: refs }, key, ctx)));
}

before(async () => {
  w = await buildWorld();
  await w.seed(A);
  await w.rule(A, { policyId: 'modelers-actions', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'action' }, operations: ['create', 'read', 'propose', 'approve', 'invoke'] });
});
after(async () => { await w.close(); });

test('Action with rules changes property of origin; who proposed, who approved, before and after exit the list of executions', async () => {
  const definition = await w.register(A, carrierSpec('registrar-transportadora'));
  assert.deepEqual(definition.value.writableProperties, [{ typeId: 'delivery', property: 'carrier', owner: 'source', effect: 'writeback' }]);
  const ref = await readRef(w, modeler(), 'delivery:ENT-01');
  const p = await propose('registrar-transportadora', [{ delivery: { object: ref }, carrier: str('Transportadora Z') }], [ref], 'carrier-1');
  assert.equal(p.value.proposerSubjectId, 'modeler');
  assert.equal(p.value.createdAt, w.clock.current.toISOString());
  // Four eyes: the one who proposed does not approve; another approves and applies.
  assert.equal((await refusalOf(flow(w).approve(modeler(), p))).status, 403);
  const a = await flow(w).approve(bia(), p);
  tick();
  await flow(w).invoke(bia(), p, a);
  assert.deepEqual(unwrap(await w.run(A, s => w.ontology.getObject(s, modeler(), ref.objectId, ctx))).properties.carrier, str('Transportadora Z'));

  const byObject = await page(modeler(), { object: 'delivery:ENT-01' });
  assert.equal(byObject.items.length, 1);
  const item = byObject.items[0]!;
  assert.equal(item.proposal.id, p.value.ref.id);
  assert.equal(item.definition.id, 'registrar-transportadora');
  assert.deepEqual(item.proposedBy, { kind: 'person', subjectId: 'modeler' });
  assert.equal(item.approvedBy.subjectId, 'bia');
  assert.equal(item.appliedBy, 'bia');
  assert.equal(item.appliedAt, w.clock.current.toISOString());
  assert.deepEqual(item.changes, [{ kind: 'modifyObject', typeId: 'delivery', objectId: 'delivery:ENT-01', property: 'carrier', relation: null, targetId: null, before: str('Transportadora X'), after: str('Transportadora Z'), beforeRecorded: true }]);
  for (const query of [{ action: 'registrar-transportadora' }, { type: 'delivery' }, { proposal: p.value.ref.id }, { since: item.appliedAt }]) assert.equal((await page(modeler(), query)).items.length, 1, JSON.stringify(query));
  for (const query of [{ type: 'supplier' }, { object: 'delivery:ENT-02' }, { since: new Date(Date.parse(item.appliedAt) + 1000).toISOString() }]) assert.equal((await page(modeler(), query)).items.length, 0, JSON.stringify(query));
});

test('execution of the legacy action enters history; newest first and cursor page', async () => {
  await w.register(A);
  const ana = human('ana', A, ['planners']);
  const p = await flow(w).propose(ana, { delivery: 'delivery:ENT-01', date: '2026-10-07' });
  const a = await flow(w).approve(ana, p);
  tick();
  await flow(w).invoke(ana, p, a);
  const all = await page(modeler(), { object: 'delivery:ENT-01' });
  assert.deepEqual(all.items.map(i => i.definition.id), ['alterar-data-entrega', 'registrar-transportadora']);
  assert.deepEqual(all.items[0]!.changes, [{ kind: 'modifyObject', typeId: 'delivery', objectId: 'delivery:ENT-01', property: 'operationalDate', relation: null, targetId: null, before: { type: 'null', value: null }, after: day('2026-10-07'), beforeRecorded: true }]);
  assert.deepEqual(all.items[0]!.proposedBy, { kind: 'person', subjectId: 'ana' });
  const first = await page(modeler(), { object: 'delivery:ENT-01', limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await page(modeler(), { object: 'delivery:ENT-01', limit: 1, cursor: first.nextCursor! });
  assert.deepEqual(second.items.map(i => i.definition.id), ['registrar-transportadora']);
  assert.equal(second.nextCursor, null);
  // The cursor is stuck to the filters.
  assert.equal((await refusalOf(list(modeler(), { object: 'delivery:ENT-02', limit: 1, cursor: first.nextCursor! }))).status, 400);
});

test('list of executions follows the policy of those who read: hidden column does not exit, filter without reading is 404', async () => {
  // Read the action and delivery, but not the carrier column: the edited value never appears.
  await w.rule(A, { policyId: 'nocarrier-delivery', subject: { kind: 'human', id: 'nocarrier' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn.filter(c => c !== 'carrier') });
  await w.rule(A, { policyId: 'nocarrier-actions', subject: { kind: 'human', id: 'nocarrier' }, resource: { kind: 'action' }, operations: ['read'] });
  const seen = await page(human('nocarrier'), { object: 'delivery:ENT-01' });
  assert.ok(!JSON.stringify(seen).includes('Transportadora'));
  assert.ok(seen.items.every(i => i.changes.every(c => c.property !== 'carrier')));
  // No reading of the action or object: 404, how to read the action or object.
  const stranger = human('stranger');
  assert.equal(((await list(stranger, { action: 'registrar-transportadora' })) as Denied).refusal.status, 404);
  assert.equal(((await list(stranger, { object: 'delivery:ENT-01' })) as Denied).refusal.status, 404);
  assert.equal(((await list(human('nocarrier'), { action: 'nao-existe' })) as Denied).refusal.status, 404);
  // Without filter, people who don't read anything get an empty list.
  assert.deepEqual((await page(stranger, {})).items, []);
  for (const query of [{ object: 'x y' }, { since: 'ontem' }, { type: '9x' }, { action: 'a b' }]) assert.equal((await refusalOf(list(modeler(), query))).status, 400, JSON.stringify(query));
});

test('key refusal definition and FK of projected link; derivative continues out', async () => {
  for (const property of ['deliveryId', 'orderId', 'delayDays']) {
    const spec = carrierSpec('recusa-' + property.toLowerCase());
    spec.rules = [{ kind: 'modifyObject', target: 'delivery', properties: { [property]: { parameter: 'carrier' } } }];
    assert.equal((await refusalOf(w.register(A, spec))).status, 400, property);
  }
});
