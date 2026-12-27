// Action call (SEC-08): the happy path records everything in a single transaction; Human-free act, unsuccessful, revoked or other proposal approval, amended preview or entry,
// repealed policy, object that changed after reading and exchanged definition are refused without any EFEITO (object, outbox, invocation and receipt equal before and after);
// same key = same receipt and two submissions = one application.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import { deliveryDateAction } from '../../src/fixture.ts';
import { registerRowFilter } from '@datacube/catalog';
import { armTransactionTimeout, unwrap } from '../../src/index.ts';
import { A, B, asTess, buildWorld, ctx, day, everyDeliveryColumn, flow, footprint, human, modeler, principal, readRef, refusalOf, rows, service } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const tenant of [A, B]) {
    await w.seed(tenant);
    await w.register(tenant);
  }
});
after(async () => { await w.close(); });

const ana = () => human('ana', A, ['planners']);
const bia = () => human('bia', A, ['planners']);
const f = () => flow(w);
const detail = (name: string, reason = 'invalid') => [{ field: name, reason }];
const invokeBody = (proposal: { value: { ref: Record<string, unknown>; previewDigest: string } }, approval: { value: { ref: Record<string, unknown> } }, extra: Record<string, unknown> = {}) => ({ proposal: proposal.value.ref, approval: approval.value.ref, expectedPreviewDigest: proposal.value.previewDigest, ...extra });
const invokeRaw = (who: ReturnType<typeof ana>, body: unknown, key = `i-${Math.random()}`, tenant = A) => w.run(tenant, s => w.actions.invoke(s, who, body, key, ctx));
const stateOf = async (proposalId: string) => (await rows(w, 'SELECT state, invalid_reason FROM acoes.proposals WHERE proposal_id = $1', [proposalId]))[0]!;
const withClock = async <T>(minutes: number, fn: () => Promise<T>): Promise<T> => {
  const real = w.clock.current;
  w.clock.current = new Date(real.getTime() + minutes * 60_000);
  try { return await fn(); } finally { w.clock.current = real; }
};
const dateOf = async (objectId: string) => (await rows(w, 'SELECT revision, properties->\'operationalDate\' AS date FROM ontologia.objects WHERE object_id = $1 AND tenant_id = $2', [objectId, A]))[0]!;

/** Refuse without EFEITO: the database trail (objects, events, invocations, receipts, writings) is identical before and after. */
async function refused(run: () => Promise<unknown>, status: number, code: string, details?: unknown): Promise<void> {
  const before = await footprint(w);
  const refusal = await refusalOf(run());
  assert.deepEqual([refusal.status, refusal.code], [status, code], JSON.stringify(refusal.details));
  if (details !== undefined) assert.deepEqual(refusal.details, details);
  assert.deepEqual(await footprint(w), before, 'The refusal has not taken effect');
}

