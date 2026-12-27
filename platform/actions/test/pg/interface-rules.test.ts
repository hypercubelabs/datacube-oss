// Actions on interfaces (like in Palantir Foundry): an Action receives objects of any kind that implements the interface; each object resolves
// for its concrete type and the interface property becomes the type by implementation. Validation and authorization are valid by type.
// Interface "stockItem" v1: code (key), label (text) and when (date, only Delivery alloy). Delivery: code→deliveryId, label→carrier, when→operationalDate.
// Order: code→orderId, label→status. ana proposes, bia approves and applies (four eyes); falls is Editor only at Delivery and Viewer in Order.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionInputs, ObjectRef, ObjectTypeRequest, ResourceRef, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { isValid } from '@datacube/contracts-ts';
import { unwrap } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, day, everyDeliveryColumn, flow, human, modeler, readRef, refusalOf, rows, str } from './world.ts';
import type { World } from './world.ts';

let w: World;
let face: ResourceRef;
const ana = () => human('ana', A, ['planners']);
const bia = () => human('bia', A, ['planners']);
const cai = () => human('cai', A, []);
const orderColumns = ['orderId', 'customerId', 'supplierId', 'status', 'amount', 'region', 'orderedAt', 'promisedDate', 'priority'];
const items = (version = 'v1') => ({ name: 'items', displayName: 'Itens', kind: 'objectList' as const, interfaceId: 'stockItem', interfaceVersion: version, required: true });
const tagSpec = (actionId: string): RulesActionDefinitionRequest => ({
  actionId, displayName: 'Etiquetar itens', separationOfDuties: true,
  parameters: [items(), { name: 'label', kind: 'value', column: { name: 'label', type: 'string', nullable: false }, required: true }],
  rules: [{ kind: 'modifyObject', target: 'items', properties: { label: { parameter: 'label' } } }],
  // Interface property criterion: in each type, the object key (deliveryId, orderId).
  submissionCriteria: [{ condition: { left: { parameter: 'items', property: 'code' }, operator: 'each is not', right: { static: str('ENT-05') } }, failureMessage: 'ENT-05 está bloqueada.' }],
});

async function evolve(typeId: string, change: (definition: ObjectTypeRequest) => ObjectTypeRequest, key: string) {
  const [head] = await rows(w, 'SELECT version_no, definition FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 ORDER BY version_no DESC LIMIT 1', [A, WS, typeId]);
  return unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), typeId, change(head.definition as ObjectTypeRequest), Number(head.version_no), key, ctx)));
}
const implement = (properties: Record<string, string>) => (d: ObjectTypeRequest): ObjectTypeRequest => ({ ...d, interfaceImplementations: [{ interface: face, properties, links: {}, actions: {} }] });
const definition = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'action', id, version: 'current' });
const propose = (who: ReturnType<typeof human>, actionId: string, inputs: ActionInputs[], readSet: ObjectRef[], key: string) =>
  w.run(A, s => w.actions.createProposal(s, who, { definition: definition(actionId), input: {}, inputs, readSet }, key, ctx)).then(unwrap);
const propertyOf = async (objectId: string, name: string) => (await rows(w, 'SELECT properties->$2 AS v FROM ontologia.objects WHERE tenant_id=$1 AND object_id=$3', [A, name, objectId]))[0]!.v;
const proposals = async (actionId: string) => (await rows(w, 'SELECT count(*)::int AS n FROM acoes.proposals WHERE tenant_id=$1 AND action_id=$2', [A, actionId]))[0]!.n;

