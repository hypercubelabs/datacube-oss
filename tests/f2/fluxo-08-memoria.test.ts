// F2-FLUXO-08 · step 8: Tess memory create, remember and forget by API (personal is worth it; forgetting leaves tombstone and disappears from recall).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { ensure, idem, ref, save, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 9); });
after(async () => { await t.close(); });

const recall = (token: string) => t.api.post('/v1/memories:recall', { token, body: { query: 'respostas curtas atrasos', scope: 'personal', binding: null, limit: 10 } });

test('F2-FLUXO-08 the created personal memory is worth on time and the recall returns it to the owner', async () => {
  const ana = tokenOf(t, w, 'ana');
  const got = await t.api.get(`/v1/memories/${w.memory!.id}`, { token: ana });
  assert.equal(got.status, 200, got.raw);
  assert.equal(got.body.state, 'active');
  const found = await recall(ana);
  assert.equal(found.status, 200, found.raw);
  assert.ok(JSON.stringify(found.body).includes(w.memory!.id));
});

test('F2-FLUXO-08 someone else\'s memory does not appear in the recall or in the bob read', async () => {
  const bob = tokenOf(t, w, 'bob');
  const found = await recall(bob);
  assert.ok(found.status === 200 || found.status === 404);
  if (found.status === 200) assert.ok(!JSON.stringify(found.body).includes(w.memory!.id));
  assertProblem(await t.api.get(`/v1/memories/${w.memory!.id}`, { token: bob }), 404, 'not_found');
});

test('F2-FLUXO-08 forget: the recall goes to return zero, the reading is 404 and the tonestone stays in the exclusion ledger', async () => {
  const ana = tokenOf(t, w, 'ana');
  if (!w.memory!.forgotten) {
    const got = await t.api.get(`/v1/memories/${w.memory!.id}`, { token: ana });
    const forgot = await t.api.post(`/v1/memories/${w.memory!.id}/forget`, { token: ana, body: { resources: [got.body.ref], reason: 'user_request' }, headers: { 'if-match': got.headers.etag!, ...idem('forget') } });
    assert.equal(forgot.status, 200, forgot.raw);
    w.memory!.forgotten = true;
    save(w);
  }
  assert.ok(!JSON.stringify((await recall(ana)).body).includes(w.memory!.id));
  assertProblem(await t.api.get(`/v1/memories/${w.memory!.id}`, { token: ana }), 404, 'not_found');
  const ledger = await t.db.admin.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2', [w.tenantA, w.memory!.id]);
  assert.equal(ledger.rowCount, 1, 'tombstone no ledger');
  void ref;
});