test('propose, approve and invoke: the object changes once, with local receipt, audit, outbox and index in the same transaction', async () => {
  const ana = human('ana', A, ['planners']);
  const before = (await rows(w, "SELECT revision, properties FROM ontologia.objects WHERE object_id = 'delivery:ENT-01' AND tenant_id = $1", [A]))[0]!;
  assert.equal(before.properties.operationalDate.value, null);

  const proposal = await f().propose(ana, { date: '2026-10-05' });
  assert.ok(isValid('ActionProposal', proposal.value));
  assert.deepEqual([proposal.value.state, proposal.value.proposedBy, proposal.revision, proposal.value.readSet[0]!.revision], ['preview', 'human', 1, before.revision]);
  assert.equal((await dateOf('delivery:ENT-01')).revision, before.revision, 'proposing does not change object');

  const approval = await f().approve(ana, proposal);
  const invocation = await f().invoke(ana, proposal, approval, { key: 'invoke-feliz' });
  assert.ok(isValid('ActionInvocation', invocation.value));
  assert.deepEqual([invocation.value.state, invocation.value.externalEffects, invocation.value.idempotencyKey, invocation.revision], ['committed', [], 'invoke-feliz', 1]);
  const receipt = invocation.value.localReceipt!;
  assert.equal(receipt.changedObjects.length, 1);
  assert.equal(receipt.changedObjects[0]!.revision, before.revision + 1);
  assert.equal(receipt.outboxEventIds.length, 2);

  const after = (await rows(w, "SELECT revision, properties FROM ontologia.objects WHERE object_id = 'delivery:ENT-01' AND tenant_id = $1", [A]))[0]!;
  assert.deepEqual([after.revision, after.properties.operationalDate], [before.revision + 1, { type: 'date', value: '2026-10-05' }]);
  // The derivative was recomputed by ontology: promised 2026-09-20, operational 2026-10-05. The origin has not changed.
  assert.deepEqual([after.properties.delayDays, after.properties.isLate, after.properties.promisedDate, after.properties.carrier], [{ type: 'integer', value: '15' }, { type: 'boolean', value: true }, before.properties.promisedDate, before.properties.carrier]);
  // The search index follows the new review.
  assert.deepEqual(await rows(w, "SELECT resource_version FROM fundacao.search_index WHERE resource_id = 'delivery:ENT-01' AND tenant_id = $1", [A]), [{ resource_version: `r${before.revision + 1}` }]);
  // One line by effect: the invocation, the two events of the receipt, the trail of action and the receipt of idempotence.
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.invocations WHERE tenant_id = $1', [A]))[0]!.n, 1);
  const events = await rows(w, 'SELECT event_type, payload FROM fundacao.outbox WHERE event_id = ANY($1::uuid[]) ORDER BY event_type', [receipt.outboxEventIds]);
  assert.deepEqual(events.map(row => row.event_type), ['action.invocation_committed', 'ontology.object_updated']);
  assert.ok(!JSON.stringify(events).includes('2026-10-05'), 'events take properties names, never values');
  const trail = await rows(w, 'SELECT operation, decision, transaction_id, subject_id FROM fundacao.audit WHERE audit_id = $1', [receipt.auditEventId]);
  assert.deepEqual([trail[0]!.operation, trail[0]!.decision, trail[0]!.subject_id], ['actions.invoke', 'allowed', 'ana']);
  // All in the same transaction: the event of the object and the invocation have the same xact, and the receipt says which.
  const objectEvent = await rows(w, 'SELECT xmin::text AS xact FROM fundacao.outbox WHERE event_id = $1', [receipt.outboxEventIds[0]]);
  const invocationRow = await rows(w, 'SELECT xmin::text AS xact FROM acoes.invocations WHERE invocation_id = $1', [invocation.value.ref.id]);
  assert.equal(objectEvent[0]!.xact, invocationRow[0]!.xact);
  assert.equal(receipt.transactionId, trail[0]!.transaction_id);
  // Reading the invocation returns the same, and the repetition with the same key returns the same receipt without reapplying.
  assert.deepEqual(unwrap(await w.run(A, s => w.actions.getInvocation(s, ana, invocation.value.ref.id, ctx))).value, invocation.value);
  const again = await f().invoke(ana, proposal, approval, { key: 'invoke-feliz' });
  assert.deepEqual(again, invocation);
  assert.equal((await dateOf('delivery:ENT-01')).revision, before.revision + 1);
  assert.equal((await rows(w, "SELECT count(*)::int AS n FROM fundacao.outbox WHERE tenant_id = $1 AND event_type = 'action.invocation_committed'", [A]))[0]!.n, 1);
});

