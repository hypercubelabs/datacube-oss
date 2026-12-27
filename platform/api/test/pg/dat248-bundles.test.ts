// DAT-248 (WSP-02): bundle (the reference product Asset Bundles) by the workspace screen, end to end in the actual PG: folder with datacube.yml, Validate
// (nothing recorded), Deploy with If-Match of the YAML revision (create, without change, update the same job, other target) and refusals
// (YAML out of supported, nonexistent notebook, unknown target, no If-Match, YAML changed in the middle, other person, other tenant, no login).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureWorkspaceHome, hidden } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { adminContext, seedPythonEngine } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';

const yaml = (extra = '') => `# Bundle de teste
bundle:
  name: vendas_etl

resources:
  jobs:
    carga:
      name: Carga diária
      max_concurrent_runs: 1
      tasks:
        - task_key: etl
          notebook_task:
            notebook_path: ./src/etl.py
            base_parameters:
              dia: "2026-11-02"${extra}

targets:
  dev:
    mode: development
    default: true
  prod:
    mode: production
`;

test('bundle: Validate and Deploy create and update datacube.yml jobs on target, with refusals (DAT-248 WSP-02)', async () => {
  const w = await dat100World();
  try {
    // The bundle job runs Python notebooks: runtime python-3.12 needs to exist in workspace, as in an installation.
    await w.app.withTenant(A, s => seedPythonEngine(s, adminContext(A, WS), WS, { maxConcurrentRuns: 1, maxQueuedRuns: 10 }));
    const created = async (r: Awaited<ReturnType<typeof w.call>>) => { assert.ok(r.statusCode === 201 || r.statusCode === 200, r.body); return r.json(); };
    const folderRef = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'folder', id, version: 'current' });
    const bundle = await created(await w.call('POST', '/v1/folders', { name: 'vendas_etl', parent: folderRef(w.home) }));
    const src = await created(await w.call('POST', '/v1/folders', { name: 'src', parent: folderRef(bundle.ref.id) }));
    await created(await w.call('POST', '/v1/notebooks', { name: 'etl', parentId: src.ref.id, language: 'python', cells: [{ id: 'c1', kind: 'code', language: 'python', source: 'print(1)' }] }));
    const url = `/v1/bundles/${bundle.ref.id}/deploy`;
    const validation = { 'if-match': '*' };

    // Folder without datacube.yml is not bundle.
    let r = await w.call('POST', url, { validateOnly: true }, 'ana', validation);
    assert.equal(r.statusCode, 404, r.body); assert.match(r.json().message, /datacube\.yml/);
    let file = await created(await w.call('POST', '/v1/files', { name: 'datacube.yml', parentId: bundle.ref.id, content: yaml() }));

    // Validate: default target plane (dev), nothing recorded.
    r = await w.call('POST', url, { validateOnly: true }, 'ana', validation);
    assert.equal(r.statusCode, 200, r.body);
    let plan = r.json();
    assert.equal(r.headers.etag, `"${file.ref.id}/${file.revision}"`);
    assert.deepEqual([plan.name, plan.target, plan.mode, plan.targets, plan.validateOnly, plan.fileRevision, plan.deployedAt, plan.operation, plan.shared, plan.runAs], ['vendas_etl', 'dev', 'development', ['dev', 'prod'], true, file.revision, null, 'validate', false, null]);
    assert.deepEqual(plan.resources, [{ key: 'carga', kind: 'job', name: '[dev ana] Carga diária', action: 'create', jobId: null, file: 'datacube.yml', fileId: file.ref.id }]);
    assert.equal((await w.app.withTenant(A, s => s.query('SELECT 1 FROM fundacao.bundle_deployments'))).rowCount, 0, 'Validate does not record');
    assert.equal((await w.call('GET', '/v1/jobs')).json().items.length, 0);

    // Deploy asks If-Match with the validated YAML revision; YAML of another review is 409.
    assert.equal((await w.call('POST', url, {})).statusCode, 400);
    assert.equal((await w.call('POST', url, {}, 'ana', { 'if-match': `"${file.ref.id}/${file.revision + 1}"` })).statusCode, 409);
    for (const [route, body] of [[url, {}], [url.replace('/deploy', '/destroy'), { target: 'dev' }], [url.replace('/deploy', '/resources'), { kind: 'job', name: 'Outro' }]] as const) {
      const refused = await w.call('POST', route, body, 'ana', { 'if-match': `"different-file/${file.revision}"` });
      assert.equal(refused.statusCode, 409, refused.body);
    }
    assert.equal((await w.call('GET', '/v1/jobs')).json().items.length, 0);
    r = await w.call('POST', url, {}, 'ana', { 'if-match': `"${file.ref.id}/${file.revision}"`, 'idempotency-key': 'deploy-1' });
    assert.equal(r.statusCode, 200, r.body);
    const first = r.json();
    assert.equal(first.resources[0].action, 'create'); assert.ok(first.resources[0].jobId); assert.ok(first.deployedAt);
    const jobId = first.resources[0].jobId;
    const job = (await w.call('GET', `/v1/jobs/${jobId}`)).json();
    assert.equal(job.name, '[dev ana] Carga diária');
    assert.deepEqual(job.tasks.map((t: any) => [t.id, t.notebook.path, t.notebook.parameters.dia.value]), [['etl', '/Users/ana@example.invalid/vendas_etl/src/etl', '2026-11-02']]);
    assert.equal(job.maxConcurrentRuns, 1);
    assert.deepEqual((await w.call('POST', url, {}, 'ana', { 'if-match': `"${file.ref.id}/${file.revision}"`, 'idempotency-key': 'deploy-1' })).json(), first, 'replay with the same key');

    // Again, no change: the same job, nothing to update.
    r = await w.call('POST', url, {}, 'ana', { 'if-match': `"${file.ref.id}/${file.revision}"` });
    assert.deepEqual(r.json().resources.map((x: any) => [x.action, x.jobId]), [['unchanged', jobId]]);

    // YAML changes: Validate shows update and Deploy updates the same job.
    r = await w.call('PUT', `/v1/files/${file.ref.id}`, { content: yaml('\n              regiao: BR') }, 'ana', { 'if-match': `"${file.revision}"` });
    assert.equal(r.statusCode, 200, r.body); file = r.json();
    plan = (await w.call('POST', url, { validateOnly: true }, 'ana', validation)).json();
    assert.deepEqual(plan.resources.map((x: any) => [x.action, x.jobId]), [['update', jobId]]);
    r = await w.call('POST', url, {}, 'ana', { 'if-match': `"${file.ref.id}/${file.revision}"` });
    assert.deepEqual(r.json().resources.map((x: any) => [x.action, x.jobId]), [['update', jobId]]);
    const updated = (await w.call('GET', `/v1/jobs/${jobId}`)).json();
    assert.equal(updated.tasks[0].notebook.parameters.regiao.value, 'BR'); assert.ok(updated.revision > job.revision);
    assert.equal((await w.call('GET', '/v1/jobs')).json().items.length, 1, 'no job more');

    // Another target (production): self job, with the name of YAML.
    r = await w.call('POST', url, { target: 'prod' }, 'ana', { 'if-match': `"${file.ref.id}/${file.revision}"` });
    assert.equal(r.statusCode, 200, r.body);
    const prod = r.json();
    assert.deepEqual([prod.mode, prod.shared, prod.resources[0].action, prod.resources[0].name], ['production', true, 'create', 'Carga diária']);
    assert.notEqual(prod.resources[0].jobId, jobId);
    assert.equal((await w.call('POST', url, { target: 'qa', validateOnly: true }, 'ana', validation)).statusCode, 422);

    // YAML refusals, with path and line: unsupported feature or task, tabulation, notebook or .py missing, group, service account and unknown user.
    for (const [content, pattern] of [
      [yaml().replace('resources:\n  jobs:', 'resources:\n  pipelines:\n    p:\n      name: x\n  jobs:'), /resources\.pipelines/],
      [yaml().replace('  name: vendas_etl', '\tname: vendas_etl'), /line 3: Indent with spaces/],
      [yaml().replace('./src/etl.py', './src/nao_existe.py'), /no notebook you can read/],
      [yaml().replace('notebook_task:\n            notebook_path: ./src/etl.py', 'spark_python_task:\n            python_file: ./src/etl.py'), /spark_python_task\.base_parameters" is not supported/],
      [yaml().replace('notebook_task:\n            notebook_path: ./src/etl.py\n            base_parameters:\n              dia: "2026-11-02"', 'spark_python_task:\n            python_file: ./src/etl.py'), /no Python file you can read at \/Users\/ana@example\.invalid\/vendas_etl\/src\/etl\.py/],
      [yaml().replace('notebook_task:\n            notebook_path: ./src/etl.py', 'run_job_task:\n            job_id: "1"'), /run_job_task/],
      [yaml().replace('./src/etl.py', '../../outra/etl.py'), /no notebook you can read at \/Users\/outra\/etl/],
      [yaml() + 'permissions:\n  - level: CAN_VIEW\n    group_name: ninguem\n', /no group named "ninguem"/],
      [yaml() + 'run_as:\n  service_principal_name: sp-nao-existe\n', /no service principal "sp-nao-existe"/],
      [yaml() + 'run_as:\n  user_name: ninguem@example.invalid\n', /no user named "ninguem@example\.invalid"/],
      [yaml().replace('bundle:\n  name: vendas_etl', 'bundle:\n  name: "vendas etl"'), /letters, numbers/],
    ] as const) {
      r = await w.call('PUT', `/v1/files/${file.ref.id}`, { content }, 'ana', { 'if-match': `"${file.revision}"` }); file = r.json();
      r = await w.call('POST', url, { validateOnly: true }, 'ana', validation);
      assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, pattern);
    }

    // Without the Job Scheduler on (DATACUBE_JOBS_SYSTEM_DATABASE_URL), schedule and trigger are refused with motive, never accepted silently.
    r = await w.call('PUT', `/v1/files/${file.ref.id}`, { content: yaml().replace('      max_concurrent_runs: 1', '      max_concurrent_runs: 1\n      schedule:\n        quartz_cron_expression: "0 0 8 * * ?"\n        timezone_id: UTC') }, 'ana', { 'if-match': `"${file.revision}"` }); file = r.json();
    r = await w.call('POST', url, { validateOnly: true }, 'ana', validation);
    assert.equal(r.statusCode, 503, r.body); assert.match(r.json().message, /job scheduler is not turned on/);

    // Permission: bob does not read the ana folder (404); another tenant 404; no login 401. Nothing leaks to another tenant.
    assert.equal((await w.call('POST', url, { validateOnly: true }, 'bob')).statusCode, 404);
    assert.equal((await w.call('POST', url, { validateOnly: true }, 'ana', {}, B)).statusCode, 404);
    assert.equal((await w.call('POST', url, { validateOnly: true }, null)).statusCode, 401);
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT 1 FROM fundacao.bundle_deployments'))).rowCount, 0);
    const rls = (await w.db.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname='bundle_deployments'")).rows[0];
    assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });
  } finally { await w.close(); }
});

