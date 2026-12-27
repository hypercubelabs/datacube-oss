// DAT-248 (JOB-07): Coded notebook task in Git ("Git provider" from the reference) from end to end, against a repository served in
// the test itself (git http-backend in HTTPS behind a CONNECT gateway). The composition is API (apiJobsService): Job saves without
// touch the provider; each execution fixes a commit (all tasks use the same), searches for the code with the Git credentials of the person running
// and the run of the notebook takes exactly the repository code. Refusal: path without notebook, file that is not notebook, hash short,
// The hidden folder "Job checksouts" is outside the tree and the search.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService, ensureWorkspaceHome } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { digest } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createNotebookPublisher, createNotebookResultSink, createNotebooksService } from '@datacube/notebooks';
import { publishPolicy } from '@datacube/policy';
import { createQueriesService, createQueryResultPublisher } from '@datacube/queries';
import { commitKeyOf, createRunsService, getArtifactByDigest, noPublication } from '@datacube/runs';
import type { Claim } from '@datacube/runs';
import { adminContext, seedPythonEngine } from '@datacube/runs/testing';
import { createSearchService } from '@datacube/search';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { buildApp } from '../../src/index.ts';
import type { ApiContext } from '../../src/module.ts';
import { apiJobsService } from '../../src/modules/jobs.ts';
import { createJobGitCheckout } from '../../src/git/job-checkout.ts';
import { startGitServer } from '../fixtures/git-server.ts';

const A = 'dat248j-a', B = 'dat248j-b', WS = 'ws-1';
const TOKEN = 'ghp_jobs_' + randomBytes(12).toString('hex');
const actor = { subjectId: 'svc-dispatcher', workerId: 'dc-dat248-jobs' };
const notebook = (code: string) => `# Datacube notebook source\n${code}\n`;

