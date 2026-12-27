// Steps (a) and (b) of the `datacube gate f2 --lite` script: (a) the flow "retarded requests" whole and short, by the actual routes; (b) who sees what.
// The world of flow (F1_STATE/f2-world.json) is reused if the suite has already rotated in the same round; alone, the script builds it from scratch.
import assert from 'node:assert/strict';
import { check, runStep } from '../../f1/lite/steps.ts';
import type { StepResult } from '../../f1/lite/steps.ts';
import type { Tools } from '../../f1/support/world.ts';
import { ensure, objectQuery, tokenOf } from '../support/world.ts';
import type { FlowWorld } from '../support/world.ts';

const crit = ['F2-FLUXO-01', 'F2-FLUXO-02', 'F2-FLUXO-03', 'F2-FLUXO-04', 'F2-FLUXO-05', 'F2-FLUXO-06', 'F2-FLUXO-07', 'F2-FLUXO-08'];

export async function stepA(t: Tools): Promise<StepResult> {
  return runStep('a', 'Passo (a): o fluxo "pedidos atrasados" de ponta a ponta', crit, async checks => {
    const stage = async (name: string, upTo: number, verify: (w: FlowWorld) => void | Promise<void>): Promise<void> => {
      await check(checks, name, async () => { await verify(await ensure(t, upTo)); });
    };
    await stage('1. CSVs físicos publicados, uma linha em quarentena e o reenvio é duplicado', 1, w => {
      assert.equal(w.ingestion?.quarantined, 1);
      assert.equal(w.ingestion?.duplicateState, 'duplicate');
      assert.ok(w.datasets.orders?.snapshot);
    });
    await stage('2. consulta SQL devolve os 4 pedidos atrasados', 2, w => assert.equal(w.queryRows, 4));
    await stage('3. pipeline declarativo criado e atualizado', 3, w => assert.equal(w.pipeline?.state, 'succeeded'));
    await stage('4. ontologia projetada: 8 pedidos como objetos', 4, async w => {
      const orders = await t.api.post('/v1/objects:query', { token: tokenOf(t, w, 'carol'), body: objectQuery(w.tenantA, 'order') });
      assert.equal(orders.body.items.length, 8);
    });
    await stage('5. app: fila de triagem e painel publicados', 5, w => assert.ok(w.appId && w.appVersion));
    await stage('6. Tess explica citando a fonte real', 7, w => assert.ok(w.tessMetrics.length >= 1));
    await stage('7. Approve humano grava uma vez', 8, w => assert.equal(w.action!.revisionAfter, w.action!.revisionBefore + 1));
    await stage('8. memória criada pela API', 9, w => assert.ok(w.memory?.id));
  });
}

export async function stepB(t: Tools): Promise<StepResult> {
  return runStep('b', 'Passo (b): quem vê o quê (ana, bob e outro tenant)', ['F2-SEC-02', 'F2-SEC-10'], async checks => {
    const w = await ensure(t, 9);
    await check(checks, 'ana lê o pedido sem valor nem cliente', async () => {
      const reply = await t.api.get('/v1/objects/order:PED-1002', { token: tokenOf(t, w, 'ana') });
      assert.equal(reply.status, 200, reply.raw);
      assert.ok(!reply.raw.includes('800.50') && !reply.raw.includes('C-001'));
    });
    await check(checks, 'bob não vê o pedido (404 igual ao inexistente)', async () => {
      assert.equal((await t.api.get('/v1/objects/order:PED-1002', { token: tokenOf(t, w, 'bob') })).status, 404);
    });
    await check(checks, 'o tenant B não enxerga app, proposta nem memória do tenant A', async () => {
      const zed = tokenOf(t, w, 'zed', w.tenantB);
      for (const path of [`/v1/apps/${w.appId}`, `/v1/action-proposals/${w.action!.proposalId}`, `/v1/memories/${w.memory!.id}`]) assert.equal((await t.api.get(path, { token: zed })).status, 404, path);
    });
    await check(checks, 'a fila do app de bob vem vazia ou negada', async () => {
      const reply = await t.api.post(`/v1/apps/${w.appId}/widgets/fila:read`, { token: tokenOf(t, w, 'bob'), body: { version: 'published', cursor: null, limit: 50, resultId: null, state: {} } });
      assert.ok(reply.status === 404 || (reply.status === 200 && reply.body.items.length === 0), reply.raw);
    });
  });
}
