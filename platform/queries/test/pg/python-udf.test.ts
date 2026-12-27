// UDF Python in SQL Editor (DAT-110) from end to end: the function of the catalog recorded in runtime python-3.12-data, the query saves that flame, the admission to
// SQL engine of that runtime (duckdb-data), the production dispatcher expanding the call as who performs and the DuckDB worker with numpy and pandas in Docker.
// Line to line and batch (PARAMETER STYLE PANDAS), the result recorded in commit, EXECUTE required and the budget memory worth.
// You need images by digest and libraries (DATACUBE_PYTHON_DATA_LIBS): run with DATACUBE_DOCKER_TESTS=runtimes or on the disposable machine.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';
import type { LogicalSchema, QueryRequest, SnapshotRef } from '@datacube/contracts-ts';
import { Denied, createCatalogService, createFunctionsService, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createRunsService, createWorkScanner, executionIdentity, noPublication, registerArtifact } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { adminContext, seedCatalogEngine, testBudget } from '@datacube/runs/testing';
import { identityOf } from '@datacube/runs/pg-world';
import { createQueriesService, createQueryResultPublisher, expandFunctionCalls } from '../../src/index.ts';
import type { QueriesService } from '../../src/index.ts';
import { allowQueries } from '../../src/testing.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { libsDirsFromEnv, loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';

const enabled = (process.env.DATACUBE_MAQUINA_DESCARTAVEL === '1' && process.env.DATACUBE_DOCKER_TESTS === '1') || process.env.DATACUBE_DOCKER_TESTS === 'runtimes';
const A = 'tenant-a', WS = 'ws-1';
const ctx = { requestId: 'udf-test' };
const actor = { subjectId: 'svc-dispatcher', workerId: 'dc-dat110-udf' };
const MiB = 1024 ** 2;
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'amount', type: 'decimal', nullable: false, precision: 12, scale: 2 }] };
let db: TestDb, app: Database, catalog: CatalogService, runs: RunsService, queries: QueriesService;
let dataset: { id: string; snapshot: SnapshotRef };
const ana = () => identityOf(A, 'ana', { groups: ['analysts', 'users'] });
const bia = () => identityOf(A, 'bia', { groups: ['analysts', 'users'] });
const as = <T>(fn: Parameters<Database['withTenant']>[1] & ((s: any) => Promise<T>)) => app.withTenant(A, fn) as Promise<T>;

