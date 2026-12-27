// DAT-248: Form sections, writeback and online editing in actual disposable PostgreSQL.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { isValid } from '@datacube/contracts-ts';
import { unwrap } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, modeler, readRef, refusalOf, rows, day } from './world.ts';
import type { World } from './world.ts';

let w: World; let seq = 0;
const next = () => String(++seq);
const owner = () => modeler();
// An object (delivery) and the new operational date: the format that the online edition accepts.
const dateSpec = (extra: Partial<RulesActionDefinitionRequest> = {}): RulesActionDefinitionRequest => ({
  actionId: 'data-' + next(),
  parameters: [{ name: 'entrega', kind: 'object', typeId: 'delivery', required: true }, { name: 'novaData', displayName: 'Nova data', kind: 'value', column: { name: 'novaData', type: 'date', nullable: false }, required: true }, { name: 'motivo', kind: 'value', column: { name: 'motivo', type: 'string', nullable: true }, required: false }],
  rules: [{ kind: 'modifyObject', target: 'entrega', properties: { operationalDate: { parameter: 'novaData' } } }],
  ...extra,
});
const register = (spec: RulesActionDefinitionRequest) => w.register(A, spec);
const message = async (spec: RulesActionDefinitionRequest) => { const r = await refusalOf(register(spec)); return [r.status, r.details?.[0]?.field, r.extras?.message]; };

before(async () => {
  w = await buildWorld(); await w.seed(A);
  await w.rule(A, { policyId: 'modelers-actions-all', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'action' }, operations: ['create', 'read', 'propose', 'approve', 'invoke'] });
});
after(async () => { await w.close(); });

test('sections of the form are in the definition, in order; nonexistent or repeated parameter is refused', async () => {
  const sections = [{ id: 'quando', displayName: 'Quando', description: 'Datas do empréstimo.', parameters: ['novaData'] }, { id: 'porque', displayName: 'Por quê', collapsed: true, parameters: ['motivo'] }];
  const made = await register(dateSpec({ sections }));
  assert.ok(isValid('ActionDefinition', made.value));
  assert.deepEqual(made.value.sections, sections);
  const read = unwrap(await w.run(A, s => w.actions.getDefinition(s, owner(), made.value.ref.id, ctx)));
  assert.deepEqual(read.value.sections, sections);
  // Without section, nothing changes the definition.
  assert.equal((await register(dateSpec())).value.sections, undefined);
  for (const bad of [[{ id: 'a', displayName: 'A', parameters: ['fantasma'] }], [{ id: 'a', displayName: 'A', parameters: ['motivo'] }, { id: 'b', displayName: 'B', parameters: ['motivo'] }], [{ id: 'a', displayName: 'A', parameters: [] }, { id: 'a', displayName: 'B', parameters: [] }], [{ id: 'a', displayName: '   ', parameters: [] }]]) {
    const r = await refusalOf(register(dateSpec({ sections: bad })));
    assert.deepEqual([r.status, r.details], [400, [{ field: 'sections', reason: 'invalid' }]]);
  }
});

test('online editing: only one object of a type and Modify with parameter value; the rest is refused with message', async () => {
  const made = await register(dateSpec({ inlineEdits: true }));
  assert.equal(made.value.inlineEdits, true);
  assert.equal((await register(dateSpec())).value.inlineEdits, undefined);
  const list = dateSpec({ inlineEdits: true }); list.parameters[0] = { name: 'entrega', kind: 'objectList', typeId: 'delivery', required: true };
  assert.deepEqual(await message(list), [422, 'inlineEdits', 'Inline editing needs exactly one parameter that takes one object of an object type.']);
  const twoRules = dateSpec({ inlineEdits: true }); twoRules.parameters.push({ name: 'outra', kind: 'object', typeId: 'delivery', required: true });
  assert.equal((await message(twoRules))[0], 422);
  const deletes = dateSpec({ inlineEdits: true }); deletes.rules.push({ kind: 'deleteObject', target: 'entrega' });
  assert.deepEqual(await message(deletes), [422, 'inlineEdits', 'Inline editing works with Modify object rules on that object only.']);
  const fixed = dateSpec({ inlineEdits: true }); fixed.rules = [{ kind: 'modifyObject', target: 'entrega', properties: { operationalDate: { static: day('2026-12-01') } } }];
  assert.deepEqual(await message(fixed), [422, 'inlineEdits', 'Inline editing needs a property whose new value comes from a value parameter.']);
});

