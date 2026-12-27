// F2-SEC-08 · Actions: Human-free act, approval of another proposal, amended preview or entry, revoked policy and two submissions = no effect or one application.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Tools } from '../f1/support/world.ts';
import { deliveryDateActionId } from '../../platform/actions/src/fixture.ts';
import { day, ensure, idem, objectSource, ok, ref, str, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 8); });
after(async () => { await t.close(); });

async function propose(delivery: string, date: string): Promise<{ proposal: any; etag: string; revision: number }> {
  const ana = tokenOf(t, w, 'ana');
  const object = await objectSource(t, ana, delivery);
  const reply = await t.api.post('/v1/action-proposals', { token: ana, body: { definition: ref(w.tenantA, 'action', deliveryDateActionId, 'v1'), input: { delivery: str(delivery), newDate: day(date) }, readSet: [object.objectRef] }, headers: idem('prop') });
  return { proposal: ok(reply, 201, 'proposta'), etag: reply.headers.etag!, revision: object.revision };
}
const decision = (p: any, extra: Record<string, unknown> = {}) => ({ previewDigest: p.previewDigest, inputDigest: p.inputDigest, decision: 'approve', ...extra });
const approve = (token: string, p: any, etag: string, body: unknown = decision(p)) => t.api.post(`/v1/action-proposals/${p.ref.id}/approval`, { token, body, headers: { 'if-match': etag, ...idem('apv') } });
const invoke = (token: string, p: any, a: any) => t.api.post('/v1/action-invocations', { token, body: { proposal: p.ref, approval: a.ref, expectedPreviewDigest: p.previewDigest }, headers: idem('inv') });
const revisionOf = async (delivery: string): Promise<number> => (await objectSource(t, tokenOf(t, w, 'carol'), delivery)).revision;

test('F2-SEC-08 Humanless Act: Tess (token delegate) proposes but does not approve or invoke; service alone does not', async () => {
  const { proposal, etag, revision } = await propose('delivery:ENT-04', '2026-10-07');
  const viaTess = t.token('ana', w.tenantA, 'ws-1', { actor: 'svc-tess' });
  const service = t.serviceToken('svc-tess', w.tenantA);
  for (const token of [viaTess, service]) assert.notEqual((await approve(token, proposal, etag)).status, 201);
  assert.equal(await revisionOf('delivery:ENT-04'), revision, 'nada gravado');
});

test('F2-SEC-08 preview or modified entry and approval of another proposal are refused; the object does not change', async () => {
  const one = await propose('delivery:ENT-04', '2026-10-08');
  const other = await propose('delivery:ENT-05', '2026-10-09');
  const ana = tokenOf(t, w, 'ana');
  const revision = await revisionOf('delivery:ENT-04');
  assert.ok((await approve(ana, one.proposal, one.etag, decision(one.proposal, { previewDigest: `sha256:${'a'.repeat(64)}` }))).status >= 400, 'preview alterado');
  assert.ok((await approve(ana, one.proposal, one.etag, decision(one.proposal, { inputDigest: other.proposal.inputDigest }))).status >= 400, 'entry of another tender');
  const approvedOther = ok(await approve(ana, other.proposal, other.etag), 201, 'approval of the other');
  assert.ok((await invoke(ana, one.proposal, approvedOther)).status >= 400, 'The adoption of another proposal is not valid');
  assert.equal(await revisionOf('delivery:ENT-04'), revision);
});

test('F2-SEC-08 policy revoked before invoking = refusal without effect; after restored, two competing submissions apply once', async () => {
  const { proposal, etag, revision } = await propose('delivery:ENT-04', '2026-10-10');
  const ana = tokenOf(t, w, 'ana');
  const approval = ok(await approve(ana, proposal, etag), 201, 'approval');
  const rule = { policyId: 'ana-actions', subject: { kind: 'group' as const, id: 'planners' }, resource: { kind: 'action' }, operations: ['read', 'propose', 'approve', 'invoke'] };
  await t.rule(w.tenantA, 'ws-1', { ...rule, expired: true });
  const revoked = await invoke(ana, proposal, approval);
  assert.ok(revoked.status >= 400, `invocation with revoked policy replied ${revoked.status}`);
  assert.equal(await revisionOf('delivery:ENT-04'), revision, 'no effect');
  await t.rule(w.tenantA, 'ws-1', rule);
  const results = await Promise.all([invoke(ana, proposal, approval), invoke(ana, proposal, approval)]);
  assert.ok(results.some(reply => reply.status === 202), 'one applied');
  assert.equal(await revisionOf('delivery:ENT-04'), revision + 1, 'the review went up exactly once');
});
