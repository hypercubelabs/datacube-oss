// Real competition in PostgreSQL (SEC-08): the same key in burst applies once and returns the same receipt; different keys on the same proposal apply only one; two
// approved proposals on the same revision of the object pass only one; and the limited retry repeats the entire transaction without applying twice.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { unwrap } from '../../src/index.ts';
import { isTransient, retryTransient } from '../../src/index.ts';
import { A, buildWorld, ctx, day, flow, footprint, human, refusalOf, rows } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  await w.seed(A);
  await w.register(A);
});
after(async () => { await w.close(); });

const ana = () => human('ana', A, ['planners']);
const f = () => flow(w);
const body = (proposal: { value: { ref: unknown; previewDigest: string } }, approval: { value: { ref: unknown } }) => ({ proposal: proposal.value.ref, approval: approval.value.ref, expectedPreviewDigest: proposal.value.previewDigest });
const invoke = (request: unknown, key: string) => w.run(A, s => w.actions.invoke(s, ana(), request, key, ctx));
const objectOf = async (id: string) => (await rows(w, "SELECT revision, properties->'operationalDate' AS date FROM ontologia.objects WHERE object_id = $1 AND tenant_id = $2", [id, A]))[0]!;
const count = async (sql: string) => (await rows(w, sql))[0]!.n as number;

test('gujada with the same key: all respond the same receipt and the action is applied only once', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-01', date: '2026-10-05' });
  const approval = await f().approve(ana(), proposal);
  const before = await objectOf('delivery:ENT-01');
  const request = body(proposal, approval);
  const results = await Promise.all(Array.from({ length: 12 }, () => invoke(request, 'k-rajada').then(unwrap)));
  for (const result of results) assert.deepEqual(result, results[0]);
  assert.equal(results[0]!.value.localReceipt!.idempotencyKey, 'k-rajada');
  assert.deepEqual([(await objectOf('delivery:ENT-01')).revision, (await objectOf('delivery:ENT-01')).date], [before.revision + 1, day('2026-10-05')]);
  assert.equal(await count('SELECT count(*)::int AS n FROM acoes.invocations'), 1);
  assert.equal(await count("SELECT count(*)::int AS n FROM fundacao.outbox WHERE event_type = 'action.invocation_committed'"), 1);
  assert.equal(await count("SELECT count(*)::int AS n FROM fundacao.outbox WHERE event_type = 'ontology.object_updated' AND aggregate_id = 'delivery:ENT-01'"), 1);
  assert.equal(await count("SELECT count(*)::int AS n FROM fundacao.idempotency WHERE operation = 'action.invoke'"), 1);
});

test('gujada with DIFERENTES keys on the same proposal: one application, the other 409 `invalid_transition` without effect', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-02', date: '2026-10-07' });
  const approval = await f().approve(ana(), proposal);
  const before = await objectOf('delivery:ENT-02');
  const request = body(proposal, approval);
  const settled = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => invoke(request, `k-chave-${index}`)));
  const ok = settled.filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof invoke>>> => result.status === 'fulfilled' && !('refusal' in (result.value as object)));
  const refused = settled.filter(result => result.status === 'fulfilled' && 'refusal' in (result.value as object)).map(result => ((result as PromiseFulfilledResult<{ refusal: Refusal }>).value.refusal));
  assert.equal(settled.filter(result => result.status === 'rejected').length, 0, 'no unexpected failure');
  assert.equal(ok.length, 1);
  assert.equal(refused.length, 7);
  for (const refusal of refused) assert.deepEqual([refusal.status, refusal.code], [409, 'invalid_transition']);
  assert.deepEqual([(await objectOf('delivery:ENT-02')).revision, (await objectOf('delivery:ENT-02')).date], [before.revision + 1, day('2026-10-07')]);
  assert.equal(await count(`SELECT count(*)::int AS n FROM acoes.invocations WHERE proposal_id = '${proposal.value.ref.id}'`), 1);
  assert.equal(await count("SELECT count(*)::int AS n FROM fundacao.outbox WHERE event_type = 'ontology.object_updated' AND aggregate_id = 'delivery:ENT-02'"), 1);
});

