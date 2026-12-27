// Runtimes versioned with Docker's real (DAT-110): each race is a real attempt by the restricted proxy and `dockerSandbox` of production.
//   - python-3.12-data: numberpy, pandas and lock pyramid (exact versions), read-only libraries, common user, and the refused network;
//   - duckdb-data: UDF Python line by line and batch (PARAMETER STYLE PANDAS) within the query, with the right result and valid memory limit;
//   - node-22: JavaScript function published, network refused, heap exhausted = memory, loop = CPU, large result = output, error = function error;
//   - python-3.12 (the runtime of before): the old definition equal wheel, and numpy does NOT exist in it.
// You need the installed libraries (DATACUBE_PYTHON_DATA_LIBS, DATACUBE_DUCKDB_LIBS) and the images per digest. Wheel on the disposable machine or with DATACUBE_DOCKER_TESTS=runtimes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dockerSandbox } from '../../src/sandbox.ts';
import type { SandboxArgs, SandboxResult } from '../../src/sandbox.ts';
import { createDockerClient } from '../../src/docker-client.ts';
import { createDockerProxy } from '../../src/docker-proxy.ts';
import { libsDirsFromEnv, loadProfiles } from '../../src/profiles.ts';
import type { RuntimeProfile } from '../../src/profiles.ts';
import { docker, heavy, leftoverContainers, repoRoot } from './world.ts';

const enabled = heavy || process.env.DATACUBE_DOCKER_TESTS === 'runtimes';
const skip = enabled ? false : 'defina DATACUBE_DOCKER_TESTS=runtimes (com as bibliotecas instaladas) ou rode na máquina descartável';
const MiB = 1024 ** 2;
const label = `rt-${randomBytes(4).toString('hex')}`;
let counter = 0;

async function world() {
  const skipped: string[] = [];
  const profiles = loadProfiles(repoRoot, { libsDirs: libsDirsFromEnv(process.env), onSkip: engine => skipped.push(engine) });
  for (const engine of ['python-sandbox', 'python-data', 'duckdb-data', 'node-22']) assert.ok(profiles.some(p => p.engineId === engine), `${engine} engine off the list (libraries?): ${skipped.join(',')}`);
  const proxy = createDockerProxy({ upstream: { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? '/var/run/docker.sock' }, profiles });
  const endpoint = await proxy.listen({ socketPath: join(mkdtempSync(join(tmpdir(), 'dc-proxy-')), 'docker.sock') });
  const client = createDockerClient(endpoint);
  await client.ping();
  const sandbox = dockerSandbox(client);
  const run = (engine: string, job: Partial<SandboxArgs['job']> & { source: string }, limits: Partial<Pick<SandboxArgs, 'memoryBytes' | 'cpuSeconds' | 'outputBytes' | 'timeoutMs'>> = {}): Promise<SandboxResult> => {
    const profile = profiles.find(p => p.engineId === engine) as RuntimeProfile;
    counter += 1;
    return sandbox({ profile, attempt: `${label}-${counter}`, worker: label, memoryBytes: limits.memoryBytes ?? 256 * MiB, timeoutMs: limits.timeoutMs ?? 60_000, cpuSeconds: limits.cpuSeconds ?? 20, outputBytes: limits.outputBytes ?? 65_536,
      job: { entrypoint: 'main', parameters: {}, secrets: {}, ...job } });
  };
  return { profiles, run, async stop() { const left = leftoverContainers(label); if (left.length) docker('rm', '-f', ...left); await proxy.close(); } };
}

const network = `
import socket
def main(parameters, secrets):
    try:
        socket.create_connection(('1.1.1.1', 53), timeout=3)
        return 'conectou'
    except OSError as error:
        return 'recusada'
`;

test('python-3.12-data: numberpy, pandas and lock pyramid, read-only, net-free; the old python-3.12 goes on equal and no numpy', { skip, timeout: 600_000 }, async () => {
  const w = await world();
  try {
    const versions = await w.run('python-data', { source: `
import numpy, pandas, pyarrow, os
def main(parameters, secrets):
    total = int(numpy.arange(parameters['n']).sum())
    frame = pandas.DataFrame({'v': [1, 2, 3]})
    table = pyarrow.Table.from_pandas(frame)
    try:
        open('/opt/datacube-libs/x', 'w')
        writable = True
    except OSError:
        writable = False
    return {'numpy': numpy.__version__, 'pandas': pandas.__version__, 'pyarrow': pyarrow.__version__, 'total': total, 'rows': table.num_rows, 'uid': os.getuid(), 'libsWritable': writable}
`, parameters: { n: { type: 'integer', value: '1000' } } });
    assert.equal(versions.outcome, 'ok', JSON.stringify(versions));
    assert.deepEqual(versions.value, { numpy: '2.5.3', pandas: '3.0.6', pyarrow: '25.0.1', total: 499500, rows: 3, uid: 10001, libsWritable: false });
    const blocked = await w.run('python-data', { source: network });
    assert.deepEqual([blocked.outcome, blocked.value], ['ok', 'recusada']);
    // Budget memory: numpy allocating above the container limit knocks down only the attempt, with the memory code.
    const oom = await w.run('python-data', { source: 'import numpy\ndef main(parameters, secrets):\n    a = numpy.ones((64, 1024, 1024))\n    return float(a.sum())\n' }, { memoryBytes: 192 * MiB });
    assert.equal(oom.outcome, 'oom', JSON.stringify(oom));
    // The runtime of before (sets without recorded runtime): same stdlib function, same result; numpy does not exist in it.
    const old = await w.run('python-sandbox', { source: 'import json\ndef main(parameters, secrets):\n    return json.loads("[1, 2, 3]")\n' });
    assert.deepEqual([old.outcome, old.value], ['ok', [1, 2, 3]]);
    const noNumpy = await w.run('python-sandbox', { source: 'def main(parameters, secrets):\n    try:\n        import numpy\n        return "tem"\n    except ImportError:\n        return "não tem"\n' });
    assert.deepEqual([noNumpy.outcome, noNumpy.value], ['ok', 'não tem']);
    assert.deepEqual([(await w.run('python-sandbox', { source: network })).value], ['recusada']);
  } finally { await w.stop(); }
});