// Common round 3 test world: runtime Python, Bob's Home (for user_name) and call shortcuts.
async function bundleWorld(options: { scheduler?: boolean } = {}) {
  const w = await dat100World({}, options);
  await w.app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    await seedPythonEngine(s, ctx, WS, { maxConcurrentRuns: 1, maxQueuedRuns: 10 });
    await ensureWorkspaceHome(s, WS, { subjectId: 'bob', email: 'bob@example.invalid' }, { principal: ctx.actor, requestId: 'r3c' });
  });
  const ok = async (r: Awaited<ReturnType<Dat100World['call']>>, status = [200, 201]) => { assert.ok(status.includes(r.statusCode), `${r.statusCode} ${r.body}`); return r.json(); };
  const folderRef = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'folder', id, version: 'current' });
  const validate = (id: string, target?: string, who = 'ana') => w.call('POST', `/v1/bundles/${id}/deploy`, { validateOnly: true, ...(target ? { target } : {}) }, who, { 'if-match': '*' });
  const deploy = async (id: string, target?: string, who = 'ana') => {
    const checked = await validate(id, target, who);
    await ok(checked);
    return w.call('POST', `/v1/bundles/${id}/deploy`, target ? { target } : {}, who, { 'if-match': String(checked.headers.etag) });
  };
  const file = async (bundleId: string, path: string) => {
    const row = (await w.app.withTenant(A, s => s.query<{ asset_id: string }>(`WITH RECURSIVE t AS (SELECT asset_id, name::text AS path FROM fundacao.assets WHERE parent_id=$1 AND deleted_at IS NULL
      UNION ALL SELECT a.asset_id, t.path || '/' || a.name FROM fundacao.assets a JOIN t ON a.parent_id=t.asset_id WHERE a.deleted_at IS NULL) SELECT asset_id FROM t WHERE path=$2`, [bundleId, path]))).rows[0];
    return row ? ok(await w.call('GET', `/v1/files/${row.asset_id}`)) : null;
  };
  const write = async (bundleId: string, path: string, change: (text: string) => string) => {
    const f = (await file(bundleId, path))!;
    return ok(await w.call('PUT', `/v1/files/${f.ref.id}`, { content: change(f.content) }, 'ana', { 'if-match': `"${f.revision}"` }));
  };
  const share = async (kind: string, id: string, who: string, level: string) => {
    const before = await w.call('GET', `/v1/permissions/${kind}/${id}`);
    return ok(await w.call('PUT', `/v1/permissions/${kind}/${id}`, { changes: [{ principal: { kind: 'human', id: who }, level }] }, 'ana', { 'if-match': String(before.headers.etag) }));
  };
  const grants = async (jobId: string) => (await ok(await w.call('GET', `/v1/permissions/job/${jobId}`))).grants.filter((g: any) => !g.owner).map((g: any) => [g.principal.id, g.level]).sort();
  return { w, ok, folderRef, validate, deploy, file, write, share, grants };
}

test('bundle: Default Python model, include, variables, permissions, run_as and the feature taken from YAML (DAT-248 WSP-02, round 3)', async () => {
  const { w, ok, validate, deploy, file, write, grants } = await bundleWorld();
  try {
    // Create › Bundle with Default Python: folder, datacube.yml, resources/<name>.job.yml and the src/notebook notebook, on a call.
    const create = { parentId: w.home, name: 'vendas', template: 'default-python' };
    let r = await w.call('POST', '/v1/bundles', create, 'ana', { 'idempotency-key': 'criar-vendas' });
    const created = await ok(r, [201]);
    assert.deepEqual([created.folder.name, created.folder.path, created.file.name], ['vendas', '/Users/ana@example.invalid/vendas', 'datacube.yml']);
    assert.match(created.file.content, /include:\n  - resources\/\*\.yml/);
    assert.deepEqual(await ok(await w.call('POST', '/v1/bundles', create, 'ana', { 'idempotency-key': 'criar-vendas' }), [201]), created, 'replay with the same key');
    assert.equal((await w.call('POST', '/v1/bundles', { ...create, template: 'mlops' })).statusCode, 400);
    assert.equal((await w.call('POST', '/v1/bundles', create, 'bob')).statusCode, 404, 'bob doesn\'t create in the Home of the Ana');
    const id = created.folder.ref.id;
    assert.ok(await file(id, 'resources/vendas.job.yml'));

    // Validate: the job of the included file, with the path relative to resources/, and the prefix [dev <user>].
    let plan = await ok(await validate(id));
    const jobFile = (await file(id, 'resources/vendas.job.yml'))!;
    assert.deepEqual(plan.resources, [{ key: 'vendas_job', kind: 'job', name: '[dev ana] vendas_job', action: 'create', jobId: null, file: 'resources/vendas.job.yml', fileId: jobFile.ref.id }]);
    r = await deploy(id);
    const first = await ok(r);
    const jobId = first.resources[0].jobId;
    const job = await ok(await w.call('GET', `/v1/jobs/${jobId}`));
    assert.deepEqual(job.tasks.map((t: any) => [t.id, t.kind, t.notebook.path]), [['notebook_task', 'notebook', '/Users/ana@example.invalid/vendas/src/notebook']]);

    // variables + ${...}, a .py (spark_python_task), permissions (bob with CAN_VIEW) and run_as of the person himself.
    const src = (await w.app.withTenant(A, s => s.query<{ asset_id: string }>("SELECT asset_id FROM fundacao.assets WHERE parent_id=$1 AND name='src'", [id]))).rows[0]!.asset_id;
    await ok(await w.call('POST', '/v1/files', { name: 'run.py', parentId: src, content: 'import sys\\nprint(sys.argv)\\n' }), [201]);
    await write(id, 'datacube.yml', t => t + 'variables:\n  dias:\n    default: 7\npermissions:\n  - level: CAN_VIEW\n    user_name: bob@example.invalid\nrun_as:\n  user_name: ${workspace.current_user.userName}\n');
    await write(id, 'resources/vendas.job.yml', t => t.replace('name: "vendas_job"', 'name: "vendas_job ${bundle.target}"\n      max_concurrent_runs: ${var.dias}') + '        - task_key: script\n          depends_on:\n            - task_key: notebook_task\n          spark_python_task:\n            python_file: ../src/run.py\n            parameters: ["--dias", "${var.dias}"]\n');
    plan = await ok(await validate(id));
    assert.deepEqual([plan.resources[0].action, plan.resources[0].jobId, plan.resources[0].name, plan.runAs], ['update', jobId, '[dev ana] vendas_job dev', { kind: 'human', id: 'ana', name: 'ana@example.invalid' }]);
    await ok(await deploy(id));
    const updated = await ok(await w.call('GET', `/v1/jobs/${jobId}`));
    assert.deepEqual([updated.maxConcurrentRuns, updated.runAs, updated.tasks[1].kind, updated.tasks[1].pythonScript.path, updated.tasks[1].pythonScript.parameters], [7, 'ana', 'python_script', '/Users/ana@example.invalid/vendas/src/run.py', ['--dias', '7']]);
    assert.deepEqual(await grants(jobId), [['bob', 'view']]);
    // Permission came out of YAML: the deploy revokes what the bundle had granted.
    await write(id, 'datacube.yml', t => t.replace('permissions:\n  - level: CAN_VIEW\n    user_name: bob@example.invalid\n', ''));
    assert.equal((await ok(await deploy(id))).resources[0].action, 'update');
    assert.deepEqual(await grants(jobId), []);
    // run_as from another person: only one administrator can; the ana receives refusal with motive, without anything recorded.
    await write(id, 'datacube.yml', t => t.replace('user_name: ${workspace.current_user.userName}', 'user_name: bob@example.invalid'));
    r = await validate(id);
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /you cannot run jobs as "bob@example\.invalid" \(run_as\)/);
    await write(id, 'datacube.yml', t => t.replace(/run_as:\n  user_name: bob@example\.invalid\n/, ''));
    // sql_task and pipeline_task checked in Validate: query and pipeline that do not exist.
    for (const [task, pattern] of [['        - task_key: q\n          depends_on:\n            - task_key: script\n          sql_task:\n            query:\n              query_id: q-nao-existe\n', /no saved query "q-nao-existe"/], ['        - task_key: p\n          depends_on:\n            - task_key: script\n          pipeline_task:\n            pipeline_id: p-nao-existe\n', /query or pipeline of this job does not exist|pipeline/]] as const) {
      const before = (await file(id, 'resources/vendas.job.yml'))!.content;
      await write(id, 'resources/vendas.job.yml', t => t + task);
      r = await validate(id); assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, pattern);
      await write(id, 'resources/vendas.job.yml', () => before);
    }

    // Resource taken from YAML: Validate shows delete and Deploy erases the job, as the deploy of reference.
    await write(id, 'resources/vendas.job.yml', () => 'resources:\n  jobs: {}\n');
    plan = await ok(await validate(id));
    assert.deepEqual(plan.resources.map((x: any) => [x.key, x.action, x.jobId]), [['vendas_job', 'delete', jobId]]);
    await ok(await deploy(id));
    assert.equal((await w.call('GET', `/v1/jobs/${jobId}`)).statusCode, 404);
    assert.deepEqual((await ok(await validate(id))).resources, []);
    assert.equal((await w.app.withTenant(A, s => s.query('SELECT 1 FROM fundacao.bundle_deployments WHERE folder_id=$1', [id]))).rowCount, 0);
  } finally { await w.close(); }
});