test('two proposals approved on the same object review: only one applies, the other is 409 `revision_conflict` and the winning writing remains intact', async () => {
  const first = await f().propose(ana(), { delivery: 'delivery:ENT-03', date: '2026-10-11' });
  const second = await f().propose(ana(), { delivery: 'delivery:ENT-03', date: '2026-10-12' });
  assert.equal(first.value.readSet[0]!.revision, second.value.readSet[0]!.revision);
  const firstApproval = await f().approve(ana(), first);
  const secondApproval = await f().approve(ana(), second);
  const before = await objectOf('delivery:ENT-03');
  const results = await Promise.all([invoke(body(first, firstApproval), 'k-p1'), invoke(body(second, secondApproval), 'k-p2')]);
  const winners = results.filter(result => !('refusal' in result));
  const losers = results.filter(result => 'refusal' in result) as Array<{ refusal: Refusal }>;
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.deepEqual([losers[0]!.refusal.status, losers[0]!.refusal.code], [409, 'revision_conflict']);
  const after = await objectOf('delivery:ENT-03');
  assert.equal(after.revision, before.revision + 1);
  const winningDate = results[0] && !('refusal' in results[0]) ? '2026-10-11' : '2026-10-12';
  assert.deepEqual(after.date, day(winningDate));
  assert.equal(await count("SELECT count(*)::int AS n FROM fundacao.outbox WHERE event_type = 'ontology.object_updated' AND aggregate_id = 'delivery:ENT-03'"), 1);
  // The one she lost was invalidated (the revision she read no longer exists).
  const states = (await rows(w, 'SELECT state, invalid_reason FROM acoes.proposals WHERE proposal_id = ANY($1) ORDER BY state', [[first.value.ref.id, second.value.ref.id]])).map(row => `${row.state}/${row.invalid_reason}`);
  assert.deepEqual(states, ['approved/null', 'invalidated/revision_changed']);
});

test('limited retry: transitional conflict undoes the entire transaction and repeat applies once; exhausted attempts, 503 without any effect', async () => {
  const proposal = await f().propose(ana(), { delivery: 'delivery:ENT-04', date: '2026-10-13' });
  const approval = await f().approve(ana(), proposal);
  const request = body(proposal, approval);
  const before = await footprint(w);
  let attempts = 0;
  const slept: number[] = [];
  // The first attempt APLICA all and then fails by serialization conflict: the rollback takes together object, outbox, invocation and receipt.
  const result = await retryTransient(() => w.run(A, async s => {
    attempts += 1;
    const done = unwrap(await w.actions.invoke(s, ana(), request, 'k-retry', ctx));
    if (attempts === 1) throw Object.assign(new Error('could not serialize access'), { code: '40001' });
    return done;
  }), { sleep: async ms => { slept.push(ms); } });
  assert.equal(attempts, 2);
  assert.equal(slept.length, 1);
  assert.equal(result.value.state, 'committed');
  const after = await footprint(w);
  assert.equal(after.invocations as number, (before.invocations as number) + 1);
  assert.equal(after.writes as number, (before.writes as number) + 1);
  assert.deepEqual((await objectOf('delivery:ENT-04')).date, day('2026-10-13'));
  // Always transient: three attempts and 503 retenable; nothing recorded.
  const other = await f().propose(ana(), { delivery: 'delivery:ENT-05', date: '2026-10-14' });
  const otherApproval = await f().approve(ana(), other);
  const mid = await footprint(w);
  let tries = 0;
  const failure = await refusalOf(retryTransient(() => w.run(A, async s => {
    tries += 1;
    unwrap(await w.actions.invoke(s, ana(), body(other, otherApproval), 'k-retry-2', ctx));
    throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
  }), { sleep: async () => {} }));
  assert.equal(tries, 3);
  assert.deepEqual([failure.status, failure.code], [503, 'dependency_unavailable']);
  assert.deepEqual(await footprint(w), mid);
  // Error that is not transient does not repeat.
  let once = 0;
  await assert.rejects(retryTransient(() => w.run(A, async () => { once += 1; throw Object.assign(new Error('breach'), { code: '23505' }); }), { sleep: async () => {} }), /violação/);
  assert.equal(once, 1);
  assert.deepEqual([isTransient({ code: '40001' }), isTransient({ code: '40P01' }), isTransient({ code: '23505' }), isTransient(new Refusal(409, 'revision_conflict')), isTransient(null)], [true, true, false, false, false]);
});
