// CON-01: S3 function intact in the Docker worker without network, Unix socket and actual gateway, disposable MinIO.
// Contract HTTP/cofre/ACL/RLS/commit: service and dispatcher proof, separated from this physical transport test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { S3Client } from '../../../storage/src/index.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { profileFromAdapter } from '../../../../workers/dispatcher/src/profiles.ts';
import { objectStorageFunctionSource } from '../../src/generated/object-storage-source.ts';
import { signDatabaseCapability } from '../../src/database-egress.ts';

test('Physical S3: networkless worker → Unix gateway → MinIO; tenant/destino/credencial refused', { timeout: 180000 }, async () => {
  const need = (name: string) => { const value = process.env[name]; if (!value) throw new Error(`configure ${name} for disposable font`); return value; };
  const root = fileURLToPath(new URL('../../../../', import.meta.url)), local = join(root, '.local/dat286/s3-gate');
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const source = need('DATACUBE_TEST_MINIO_CONTAINER'), port = Number(need('DATACUBE_TEST_MINIO_PORT'));
  const credentials = { accessKeyId: need('DATACUBE_TEST_MINIO_USER'), secretAccessKey: need('DATACUBE_TEST_MINIO_PASSWORD') };
  const bucket = need('DATACUBE_TEST_MINIO_BUCKET'), image = need('DATACUBE_TEST_GATE_IMAGE');
  const inspect = JSON.parse(docker('inspect', source))[0];
  assert.equal(source.startsWith('dat286-'), true, 'unique source of the task');
  const host = inspect.NetworkSettings.Networks.bridge.IPAddress as string;
  const s3 = new S3Client({ endpoint: `http://127.0.0.1:${port}`, bucket, region: 'us-east-1', credentials });
  const bytes = Buffer.from('id,value\n1,physical\n');
  await s3.putObject('physical/source.csv', bytes);
  const key = randomBytes(32), volume = 'dat286-s3-socket', gateName = 'dat286-s3-gate';
  let proxy: ReturnType<typeof createDockerProxy> | undefined;
  try {
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'gate.json'), JSON.stringify({ key: key.toString('base64'), host, port: 9000 }));
    docker('volume', 'create', volume);
    docker('run', '--rm', '--network', 'none', '--memory', '32m', '--user', '0:0', '-v', `${volume}:/socket`, '--entrypoint', 'node', image, '-e', 'require("fs").chmodSync("/socket",0o777)');
    const mount = JSON.parse(docker('volume', 'inspect', volume))[0].Mountpoint;
    docker('run', '-d', '--name', gateName, '--memory', '256m', '--cpus', '0.5', '--pids-limit', '32', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--user', '10001:10001', '-v', `${root}:/repo:ro`, '-v', `${local}:/proof:ro`, '-v', `${volume}:/socket`, '--entrypoint', 'node', image, '/repo/connectors/database/tests/object-storage-gate.ts');
    for (let n = 0; ; n++) {
      try { docker('exec', gateName, 'node', '-e', 'require("fs").accessSync("/socket/ready")'); break; }
      catch { if (n >= 30) throw new Error('gateway didn\'t start'); await new Promise(resolve => setTimeout(resolve, 200)); }
    }
    const adapter = JSON.parse(readFileSync(join(root, 'adapters/engines/database-python/adapter.json'), 'utf8'));
    const profile = profileFromAdapter(adapter, root);
    profile.databaseSocket = `${mount}/database-egress.sock`;
    proxy = createDockerProxy({ upstream: { socketPath: process.platform === 'win32' ? '//./pipe/dockerDesktopLinuxEngine' : '/var/run/docker.sock' }, profiles: [profile] });
    const sandbox = dockerSandbox(createDockerClient(await proxy.listen({ host: '127.0.0.1', port: 0 })));
    const execute = async (extra: Record<string, unknown> = {}, foreign = false, password = credentials.secretAccessKey) => {
      const attempt = randomUUID(), token = signDatabaseCapability(key, { v: 1, kind: 'object-storage', tenantId: foreign ? 'foreign' : 'proof-tenant', workspaceId: 'proof-workspace', connectionId: 'proof-connection', runId: 'proof-run', attemptId: attempt, fencingToken: 1, host, port: 9000, tls: false, expiresAt: Date.now() + 60000, nonce: randomUUID() });
      return sandbox({ profile, attempt, worker: 'dat286-s3', memoryBytes: 268435456, timeoutMs: 60000, cpuSeconds: 30, outputBytes: 1048576, job: { source: objectStorageFunctionSource, entrypoint: 'main', parameters: { config: { type: 'string', value: JSON.stringify({ operation: 'fetch', connectHost: host, port: 9000, tls: false, region: 'us-east-1', bucket, accessKeyId: credentials.accessKeyId, secretId: 'source', pathStyle: true, maxBytes: 524288, key: 'physical/source.csv', ...extra }) } }, secrets: { source: password, __database_egress: token } } });
    };
    const full = await execute();
    assert.equal(full.outcome, 'ok');
    const report = full.value as any;
    assert.equal(report.outcome, 'ok');
    assert.equal(report.fetched.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(Buffer.from(report.content, 'base64'), bytes);
    for (const denied of [await execute({}, true), await execute({ connectHost: '169.254.169.254' })]) {
      assert.ok(denied.outcome !== 'ok' || (denied.value as any).outcome !== 'ok');
      assert.ok(!JSON.stringify(denied).includes(credentials.secretAccessKey));
    }
    const bad = await execute({}, false, randomBytes(24).toString('hex'));
    assert.equal((bad.value as any)?.outcome, 'access_denied');
    assert.equal(proxy.stats.denied, 0);
  } finally {
    await proxy?.close();
    try { docker('rm', '-f', gateName); } catch { /* not started */ }
    try { docker('volume', 'rm', volume); } catch { /* not created */ }
  }
});