test('duckdb-data: UDF Python line to line and batch (pandas) within query; budget memory valley', { skip, timeout: 600_000 }, async () => {
  const w = await world();
  const udfs = [
    { name: 'dc_udf_1', argNames: ['x'], params: ['BIGINT'], returns: 'BIGINT', source: 'return x * 2' },
    { name: 'dc_udf_2', argNames: ['x', 'y'], params: ['BIGINT', 'BIGINT'], returns: 'DOUBLE', style: 'pandas', handler: 'ratio',
      source: 'import numpy\nfrom typing import Iterator, Tuple\nimport pandas as pd\ndef ratio(batches: Iterator[Tuple[pd.Series, pd.Series]]) -> Iterator[pd.Series]:\n    for x, y in batches:\n        yield (x / y).astype("float64")\n' },
  ];
  try {
    const result = await w.run('duckdb-data', { source: 'SELECT i, dc_udf_1(i) AS dobro, dc_udf_2(i, 4) AS razao FROM range(1, 5) t(i) ORDER BY i', udfs, entrypoint: 'query' });
    assert.equal(result.outcome, 'ok', JSON.stringify(result));
    assert.deepEqual((result.value as any).rows, [['1', '2', '0.25'], ['2', '4', '0.5'], ['3', '6', '0.75'], ['4', '8', '1.0']]);
    // Large batch: 200 thousand lines by vectorized handler.
    const big = await w.run('duckdb-data', { source: 'SELECT sum(dc_udf_2(i, 2)) AS total FROM range(200000) t(i)', udfs, entrypoint: 'query' });
    assert.equal(big.outcome, 'ok', JSON.stringify(big));
    assert.deepEqual((big.value as any).rows, [['9999950000.0']]);
    const hungry = [{ name: 'dc_udf_1', argNames: ['x'], params: ['BIGINT'], returns: 'BIGINT', source: 'import numpy\nreturn int(numpy.ones((80, 1024, 1024)).sum()) + x' }];
    const oom = await w.run('duckdb-data', { source: 'SELECT dc_udf_1(1) AS v', udfs: hungry, entrypoint: 'query' }, { memoryBytes: 256 * MiB });
    assert.ok(['oom', 'user_error'].includes(oom.outcome), JSON.stringify(oom));
    assert.notEqual(oom.outcome, 'ok');
  } finally { await w.stop(); }
});

test('node-22: published function wheel; refused network; exhausted heap = memory; loop = CPU; large result = output; error = function error', { skip, timeout: 600_000 }, async () => {
  const w = await world();
  try {
    const ok = await w.run('node-22', { source: 'export async function main(p) { return { soma: p.a + p.b, texto: p.t.toUpperCase(), grande: p.g } }', parameters: { a: { type: 'integer', value: '2' }, b: { type: 'double', value: '0.5' }, t: { type: 'string', value: 'oi' }, g: { type: 'integer', value: '9007199254740993' } } });
    assert.deepEqual([ok.outcome, ok.value], ['ok', { soma: 2.5, texto: 'OI', grande: '9007199254740993' }]);
    const net = await w.run('node-22', { source: "import net from 'node:net'; export function main() { return new Promise(resolve => { const s = net.connect(53, '1.1.1.1'); s.setTimeout(3000, () => { s.destroy(); resolve('timeout'); }); s.on('connect', () => { s.destroy(); resolve('conectou'); }); s.on('error', e => resolve('recusada:' + e.code)); }); }" });
    assert.equal(net.outcome, 'ok');
    assert.match(String(net.value), /^recusada:/);
    const heap = await w.run('node-22', { source: 'export function main() { const a = []; for (;;) a.push(new Array(1e6).fill(1.5)); }' }, { memoryBytes: 192 * MiB });
    assert.equal(heap.outcome, 'oom', JSON.stringify(heap));
    const loop = await w.run('node-22', { source: 'export function main() { for (;;) {} }' }, { cpuSeconds: 2 });
    assert.equal(loop.outcome, 'cpu', JSON.stringify(loop));
    const large = await w.run('node-22', { source: "export function main() { return 'x'.repeat(200000) }" }, { outputBytes: 1024 });
    assert.equal(large.outcome, 'output_limit', JSON.stringify(large));
    const thrown = await w.run('node-22', { source: "export function main() { throw new Error('falhou') }" });
    assert.equal(thrown.outcome, 'user_error');
    const evalBlocked = await w.run('node-22', { source: "export function main() { return eval('1+1') }" });
    assert.equal(evalBlocked.outcome, 'user_error', 'code generation from offline text');
  } finally { await w.stop(); }
});