test('Humanless act: Tess (even with Ana\'s approval in hand), service with policy in favor and another person are refused no effect; approval remains intact', async () => {
  const proposal = await f().propose(asTess('ana'), { delivery: 'delivery:ENT-02' });
  const approval = await f().approve(ana(), proposal);
  const body = invokeBody(proposal, approval);
  await refused(() => invokeRaw(asTess('ana'), body), 403, 'approval_required', detail('subject', 'denied'));
  await refused(() => invokeRaw(service('svc-ops'), body), 403, 'approval_required', detail('subject', 'denied'));
  await refused(() => invokeRaw(bia(), body), 403, 'approval_required', detail('approval', 'denied'));
  // The attempts are on the trail.
  const trail = await rows(w, "SELECT subject_id FROM fundacao.audit WHERE operation = 'actions.invoke' AND decision = 'denied' AND tenant_id = $1 ORDER BY occurred_at", [A]);
  assert.deepEqual(trail.map(row => row.subject_id), ['ana', 'svc-ops', 'bia']);
  // Those who approved in their own session are invoking the same approval: nothing was consumed by refusals.
  assert.equal(unwrap(await invokeRaw(ana(), body)).value.state, 'committed');
  assert.deepEqual((await dateOf('delivery:ENT-02')).date, day('2026-10-05'));
});

test('without approval: proposal in preview, rejected approval, nonexistent approval and approval of proposed OUTRA are refused without effect', async () => {
  const pending = await f().propose(ana(), { delivery: 'delivery:ENT-03' });
  const other = await f().propose(ana(), { delivery: 'delivery:ENT-04' });
  const otherApproval = await f().approve(ana(), other);
  // Approval of another proposal (same person, same different preview).
  await refused(() => invokeRaw(ana(), invokeBody(pending, otherApproval)), 409, 'invalid_transition', detail('approval', 'conflict'));
  // Approval that does not exist: 404, as nonexistent action or proposal.
  await refused(() => invokeRaw(ana(), { ...invokeBody(pending, otherApproval), approval: { ...otherApproval.value.ref, id: 'apv-nao-existe' } }), 404, 'not_found');
  await refused(() => invokeRaw(ana(), { ...invokeBody(pending, otherApproval), proposal: { ...pending.value.ref, id: 'prop-nao-existe' } }), 404, 'not_found');
  // Rejected proposal: the person's decision was "no".
  const no = await f().propose(ana(), { delivery: 'delivery:ENT-05' });
  const rejected = await f().approve(ana(), no, { decision: 'reject' });
  await refused(() => invokeRaw(ana(), invokeBody(no, rejected)), 409, 'invalid_transition', detail('proposal', 'conflict'));
  // The one that only has preview (without decision) uses the approval of the other: already covered; and the approval of one proposal cannot be used in another (misleadingkind: 400).
  await refused(() => invokeRaw(ana(), { ...invokeBody(pending, otherApproval), approval: pending.value.ref }), 400, 'invalid_schema');
});

test('approval expired: 403, approval and proposal remain `expired` and nothing changes; the revoked is also refused', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-03' });
  const approval = await f().approve(ana(), proposal);
  await withClock(11, async () => {
    await refused(() => invokeRaw(ana(), invokeBody(proposal, approval)), 403, 'approval_required', detail('approval', 'expired'));
  });
  assert.equal((await stateOf(proposal.value.ref.id)).state, 'expired');
  assert.equal((await rows(w, 'SELECT state FROM acoes.approvals WHERE approval_id = $1', [approval.value.ref.id]))[0]!.state, 'expired');
  // Even "turning back in time" the unsuccessful approval does not revive.
  await refused(() => invokeRaw(ana(), invokeBody(proposal, approval)), 409, 'invalid_transition');
  // Repealed by the approbator before invoking.
  const second = await f().propose(ana(), { delivery: 'delivery:ENT-04' });
  const secondApproval = await f().approve(ana(), second);
  unwrap(await w.run(A, s => w.actions.revokeApproval(s, ana(), secondApproval.value.ref.id, ctx)));
  await refused(() => invokeRaw(ana(), invokeBody(second, secondApproval)), 403, 'approval_required', detail('approval', 'denied'));
  // Proposal won with approval still "within the deadline" (approval never goes beyond the end of the proposal).
  const third = await f().propose(ana(), { delivery: 'delivery:ENT-05' });
  const thirdApproval = await f().approve(ana(), third);
  assert.ok(Date.parse(thirdApproval.value.expiresAt) <= Date.parse(third.value.expiresAt));
  await withClock(31, () => refused(() => invokeRaw(ana(), invokeBody(third, thirdApproval)), 403, 'approval_required', detail('approval', 'expired')));
});

