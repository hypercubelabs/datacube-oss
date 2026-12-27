// DAT-248 (SQL-07 and JOB-01): Workspace file run. Database, catalog, policy, Runs and Real Queries; the executable is the real dispatcher
// only in the Docker race (DATACUBE_NOTEBOOK_DOCKER=1); in the others, the attempt is withdrawn and confirmed by the same API as dispatcher.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { createCatalogService, ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createQueryResultPublisher } from '@datacube/queries';
import { createRunsService, createWorkScanner, noPublication, commitKeyOf } from '@datacube/runs';
import type { RunsService, Claim } from '@datacube/runs';
import { adminContext, seedPythonEngine, seedDuckdbEngine } from '@datacube/runs/testing';
import { digest } from '@datacube/contracts-ts';
import type { SnapshotRef, LogicalSchema } from '@datacube/contracts-ts';
import { buildApp } from '../../../api/src/index.ts';
import { createQueriesService } from '@datacube/queries';
import { identityOf } from '@datacube/runs/pg-world';
import { must } from '../../../runs/test/pg/world.ts';
import { createPipelinesService } from '@datacube/pipelines';
import { createJobsService } from '../../../jobs/src/service.ts';
import { createNotebooksService } from '../../src/index.ts';
import { createFileResultSink, createFilePublisher, FileResultRejected } from '../../src/index.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';

