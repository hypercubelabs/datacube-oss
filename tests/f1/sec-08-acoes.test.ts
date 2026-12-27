// F1-SEC-08 · Actions: the execution of Actions is of the Actions group. Proposals, approvals and invocations were born in F2 (DAT-42; SEC-08 evidence in platform/actions and platform/api); here
// the surfaces that follow FECHADAS: writeback and automation (no route accepts the operation) and no alternative path that writes in dataset, without recording anything.
// This does not satisfy the functional trials of F2 (human approval, local receipt, idempotence key): they have their own suite.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from './support/http.ts';
import type { Method } from './support/http.ts';
import { assertClosed, footprint, surfaces } from './support/closed.ts';
import { Tools, loadFixture } from './support/world.ts';
import type { Fixture } from './support/world.ts';

let t: Tools;
let f: Fixture;
before(() => { t = Tools.open(); f = loadFixture(); });
after(async () => { await t.close(); });

const tokens = () => ({ usuario: t.token('ana', f.tenantA), administrador: t.token('carol', f.tenantA), servico: t.serviceToken('svc-gateway', f.tenantA), anonimo: null });
const head = async (): Promise<string> => (await t.db.admin.query<{ snapshot_id: string }>('SELECT snapshot_id FROM dados.datasets WHERE tenant_id = $1 AND dataset_id = $2 ORDER BY version_no DESC LIMIT 1', [f.tenantA, f.sales.id])).rows[0]!.snapshot_id;

test('F1-SEC-08 closed: writebacks and automations respond 404 to any caller and record nothing', async () => {
  await assertClosed(t, [f.tenantA, f.tenantB], surfaces.actions, tokens());
});

test('Closed F1-SEC-08: no alternative path writes in dataset or active (source is not written locally nor directly derived)', async () => {
  const before = await footprint(t, [f.tenantA]);
  const snapshot = await head();
  const writes: Array<[Method, string]> = [
    ['PUT', `/v1/datasets/${f.sales.id}/versions/current`], ['POST', `/v1/datasets/${f.sales.id}/versions/current`], ['DELETE', `/v1/datasets/${f.sales.id}/versions/current`],
    ['PUT', `/v1/assets/${f.sales.id}`], ['DELETE', `/v1/assets/${f.sales.id}`], ['POST', `/v1/results/${f.sales.resultId}`], ['PUT', `/v1/results/${f.sales.resultId}`], ['DELETE', `/v1/results/${f.sales.resultId}`],
    ['POST', '/v1/session'], ['POST', '/v1/search'], ['POST', '/v1/lineage/x'],
  ];
  for (const [method, path] of writes) {
    for (const token of Object.values(tokens())) {
      const reply = await t.api.request(method, path, { token, body: { rows: [], snapshot: 'forjado' }, headers: { 'idempotency-key': 'f1-escrita-direta' } });
      assertProblem(reply, 404, 'not_found');
    }
  }
  assert.deepEqual(await footprint(t, [f.tenantA]), before, 'nada foi gravado');
  assert.equal(await head(), snapshot, 'the dataset current snapshot did not change');
});
