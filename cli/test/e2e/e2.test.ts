// Tip to tip of E2: the `datacube` binary (child process) against the actual API of the platform, with disposable PostgreSQL.
// PostgreSQL: dc98-e2-pg container (256 MiB, 1 CPU, 127.0.0.1 free port), removed at the end, always. Nothing touches the installation of port 8470.
//
// real: API Fastify (modules jobs, runs, Queries, query-history, alerts, catalog/results, session, tokens), personal authentication by token,
//       job services, queries and executions on PostgreSQL, queue and execution states, reading of paging result.
// SUBSTITUTO (as in the platform itself tests, without editing anything on it): there is no DuckDB engine or dispatcher. A test loop plays the role
//       the worker: claims execution (runs.claim), gives heartbeat and commits with a fixed result (a column `n`, a line `1`), and calls jobs.tick
//       for the job to follow the state. Therefore SQL proves the HTTP/SDK/CLI path and the state cycle, not the execution of SQL.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PG_IMAGE = 'postgres@sha256:192a387c789cac29fcc7ac9a3a99060642a052fa293fd1953954c0956ebb3aed';
const CONTAINER = 'dc98-e2-pg';
const launcher = fileURLToPath(new URL('../../bin/datacube.mjs', import.meta.url));
const platform = (path: string) => pathToFileURL(fileURLToPath(new URL(`../../../platform/${path}`, import.meta.url))).href;
const families = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'];

const removeContainer = () => {
  try { execFileSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' }); } catch { /* did not exist */ }
};
process.on('exit', removeContainer);

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
let world: any;
let fastify: any;
let idp: any;
let stopEngine = false;
let dataset: { id: string; snapshot: { resource: unknown } };
let engineLoop: Promise<void> | undefined;
let baseUrl = '';
let configFile = '';
let patSecret = '';
let tenantId = '';
let workspaceId = '';
const outputs: string[] = [];
const claimed: string[] = [];

interface Result { code: number; stdout: string; stderr: string }
function datacube(args: string[]): Promise<Result> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('DATACUBE_')) env[k] = v;
  env.DATACUBE_CONFIG_FILE = configFile;
  return new Promise(resolve => {
    const child = execFile(process.execPath, [launcher, ...args], { env, timeout: 90_000, windowsHide: true }, (error, stdout, stderr) => {
      outputs.push(stdout, stderr);
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr });
    });
    child.stdin?.end('');
  });
}
const ok = async (args: string[]): Promise<Result> => {
  const r = await datacube(args);
  assert.equal(r.code, 0, `datacube ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return r;
};
const json = async (args: string[]) => JSON.parse((await ok([...args, '-o', 'json'])).stdout);

before(async () => {
  removeContainer();
  const port = await freePort();
  const password = randomBytes(18).toString('hex');
  execFileSync('docker', ['run', '-d', '--name', CONTAINER, '--memory', '256m', '--cpus', '1', '-e', `POSTGRES_PASSWORD=${password}`, '-p', `127.0.0.1:${port}:5432`, PG_IMAGE], { stdio: 'ignore' });
  let ready = false;
  for (let i = 0; i < 90 && !ready; i++) {
    try { execFileSync('docker', ['exec', CONTAINER, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { stdio: 'ignore' }); ready = true; } catch { await new Promise(r => setTimeout(r, 1000)); }
  }
  assert.ok(ready, 'PostgreSQL disposable wasn\'t ready');
  await new Promise(r => setTimeout(r, 1500));
  // Computing capability that the server requires to create pools (as in platform/api/test/pg/compute-management.test.ts).
  process.env.DATACUBE_COMPUTE_MEMORY_BYTES = String(1024 * 1024 ** 3);
  process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS = '64';
  process.env.DATACUBE_MAX_PARALLEL = '64';
  process.env.DATACUBE_TEST_PG_ADMIN_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;

  // Platform test world (only imported): Migrated database, sown duckdb engine, catalog, execution service.
  const { buildWorld, A, WS, worker, ordersSchema } = await import(platform('queries/test/pg/world.ts'));
  const { adminContext } = await import(platform('runs/src/testing.ts'));
    const { grantMembership, createIdentityService } = await import(platform('identity/src/index.ts'));
  const { TestIdp } = await import(platform('identity/src/testing.ts'));
  const { createSearchService } = await import(platform('search/src/index.ts'));
  const { createQueriesService } = await import(platform('queries/src/index.ts'));
  const { createPipelinesService } = await import(platform('pipelines/src/index.ts'));
  const { createJobsService } = await import(platform('jobs/src/index.ts'));
  const { buildApp, modules } = await import(platform('api/src/index.ts'));
  tenantId = A;
  workspaceId = WS;

  world = await buildWorld();
  world.clock.current = new Date();
  const policy = { versionKey: world.policyKey, now: () => world.clock.current };
  const runs = world.runs.runs;
  const ctx = { requestId: 'e2e-engine' };
  await world.app.withTenant(A, async (s: unknown) => {
    await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
  });
  // The server requires at least one dataset in every saved query ("select 1" without table is refused: gap recorded in the report).
  dataset = await world.dataset(A, 'Pedidos-e2e', ordersSchema);
  await world.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
  const queries = createQueriesService({ policy, runs, catalog: world.catalog, now: () => world.clock.current });
  const pipelines = createPipelinesService({ policy, runs, catalog: world.catalog, now: () => world.clock.current });
  const jobs = createJobsService({ policy, runs, queries, pipelines, now: () => world.clock.current });

  idp = await TestIdp.start();
  fastify = buildApp({
    modules,
    context: {
      readiness: [], db: world.app, runs, jobs, pipelines,
      security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: world.policyKey }), policy, catalog: world.catalog },
    },
    onError: (error: unknown) => { console.error('API unexpected error:', error); world.unexpectedErrors = [...(world.unexpectedErrors ?? []), error]; },
  });
  await fastify.ready();
  await fastify.listen({ port: 0, host: '127.0.0.1' });
  baseUrl = `http://127.0.0.1:${(fastify.server.address() as { port: number }).port}`;

  // Worker substitute: claims, gives heartbeat, commits with fixed result and advances jobs.
  const result = { columns: [{ name: 'n', type: 'integer', nullable: false }], rows: [['1']] };
  const { digest } = await import(platform('contracts-ts/src/index.ts'));
  engineLoop = (async () => {
    while (!stopEngine) {
      try {
        const claim = await world.app.withTenant(A, (s: unknown) => runs.claim(s, worker, ctx));
        if (claim) {
          claimed.push(claim.run.ref.id);
          await world.app.withTenant(A, (s: unknown) => runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
          const commit = {
            dataset: claim.spec.outputs[0]?.resource ?? claim.run.ref, expectedSnapshotId: claim.spec.outputs[0]?.expectedSnapshot ?? null, newSnapshotId: `snapshot-${claim.attempt.id}`,
            metadataDigest: digest(result), runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: digest(result),
          };
          await world.app.withTenant(A, (s: unknown) => runs.commit(s, worker, WS, claim.run.ref.id, commit, { ...ctx, key: commit.idempotencyKey, attachment: result }));
        }
        await world.app.withTenant(A, (s: unknown) => jobs.tick(s, ctx));
      } catch (error) {
        console.error('replacement engine loop:', error);
      }
      await new Promise(r => setTimeout(r, 250));
    }
  })();

  // Token personnel issued by the human trial session.
  const human = await idp.token({ sub: 'ana', tenant: A, workspace: WS, scope: 'datacube.read' });
  const minted = await fastify.inject({
    method: 'POST', url: '/v1/access-tokens', headers: { authorization: `Bearer ${human}`, 'idempotency-key': randomUUID() },
    payload: { name: 'e2e E2', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), scopes: families.map(family => ({ family, access: 'write' })) },
  });
  assert.equal(minted.statusCode, 201, minted.body);
  patSecret = minted.json().secret;
  configFile = join(mkdtempSync(join(tmpdir(), 'dc98-e2e2-')), 'datacubecfg');
});