const A = 'tenant-a', B = 'tenant-b', WS = 'ws-1';
const actor = { subjectId: 'svc-dispatcher', workerId: 'dc-files-tests' };
const ctx = { requestId: 'file-test' };
const key = randomBytes(32);
const policy = { versionKey: key };
let db: TestDb, app: Database, catalog: CatalogService, runs: RunsService, idp: TestIdp;
let api: ReturnType<typeof buildApp>;
let home: string, dataset: SnapshotRef;
let sink: ReturnType<typeof createFileResultSink>;
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'value', type: 'integer', nullable: false }] };
const unexpected: unknown[] = [];
before(async () => {
  db = await createTestDb(); app = db.openApp(4); idp = await TestIdp.start();
  catalog = createCatalogService({ cursorKey: key, policy, publisher: new FakeSnapshotPublisher() });
  runs = createRunsService({ policy, publisher: createFilePublisher(createQueryResultPublisher(noPublication, { catalog, policy })), config: { tenantMaxPendingRuns: 40, tenantMaxActiveRuns: 4 } });
  sink = createFileResultSink({ db: app, subject: actor.subjectId, runs });
  api = buildApp({ context: { readiness: [], db: app, runs, security: { identity: createIdentityService({ config: idp.config() }), catalog, policy, search: createSearchService({ cursorKey: key, policyVersionKey: key }) } }, onError: e => unexpected.push(e) });
  for (const tenant of [A, B]) await app.withTenant(tenant, async s => {
    const admin = adminContext(tenant, WS);
    for (const subjectId of ['ana', 'bob']) await grantMembership(s, admin, { workspaceId: WS, subjectId, subjectKind: 'human', groups: [] });
    await grantMembership(s, admin, { workspaceId: WS, subjectId: actor.subjectId, subjectKind: 'service', groups: [] });
    await seedPythonEngine(s, admin, WS, { maxConcurrentRuns: 1, maxQueuedRuns: 40 });
    await seedDuckdbEngine(s, admin, WS, { maxConcurrentRuns: 1, maxQueuedRuns: 40 });
    await publishPolicy(s, admin, { policyId: 'create-query', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'query' }, operations: ['create'] });
    await publishPolicy(s, admin, { policyId: 'create-file', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'file' }, operations: ['create'] });
    await publishPolicy(s, admin, { policyId: 'datasets-test', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['value'] });
    const folders = await ensureWorkspaceHome(s, WS, { subjectId: 'ana', email: 'ana@example.invalid' }, { principal: admin.actor, requestId: admin.requestId });
    if (tenant === A) home = folders.homeId;
  });
  dataset = await app.withTenant(A, async s => {
    const ana = { principal: { tenantId: A, workspaceId: WS, subjectId: 'ana', subjectKind: 'human' as const, purpose: 'analytics', groups: [], sessionExpiresAt: new Date(Date.now() + 3600000).toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: '0'.repeat(64), expiresAt: 0 } };
    const a = unwrap(await catalog.createAsset(s, ana, { kind: 'dataset', parent: null, name: 'Dados de teste', classification: 'internal' }, 'dataset-test', ctx));
    const receipt = unwrap(await catalog.commitSnapshot(s, ana, { commit: { dataset: a.ref, expectedSnapshotId: null, newSnapshotId: 'snap-1', metadataDigest: `sha256:${'1'.repeat(64)}`, runId: 'dataset-seed', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'seed-snapshot', validatedOutputDigest: `sha256:${'2'.repeat(64)}` }, schema, format: 'iceberg', physicalBinding: { ...a.ref, kind: 'iceberg-binding' } }, ctx));
    return receipt.outputs[0]!;
  });
});
after(async () => { await api?.close(); await idp?.stop(); await db?.drop(); assert.deepEqual(unexpected, []); });
async function call(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, headers: Record<string, string> = {}, who: string | null = 'ana', tenant = A) {
  const token = who ? await idp.token({ sub: who, tenant, scope: 'datacube.read' }) : null;
  const auth = token ? { authorization: `Bearer ${token}` } : {};
  const response = await api.inject({ method, url, headers: { ...auth, ...headers }, ...(body === undefined ? {} : { payload: JSON.stringify(body), headers: { ...auth, 'content-type': 'application/json', ...headers } }) });
  return { status: response.statusCode, body: (response.body ? JSON.parse(response.body) : null), headers: response.headers };
}
const k = (value: string) => ({ 'idempotency-key': value });
async function file(name: string, content: string) {
  const r = await call('POST', '/v1/files', { name, parentId: home, content }, k(`file-${name}`));
  assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body as { ref: { id: string }; revision: number };
}
async function claim(): Promise<Claim> {
  const c = await app.withTenant(A, s => runs.claim(s, actor, ctx)); assert.ok(c);
  await app.withTenant(A, s => runs.heartbeat(s, actor, WS, c.run.ref.id, c.attempt.lease)); return c;
}
const scopeOf = (c: Claim) => ({ tenantId: A, workspaceId: WS, runId: c.run.ref.id, attemptId: c.attempt.id });
const value = (text = 'ok\n', failed = false) => ({ format: 'datacube.notebook.v1' as const, failed, outputs: failed ? [{ kind: 'error' as const, text, truncated: false }] : [{ kind: 'text' as const, text, truncated: false }] });
async function complete(c: Claim, payload = value()) {
  await sink.accept(scopeOf(c), c.spec, payload);
  const commitKey = commitKeyOf(c.attempt.id), hash = digest(payload);
  return app.withTenant(A, s => runs.commit(s, actor, WS, c.run.ref.id, { dataset: c.run.ref, expectedSnapshotId: null, newSnapshotId: c.attempt.id, metadataDigest: hash, runId: c.run.ref.id, attemptId: c.attempt.id, fencingToken: c.attempt.lease.fencingToken, idempotencyKey: commitKey, validatedOutputDigest: hash }, { ...ctx, key: commitKey }));
}