before(async () => {
  w = await buildWorld();
  await w.seed(A);
  await w.rule(A, { policyId: 'modeler-interfaces', subject: { kind: 'human', id: 'modeler' }, resource: { kind: 'object-interface' }, operations: ['create'] });
  face = unwrap(await w.run(A, s => w.ontology.saveInterface(s, modeler(), {
    id: 'stockItem', displayName: 'Item do estoque',
    properties: [
      { column: { name: 'code', type: 'string', nullable: false }, required: true },
      { column: { name: 'label', type: 'string', nullable: true }, required: true },
      { column: { name: 'when', type: 'date', nullable: true }, required: false },
    ],
    links: [], actions: [],
  }, null, null, 'interface-stock-item', ctx))).ref;
  await evolve('delivery', implement({ code: 'deliveryId', label: 'carrier', when: 'operationalDate' }), 'delivery-implements');
  await evolve('order', implement({ code: 'orderId', label: 'status' }), 'order-implements');
  // Planners read and change both: carrier and status are of origin (user edition), operationalDate is operational.
  await w.rule(A, { policyId: 'planners-order', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'order' }, operations: ['read'], allowedColumns: orderColumns });
  await w.rule(A, { policyId: 'planners-order-write', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'order' }, operations: ['write'], allowedColumns: ['status'] });
  await w.rule(A, { policyId: 'planners-delivery-carrier', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['carrier'] });
  // falls: Editor role in Delivery (type Security tab) and Viewer in Order. No own rule in action.
  await w.rule(A, { policyId: 'share-cai-delivery', subject: { kind: 'human', id: 'cai' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read', 'write', 'propose', 'approve', 'invoke'], allowedColumns: everyDeliveryColumn });
  await w.rule(A, { policyId: 'share-cai-order', subject: { kind: 'human', id: 'cai' }, resource: { kind: 'object-type', id: 'order' }, operations: ['read'], allowedColumns: orderColumns });
  await w.register(A, tagSpec('tag-items'));
});
after(async () => { await w.close(); });

test('definition: affected types and recording properties come from the types that implement the interface', async () => {
  const d = unwrap(await w.run(A, s => w.actions.getDefinition(s, ana(), 'tag-items', ctx))).value;
  assert.ok(isValid('ActionDefinition', d));
  assert.deepEqual(d.affectedTypes.map(t => t.id).sort(), ['delivery', 'order']);
  assert.deepEqual(d.writableProperties.map(p => [p.typeId, p.property, p.owner]).sort(), [['delivery', 'carrier', 'source'], ['order', 'status', 'source']]);
  assert.deepEqual((d.input as { parameters: unknown[] }).parameters[0], items());
});

test('one person proposes on objects of two types, another approves and applies; the one who proposed does not approve', async () => {
  const delivery = await readRef(w, ana(), 'delivery:ENT-01'), order = await readRef(w, ana(), 'order:PED-1001');
  const p = await propose(ana(), 'tag-items', [{ items: { objects: [delivery, order] }, label: str('Emprestado') }], [delivery, order], 'tag-two-types');
  assert.ok(isValid('ActionProposal', p.value));
  // Each object becomes an edition of its type, with the property of the type (not the interface).
  assert.deepEqual(p.value.edits!.map(e => [e.typeId, e.objectId, e.properties]), [
    ['delivery', 'delivery:ENT-01', { carrier: str('Emprestado') }],
    ['order', 'order:PED-1001', { status: str('Emprestado') }],
  ]);
  assert.equal((await refusalOf(flow(w).approve(ana(), p))).status, 403);
  const approval = await flow(w).approve(bia(), p);
  assert.equal((await flow(w).invoke(bia(), p, approval)).value.state, 'committed');
  assert.deepEqual(await propertyOf('delivery:ENT-01', 'carrier'), str('Emprestado'));
  assert.deepEqual(await propertyOf('order:PED-1001', 'status'), str('Emprestado'));
  // Action Log: the concrete type of each change.
  const log = unwrap(await w.run(A, s => w.actions.listExecutions(s, bia(), { action: 'tag-items' }, ctx)));
  assert.deepEqual(log.items[0]!.changes.map(c => [c.typeId, c.objectId, c.property]), [['delivery', 'delivery:ENT-01', 'carrier'], ['order', 'order:PED-1001', 'status']]);
});

test('sending criteria on the interface property is valid for each type and points the object', async () => {
  const blocked = await readRef(w, ana(), 'delivery:ENT-05'), order = await readRef(w, ana(), 'order:PED-1002');
  const refused = await refusalOf(propose(ana(), 'tag-items', [{ items: { objects: [order, blocked] }, label: str('Emprestado') }], [order, blocked], 'tag-blocked'));
  assert.deepEqual([refused.status, refused.extras?.message, refused.extras?.objects], [422, 'ENT-05 está bloqueada.', ['delivery:ENT-05']]);
});

test('role in one of the types: Editor at Delivery proposes on it, but not on Order (only Viewer), no effect', async () => {
  const before = await proposals('tag-items'), status = await propertyOf('order:PED-1003', 'status');
  const delivery = await readRef(w, cai(), 'delivery:ENT-02'), order = await readRef(w, cai(), 'order:PED-1003');
  const refused = await refusalOf(propose(cai(), 'tag-items', [{ items: { objects: [delivery, order] }, label: str('Emprestado') }], [delivery, order], 'cai-both'));
  assert.equal(refused.status, 404);
  assert.equal(await proposals('tag-items'), before);
  assert.deepEqual(await propertyOf('order:PED-1003', 'status'), status);
  const own = await propose(cai(), 'tag-items', [{ items: { objects: [delivery] }, label: str('Separado') }], [delivery], 'cai-delivery');
  assert.deepEqual(own.value.edits!.map(e => e.typeId), ['delivery']);
});

test('property of the interface that the type does not connect: refused for objects of this type, accepted in others', async () => {
  await w.register(A, { actionId: 'set-when', parameters: [{ ...items(), kind: 'object', name: 'item' }, { name: 'date', kind: 'value', column: { name: 'date', type: 'date', nullable: false }, required: true }], rules: [{ kind: 'modifyObject', target: 'item', properties: { when: { parameter: 'date' } } }] });
  const order = await readRef(w, ana(), 'order:PED-1004'), delivery = await readRef(w, ana(), 'delivery:ENT-03');
  const refused = await refusalOf(propose(ana(), 'set-when', [{ item: { object: order }, date: day('2026-12-20') }], [order], 'when-order'));
  assert.equal(refused.status, 422);
  assert.match(refused.extras?.message ?? '', /does not map the interface property "when"/);
  assert.deepEqual(refused.extras?.objects, ['order:PED-1004']);
  assert.equal(await proposals('set-when'), 0);
  const ok = await propose(ana(), 'set-when', [{ item: { object: delivery }, date: day('2026-12-20') }], [delivery], 'when-delivery');
  assert.deepEqual(ok.value.edits!.map(e => [e.typeId, e.properties]), [['delivery', { operationalDate: day('2026-12-20') }]]);
});

test('definitions rejected: property outside the interface, no type connects it to a recordable, link with interface parameter, nonexistent version', async () => {
  const base = tagSpec('bad');
  const outside = await refusalOf(w.run(A, s => w.actions.registerDefinition(s, modeler(), { ...base, actionId: 'bad-outside', submissionCriteria: [], rules: [{ kind: 'modifyObject', target: 'items', properties: { carrier: { parameter: 'label' } } }] }, ctx)));
  assert.equal(outside.status, 400);
  // code connects to the key of each type (deliveryId, orderId): no Action changes the primary key.
  const key = await refusalOf(w.run(A, s => w.actions.registerDefinition(s, modeler(), { ...base, actionId: 'bad-key', submissionCriteria: [], rules: [{ kind: 'modifyObject', target: 'items', properties: { code: { parameter: 'label' } } }] }, ctx)));
  assert.equal(key.status, 422);
  assert.match(key.extras?.message ?? '', /maps "code" to a property that Actions can change/);
  const link = await refusalOf(w.run(A, s => w.actions.registerDefinition(s, modeler(), { ...base, actionId: 'bad-link', submissionCriteria: [], parameters: [...base.parameters, { name: 'other', kind: 'object', typeId: 'customer', required: true }], rules: [{ kind: 'createLink', source: 'items', target: 'other', relation: 'x' }] }, ctx)));
  assert.deepEqual([link.status, link.code], [422, 'capability_unsupported']);
  const missing = await refusalOf(w.run(A, s => w.actions.registerDefinition(s, modeler(), { ...base, actionId: 'bad-version', parameters: [items('v9'), base.parameters[1]!] }, ctx)));
  assert.equal(missing.status, 404);
});

test('type that starts to implement the interface after published Action only enters a new version', async () => {
  await w.rule(A, { policyId: 'planners-supplier', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'supplier' }, operations: ['read', 'write'], allowedColumns: ['supplierId', 'name', 'country', 'rating'] });
  const plain = await readRef(w, ana(), 'supplier:S-01');
  const notImplementing = await refusalOf(propose(ana(), 'tag-items', [{ items: { objects: [plain] }, label: str('X') }], [plain], 'supplier-plain'));
  assert.equal(notImplementing.status, 422);
  assert.match(notImplementing.extras?.message ?? '', /does not implement the interface/);
  await evolve('supplier', implement({ code: 'supplierId', label: 'name' }), 'supplier-implements');
  const supplier = await readRef(w, ana(), 'supplier:S-01');
  const late = await refusalOf(propose(ana(), 'tag-items', [{ items: { objects: [supplier] }, label: str('X') }], [supplier], 'supplier-late'));
  assert.equal(late.status, 422);
  assert.match(late.extras?.message ?? '', /not one of the object types of this Action/);
  const v2 = await w.run(A, async s => unwrap(await w.actions.createDefinition(s, modeler(), tagSpec('tag-items'), 1, 'tag-items-v2', ctx)));
  assert.deepEqual(v2.value.affectedTypes.map(t => t.id).sort(), ['delivery', 'order', 'supplier']);
  const p = await propose(ana(), 'tag-items', [{ items: { objects: [supplier] }, label: str('Fornecedor Emprestado') }], [supplier], 'supplier-v2');
  assert.deepEqual(p.value.edits!.map(e => [e.typeId, e.properties]), [['supplier', { name: str('Fornecedor Emprestado') }]]);
});
