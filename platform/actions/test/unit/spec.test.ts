// Validation of the statement of an action, proposal entry and preview digests. All pure: no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import { deliveryDateAction } from '../../src/fixture.ts';
import { definitionView, inputDigestOf, limits, parseVersionLabel, previewDigestOf, readSetDigestOf, requiresSeparation, revisionLabel, versionLabel } from '../../src/model.ts';
import type { ActionRow, Effect, ReadEntry } from '../../src/model.ts';
import { checkSpecInput } from '../../src/spec.ts';
import { validateInput } from '../../src/values.ts';

const refusal = (run: () => unknown): Refusal => {
  try { run(); } catch (error) { if (error instanceof Refusal) return error; throw error; }
  throw new Error('I was hoping for a refusal.');
};
const str = (value: string): TypedValue => ({ type: 'string', value });
const day = (value: string): TypedValue => ({ type: 'date', value });

test('the statement of action of the roadmap: deadlines, fixed conferences and four eyes only when requested', () => {
  const { actionId, spec } = checkSpecInput(deliveryDateAction());
  assert.equal(actionId, 'alterar-data-entrega');
  assert.deepEqual([spec.proposalTtlSeconds, spec.approvalTtlSeconds, spec.timeoutSeconds], [limits.proposalTtl.default, limits.approvalTtl.default, limits.timeout.default]);
  assert.deepEqual(spec.preconditions, ['target-in-read-set', 'target-is-live']);
  assert.deepEqual(spec.invariants, ['operational-only', 'no-external-effects', 'single-object']);
  assert.equal(requiresSeparation({ ...spec, typeVersion: 'v1' }), false);
  assert.deepEqual(checkSpecInput(deliveryDateAction({ separationOfDuties: true })).spec.invariants.at(-1), 'separation-of-duties');
});

test('invalid or closed declaration: 400 with field; external effect, personless approval and steps beyond `set` are 422', () => {
  const base = deliveryDateAction();
  const status = (patch: Record<string, unknown>) => { const r = refusal(() => checkSpecInput({ ...base, ...patch })); return [r.status, r.details[0]?.field]; };
  assert.deepEqual(status({ actionId: '1invalido' }), [400, 'actionId']);
  assert.deepEqual(status({ actionId: 'x'.repeat(65) }), [400, 'actionId']);
  assert.deepEqual(status({ input: { schemaVersion: 'v1', columns: [] } }), [400, 'input']);
  assert.deepEqual(status({ input: { schemaVersion: 'v1', columns: [{ name: 'a', type: 'binary', nullable: false }] } }), [400, 'input']);
  assert.deepEqual(status({ input: { schemaVersion: 'v1', columns: [{ name: 'a', type: 'string', nullable: false }, { name: 'a', type: 'string', nullable: false }] } }), [400, 'input']);
  assert.deepEqual(status({ step: { ...base.step, target: { parameter: 'newDate', typeId: 'delivery' } } }), [400, 'step.target']);
  assert.deepEqual(status({ step: { ...base.step, value: { parameter: 'delivery' } } }), [400, 'step.value']);
  assert.deepEqual(status({ step: { ...base.step, value: { parameter: 'naoExiste' } } }), [400, 'step.value']);
  assert.deepEqual(status({ step: { ...base.step, property: '1 ruim' } }), [400, 'step']);
  assert.deepEqual(status({ separationOfDuties: 'sim' }), [400, 'separationOfDuties']);
  assert.deepEqual(status({ proposalTtlSeconds: 59 }), [400, 'proposalTtlSeconds']);
  assert.deepEqual(status({ approvalTtlSeconds: 604_801 }), [400, 'approvalTtlSeconds']);
  assert.deepEqual(status({ proposalTtlSeconds: 2_592_001 }), [400, 'proposalTtlSeconds']);
  assert.deepEqual(status({ timeoutSeconds: 31 }), [400, 'timeoutSeconds']);
  assert.deepEqual(status({ proposalTtlSeconds: 1.5 }), [400, 'proposalTtlSeconds']);
  assert.deepEqual(status({ surpresa: true }), [400, 'surpresa']);
  for (const closed of ['writeback', 'externalEffects', 'compensation', 'approval', 'automation']) assert.deepEqual(status({ [closed]: 'x' }), [422, closed]);
  assert.deepEqual(status({ step: { ...base.step, kind: 'call' } }), [422, 'step']);
  assert.equal(refusal(() => checkSpecInput(null)).status, 400);
  assert.equal(refusal(() => checkSpecInput([])).status, 400);
});