test('bundle: legacy file, shared production, Destroy and Add › New job definition and Add existing job, with refusals (DAT-248 WSP-02, round 3)', async (t) => {
  const { w, ok, validate, deploy, file, write, share, grants } = await bundleWorld();
  try {
    // The bundle is in /Shared (the ana writes there; the bob reads) as a team bundle.
    const shared = (await w.app.withTenant(A, async s => {
      const row = (await s.query<{ asset_id: string }>("SELECT asset_id FROM fundacao.assets WHERE workspace_id=$1 AND workspace_role='shared'", [WS])).rows[0]!;
      await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-shared-write', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'folder', id: row.asset_id }, operations: ['read', 'write'] });
      return row.asset_id;
    }));
    // Old Bundle (without including): Add save resources/<key>.job.yml and include databricks.yml.
    const bundle = await ok(await w.call('POST', '/v1/folders', { name: 'b', parent: { tenantId: A, workspaceId: WS, kind: 'folder', id: shared, version: 'current' } }), [201]);
    const id = bundle.ref.id;
    let yml = await ok(await w.call('POST', '/v1/files', { name: 'databricks.yml', parentId: id, content: 'bundle:\n  name: b\n\nresources:\n  jobs: {}\n\ntargets:\n  dev:\n    mode: development\n    default: true\n  prod:\n    mode: production\n' }), [201]);
    const add = (body: unknown, revision: number, who = 'ana', key?: string) => w.call('POST', `/v1/bundles/${id}/resources`, body, who, { 'if-match': `"${revision}"`, ...(key ? { 'idempotency-key': key } : {}) });
    const legacyPlan = await ok(await w.call('POST', `/v1/bundles/${id}/deploy`, { validateOnly: true }));
    assert.equal(legacyPlan.fileRevision, yml.revision);
    let r = await add({ kind: 'job', name: 'Relatório semanal' }, yml.revision);
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /has no notebook yet/);
    await ok(await w.call('POST', '/v1/notebooks', { name: 'etl', parentId: id, language: 'python', cells: [{ id: 'c1', kind: 'code', language: 'python', source: 'print(1)' }] }), [201]);
    assert.equal((await add({ kind: 'job', name: 'Relatório semanal' }, yml.revision + 5)).statusCode, 409, 'If-Match of another revision');
    assert.equal((await w.call('POST', `/v1/bundles/${id}/resources`, { kind: 'job', name: 'x' }, 'ana', {})).statusCode, 400, 'without If-Match');
    const added = await ok(await add({ kind: 'job', name: 'Relatório semanal' }, yml.revision, 'ana', 'add-1'), [201]);
    assert.deepEqual([added.resource.key, added.resource.action, added.file.name, added.bound, added.bundleFile.revision], ['Relat_rio_semanal', 'create', 'Relat_rio_semanal.job.yml', [], yml.revision + 1]);
    assert.deepEqual([added.bundleFile.ref.id, added.bundleFile.name], [yml.ref.id, 'databricks.yml']);
    assert.match(added.bundleFile.content, /include:\n  - resources\/\*\.yml\n$/);
    assert.match(added.file.content, /notebook_path: "\.\.\/etl"/);
    const repeat = () => add({ kind: 'job', name: 'Relatório semanal' }, yml.revision, 'ana', 'add-1');
    assert.deepEqual(await ok(await repeat(), [201]), added, 'the revision of the previous application still allows the same receipt to be returned');
    // The catalog may refuse to read after Add. The receipt cannot return the recorded content.
    let hiddenId: string | undefined;
    const readFolder = w.catalog.readWorkspaceFolder.bind(w.catalog);
    const readAsset = w.catalog.getAsset.bind(w.catalog);
    const folderRead = t.mock.method(w.catalog, 'readWorkspaceFolder',
      (...args: Parameters<typeof readFolder>) => args[2] === hiddenId ? Promise.resolve(hidden()) : readFolder(...args));
    const assetRead = t.mock.method(w.catalog, 'getAsset',
      (...args: Parameters<typeof readAsset>) => args[2] === hiddenId ? Promise.resolve(hidden()) : readAsset(...args));
    try {
      for (const unavailable of [id, added.bundleFile.ref.id, added.file.ref.id]) {
        hiddenId = unavailable;
        const refused = await repeat();
        assert.equal(refused.statusCode, 404, refused.body);
        assert.equal(refused.json().code, 'not_found');
        assert.equal('file' in refused.json() || 'bundleFile' in refused.json(), false);
      }
    } finally {
      folderRead.mock.restore();
      assetRead.mock.restore();
    }
    assert.deepEqual(await ok(await repeat(), [201]), added, 'restored read returns the same receipt');
    assert.equal((await file(id, 'databricks.yml'))!.revision, added.bundleFile.revision, 'the repetition does not record another review');
    yml = added.bundleFile;
    assert.equal((await add({ kind: 'job', name: 'Relatório semanal' }, yml.revision)).statusCode, 409, 'key already exists');
    let plan = await ok(await validate(id));
    assert.deepEqual(plan.resources.map((x: any) => [x.key, x.action, x.file]), [['Relat_rio_semanal', 'create', 'resources/Relat_rio_semanal.job.yml']]);

    // Production: shared deployment. The ana deploys; the bob (reads the folder) does not update without Can Manage in the job.
    let prod = await ok(await deploy(id, 'prod'));
    const prodJob = prod.resources[0].jobId;
    assert.deepEqual([prod.shared, prod.resources[0].name], [true, 'Relatório semanal']);
    await share('folder', id, 'bob', 'view');
    r = await validate(id, 'prod', 'bob');
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /is not shared with you; ask its owner for Can Manage/);
    // With CAN_MANAGE in YAML, the bob sees the same deployment and updates the same job (does not create another).
    await write(id, 'databricks.yml', t => t + 'permissions:\n  - level: CAN_MANAGE\n    user_name: bob@example.invalid\n');
    await ok(await deploy(id, 'prod'));
    assert.deepEqual(await grants(prodJob), [['bob', 'manage']]);
    plan = await ok(await validate(id, 'prod', 'bob'));
    assert.deepEqual(plan.resources.map((x: any) => [x.action, x.jobId]), [['unchanged', prodJob]]);
    await write(id, 'resources/Relat_rio_semanal.job.yml', t => t.replace('name: "Relatório semanal"', 'name: "Relatório semanal"\n      description: "Toda segunda"'));
    prod = await ok(await deploy(id, 'prod', 'bob'));
    assert.deepEqual(prod.resources.map((x: any) => [x.action, x.jobId]), [['update', prodJob]]);
    assert.equal((await ok(await w.call('GET', `/v1/jobs/${prodJob}`))).description, 'Toda segunda');
    // In development each person has his copy: the dev of the ana is not the shared job.
    const dev = await ok(await deploy(id));
    assert.notEqual(dev.resources[0].jobId, prodJob); assert.equal(dev.resources[0].name, '[dev ana] Relatório semanal');

    // Add existing job: the existing job becomes feature and, with update development, dev deploy updates ESSE job.
    const nbPath = '/Shared/b/etl';
    const existing = await ok(await w.call('POST', '/v1/jobs', { name: 'Carga antiga', schedule: null, maxConcurrentRuns: 2, tasks: [{ id: 'etl', kind: 'notebook', notebook: { path: nbPath } }] }), [201]);
    const bobJob = await ok(await w.call('POST', '/v1/jobs', { name: 'Do bob', schedule: null, tasks: [{ id: 'etl', kind: 'notebook', notebook: { path: nbPath } }] }, 'bob'), [201]);
    yml = (await file(id, 'databricks.yml'))!;
    assert.equal((await add({ kind: 'job', jobId: bobJob.ref.id, update: 'development' }, yml.revision)).statusCode, 404, 'job that the ana doesn\'t read');
    assert.equal((await add({ kind: 'job', jobId: existing.ref.id }, yml.revision)).statusCode, 400, 'no update');
    const bound = await ok(await add({ kind: 'job', jobId: existing.ref.id, update: 'development' }, yml.revision), [201]);
    assert.deepEqual([bound.resource.key, bound.resource.action, bound.resource.jobId, bound.bound], ['Carga_antiga', 'update', existing.ref.id, ['dev']]);
    assert.match(bound.file.content, /notebook_path: "\/Workspace\/Shared\/b\/etl"/);
    plan = await ok(await validate(id));
    assert.deepEqual(plan.resources.map((x: any) => [x.key, x.action, x.jobId === existing.ref.id]), [['Carga_antiga', 'update', true], ['Relat_rio_semanal', 'unchanged', false]]);
    await ok(await deploy(id));
    const after = await ok(await w.call('GET', `/v1/jobs/${existing.ref.id}`));
    assert.deepEqual([after.name, after.maxConcurrentRuns], ['[dev ana] Carga antiga', 2]);

    // Dev destroy: erases the jobs of the ana in dev (the shared prod stays); without If-Match is 400 and with another revision, 409.
    yml = (await file(id, 'databricks.yml'))!;
    assert.equal((await w.call('POST', `/v1/bundles/${id}/destroy`, { target: 'dev' }, 'ana', {})).statusCode, 400);
    assert.equal((await w.call('POST', `/v1/bundles/${id}/destroy`, { target: 'dev' }, 'ana', { 'if-match': `"${yml.revision + 1}"` })).statusCode, 409);
    const destroyed = await ok(await w.call('POST', `/v1/bundles/${id}/destroy`, { target: 'dev' }, 'ana', { 'if-match': `"${yml.revision}"` }));
    assert.deepEqual([destroyed.operation, destroyed.resources.map((x: any) => x.action).sort()], ['destroy', ['delete', 'delete']]);
    assert.equal((await w.call('GET', `/v1/jobs/${existing.ref.id}`)).statusCode, 404);
    assert.equal((await w.call('GET', `/v1/jobs/${prodJob}`)).statusCode, 200);
    assert.equal((await ok(await validate(id))).resources.every((x: any) => x.action === 'create'), true);
    // Another person without access to the folder, another tenant and without login.
    assert.equal((await w.call('POST', `/v1/bundles/${id}/destroy`, { target: 'prod' }, 'ana', { 'if-match': `"${yml.revision}"` }, B)).statusCode, 404);
    assert.equal((await w.call('POST', `/v1/bundles/${id}/resources`, { kind: 'job', name: 'x' }, null, { 'if-match': `"${yml.revision}"` })).statusCode, 401);
    // bob (Can Manage by YAML) destroys the shared prod deployment.
    const prodGone = await ok(await w.call('POST', `/v1/bundles/${id}/destroy`, { target: 'prod' }, 'bob', { 'if-match': `"${yml.revision}"` }));
    assert.deepEqual(prodGone.resources.map((x: any) => [x.action, x.jobId]), [['delete', prodJob]]);
    assert.equal((await w.call('GET', `/v1/jobs/${prodJob}`)).statusCode, 404);
    assert.equal((await w.app.withTenant(A, s => s.query('SELECT 1 FROM fundacao.bundle_deployments WHERE folder_id=$1', [id]))).rowCount, 0);
    await ok(await w.call('POST', '/v1/files', { name: 'datacube.yml', parentId: id, content: 'bundle:\n  name: b\n' }), [201]);
    r = await validate(id);
    assert.equal(r.statusCode, 409, r.body);
    assert.match(r.json().message, /two bundle configuration files/);
  } finally { await w.close(); }
});