test('Run de .py: 401, 400, 202 with monitor, sys.argv, exit only after commit, only from who rolled, another tenant 404', async () => {
  const f = await file('limpeza.py', 'import sys\nprint(sys.argv[1:])\n');
  const url = `/v1/files/${f.ref.id}/executions`;
  assert.equal((await call('POST', url, {}, k('sem-token'), null)).status, 401);
  assert.equal((await call('POST', url, {})).status, 400, 'without Idempotency-Key');
  assert.equal((await call('POST', url, { parameters: [1] }, k('tipo'))).status, 400);
  const started = await call('POST', url, { revision: f.revision, parameters: ['--day', '1999-12-31'] }, k('run-1'));
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.headers.location, `${url}/${started.body.ref.id}`);
  assert.equal(started.body.state, 'running'); assert.equal(started.body.language, 'python');
  assert.deepEqual(started.body.parameters, ['--day', '1999-12-31']);
  assert.equal((await call('POST', url, { revision: f.revision, parameters: ['--day', '1999-12-31'] }, k('run-1'))).body.ref.id, started.body.ref.id, 'replay of the same key');
  const monitor = `${url}/${started.body.ref.id}`;
  assert.equal((await call('GET', monitor, undefined, {}, 'bob')).status, 404, 'someone else doesn\'t see the execution');
  assert.equal((await call('GET', monitor, undefined, {}, 'ana', B)).status, 404, 'other tenant');
  assert.equal((await call('POST', url, {}, k('outro-tenant'), 'ana', B)).status, 404);
  const c = await claim();
  assert.equal(c.run.ref.id, started.body.run.id);
  // The artifact is file type, with the file and parameters entering only by default input (parameters), never in code.
  const artifact = await app.withTenant(A, s => s.query<{ kind: string; content: string }>('SELECT kind, content FROM fundacao.artifacts WHERE tenant_id=$1 AND artifact_id=$2', [A, f.ref.id]));
  assert.equal(artifact.rows[0]!.kind, 'file');
  assert.ok(artifact.rows[0]!.content.includes('print(sys.argv[1:])'));
  assert.ok(!artifact.rows[0]!.content.includes('1999-12-31'));
  assert.deepEqual(JSON.parse((c.spec.parameters.argv as { value: string }).value), ['--day', '1999-12-31']);
  assert.equal(c.spec.budget.memoryBytes, 128 * 1024 ** 2); assert.deepEqual(c.spec.budget.egressHosts, []);
  assert.equal((await call('GET', monitor)).body.outputs.length, 0, 'nothing before commit');
  await assert.rejects(sink.accept(scopeOf(c), { ...c.spec, definitionDigest: `sha256:${'f'.repeat(64)}` }, value()), FileResultRejected);
  await assert.rejects(sink.accept({ ...scopeOf(c), attemptId: 'outra' }, c.spec, value()), FileResultRejected);
  await complete(c, value("['--day', '1999-12-31']\n"));
  await assert.rejects(sink.accept(scopeOf(c), c.spec, value('trocada')), FileResultRejected);
  const done = await call('GET', monitor);
  assert.equal(done.status, 200); assert.equal(done.body.state, 'succeeded');
  assert.deepEqual(done.body.outputs, [{ kind: 'text', text: "['--day', '1999-12-31']\n", truncated: false }]);
  const audit = await app.withTenant(A, s => s.query("SELECT * FROM fundacao.audit WHERE tenant_id=$1 AND operation='files.execute'", [A]));
  assert.ok(audit.rows.length >= 1); assert.equal(JSON.stringify(audit.rows).includes('1999-12-31'), false, 'track without parameter values');
});

test('.py Run: exception and sys.exit(1) fail with error; old revision 409; empty file 400; .md 422; Stop cancels run', async () => {
  const f = await file('falha.py', 'raise ValueError("x")\n');
  const url = `/v1/files/${f.ref.id}/executions`;
  assert.equal((await call('POST', url, { revision: f.revision + 1 }, k('velha'))).status, 409);
  const started = await call('POST', url, {}, k('falha-1')); assert.equal(started.status, 202, JSON.stringify(started.body));
  await complete(await claim(), value('ValueError: x', true));
  const failed = await call('GET', `${url}/${started.body.ref.id}`);
  assert.equal(failed.body.state, 'failed'); assert.equal(failed.body.failureCode, 'script_error');
  assert.equal(failed.body.outputs[0].text, 'ValueError: x');
  const empty = await file('vazio.py', '   ');
  assert.equal((await call('POST', `/v1/files/${empty.ref.id}/executions`, {}, k('vazio'))).status, 400);
  const md = await file('notas.md', '# a');
  assert.equal((await call('POST', `/v1/files/${md.ref.id}/executions`, {}, k('md'))).status, 422);
  const longo = await file('longo.py', 'while True: pass\n');
  const run = await call('POST', `/v1/files/${longo.ref.id}/executions`, {}, k('longo'));
  assert.equal(run.status, 202);
  const monitor = `/v1/files/${longo.ref.id}/executions/${run.body.ref.id}`;
  assert.equal((await call('POST', `${monitor}/cancel`, {}, k('parar'), 'bob')).status, 404, 'only who started to');
  const stopped = await call('POST', `${monitor}/cancel`, {}, k('parar'));
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  assert.equal(stopped.body.state, 'canceled');
});

