// Definition of action: immutable per version, only OPERACIONAL property of type that exists, external effect and approval without closed person, reading under the policy of action.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import { deliveryDateAction, deliveryDateActionId } from '../../src/fixture.ts';
import { unwrap } from '../../src/index.ts';
import { A, B, buildWorld, ctx, human, modeler, refusalOf, rows } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const tenant of [A, B]) await w.seed(tenant);
});
after(async () => { await w.close(); });

const register = (spec: unknown, who = modeler(), tenant = A) => w.run(tenant, s => w.actions.registerDefinition(s, who, spec, ctx));
const field = (name: string, reason = 'invalid') => [{ field: name, reason }];
const withStep = (patch: Record<string, unknown>) => ({ ...deliveryDateAction({ actionId: 'outra' }), step: { ...deliveryDateAction().step, ...patch } });

test('record the action of the script: valid ActionDefinition v1, local effect, human approval, no external effects', async () => {
  const v1 = unwrap(await register(deliveryDateAction()));
  assert.ok(isValid('ActionDefinition', v1.value));
  const d = v1.value;
  assert.deepEqual([v1.revision, d.ref.kind, d.ref.id, d.ref.version, d.approval, d.externalEffects, d.compensation, d.timeoutSeconds], [1, 'action', deliveryDateActionId, 'v1', 'human', 'none', null, 30]);
  assert.deepEqual(d.writableProperties, [{ typeId: 'delivery', property: 'operationalDate', owner: 'operational', effect: 'local' }]);
  assert.deepEqual(d.affectedTypes.map(type => [type.kind, type.id, type.version]), [['object-type', 'delivery', 'v1']]);
  assert.ok('schema' in d.input);
  assert.deepEqual(d.input.schema.columns.map(column => column.name), ['delivery', 'newDate']);
  for (const digest of [d.preconditionsDigest, d.functionDigest, d.invariantsDigest, d.input.schemaDigest]) assert.match(digest, /^sha256:[a-f0-9]{64}$/);
  // The guard trail only digests; the record was from the modeler.
  const trail = await rows(w, "SELECT subject_id, decision FROM fundacao.audit WHERE operation = 'actions.definition.register' AND tenant_id = $1", [A]);
  assert.deepEqual(trail, [{ subject_id: 'modeler', decision: 'allowed' }]);
  // Four eyes changes the invariants (and only them): this is how the option arrives at the contract v1.
  const strict = unwrap(await register(deliveryDateAction({ actionId: 'alterar-data-entrega-dois-olhos', separationOfDuties: true })));
  assert.notEqual(strict.value.invariantsDigest, d.invariantsDigest);
  assert.deepEqual([strict.value.functionDigest, strict.value.preconditionsDigest], [d.functionDigest, d.preconditionsDigest]);
});

test('new version of the action: the previous one does not change and the current is the most numerous', async () => {
  const before = unwrap(await w.run(A, s => w.actions.getDefinition(s, human('ana', A, ['planners']), deliveryDateActionId, ctx)));
  assert.equal(before.revision, 1);
  const v2 = unwrap(await register({ ...deliveryDateAction(), approvalTtlSeconds: 120 }));
  assert.deepEqual([v2.revision, v2.value.ref.version], [2, 'v2']);
  assert.deepEqual((await rows(w, "SELECT version_no, spec->>'approvalTtlSeconds' AS ttl FROM acoes.actions WHERE action_id = $1 AND tenant_id = $2 ORDER BY 1", [deliveryDateActionId, A])), [{ version_no: 1, ttl: '600' }, { version_no: 2, ttl: '120' }]);
  const current = unwrap(await w.run(A, s => w.actions.getDefinition(s, human('ana', A, ['planners']), deliveryDateActionId, ctx)));
  assert.equal(current.value.ref.version, 'v2');
  // The table is immutable for the application (the database refuses the change).
  await assert.rejects(w.run(A, s => s.query("UPDATE acoes.actions SET spec = '{}'::jsonb")), (error: unknown) => (error as { code?: string }).code === '42501');
});