test('bundle: schedule, trigger, tags and depends_on on the job; Add existing job with schedule, trigger, warnings and Git (DAT-248 WSP-02, round 4)', async () => {
  const { w, ok, validate, deploy, file, write } = await bundleWorld({ scheduler: true });
  try {
    const id = (await ok(await w.call('POST', '/v1/bundles', { parentId: w.home, name: 'agenda', template: 'default-python' }), [201])).folder.ref.id;
    // Agenda Quartz in the chosen spindle, tags and warnings: in development job is born with dev tag and paused schedule, as in reference.
    await write(id, 'resources/agenda.job.yml', t => t.replace('      tasks:', '      schedule:\n        quartz_cron_expression: "0 30 8 ? * MON-FRI"\n        timezone_id: America/Sao_Paulo\n      tags:\n        equipe: dados\n      notification_settings:\n        no_alert_for_skipped_runs: true\n      tasks:'));
    let plan = await ok(await validate(id));
    assert.deepEqual(plan.resources.map((x: any) => x.action), ['create']);
    const dev = await ok(await deploy(id));
    const devId = dev.resources[0].jobId;
    let job = await ok(await w.call('GET', `/v1/jobs/${devId}`));
    const tagsOf = async (jobId: string) => (await ok(await w.call('GET', `/v1/tags/job/${jobId}`))).tags.map((t: any) => [t.key, t.value ?? '']);
    assert.deepEqual([job.schedule, job.trigger ?? null, job.scheduleState, job.notifications, await tagsOf(devId)], [{ cron: '30 8 * * 1-5', timezone: 'America/Sao_Paulo' }, null, 'paused', { noAlertForSkipped: true }, [['equipe', 'dados'], ['dev', 'ana']]]);
    assert.deepEqual((await ok(await validate(id))).resources.map((x: any) => x.action), ['unchanged'], 'the break of the deploy does not turn change');
    // Production: YAML name and tags, active schedule.
    const prod = await ok(await deploy(id, 'prod'));
    job = await ok(await w.call('GET', `/v1/jobs/${prod.resources[0].jobId}`));
    assert.deepEqual([job.name, job.scheduleState, await tagsOf(prod.resources[0].jobId)], ['agenda_job', 'active', [['equipe', 'dados']]]);
    // pause_status: UNPAUSED also connects the agenda in development; the same job is updated.
    await write(id, 'resources/agenda.job.yml', t => t.replace('timezone_id: America/Sao_Paulo', 'timezone_id: America/Sao_Paulo\n        pause_status: UNPAUSED'));
    assert.deepEqual((await ok(await deploy(id))).resources.map((x: any) => [x.action, x.jobId]), [['update', devId]]);
    assert.equal((await ok(await w.call('GET', `/v1/jobs/${devId}`))).scheduleState, 'active');
    // periodic trigger instead of the agenda; a second task with depends_on runs after the first.
    await write(id, 'resources/agenda.job.yml', t => t.replace(/      schedule:\n(.*\n){3}/, '      trigger:\n        periodic:\n          interval: 2\n          unit: DAYS\n')
      + '        - task_key: depois\n          depends_on:\n            - task_key: notebook_task\n          notebook_task:\n            notebook_path: ../src/notebook\n');
    await ok(await deploy(id));
    job = await ok(await w.call('GET', `/v1/jobs/${devId}`));
    assert.deepEqual([job.schedule, job.trigger, job.scheduleState, job.tasks.map((t: any) => t.id)], [null, { kind: 'periodic', interval: 2, unit: 'days' }, 'paused', ['notebook_task', 'depois']]);
    // Change made outside the bundle (Tags by job page): Validate shows update and Deploy returns to YAML, as in reference.
    const tagged = await ok(await w.call('GET', `/v1/tags/job/${devId}`));
    await ok(await w.call('PUT', `/v1/tags/job/${devId}`, { tags: [{ key: 'outra' }] }, 'ana', { 'if-match': `"${tagged.revision}"` }));
    assert.deepEqual((await ok(await validate(id))).resources.map((x: any) => x.action), ['update']);
    await ok(await deploy(id));
    assert.deepEqual(await tagsOf(devId), [['equipe', 'dados'], ['dev', 'ana']]);
    // Change in job definition (by job route): also returns to YAML.
    job = await ok(await w.call('GET', `/v1/jobs/${devId}`));
    await ok(await w.call('PUT', `/v1/jobs/${devId}`, { name: 'Outro nome', schedule: null, trigger: job.trigger, tasks: job.tasks }, 'ana', { 'if-match': `"${job.revision}"` }));
    assert.deepEqual((await ok(await validate(id))).resources.map((x: any) => x.action), ['update']);
    await ok(await deploy(id));
    assert.equal((await ok(await w.call('GET', `/v1/jobs/${devId}`))).name, '[dev ana] agenda_job');
    // Key refusals: unknown spindle, depends_on parallel.
    const before = (await file(id, 'resources/agenda.job.yml'))!.content;
    for (const [change, pattern] of [
      [(t: string) => t.replace(/      trigger:\n(.*\n){3}/, '      schedule:\n        quartz_cron_expression: "0 0 8 * * ?"\n        timezone_id: Marte/Olimpo\n'), /"Marte\/Olimpo" is not a time zone ID/],
      [(t: string) => t.replace('            - task_key: notebook_task\n', '').replace('          depends_on:\n', ''), /run one after another in this installation/],
    ] as const) {
      await write(id, 'resources/agenda.job.yml', change);
      const r = await validate(id); assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, pattern);
      await write(id, 'resources/agenda.job.yml', () => before);
    }

    // Add existing job with paused schedule, Git settings (git notebook) and notification_settings: YAML describes everything and the prod deploy updates ESSE job.
    const nb = '/Users/ana@example.invalid/agenda/src/notebook';
    const existing = await ok(await w.call('POST', '/v1/jobs', { name: 'Carga do Git', schedule: { cron: '0 6 * * *', timezone: 'UTC' }, notifications: { noAlertForCanceled: true },
      gitSource: { provider: 'gitHub', url: 'https://github.com/example/etl', reference: { kind: 'branch', value: 'main' } },
      tasks: [{ id: 'git', kind: 'notebook', notebook: { path: '/notebooks/etl', source: 'GIT' } }, { id: 'local', kind: 'notebook', notebook: { path: nb }, retries: { max: 2, minIntervalSeconds: 60, retryOnTimeout: false } }] }), [201]);
    const paused = await ok(await w.call('POST', `/v1/jobs/${existing.ref.id}/pause`, {}, 'ana', { 'if-match': `"${existing.revision}"` }));
    assert.equal(paused.scheduleState, 'paused');
    const existingTags = await ok(await w.call('GET', `/v1/tags/job/${existing.ref.id}`));
    await ok(await w.call('PUT', `/v1/tags/job/${existing.ref.id}`, { tags: [{ key: 'origem', value: 'git' }] }, 'ana', { 'if-match': `"${existingTags.revision}"` }));
    const yml = (await file(id, 'datacube.yml'))!;
    const added = await ok(await w.call('POST', `/v1/bundles/${id}/resources`, { kind: 'job', jobId: existing.ref.id, update: 'production' }, 'ana', { 'if-match': `"${yml.ref.id}/${yml.revision}"` }), [201]);
    assert.deepEqual([added.resource.key, added.bound], ['Carga_do_Git', ['prod']]);
    for (const line of ['quartz_cron_expression: "0 0 6 * * ?"', 'timezone_id: "UTC"', 'pause_status: PAUSED', '"origem": "git"', 'no_alert_for_canceled_runs: true', 'git_branch: "main"', 'notebook_path: "notebooks/etl"', 'source: GIT', '- task_key: local\n          depends_on:\n            - task_key: git', 'max_retries: 2', 'min_retry_interval_millis: 60000'])
      assert.ok(added.file.content.includes(line), `${line}\n${added.file.content}`);
    plan = await ok(await validate(id, 'prod'));
    assert.deepEqual(plan.resources.find((x: any) => x.key === 'Carga_do_Git').jobId, existing.ref.id);
    await ok(await deploy(id, 'prod'));
    const after = await ok(await w.call('GET', `/v1/jobs/${existing.ref.id}`));
    assert.deepEqual([after.name, after.schedule, after.scheduleState, await tagsOf(existing.ref.id), after.gitSource.reference, after.notifications, after.tasks.map((t: any) => [t.id, t.notebook.source ?? 'WORKSPACE'])],
      ['Carga do Git', { cron: '0 6 * * *', timezone: 'UTC' }, 'paused', [['origem', 'git']], { kind: 'branch', value: 'main' }, { noAlertForCanceled: true }, [['git', 'GIT'], ['local', 'WORKSPACE']]]);
    // Without Can Manage on the job, the bob does not connect the ana job to a bundle (404: the job is neither his nor shared).
    assert.equal((await w.call('POST', `/v1/bundles/${id}/resources`, { kind: 'job', jobId: existing.ref.id, update: 'production' }, 'bob', { 'if-match': `"${yml.ref.id}/${yml.revision}"` })).statusCode, 404);
  } finally { await w.close(); }
});

