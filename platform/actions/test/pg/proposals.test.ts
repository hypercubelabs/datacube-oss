// Proposal for action: the exact preview (validated entry, readSet by review, expected effect), the deadline, who can propose (person, or service in the name of person; never
// service alone), the idempotence and reading under politics. Proposing never changes object.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import { deliveryDateActionId } from '../../src/fixture.ts';
import { unwrap } from '../../src/index.ts';
import { A, B, WS, asTess, buildWorld, ctx, day, flow, footprint, human, readRef, refusalOf, rows, service, str } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const tenant of [A, B]) {
    await w.seed(tenant);
    await w.register(tenant);
  }
  // `eli` proposes, but does not write the property; `fay` only reads the action and does not read the Delivery.
  await w.rule(A, { policyId: 'eli-delivery-read', subject: { kind: 'human', id: 'eli' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate'] });
  await w.rule(A, { policyId: 'eli-actions', subject: { kind: 'human', id: 'eli' }, resource: { kind: 'action' }, operations: ['read', 'propose'] });
  await w.rule(A, { policyId: 'fay-actions', subject: { kind: 'human', id: 'fay' }, resource: { kind: 'action' }, operations: ['read', 'propose'] });
});
after(async () => { await w.close(); });

const ana = () => human('ana', A, ['planners']);
const ref = (id = deliveryDateActionId, version = 'current') => ({ tenantId: A, workspaceId: WS, kind: 'action', id, version });
const request = async (who = ana(), extra: Record<string, unknown> = {}, delivery = 'delivery:ENT-01') => ({
  definition: ref(),
  input: { delivery: str(delivery), newDate: day('2026-10-05') },
  readSet: [await readRef(w, who.delegate ? human(who.principal.subjectId, A, who.principal.groups) : who, delivery)],
  ...extra,
});
const create = (who: ReturnType<typeof ana>, body: unknown, key = `k-${Math.random()}`, tenant = A) => w.run(tenant, s => w.actions.createProposal(s, who, body, key, ctx));
const detail = (name: string, reason = 'invalid') => [{ field: name, reason }];

test('the person proposes: preview with input, readSet in the read review, expected effect and time; nothing changes in the object', async () => {
  const before = await footprint(w);
  const proposal = unwrap(await create(ana(), await request()));
  const p = proposal.value;
  assert.ok(isValid('ActionProposal', p));
  assert.deepEqual([p.state, p.proposedBy, proposal.revision, p.ref.kind, p.ref.version, p.definition.id, p.definition.version], ['preview', 'human', 1, 'action-proposal', 'r1', deliveryDateActionId, 'v1']);
  assert.equal(p.effects.length, 1);
  assert.deepEqual([p.effects[0]!.property, p.effects[0]!.owner, p.effects[0]!.mode, p.effects[0]!.proposedValue, p.effects[0]!.target.objectId], ['operationalDate', 'operational', 'local', day('2026-10-05'), 'delivery:ENT-01']);
  assert.equal(p.readSet[0]!.objectId, 'delivery:ENT-01');
  assert.equal(Date.parse(p.expiresAt) - w.clock.current.getTime(), 604_800_000, 'the proposal is worth 7 days (definition standard)');
  assert.deepEqual(await footprint(w), before, 'propose does not change object, event, invocation or receipt');
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.approvals'))[0]!.n, 0, 'and does not create approval');
  // The preview is the same for another person who proposes the same thing (it does not depend on who proposes nor on source snapshot).
  const other = unwrap(await create(human('bia', A, ['planners']), await request(human('bia', A, ['planners']))));
  assert.equal(other.value.previewDigest, p.previewDigest);
  assert.notEqual(other.value.ref.id, p.ref.id);
  // Another date is another preview.
  const changed = unwrap(await create(ana(), { ...(await request()), input: { delivery: str('delivery:ENT-01'), newDate: day('2026-10-06') } }));
  assert.notEqual(changed.value.previewDigest, p.previewDigest);
});

test('Tess proposes on behalf of the person: it is born in preview as `tess`, with the intersection of permissions, and nothing is approved or applied', async () => {
  const before = await footprint(w);
  const proposal = unwrap(await create(asTess('ana'), await request(asTess('ana'))));
  assert.deepEqual([proposal.value.proposedBy, proposal.value.state], ['tess', 'preview']);
  const row = (await rows(w, 'SELECT proposed_by, origin_subject_id, delegate_subject_id, state FROM acoes.proposals WHERE proposal_id = $1', [proposal.value.ref.id]))[0]!;
  assert.deepEqual(row, { proposed_by: 'tess', origin_subject_id: 'ana', delegate_subject_id: 'svc-tess', state: 'preview' });
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.approvals'))[0]!.n, 0);
  assert.deepEqual(await footprint(w), before);
  // The person without permission to propose does not earn anything by talking to Tess; Tess does not propose what the person cannot.
  const lia = asTess('lia', A, ['readers']);
  assert.equal((await refusalOf(create(lia, await request(human('lia', A, ['readers']))))).status, 404);
});

test('service alone does not propose (closed automation), with the attempt on the trail and nothing recorded', async () => {
  const before = await footprint(w);
  const proposals = (await rows(w, 'SELECT count(*)::int AS n FROM acoes.proposals'))[0]!.n;
  const body = await request();
  const refusal = await refusalOf(create(service('svc-ops'), body));
  assert.deepEqual([refusal.status, refusal.code, refusal.details], [403, 'forbidden', detail('subject', 'denied')]);
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.proposals'))[0]!.n, proposals);
  assert.deepEqual(await footprint(w), before);
  assert.deepEqual(await rows(w, "SELECT decision FROM fundacao.audit WHERE operation = 'actions.proposal.create' AND subject_id = 'svc-ops'"), [{ decision: 'denied' }]);
});

test('without permission `propose` the action does not appear (404); without writing on the property the proposal is 403; object that does not read is 404', async () => {
  const lia = human('lia', A, ['readers']);
  const hiddenAction = await refusalOf(create(lia, await request(lia)));
  assert.equal(hiddenAction.status, 404);
  assert.deepEqual([hiddenAction.code, hiddenAction.details], (({ code, details }) => [code, details])(await refusalOf(create(ana(), { ...(await request()), definition: ref('nao-existe') }))));
  // Eli proposes and reads the delivery, but does not write the property.
  const eli = human('eli', A);
  const noWrite = await refusalOf(create(eli, await request(eli)));
  assert.deepEqual([noWrite.status, noWrite.code, noWrite.details], [403, 'forbidden', detail('input', 'denied')]);
  // fay proposes, but does not read Delivery: the object of readSet is nonexistent for it.
  const fay = human('fay', A);
  assert.equal((await refusalOf(create(fay, await request(ana())))).status, 404);
  // An additional object in readSet (even one that the person does not read) does not exist in F2: readSet is the target itself (`single-object`), and the proposal is refused before reading anything.
  const extra = await request(ana());
  extra.readSet.push(await readRef(w, human('modeler', A, ['modelers']), 'order:PED-1001'));
  assert.deepEqual((await refusalOf(create(ana(), extra))).details, detail('readSet'));
  const lone = await request(ana());
  lone.readSet = [await readRef(w, human('modeler', A, ['modelers']), 'order:PED-1001')];
  assert.deepEqual((await refusalOf(create(ana(), lone))).details, detail('readSet'));
  assert.equal((await refusalOf(create(ana(), { ...(await request()), readSet: [] }))).status, 400);
});

test('readSet by revision: old revision is 409, the target needs to be in readSet, the object has to be of the definition type and repeated is 400', async () => {
  const stale = await request();
  stale.readSet[0] = { ...stale.readSet[0]!, revision: 99 };
  const conflict = await refusalOf(create(ana(), stale));
  assert.deepEqual([conflict.status, conflict.code, conflict.details], [409, 'revision_conflict', detail('readSet', 'conflict')]);
  // Source snapshot NOT entered account: revision is what it's worth.
  const noisy = await request();
  noisy.readSet[0] = { ...noisy.readSet[0]!, sourceSnapshot: { ...noisy.readSet[0]!.sourceSnapshot, snapshotId: 'qualquer', digest: `sha256:${'9'.repeat(64)}` } };
  assert.ok(unwrap(await create(ana(), noisy)).value.ref.id);
  // Target (delivery:ENT-02) not read.
  const missingTarget = await request();
  missingTarget.input = { delivery: str('delivery:ENT-02'), newDate: day('2026-10-05') };
  assert.deepEqual((await refusalOf(create(ana(), missingTarget))).details, detail('readSet'));
  // The target is an Order, not a Delivery.
  const wrongType = { ...(await request()), input: { delivery: str('order:PED-1001'), newDate: day('2026-10-05') } };
  assert.deepEqual((await refusalOf(create(ana(), wrongType))).details, detail('input.delivery'));
  // The same object twice (two items) did not either.
  const twice = await request();
  twice.readSet.push(twice.readSet[0]!);
  assert.equal((await refusalOf(create(ana(), twice))).status, 400);
  // Version of the definition that is not the current.
  assert.equal((await refusalOf(create(ana(), { ...(await request()), definition: ref(deliveryDateActionId, 'v7') }))).status, 409);
});

test('invalid input and field that tries to decide by server: 400, and nothing is recorded', async () => {
  const proposals = (await rows(w, 'SELECT count(*)::int AS n FROM acoes.proposals'))[0]!.n;
  const body = await request();
  const bad: Array<[Record<string, unknown>, string]> = [
    [{ input: { delivery: str('delivery:ENT-01') } }, 'input.newDate'],
    [{ input: { delivery: str('delivery:ENT-01'), newDate: day('2026-02-31') } }, 'body'],
    [{ input: { delivery: str('delivery:ENT-01'), newDate: str('2026-10-05') } }, 'input.newDate'],
    [{ input: { delivery: str('delivery:ENT-01'), newDate: day('2026-10-05'), extra: str('x') } }, 'input.extra'],
    [{ input: { delivery: { type: 'null', value: null }, newDate: day('2026-10-05') } }, 'input.delivery'],
  ];
  for (const [patch, name] of bad) {
    const refusal = await refusalOf(create(ana(), { ...body, ...patch }));
    assert.deepEqual([refusal.status, refusal.code, refusal.details[0]?.field], [400, 'invalid_schema', name], name);
  }
  // The body does not accept state, approval, author or external effect: the schema of the contract is closed.
  for (const extra of [{ state: 'approved' }, { approval: { state: 'approved' } }, { proposedBy: 'human' }, { writeback: true }, { effects: [] }]) {
    assert.equal((await refusalOf(create(ana(), { ...body, ...extra }))).status, 400, JSON.stringify(extra));
  }
  assert.equal((await refusalOf(create(ana(), { definition: body.definition }))).status, 400);
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.proposals'))[0]!.n, proposals);
});

test('idempotence: same key and same request return the same proposal; same key with another request is 409; other key, other proposal', async () => {
  const body = await request();
  const first = unwrap(await create(ana(), body, 'k-idem-prop'));
  const proposals = (await rows(w, 'SELECT count(*)::int AS n FROM acoes.proposals'))[0]!.n;
  const again = unwrap(await create(ana(), body, 'k-idem-prop'));
  assert.deepEqual(again, first);
  assert.equal((await rows(w, 'SELECT count(*)::int AS n FROM acoes.proposals'))[0]!.n, proposals);
  const other = await refusalOf(create(ana(), { ...body, input: { delivery: str('delivery:ENT-01'), newDate: day('2026-11-11') } }, 'k-idem-prop'));
  assert.deepEqual([other.status, other.code], [409, 'idempotency_conflict']);
  assert.notEqual(unwrap(await create(ana(), body, 'k-idem-outra')).value.ref.id, first.value.ref.id);
});

test('read the proposal requires reading the action and objects of readSet; tenant B and those who do not see the object receive the same 404; the expired deadline appears as `expired`', async () => {
  const proposal = unwrap(await create(ana(), await request()));
  const id = proposal.value.ref.id;
  const get = (who: ReturnType<typeof ana>, proposalId = id, tenant = A) => w.run(tenant, s => w.actions.getProposal(s, who, proposalId, ctx));
  assert.deepEqual(unwrap(await get(ana())).value, { ...proposal.value, archived: false, archiveRevision: 1, canArchive: true });
  assert.equal(unwrap(await get(human('lia', A, ['readers']))).revision, 1);
  const missing = await refusalOf(get(ana(), 'prop-nao-existe'));
  for (const other of [human('bob', A), human('fay', A), human('zoe', B, ['planners'])]) {
    const refusal = await refusalOf(get(other, id, other.principal.tenantId));
    assert.deepEqual([refusal.status, refusal.code, refusal.details], [missing.status, missing.code, missing.details]);
  }
  // Beat: the reading shows `expired` even if the line still says `preview`.
  const real = w.clock.current;
  w.clock.current = new Date(real.getTime() + (7 * 24 * 60 + 1) * 60_000);
  try {
    assert.equal(unwrap(await get(ana())).value.state, 'expired');
  } finally {
    w.clock.current = real;
  }
  assert.equal(unwrap(await get(ana())).value.state, 'preview');
});

test('tenant B proposes on the objects themselves and does not see those of tenant A (even object id, other tenant)', async () => {
  const f = flow(w, B);
  const zoe = human('zoe', B, ['planners']);
  const proposal = await f.propose(zoe);
  assert.equal(proposal.value.ref.tenantId, B);
  // A readSet with the Tenant A reference is 403, no query.
  const foreign = await request(ana());
  const refusal = await refusalOf(create(zoe, { ...foreign, definition: { ...ref(), tenantId: B } }, 'k-b', B));
  assert.equal(refusal.status, 403);
});
