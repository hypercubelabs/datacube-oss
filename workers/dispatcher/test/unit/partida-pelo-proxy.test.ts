// The dispatcher's departure against the proxy with the fixed instance (DATACUBE_WORKER_ID), as in the installation. Each loop
// wipes the orphans themselves before admitting work and waits until it does: a label that the proxy does not know locks all executions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createDockerClient } from '../../src/docker-client.ts';
import { appsWorkerOf, buildCreateBody, mediaWorkerOf, migrationWorkerOf, sandboxWorkersOf, semanticWorkerOf } from '../../src/docker-policy.ts';
import { createDockerProxy } from '../../src/docker-proxy.ts';
import { createMediaRuntime } from '../../src/media-extraction.ts';
import { createSemanticRuntime } from '../../src/semantic-search.ts';
import { createMigrationSqlRuntime } from '../../src/migration-sql.ts';
import { loadProfiles } from '../../src/profiles.ts';
import { startFakeDocker } from '../fake-docker.ts';

const profiles = loadProfiles(fileURLToPath(new URL('../../../../', import.meta.url)), { libs: 'trust' });
const sandbox = profiles.find(p => p.engineId === 'python-sandbox')!;
const MiB = 1024 ** 2;

test('Proxy departure: media, semantic search and migration clean the orphans themselves and end', { timeout: 20_000 }, async t => {
  const docker = await startFakeDocker(() => ({ stdout: '', exitCode: 0 }));
  const denied: string[] = [];
  const proxy = createDockerProxy({ upstream: docker.endpoint, profiles, worker: 'worker-1', onEvent: e => { if (e.type === 'denied') denied.push(e.reason); } });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await proxy.close(); await docker.close(); });
  const client = createDockerClient(endpoint);
  for (const [i, worker] of sandboxWorkersOf('worker-1').entries()) await client.create(buildCreateBody(sandbox, { memoryBytes: 64 * MiB, worker }, `orfao-${i}`), `dc-orfao-${i}`);

  const common = { db: {}, catalog: {}, storage: { s3: {} }, reader: {}, policyKey: randomBytes(32), systemUrl: 'postgres://ninguem@127.0.0.1:1/nada', subject: 'svc-dispatcher',
    worker: 'worker-1', client, profiles, reserve: async () => true, release: () => {} } as any;
  const runtimes = { [mediaWorkerOf('worker-1')]: createMediaRuntime(common), [semanticWorkerOf('worker-1')]: createSemanticRuntime(common), [migrationWorkerOf('worker-1')]: createMigrationSqlRuntime(common)! };
  assert.equal(Object.values(runtimes).filter(Boolean).length, 3);
  t.after(() => Promise.all(Object.values(runtimes).map(r => r.close())));
  for (const [worker, runtime] of Object.entries(runtimes)) {
    assert.equal(await runtime.recover(AbortSignal.timeout(3000)), true, `${worker} did not finish the match`);
    assert.deepEqual(await client.listManaged(worker), []);
  }
  // Each loop wipes its own: the rune executor remains there.
  assert.equal((await client.listManaged('worker-1')).length, 1);
  assert.deepEqual(await client.listManaged(appsWorkerOf('worker-1')), []);
  assert.deepEqual(denied, []);
});

test('internal executors count on the capacity and the label of another instance is rejected', async t => {
  const docker = await startFakeDocker(() => ({ stdout: '', exitCode: 0 }));
  const proxy = createDockerProxy({ upstream: docker.endpoint, profiles, worker: 'worker-1', maxMemoryBytes: 128 * MiB });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await proxy.close(); await docker.close(); });
  const client = createDockerClient(endpoint);
  const create = (worker: string, id: string) => client.create(buildCreateBody(sandbox, { memoryBytes: 64 * MiB, worker }, id), `dc-${id}`);
  for (const worker of ['worker-2', mediaWorkerOf('worker-2'), appsWorkerOf('worker-1')]) await assert.rejects(create(worker, 'fora'), { status: 403 });
  await assert.rejects(client.listManaged(semanticWorkerOf('worker-2')), { status: 403 });
  await create(mediaWorkerOf('worker-1'), 'm');
  await create('worker-1', 'r');
  await assert.rejects(create(migrationWorkerOf('worker-1'), 'g'), { status: 409 });
});