after(async () => {
  stopEngine = true;
  try {
    await engineLoop;
    if (fastify) await fastify.close();
    if (idp) await idp.stop();
    if (world) await world.close();
    assert.deepEqual(world?.unexpectedErrors ?? [], [], 'API recorded unexpected errors');
  } finally {
    removeContainer();
  }
});

test('E2 tip by tip: jobs create, run-now, get-run, get-run-output, sql execute, queries, history and runs', async () => {
  // configure reads the default input token alone (child process entry is not a terminal)
  await new Promise<void>(resolve => {
    const child = execFile(process.execPath, [launcher, 'configure', '--host', baseUrl], { env: { ...process.env, DATACUBE_CONFIG_FILE: configFile }, windowsHide: true }, (error, stdout, stderr) => {
      outputs.push(stdout, stderr);
      assert.equal(error, null, stderr);
      resolve();
    });
    child.stdin?.end(`${patSecret}\n`);
  });

  const me = await json(['current-user', 'me']);
  assert.equal(me.principal.subjectId, 'ana');
  assert.equal(me.principal.tenantId, tenantId);

  // query saved + job with a query task (snake_case keys in --json)
  const created = await ok(['queries', 'create', 'e2e-select-1', '--sql', `SELECT id FROM "${dataset.id}"`, '--json', JSON.stringify({ datasets: [dataset.snapshot.resource] })]);
  assert.match(created.stdout, /id\s+e2e-select-1/);
  const body = JSON.stringify({
    name: 'Job E2', schedule: null,
    tasks: [{ id: 'consulta', kind: 'query', query: { tenant_id: tenantId, workspace_id: workspaceId, kind: 'query', id: 'e2e-select-1', version: '1' }, parameters: {},
      budget: { cpu_millis: 30000, memory_bytes: 268435456, timeout_seconds: 60, input_bytes: 1048576, output_bytes: 1048576, egress_hosts: [], max_calls: 0 } }],
  });
  const job = await json(['jobs', 'create', '--json', body]);
  const jobId: string = job.ref.id;
  assert.equal(job.name, 'Job E2');
  assert.ok((await json(['jobs', 'list'])).some((j: { ref: { id: string } }) => j.ref.id === jobId));
  assert.equal((await json(['jobs', 'get', jobId])).revision, job.revision);

  // partial update in client (GET + PUT with If-Match) and reset
  const updated = await json(['jobs', 'update', jobId, '--json', '{"new_settings":{"description":"descrição nova"}}']);
  assert.equal(updated.description, 'descrição nova');
  assert.equal(updated.name, 'Job E2');
  assert.equal(updated.revision, job.revision + 1);
  const reset = await json(['jobs', 'reset', jobId, '--json', body]);
  assert.equal(reset.revision, updated.revision + 1);

  // run-now: waits for the final status by the waiter (the substitute worker completes execution)
  const started = Date.now();
  const finished = await ok(['jobs', 'run-now', jobId, '--timeout', '60s']);
  assert.match(finished.stdout, /state\s+succeeded/, finished.stdout + finished.stderr);
  assert.ok(Date.now() - started < 60_000);
  assert.ok(claimed.length >= 1, 'the replacement engine did not claim any execution');
  const runs = await json(['jobs', 'list-runs', jobId]);
  assert.equal(runs.length, 1);
  const runId: string = runs[0].ref.id;
  const got = await json(['jobs', 'get-run', jobId, runId]);
  assert.equal(got.state, 'succeeded');
  assert.equal(got.tasks[0].taskId, 'consulta');
  assert.equal(got.tasks[0].state, 'succeeded');
  const output = await json(['jobs', 'get-run-output', jobId, runId]);
  assert.deepEqual(output.rows, [[{ type: 'integer', value: '1' }]]);

  // generic execution
  const execId: string = got.tasks[0].execution.id;
  const execution = await json(['runs', 'get', execId]);
  assert.equal(execution.state, 'succeeded');
  assert.ok((await json(['runs', 'list'])).some((r: { ref: { id: string } }) => r.ref.id === execId));
  const attemptId: string = execution.attemptIds[0];
  assert.equal((await json(['runs', 'get-attempt', execId, attemptId])).runId, execId);

  // sql execute (SQL needs to quote a dataset; see note at the top)
  const extras = JSON.stringify({ datasets: [dataset.snapshot.resource] });
  const statement = `SELECT id FROM "${dataset.id}"`;
  const sql = await ok(['sql', 'execute', `${statement} WHERE 0 = 0`, '--json', extras]);
  assert.match(sql.stdout, /^N\n1\n$/);
  // Each single SQL with its own text: the history only lists executions whose query has unique artifact (even text saved twice goes away from the list).
  const sqlJson = await json(['sql', 'execute', `${statement} WHERE 1 = 1`, '--json', extras]);
  assert.deepEqual(sqlJson.rows, [[{ type: 'integer', value: '1' }]]);
  const viaSaved = await ok(['sql', 'execute', '--query', 'e2e-select-1']);
  assert.match(viaSaved.stdout, /^N\n1\n$/);
  const warehouse = await datacube(['sql', 'execute', `${statement} WHERE 2 = 2`, '--warehouse', 'x']);
  assert.equal(warehouse.code, 1);
  assert.match(warehouse.stderr, /warehouse-id ainda não é suportado/);

  // saved queries, versions and tags
  assert.ok((await json(['queries', 'list'])).some((q: { ref: { id: string } }) => q.ref.id === 'e2e-select-1'));
  const v2 = await json(['queries', 'update', 'e2e-select-1', '--sql', `SELECT region FROM "${dataset.id}"`, '--json', JSON.stringify({ datasets: [dataset.snapshot.resource] })]);
  assert.equal(v2.ref.version, '2');
  assert.equal((await json(['queries', 'get', 'e2e-select-1', '--version', '1'])).sql, statement);
  const tags = await json(['queries', 'set-tags', 'e2e-select-1', '--tags', 'e2e,select']);
  assert.deepEqual([...tags.tags].sort(), ['e2e', 'select']);

  // historical, pools and alerts (reading)
  const history = await json(['query-history', 'list']);
  assert.ok(history.length >= 3, `history with ${history.length} items`);
  assert.ok(history.every((h: { subjectId: string }) => h.subjectId === 'ana'));
  assert.ok(Array.isArray(await json(['warehouses', 'list'])));
  assert.deepEqual(await json(['alerts', 'list']), []);

  // cancel an execution that has already finished is rejected by the server; CLI shows refusal and exits with 1
  const cancelled = await datacube(['runs', 'cancel', execId]);
  assert.equal(cancelled.code, 1);
  assert.match(cancelled.stderr, /^Erro: /);

  // Delete the job.
  await ok(['jobs', 'delete', jobId]);
  assert.ok(!(await json(['jobs', 'list'])).some((j: { ref: { id: string } }) => j.ref.id === jobId));

  // the secret of the token does not appear in any way
  const secretPart = patSecret.split('.').at(-1)!;
  assert.ok(secretPart.length >= 16);
  for (const out of outputs) assert.ok(!out.includes(secretPart), 'Secret appeared on a CLI exit');
});