test('bundle: job page implanted by a bundle: warning, development editing that returns to YAML, locked production and Disconnect from source (DAT-248 WSP-02, round 4)', async () => {
  const { w, ok, validate, deploy, file, write, share } = await bundleWorld();
  try {
    const id = (await ok(await w.call('POST', '/v1/bundles', { parentId: w.home, name: 'edita', template: 'default-python' }), [201])).folder.ref.id;
    // Variable and comment name: they look like they do when another part of the job changes by page.
    await write(id, 'datacube.yml', t => t.replace('targets:', 'variables:\n  prefixo:\n    default: Edita\n\ntargets:'));
    await write(id, 'resources/edita.job.yml', t => t.replace('name: "edita_job"', 'name: ${var.prefixo} job # nome do job'));
    const devId = (await ok(await deploy(id))).resources[0].jobId, yml = (await file(id, 'resources/edita.job.yml'))!;
    let link = await ok(await w.call('GET', `/v1/bundles/jobs/${devId}`));
    assert.deepEqual(link, { jobId: devId, bundle: { folderId: id, name: 'edita', target: 'dev', mode: 'development', resourceKey: 'edita_job', file: 'resources/edita.job.yml', fileId: yml.ref.id, editMode: 'UI_LOCKED', writesYaml: true, deployedAt: link.bundle.deployedAt } });
    assert.equal((await w.call('GET', `/v1/bundles/jobs/${devId}`, undefined, 'bob')).statusCode, 404, 'job that is not shared: 404');
    assert.equal((await w.call('GET', `/v1/bundles/jobs/${devId}`, undefined, null)).statusCode, 401);

    // Development of the person: the new parameter of the task returns to YAML; the name with the variable and the comment stay.
    let job = await ok(await w.call('GET', `/v1/jobs/${devId}`));
    const tasks = job.tasks.map((t: any) => ({ ...t, notebook: { ...t.notebook, parameters: { dia: { type: 'string', value: 'hoje' } } } }));
    job = await ok(await w.call('PUT', `/v1/jobs/${devId}`, { name: job.name, schedule: null, tasks }, 'ana', { 'if-match': `"${job.revision}"` }));
    let r = await w.call('POST', `/v1/bundles/jobs/${devId}/yaml`, undefined, 'ana', { 'if-match': `"${job.revision - 1}"` });
    assert.equal(r.statusCode, 409, 'old job review');
    assert.equal((await w.call('POST', `/v1/bundles/jobs/${devId}/yaml`, undefined, 'ana')).statusCode, 400, 'without If-Match');
    const back = await ok(await w.call('POST', `/v1/bundles/jobs/${devId}/yaml`, undefined, 'ana', { 'if-match': `"${job.revision}"` }));
    assert.equal(back.changed, true);
    assert.match(back.file.content, /name: \$\{var\.prefixo\} job # nome do job\n/);
    assert.match(back.file.content, /base_parameters:\n {14}"dia": "hoje"\n/);
    assert.match(back.file.content, /notebook_path: "\.\.\/src\/notebook"/, 'path relative to file folder');
    // Again, no change: YAML already says the same.
    assert.equal((await ok(await w.call('POST', `/v1/bundles/jobs/${devId}/yaml`, undefined, 'ana', { 'if-match': `"${job.revision}"` }))).changed, false);
    // The following deploy writes the job by the new YAML; then nothing to implant.
    assert.deepEqual((await ok(await validate(id))).resources.map((x: any) => x.action), ['update']);
    await ok(await deploy(id));
    job = await ok(await w.call('GET', `/v1/jobs/${devId}`));
    assert.deepEqual([job.name, job.tasks[0].notebook.parameters], ['[dev ana] Edita job', { dia: { type: 'string', value: 'hoje' } }]);
    assert.deepEqual((await ok(await validate(id))).resources.map((x: any) => x.action), ['unchanged']);

    // Production: locked (UI_LOCKED) and editing never returns to YAML, as in the reference.
    const prodId = (await ok(await deploy(id, 'prod'))).resources[0].jobId;
    link = await ok(await w.call('GET', `/v1/bundles/jobs/${prodId}`));
    assert.deepEqual([link.bundle.mode, link.bundle.target, link.bundle.editMode, link.bundle.writesYaml], ['production', 'prod', 'UI_LOCKED', false]);
    let prod = await ok(await w.call('GET', `/v1/jobs/${prodId}`));
    r = await w.call('POST', `/v1/bundles/jobs/${prodId}/yaml`, undefined, 'ana', { 'if-match': `"${prod.revision}"` });
    assert.equal(r.statusCode, 409); assert.match(r.json().message, /production mode/);
    // Disconnect from source: no job access 404, only Can View 403, Can Manage releases (EDITABLE).
    assert.equal((await w.call('POST', `/v1/bundles/jobs/${prodId}/disconnect`, undefined, 'bob', { 'if-match': `"${prod.revision}"` })).statusCode, 404);
    await share('job', prodId, 'bob', 'view');
    prod = await ok(await w.call('GET', `/v1/jobs/${prodId}`));
    assert.equal((await ok(await w.call('GET', `/v1/bundles/jobs/${prodId}`, undefined, 'bob'))).bundle.writesYaml, false);
    assert.equal((await w.call('POST', `/v1/bundles/jobs/${prodId}/disconnect`, undefined, 'bob', { 'if-match': `"${prod.revision}"` })).statusCode, 403);
    assert.equal((await w.call('POST', `/v1/bundles/jobs/${prodId}/disconnect`, undefined, 'ana')).statusCode, 400, 'without If-Match');
    link = await ok(await w.call('POST', `/v1/bundles/jobs/${prodId}/disconnect`, undefined, 'ana', { 'if-match': `"${prod.revision}"` }));
    assert.equal(link.bundle.editMode, 'EDITABLE');
    // The next deploy, even without change, locks again.
    assert.deepEqual((await ok(await deploy(id, 'prod'))).resources.map((x: any) => x.action), ['unchanged']);
    assert.equal((await ok(await w.call('GET', `/v1/bundles/jobs/${prodId}`))).bundle.editMode, 'UI_LOCKED');
    // Disconnected in development: the edition stops returning to YAML.
    job = await ok(await w.call('GET', `/v1/jobs/${devId}`));
    await ok(await w.call('POST', `/v1/bundles/jobs/${devId}/disconnect`, undefined, 'ana', { 'if-match': `"${job.revision}"` }));
    assert.equal((await ok(await w.call('GET', `/v1/bundles/jobs/${devId}`))).bundle.writesYaml, false);
    assert.equal((await w.call('POST', `/v1/bundles/jobs/${devId}/yaml`, undefined, 'ana', { 'if-match': `"${job.revision}"` })).statusCode, 409);
    const audit = (await w.app.withTenant(A, s => s.query<{ operation: string }>("SELECT operation FROM fundacao.audit WHERE operation LIKE 'bundle.job.%' ORDER BY operation"))).rows.map(x => x.operation);
    assert.deepEqual([...new Set(audit)], ['bundle.job.disconnect', 'bundle.job.yaml']);
  } finally { await w.close(); }
});

test('bundle: resources.pipelines turns ETL pipeline from Datacube (.sql and .py files, columns, dependencies) and the task uses ${resources.pipelines.<chave>.id} (DAT-248 WSP-02, round 4)', async () => {
  const { w, ok, validate, deploy, file, write, folderRef } = await bundleWorld();
  try {
    await w.app.withTenant(A, async s => { for (const kind of ['pipeline', 'runtime']) await publishPolicy(s, adminContext(A, WS), { policyId: `bundle-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind }, operations: ['create', 'read', 'write', 'execute', ...(kind === 'pipeline' ? ['delete'] : [])] }); });
    await ok(await w.call('POST', '/v1/catalogs', { name: 'vendas' }), [201]);
    await ok(await w.call('POST', '/v1/catalogs/vendas/schemas', { name: 'bronze' }), [201]);
    const id = (await ok(await w.call('POST', '/v1/bundles', { parentId: w.home, name: 'etl', template: 'empty' }), [201])).folder.ref.id;
    const folder = async (name: string, parent: string) => (await ok(await w.call('POST', '/v1/folders', { name, parent: folderRef(parent) }), [201])).ref.id;
    const put = (name: string, parentId: string, content: string) => w.call('POST', '/v1/files', { name, parentId, content });
    const resources = await folder('resources', id), src = await folder('src', id), transformations = await folder('transformations', src);
    await ok(await put('brutos.sql', transformations, '-- Pedidos brutos\nCREATE OR REFRESH MATERIALIZED VIEW brutos (id BIGINT NOT NULL, nome STRING, valor DECIMAL(18,2)) AS\nSELECT 1 AS id, \'a\' AS nome, 10.5 AS valor;\n'), [201]);
    await ok(await put('limpos.sql', transformations, 'SELECT id, nome, valor FROM brutos WHERE nome IS NOT NULL'), [201]);
    await ok(await put('soma.py', transformations, 'from pyspark import pipelines as dp\n\n\n@dp.table(schema="total BIGINT")\ndef soma():\n    return [{"total": len(list(dp.read("limpos")))}]\n'), [201]);
    await ok(await put('etl.pipeline.yml', resources, 'resources:\n  pipelines:\n    etl:\n      name: ETL de vendas\n      catalog: vendas\n      schema: bronze\n      serverless: true\n      libraries:\n        - glob:\n            include: ../src/transformations/**\n\n  jobs:\n    carga:\n      name: Carga\n      tasks:\n        - task_key: atualiza\n          pipeline_task:\n            pipeline_id: ${resources.pipelines.etl.id}\n'), [201]);

    // Validate: the pipeline and job to create; nothing recorded.
    let plan = await ok(await validate(id));
    assert.deepEqual(plan.resources.map((r: any) => [r.kind, r.key, r.action, r.name]), [['pipeline', 'etl', 'create', '[dev ana] ETL de vendas'], ['job', 'carga', 'create', '[dev ana] Carga']]);
    const dev = await ok(await deploy(id));
    const pipelineId = dev.resources[0].pipelineId, jobId = dev.resources[1].jobId;
    assert.ok(pipelineId && jobId);
    const pipeline = await ok(await w.call('GET', `/v1/declarative-pipelines/${pipelineId}`));
    const d = pipeline.definition;
    assert.deepEqual([d.name, d.catalog, d.schema, d.mode], ['[dev ana] ETL de vendas', 'vendas', 'bronze', 'triggered']);
    assert.deepEqual(d.sources.map((x: any) => [x.name, x.language ?? 'sql', x.dependsOn, x.outputSchema.columns.map((c: any) => `${c.name}:${c.type}`).join(',')]), [
      ['brutos', 'sql', [], 'id:integer,nome:string,valor:decimal'],
      ['limpos', 'sql', ['brutos'], 'id:integer,nome:string,valor:decimal'],
      ['soma', 'python', ['limpos'], 'total:integer'],
    ]);
    assert.match(d.sources[0].sql, /^SELECT 1 AS id/, 'CREATE MATERIALIZED VIEW turns the SELECT from the table');
    const job = await ok(await w.call('GET', `/v1/jobs/${jobId}`));
    assert.deepEqual(job.tasks.map((t: any) => [t.id, t.pipeline.pipelineId]), [['atualiza', pipelineId]], 'the task uses the implanted pipeline');
    assert.deepEqual((await ok(await validate(id))).resources.map((r: any) => r.action), ['unchanged', 'unchanged']);
    // File changed: same pipeline is updated; job stays.
    await write(id, 'src/transformations/limpos.sql', t => t.replace('IS NOT NULL', "<> ''"));
    plan = await ok(await deploy(id));
    assert.deepEqual(plan.resources.map((r: any) => [r.key, r.action, r.pipelineId ?? r.jobId]), [['etl', 'update', pipelineId], ['carga', 'unchanged', jobId]]);
    assert.match((await ok(await w.call('GET', `/v1/declarative-pipelines/${pipelineId}`))).definition.sources[1].sql, /<> ''/);

    // You refuse with the file and motive.
    const yml = (await file(id, 'resources/etl.pipeline.yml'))!;
    const refused = async (change: (t: string) => string, pattern: RegExp) => {
      await write(id, 'resources/etl.pipeline.yml', change);
      const r = await validate(id);
      assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, pattern);
      await write(id, 'resources/etl.pipeline.yml', () => yml.content);
    };
    await refused(t => t.replace('serverless: true', 'development: true'), /development mode of ETL pipelines is not available/);
    await refused(t => t.replace('serverless: true', 'serverless: false'), /serverless compute/);
    await refused(t => t.replace('- glob:\n            include: ../src/transformations/**', '- notebook:\n            path: ../src/x'), /notebooks as pipeline source code are not available/);
    await refused(t => t.replace('${resources.pipelines.etl.id}', '${resources.pipelines.outro.id}'), /there is no pipeline "outro"/);
    await refused(t => t.replace('include: ../src/transformations/**', 'include: ../src/nada/**'), /matches no \.sql or \.py file/);
    await ok(await put('fluxo.sql', transformations, 'CREATE STREAMING TABLE fluxo AS SELECT * FROM STREAM brutos'), [201]);
    let r = await validate(id);
    assert.equal(r.statusCode, 422); assert.match(r.json().message, /src\/transformations\/fluxo\.sql: streaming tables are not available/);
    await write(id, 'src/transformations/fluxo.sql', () => 'CREATE MATERIALIZED VIEW fluxo (media DOUBLE) AS SELECT 1.5 AS media');
    r = await validate(id);
    assert.equal(r.statusCode, 422); assert.match(r.json().message, /type DOUBLE, which ETL pipelines here do not have/);
    await write(id, 'src/transformations/fluxo.sql', () => 'SELECT nome FROM vendas.ouro.inexistente');
    r = await validate(id);
    assert.equal(r.statusCode, 422); assert.match(r.json().message, /reads vendas\.ouro\.inexistente, which was not found/);
    await write(id, 'src/transformations/fluxo.sql', () => 'SELECT nome FROM limpos');
    assert.deepEqual((await ok(await deploy(id))).resources.map((r: any) => r.action), ['update', 'unchanged']);

    // Resource taken from YAML: the job that used it comes out together and the pipeline is erased after it.
    await write(id, 'resources/etl.pipeline.yml', () => 'resources: {}\n');
    plan = await ok(await deploy(id));
    assert.deepEqual(plan.resources.map((r: any) => [r.kind, r.key, r.action]), [['pipeline', 'etl', 'delete'], ['job', 'carga', 'delete']]);
    assert.equal((await w.call('GET', `/v1/declarative-pipelines/${pipelineId}`)).statusCode, 404);
    // Destroy also erases the pipelines from the target.
    await write(id, 'resources/etl.pipeline.yml', () => yml.content);
    const again = (await ok(await deploy(id))).resources[0].pipelineId;
    const bundleFile = (await file(id, 'datacube.yml'))!;
    const gone = await ok(await w.call('POST', `/v1/bundles/${id}/destroy`, { target: 'dev' }, 'ana', { 'if-match': `"${bundleFile.ref.id}/${bundleFile.revision}"` }));
    assert.deepEqual(gone.resources.map((r: any) => [r.kind, r.action]).sort(), [['job', 'delete'], ['pipeline', 'delete']]);
    assert.equal((await w.call('GET', `/v1/declarative-pipelines/${again}`)).statusCode, 404);
    assert.equal((await w.app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.bundle_deployments WHERE resource_kind='pipeline'"))).rowCount, 0);
  } finally { await w.close(); }
});

test('bundle: Data Flows pipelines model and Next step options, Add › New ETL pipeline and Add existing pipeline, with refusals (DAT-248 WSP-02, round 4)', async () => {
  const { w, ok, validate, deploy, file, share } = await bundleWorld();
  try {
    await w.app.withTenant(A, async s => { for (const kind of ['pipeline', 'runtime']) await publishPolicy(s, adminContext(A, WS), { policyId: `bundle-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind }, operations: ['create', 'read', 'write', 'execute', ...(kind === 'pipeline' ? ['delete'] : [])] }); });
    await ok(await w.call('POST', '/v1/catalogs', { name: 'vendas' }), [201]);
    await ok(await w.call('POST', '/v1/catalogs/vendas/schemas', { name: 'bronze' }), [201]);
    const create = (name: string, template: string, options?: object) => w.call('POST', '/v1/bundles', { parentId: w.home, name, template, ...(options ? { options } : {}) });

    // Data Flows pipelines: personal schema (the short name of the creator) must exist; nothing is created before that.
    let r = await create('lake', 'lakeflow-pipelines', { catalog: 'vendas', personalSchema: true, language: 'sql' });
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /The schema vendas\.ana does not exist/);
    assert.equal((await w.app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.assets WHERE name='lake' AND deleted_at IS NULL"))).rowCount, 0);
    for (const [options, field] of [[{ catalog: 'vendas', personalSchema: false, language: 'sql' }, 'options.schema'], [{ catalog: 'vendas', notebook: true }, 'options.notebook'], [{ personalSchema: true }, 'options.catalog']] as const) {
      r = await create('lake', 'lakeflow-pipelines', options);
      assert.equal(r.statusCode, 400, r.body); assert.equal(r.json().errors?.[0]?.field ?? r.json().fields?.[0]?.field ?? field, field);
    }
    r = await create('vazio', 'empty', { catalog: 'vendas' });
    assert.equal(r.statusCode, 400, 'Empty bundle has no options');
    await ok(await w.call('POST', '/v1/catalogs/vendas/schemas', { name: 'ana' }), [201]);
    const lake = (await ok(await create('lake', 'lakeflow-pipelines', { catalog: 'vendas', personalSchema: true, language: 'sql' }), [201])).folder.ref.id;
    const etlYaml = (await file(lake, 'resources/lake_etl.pipeline.yml'))!.content;
    assert.match(etlYaml, /pipelines:\n    lake_etl:\n      name: "lake_etl"\n      catalog: vendas\n      schema: \$\{workspace\.current_user\.short_name\}\n      serverless: true\n      libraries:\n        - glob:\n            include: \.\.\/src\/lake_etl\/transformations\/\*\*/);
    assert.match((await file(lake, 'src/lake_etl/transformations/sample_lake_etl.sql'))!.content, /CREATE MATERIALIZED VIEW sample_lake_etl \(example BIGINT\) AS SELECT 1 AS example/);
    assert.match((await file(lake, 'resources/lake_job.job.yml'))!.content, /task_key: refresh_pipeline\n {10}pipeline_task:\n {12}pipeline_id: \$\{resources\.pipelines\.lake_etl\.id\}/);
    let plan = await ok(await validate(lake));
    assert.deepEqual(plan.resources.map((x: any) => [x.kind, x.key, x.action]), [['pipeline', 'lake_etl', 'create'], ['job', 'lake_job', 'create']]);
    const deployed = await ok(await deploy(lake));
    const lakePipeline = await ok(await w.call('GET', `/v1/declarative-pipelines/${deployed.resources[0].pipelineId}`));
    assert.deepEqual([lakePipeline.definition.catalog, lakePipeline.definition.schema, lakePipeline.definition.sources.map((x: any) => x.name)], ['vendas', 'ana', ['sample_lake_etl']]);
    assert.deepEqual((await ok(await w.call('GET', `/v1/jobs/${deployed.resources[1].jobId}`))).tasks.map((t: any) => [t.id, t.pipeline.pipelineId]), [['refresh_pipeline', lakePipeline.id]]);

    // Default Python with the example pipeline (Python) and without the notebook: Job only updates the pipeline.
    const py = (await ok(await create('py', 'default-python', { notebook: false, pipeline: true, catalog: 'vendas', personalSchema: false, schema: 'bronze' }), [201])).folder.ref.id;
    assert.match((await file(py, 'src/py_pipeline/transformations/sample_py_pipeline.py'))!.content, /@dp\.table\(schema="example BIGINT"\)\ndef sample_py_pipeline\(\):/);
    assert.equal(await file(py, 'src/notebook'), null, 'without the example notebook');
    assert.deepEqual((await ok(await deploy(py))).resources.map((x: any) => [x.kind, x.key, x.action]), [['pipeline', 'py_pipeline', 'create'], ['job', 'py_job', 'create']]);

    // Add › New ETL pipeline: resources/<key>.pipeline.yml and the src example file/<key>/transformations.
    const checked = await validate(lake);
    plan = await ok(checked);
    const added = (folder: string, body: object, who = 'ana') => w.call('POST', `/v1/bundles/${folder}/resources`, body, who, { 'if-match': String(checked.headers.etag) });
    r = await added(lake, { kind: 'pipeline', name: 'vendas_diarias', catalog: 'outro', personalSchema: true, language: 'python' });
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /The schema outro\.ana does not exist/);
    const etl = await ok(await added(lake, { kind: 'pipeline', name: 'vendas_diarias', catalog: 'vendas', personalSchema: false, schema: 'bronze', language: 'python' }), [201]);
    assert.deepEqual([etl.resource.kind, etl.resource.key, etl.resource.action, etl.resource.file, etl.bound], ['pipeline', 'vendas_diarias', 'create', 'resources/vendas_diarias.pipeline.yml', []]);
    assert.match((await file(lake, 'src/vendas_diarias/transformations/sample_vendas_diarias.py'))!.content, /@dp\.table\(schema="example BIGINT"\)/);
    r = await added(lake, { kind: 'pipeline', name: 'vendas_diarias', catalog: 'vendas', personalSchema: false, schema: 'bronze', language: 'sql' });
    assert.equal(r.statusCode, 409, 'the same resource twice');
    plan = await ok(await validate(lake));
    assert.deepEqual(plan.resources.filter((x: any) => x.kind === 'pipeline').map((x: any) => [x.key, x.action]), [['lake_etl', 'unchanged'], ['vendas_diarias', 'create']]);

    // Add existing pipeline: YAML and a file per table (CREATE MATERIALIZED VIEW with columns; schema= on @dp.table).
    const runtime = { tenantId: A, workspaceId: WS, kind: 'runtime', id: 'python-3.12', version: '1' };
    const budget = { cpuMillis: 60000, memoryBytes: 268435456, timeoutSeconds: 120, inputBytes: 1048576, outputBytes: 16777216, egressHosts: [], maxCalls: 0 };
    const column = (name: string, type = 'integer') => ({ name, type, nullable: true });
    const existing = await ok(await w.call('POST', '/v1/declarative-pipelines', { name: 'Resumo', catalog: 'vendas', schema: 'bronze', mode: 'triggered', dialect: 'sqlite', runtime, budget, sources: [
      { name: 'resumo', sql: '-- Linhas\nSELECT 1 AS n', dependsOn: [], inputs: [], outputSchema: { schemaVersion: '1', columns: [column('n')] } },
      { name: 'total', language: 'python', python: 'from pyspark import pipelines as dp\n\n\n@dp.table(comment="Total")\ndef total():\n    return [{"t": 1}]\n', dependsOn: [], inputs: [], outputSchema: { schemaVersion: '1', columns: [column('t')] } },
    ] }), [201]);
    plan = await ok(await validate(lake));
    r = await added(lake, { kind: 'pipeline', pipelineId: 'nao-existe', update: 'none' });
    assert.equal(r.statusCode, 404, r.body); assert.match(r.json().message, /No ETL pipeline with this ID is shared with you/);
    // Those who only see the pipeline don't connect it to the bundle.
    await share('folder', w.home, 'bob', 'view'); await share('pipeline', existing.id, 'bob', 'view');
    r = await added(lake, { kind: 'pipeline', pipelineId: existing.id, update: 'development' }, 'bob');
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /Can Manage on the ETL pipeline "Resumo"/);
    const bound = await ok(await added(lake, { kind: 'pipeline', pipelineId: existing.id, update: 'development' }), [201]);
    assert.deepEqual([bound.resource.key, bound.resource.action, bound.resource.pipelineId, bound.bound], ['Resumo', 'update', existing.id, ['dev']]);
    assert.match((await file(lake, 'src/Resumo/transformations/resumo.sql'))!.content, /^-- Linhas\nCREATE MATERIALIZED VIEW resumo \(n BIGINT\) AS\nSELECT 1 AS n\n$/);
    assert.match((await file(lake, 'src/Resumo/transformations/total.py'))!.content, /@dp\.table\(schema="t BIGINT", comment="Total"\)\ndef total\(\):/);
    plan = await ok(await validate(lake));
    assert.deepEqual(plan.resources.filter((x: any) => x.kind === 'pipeline').map((x: any) => [x.key, x.action, x.pipelineId ?? null]), [['lake_etl', 'unchanged', lakePipeline.id], ['Resumo', 'update', existing.id], ['vendas_diarias', 'create', null]]);
    const after = await ok(await deploy(lake));
    assert.equal(after.resources.find((x: any) => x.key === 'Resumo').pipelineId, existing.id, 'the deploy updates the existing pipeline, does not create another');
    const updated = await ok(await w.call('GET', `/v1/declarative-pipelines/${existing.id}`));
    assert.deepEqual([updated.definition.name, updated.definition.sources.map((x: any) => [x.name, x.outputSchema.columns.map((c: any) => c.type).join()])], ['[dev ana] Resumo', [['resumo', 'integer'], ['total', 'integer']]]);
    // What the bundle does not describe is rejected, with motive.
    const pinned = await ok(await w.call('POST', '/v1/declarative-pipelines', { name: 'Outro orçamento', catalog: 'vendas', schema: 'bronze', mode: 'triggered', dialect: 'sqlite', runtime, budget: { ...budget, timeoutSeconds: 60 }, sources: [{ name: 'x', sql: 'SELECT 1 AS n', dependsOn: [], inputs: [], outputSchema: { schemaVersion: '1', columns: [column('n')] } }] }), [201]);
    plan = await ok(await validate(lake));
    r = await added(lake, { kind: 'pipeline', pipelineId: pinned.id, update: 'none' });
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /compute budget other than the default one/);
  } finally { await w.close(); }
});