test('tender entry: only declared columns, of the right type, mandatory present; nothing that PostgreSQL does not convert', () => {
  const { spec } = checkSpecInput(deliveryDateAction());
  const good = { delivery: str('delivery:ENT-01'), newDate: day('2026-10-05') };
  assert.deepEqual(validateInput(spec.input, good), good);
  const bad = (input: unknown) => { const r = refusal(() => validateInput(spec.input, input)); return [r.status, r.details[0]?.field, r.details[0]?.reason]; };
  assert.deepEqual(bad(null), [400, 'input', 'invalid']);
  assert.deepEqual(bad([]), [400, 'input', 'invalid']);
  assert.deepEqual(bad({ delivery: str('delivery:ENT-01') }), [400, 'input.newDate', 'required']);
  assert.deepEqual(bad({ ...good, extra: str('x') }), [400, 'input.extra', 'invalid']);
  assert.deepEqual(bad({ ...good, newDate: str('2026-10-05') }), [400, 'input.newDate', 'invalid']);
  assert.deepEqual(bad({ ...good, newDate: day('2026-13-45') }), [400, 'input.newDate', 'invalid']);
  assert.deepEqual(bad({ ...good, newDate: { type: 'null', value: null } }), [400, 'input.newDate', 'invalid']);
  assert.deepEqual(bad({ ...good, delivery: str('com\u0000nulo') }), [400, 'input.delivery', 'invalid']);
  assert.deepEqual(bad({ ...good, delivery: str('x'.repeat(2001)) }), [400, 'input.delivery', 'invalid']);
  assert.deepEqual(bad({ ...good, delivery: { type: 'string' } }), [400, 'input.delivery', 'invalid']);
});

test('preview digests: deterministic, independent of the order of readSet and the source snapshot, and sensitive to each party that the person approves', () => {
  const readSet: ReadEntry[] = [{ typeId: 'delivery', objectId: 'delivery:ENT-02', revision: 3 }, { typeId: 'delivery', objectId: 'delivery:ENT-01', revision: 1 }];
  const effect: Effect = { typeId: 'delivery', objectId: 'delivery:ENT-01', property: 'operationalDate', owner: 'operational', mode: 'local', proposedValue: day('2026-10-05') };
  const inputDigest = inputDigestOf({ delivery: str('delivery:ENT-01'), newDate: day('2026-10-05') });
  const base = { actionId: 'alterar-data-entrega', versionNo: 1, inputDigest, readSet, effects: [effect] };
  const digest = previewDigestOf(base);
  assert.match(digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(previewDigestOf({ ...base, readSet: [...readSet].reverse() }), digest);
  assert.equal(readSetDigestOf(readSet), readSetDigestOf([...readSet].reverse()));
  assert.notEqual(previewDigestOf({ ...base, versionNo: 2 }), digest);
  assert.notEqual(previewDigestOf({ ...base, actionId: 'outra' }), digest);
  assert.notEqual(previewDigestOf({ ...base, inputDigest: inputDigestOf({ delivery: str('delivery:ENT-01'), newDate: day('2026-10-06') }) }), digest);
  assert.notEqual(previewDigestOf({ ...base, effects: [{ ...effect, proposedValue: day('2026-10-06') }] }), digest);
  assert.notEqual(previewDigestOf({ ...base, effects: [{ ...effect, property: 'carrier' as 'operationalDate' }] }), digest);
  assert.notEqual(previewDigestOf({ ...base, readSet: [{ ...readSet[0]!, revision: 4 }, readSet[1]!] }), digest);
  assert.notEqual(readSetDigestOf(readSet), readSetDigestOf([readSet[0]!]));
});

test('Version and revision labels, and ActionDefinition derived from the specification valid in contract v1', () => {
  assert.deepEqual([versionLabel(3), revisionLabel(7), parseVersionLabel('v12'), parseVersionLabel('12'), parseVersionLabel('v0'), parseVersionLabel('v01')], ['v3', 'r7', 12, null, null, null]);
  const { actionId, spec } = checkSpecInput(deliveryDateAction());
  const row: ActionRow = { action_id: actionId, version_no: 2, spec: { ...spec, typeVersion: 'v1' }, spec_digest: `sha256:${'a'.repeat(64)}`, policy_version: 'pv1', created_by: 'modeler', created_at: new Date() };
  const view = definitionView({ tenantId: 't', workspaceId: 'w' }, row);
  assert.ok(isValid('ActionDefinition', view));
  assert.deepEqual([view.ref.version, view.approval, view.externalEffects, view.compensation, view.writableProperties[0]!.effect], ['v2', 'human', 'none', null, 'local']);
  assert.equal(definitionView({ tenantId: 't', workspaceId: 'w' }, { ...row, spec: { ...row.spec, invariants: [...row.spec.invariants, 'separation-of-duties'] } }).invariantsDigest === view.invariantsDigest, false);
});

test('digest of reference inputs covers revision and ignores metadata of source written by reader',()=>{
  const ref={resource:{tenantId:'t',workspaceId:'w',kind:'object',id:'delivery:ONE',version:'r1'},typeId:'delivery',objectId:'delivery:ONE',revision:1,sourceSnapshot:{resource:{tenantId:'t',workspaceId:'w',kind:'dataset',id:'secret',version:'v1'},snapshotId:'s1',digest:'sha256:'+ 'a'.repeat(64)}};
  const other={...ref,sourceSnapshot:{...ref.sourceSnapshot,resource:{...ref.sourceSnapshot.resource,id:'redacted'},snapshotId:'opaque'}};
  assert.equal(inputDigestOf({},[{d:{object:ref}}]),inputDigestOf({},[{d:{object:other}}]));
  assert.notEqual(inputDigestOf({},[{d:{object:ref}}]),inputDigestOf({},[{d:{object:{...other,revision:2}}}]));
});