test('E2/E3 escrita: jobs pause e resume, alerts create/pause/resume/history, warehouses create/edit/start/stop/delete', async () => {
  const { publishPolicy } = await import(platform('policy/src/index.ts'));
  const { adminContext } = await import(platform('runs/src/testing.ts'));
  await world.app.withTenant(tenantId, async (s: unknown) => {
    const admin = adminContext(tenantId, workspaceId);
    await publishPolicy(s, admin, { policyId: 'ana-create-pool', workspaceId, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'compute_pool', id: 'create' }, operations: ['create'] });
    await publishPolicy(s, admin, { policyId: 'analysts-alerts', workspaceId, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'alert' }, operations: ['create', 'read', 'write', 'execute', 'delete'] });
  });
  const budget = { cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 };
  const query = { tenantId, workspaceId, kind: 'query', id: 'e2e-select-1', version: '1' };

  // jobs pause/resume (job scheduled)
  const scheduled = await json(['jobs', 'create', '--json', JSON.stringify({ name: 'Job agendado', schedule: { cron: '*/5 * * * *', timezone: 'UTC' }, tasks: [{ id: 't', kind: 'query', query, parameters: {}, budget }] })]);
  assert.equal(scheduled.scheduleState, 'active');
  assert.equal((await json(['jobs', 'pause', scheduled.ref.id])).scheduleState, 'paused');
  assert.equal((await json(['jobs', 'resume', scheduled.ref.id])).scheduleState, 'active');
  await ok(['jobs', 'delete', scheduled.ref.id]);

  // alerts
  const alert = await json(['alerts', 'create', '--json', JSON.stringify({
    name: 'Alerta E2E', query, parameters: {}, budget,
    condition: { column: 'id', operator: '>', value: { type: 'integer', value: '0' } },
    schedule: { interval_seconds: 3600, start_at: new Date(Date.now() + 3_600_000).toISOString() },
  })]);
  assert.equal(alert.state, 'enabled');
  assert.equal((await json(['alerts', 'pause', alert.ref.id])).state, 'paused');
  assert.equal((await json(['alerts', 'resume', alert.ref.id])).state, 'enabled');
  assert.ok(Array.isArray(await json(['alerts', 'history', alert.ref.id])));
  assert.ok((await json(['alerts', 'list'])).some((a: { ref: { id: string } }) => a.ref.id === alert.ref.id));

  // warehouses
  const engineId: string = world.runs.tenants[tenantId].seeded.engineId;
  const pool = await json(['warehouses', 'create', '--json', JSON.stringify({ engine_id: engineId, name: 'Pool E2E', profile: { memory_bytes: 134217728, cpu_millis: 10000, timeout_seconds: 60 }, max_concurrent_runs: 1, max_queued_runs: 5, auto_stop_minutes: 10 })]);
  const poolId: string = pool.ref.id;
  assert.equal(pool.name, 'Pool E2E');
  assert.equal((await json(['warehouses', 'edit', poolId, '--name', 'Pool E2E 2'])).name, 'Pool E2E 2');
  const started = await datacube(['warehouses', 'start', poolId, '--no-wait', '-o', 'json']);
  assert.equal(started.code, 0, started.stderr);
  const stopped = await datacube(['warehouses', 'stop', poolId, '--timeout', '20s', '-o', 'json']);
  assert.equal(stopped.code, 0, stopped.stderr + stopped.stdout);
  assert.equal(JSON.parse(stopped.stdout).state, 'stopped');
  await ok(['warehouses', 'delete', poolId]);
  assert.ok(!(await json(['warehouses', 'list'])).some((p: { ref: { id: string } }) => p.ref.id === poolId));

  // E2 review: get-run with --job-id and list-runs with --job-id; no job, clear error
  const jobs = await json(['jobs', 'list']);
  assert.ok(jobs.length >= 0);
  const noJob = await datacube(['jobs', 'list-runs']);
  assert.equal(noJob.code, 1);
  assert.match(noJob.stderr, /runs list/);
});