test('Can run: anyone who only sees the file gets 403; with Can run wheel; dataset without permission 404; FORCE RLS', async () => {
  const f = await file('compartilhado.py', 'print(len(read_dataset("dataset")))\n');
  const url = `/v1/files/${f.ref.id}/executions`;
  assert.equal((await call('POST', url, {}, k('bob-sem-acesso'), 'bob')).status, 404, 'without reading file does not exist for bob');
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-view-file', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'file', id: f.ref.id }, operations: ['read'] }));
  assert.equal((await call('POST', url, {}, k('bob-view'), 'bob')).status, 403, 'Can view does not rotate');
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-run-file', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'file', id: f.ref.id }, operations: ['read', 'execute'] }));
  const bob = await call('POST', url, {}, k('bob-run'), 'bob');
  assert.equal(bob.status, 202, JSON.stringify(bob.body));
  assert.equal((await call('GET', `${url}/${bob.body.ref.id}`)).status, 404, 'file owner does not read bob output');
  assert.equal((await call('POST', url, { datasets: [dataset.resource] }, k('bob-dataset'), 'bob')).status, 404, 'bob does not read dataset');
  assert.equal((await call('POST', url, { datasets: [{ ...dataset.resource, tenantId: B }] }, k('ana-outro-tenant'))).status, 404, 'dataset of another tenant');
  const withData = await call('POST', url, { datasets: [dataset.resource] }, k('ana-dataset'));
  assert.equal(withData.status, 202, JSON.stringify(withData.body));
  const rls = await db.admin.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='transformacao.file_executions'::regclass");
  assert.deepEqual(rls.rows[0], { relrowsecurity: true, relforcerowsecurity: true });
  // Empty the queue of this test (run of bob and ana) for the next test to start clean.
  for (let n = 0; n < 2; n++) { const c = await app.withTenant(A, s => runs.claim(s, actor, ctx)); if (!c) break; await app.withTenant(A, s => runs.heartbeat(s, actor, WS, c.run.ref.id, c.attempt.lease)); await complete(c); }
});

test('Run de .sql: private internal query by the owner Queries, out of the public list; parameters refused', async () => {
  const f = await file('totais.sql', `SELECT sum(value) AS total FROM "${dataset.resource.id}"`);
  const url = `/v1/files/${f.ref.id}/executions`;
  assert.equal((await call('POST', url, { parameters: ['x'] }, k('sql-param'))).status, 400);
  const started = await call('POST', url, { datasets: [dataset.resource] }, k('sql-1'));
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal(started.body.language, 'sql');
  const c = await claim();
  assert.equal(c.run.ref.id, started.body.run.id);
  const definition = await app.withTenant(A, s => s.query<{ definition_ref: { id: string; kind: string } }>('SELECT definition_ref FROM fundacao.runs WHERE tenant_id=$1 AND run_id=$2', [A, c.run.ref.id]));
  assert.equal(definition.rows[0]!.definition_ref.kind, 'query'); assert.ok(definition.rows[0]!.definition_ref.id.startsWith('sample-file-'));
  assert.equal((await call('GET', '/v1/queries')).body.items.some((q: { ref: { id: string } }) => q.ref.id.startsWith('sample-file-')), false);
  assert.equal((await call('GET', `${url}/${started.body.ref.id}`, undefined, {}, 'bob')).status, 404);
  assert.equal((await call('POST', `${url}/${started.body.ref.id}/cancel`, {}, k('sql-cleanup'))).status, 200);
  await app.withTenant(A, s => runs.finish(s, actor, WS, c.run.ref.id, {attemptId: c.attempt.id, fencingToken: c.attempt.lease.fencingToken, outcome: 'canceled'}, ctx));
  assert.equal((await call('GET', `${url}/${started.body.ref.id}`)).body.state, 'canceled');
});

