// Antology Manager: The "User edits" and "Actions" keys are valid on the server, proposal and application.
// Two people: ana proposes, bia approves and applies (who proposes does not approve). Shutting down and reconnecting is a new version of the type, like any metadata.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionInputs, ObjectRef, ObjectTypeRequest, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { unwrap } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, day, flow, human, modeler, readRef, refusalOf, rows } from './world.ts';
import type { World } from './world.ts';

let w: World;
const ana = () => human('ana', A, ['planners']);
const bia = () => human('bia', A, ['planners']);
const customerColumns = ['customerId', 'name', 'segment', 'region', 'creditLimit', 'contactEmail'];
const loanSpec = (actionId: string): RulesActionDefinitionRequest => ({
  actionId, separationOfDuties: true,
  parameters: [
    { name: 'items', kind: 'objectList', typeId: 'delivery', required: true },
    { name: 'date', kind: 'value', column: { name: 'date', type: 'date', nullable: false }, required: true },
    { name: 'origin', kind: 'object', typeId: 'customer', required: true },
  ],
  rules: [
    { kind: 'modifyObject', target: 'items', properties: { operationalDate: { parameter: 'date' } } },
    { kind: 'createLink', source: 'items', target: 'origin', relation: 'loanOrigin' },
  ],
});

// New version of the type from the recorded definition, changing only what is asked (the rest remains the same).
async function evolve(typeId: string, change: (definition: ObjectTypeRequest) => ObjectTypeRequest, key: string) {
  const [head] = await rows(w, 'SELECT version_no, definition FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 ORDER BY version_no DESC LIMIT 1', [A, WS, typeId]);
  return unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), typeId, change(head.definition as ObjectTypeRequest), Number(head.version_no), key, ctx)));
}
let switches = 0;
const capabilities = (typeId: string, flags: Pick<ObjectTypeRequest, 'editsEnabled' | 'actionsEnabled'>) => evolve(typeId, d => ({ ...d, ...flags }), `capabilities-${++switches}`);

async function loanInputs(delivery: string, customer: string, date: string) {
  const items = [await readRef(w, ana(), delivery)], origin = await readRef(w, ana(), customer);
  return { inputs: [{ items: { objects: items }, date: day(date), origin: { object: origin } }] as ActionInputs[], refs: [...items, origin] as ObjectRef[] };
}
const propose = (actionId: string, { inputs, refs }: { inputs: ActionInputs[]; refs: ObjectRef[] }, key: string) =>
  w.run(A, s => w.actions.createProposal(s, ana(), { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: actionId, version: 'current' }, input: {}, inputs, readSet: refs }, key, ctx)).then(unwrap);
const loans = async (delivery: string) => (await rows(w, "SELECT target_object_id FROM ontologia.relations WHERE source_object_id=$1 AND relation_type='loanOrigin'", [delivery])).map(r => r.target_object_id);
const dateOf = async (delivery: string) => (await rows(w, "SELECT properties->'operationalDate' AS v FROM ontologia.objects WHERE object_id=$1", [delivery]))[0]!.v;

before(async () => {
  w = await buildWorld();
  await w.seed(A);
  await evolve('delivery', d => ({ ...d, relations: [...d.relations, { name: 'loanOrigin', targetType: { tenantId: A, workspaceId: WS, kind: 'object-type', id: 'customer', version: 'current' }, cardinality: 'many', onDelete: 'unlink' }] }), 'loan-origin');
  await w.run(A, s => w.ontology.projectType(s, WS, 'delivery', { requestId: 'reproject-loan' }));
  await w.rule(A, { policyId: 'planners-customer-read', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'customer' }, operations: ['read'], allowedColumns: customerColumns });
  await w.register(A, loanSpec('emprestimo'));
  await w.register(A);
});
after(async () => { await w.close(); });

test('"User edits" disabled: no Action changes the type, neither in the proposal nor in the application; reconnected, back in value', async () => {
  const before = await dateOf('delivery:ENT-01');
  const pending = await propose('emprestimo', await loanInputs('delivery:ENT-01', 'customer:C-001', '2026-12-01'), 'edits-pending');

  const off = await capabilities('delivery', { editsEnabled: false });
  assert.equal(off.editsEnabled, false);
  // New proposal: refused with motive and where to reconnect.
  const refused = await refusalOf(propose('emprestimo', await loanInputs('delivery:ENT-01', 'customer:C-001', '2026-12-02'), 'edits-off'));
  assert.equal(refused.status, 422);
  assert.equal(refused.code, 'capability_unsupported');
  assert.match(refused.extras?.message ?? '', /User edits are turned off .*Capabilities/);
  // Action of an estate (old format) does not propose either.
  const legacy = await refusalOf(flow(w).propose(ana(), { key: 'legacy-off' }));
  assert.deepEqual([legacy.status, legacy.code], [422, 'capability_unsupported']);
  // Proposal made before disconnecting: approved by another person, application refuses without effect.
  const approval = await flow(w).approve(bia(), pending);
  const late = await refusalOf(flow(w).invoke(bia(), pending, approval));
  assert.deepEqual([late.status, late.code], [422, 'capability_unsupported']);
  assert.deepEqual(await loans('delivery:ENT-01'), []);
  assert.deepEqual(await dateOf('delivery:ENT-01'), before);

  const on = await capabilities('delivery', { editsEnabled: true });
  assert.equal(on.editsEnabled, true);
  const again = await propose('emprestimo', await loanInputs('delivery:ENT-01', 'customer:C-001', '2026-12-03'), 'edits-on');
  assert.equal((await refusalOf(flow(w).approve(ana(), again))).status, 403);
  const a = await flow(w).approve(bia(), again);
  assert.equal((await flow(w).invoke(bia(), again, a)).value.state, 'committed');
  assert.deepEqual(await loans('delivery:ENT-01'), ['customer:C-001']);
  assert.deepEqual(await dateOf('delivery:ENT-01'), day('2026-12-03'));
});

