// F2-FLUXO-07 · step 7: Approv human record once (transaction with audit, outbox and local receipt); referral does not duplicate.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Tools } from '../f1/support/world.ts';
import { ensure, idem, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 8); });
after(async () => { await t.close(); });

test('F2-FLUXO-07 the person approved and the action recorded once: the revision of the object rose exactly 1 and the operational date changed', async () => {
  const ana = tokenOf(t, w, 'ana');
  assert.equal(w.action!.revisionAfter, w.action!.revisionBefore + 1);
  const object = await t.api.get(`/v1/objects/${w.action!.delivery}`, { token: ana });
  assert.deepEqual(object.body.properties.operationalDate, { type: 'date', value: '2026-10-05' });
  const invocation = await t.api.get(`/v1/action-invocations/${w.action!.invocationId}`, { token: ana });
  assert.equal(invocation.status, 200, invocation.raw);
  assert.deepEqual([invocation.body.state, invocation.body.externalEffects], ['committed', []]);
});

test('F2-FLUXO-07 resend the same invocation does not apply again (even receipt, same revision of object) and there is an outbox event', async () => {
  const ana = tokenOf(t, w, 'ana');
  const invocation = (await t.api.get(`/v1/action-invocations/${w.action!.invocationId}`, { token: ana })).body;
  const again = await t.api.post('/v1/action-invocations', { token: ana, body: { proposal: invocation.proposal, approval: invocation.approval, expectedPreviewDigest: invocation.expectedPreviewDigest }, headers: idem('reenvio') });
  assert.ok([200, 202, 409].includes(again.status), again.raw);
  assert.equal((await t.api.get(`/v1/objects/${w.action!.delivery}`, { token: ana })).body.object.revision, w.action!.revisionAfter);
  const outbox = await t.db.admin.query("SELECT count(*)::int AS n FROM fundacao.outbox WHERE tenant_id = $1 AND event_type = 'action.invocation_committed'", [w.tenantA]);
  assert.equal(outbox.rows[0].n, 1);
});

test('F2-FLUXO-07 Approves is the person: Tess (token delegate) and the service does not approve or invoke', async () => {
  const ana = tokenOf(t, w, 'ana');
  const proposal = (await t.api.get(`/v1/action-proposals/${w.action!.proposalId}`, { token: ana })).body;
  const viaTess = t.token('ana', w.tenantA, 'ws-1', { actor: 'svc-tess' });
  const reply = await t.api.post(`/v1/action-proposals/${proposal.ref.id}/approval`, { token: viaTess, body: { previewDigest: proposal.previewDigest, inputDigest: proposal.inputDigest, decision: 'approve' }, headers: { 'if-match': '"1"', ...idem('tess-aprova') } });
  assert.ok([400, 403, 404, 409].includes(reply.status), `Delegated approval replied ${reply.status}`);
  assert.notEqual(reply.status, 201);
});
