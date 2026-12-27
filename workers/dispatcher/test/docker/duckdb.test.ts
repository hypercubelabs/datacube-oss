// actual Docker (DAT-39, SEC-02) engine dumpdb tests: the lock wheel mounted read only in a profile container, without network, and hostile SQL inside. Each query runs
// as a real attempt, by restricted proxy and production `dockerSandbox`. Only in runner (execucao.yml), after installing libraries (install_libs.py, hash checked).
//   - the actual container has the profile restrictions (docker inspect): network none, read-only rootfs, no capabilities, memory, two read-only assemblies;
//   - ATTACH, INSTALL, LOAD, COPY TO, EXPORT, SET, PRAGMA, file and URL reading, multiple instructions: refused (request error), without delay network;
//   - Memory burst (by DuckDB and kernel limit), CPU, lines and bytes of the result only takes down the attempt; API continues responding;
//   - Nothing left on the host and the proxy only saw calls from the closed list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import { queryProfileOf } from '../../../../platform/runs/src/index.ts';
import { dockerSandbox } from '../../src/sandbox.ts';
import type { SandboxArgs, SandboxResult } from '../../src/sandbox.ts';
import { A, buildHeavyWorld, docker, leftoverContainers, skipHeavy, until, wait } from './world.ts';
import type { HeavyWorld } from './world.ts';

