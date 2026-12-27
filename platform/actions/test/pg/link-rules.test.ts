// Pilot trial: Action that changes operational property and creates manual links (primary and loan destination), with four eyes.
// Those who propose and approve write only the operational property of the type of origin (the rule that the creator of the type receives) and only read the type
// of destination. Creating the link requires the same as "Create link" outside Actions: written in the type of source and reading of the target.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionInputs, ObjectRef, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { fixtureDatasets, fixtureTypes } from '@datacube/ontology/fixture';
import { unwrap } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, day, everyDeliveryColumn, flow, human, modeler, readRef, refusalOf, rows } from './world.ts';
import type { World } from './world.ts';

let w: World;
const ana = () => human('ana', A, ['planners']);
const bia = () => human('bia', A, ['planners']);
const customerColumns = ['customerId', 'name', 'segment', 'region', 'creditLimit', 'contactEmail'];
const typeRef = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'object-type', id, version: 'current' });
const loanSpec = (actionId: string): RulesActionDefinitionRequest => ({
  actionId, separationOfDuties: true,
  parameters: [
    { name: 'items', kind: 'objectList', typeId: 'delivery', required: true },
    { name: 'date', kind: 'value', column: { name: 'date', type: 'date', nullable: false }, required: true },
    { name: 'origin', kind: 'object', typeId: 'customer', required: true },
    { name: 'destination', kind: 'object', typeId: 'customer', required: true },
  ],
  rules: [
    { kind: 'modifyObject', target: 'items', properties: { operationalDate: { parameter: 'date' } } },
    { kind: 'createLink', source: 'items', target: 'origin', relation: 'loanOrigin' },
    { kind: 'createLink', source: 'items', target: 'destination', relation: 'loanDestination' },
  ],
});
const propose = (who: ReturnType<typeof human>, actionId: string, inputs: ActionInputs[], refs: ObjectRef[], key: string) =>
  w.run(A, s => w.actions.createProposal(s, who, { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: actionId, version: 'current' }, input: {}, inputs, readSet: refs }, key, ctx)).then(unwrap);

before(async () => {
  w = await buildWorld();
  await w.seed(A);
  // Manual Links Delivery -> Customer, such as "Origem/Destino of the loan" (Photograph -> Unit) in the test.
  const head = unwrap(await w.run(A, s => w.ontology.getTypeVersion(s, modeler(), 'delivery', 'current', ctx)));
  const body = fixtureTypes({ tenantId: A, workspaceId: WS }, { ...fixtureDatasets, deliveries: head.projection.source.resource.id }).delivery;
  body.relations = [...body.relations, ...['loanOrigin', 'loanDestination'].map(name => ({ name, targetType: typeRef('customer'), cardinality: 'many' as const, onDelete: 'unlink' as const }))];
  unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'delivery', body, Number(head.ref.version.slice(1)), 'loan-links', ctx)));
  await w.run(A, s => w.ontology.projectType(s, WS, 'delivery', { requestId: 'reproject-loan' }));
  // The planners read the Customer (target), without writing any on it; in the Delivery they write only operationalDate (rules of the world).
  await w.rule(A, { policyId: 'planners-customer-read', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'customer' }, operations: ['read'], allowedColumns: customerColumns });
});
after(async () => { await w.close(); });