test('preview or input changed after approval: the expected digest, recorded input and preview are checked and refused without effect', async () => {
  // (a) The client sends the digest of a different preview.
  const first = await f().propose(ana(), { delivery: 'delivery:ENT-03' });
  const firstApproval = await f().approve(ana(), first);
  await refused(() => invokeRaw(ana(), invokeBody(first, firstApproval, { expectedPreviewDigest: `sha256:${'b'.repeat(64)}` })), 409, 'invalid_transition', detail('expectedPreviewDigest', 'conflict'));
  // (b) The recorded entry was replaced by those who have access to the database: the reset digest does not check and the proposal is invalidated.
  await w.testDb.admin.query("UPDATE acoes.proposals SET input = jsonb_set(input, '{newDate,value}', '\"2027-01-01\"') WHERE proposal_id = $1", [first.value.ref.id]);
  await refused(() => invokeRaw(ana(), invokeBody(first, firstApproval)), 409, 'invalid_transition', detail('proposal', 'conflict'));
  assert.deepEqual(await stateOf(first.value.ref.id), { state: 'invalidated', invalid_reason: 'digest_mismatch' });
  // (c) The preview digest recorded in the proposal has been changed: it is no longer what the person approved.
  const second = await f().propose(ana(), { delivery: 'delivery:ENT-04' });
  const secondApproval = await f().approve(ana(), second);
  await w.testDb.admin.query('UPDATE acoes.proposals SET preview_digest = $2 WHERE proposal_id = $1', [second.value.ref.id, `sha256:${'c'.repeat(64)}`]);
  await refused(() => invokeRaw(ana(), invokeBody(second, secondApproval)), 409, 'invalid_transition', detail('expectedPreviewDigest', 'conflict'));
  // (d) The recorded effect (the property) was exchanged with the digest: it does not match the definition.
  const third = await f().propose(ana(), { delivery: 'delivery:ENT-05' });
  const thirdApproval = await f().approve(ana(), third);
  await w.testDb.admin.query("UPDATE acoes.proposals SET effects = jsonb_set(effects, '{0,property}', '\"carrier\"') WHERE proposal_id = $1", [third.value.ref.id]);
  await refused(() => invokeRaw(ana(), invokeBody(third, thirdApproval)), 409, 'invalid_transition');
  assert.equal((await stateOf(third.value.ref.id)).invalid_reason, 'digest_mismatch');
});

