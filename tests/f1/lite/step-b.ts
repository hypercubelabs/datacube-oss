// Step (b) of the script: the MATA gate the worker in the middle of execution; the second attempt is born with greater fencing, the old one does not confirm and there is only one publication.
// Dispatcher is the one that produces (the compact Compose does not have the service yet): it goes up in process, with the restricted proxy of Docker, against PostgreSQL, Polaris
// and the installation SeaweedFS. Criteria: F1-SEC-06.
import assert from 'node:assert/strict';
import { tableIdentifier } from '../../../platform/storage/src/index.ts';
import { until } from '../support/config.ts';
import { killManaged, managedContainers } from '../support/docker.ts';
import { aggregateParameters, aggregateSource, execWorld, startExecution } from '../support/execution.ts';
import { WS1 } from '../support/world.ts';
import type { Tools } from '../support/world.ts';
import { check, runStep } from './steps.ts';

const digest = `sha256:${'d'.repeat(64)}`;

export async function stepB(t: Tools) {
  return runStep('b', 'Passo (b): matar o worker no meio do trabalho (nova tentativa, fencing maior, uma só publicação)', ['F1-SEC-06'], async checks => {
    const ex = await startExecution(t, { workerId: 'lite-b' });
    try {
      const w = await execWorld(t, 'lite-b');
      const output = await w.newOutput('matar');
      const definition = await w.fn('agregar', aggregateSource, { output });
      const runId = await w.submit(definition, { inputs: [w.input.snapshot], parameters: aggregateParameters(w.input.id, output, 25) });
      let firstAttempt = '';
      let container: { id: string } | undefined;

      await check(checks, 'o trabalho começou: a 1ª tentativa roda num contêiner isolado do dispatcher', async () => {
        const first = await until(async () => (await w.state(runId)).attempts.find(attempt => attempt.state === 'running'), 90_000, 300);
        firstAttempt = first.attempt_id;
        container = await until(async () => (await managedContainers()).find(item => item.name === `dc-${firstAttempt}` && item.state === 'running'), 30_000, 300);
        assert.ok(container, 'the worker container appeared');
      });

      await check(checks, 'a API continua respondendo com o worker vivo', async () => {
        assert.equal((await t.api.get('/readyz')).status, 200, '/readyz');
        assert.equal((await t.api.get('/v1/session', { token: w.token })).status, 200, '/v1/session');
      });

      await check(checks, 'o worker foi morto de fora (SIGKILL) e a 2ª tentativa nasceu com fencing MAIOR; o run terminou bem', async () => {
        assert.ok(container, 'no container to kill');
        await killManaged(container!.id);
        const done = await w.finished(runId);
        assert.equal(done.state, 'succeeded', `o run terminou como ${done.state}: ${JSON.stringify(done.failure)}`);
        assert.equal(done.attempts.length, 2, 'duas tentativas');
        const [a1, a2] = done.attempts as [typeof done.attempts[number], typeof done.attempts[number]];
        assert.ok(a2.fencing_token > a1.fencing_token, `2a (${a2.fencing_token}) fencing greater than 1a (${a1.fencing_token})`);
        assert.equal(a1.attempt_id, firstAttempt, 'The first attempt was terminated');
        assert.ok(a1.state !== 'succeeded', 'The dead attempt didn\'t confirm');
        assert.equal(done.receipt.attemptId, a2.attempt_id, 'The receipt is from the new attempt');
        assert.equal(ex.results.get(a1.attempt_id)?.exitCode, 137, '1st died by SIGKILL');
      });

      await check(checks, 'a tentativa antiga, se voltasse com o fencing velho, é barrada e não muda o recibo', async () => {
        const done = await w.state(runId);
        const [a1] = done.attempts as [typeof done.attempts[number]];
        const commit = { dataset: { tenantId: w.tenant, workspaceId: WS1, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: a1.attempt_id, metadataDigest: digest, runId, attemptId: a1.attempt_id, fencingToken: a1.fencing_token, idempotencyKey: 'lite-b-velho', validatedOutputDigest: digest };
        const late = await t.internalApi.post(`/v1/internal/runs/${runId}/commit`, { token: t.serviceToken('svc-dispatcher', w.tenant), body: commit, headers: { 'idempotency-key': 'lite-b-velho' } });
        assert.ok(late.status >= 400 && late.status < 500, `the old commit should be refused, replied ${late.status}`);
        assert.equal((await w.state(runId)).receipt.attemptId, done.attempts[1]!.attempt_id, 'receipt hasn\'t changed');
      });

      await check(checks, 'uma só publicação: 1 snapshot no Polaris, 1 versão no catálogo e 1 evento, todos da tentativa nova', async () => {
        const done = await w.state(runId);
        const table = await t.storage!.polaris.loadTable(tableIdentifier({ tenantId: w.tenant, workspaceId: WS1, id: output }));
        assert.equal(table?.snapshots.length, 1, 'physical snapshots');
        assert.equal(table?.snapshots[0]?.summary['datacube.attempt-id'], done.attempts[1]!.attempt_id, 'snapshot is from the new attempt');
        const versions = await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM dados.datasets WHERE tenant_id = $1 AND dataset_id = $2', [w.tenant, output]);
        assert.equal(Number(versions.rows[0]!.n), 1, 'logical versions');
        const events = await t.db.admin.query<{ n: string }>("SELECT count(*) AS n FROM fundacao.outbox WHERE tenant_id = $1 AND aggregate_id = $2 AND event_type = 'dataset.snapshot_committed'", [w.tenant, output]);
        assert.equal(Number(events.rows[0]!.n), 1, 'publication events');
      });

      await check(checks, 'nenhum contêiner de worker sobrou', async () => {
        assert.deepEqual((await managedContainers()).filter(item => item.worker === ex.workerId).map(item => item.name), []);
      });
    } finally {
      await ex.stop();
    }
  });
}