before(async () => {
  if (!enabled) return;
  db = await createTestDb(); app = db.openApp(4);
  const key = randomBytes(32), policy = { versionKey: key };
  catalog = createCatalogService({ cursorKey: key, policy, publisher: new FakeSnapshotPublisher() });
  runs = createRunsService({ policy, publisher: createQueryResultPublisher(noPublication, { catalog, policy }), config: { tenantMaxPendingRuns: 40, tenantMaxActiveRuns: 2 } });
  queries = createQueriesService({ runs, catalog, policy });
  await as(async s => {
    const admin = adminContext(A, WS);
    for (const subjectId of ['ana', 'bia']) await grantMembership(s, admin, { workspaceId: WS, subjectId, subjectKind: 'human', groups: ['analysts'] });
    await grantMembership(s, admin, { workspaceId: WS, subjectId: actor.subjectId, subjectKind: 'service', groups: [] });
    for (const engine of ['python-data', 'duckdb-data']) await seedCatalogEngine(s, admin, WS, engine);
    await publishPolicy(s, admin, { policyId: 'admins-datasets', workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'amount'] });
    await publishPolicy(s, admin, { policyId: 'writer-datasets', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'amount'] });
    await catalog.ensureDefaultNamespaces(s, WS, { principal: ana().principal, requestId: ctx.requestId });
    for (const [kind, id] of [['catalog', 'workspace'], ['schema', 'workspace.default']] as const) await publishPolicy(s, admin, { policyId: 'ana-' + kind, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind, id }, operations: ['read', kind === 'catalog' ? 'use_catalog' : 'use_schema', 'create_function'] });
    for (const [kind, id] of [['catalog', 'workspace'], ['schema', 'workspace.default']] as const) await publishPolicy(s, admin, { policyId: 'bia-' + kind, workspaceId: WS, subject: { kind: 'human', id: 'bia' }, resource: { kind, id }, operations: ['read', kind === 'catalog' ? 'use_catalog' : 'use_schema'] });
  });
  const asset = await as(async s => unwrap(await catalog.createAsset(s, identityOf(A, 'admin'), { parent: null, kind: 'dataset', name: 'Valores', classification: 'internal' }, 'k-dataset', ctx)));
  const receipt = await as(async s => unwrap(await catalog.commitSnapshot(s, identityOf(A, 'svc-writer', { kind: 'service' }), { commit: { dataset: asset.ref, expectedSnapshotId: null, newSnapshotId: 'snap-1', metadataDigest: `sha256:${'1'.repeat(64)}`, runId: 'seed', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'seed', validatedOutputDigest: `sha256:${'2'.repeat(64)}` }, schema, format: 'iceberg', physicalBinding: { ...asset.ref, kind: 'iceberg-binding' } }, ctx)));
  dataset = { id: asset.ref.id, snapshot: receipt.outputs[0]! };
  await as(s => allowQueries(s, adminContext(A, WS), WS, 'analysts', [{ id: dataset.id, columns: ['id', 'amount'] }]));
  const register = (s: Parameters<typeof registerArtifact>[0], input: { actor: Parameters<typeof registerArtifact>[1]['actor']; requestId: string; manifest: Parameters<typeof registerArtifact>[2]['manifest']; content: string }) => registerArtifact(s, { actor: input.actor, requestId: input.requestId }, { manifest: input.manifest, content: input.content });
  const fns = createFunctionsService({ policy, register });
  // Line by line (standard) and batch with pandas; the two on runtime python-3.12-data@1.
  await as(s => fns.save(s, ana(), 'workspace', 'default', 'dobro', { parameters: [{ name: 'x', type: 'double' }], returnType: 'double', language: 'python', runtime: 'python-3.12-data@1', body: 'import numpy\nreturn float(numpy.float64(x) * 2)' }, null, 'fn-dobro', ctx));
  await as(s => fns.save(s, ana(), 'workspace', 'default', 'escala', { parameters: [{ name: 'x', type: 'double' }], returnType: 'double', language: 'python', runtime: 'python-3.12-data@1', parameterStyle: 'pandas', handler: 'escala', body: 'import pandas as pd\nfrom typing import Iterator\ndef escala(lotes: Iterator[pd.Series]) -> Iterator[pd.Series]:\n    for x in lotes:\n        yield (x - x.min()) / 10\n' }, null, 'fn-escala', ctx));
  await as(s => fns.save(s, ana(), 'workspace', 'default', 'faminta', { parameters: [{ name: 'x', type: 'double' }], returnType: 'double', language: 'python', runtime: 'python-3.12-data@1', body: 'import numpy\nreturn float(numpy.ones((96, 1024, 1024)).sum()) + x' }, null, 'fn-faminta', ctx));
});
after(async () => { if (enabled) await db?.drop(); });