test('"Actions" disabled in parameter type: object does not enter Action; key appears in type version', async () => {
  const off = await capabilities('customer', { actionsEnabled: false });
  assert.equal(off.actionsEnabled, false);
  assert.equal(unwrap(await w.run(A, s => w.ontology.getTypeVersion(s, ana(), 'customer', 'current', ctx))).actionsEnabled, false);
  const refused = await refusalOf(propose('emprestimo', await loanInputs('delivery:ENT-02', 'customer:C-002', '2026-12-04'), 'actions-off'));
  assert.equal(refused.status, 422);
  assert.match(refused.extras?.message ?? '', /Actions are turned off/);
  assert.deepEqual(refused.details, [{ field: 'origin', reason: 'unsupported' }]);
  assert.deepEqual(await loans('delivery:ENT-02'), []);

  await capabilities('customer', { actionsEnabled: true });
  const p = await propose('emprestimo', await loanInputs('delivery:ENT-02', 'customer:C-002', '2026-12-04'), 'actions-on');
  assert.equal(p.value.edits!.length, 2);
});

test('property without editing by Actions refuses proposal and already approved application, no effect; reconnect allows to apply', async () => {
  const object = 'delivery:ENT-03', customer = 'customer:C-001', before = await dateOf(object);
  const pending = await propose('emprestimo', await loanInputs(object, customer, '2026-12-05'), 'property-pending');
  const approval = await flow(w).approve(bia(), pending);
  const editable = (enabled: boolean, key: string) => evolve('delivery', d => ({ ...d, properties: d.properties.map(p => p.column.name === 'operationalDate' ? { ...p, editable: enabled } : p) }), key);
  const off = await editable(false, 'property-off');
  assert.equal(off.properties.find(p => p.column.name === 'operationalDate')!.editable, false);
  const refused = await refusalOf(propose('emprestimo', await loanInputs(object, customer, '2026-12-06'), 'property-new-refused'));
  assert.deepEqual([refused.status, refused.code], [422, 'capability_unsupported']);
  assert.match(refused.extras?.message ?? '', /Users cannot edit .* through actions .*Properties/);
  const late = await refusalOf(flow(w).invoke(bia(), pending, approval));
  assert.deepEqual([late.status, late.code], [422, 'capability_unsupported']);
  assert.deepEqual(await dateOf(object), before); assert.deepEqual(await loans(object), []);
  await editable(true, 'property-on');
  const again = await propose('emprestimo', await loanInputs(object, customer, '2026-12-07'), 'property-enabled');
  const a = await flow(w).approve(bia(), again);
  assert.equal((await flow(w).invoke(bia(), again, a)).value.state, 'committed');
  assert.deepEqual(await dateOf(object), day('2026-12-07')); assert.deepEqual(await loans(object), [customer]);
});

test('Mandatory property refusal Action that would leave it null and void and accept completed value', async () => {
  const object = 'delivery:ENT-04', customer = 'customer:C-002', before = await dateOf(object);
  const spec = loanSpec('nullable-date');
  spec.parameters = spec.parameters.map(p => p.name === 'date' && p.kind === 'value' ? { ...p, required: false, column: { ...p.column, nullable: true } } : p);
  await w.register(A, spec);
  const empty = await loanInputs(object, customer, '2026-12-08'); empty.inputs[0]!.date = { type: 'null', value: null };
  const pending = await propose('nullable-date', empty, 'required-pending');
  const approval = await flow(w).approve(bia(), pending);
  await evolve('delivery', d => ({ ...d, properties: d.properties.map(p => p.column.name === 'operationalDate' ? { ...p, required: true } : p) }), 'property-required');
  const late = await refusalOf(flow(w).invoke(bia(), pending, approval));
  assert.deepEqual([late.status, late.code], [422, 'invalid_schema']); assert.match(late.extras?.message ?? '', /is required/);
  assert.deepEqual(await dateOf(object), before); assert.deepEqual(await loans(object), []);
  const refused = await refusalOf(propose('nullable-date', empty, 'required-empty'));
  assert.deepEqual([refused.status, refused.code], [422, 'invalid_schema']);
  assert.match(refused.extras?.message ?? '', /is required/);
  assert.deepEqual(await dateOf(object), before); assert.deepEqual(await loans(object), []);
  const good = await propose('nullable-date', await loanInputs(object, customer, '2026-12-08'), 'required-filled');
  const a = await flow(w).approve(bia(), good);
  assert.equal((await flow(w).invoke(bia(), good, a)).value.state, 'committed');
  assert.deepEqual(await dateOf(object), day('2026-12-08'));
});