test('policy revoked between approval and invocation: any publication invalidates the proposal; revoke the approval of the approved is 403 `policy_revoked`', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-03' });
  const approval = await f().approve(ana(), proposal);
  await w.rule(A, { policyId: 'regra-qualquer', subject: { kind: 'human', id: 'ninguem' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['x'] });
  await refused(() => invokeRaw(ana(), invokeBody(proposal, approval)), 403, 'policy_revoked');
  assert.deepEqual(await stateOf(proposal.value.ref.id), { state: 'invalidated', invalid_reason: 'policy_changed' });
  // Gus plans with his own rules, then they take away his permission to invoke.
  for (const [id, resource, operations, columns] of [
    ['gus-read', { kind: 'object-type', id: 'delivery' }, ['read'], ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate']],
    ['gus-write', { kind: 'object-type', id: 'delivery' }, ['write'], ['operationalDate']],
    ['gus-actions', { kind: 'action' }, ['read', 'propose', 'approve', 'invoke'], []],
  ] as const) await w.rule(A, { policyId: id, subject: { kind: 'human', id: 'gus' }, resource, operations: [...operations], allowedColumns: [...columns] });
  const gus = human('gus', A);
  const mine = await f().propose(gus, { delivery: 'delivery:ENT-04' });
  const mineApproval = await f().approve(gus, mine);
  await w.rule(A, { policyId: 'gus-actions', subject: { kind: 'human', id: 'gus' }, resource: { kind: 'action' }, operations: ['read', 'propose', 'approve'], allowedColumns: [] });
  await refused(() => invokeRaw(gus, invokeBody(mine, mineApproval)), 403, 'policy_revoked');
  // Repeal writing: the approveer no longer invokes (the version of the policy has changed).
  const next = await f().propose(ana(), { delivery: 'delivery:ENT-05' });
  const nextApproval = await f().approve(ana(), next);
  await w.rule(A, { policyId: 'planners-delivery-write', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'], expiresAt: new Date(Date.now() - 1_000) });
  await refused(() => invokeRaw(ana(), invokeBody(next, nextApproval)), 403, 'policy_revoked');
  // Restores writing for the following tests.
  await w.rule(A, { policyId: 'planners-delivery-write', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'] });
});

test('permission that wins without changing the version of the policy (rule with deadline): reading or writing denied at the time of invocation also refuse without effect', async () => {
  const soon = new Date(Date.now() + 5_000);
  const columns = ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate'];
  for (const [who, readExpires, writeExpires] of [['hal', undefined, soon], ['ivo', soon, undefined]] as const) {
    await w.rule(A, { policyId: `${who}-read`, subject: { kind: 'human', id: who }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: columns, ...(readExpires ? { expiresAt: readExpires } : {}) });
    await w.rule(A, { policyId: `${who}-write`, subject: { kind: 'human', id: who }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'], ...(writeExpires ? { expiresAt: writeExpires } : {}) });
    await w.rule(A, { policyId: `${who}-actions`, subject: { kind: 'human', id: who }, resource: { kind: 'action' }, operations: ['read', 'propose', 'approve', 'invoke'] });
  }
  const hal = human('hal', A);
  const ivo = human('ivo', A);
  const forHal = await f().propose(hal, { delivery: 'delivery:ENT-03' });
  const halApproval = await f().approve(hal, forHal);
  const forIvo = await f().propose(ivo, { delivery: 'delivery:ENT-04' });
  const ivoApproval = await f().approve(ivo, forIvo);
  await new Promise(resolve => setTimeout(resolve, 5_300));
  await refused(() => invokeRaw(hal, invokeBody(forHal, halApproval)), 403, 'policy_revoked');
  await refused(() => invokeRaw(ivo, invokeBody(forIvo, ivoApproval)), 403, 'policy_revoked');
});

test('object that changed after reading (different revision) or was removed: 409, the proposal is invalidated and only the other writing is valid', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-03', date: '2026-10-05' });
  const approval = await f().approve(ana(), proposal);
  // Another person changes the object after reading and approval.
  unwrap(await w.run(A, s => w.ontology.writeOperational(s, bia(), 'delivery:ENT-03', { operationalDate: day('2026-12-24') }, proposal.value.readSet[0]!.revision, ctx)));
  const before = await dateOf('delivery:ENT-03');
  await refused(() => invokeRaw(ana(), invokeBody(proposal, approval)), 409, 'revision_conflict', detail('readSet', 'conflict'));
  assert.deepEqual(await stateOf(proposal.value.ref.id), { state: 'invalidated', invalid_reason: 'revision_changed' });
  assert.deepEqual(await dateOf('delivery:ENT-03'), before);
  assert.deepEqual(before.date, day('2026-12-24'));
  // Removed object (tombstone): the revision goes up and the object disappears from readings.
  const second = await f().propose(ana(), { delivery: 'delivery:ENT-04' });
  const secondApproval = await f().approve(ana(), second);
  await w.testDb.admin.query("UPDATE ontologia.objects SET lifecycle = 'tombstone', revision = revision + 1 WHERE object_id = 'delivery:ENT-04' AND tenant_id = $1", [A]);
  await refused(() => invokeRaw(ana(), invokeBody(second, secondApproval)), 409, 'revision_conflict');
  await w.testDb.admin.query("UPDATE ontologia.objects SET lifecycle = 'live', revision = revision + 1 WHERE object_id = 'delivery:ENT-04' AND tenant_id = $1", [A]);
});

test('definition exchanged after approval: the new version of the action invalidates the pending', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-05' });
  const approval = await f().approve(ana(), proposal);
  unwrap(await w.run(A, s => w.actions.registerDefinition(s, modeler(), { ...deliveryDateAction(), approvalTtlSeconds: 300 }, ctx)));
  await refused(() => invokeRaw(ana(), invokeBody(proposal, approval)), 409, 'invalid_transition', detail('definition', 'conflict'));
  assert.deepEqual(await stateOf(proposal.value.ref.id), { state: 'invalidated', invalid_reason: 'definition_changed' });
});

test('two submissions = one application: same key returns the same receipt; another key after applied is 409; the same key with another request is 409', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-05', date: '2026-10-09' });
  const approval = await f().approve(ana(), proposal);
  const body = invokeBody(proposal, approval);
  const first = unwrap(await invokeRaw(ana(), body, 'k-uma-vez'));
  const applied = await footprint(w);
  assert.deepEqual(unwrap(await invokeRaw(ana(), body, 'k-uma-vez')), first);
  assert.deepEqual(await footprint(w), applied);
  await refused(() => invokeRaw(ana(), body, 'k-outra-vez'), 409, 'invalid_transition', detail('proposal', 'conflict'));
  const other = await f().propose(ana(), { delivery: 'delivery:ENT-01', date: '2026-10-10' });
  const otherApproval = await f().approve(ana(), other);
  await refused(() => invokeRaw(ana(), invokeBody(other, otherApproval), 'k-uma-vez'), 409, 'idempotency_conflict');
  assert.deepEqual((await dateOf('delivery:ENT-05')).date, day('2026-10-09'));
  assert.deepEqual((await dateOf('delivery:ENT-01')).date, day('2026-10-05'), 'the second proposal was not applied.');
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.invocations WHERE proposal_id = $1', [proposal.value.ref.id]))[0]!.n, 1);
});

test('body and references: extra field is 400, reference of another tenant is 403, wrong type is 400, without Idempotency-Key the route refusal', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-02' });
  const approval = await f().approve(ana(), proposal);
  const body = invokeBody(proposal, approval);
  await refused(() => invokeRaw(ana(), { ...body, state: 'committed' }), 400, 'invalid_schema');
  await refused(() => invokeRaw(ana(), { ...body, expectedPreviewDigest: 'nao-e-digest' }), 400, 'invalid_schema');
  await refused(() => invokeRaw(ana(), { ...body, proposal: { ...proposal.value.ref, tenantId: B } }), 403, 'forbidden');
  await refused(() => invokeRaw(ana(), { ...body, approval: { ...approval.value.ref, kind: 'approvals' } }), 400, 'invalid_schema');
  await refused(() => invokeRaw(ana(), { proposal: body.proposal }), 400, 'invalid_schema');
});

test('Tenant B does not invoke, read or approve anything of Tenant A, and the action of B only moves the objects of B', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-02' });
  const approval = await f().approve(ana(), proposal);
  const body = invokeBody(proposal, approval);
  const zoe = human('zoe', B, ['planners']);
  const beforeA = await footprint(w, A);
  await refused(() => invokeRaw(zoe, body, 'k-zoe', B), 403, 'forbidden');
  await refused(() => invokeRaw(zoe, { ...body, proposal: { ...body.proposal, tenantId: B }, approval: { ...body.approval, tenantId: B } }, 'k-zoe-2', B), 404, 'not_found');
  assert.deepEqual(await footprint(w, A), beforeA);
  // The flow of B is independent.
  const g = flow(w, B);
  const revisionInA = (await dateOf('delivery:ENT-02')).revision;
  const mine = await g.propose(zoe, { delivery: 'delivery:ENT-02', date: '2026-11-01' });
  const mineApproval = await g.approve(zoe, mine);
  const done = await g.invoke(zoe, mine, mineApproval);
  assert.equal(done.value.ref.tenantId, B);
  assert.equal((await dateOf('delivery:ENT-02')).revision, revisionInA, 'the object of Tenant A has not changed');
  assert.equal((await rows(w, "SELECT properties->'operationalDate'->>'value' AS d FROM ontologia.objects WHERE object_id = 'delivery:ENT-02' AND tenant_id = $1", [B]))[0]!.d, '2026-11-01');
  // Reading the invocation: only on her tenant.
  const get = (who: ReturnType<typeof ana>, id: string, tenant = A) => w.run(tenant, s => w.actions.getInvocation(s, who, id, ctx));
  assert.equal((await refusalOf(get(zoe, done.value.ref.id, A))).status, 404);
  assert.equal((await refusalOf(get(ana(), done.value.ref.id, A))).status, 404);
  assert.equal(unwrap(await get(zoe, done.value.ref.id, B)).value.state, 'committed');
});

test('read the invocation: who reads the action and objects sees; who does not see the object, or does not read the action, receives the same 404', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-02', date: '2026-10-20' });
  const approval = await f().approve(ana(), proposal);
  const done = unwrap(await invokeRaw(ana(), invokeBody(proposal, approval)));
  const get = (who: ReturnType<typeof ana>, id = done.value.ref.id) => w.run(A, s => w.actions.getInvocation(s, who, id, ctx));
  assert.deepEqual(unwrap(await get(human('lia', A, ['readers']))).value.localReceipt!.outboxEventIds, done.value.localReceipt!.outboxEventIds);
  const missing = await refusalOf(get(ana(), 'inv-nao-existe'));
  for (const outsider of [human('bob', A), human('fay', A)]) {
    const refusal = await refusalOf(get(outsider));
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [missing.status, missing.code, missing.details]);
  }
});