test('UDF Python by SQL Editor: catalog runtime, certain line-to-line result and batch, required EXECUTE and budget memory', { skip: enabled ? false : 'defina DATACUBE_DOCKER_TESTS=runtimes (com DATACUBE_PYTHON_DATA_LIBS) ou rode no runner', timeout: 600_000 }, async () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const profiles = loadProfiles(root, { libsDirs: libsDirsFromEnv(process.env) });
  assert.ok(profiles.some(p => p.engineId === 'duckdb-data'), 'duckdb-data engine not available (libraries?)');
  const proxy = createDockerProxy({ upstream: { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? '/var/run/docker.sock' }, profiles });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  const scanner = createWorkScanner({ connectionString: db.systemUrl });
  const events: unknown[] = [];
  const rows = Array.from({ length: 5 }, (_, n) => [{ type: 'integer' as const, value: String(n + 1) }, { type: 'decimal' as const, value: `${(n + 1) * 10}.00` }]);
  const dispatcher = createDispatcher({
    db: app, runs, scanner, secrets: null, profiles, sandbox: dockerSandbox(createDockerClient(endpoint)), actor, maxParallel: 1, log: event => events.push(event),
    inputs: { async read(scope, spec) { return spec.inputs.length ? { [dataset.id]: { schema, rows } } : {}; } },
    // The same transformSource of the production dispatcher (main.ts): expansion as who runs, UDF Python only in the right SQL runtime engine.
    transformSource: (scope, spec, source) => app.withTenant(scope.tenantId, async session => {
      const identity = await executionIdentity(session, spec.principal, { refreshPrincipal: true });
      if (identity === null) throw new Refusal(403, 'forbidden');
      const groups = await catalog.nestedGroups(session, identity.principal.workspaceId, identity.principal.groups);
      const environment = profiles.find(profile => profile.digest === spec.runtimeDigest && profile.dialect === 'duckdb')?.environment;
      return expandFunctionCalls(source, name => catalog.functionForCall(session, identity, name, ctx), { subject: identity.principal.subjectId, groups }, environment ? { pythonUdfs: true, pythonRuntime: environment } : {});
    }, { subject: actor.subjectId }),
  });
  const save = (queryId: string, sql: string, who = ana()) => as(s => queries.save(s, who, { queryId, sql, dialect: 'duckdb', parameters: null, datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: dataset.id, version: 'current' }] }, `save-${queryId}`, ctx));
  const run = async (queryId: string, key: string, who = ana(), memoryBytes = 512 * MiB) => {
    const saved = unwrap(await as(s => queries.get(s, who, queryId, null, ctx)));
    const request: QueryRequest = { query: saved.ref, parameters: {}, inputs: [dataset.snapshot], budget: { ...testBudget, cpuMillis: 20_000, timeoutSeconds: 60, memoryBytes, outputBytes: 65_536 } };
    return as(s => queries.run(s, who, request, key, ctx));
  };
  const drain = async () => { for (let n = 0; n < 4; n++) { await dispatcher.tick(); await dispatcher.idle(); } };
  const state = async (runId: string) => (await db.admin.query('SELECT state, engine_id, failure, receipt FROM fundacao.runs WHERE run_id = $1', [runId])).rows[0]!;
  try {
    unwrap(await save('q-udf', `SELECT id, workspace.default.dobro(amount) AS dobro, workspace.default.escala(amount) AS escala FROM "${dataset.id}" ORDER BY id`));
    const admitted = await run('q-udf', 'run-udf');
    assert.ok(admitted.ok, JSON.stringify(admitted));
    const runId = admitted.value.run.ref.id;
    assert.equal((await state(runId)).engine_id, 'duckdb-data', 'query with UDF Python runs on the SQL engine of runtime python-3.12-data');
    await drain();
    const done = await state(runId);
    assert.equal(done.state, 'succeeded', JSON.stringify({ done, events }));
    const result = unwrap(await as(s => catalog.readResult(s, ana(), runId, { limit: 10 }, ctx)));
    assert.deepEqual(result.rows.map((row: Array<{ value: unknown }> | unknown[]) => (row as Array<{ value: unknown } | unknown>).map(cell => typeof cell === 'object' && cell !== null && 'value' in cell ? (cell as { value: unknown }).value : cell)), [['1', '20.0', '0.0'], ['2', '40.0', '1.0'], ['3', '60.0', '2.0'], ['4', '80.0', '3.0'], ['5', '100.0', '4.0']]);
    // Without EXECUTE in function: the bia query is not allowed (ROUTINE_NOT_FOUND), without run.
    const denied = await save('q-udf-bia', `SELECT workspace.default.dobro(amount) AS d FROM "${dataset.id}"`, bia()).then(v => v instanceof Denied ? v.refusal : null, e => e instanceof Refusal ? e : Promise.reject(e));
    assert.ok(denied && denied.status === 404 && /ROUTINE_NOT_FOUND/.test(denied.extras?.message ?? ''), JSON.stringify(denied));
    // Budget memory: UDF that allocates 768 MiB in a 256 MiB container knocks down the query without result.
    unwrap(await save('q-faminta', `SELECT workspace.default.faminta(amount) AS v FROM "${dataset.id}" LIMIT 1`));
    const hungry = await run('q-faminta', 'run-faminta', ana(), 256 * MiB);
    assert.ok(hungry.ok, JSON.stringify(hungry));
    await drain();
    const failed = await state(hungry.value.run.ref.id);
    assert.equal(failed.state, 'failed', JSON.stringify({ failed, events }));
    assert.equal(failed.receipt, null);
    assert.ok(await as(s => catalog.readResult(s, ana(), hungry.value.run.ref.id, { limit: 1 }, ctx)).then(r => 'refusal' in (r as object)), 'no saved result');
  } finally { await dispatcher.idle(); await scanner.close(); await proxy.close(); }
});
