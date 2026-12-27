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
import {readWorkspaceSettings,writeWorkspaceSettings} from '../../../settings/src/service.ts';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createQueriesService, createQueryResultPublisher } from '@datacube/queries';
import { createRunsService, createWorkScanner, noPublication, commitKeyOf } from '@datacube/runs';
import type { RunsService, Claim } from '@datacube/runs';
import { adminContext, seedPythonEngine, seedDuckdbEngine, seedCatalogEngine } from '@datacube/runs/testing';
import { identityOf } from '@datacube/runs/pg-world';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import { Denied } from '@datacube/catalog';
import type { NotebookDocument, NotebookExecution, SnapshotRef, LogicalSchema } from '@datacube/contracts-ts';
import {createJobScanner} from '../../../jobs/src/scheduler.ts';
import {drainNotebookAutolog} from '../../src/hooks.ts';
import type {ApiContext} from '../../../api/src/module.ts';
import {recordNotebookTraining} from '../../../ml/src/notebook-autolog.ts';
import type {ExperimentsService} from '../../../ml/src/experiments.ts';
import { buildApp } from '../../../api/src/index.ts';
import { createNotebooksService, createNotebookResultSink, createNotebookPublisher, NotebookResultRejected } from '../../src/index.ts';
import type { NotebooksService } from '../../src/index.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';

const A = 'tenant-a', B = 'tenant-b', WS = 'ws-1';
const actor = { subjectId: 'svc-dispatcher', workerId: 'dc-dat76-tests' };
const ctx = { requestId: 'nb-test' };
const key = randomBytes(32);
const policy = { versionKey: key };
let db: TestDb, app: Database, catalog: CatalogService, runs: RunsService, service: NotebooksService, idp: TestIdp;
let api: ReturnType<typeof buildApp>,tracking:ExperimentsService;
let home: string, dataset: SnapshotRef;
let sink: ReturnType<typeof createNotebookResultSink>;
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'value', type: 'integer', nullable: false }] };
const ana = () => identityOf(A, 'ana');
const unexpected: unknown[] = [];
before(async () => {
  db = await createTestDb(); app = db.openApp(4); idp = await TestIdp.start();
  catalog = createCatalogService({ cursorKey: key, policy, publisher: new FakeSnapshotPublisher() });
  runs = createRunsService({ policy, publisher: createNotebookPublisher(createQueryResultPublisher(noPublication, { catalog, policy }), () => service), config: { tenantMaxPendingRuns: 40, tenantMaxActiveRuns: 1 } });
  const queries = createQueriesService({ catalog, runs, policy });
  service = createNotebooksService({ catalog, runs, queries, policy, cursorKey: key });
  sink = createNotebookResultSink({ db: app, subject: actor.subjectId, runs, service });
  const apiContext:ApiContext={readiness:[],db:app,runs,security:{identity:createIdentityService({config:idp.config()}),catalog,policy,search:createSearchService({cursorKey:key,policyVersionKey:key})}};
  api=buildApp({context:apiContext,onError:e=>unexpected.push(e)});
  tracking=apiContext.experiments!;
  for (const tenant of [A, B]) await app.withTenant(tenant, async s => {
    const admin = adminContext(tenant, WS);
    for (const subjectId of ['ana', 'bob']) await grantMembership(s, admin, { workspaceId: WS, subjectId, subjectKind: 'human', groups: subjectId === 'ana' ? ['analysts'] : [] });
    await grantMembership(s, admin, { workspaceId: WS, subjectId: actor.subjectId, subjectKind: 'service', groups: [] });
    await seedPythonEngine(s, admin, WS, { maxConcurrentRuns: 1, maxQueuedRuns: 40 });
    await seedDuckdbEngine(s, admin, WS, { maxConcurrentRuns: 1, maxQueuedRuns: 40 });
    await publishPolicy(s, admin, { policyId: 'create-notebook', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'notebook' }, operations: ['create'] });
    await publishPolicy(s, admin, { policyId: 'create-query', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'query' }, operations: ['create'] });
    await publishPolicy(s, admin, { policyId: 'datasets-test', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['value'] });
    const folders = await ensureWorkspaceHome(s, WS, { subjectId: 'ana', email: 'ana@example.invalid' }, { principal: admin.actor, requestId: admin.requestId });
    if (tenant === A) home = folders.homeId;
  });
  dataset = await app.withTenant(A, async s => {
    const a = unwrap(await catalog.createAsset(s, ana(), { kind: 'dataset', parent: null, name: 'Dados de teste', classification: 'internal' }, 'dataset-test', ctx));
    const receipt = unwrap(await catalog.commitSnapshot(s, ana(), { commit: { dataset: a.ref, expectedSnapshotId: null, newSnapshotId: 'snap-1', metadataDigest: `sha256:${'1'.repeat(64)}`, runId: 'dataset-seed', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'seed-snapshot', validatedOutputDigest: `sha256:${'2'.repeat(64)}` }, schema, format: 'iceberg', physicalBinding: { ...a.ref, kind: 'iceberg-binding' } }, ctx));
    return receipt.outputs[0]!;
  });
});
after(async () => { await api?.close(); await idp?.stop(); await db?.drop(); assert.deepEqual(unexpected, []); });
async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}, who: string | null = 'ana', tenant = A) {
  const token = who ? await idp.token({ sub: who, tenant, scope: 'datacube.read' }) : null;
  const response = await api.inject({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body === undefined ? {} : { payload: JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...headers } }) });
  return { status: response.statusCode, body: (response.body ? JSON.parse(response.body) : null), headers: response.headers };
}
const head = (key: string, revision?: number) => ({ 'idempotency-key': key, ...(revision === undefined ? {} : { 'if-match': `"${revision}"` }) });
const cells = [{ id: 'md', kind: 'markdown', source: '# Análise' }, { id: 'a', kind: 'code', language: 'python', source: 'print("oi")\n2+2' }];
async function create(name: string, c = cells): Promise<NotebookDocument> {
  const r = await call('POST', '/v1/notebooks', { name, parentId: home, language: 'python', cells: c }, head(name));
  assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body;
}
async function execute(doc: NotebookDocument, k: string, extra = {}): Promise<NotebookExecution> {
  const r = await call('POST', `/v1/notebooks/${doc.ref.id}/executions`, { version: doc.ref.version, ...extra }, head(k, doc.revision));
  assert.equal(r.status, 202, JSON.stringify(r.body)); return r.body;
}
async function claim(): Promise<Claim> {
  const c = await app.withTenant(A, s => runs.claim(s, actor, ctx)); assert.ok(c);
  await app.withTenant(A, s => runs.heartbeat(s, actor, WS, c.run.ref.id, c.attempt.lease)); return c;
}
const scopeOf = (c: Claim) => ({ tenantId: A, workspaceId: WS, runId: c.run.ref.id, attemptId: c.attempt.id });
const value = (text = '4') => ({ format: 'datacube.notebook.v1' as const, failed: false, outputs: [{ kind: 'text' as const, text, truncated: false }] });
async function complete(c: Claim, payload = value()) {
  await sink.accept(scopeOf(c), c.spec, payload);
  const k = commitKeyOf(c.attempt.id), hash = digest(payload);
  return app.withTenant(A, s => runs.commit(s, actor, WS, c.run.ref.id, { dataset: c.run.ref, expectedSnapshotId: null, newSnapshotId: c.attempt.id, metadataDigest: hash, runId: c.run.ref.id, attemptId: c.attempt.id, fencingToken: c.attempt.lease.fencingToken, idempotencyKey: k, validatedOutputDigest: hash }, { ...ctx, key: k }));
}