test('Action with "Create link(s)": proposes, another person approves and applies; the links remain in trace', async () => {
  await w.register(A, loanSpec('registrar-emprestimo'));
  const items = [await readRef(w, ana(), 'delivery:ENT-01'), await readRef(w, ana(), 'delivery:ENT-02')];
  const origin = await readRef(w, ana(), 'customer:C-001'), destination = await readRef(w, ana(), 'customer:C-002');
  const inputs: ActionInputs[] = [{ items: { objects: items }, date: day('2026-12-01'), origin: { object: origin }, destination: { object: destination } }];
  const p = await propose(ana(), 'registrar-emprestimo', inputs, [...items, origin, destination], 'loan-1');
  assert.deepEqual(p.value.edits!.map(e => e.kind).sort(), ['createLink', 'createLink', 'createLink', 'createLink', 'modifyObject', 'modifyObject']);
  // Nothing changes before approval.
  assert.equal((await rows(w, "SELECT 1 FROM ontologia.relations WHERE relation_type IN ('loanOrigin','loanDestination')")).length, 0);
  // Four eyes: whoever proposed doesn't approve.
  assert.equal((await refusalOf(flow(w).approve(ana(), p))).status, 403);
  const a = await flow(w).approve(bia(), p);
  assert.equal((await flow(w).invoke(bia(), p, a)).value.state, 'committed');

  const links = unwrap(await w.run(A, s => w.ontology.listRelations(s, ana(), 'customer:C-002', { limit: 100 }, ctx)));
  assert.deepEqual(links.items.filter(r => r.relationType === 'loanDestination').map(r => r.source.objectId).sort(), ['delivery:ENT-01', 'delivery:ENT-02']);
  const back = unwrap(await w.run(A, s => w.ontology.listRelations(s, ana(), 'delivery:ENT-01', { limit: 100 }, ctx)));
  assert.deepEqual(back.items.filter(r => r.relationType.startsWith('loan')).map(r => [r.relationType, r.target.objectId]).sort(), [['loanDestination', 'customer:C-002'], ['loanOrigin', 'customer:C-001']]);
  assert.deepEqual(unwrap(await w.run(A, s => w.ontology.getObject(s, ana(), 'delivery:ENT-01', ctx))).properties.operationalDate, day('2026-12-01'));

  // Track: List of executions (Log of the action, object history) with whom it proposed, who approved and the bonds created; audit of each rule.
  const log = await w.run(A, s => w.actions.listExecutions(s, ana(), { object: 'delivery:ENT-01' }, ctx));
  assert.ok(!('refusal' in log));
  const item = log.items[0]!;
  assert.equal(item.proposedBy.subjectId, 'ana');
  assert.equal(item.approvedBy.subjectId, 'bia');
  assert.deepEqual(item.changes.filter(c => c.kind === 'createLink' && c.objectId === 'delivery:ENT-01').map(c => [c.relation, c.targetId]).sort(), [['loanDestination', 'customer:C-002'], ['loanOrigin', 'customer:C-001']]);
  const audit = await rows(w, "SELECT operation, subject_id FROM fundacao.audit WHERE operation IN ('ontology.action.createLink','ontology.relation.link') AND decision='allowed'");
  assert.equal(audit.filter(r => r.operation === 'ontology.action.createLink' && r.subject_id === 'bia').length, 4);
  assert.equal(audit.filter(r => r.operation === 'ontology.relation.link' && r.subject_id === 'bia').length, 4);
});

test('link by Action follows the rule of "Create link": without writing in the type of origin, 404 no effect', async () => {
  // Only the rules of bond: refusal comes from lack of writing in Delivery, not modified property.
  const spec = loanSpec('emprestimo-recusado');
  spec.parameters = spec.parameters.filter(p => p.name !== 'date');
  spec.rules = spec.rules.filter(r => r.kind === 'createLink');
  await w.register(A, spec);
  await w.rule(A, { policyId: 'reader-delivery', subject: { kind: 'human', id: 'leitor' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn });
  await w.rule(A, { policyId: 'reader-customer', subject: { kind: 'human', id: 'leitor' }, resource: { kind: 'object-type', id: 'customer' }, operations: ['read'], allowedColumns: customerColumns });
  await w.rule(A, { policyId: 'reader-actions', subject: { kind: 'human', id: 'leitor' }, resource: { kind: 'action' }, operations: ['read', 'propose'] });
  const leitor = human('leitor');
  const items = [await readRef(w, leitor, 'delivery:ENT-03')];
  const origin = await readRef(w, leitor, 'customer:C-003'), destination = await readRef(w, leitor, 'customer:C-004');
  const inputs: ActionInputs[] = [{ items: { objects: items }, origin: { object: origin }, destination: { object: destination } }];
  assert.equal((await refusalOf(propose(leitor, 'emprestimo-recusado', inputs, [...items, origin, destination], 'loan-denied'))).status, 404);
  // With written in the Delivery (any property, as in "Create link") and only read from Customer, the same proposal passes.
  await w.rule(A, { policyId: 'reader-delivery-write', subject: { kind: 'human', id: 'leitor' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'] });
  const fresh = [await readRef(w, leitor, 'delivery:ENT-03')];
  const ok = await propose(leitor, 'emprestimo-recusado', [{ ...inputs[0]!, items: { objects: fresh } }], [...fresh, origin, destination], 'loan-allowed');
  assert.equal(ok.value.edits!.length, 2);
  assert.equal((await rows(w, "SELECT 1 FROM ontologia.relations WHERE source_object_id='delivery:ENT-03' AND relation_type LIKE 'loan%'")).length, 0);
});