test('the receipt comes out whenever the effect is applied: the writing that takes the object of LEITURA from whom you invoked (line filter) does not lose the receipt', async () => {
  // Ruy only sees deliveries with a full operational date and different from 2026-12-31; writes the date without line restriction.
  const installer = principal('system-installer', A, 'service');
  const hideChristmas = (await w.run(A, s => registerRowFilter(s, { actor: installer, requestId: 'seed-filtro' }, { column: 'operationalDate', operator: 'not_in', values: [day('2026-12-31')] }))).digest;
  for (const who of ['ruy', 'sam']) {
    await w.rule(A, { policyId: `${who}-delivery-read`, subject: { kind: 'human', id: who }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn, rowFilterDigest: hideChristmas });
    await w.rule(A, { policyId: `${who}-actions`, subject: { kind: 'human', id: who }, resource: { kind: 'action' }, operations: who === 'ruy' ? ['read', 'propose', 'approve', 'invoke'] : ['read'] });
  }
  await w.rule(A, { policyId: 'ruy-delivery-write', subject: { kind: 'human', id: 'ruy' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'] });
  const ruy = human('ruy', A);
  const sam = human('sam', A);
  // Delivery needs to be visible to the Ruy before: date filled and different from the filtered.
  const seen = await readRef(w, ana(), 'delivery:ENT-04');
  unwrap(await w.run(A, s => w.ontology.writeOperational(s, ana(), 'delivery:ENT-04', { operationalDate: day('2026-10-30') }, seen.revision, ctx)));
  const proposal = await f().propose(ruy, { delivery: 'delivery:ENT-04', date: '2026-12-31' });
  const approval = await f().approve(ruy, proposal);
  const done = await f().invoke(ruy, proposal, approval, { key: 'k-filtro' });
  assert.equal(done.value.state, 'committed');
  const receipt = done.value.localReceipt!;
  assert.equal(receipt.changedObjects.length, 1);
  assert.equal(receipt.changedObjects[0]!.objectId, 'delivery:ENT-04');
  assert.equal(receipt.changedObjects[0]!.revision, proposal.value.readSet[0]!.revision + 1);
  // The effect was applied, the invocation and receipt of idempotence exist and the object actually left from reading it.
  assert.deepEqual((await dateOf('delivery:ENT-04')).date, day('2026-12-31'));
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.invocations WHERE invocation_id = $1', [done.value.ref.id]))[0]!.n, 1);
  assert.equal((await rows(w, "SELECT count(*)::int AS n FROM fundacao.idempotency WHERE operation = 'action.invoke' AND key = 'k-filtro'"))[0]!.n, 1);
  assert.equal((await refusalOf(w.run(A, s => w.ontology.getObject(s, ruy, 'delivery:ENT-04', ctx)))).status, 404, 'the object has left his reading');
  // The repetition with the same key returns the same receipt (before it was 409) and the one who applied reads the receipt itself.
  assert.deepEqual(await f().invoke(ruy, proposal, approval, { key: 'k-filtro' }), done);
  assert.deepEqual(unwrap(await w.run(A, s => w.actions.getInvocation(s, ruy, done.value.ref.id, ctx))).value, done.value);
  // Those who have not applied and do not read the object do not see the receipt; those who read see.
  assert.equal((await refusalOf(w.run(A, s => w.actions.getInvocation(s, sam, done.value.ref.id, ctx)))).status, 404);
  assert.equal(unwrap(await w.run(A, s => w.actions.getInvocation(s, ana(), done.value.ref.id, ctx))).value.localReceipt!.changedObjects[0]!.objectId, 'delivery:ENT-04');
});

test('maximum transaction time (PostgreSQL transaction_timeout): burst, session is closed, nothing is saved and the same key applies after', async () => {
  // The definition of 1 s (the default is 30 s).
  unwrap(await w.run(A, s => w.actions.registerDefinition(s, modeler(), { ...deliveryDateAction({ actionId: 'alterar-data-curta' }), timeoutSeconds: 1 }, ctx)));
  const definition = { tenantId: A, workspaceId: 'ws', kind: 'action', id: 'alterar-data-curta', version: 'current' };
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-01', date: '2026-10-15', definition });
  const approval = await f().approve(ana(), proposal);
  // Another connection holds the object: the invocation writing waits for the lock until the transaction time is over.
  const holder = await w.testDb.admin.connect();
  const before = await footprint(w);
  try {
    await holder.query('BEGIN');
    await holder.query("SELECT 1 FROM ontologia.objects WHERE tenant_id = $1 AND object_id = 'delivery:ENT-01' FOR UPDATE", [A]);
    const started = Date.now();
    await assert.rejects(f().invoke(ana(), proposal, approval, { key: 'k-lento' }), (error: unknown) => /transaction timeout|timeout/i.test(String((error as Error).message)));
    assert.ok(Date.now() - started < 10_000, 'the transaction was closed by the time of definition, not by the pool ceiling.');
  } finally {
    await holder.query('ROLLBACK');
    holder.release();
  }
  assert.deepEqual(await footprint(w), before, 'nada foi gravado');
  const done = await f().invoke(ana(), proposal, approval, { key: 'k-lento' });
  assert.equal(done.value.state, 'committed');
  assert.deepEqual((await dateOf('delivery:ENT-01')).date, day('2026-10-15'));
});

test('the transaction period counts since BEGIN: what has already been spent is discounted and rearming changes the deadline', async () => {
  const startedAt = Date.now();
  let armedAt = 0;
  await assert.rejects(w.run(A, async s => {
    await s.query('SELECT pg_sleep(0.7)');
    await armTransactionTimeout(s, 1);
    armedAt = Date.now();
    await s.query('SELECT pg_sleep(5)');
  }), (error: unknown) => /timeout/i.test(String((error as Error).message)));
  const total = Date.now() - startedAt;
  assert.ok(Date.now() - armedAt < 900, `the 1s deadline ended ~0.3 s after armed (s 0.7 had passed): ${Date.now() - armedAt} ms`);
  assert.ok(total < 1_800, `and the entire transaction lasted close to 1 s, not 1.7 s: ${total} ms`);
  // Rearmar changes the deadline (the active clock is unarmed): first 1 s, then 30 s; the waiting 1.5 s passes.
  await w.run(A, async s => {
    await armTransactionTimeout(s, 1);
    await armTransactionTimeout(s, 30);
    await s.query('SELECT pg_sleep(1.5)');
  });
});