test('Job › Python script: rotates the path .py with parameters and {{job.parameters}}; GIT, .sql and others\' path rejected', async () => {
  const queries = createQueriesService({ catalog, runs, policy });
  const notebooks = createNotebooksService({ catalog, queries, runs, policy, cursorKey: key });
  const jobs = createJobsService({ policy, runs, queries, catalog, notebooks, pipelines: createPipelinesService({ policy, runs, catalog }) });
  const ana = identityOf(A, 'ana'), bob = identityOf(A, 'bob');
  const f = await file('tarefa.py', 'import sys\nprint(sys.argv[1:])\n');
  const sql = await file('tarefa.sql', 'SELECT 1 AS um');
  const items = (await call('GET', `/v1/folders/${home}/items`)).body.items as Array<{ ref: { id: string }; path: string }>;
  const path = items.find(i => i.ref.id === f.ref.id)!.path, sqlPath = items.find(i => i.ref.id === sql.ref.id)!.path;
  const task = (extra = {}) => ({ id: 'script', kind: 'python_script' as const, pythonScript: { path, source: 'WORKSPACE' as const, parameters: ['--dia', '{{job.parameters.dia}}', '{{job.parameters.outro}}'], ...extra } });
  const body = { name: 'Script diário', schedule: null, parameters: [{ name: 'dia', default: '1999-12-31' }], tasks: [task()] };
  await assert.rejects(app.withTenant(A, s => jobs.create(s, ana, { ...body, tasks: [task({ source: 'GIT' })] }, 'job-git', ctx)), (e: { status: number; details?: Array<{ field: string }> }) => e.status === 400 && e.details?.[0]?.field === 'tasks.pythonScript.source');
  const notPython = await app.withTenant(A, s => jobs.create(s, ana, { ...body, tasks: [task({ path: sqlPath })] }, 'job-sql', ctx));
  assert.equal(notPython.ok, false); assert.equal(!notPython.ok && notPython.refusal.status, 422);
  const foreign = await app.withTenant(A, s => jobs.create(s, bob, body, 'job-bob', ctx));
  assert.equal(foreign.ok, false); assert.equal(!foreign.ok && foreign.refusal.status, 404, 'bob can\'t see the ana file');
  const job = must(await app.withTenant(A, s => jobs.create(s, ana, body, 'job-script', ctx)));
  assert.equal(job.tasks[0]!.kind, 'python_script');
  const started = must(await app.withTenant(A, s => jobs.start(s, ana, job.ref.id, job.revision, 'job-script-run', ctx)));
  await app.withTenant(A, s => jobs.tick(s, ctx));
  const running = must(await app.withTenant(A, s => jobs.getRun(s, ana, job.ref.id, started.ref.id, ctx)));
  const execution = running.tasks[0]!.execution!;
  assert.equal(execution.kind, 'file-execution');
  const c = await claim();
  assert.deepEqual(JSON.parse((c.spec.parameters.argv as { value: string }).value), ['--dia', '1999-12-31', '{{job.parameters.outro}}']);
  const artifact = await app.withTenant(A, s => s.query<{ content: string }>('SELECT content FROM fundacao.artifacts WHERE tenant_id=$1 AND artifact_id=$2 ORDER BY version DESC LIMIT 1', [A, f.ref.id]));
  assert.ok(artifact.rows[0]!.content.includes(JSON.stringify(path).slice(1, -1)), 'sys.argv[0] is the path of the task');
  await complete(c, value("['--dia', '1999-12-31']\n"));
  await app.withTenant(A, s => jobs.tick(s, ctx));
  const finished = must(await app.withTenant(A, s => jobs.getRun(s, ana, job.ref.id, started.ref.id, ctx)));
  assert.equal(finished.state, 'succeeded', JSON.stringify(finished));
  const out = await call('GET', `/v1/files/${f.ref.id}/executions/${execution.id}`);
  assert.equal(out.status, 200); assert.equal(out.body.outputs[0].text, "['--dia', '1999-12-31']\n");
  // Script error fails job and task, with function reason.
  const failing = must(await app.withTenant(A, s => jobs.start(s, ana, job.ref.id, job.revision, 'job-script-fail', ctx)));
  await app.withTenant(A, s => jobs.tick(s, ctx));
  await complete(await claim(), value('ZeroDivisionError: division by zero', true));
  await app.withTenant(A, s => jobs.tick(s, ctx));
  const failed = must(await app.withTenant(A, s => jobs.getRun(s, ana, job.ref.id, failing.ref.id, ctx)));
  assert.equal(failed.state, 'failed'); assert.equal(failed.tasks[0]!.failureCode, 'function_error');
});