test('HTTP: Create in tree, immutable versions, competing CAS, receipts, scope and cursors', async () => {
  assert.equal((await call('POST', '/v1/notebooks', {}, {}, null)).status, 401);
  assert.equal((await call('POST', '/v1/notebooks', {}, {})).status, 400);
  const doc = await create('Versionado');
  const read = await call('GET', `/v1/notebooks/${doc.ref.id}`);
  assert.equal(read.status, 200);
  assert.equal(isValid('NotebookReadResponse', read.body), true);
  assert.deepEqual(read.body, doc);
  const items = await call('GET', `/v1/folders/${home}/items`);
  assert.ok(items.body.items.some((item: any) => item.ref.id === doc.ref.id && item.kind === 'notebook'));
  const replay = await call('POST', '/v1/notebooks', { name: 'Versionado', parentId: home, language: 'python', cells }, head('Versionado'));
  assert.deepEqual(replay.body, doc);
  assert.equal((await call('GET', `/v1/notebooks/${doc.ref.id}`, undefined, {}, 'bob')).status, 404);
  assert.equal((await call('GET', `/v1/notebooks/${doc.ref.id}`, undefined, {}, 'ana', B)).status, 404);
  const url = `/v1/notebooks/${doc.ref.id}`;
  assert.equal((await call('PUT', url, { cells }, head('no-match'))).status, 400);
  const concurrent = await Promise.all(['save1', 'save2'].map(k => call('PUT', url, { cells: [{ id: 'b', kind: 'code', source: '3+3' }] }, head(k, doc.revision))));
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
  const winner = concurrent.find(r => r.status === 200)!.body;
  assert.equal(winner.ref.version, 'v2');
  assert.deepEqual((await call('GET', `${url}/versions/v1`)).body.cells, cells);
  const page = await call('GET', `${url}/versions?limit=1`); assert.ok(page.body.nextCursor);
  assert.equal((await call('GET', `${url}/versions?limit=1&cursor=${page.body.nextCursor}`)).body.items[0].ref.version, 'v2');
  assert.equal((await call('GET', `${url}/versions?limit=2&cursor=${page.body.nextCursor}`)).status, 400);
  await assert.rejects(app.withTenant(A, s => s.query('UPDATE transformacao.notebook_versions SET version_no=9')), /permission denied/);
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM transformacao.notebook_versions')), /permission denied/);
  assert.equal((await app.withTenant(B, s => s.query('SELECT * FROM transformacao.notebooks'))).rowCount, 0);
  const rls = (await db.admin.query("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class JOIN pg_namespace n ON n.oid=relnamespace WHERE n.nspname='transformacao' AND relname IN ('notebooks','notebook_versions','notebook_executions','notebook_outputs')")).rows;
  assert.equal(rls.length, 4); assert.ok(rls.every(r => r.relrowsecurity && r.relforcerowsecurity));
});