test('dashboard of bundle is validated, implemented, updated and destroyed by canonical service', async () => {
  const w = await dat100World();
  try {
    const folder = await w.call('POST', '/v1/folders', { name: 'bundle_paineis', parent: { tenantId: A, workspaceId: WS, kind: 'folder', id: w.home, version: 'current' } });
    assert.equal(folder.statusCode, 201, folder.body);
    const parentId = folder.json().ref.id;
    const config = await w.call('POST', '/v1/files', { name: 'datacube.yml', parentId, content: [
      'bundle:', '  name: paineis', 'resources:', '  dashboards:', '    resumo:', '      file_path: ./resumo.dashboard.json',
      'targets:', '  prod:', '    mode: production', '',
    ].join('\n') });
    assert.equal(config.statusCode, 201, config.body);
    const exportOf = (title: string) => JSON.stringify({ format: 'datacube-dashboard', version: 1, name: title, document: { pages: [{ id: 'principal', title: 'Principal', widgets: [{ id: 'nota', title: 'Nota', kind: 'text', markdown: 'Resumo' }] }] } });
    const source = await w.call('POST', '/v1/files', { name: 'resumo.dashboard.json', parentId, content: exportOf('Resumo do mês') });
    assert.equal(source.statusCode, 201, source.body);
    const root = `/v1/bundles/${parentId}`, headers = { 'if-match': `"${config.json().ref.id}/${config.json().revision}"` };
    const validate = await w.call('POST', `${root}/deploy`, { validateOnly: true }, 'ana', { 'if-match': '*' });
    assert.equal(validate.statusCode, 200, validate.body);
    assert.deepEqual(validate.json().resources.map((r: any) => [r.kind, r.name, r.action, r.dashboardId]), [['dashboard', 'Resumo do mês', 'create', null]]);
    const count = await w.app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.bundle_deployments WHERE resource_kind='dashboard'"));
    assert.equal(count.rowCount, 0);
    const first = await w.call('POST', `${root}/deploy`, {}, 'ana', { ...headers, 'idempotency-key': 'dashboard-deploy' });
    assert.equal(first.statusCode, 200, first.body);
    const id = first.json().resources[0].dashboardId;
    assert.ok(id);
    const replay = await w.call('POST', `${root}/deploy`, {}, 'ana', { ...headers, 'idempotency-key': 'dashboard-deploy' });
    assert.equal(replay.statusCode, 200, replay.body);
    assert.deepEqual(replay.json(), first.json());
    const dashboardUrl = `/v1/dashboards/${id}`;
    const found = await w.call('GET', dashboardUrl + '/draft');
    assert.equal(found.statusCode, 200, found.body);
    assert.equal(found.json().application.title, 'Resumo do mês');
    const unchanged = await w.call('POST', `${root}/deploy`, {}, 'ana', headers);
    assert.equal(unchanged.statusCode, 200, unchanged.body);
    assert.equal(unchanged.json().resources[0].action, 'unchanged');
    const changed = await w.call('PUT', `/v1/files/${source.json().ref.id}`, { content: exportOf('Resumo anual') }, 'ana', { 'if-match': `"${source.json().revision}"` });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal((await w.call('POST', `${root}/deploy`, {}, 'ana', { ...headers, 'idempotency-key': 'dashboard-deploy' })).statusCode, 409);
    const update = await w.call('POST', `${root}/deploy`, {}, 'ana', headers);
    assert.equal(update.statusCode, 200, update.body);
    assert.deepEqual(update.json().resources.map((r: any) => [r.action, r.dashboardId]), [['update', id]]);
    assert.equal((await w.call('GET', dashboardUrl + '/draft')).json().application.title, 'Resumo anual');
    assert.equal((await w.call('POST', `${root}/deploy`, {}, 'ana', headers, B)).statusCode, 404);
    const denied = await w.call('POST', `${root}/destroy`, { target: 'prod' }, 'ana', headers);
    assert.equal(denied.statusCode, 404, denied.body);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bundle-dashboard-delete', workspaceId: WS,
      subject: { kind: 'human', id: 'ana' }, resource: { kind: 'app', id }, operations: ['delete'] }));
    const destroy = await w.call('POST', `${root}/destroy`, { target: 'prod' }, 'ana', headers);
    assert.equal(destroy.statusCode, 200, destroy.body);
    assert.deepEqual(destroy.json().resources.map((r: any) => [r.action, r.dashboardId]), [['delete', id]]);
    assert.equal((await w.call('GET', dashboardUrl + '/draft')).statusCode, 404);
    assert.equal((await w.call('GET', `/v1/files/${source.json().ref.id}`)).statusCode, 200);
  } finally { await w.close(); }
});