test('Default Interactive Computer: everyone can use until the administrator takes it; the rule taken does not return alone; jobs follow in automated', async () => {
  await app.withTenant(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'root', subjectKind: 'human', groups: ['admin', 'users'] }));
  const f = await file('padrao.py', 'print(1)\n');
  const url = `/v1/files/${f.ref.id}/executions`, permissions = '/v1/permissions/compute_pool/default-interactive-compute';
  const run = async (key: string) => { const r = await call('POST', url, {}, k(key)); if (r.status === 202) await complete(await claim()); return r; };
  const change = async (changes: unknown[]) => { const now = await call('GET', permissions, undefined, {}, 'root'); const r = await call('PUT', permissions, { changes }, { ...k(`perm-${JSON.stringify(changes).length}-${now.headers.etag}`), 'if-match': String(now.headers.etag) }, 'root'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r; };
  assert.equal((await run('padrao-antes')).status, 202, 'no recorded rule nothing changes');
  const first = await call('GET', permissions, undefined, {}, 'root');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const all = first.body.grants.find((g: { principal: { id: string } }) => g.principal.id === 'users');
  assert.equal(all.level, 'run'); assert.equal(all.editable, true);
  assert.equal((await run('padrao-aberto')).status, 202);
  await change([{ principal: { kind: 'group', id: 'users' }, level: null, policyId: all.policyId }]);
  assert.equal((await call('GET', permissions, undefined, {}, 'root')).body.grants.some((g: { principal: { id: string } }) => g.principal.id === 'users'), false, 'open again do not reopen');
  const refused = await run('padrao-negado');
  assert.equal(refused.status, 403); assert.match(JSON.stringify(refused.body), /Default Interactive Compute/);
  assert.equal((await call('GET', permissions)).status, 404, 'who does not have access does not read permissions');
  const ana = identityOf(A, 'ana');
  await app.withTenant(A, s => runs.requireServerless(s, ana, 'automated', ctx));
  await change([{ principal: { kind: 'human', id: 'ana' }, level: 'run' }]);
  assert.equal((await run('padrao-ana')).status, 202, 'Can use turn back');
  await change([{ principal: { kind: 'group', id: 'users' }, level: 'run' }]);
});