const MiB = 1024 ** 2;
const cell = (type: string, value: unknown) => ({ type, value });
const orders = {
  schema: { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string', nullable: false }, { name: 'valor', type: 'integer', nullable: false }] },
  rows: [['sul', 10], ['norte', 5], ['sul', 7], ['leste', 1], ['norte', 2]].map(([regiao, valor]) => [cell('string', regiao), cell('integer', String(valor))]),
};
const grouped = 'SELECT regiao, count(*) AS n, sum(valor) AS total FROM "vendas" GROUP BY regiao ORDER BY regiao';

let counter = 0;
async function query(world: HeavyWorld, sql: string, options: Partial<Pick<SandboxArgs, 'memoryBytes' | 'timeoutMs' | 'cpuSeconds' | 'outputBytes' | 'maxResultRows'>> & { inputs?: Record<string, unknown>; parameters?: Record<string, unknown> } = {}): Promise<SandboxResult> {
  const profile = world.profiles.find(candidate => candidate.engineId === 'duckdb');
  assert.ok(profile, 'the duckdb profile needs to be present: the lock libraries were installed and treeDigest checks out?');
  counter += 1;
  return dockerSandbox(world.client)({
    profile, attempt: `${world.label}-q${counter}`, worker: world.label, memoryBytes: options.memoryBytes ?? 256 * MiB, timeoutMs: options.timeoutMs ?? 60_000, cpuSeconds: options.cpuSeconds ?? 20,
    outputBytes: options.outputBytes ?? 262_144, ...(options.maxResultRows !== undefined ? { maxResultRows: options.maxResultRows } : {}),
    job: { source: sql, entrypoint: 'query', parameters: options.parameters ?? {}, secrets: {}, inputs: (options.inputs ?? { vendas: orders }) as never },
  });
}

test('the duckdb engine in the actual container: typed and deterministic result, profile restrictions (docker inspect) and hostile refused', { skip: skipHeavy, timeout: 600_000 }, async () => {
  const world = await buildHeavyWorld();
  try {
    // 1. Real consultation: the result is typed out and the same query gives the same digest.
    const first = await query(world, grouped);
    assert.equal(first.outcome, 'ok', JSON.stringify(first));
    const value = first.value as { columns: Array<{ name: string; type: string }>; rows: unknown[][] };
    assert.deepEqual(value.columns.map(column => [column.name, column.type]), [['regiao', 'string'], ['n', 'integer'], ['total', 'integer']]);
    assert.deepEqual(value.rows, [['leste', '1', '1'], ['norte', '2', '7'], ['sul', '2', '17']]);
    const second = await query(world, grouped);
    assert.equal(second.resultDigest, first.resultDigest);
    assert.equal(first.resultDigest, digest(first.value));
    // Query profile (SQL-24): the worker measures each operator; the profile comes out of the result (the digest above is only of the result) and follows the QueryProfile contract.
    const measured = queryProfileOf(first.profile, 'run-docker', new Date());
    assert.ok(measured, JSON.stringify(first.profile));
    assert.equal(measured.rowsReturned, 3);
    assert.ok(measured.operators.some(operator => operator.name === 'SEQ_SCAN' && operator.rowsScanned === 5), JSON.stringify(measured.operators));

    // 2. real container docker inspect: profile restrictions and two read-only assemblies (worker and libraries).
    const slow = query(world, 'SELECT count(*) AS n FROM range(1000000000000)', { timeoutMs: 8000 });
    const attempt = `${world.label}-q${counter}`;
    await until(() => docker('ps', '-q', '--filter', `name=dc-${attempt}`) || undefined);
    const info = JSON.parse(docker('inspect', `dc-${attempt}`))[0];
    const host = info.HostConfig;
    assert.deepEqual([host.NetworkMode, host.ReadonlyRootfs, host.CapDrop, host.Privileged, host.PidsLimit, host.Init], ['none', true, ['ALL'], false, 32, true]);
    assert.deepEqual([host.Memory, host.MemorySwap], [256 * MiB, 256 * MiB]);
    assert.equal(info.Config.User, '10001:10001');
    assert.deepEqual(info.Config.Cmd, ['python', '-I', '-B', '/opt/datacube-worker/duckdb_worker.py']);
    assert.deepEqual(
      info.Mounts.filter((mount: { Type: string }) => mount.Type === 'bind').map((mount: { Destination: string; RW: boolean }) => [mount.Destination, mount.RW]).sort(),
      [['/opt/datacube-libs', false], ['/opt/datacube-worker', false]],
    );
    assert.match(JSON.stringify(host.Tmpfs), /noexec/);
    assert.ok(!JSON.stringify(info).includes('docker.sock'));
    assert.equal((await slow).outcome, 'timeout');

    // 3. Hostile battery: everything rejected as error of query (code 10), worthless, and those pointing to the network do not wait for it.
    const hostile = [
      "ATTACH '/tmp/x.db' AS x", 'INSTALL httpfs', 'LOAD httpfs', "COPY (SELECT 1) TO '/tmp/saida.csv'", "EXPORT DATABASE '/tmp/exp'", 'SET enable_external_access = true', 'PRAGMA database_list',
      'CREATE TABLE t AS SELECT 1', 'SELECT 1; SELECT 2', "SELECT * FROM read_csv('/etc/passwd')", "SELECT * FROM read_text('/proc/self/environ')", "SELECT * FROM glob('/*')",
      "SELECT * FROM '/etc/hostname'", "SELECT * FROM read_blob('/opt/datacube-libs/_duckdb.cpython-312-x86_64-linux-gnu.so')", "SELECT * FROM query('ATTACH ''/tmp/q.db''')",
      "SELECT * FROM read_csv('http://1.1.1.1/a.csv')", "SELECT * FROM read_parquet('s3://bucket/x.parquet')", "SELECT * FROM read_csv('https://169.254.169.254/latest/meta-data/')",
    ];
    for (const sql of hostile) {
      const started = Date.now();
      const result = await query(world, sql);
      assert.equal(result.outcome, 'user_error', sql);
      assert.equal(result.exitCode, 10, sql);
      assert.equal(result.value, undefined, sql);
      assert.ok(Date.now() - started < 30_000, `${sql}: cannot wait for the network`);
    }

    // 4. Reasonable load: 20 thousand lines (job ~7 MB) in 256 MiB.
    const rows = Array.from({ length: 20_000 }, (_, i) => [cell('string', i % 3 ? 'sul' : 'norte'), cell('integer', String(i))]);
    const big = await query(world, grouped, { inputs: { vendas: { schema: orders.schema, rows } }, timeoutMs: 120_000 });
    assert.equal(big.outcome, 'ok', JSON.stringify(big.outcome));
    assert.deepEqual((big.value as { rows: unknown[][] }).rows.map(row => row[0]), ['norte', 'sul']);

    assert.deepEqual(leftoverContainers(world.label), []);
    assert.equal(world.proxy.stats.denied, 0);
    assert.deepEqual(world.unexpected, []);
  } finally {
    await world.stop();
  }
});

test('motor limits duckdb: memory (DuckDB and kernel limit), CPU, lines and bytes of the result only drop the attempt, and API continues responding', { skip: skipHeavy, timeout: 600_000 }, async () => {
  const world = await buildHeavyWorld();
  const statuses: number[] = [];
  const latencies: number[] = [];
  let probing = true;
  const token = await world.user('ana', A);
  const probe = (async () => {
    while (probing) {
      const started = Date.now();
      const reply = await world.req('GET', '/v1/engines/python-sandbox/capabilities', token);
      latencies.push(Date.now() - started);
      statuses.push(reply.status);
      await wait(100);
    }
  })();
  try {
    // Memory: by the limit of DuckDB itself (string_agg grows in blocks it counts) and by the kernel (repeat allocates at once, out of DuckDB account).
    const duckdbLimit = await query(world, "SELECT string_agg(range::VARCHAR, ',') AS s FROM range(30000000)");
    const kernel = await query(world, "SELECT repeat('x', 400000000) AS s");
    for (const [name, result] of [['limite do DuckDB', duckdbLimit], ['kernel', kernel]] as const) {
      assert.equal(result.outcome, 'oom', name);
      assert.equal(result.value, undefined, name);
    }
    // CPU: The loop is killed by the CPU limit (RLIMIT_CPU), without waiting for the wall clock.
    const cpuStarted = Date.now();
    const cpu = await query(world, 'SELECT count(*) AS n FROM range(100000000000) a', { cpuSeconds: 2, timeoutMs: 60_000 });
    assert.equal(cpu.outcome, 'cpu');
    assert.ok(Date.now() - cpuStarted < 40_000, 'CPU limit, not wall limit, closed the attempt');
    // Too big result: lines above the limit and bytes above the budget.
    assert.equal((await query(world, 'SELECT range AS n FROM range(2000000)', { maxResultRows: 1000 })).outcome, 'output_limit');
    assert.equal((await query(world, "SELECT repeat('x', 1000) AS t FROM range(5000)", { outputBytes: 65_536 })).outcome, 'output_limit');
    // After all this the sandbox continues serving: a normal consultation wheel, and nothing left in the host.
    const after = await query(world, grouped);
    assert.equal(after.outcome, 'ok');
    probing = false;
    await probe;
    assert.ok(statuses.length >= 5, `probe rotated ${statuses.length} times`);
    assert.ok(statuses.every(status => status === 200), `probe status: ${[...new Set(statuses)].join(',')}`);
    latencies.sort((a, b) => a - b);
    assert.ok(latencies[Math.floor(latencies.length * 0.95)]! < 1500, `API p95 during battery: ${latencies[Math.floor(latencies.length * 0.95)]} ms`);
    assert.deepEqual(leftoverContainers(world.label), []);
    assert.equal(world.proxy.stats.denied, 0);
    assert.deepEqual(world.unexpected, []);
  } finally {
    probing = false;
    await probe.catch(() => undefined);
    await world.stop();
  }
});