test('JOB-07: Git notebook searches the code in the provider at the beginning of execution, with the same commit for all tasks', async () => {
  const server = await startGitServer({ auth: { username: 'ana-git', token: TOKEN } });
  server.repo('jobs-code', { 'etl/carga.py': notebook('print("carga v1")'), 'etl/relatorio.py': notebook('print("relatorio v1")'), 'etl/plain.py': 'print("sem cabeçalho")\n',
    'etl/dup.py': notebook('print(1)'), 'etl/dup.sql': '-- Datacube notebook source\nSELECT 1\n', 'README.md': '# Jobs\n' });
  server.git('jobs-code', 'tag', '-a', 'v1', '-m', 'Versão 1', 'main');
  const db = await createTestDb(), app = db.openApp(4), idp = await TestIdp.start();
  const key = randomBytes(32), policy = { versionKey: key }, unexpected: unknown[] = [], ctx = { requestId: 'dat248-jobs' };
  const catalog = createCatalogService({ cursorKey: key, policy, publisher: new FakeSnapshotPublisher() });
  let notebooks!: ReturnType<typeof createNotebooksService>;
  const runs = createRunsService({ policy, publisher: createNotebookPublisher(createQueryResultPublisher(noPublication, { catalog, policy }), () => notebooks) });
  notebooks = createNotebooksService({ catalog, runs, queries: createQueriesService({ catalog, runs, policy }), policy, cursorKey: key });
  const sink = createNotebookResultSink({ db: app, subject: actor.subjectId, runs, service: notebooks });
  const context: ApiContext = { readiness: [], db: app, runs, schedulables: [], secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), gitNetwork: server.network,
    security: { identity: createIdentityService({ config: idp.config() }), policy, catalog, search: createSearchService({ cursorKey: key, policyVersionKey: key }) } } as ApiContext;
  const jobs = apiJobsService(context)!;
  context.jobs = jobs;
  const api = buildApp({ context, onError: e => unexpected.push(e) });
  let serial = 0;
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, who: string | null = 'ana', headers: Record<string, string> = {}, tenant = A) => {
    const token = who ? await idp.token({ sub: who, tenant, workspace: WS, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } }) : null;
    return api.inject({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'idempotency-key': `dat248j-${++serial}`, ...headers }, ...(body === undefined ? {} : { payload: body as object }) });
  };
  try {
    for (const tenant of [A, B]) await app.withTenant(tenant, async s => {
      const admin = adminContext(tenant, WS);
      for (const subjectId of ['ana', 'bob']) await grantMembership(s, admin, { workspaceId: WS, subjectId, subjectKind: 'human', groups: [] });
      await grantMembership(s, admin, { workspaceId: WS, subjectId: actor.subjectId, subjectKind: 'service', groups: [] });
      await seedPythonEngine(s, admin, WS, { maxConcurrentRuns: 4, maxQueuedRuns: 40 });
      for (const subjectId of ['ana', 'bob']) {
        await ensureWorkspaceHome(s, WS, { subjectId, email: `${subjectId}@example.invalid` }, { principal: admin.actor, requestId: 'dat248j' });
        await publishPolicy(s, admin, { policyId: `${subjectId}-notebook`, workspaceId: WS, subject: { kind: 'human', id: subjectId }, resource: { kind: 'notebook' }, operations: ['create'] });
      }
    });
    const claim = async (): Promise<Claim> => {
      const c = await app.withTenant(A, s => runs.claim(s, actor, ctx)); assert.ok(c, 'There\'s a run to run');
      await app.withTenant(A, s => runs.heartbeat(s, actor, WS, c.run.ref.id, c.attempt.lease)); return c;
    };
    // The run takes the cell code (wrapped by the notebook executable) exactly as it is in the repository.
    const runsCode = async (c: Claim, code: string) => {
      const artifact = await app.withTenant(A, s => getArtifactByDigest(s, WS, c.spec.definitionDigest));
      const content = artifact?.content ?? assert.fail('a definição do run tem conteúdo');
      return (JSON.parse(content).source as string).includes(JSON.stringify(code));
    };
    const complete = async (c: Claim) => {
      const payload = { format: 'datacube.notebook.v1' as const, failed: false, outputs: [{ kind: 'text' as const, text: 'ok', truncated: false }] };
      await sink.accept({ tenantId: A, workspaceId: WS, runId: c.run.ref.id, attemptId: c.attempt.id }, c.spec, payload);
      const k = commitKeyOf(c.attempt.id), hash = digest(payload);
      await app.withTenant(A, s => runs.commit(s, actor, WS, c.run.ref.id, { dataset: c.run.ref, expectedSnapshotId: null, newSnapshotId: c.attempt.id, metadataDigest: hash, runId: c.run.ref.id, attemptId: c.attempt.id, fencingToken: c.attempt.lease.fencingToken, idempotencyKey: k, validatedOutputDigest: hash }, { ...ctx, key: k }));
    };
    const gitSource = (reference: { kind: 'branch' | 'tag' | 'commit'; value: string }, repo = 'jobs-code') => ({ provider: 'gitHub', url: server.url(repo), reference });
    const task = (id: string, path: string) => ({ id, kind: 'notebook', notebook: { path, source: 'GIT' } });
    const createJob = async (name: string, source: unknown, tasks: unknown[], who = 'ana') => {
      const r = await call('POST', '/v1/jobs', { name, schedule: null, gitSource: source, tasks }, who); assert.equal(r.statusCode, 201, r.body); return r.json();
    };
    const start = async (job: { ref: { id: string }; revision: number }, who = 'ana') => {
      const r = await call('POST', `/v1/jobs/${job.ref.id}/runs`, {}, who, { 'if-match': `"${job.revision}"` }); assert.equal(r.statusCode < 300, true, r.body); return r.json();
    };
    const runOf = async (job: { ref: { id: string } }, runId: string, who = 'ana') => (await call('GET', `/v1/jobs/${job.ref.id}/runs/${runId}`, undefined, who)).json();
    const main1 = server.git('jobs-code', 'rev-parse', 'main');

    // Save job does not touch the provider (as in reference, code is only sought in execution).
    const before = server.requests.length;
    const job = await createJob('Carga do Git', gitSource({ kind: 'branch', value: 'main' }), [task('carga', '/etl/carga'), task('relatorio', '/etl/relatorio.py')]);
    assert.equal(server.requests.length, before, 'no request from the provider on save');

    // Without credentials the private repository refuses: execution fails with forbidden and nothing is created.
    let run = await runOf(job, (await start(job)).ref.id);
    assert.equal(run.state, 'failed'); assert.equal(run.failureCode, 'forbidden');

    // The ana (Settings › Linked accounts) credentials only goes in the Authorization header of the request to the provider.
    assert.equal((await call('POST', '/v1/git-credentials', { provider: 'gitHub', username: 'ana-git', token: TOKEN })).statusCode, 201);
    const started = await start(job);
    run = await runOf(job, started.ref.id);
    assert.equal(run.state, 'running', JSON.stringify(run));
    assert.equal(run.tasks[0].gitCommit, main1, 'Task run details › Git commit');
    assert.equal(run.tasks[0].execution.kind, 'notebook-execution');
    let c = await claim();
    assert.ok(await runsCode(c, 'print("carga v1")'), 'run executes the search code of the repository');
    // Someone sends a new commit while running runs: the second task remains in the commit set at the beginning.
    const main2 = server.commitRemote('jobs-code', 'main', { 'etl/carga.py': notebook('print("carga v2")'), 'etl/relatorio.py': notebook('print("relatorio v2")') }, 'Versão 2');
    assert.notEqual(main2, main1);
    await complete(c);
    await app.withTenant(A, s => jobs.tick(s, ctx));
    run = await runOf(job, started.ref.id);
    assert.equal(run.tasks[0].state, 'succeeded', JSON.stringify(run.tasks));
    assert.equal(run.tasks[1].gitCommit, main1, 'all execution tasks use the same commit');
    c = await claim();
    assert.ok(await runsCode(c, 'print("relatorio v1")'));
    await complete(c);
    await app.withTenant(A, s => jobs.tick(s, ctx));
    assert.equal((await runOf(job, started.ref.id)).state, 'succeeded');

    // Next execution: commit new and new version of ephemeral notebook with new code.
    const next = await start(job);
    run = await runOf(job, next.ref.id);
    assert.equal(run.tasks[0].gitCommit, main2);
    c = await claim();
    assert.ok(await runsCode(c, 'print("carga v2")'));
    const ephemeral = (await app.withTenant(A, s => s.query<{ asset_id: string; parent_id: string }>("SELECT asset_id,parent_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND kind='notebook' AND name='carga'", [A, WS]))).rows;
    assert.equal(ephemeral.length, 1, 'an ephemeral notebook per task, with a different code version');
    const nb = (await call('GET', `/v1/notebooks/${ephemeral[0]!.asset_id}`)).json();
    assert.equal(nb.ref.version, 'v2');
    assert.equal((await call('GET', `/v1/notebooks/${ephemeral[0]!.asset_id}`, undefined, 'bob')).statusCode, 404, 'only the person who runs reads the ephemeral notebook');
    assert.equal((await call('GET', `/v1/notebooks/${ephemeral[0]!.asset_id}`, undefined, 'ana', {}, B)).statusCode, 404, 'other tenant');

    // Job checkouts is off the Workspace tree and search.
    const hidden = (await app.withTenant(A, s => s.query<{ asset_id: string; parent_id: string | null; workspace_role: string }>("SELECT a.asset_id,a.parent_id,a.workspace_role FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.workspace_role='job_checkouts'", [A, WS]))).rows;
    assert.deepEqual(hidden.map(h => [h.parent_id, h.workspace_role]), [[null, 'job_checkouts']]);
    const tree = await call('GET', '/v1/workspace');
    assert.equal(tree.statusCode, 200); assert.ok(!tree.body.includes(hidden[0]!.asset_id), 'outside the tree');
    const found = await call('GET', '/v1/search?q=carga');
    assert.equal(found.statusCode, 200, found.body); assert.ok(!found.body.includes(ephemeral[0]!.asset_id), 'out of search');

    // Tag noted: commit is the one pointed by tag.
    const tagged = await createJob('Da tag', gitSource({ kind: 'tag', value: 'v1' }), [task('carga', '/etl/carga')]);
    assert.equal((await runOf(tagged, (await start(tagged)).ref.id)).tasks[0].gitCommit, main1);
    // Full commit of an old commit (outside branch tip).
    const pinned = await createJob('Do commit', gitSource({ kind: 'commit', value: main1 }), [task('carga', '/etl/carga')]);
    assert.equal((await runOf(pinned, (await start(pinned)).ref.id)).tasks[0].gitCommit, main1);
    // Short hash that is the tip of a tag solves; that of a commit that is not tip of anything is refused (the search is shallow).
    const short = await createJob('Hash curto da tag', gitSource({ kind: 'commit', value: main1.slice(0, 8) }), [task('carga', '/etl/carga')]);
    assert.equal((await runOf(short, (await start(short)).ref.id)).tasks[0].gitCommit, main1);
    server.commitRemote('jobs-code', 'main', { 'README.md': '# Jobs v3\n' }, 'Versão 3');
    // Refusal: short hash out of tips, path without notebook, .py file without header, ambiguous path, nonexistent branch.
    for (const [name, source, path, code] of [
      ['Hash curto', gitSource({ kind: 'commit', value: main2.slice(0, 8) }), '/etl/carga', 'capability_unsupported'],
      ['Sem notebook', gitSource({ kind: 'branch', value: 'main' }), '/etl/nao-existe', 'not_found'],
      ['Não é notebook', gitSource({ kind: 'branch', value: 'main' }), '/etl/plain', 'capability_unsupported'],
      ['Ambíguo', gitSource({ kind: 'branch', value: 'main' }), '/etl/dup', 'capability_unsupported'],
      ['Branch inexistente', gitSource({ kind: 'branch', value: 'nao-existe' }), '/etl/carga', 'not_found'],
    ] as const) {
      const failing = await createJob(name, source, [task('t', path)]);
      const failed = await runOf(failing, (await start(failing)).ref.id);
      assert.deepEqual([name, failed.state, failed.failureCode], [name, 'failed', code]);
    }
    // bob has no credentials: his execution fails (the token of the ana never serves another person).
    const bobs = await createJob('Do bob', gitSource({ kind: 'branch', value: 'main' }), [task('carga', '/etl/carga')], 'bob');
    assert.equal((await runOf(bobs, (await start(bobs, 'bob')).ref.id, 'bob')).failureCode, 'forbidden');
    assert.equal((await call('GET', `/v1/jobs/${job.ref.id}`, undefined, 'bob')).statusCode, 404, 'bob doesn\'t see the ana job');
    assert.equal((await call('GET', `/v1/jobs/${job.ref.id}`, undefined, 'ana', {}, B)).statusCode, 404, 'other tenant');
    assert.equal((await call('GET', `/v1/jobs/${job.ref.id}`, undefined, null)).statusCode, 401);

    // The token never goes in URL, database outside the vault, audit or receipt; only in the Basic header.
    assert.ok(server.requests.every(r => !r.path.includes(TOKEN)));
    assert.ok(server.requests.some(r => r.authorization === 'Basic ' + Buffer.from(`ana-git:${TOKEN}`).toString('base64')));
    const leaks = await db.admin.query(`SELECT 'audit' AS t FROM fundacao.audit a WHERE row_to_json(a)::text LIKE $1
      UNION ALL SELECT 'receipts' FROM fundacao.idempotency i WHERE row_to_json(i)::text LIKE $1
      UNION ALL SELECT 'attempts' FROM jobs.task_attempts t WHERE row_to_json(t)::text LIKE $1
      UNION ALL SELECT 'runs' FROM jobs.job_runs r WHERE row_to_json(r)::text LIKE $1
      UNION ALL SELECT 'notebooks' FROM transformacao.notebook_versions v WHERE row_to_json(v)::text LIKE $1`, [`%${TOKEN}%`]);
    assert.deepEqual(leaks.rows, []);
    // Each search in the provider is in the job audit (the event content is only the summary; never the token).
    const fetched = await db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND operation='git.job.fetch' AND resource_kind='job'", [A]);
    assert.ok(fetched.rows[0].n >= 4, JSON.stringify(fetched.rows));
  } finally { await api.close(); await idp.stop(); await db.drop(); await server.close(); assert.deepEqual(unexpected, []); }
});

test('JOB-07: without the operator\'s Git network the Git task responds 503 with the motive', async () => {
  const off = createJobGitCheckout({ network: null, credentials: { authFor: async () => null } as never, catalog: {} as never, notebooks: {} as never, policy: { versionKey: randomBytes(32) } });
  await assert.rejects(off.notebook({} as never, { principal: { workspaceId: WS } } as never, { jobId: 'j', runId: 'r', taskId: 't', source: { provider: 'gitHub', url: 'https://git.example.invalid/org/repo.git', reference: { kind: 'branch', value: 'main' } }, path: '/etl/carga', commit: null }, { requestId: 'off' }),
    (e: { status: number; extras?: { message?: string } }) => e.status === 503 && /disabled in this installation/.test(e.extras?.message ?? ''));
});