test('only operational property: origin, derivative, identifier, nonexistent and wrong type are refused', async () => {
  for (const [property, parameter] of [['carrier', 'delivery'], ['promisedDate', 'newDate'], ['delayDays', 'newDate'], ['isLate', 'newDate'], ['deliveryId', 'delivery']] as const) {
    const refusal = await refusalOf(register(withStep({ property, value: { parameter } })));
    assert.deepEqual([refusal.status, refusal.code], [400, 'invalid_schema'], property);
  }
  assert.deepEqual((await refusalOf(register(withStep({ property: 'carrier', value: { parameter: 'newDate' } })))).details, field('step.property', 'denied'));
  assert.deepEqual((await refusalOf(register(withStep({ property: 'naoExiste', value: { parameter: 'newDate' } })))).details, field('step.property', 'denied'));
  // The value is a date; the text parameter is not for the date property.
  assert.deepEqual((await refusalOf(register(withStep({ property: 'operationalDate', value: { parameter: 'delivery' } })))).details, field('step.value'));
  // Tipo-alvo nonexistent: 404 (as ontology responds to those who do not see the type).
  assert.equal((await refusalOf(register(withStep({ target: { parameter: 'delivery', typeId: 'fantasma' } })))).status, 404);
  // Nothing was recorded for these refusals.
  assert.equal((await rows(w, "SELECT count(*)::int AS n FROM acoes.actions WHERE action_id = 'outra'"))[0]!.n, 0);
});

test('external effect, writeback, compensation and approval without person do not exist: 422, and unknown field 400', async () => {
  for (const closed of ['writeback', 'externalEffects', 'compensation', 'approval', 'automation']) {
    const refusal = await refusalOf(register({ ...deliveryDateAction({ actionId: 'fechada' }), [closed]: closed === 'approval' ? 'policy' : true }));
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [422, 'capability_unsupported', field(closed, 'unsupported')], closed);
  }
  assert.equal((await refusalOf(register({ ...deliveryDateAction({ actionId: 'fechada' }), qualquer: 1 }))).status, 400);
  assert.equal((await refusalOf(register({ ...deliveryDateAction({ actionId: 'fechada' }), step: { ...deliveryDateAction().step, kind: 'call' } }))).status, 422);
  assert.equal((await refusalOf(register({ ...deliveryDateAction({ actionId: 'fechada' }), proposalTtlSeconds: 5 }))).status, 400);
  assert.equal((await refusalOf(register({ ...deliveryDateAction({ actionId: 'fechada' }), approvalTtlSeconds: 604_801 }))).status, 400);
  assert.equal((await refusalOf(register({ ...deliveryDateAction({ actionId: 'fechada' }), timeoutSeconds: 60 }))).status, 400);
  assert.equal((await refusalOf(register({ ...deliveryDateAction({ actionId: 'Fechada com espaço' }) }))).status, 400);
  assert.equal((await rows(w, "SELECT count(*)::int AS n FROM acoes.actions WHERE action_id = 'fechada'"))[0]!.n, 0);
});

test('policy: only those who have `create` register (403); read the definition is by `read`, and those who cannot read receive the same 404 of nonexistent action', async () => {
  assert.equal((await refusalOf(register(deliveryDateAction({ actionId: 'sem-permissao' }), human('ana', A, ['planners'])))).status, 403);
  const get = (who: ReturnType<typeof human>, id = deliveryDateActionId, tenant = A) => w.run(tenant, s => w.actions.getDefinition(s, who, id, ctx));
  assert.ok(unwrap(await get(human('ana', A, ['planners']))));
  assert.ok(unwrap(await get(human('lia', A, ['readers']))));
  const nobody = await refusalOf(get(human('bob', A)));
  const missing = await refusalOf(get(human('ana', A, ['planners']), 'nao-existe'));
  assert.deepEqual([nobody.status, nobody.code, nobody.details], [missing.status, missing.code, missing.details]);
  assert.equal(nobody.status, 404);
});

test('Tenant B does not see or use the action of tenant A (even id, other tenant)', async () => {
  assert.equal((await refusalOf(w.run(B, s => w.actions.getDefinition(s, human('zoe', B, ['planners']), deliveryDateActionId, ctx)))).status, 404);
  unwrap(await register(deliveryDateAction(), modeler(B), B));
  assert.equal(unwrap(await w.run(B, s => w.actions.getDefinition(s, human('zoe', B, ['planners']), deliveryDateActionId, ctx))).revision, 1);
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.actions WHERE action_id = $1', [deliveryDateActionId]))[0]!.n, 3);
});