test('output only after commit of same run/tentativa/digest; ordered advance and replay after revocation', async () => {
  const doc = await create('Execução', [{ id: 'a', kind: 'code', source: '2+2' }, { id: 'b', kind: 'code', source: '3+3' }]);
  const e = await execute(doc, 'exec-main'); const base = `/v1/notebooks/${doc.ref.id}/executions/${e.ref.id}`;
  assert.equal(e.cells[1]!.run, null);
  assert.equal((await call('POST', `${base}/advance`, {}, head('early', 1))).status, 409);
  const c = await claim(); assert.equal(c.run.ref.id, e.cells[0]!.run!.id);
  await sink.accept(scopeOf(c), c.spec, value());
  assert.deepEqual((await call('GET', `${base}/outputs`)).body.items, []);
  await assert.rejects(sink.accept(scopeOf(c), c.spec, value('different')), NotebookResultRejected);
  await assert.rejects(sink.accept({ ...scopeOf(c), attemptId: 'another-attempt' }, c.spec, value()), NotebookResultRejected);
  await assert.rejects(sink.accept(scopeOf(c), { ...c.spec, definitionDigest: `sha256:${'f'.repeat(64)}` }, value()), NotebookResultRejected);
  await complete(c);
  assert.equal((await call('GET', `${base}/outputs`)).body.items[0].text, '4');
  const next = await call('POST', `${base}/advance`, {}, head('advance-main', 1)); assert.equal(next.status, 202, JSON.stringify(next.body));
  assert.equal(next.body.cells[1].state, 'running');
  assert.deepEqual((await call('POST', `${base}/advance`, {}, head('advance-main', 1))).body, next.body);
  assert.equal((await call('POST', `${base}/advance`, {}, head('stale-advance', 1))).status, 409);
  const second = await claim(); await complete(second, value('6'));
  assert.equal((await call('GET', base)).body.state, 'succeeded');
  assert.equal((await call('GET', `${base}/outputs?limit=1`)).body.items.length, 1);
  assert.equal((await call('GET', `${base}/outputs`, undefined, {}, 'bob')).status, 404);
  // Inherited reading of the folder is also grant valid; revoking only the direct grant does not revoke the inheritance.
  const folderGrants = (await db.admin.query("SELECT policy_id,resource_id,operations FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id='ana' AND resource_kind='folder'", [A, WS])).rows;
  for (const g of folderGrants) await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: g.policy_id, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'folder', id: g.resource_id }, operations: g.operations, expiresAt: new Date(0) }));
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: `owner-notebook-${doc.ref.id}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'notebook', id: doc.ref.id }, operations: ['read','write','execute'], expiresAt: new Date(0) }));
  assert.equal((await call('GET', `${base}/outputs`)).status, 404);
  assert.equal((await call('POST', `${base}/advance`, {}, head('advance-main', 1))).status, 404);
  assert.equal((await call('POST', `/v1/notebooks/${doc.ref.id}/executions`, { version: 'v1' }, head('exec-main', doc.revision))).status, 404);
  for (const g of folderGrants) await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: g.policy_id, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'folder', id: g.resource_id }, operations: g.operations }));
});

test('SQL without dataset refusal; revalidated font in read and replay, timeout to plan', async () => {
  const sql = await create('SQL sem tabela', [{ id: 'sql', kind: 'code', language: 'sql', source: 'SELECT 1' }]);
  assert.equal((await call('POST', `/v1/notebooks/${sql.ref.id}/executions`, { version: 'v1' }, head('sql-no-data', sql.revision))).status, 400);
  const doc = await create('Timeout', [{ id: 'a', kind: 'code', source: '1' }, { id: 'b', kind: 'code', source: '2' }]);
  const e = await execute(doc, 'timeout', { datasets: [dataset.resource] }); const base = `/v1/notebooks/${doc.ref.id}/executions/${e.ref.id}`;
  const c = await claim();
  await app.withTenant(A, s => runs.finish(s, actor, WS, c.run.ref.id, { attemptId: c.attempt.id, fencingToken: c.attempt.lease.fencingToken, outcome: 'timeout' }, ctx));
  const failed = await call('POST', `${base}/advance`, {}, head('timeout-advance', 1));
  assert.equal(failed.body.state, 'failed'); assert.equal(failed.body.cells[1].run, null);
  assert.equal((await call('GET', `${base}/outputs`)).body.items[0].kind, 'error');
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'datasets-test', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['create','read','write'], allowedColumns: [] }));
  assert.equal((await call('GET', `${base}/outputs`)).status, 404);
  assert.equal((await call('POST', `/v1/notebooks/${doc.ref.id}/executions`, { version: 'v1', datasets: [dataset.resource] }, head('timeout', doc.revision))).status, 404);
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'datasets-test', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['create','read','write'], allowedColumns: ['value'] }));
});

test('retry does not publish old output; divergent commit, context and cursor of another subject are refused', async () => {
  const doc = await create('Retry seguro');
  const e = await execute(doc, 'retry-safe'); const base = `/v1/notebooks/${doc.ref.id}/executions/${e.ref.id}`;
  const old = await claim(); await sink.accept(scopeOf(old), old.spec, value('antiga'));
  await app.withTenant(A, s => runs.finish(s, actor, WS, old.run.ref.id, { attemptId: old.attempt.id, fencingToken: old.attempt.lease.fencingToken, outcome: 'infra' }, ctx));
  const current = await claim(); assert.equal(current.run.ref.id, old.run.ref.id); assert.ok(current.attempt.lease.fencingToken > old.attempt.lease.fencingToken);
  await assert.rejects(sink.accept(scopeOf(old), old.spec, value('antiga')), NotebookResultRejected);
  assert.deepEqual((await call('GET', `${base}/outputs`)).body.items, []);
  await sink.accept(scopeOf(current), current.spec, value('nova'));
  const k = commitKeyOf(current.attempt.id), wrong = digest(value('errada'));
  await assert.rejects(app.withTenant(A, s => runs.commit(s, actor, WS, current.run.ref.id, { dataset: current.run.ref, expectedSnapshotId: null, newSnapshotId: current.attempt.id, metadataDigest: wrong, runId: current.run.ref.id, attemptId: current.attempt.id, fencingToken: current.attempt.lease.fencingToken, idempotencyKey: k, validatedOutputDigest: wrong }, { ...ctx, key: k })), /forbidden/);
  await complete(current, value('nova'));
  const out = await call('GET', `${base}/outputs`); assert.equal(out.body.items[0].text, 'nova'); assert.equal(out.body.items[0].attemptId, current.attempt.id);
  const changedPurpose = ana(); changedPurpose.principal.purpose = 'maintenance';
  assert.ok(await app.withTenant(A, s => service.outputs(s, changedPurpose, doc.ref.id, e.ref.id, {}, ctx)) instanceof Denied);
  const latest = (await call('GET', `/v1/notebooks/${doc.ref.id}`)).body;
  assert.equal((await call('PUT', `/v1/notebooks/${doc.ref.id}`, { cells }, head('retry-v2', latest.revision))).status, 200);
  await app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-notebook-cursor', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'notebook', id: doc.ref.id }, operations: ['read'] }));
  const page = await call('GET', `/v1/notebooks/${doc.ref.id}/versions?limit=1`); assert.ok(page.body.nextCursor);
  assert.equal((await call('GET', `/v1/notebooks/${doc.ref.id}/versions?limit=1&cursor=${page.body.nextCursor}`, undefined, {}, 'bob')).status, 400);
  await assert.rejects(app.withTenant(A, s => s.query('UPDATE transformacao.notebook_outputs SET result_digest=$1', [wrong])), /permission denied/);
});

test('Workspace: Rename, move, Move to Trash, Restore and Permanently delete notebook; in the trash does not read, save or run', async () => {
  const doc = await create('Ciclo de vida');
  const id = doc.ref.id, url = `/v1/notebooks/${id}`;
  const folder = await call('POST', '/v1/folders', { name: 'Destino nb', parent: { tenantId: A, workspaceId: WS, kind: 'folder', id: home, version: 'current' } }, head('pasta-nb'));
  assert.equal(folder.status, 201, JSON.stringify(folder.body));
  // Rename and move through Workspace asset routes (before 404 for notebook).
  const renamed = await call('PATCH', `/v1/assets/${id}`, { name: 'Ciclo renomeado' }, head('rn-nb', doc.revision));
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.kind, 'notebook'); assert.equal(renamed.body.name, 'Ciclo renomeado');
  const moved = await call('PATCH', `/v1/assets/${id}`, { parent: folder.body.ref }, head('mv-nb', renamed.body.revision));
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.parent.id, folder.body.ref.id);
  assert.equal((await call('PATCH', `/v1/assets/${id}`, { name: 'Intruso' }, head('rn-bob', moved.body.revision), 'bob')).status, 404);
  assert.equal((await call('GET', url)).body.asset.name, 'Ciclo renomeado');
  // Move to Trash: without permission 404; with permission disappear from lists and do not read, save or execute.
  assert.equal((await call('POST', `/v1/assets/${id}/trash`, undefined, head('tr-bob'), 'bob')).status, 404);
  const trashed = await call('POST', `/v1/assets/${id}/trash`, undefined, head('tr-nb'));
  assert.equal(trashed.status, 200, JSON.stringify(trashed.body));
  assert.equal(trashed.body.kind, 'notebook');
  const items = await call('GET', `/v1/folders/${folder.body.ref.id}/items`);
  assert.deepEqual(items.body.items.filter((item: any) => item.ref.id === id), []);
  assert.equal((await call('GET', url)).status, 404);
  assert.equal((await call('PUT', url, { cells }, head('save-trash', moved.body.revision))).status, 404);
  assert.equal((await call('POST', `${url}/executions`, { version: 'v1' }, head('exec-trash', moved.body.revision))).status, 404);
  assert.equal((await app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.search_index WHERE resource_id=$1", [id]).catch(() => ({ rowCount: 0 })))).rowCount, 0);
  const trash = await call('GET', '/v1/trash');
  assert.deepEqual(trash.body.items.filter((item: any) => item.resource.id === id).map((item: any) => [item.kind, item.name]), [['notebook', 'Ciclo renomeado']]);
  assert.equal(isValid('TrashPage', trash.body), true);
  // Restore everything as it was (same folder, same content, executable).
  const restored = await call('POST', `/v1/trash/${id}/restore`, undefined, head('rs-nb'));
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.parent.id, folder.body.ref.id);
  const back = await call('GET', url);
  assert.equal(back.status, 200); assert.deepEqual(back.body.cells, cells);
  // Permanently delete: 404 at all and enter the ledger; tombstone with the same exclusion twice is 404.
  assert.equal((await call('POST', `/v1/assets/${id}/trash`, undefined, head('tr2-nb'))).status, 200);
  assert.equal((await call('DELETE', `/v1/trash/${id}`, undefined, {}, 'bob')).status, 404);
  assert.equal((await call('DELETE', `/v1/trash/${id}`)).status, 204);
  assert.equal((await call('DELETE', `/v1/trash/${id}`)).status, 404);
  assert.equal((await call('POST', `/v1/trash/${id}/restore`, undefined, head('rs2-nb'))).status, 404);
  assert.equal((await call('GET', url)).status, 404);
  assert.equal((await app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='notebook' AND resource_id=$1", [id]))).rowCount, 1);
});

test('prova leve real: API → dispatcher → sandbox Python/SQL → commit → outputs', { skip: process.env.DATACUBE_NOTEBOOK_DOCKER !== '1' }, async () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const profiles = loadProfiles(root, { libsDirs: { duckdb: process.env.DATACUBE_DUCKDB_LIBS } });
  assert.ok(profiles.some(p => p.dialect === 'duckdb'), 'DuckDB libraries required');
  const proxy = createDockerProxy({ upstream: { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? (process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock') }, profiles });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  const docker = createDockerClient(endpoint), scanner = createWorkScanner({ connectionString: db.systemUrl });
  const events: unknown[] = [];
  const dispatcher = createDispatcher({ db: app, runs, scanner, secrets: null, profiles, sandbox: dockerSandbox(docker), actor, maxParallel: 1, results: sink,
    // Two-line fixture: politics and snapshot are real; there is no Iceberg stack in this focal proof.
    inputs: { async read(scope, spec) {
      if (!spec.inputs.length) return {};
      return app.withTenant(scope.tenantId, async s => {
        const access = unwrap(await catalog.datasetAccess(s, ana(), dataset.resource.id, ctx));
        assert.deepEqual(spec.inputs, [access.snapshot]);
        return { [dataset.resource.id]: { schema, rows: [[{ type: 'integer' as const, value: '2' }], [{ type: 'integer' as const, value: '3' }]] } };
      });
    } }, log: event => events.push(event) });
  try {
    const doc = await create('Sandbox real', [{ id: 'py', kind: 'code', language: 'python', source: `print(parameters["marker"])\nread_dataset('${dataset.resource.id}')` }, { id: 'sql', kind: 'code', language: 'sql', source: `SELECT sum(value)+:increment AS total FROM "${dataset.resource.id}"` }, { id: 'sql2', kind: 'code', language: 'sql', source: `SELECT count(*) AS total FROM "${dataset.resource.id}"` }]);
    const e = await execute(doc, 'real', { datasets: [dataset.resource], parameters: {marker:{type:'string',value:'sandbox'},increment:{type:'integer',value:'2'}} }); const base = `/v1/notebooks/${doc.ref.id}/executions/${e.ref.id}`;
    await dispatcher.tick(); await dispatcher.idle();
    let monitor = await call('GET', base); assert.equal(monitor.body.cells[0].state, 'succeeded', JSON.stringify({ monitor: monitor.body, events }));
    assert.equal((await call('POST', `${base}/advance`, {}, head('real-next', 1))).status, 202);
    await dispatcher.tick(); await dispatcher.idle();
    monitor = await call('GET', base); assert.equal(monitor.body.cells[1].state, 'succeeded', JSON.stringify({ monitor: monitor.body, events }));
    assert.equal((await call('POST', `${base}/advance`, {}, head('real-next2', 2))).status, 202);
    await dispatcher.tick(); await dispatcher.idle();
    monitor = await call('GET', base); assert.equal(monitor.body.state, 'succeeded', JSON.stringify({ monitor: monitor.body, events }));
    const out = await call('GET', `${base}/outputs`); assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.items[0].text, 'sandbox\n');
    assert.deepEqual(out.body.items[1].rows, [[2],[3]]);
    assert.deepEqual(out.body.items[2].rows, [['7']]);
    assert.deepEqual(out.body.items[3].rows, [['2']]);
    assert.equal((await call('GET', '/v1/queries')).body.items.some((q: any) => q.ref.id.startsWith('sample-notebook-')), false);
    // Statusless state: variable from another cell does not exist and the error is real output, without traceback.
    const errors = await create('Erro real', [{ id: 'a', kind: 'code', source: 'x = 9\n[{"big": 9007199254740993}]' }, { id: 'b', kind: 'code', source: 'x' }]);
    const ee = await execute(errors, 'error-real'); const be = `/v1/notebooks/${errors.ref.id}/executions/${ee.ref.id}`;
    await dispatcher.tick(); await dispatcher.idle();
    assert.deepEqual((await call('GET', `${be}/outputs`)).body.items[0].rows, [['9007199254740993']]);
    assert.equal((await call('POST', `${be}/advance`, {}, head('error-next', 1))).status, 202);
    await dispatcher.tick(); await dispatcher.idle();
    assert.equal((await call('GET', be)).body.state, 'failed');
    assert.match((await call('GET', `${be}/outputs`)).body.items.at(-1).text, /^NameError:.*x/);
  } finally { await dispatcher.idle(); await scanner.close(); await proxy.close(); }
});

test('J-B: authorized path, captured parameters and execution without WRITE; cleaning prevents advance', async () => {
  const doc = await create('Job notebook', [{id:'first',kind:'code',source:'parameters["marker"]'}, {id:'second',kind:'code',source:'parameters["marker"]'}]);
  const folder = await call('GET', `/v1/folders/${home}/items`);
  const path = folder.body.items.find((item:any)=>item.ref.id===doc.ref.id).path;
  assert.equal(unwrap(await app.withTenant(A,s=>catalog.resolveWorkspacePath(s,ana(),path,ctx))).ref.id,doc.ref.id);
  assert.ok(await app.withTenant(A,s=>catalog.resolveWorkspacePath(s,identityOf(A,'bob'),path,ctx)) instanceof Denied);
  await app.withTenant(A,async s=>{
    await publishPolicy(s,adminContext(A,WS),{policyId:'job-nb-execute',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'notebook',id:doc.ref.id},operations:['read','execute']});
    await publishPolicy(s,adminContext(A,WS),{policyId:'job-nb-pool',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'compute_pool',id:'pool-default'},operations:['read','execute']});
  });
  const parameters={marker:{type:'string',value:'captured'}};
  const result=await call('POST',`/v1/notebooks/${doc.ref.id}/executions`,{version:doc.ref.version,parameters},head('jb-execution',doc.revision),'bob');
  assert.equal(result.status,202,JSON.stringify(result.body));
  await assert.rejects(app.withTenant(A,s=>service.execute(s,identityOf(A,'bob'),doc.ref.id,{version:doc.ref.version,parameters},doc.revision,'jb-execution',{...ctx,computePoolId:'other'})),(e:unknown)=>(e as {code:string}).code==='idempotency_conflict');
  const repeated=await call('POST',`/v1/notebooks/${doc.ref.id}/executions`,{version:doc.ref.version,parameters},head('jb-second-execution',doc.revision),'bob');
  assert.equal(repeated.status,202,JSON.stringify(repeated.body));
  assert.notEqual(repeated.body.ref.id,result.body.ref.id);
  assert.equal(await app.withTenant(A,s=>service.cancelCoordinatedExecution(s,WS,repeated.body.ref.id,{subjectId:'bob',subjectKind:'human'},ctx)),false);
  assert.equal((await call('GET',`/v1/notebooks/${doc.ref.id}`)).body.revision,doc.revision);
  const e=result.body as NotebookExecution;
  const stored=(await app.withTenant(A,s=>s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1',[e.cells[0]!.run!.id]))).rows[0]!;
  assert.deepEqual(stored.spec.parameters,parameters);
  const row=(await app.withTenant(A,s=>s.query('SELECT plan FROM transformacao.notebook_executions WHERE execution_id=$1',[e.ref.id]))).rows[0]!;
  assert.deepEqual(row.plan[1].parameters,parameters);
  await assert.rejects(app.withTenant(A,s=>s.query("UPDATE transformacao.notebook_executions SET plan=jsonb_set(plan,'{1,parameters,marker,value}',to_jsonb('tampered'::text)) WHERE execution_id=$1",[e.ref.id])),/imutável/);
  assert.equal(await app.withTenant(A,s=>service.cancelCoordinatedExecution(s,WS,e.ref.id,{subjectId:'ana',subjectKind:'human'},ctx)),null);
  assert.equal(await app.withTenant(A,s=>service.cancelCoordinatedExecution(s,WS,e.ref.id,{subjectId:'bob',subjectKind:'human'},ctx)),false);
  const stopped=(await app.withTenant(A,s=>s.query('SELECT document FROM transformacao.notebook_executions WHERE execution_id=$1',[e.ref.id]))).rows[0]!.document;
  assert.equal((await call('POST',`/v1/notebooks/${doc.ref.id}/executions/${e.ref.id}/advance`,{},head('jb-no-advance',stopped.revision),'bob')).status,409);
});

test('the API preserves the explicit Plotly runtime in the definition and run of the notebook', async () => {
  const runtime = { name: 'python-3.12-data', version: '2' };
  await app.withTenant(A, s => seedCatalogEngine(s, adminContext(A, WS), WS, 'python-data-v2'));
  const created = await call('POST', '/v1/notebooks', {
    name: 'Notebook Plotly', parentId: home, language: 'python', cells, runtime,
  }, head('notebook-plotly'));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body.runtime, runtime);
  const execution = await execute(created.body, 'notebook-plotly-run');
  const runId = execution.cells.find(cell => cell.cellId === 'a')?.run?.id;
  assert.ok(runId);
  const recorded = await db.admin.query("SELECT spec->'runtime' AS runtime FROM fundacao.runs WHERE tenant_id=$1 AND run_id=$2", [A, runId]);
  assert.equal(recorded.rows[0].runtime.id, runtime.name);
  assert.equal(recorded.rows[0].runtime.version, runtime.version);
});

test('Interactive notebook autologging records metrics only on the winning commit', async () => {
  const runtime={name:'python-3.12-ml',version:'1'};
  await app.withTenant(A,s=>seedCatalogEngine(s,adminContext(A,WS),WS,'python-ml'));
  const trainingCell={id:'a',kind:'code',language:'python',source:'from sklearn.linear_model import LinearRegression\nmodel = LinearRegression().fit([[0],[1],[2]],[1,3,5])\nmodel.predict([[3]]).tolist()'};
  const created=await call('POST','/v1/notebooks',{name:'Treino interativo',parentId:home,language:'python',cells:[trainingCell],runtime},head('notebook-autolog'));
  assert.equal(created.status,201,JSON.stringify(created.body));
  const execution=await execute(created.body,'notebook-autolog-run');
  const runId=execution.cells.find(cell=>cell.cellId==='a')?.run?.id;
  assert.ok(runId);
  const payload={...value('previsão'),training:[{estimator:'linear_regression',rows:3,features:1,fitMillis:2,fitIntercept:true,trainingScore:1}]};
  const libs=process.env.DATACUBE_NOTEBOOK_ML_TEST_VOLUME;
  if(libs){
   const root=fileURLToPath(new URL('../../../../',import.meta.url));
   const profile=loadProfiles(root,{libs:'trust'}).find(p=>p.engineId==='python-ml');assert.ok(profile?.libs);
   const profiles=[{...profile,libs:{...profile.libs,dir:libs}}];
   const proxy=createDockerProxy({upstream:{socketPath:process.env.DATACUBE_DOCKER_SOCKET??(process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock')},profiles});
   const scanner=createWorkScanner({connectionString:db.systemUrl});
   const endpoint=await proxy.listen({host:'127.0.0.1',port:0});
   try{
    const events:unknown[]=[];
    const mlRuns={...runs,claim:(...args:Parameters<typeof runs.claim>)=>runs.claim(args[0],args[1],{...args[2],engineId:"python-ml"})};
    const dispatcher=createDispatcher({db:app,runs:mlRuns,scanner,secrets:null,profiles,sandbox:dockerSandbox(createDockerClient(endpoint)),actor,maxParallel:1,results:sink,log:event=>events.push(event)});
    await dispatcher.tick();await dispatcher.idle();
    const result=await call('GET',`/v1/notebooks/${created.body.ref.id}/executions/${execution.ref.id}`);
    assert.equal(result.body.state,'succeeded',JSON.stringify({result:result.body,events}));
   }finally{await scanner.close();await proxy.close();}
  }else{
   const claim=await app.withTenant(A,s=>runs.claim(s,actor,{...ctx,engineId:'python-ml'}));assert.ok(claim);
   assert.equal(claim.run.ref.id,runId);
   await app.withTenant(A,s=>runs.heartbeat(s,actor,WS,claim.run.ref.id,claim.attempt.lease));
   await sink.accept(scopeOf(claim),claim.spec,payload);
   const committed=await complete(claim,payload);assert.equal(committed.run.state,'succeeded');
  }
  assert.equal((await app.withTenant(A,s=>s.query("SELECT * FROM tess.experiment_runs WHERE execution_ref->>'id'=$1",[runId]))).rowCount,0);
  const drain=()=>app.withTenant(A,s=>drainNotebookAutolog(s,service,(...args)=>recordNotebookTraining(tracking,...args),ctx.requestId));
  const jobScanner=createJobScanner({connectionString:db.systemUrl});
  try{assert.ok((await jobScanner.tenants()).includes(A));}finally{await jobScanner.close();}
  await assert.rejects(app.withTenant(A,s=>drainNotebookAutolog(s,service,async()=>{throw new Refusal(503,'dependency_unavailable');},ctx.requestId)),/dependency_unavailable/);
  await drain();await drain();
  const tracked=await app.withTenant(A,s=>s.query<{run_id:string}>('SELECT run_id FROM tess.experiment_runs WHERE execution_ref->>\'id\'=$1',[runId]));
  assert.equal(tracked.rowCount,1);
  const detail=await app.withTenant(A,async s=>unwrap(await tracking.getRun(s,ana(),tracked.rows[0]!.run_id,ctx)));
  assert.equal(detail.run.execution?.ref.id,runId);
  assert.equal(detail.run.state,'FINISHED');
  assert.equal(detail.metrics.find(metric=>metric.key==='training_score')?.value,1);
  assert.ok(detail.params.some(param=>param.key==='rows'&&param.value==='3'));
  await db.admin.query("UPDATE fundacao.idempotency SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND key LIKE 'autolog-notebook-%'",[A]);
  const again=await execute(created.body,'notebook-autolog-again');
  const nextFit=await app.withTenant(A,s=>runs.claim(s,actor,{...ctx,engineId:'python-ml'}));assert.ok(nextFit);
  assert.equal(nextFit.run.ref.id,again.cells[0]!.run?.id);
  await app.withTenant(A,s=>runs.heartbeat(s,actor,WS,nextFit.run.ref.id,nextFit.attempt.lease));
  assert.equal((await complete(nextFit,payload)).run.state,'succeeded');
  await drain();
  const reused=await app.withTenant(A,s=>s.query<{experiment_id:string}>('SELECT experiment_id FROM tess.experiment_runs WHERE execution_ref->>\'id\'=$1',[nextFit.run.ref.id]));
  assert.equal(reused.rows[0]?.experiment_id,detail.run.experiment.id);
  const active=await app.withTenant(A,async s=>unwrap(await tracking.getExperiment(s,ana(),detail.run.experiment.id,ctx)));
  await app.withTenant(A,async s=>unwrap(await tracking.command(s,ana(),active.ref.id,{op:'trash'},active.revision,'autolog-trash',ctx)));
  const replacement=await execute(created.body,'notebook-autolog-recreate');
  const newFit=await app.withTenant(A,s=>runs.claim(s,actor,{...ctx,engineId:'python-ml'}));assert.ok(newFit);
  assert.equal(newFit.run.ref.id,replacement.cells[0]!.run?.id);
  await app.withTenant(A,s=>runs.heartbeat(s,actor,WS,newFit.run.ref.id,newFit.attempt.lease));
  assert.equal((await complete(newFit,payload)).run.state,'succeeded');
  await drain();
  const replaced=await app.withTenant(A,s=>s.query<{experiment_id:string}>("SELECT experiment_id FROM tess.experiment_runs WHERE execution_ref->>'id'=$1",[newFit.run.ref.id]));
  assert.equal(replaced.rowCount,1);
  assert.notEqual(replaced.rows[0]!.experiment_id,active.ref.id);
  const waiting=await execute(created.body,'notebook-autolog-revoked');
  const second=await app.withTenant(A,s=>runs.claim(s,actor,{...ctx,engineId:'python-ml'}));assert.ok(second);
  assert.equal(second.run.ref.id,waiting.cells[0]!.run?.id);
  await app.withTenant(A,s=>runs.heartbeat(s,actor,WS,second.run.ref.id,second.attempt.lease));
  assert.equal((await complete(second,payload)).run.state,'succeeded');
  await app.withTenant(A,async s=>{
   const {revision,name,defaultTimezone,queryLimits,trashRetentionDays,creationPermissions}=await readWorkspaceSettings(s,WS);
   await writeWorkspaceSettings(s,WS,'ana',{name,defaultTimezone,queryLimits,trashRetentionDays,creationPermissions,mlAutologging:false},revision,'autolog-off');
  });
  await drain();
  assert.equal((await app.withTenant(A,s=>s.query('SELECT * FROM tess.experiment_runs WHERE execution_ref->>\'id\'=$1',[second.run.ref.id]))).rowCount,0);
  const third=await execute(created.body,'notebook-autolog-disabled');
  const plan=(await app.withTenant(A,s=>s.query('SELECT plan FROM transformacao.notebook_executions WHERE execution_id=$1',[third.ref.id]))).rows[0]!.plan;
  assert.equal(plan[0].autolog,undefined);
});

test('HTTP: idle pool with live executable occupies the capacity: execution enters queue and idle pool drains (DAT-366)', async () => {
  const limits = {
    DATACUBE_COMPUTE_MEMORY_BYTES: String(512 * 1024 ** 2),
    DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS: '2',
    DATACUBE_MAX_PARALLEL: '2',
  };
  const previous = Object.fromEntries(Object.keys(limits).map(name => [name, process.env[name]]));
  Object.assign(process.env, limits);
  try {
    const python = await db.admin.query(`UPDATE fundacao.compute_pools SET state='stopped', stopped_reason='auto_stop',
      min_processes=0, budget=jsonb_set(budget, '{memoryBytes}', '268435456')
      WHERE tenant_id=$1 AND pool_id='pool-default'`, [B]);
    const duckdb = await db.admin.query(`UPDATE fundacao.compute_pools SET state='ready', min_processes=0, auto_stop_minutes=0,
      budget=jsonb_set(budget, '{memoryBytes}', '536870912') WHERE tenant_id=$1 AND pool_id='pool-duckdb'`, [B]);
    assert.deepEqual([python.rowCount, duckdb.rowCount], [1, 1]);
    await db.admin.query(`INSERT INTO fundacao.compute_processes(tenant_id,workspace_id,process_id,pool_id,worker_id,generation,fingerprint,memory_bytes,state)
      VALUES ($1,$2,'idle-during-notebook','pool-duckdb','test-worker','g1','f',268435456,'ready')`, [B, WS]);
    const homeB = await app.withTenant(B, s => ensureWorkspaceHome(s, WS, {subjectId:'ana', email:'ana@example.invalid'},
      {principal:adminContext(B, WS).actor, requestId:ctx.requestId}));
    const created = await call('POST', '/v1/notebooks', {name:'capacity-retry', parentId:homeB.homeId, language:'python', cells}, head('capacity-create'), 'ana', B);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const doc = created.body as NotebookDocument;
    const path = `/v1/notebooks/${doc.ref.id}/executions`, body = {version:doc.ref.version}, headers = head('capacity-run', doc.revision);
    const accepted = await call('POST', path, body, headers, 'ana', B);
    assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
    const pools = await app.withTenant(B, s => s.query("SELECT pool_id, state FROM fundacao.compute_pools WHERE pool_id IN ('pool-default','pool-duckdb') ORDER BY pool_id"));
    assert.deepEqual(pools.rows.map(p => p.state), ['starting', 'draining']);
    await db.admin.query("UPDATE fundacao.compute_processes SET state='removed' WHERE tenant_id=$1 AND process_id='idle-during-notebook'", [B]);
    assert.equal(accepted.body.cells.find((cell: {cellId:string}) => cell.cellId === 'a')?.state, 'running');
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