test('writeback: requires the type of writeback dataset; applied, the edit enters the writeback queue in the same transaction', async () => {
  // No writeback configured in type: the post is refused and tells you where to configure.
  const [status, field, text] = await message(dateSpec({ writeback: true }));
  assert.deepEqual([status, field], [422, 'writeback']); assert.match(String(text), /no writeback dataset/);
  // Sets Delivery's writeback by the owner (the same route as the Datasources tab).
  await w.rule(A, { policyId: 'modelers-create-dataset', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'dataset' }, operations: ['create'] });
  await w.rule(A, { policyId: 'modelers-create-schema', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'schema', id: 'workspace.default' }, operations: ['create'] });
  await w.run(A, s => w.catalog.ensureDefaultNamespaces(s, WS, { principal: owner().principal, requestId: ctx.requestId }));
  const head = unwrap(await w.run(A, s => w.ontology.getTypeVersion(s, owner(), 'delivery', 'current', ctx)));
  unwrap(await w.run(A, s => w.ontology.configureWriteback(s, owner(), 'delivery', { destination: { catalog: 'workspace', schema: 'default', table: 'delivery_edits', mode: 'create' } }, Number(head.ref.version.slice(1)), 'wb-delivery', ctx)));
  const spec = dateSpec({ writeback: true });
  const made = await register(spec);
  assert.equal(made.value.writeback, true);
  // In a type with writingback, ontology only accepts Modify: another rule is already rejected in the publication.
  const deletes = dateSpec({ writeback: true }); deletes.rules.push({ kind: 'deleteObject', target: 'entrega' });
  assert.deepEqual(await message(deletes), [422, 'writeback', 'Writeback works with Modify object rules only. Remove the other rules or turn writeback off.']);
  // Proposal, approval and application: the edition goes to the object and to the queue of the writerback.
  const ref = await readRef(w, owner(), 'delivery:ENT-02');
  const before = (await rows(w, "SELECT edit_sequence FROM ontologia.writeback_targets WHERE type_id='delivery'"))[0]!.edit_sequence;
  const p = unwrap(await w.run(A, s => w.actions.createProposal(s, owner(), { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: spec.actionId, version: 'current' }, input: {}, inputs: [{ entrega: { object: ref }, novaData: day('2026-12-24') }], readSet: [ref] }, 'wb-p-' + next(), ctx)));
  const a = unwrap(await w.run(A, s => w.actions.decideProposal(s, owner(), p.value.ref.id, { previewDigest: p.value.previewDigest, inputDigest: p.value.inputDigest, decision: 'approve' }, p.revision, 'wb-a-' + next(), ctx)));
  unwrap(await w.run(A, s => w.actions.invoke(s, owner(), { proposal: p.value.ref, approval: a.value.ref, expectedPreviewDigest: p.value.previewDigest }, 'wb-i-' + next(), ctx)));
  const entry = (await rows(w, "SELECT properties FROM ontologia.writeback_entries WHERE type_id='delivery' AND object_id='delivery:ENT-02'"))[0];
  assert.deepEqual(entry?.properties.operationalDate, day('2026-12-24'));
  assert.ok(Number((await rows(w, "SELECT edit_sequence FROM ontologia.writeback_targets WHERE type_id='delivery'"))[0]!.edit_sequence) > Number(before));
});