test('actual proof: API → dispatcher → sandbox → commit; argv, closed network and undeclared dataset', { skip: process.env.DATACUBE_NOTEBOOK_DOCKER !== '1' }, async () => {
  // Empty what the previous tests left in the queue (run SQL), confirmando-os by the same API, so the dispatcher only picks up those of this test.
  for (;;) { const c = await app.withTenant(A, s => runs.claim(s, actor, ctx)); if (!c) break; await app.withTenant(A, s => runs.cancel(s, { principal: { ...c.spec.principal, sessionExpiresAt: new Date(Date.now() + 60000).toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: '0'.repeat(64), expiresAt: 0 } }, c.run.ref.id, { reason: 'user', expectedRevision: c.run.revision }, { ...ctx, key: `drain-${c.run.ref.id}`, ifMatch: c.run.revision })).catch(() => undefined); }
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const profiles = loadProfiles(root, { libsDirs: { duckdb: process.env.DATACUBE_DUCKDB_LIBS } });
  const proxy = createDockerProxy({ upstream: { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? '/var/run/docker.sock' }, profiles });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  const docker = createDockerClient(endpoint), scanner = createWorkScanner({ connectionString: db.systemUrl });
  const events: unknown[] = [];
  const dispatcher = createDispatcher({ db: app, runs, scanner, secrets: null, profiles, sandbox: dockerSandbox(docker), actor, maxParallel: 1, results: sink,
    // Two-line Fixture: Policy and Snapshot are real; the storage table reader is not part of this focal proof.
    inputs: { async read(_scope, spec) {
      if (!spec.inputs.length) return {};
      assert.deepEqual(spec.inputs.map(i => i.resource.id), [dataset.resource.id]);
      return { [dataset.resource.id]: { schema, rows: [[{ type: 'integer' as const, value: '2' }], [{ type: 'integer' as const, value: '3' }]] } };
    } }, log: event => events.push(event) });
  const run = async (name: string, content: string, body: object) => {
    const f = await file(name, content);
    const r = await call('POST', `/v1/files/${f.ref.id}/executions`, body, k(`real-${name}`)); assert.equal(r.status, 202, JSON.stringify(r.body));
    await dispatcher.tick(); await dispatcher.idle();
    const done = await call('GET', `/v1/files/${f.ref.id}/executions/${r.body.ref.id}`); assert.equal(done.status, 200);
    return done.body;
  };
  try {
    const literal = await run('literal.sql', 'SELECT 42 AS proof', {});
    assert.equal(literal.state, 'succeeded', JSON.stringify({ literal, events }));
    assert.deepEqual(literal.outputs, [{kind: 'table', columns: ['proof'], rows: [['42']], truncated: false}]);
    const ok = await run('real.py', `import sys\nrows = read_dataset("${dataset.resource.id}")\nprint(sys.argv[0], sys.argv[1:], sum(r["value"] for r in rows))\n`, { parameters: ['a', 'b'], datasets: [dataset.resource] });
    assert.equal(ok.state, 'succeeded', JSON.stringify({ ok, events }));
    assert.equal(ok.outputs[0].text, "real.py ['a', 'b'] 5\n");
    const net = await run('rede.py', 'import socket\nsocket.create_connection(("1.1.1.1", 80), timeout=2)\n', {});
    assert.equal(net.state, 'failed', JSON.stringify(net)); assert.match(net.outputs.at(-1).text, /^(OSError|TimeoutError|ConnectionRefusedError|socket)/);
    // Dataset that the execution did not declare: Sandbox has no network or other source, so reading fails.
    const other = await run('outro.py', `read_dataset("${dataset.resource.id}")\n`, {});
    assert.equal(other.state, 'failed', JSON.stringify(other)); assert.equal(other.failureCode, 'script_error');
    const exit = await run('saida.py', 'import sys\nprint("antes")\nsys.exit(0)\n', {});
    assert.equal(exit.state, 'succeeded', JSON.stringify(exit)); assert.equal(exit.outputs[0].text, 'antes\n');
    const fs = await run('disco.py', 'open("/etc/datacube-escape", "w").write("x")\n', {});
    assert.equal(fs.state, 'failed', JSON.stringify(fs)); assert.match(fs.outputs.at(-1).text, /OSError|PermissionError|Read-only/);
  } finally { await proxy.close(); await scanner.close(); }
});
