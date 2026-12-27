// DAT-248 (WSP-02): datacube.yml YAML and bundle configuration readout, no database: include, variables, substitutions,
// run_as, permissions, task types, refusals with file and key, models and YAML that the panel records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYaml, BundleYamlError } from '../../src/bundles/yaml.ts';
import { bundleConfig, includePatterns, matchInclude, readSource, shortName, workspacePath, NOTEBOOK_EXT } from '../../src/bundles/config.ts';
import { addInclude, bundleYaml, cronToQuartz, existingJobYaml, notebookJobYaml, resourceKey, templateItems } from '../../src/bundles/templates.ts';
import type { BundleTask } from '../../src/bundles/config.ts';
import type { Job } from '@datacube/contracts-ts';

const ctx = { userName: 'ana.souza@example.invalid' };
const root = (content: string) => ({ path: 'datacube.yml', content });
const message = (pattern: RegExp) => (e: { extras?: { message?: string } }) => pattern.test(e.extras?.message ?? '');

test('YAML of the bundle: maps, lists, texts and refusals with the line', () => {
  assert.deepEqual(parseYaml('a: 1 # c\nb:\n  - x\n  - k: "v: w"\n    n: \'it\'\'s\'\nc: [p, "q r"]\nd: {}\ne: ~\nf: true\n'), { a: 1, b: ['x', { k: 'v: w', n: "it's" }], c: ['p', 'q r'], d: {}, e: null, f: true });
  assert.deepEqual(parseYaml('k:\n- a\n- b\n'), { k: ['a', 'b'] }, 'list in the same column of key');
  assert.equal((parseYaml('url: https://x.y/z#frag') as { url: string }).url, 'https://x.y/z#frag', '# No space before is no comment');
  for (const [source, line, pattern] of [['a: &x 1', 1, /anchors/], ['a:\n\tb: 1', 2, /tabs/], ['a: |\n  x', 1, /block text/], ['a: 1\na: 2', 2, /twice/], ['a:\n  b: 1\n    c: 2', 3, /indentation/], ['__proto__: 1', 1, /not allowed/], ['a: 1\n---\nb: 2', 2, /one YAML document/], ['a: "x', 1, /double quotes/]] as const) {
    assert.throws(() => parseYaml(source), (e: BundleYamlError) => e instanceof BundleYamlError && e.line === line && pattern.test(e.message), source);
  }
  assert.ok(!Object.prototype.hasOwnProperty.call({}, 'polluted'));
});

test('bundle: valid templates, targets, include and paths related to the file that wrote them', () => {
  for (const template of ['empty', 'default-python', 'default-sql'] as const) {
    const items = templateItems('vendas_etl', template), files = items.filter(i => i.kind === 'file');
    const yml = files.find(f => f.path === 'datacube.yml')!;
    const config = bundleConfig(root(yml.kind === 'file' ? yml.content : ''), files.filter(f => f.path !== 'datacube.yml').map(f => ({ path: f.path, content: f.kind === 'file' ? f.content : '' })), ctx);
    assert.deepEqual(config.targets, [{ name: 'dev', mode: 'development', default: true }, { name: 'prod', mode: 'production', default: false }]);
    assert.deepEqual(config.include, ['resources/*.yml']);
    if (template === 'empty') assert.equal(config.jobs.length, 0);
    else {
      assert.deepEqual(config.jobs.map(j => [j.key, j.name, j.file, j.tasks[0]!.kind, (j.tasks[0] as { path: string }).path]), [['vendas_etl_job', 'vendas_etl_job', 'resources/vendas_etl.job.yml', 'notebook', template === 'default-python' ? '../src/notebook' : '../src/query']]);
      assert.equal(items.find(i => i.kind === 'notebook')!.kind === 'notebook' && (items.find(i => i.kind === 'notebook') as { language: string }).language, template === 'default-python' ? 'python' : 'sql');
    }
  }
  assert.equal(bundleYaml('b'), templateItems('b', 'empty')[0]!.kind === 'file' ? (templateItems('b', 'empty')[0] as { content: string }).content : '');
  assert.deepEqual(bundleConfig(root('bundle:\n  name: x\n'), [], ctx).targets, [{ name: 'default', mode: 'development', default: true }]);
  assert.equal(bundleConfig(root('bundle:\n  name: x\ntargets:\n  dev:\n    default: true\n  prod:\n    mode: production\n'), [], { ...ctx, target: 'prod' }).target.mode, 'production');
  assert.throws(() => bundleConfig(root('bundle:\n  name: x\n'), [], { ...ctx, target: 'qa' }), message(/the target "qa" is not in "targets"/));
  // include: * does not go through folders; ** crosses; path outside the bundle folder is refused.
  assert.ok(matchInclude('resources/*.yml', 'resources/a.job.yml'));
  assert.ok(!matchInclude('resources/*.yml', 'resources/sub/a.job.yml'));
  assert.ok(matchInclude('resources/**/*.yml', 'resources/sub/a.job.yml') && matchInclude('resources/**/*.yml', 'resources/a.yml'));
  assert.ok(matchInclude('./x.yml'.replace(/^\.\//, ''), 'x.yml'));
  assert.deepEqual(includePatterns(readSource(root('bundle:\n  name: x\ninclude:\n  - ./resources/*.yml\n'), true)), ['resources/*.yml']);
  for (const bad of ['../x.yml', '/Workspace/x.yml', 'resources/x.json']) assert.throws(() => includePatterns({ include: [bad] }), message(/inside the bundle folder|\.yml or \.yaml/), bad);
  // Paths: relative to the file folder, no notebook extension, without leaving the root.
  assert.equal(workspacePath('/Users/a/b/resources', '../src/etl.py', NOTEBOOK_EXT), '/Users/a/b/src/etl');
  assert.equal(workspacePath('/Users/a/b', './jobs/run.py', null), '/Users/a/b/jobs/run.py', '.py of spark_python_task gets extension');
  assert.equal(workspacePath('/Users/a/b', '/Workspace/Shared/x.ipynb', NOTEBOOK_EXT), '/Shared/x');
  assert.throws(() => workspacePath('/Users/a/b', '../../../../x', NOTEBOOK_EXT), message(/above the workspace root/));
});

test('bundle: variables, substitutions, run_as, permissions and the four types of task', () => {
  const yml = `bundle:
  name: vendas
include:
  - resources/*.yml
variables:
  catalogo:
    description: Catálogo de destino
    default: dev_cat
  dias:
    default: 7
  analista:
    description: sem padrão
run_as:
  user_name: \${var.analista}
permissions:
  - level: CAN_VIEW
    group_name: leitores
  - level: CAN_RUN
    user_name: bia@example.invalid
targets:
  dev:
    default: true
    variables:
      analista: \${workspace.current_user.userName}
  prod:
    mode: production
    variables:
      catalogo: prod_cat
      analista: bia@example.invalid
    run_as:
      service_principal_name: sp-etl
`;
  const job = `resources:
  jobs:
    carga:
      name: Carga \${bundle.target} \${var.catalogo}
      max_concurrent_runs: \${var.dias}
      timeout_seconds: 3600
      queue:
        enabled: true
      parameters:
        - name: dias
          default: \${var.dias}
      permissions:
        - level: CAN_MANAGE
          user_name: bia@example.invalid
        - level: CAN_MANAGE_RUN
          service_principal_name: sp-etl
      tasks:
        - task_key: nb
          notebook_task:
            notebook_path: ../src/etl.py
            base_parameters:
              catalogo: \${var.catalogo}
              usuario: \${workspace.current_user.short_name}
        - task_key: py
          depends_on:
            - task_key: nb
          spark_python_task:
            python_file: ../src/run.py
            parameters: ["--dias", "\${var.dias}", "a, b"]
          timeout_seconds: 60
        - task_key: sql
          depends_on:
            - task_key: py
          sql_task:
            query:
              query_id: q-123
        - task_key: dlt
          depends_on:
            - task_key: sql
          pipeline_task:
            pipeline_id: p-9
            full_refresh: true
`;
  const included = [{ path: 'resources/carga.job.yml', content: job }];
  const dev = bundleConfig(root(yml), included, ctx);
  assert.equal(dev.target.name, 'dev');
  assert.deepEqual(dev.runAs, { kind: 'user', name: 'ana.souza@example.invalid', at: 'run_as' });
  const carga = dev.jobs[0]!;
  assert.deepEqual([carga.name, carga.maxConcurrentRuns, carga.timeoutSeconds, carga.queue, carga.parameters, carga.file], ['Carga dev dev_cat', 7, 3600, true, [{ name: 'dias', default: '7' }], 'resources/carga.job.yml']);
  assert.deepEqual(carga.tasks.map(t => t.kind), ['notebook', 'python_script', 'query', 'pipeline']);
  assert.deepEqual((carga.tasks[0] as { parameters: Record<string, string> }).parameters, { catalogo: 'dev_cat', usuario: 'ana_souza' });
  assert.deepEqual([(carga.tasks[1] as { args: string[] }).args, carga.tasks[1]!.timeoutSeconds], [['--dias', '7', 'a, b'], 60]);
  assert.equal((carga.tasks[2] as { queryId: string }).queryId, 'q-123');
  assert.deepEqual([(carga.tasks[3] as { pipelineId: string }).pipelineId, (carga.tasks[3] as { fullRefresh: boolean }).fullRefresh], ['p-9', true]);
  // Permissions from above (CAN_RUN = run) and job (CAN_MANAGE_RUN = run); per person is worth the highest level.
  assert.deepEqual(carga.grants.map(g => [g.principal.kind, g.principal.name, g.level]).sort(), [['group', 'leitores', 'view'], ['service', 'sp-etl', 'run'], ['user', 'bia@example.invalid', 'manage']]);
  const prod = bundleConfig(root(yml), included, { ...ctx, target: 'prod' });
  assert.equal(prod.jobs[0]!.name, 'Carga prod prod_cat');
  assert.deepEqual(prod.runAs, { kind: 'service', name: 'sp-etl', at: 'targets.prod.run_as' });
  assert.equal(shortName('Ana.Souza+x@example.invalid'), 'ana_souza_x');

  // You refuse with the file and the key.
  for (const [content, files, pattern] of [
    [yml.replace('    variables:\n      analista: ${workspace.current_user.userName}\n', ''), included, /variable "analista" has no value for the target "dev"/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('${var.catalogo}\n      max', '${var.nao_existe}\n      max') }], /resources\/carga\.job\.yml: the variable "nao_existe" is not declared/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('Carga ${bundle.target}', 'Carga ${resources.jobs.x.id}') }], /"\$\{resources\.jobs\.x\.id\}" is not supported/],
    [yml, [...included, { path: 'resources/outra.yml', content: 'resources:\n  jobs:\n    carga:\n      tasks: []\n' }], /resources\/outra\.yml: the job "carga" is also defined in resources\/carga\.job\.yml/],
    [yml, [{ path: 'resources/x.yml', content: 'bundle:\n  name: y\n' }], /resources\/x\.yml: "bundle" is not supported/],
    [yml.replace('  - level: CAN_VIEW', '  - level: IS_OWNER'), included, /IS_OWNER is not supported/],
    [yml.replace('run_as:\n  user_name: ${var.analista}', 'run_as:\n  group_name: g'), included, /"run_as.group_name" is not supported in this installation \(supported here: user_name, service_principal_name\)/],
    [yml.replace('  catalogo:\n    description', '  catalogo:\n    lookup:\n      cluster: c\n    description'), included, /"lookup" variables are not supported/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('          pipeline_task:\n            pipeline_id: p-9\n            full_refresh: true', '          run_job_task:\n            job_id: 1') }], /"resources\.jobs\.carga\.tasks\[3\]\.run_job_task" is not supported/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('      timeout_seconds: 3600', '      schedule:\n        quartz_cron_expression: "0 0 8 * * ?"') }], /"resources\.jobs\.carga\.schedule\.timezone_id" must be a text/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('      timeout_seconds: 3600', '      schedule:\n        quartz_cron_expression: "0 0 8 L * ?"\n        timezone_id: UTC') }], /is not a Quartz cron expression this installation runs/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('      timeout_seconds: 3600', '      schedule:\n        quartz_cron_expression: "0 0 8 * * ?"\n        timezone_id: UTC\n      continuous:\n        pause_status: PAUSED') }], /only one of schedule, trigger and continuous \(here: schedule, continuous\)/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('      timeout_seconds: 3600', '      trigger:\n        table_update:\n          table_names: [a]') }], /"table_update" triggers are not supported/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('      timeout_seconds: 3600', '      trigger:\n        periodic:\n          interval: 5\n          unit: MINUTES') }], /"unit" is HOURS, DAYS or WEEKS/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('      timeout_seconds: 3600', '      tags:\n        equipe.dados: sim') }], /the tag key "equipe\.dados" cannot contain/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('          depends_on:\n            - task_key: sql\n', '') }], /run one after another in this installation.*here "nb", "dlt" have no depends_on/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('            - task_key: sql\n', '            - task_key: py\n') }], /"sql" and "dlt" both depend on "py"/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('            - task_key: sql\n', '            - task_key: nada\n') }], /"nada" is not a task of this job/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('            - task_key: nb\n', '            - task_key: dlt\n') }], /no depends_on|make a cycle/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('            - task_key: py\n', '            - task_key: py\n            - task_key: nb\n') }], /"depends_on" names the one task that runs before this one/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('          depends_on:\n            - task_key: py\n', '          depends_on:\n            - task_key: py\n          run_if: AT_LEAST_ONE_SUCCESS\n') }], /"run_if" is ALL_SUCCESS here/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('      timeout_seconds: 3600', '      email_notifications:\n        on_failure: [nao-e-email]') }], /on_failure\[0\]" is an e-mail address/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('python_file: ../src/run.py', 'python_file: ../src/run.ipynb') }], /"python_file" names a \.py file/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('            notebook_path: ../src/etl.py', '            notebook_path: ../src/etl.py\n            source: GIT') }], /"source: GIT" needs "git_source" on the job/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('python_file: ../src/run.py', 'python_file: ../src/run.py\n            source: GIT') }], /"source" is WORKSPACE here: only notebook tasks run code from a Git provider/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('          sql_task:\n            query:\n              query_id: q-123', '          sql_task:\n            file:\n              path: ../x.sql') }], /"resources\.jobs\.carga\.tasks\[2\]\.sql_task\.file" is not supported/],
    [yml, [{ path: 'resources/carga.job.yml', content: job.replace('max_concurrent_runs: ${var.dias}', 'max_concurrent_runs: muitas') }], /carga\.max_concurrent_runs" is a whole number from 1 to 1000/],
  ] as const) assert.throws(() => bundleConfig(root(content), [...files], ctx), message(pattern), String(pattern));
});

test('bundle: schedule, trigger, continuados, tags, depends_on, warnings, health, retries and git_source job (rodada 4)', () => {
  const yml = 'bundle:\n  name: b\ninclude:\n  - resources/*.yml\n';
  const read = (content: string) => bundleConfig(root(yml), [{ path: 'resources/j.job.yml', content }], ctx).jobs[0]!;
  const job = (extra: string, tasks = '      tasks:\n        - task_key: a\n          notebook_task:\n            notebook_path: ../src/a\n') => `resources:\n  jobs:\n    j:\n      name: J\n${extra}${tasks}`;
  // Reference quartz turns the five-field scheduler cron (Sunday 1 in Quartz, 0 here) into the timezone_id spindle.
  const scheduled = read(job('      schedule:\n        quartz_cron_expression: "0 30 8 ? * MON-FRI"\n        timezone_id: America/Sao_Paulo\n        pause_status: UNPAUSED\n'));
  assert.deepEqual([scheduled.trigger, scheduled.pauseStatus], [{ kind: 'schedule', cron: '30 8 * * 1-5', quartz: '0 30 8 ? * MON-FRI', timezone: 'America/Sao_Paulo' }, 'UNPAUSED']);
  assert.deepEqual(read(job('      trigger:\n        pause_status: PAUSED\n        periodic:\n          interval: 2\n          unit: WEEKS\n')).trigger, { kind: 'periodic', interval: 2, unit: 'weeks' });
  assert.deepEqual(read(job('      trigger:\n        file_arrival:\n          url: /Volumes/main/raw/entrada/\n          min_time_between_triggers_seconds: 120\n')).trigger, { kind: 'file_arrival', url: '/Volumes/main/raw/entrada/', minTimeBetweenTriggersSeconds: 120 });
  const continuous = read(job('      continuous:\n        pause_status: PAUSED\n'));
  assert.deepEqual([continuous.trigger, continuous.pauseStatus], [{ kind: 'continuous' }, 'PAUSED']);
  // tags (key map: value) are Job page tags; notices, health and Git settings as in reference.
  const full = read(job(`      tags:
        equipe: dados
        critico: ""
      email_notifications:
        on_failure: [time@example.invalid]
      webhook_notifications:
        on_start:
          - id: dest-1
      notification_settings:
        no_alert_for_skipped_runs: true
      health:
        rules:
          - metric: RUN_DURATION_SECONDS
            op: GREATER_THAN
            value: 600
      git_source:
        git_url: https://github.com/example/etl
        git_provider: gitHub
        git_branch: main
`, `      tasks:
        - task_key: segundo
          depends_on:
            - task_key: primeiro
          run_if: ALL_SUCCESS
          spark_python_task:
            python_file: /Shared/run.py
        - task_key: primeiro
          max_retries: 3
          min_retry_interval_millis: 60000
          retry_on_timeout: true
          webhook_notifications:
            on_failure:
              - id: dest-2
          notification_settings:
            alert_on_last_attempt: true
          notebook_task:
            notebook_path: notebooks/etl
`));
  assert.deepEqual(full.tags, [{ key: 'equipe', value: 'dados' }, { key: 'critico', value: '' }]);
  assert.deepEqual([full.emailNotifications, full.notifications, full.health, full.gitSource], [{ onFailure: ['time@example.invalid'] }, { onStart: ['dest-1'], noAlertForSkipped: true }, [{ metric: 'RUN_DURATION_SECONDS', op: 'GREATER_THAN', value: 600 }], { provider: 'gitHub', url: 'https://github.com/example/etl', reference: { kind: 'branch', value: 'main' } }]);
  // The order of tasks is depends_on (here they run one after the other); the notebook without source comes from Git, because the job has git_source.
  assert.deepEqual(full.tasks.map(t => [t.key, t.dependsOn, t.kind === 'notebook' ? t.source : null]), [['primeiro', null, 'GIT'], ['segundo', 'primeiro', null]]);
  assert.deepEqual([full.tasks[0]!.retries, full.tasks[0]!.notifications], [{ max: 3, minIntervalSeconds: 60, retryOnTimeout: true }, { onFailure: ['dest-2'], alertOnLastAttempt: true }]);
  assert.equal(cronToQuartz('30 8 * * 1-5'), '0 30 8 ? * 2-6');
  assert.equal(cronToQuartz('0 */2 * * *'), '0 0 */2 * * ?');
  assert.equal(cronToQuartz('0 8 1 * 1'), null);
});

test('bundle: the YAML that the panel saves (New job definition, Add existing job and include) is read back', () => {
  const def = notebookJobYaml('The job definition for Carga diária.', resourceKey('Carga diária'), 'Carga diária', 'etl', '../src/etl');
  assert.equal(resourceKey('Carga diária'), 'Carga_di_ria');
  assert.equal(resourceKey('[dev ana] run-notebook'), 'run-notebook');
  const config = bundleConfig(root('bundle:\n  name: b\ninclude:\n  - resources/*.yml\n'), [{ path: 'resources/Carga_di_ria.job.yml', content: def }], ctx);
  assert.deepEqual(config.jobs.map(j => [j.key, j.name, (j.tasks[0] as { path: string }).path]), [['Carga_di_ria', 'Carga diária', '../src/etl']]);
  const ref = (kind: string, id: string, version = '1') => ({ tenantId: 't', workspaceId: 'w', kind, id, version });
  const job = { ref: ref('job', 'job-1'), name: 'Carga "diária"', description: 'linha 1\nlinha 2', ownerSubjectId: 'ana', maxConcurrentRuns: 2, timeoutSeconds: 600, queue: { enabled: false }, parameters: [{ name: 'dia', default: '2026-11-02' }],
    tasks: [
      { id: 'nb.1', kind: 'notebook', notebook: { path: '/Users/ana@example.invalid/etl', parameters: { regiao: { type: 'string', value: 'BR' } } } },
      { id: 'nb:1', kind: 'python_script', pythonScript: { path: '/Shared/run.py', parameters: ['--x', 'a b'] }, timeoutSeconds: 30 },
      { id: 'q', kind: 'query', query: ref('query', 'q-1', '3'), latestVersion: true },
      { id: 'p', kind: 'pipeline', pipeline: { pipelineId: 'p-1', fullRefresh: true } },
    ], schedule: null, scheduleState: 'none', nextRunAt: null, revision: 3, createdAt: '2026-11-02T00:00:00Z' } as unknown as Job;
  const generated = bundleConfig(root('bundle:\n  name: b\ninclude:\n  - resources/*.yml\n'), [{ path: 'resources/carga.job.yml', content: existingJobYaml(job, 'carga') }], ctx).jobs[0]!;
  assert.deepEqual([generated.name, generated.description, generated.maxConcurrentRuns, generated.timeoutSeconds, generated.queue, generated.parameters], ['Carga "diária"', 'linha 1\nlinha 2', 2, 600, false, [{ name: 'dia', default: '2026-11-02' }]]);
  assert.deepEqual(generated.tasks.map(t => [t.key, t.kind]), [['nb_1', 'notebook'], ['nb_1_2', 'python_script'], ['q', 'query'], ['p', 'pipeline']]);
  assert.equal((generated.tasks[0] as { path: string }).path, '/Workspace/Users/ana@example.invalid/etl');
  assert.deepEqual((generated.tasks[1] as { args: string[] }).args, ['--x', 'a b']);
  // The tasks come out in the order they run, each with depends_on of the previous.
  assert.deepEqual(generated.tasks.map(t => t.dependsOn), [null, 'nb_1', 'nb_1_2', 'q']);
  // Round 4: agenda (Quartz, with pause_status now), tags, warnings, health, Git, retries and job warnings enter the YAML and return equal.
  const rich = { ...job, name: '[dev ana] Carga', schedule: { cron: '30 8 * * 1-5', timezone: 'America/Sao_Paulo' }, scheduleState: 'paused',
    emailNotifications: { onFailure: ['time@example.invalid'] }, notifications: { onStart: ['dest-1'], noAlertForCanceled: true }, health: { rules: [{ metric: 'RUN_DURATION_SECONDS', op: 'GREATER_THAN', value: 900 }] },
    gitSource: { provider: 'gitLab', url: 'https://gitlab.com/example/etl', reference: { kind: 'tag', value: 'v1.2' } },
    tasks: [{ id: 'nb', kind: 'notebook', notebook: { path: '/notebooks/etl', source: 'GIT' }, retries: { max: 2, minIntervalSeconds: 30, retryOnTimeout: false }, notifications: { onFailure: ['dest-2'], alertOnLastAttempt: true }, disabled: true, metricThresholds: { rules: [{ metric: 'RUN_DURATION_SECONDS', op: 'GREATER_THAN', value: 60 }] } }] } as unknown as Job;
  const back = bundleConfig(root('bundle:\n  name: b\ninclude:\n  - resources/*.yml\n'), [{ path: 'resources/carga.job.yml', content: existingJobYaml(rich, 'carga', [{ key: 'equipe', value: 'dados' }, { key: 'critico' }, { key: 'dev', value: 'ana' }, { key: 'system.owner', value: 'x' }]) }], ctx).jobs[0]!;
  assert.deepEqual([back.name, back.trigger, back.pauseStatus, back.tags], ['Carga', { kind: 'schedule', cron: '30 8 * * 1-5', quartz: '0 30 8 ? * 2-6', timezone: 'America/Sao_Paulo' }, 'PAUSED', [{ key: 'equipe', value: 'dados' }, { key: 'critico', value: '' }]]);
  assert.deepEqual([back.emailNotifications, back.notifications, back.health, back.gitSource], [{ onFailure: ['time@example.invalid'] }, { onStart: ['dest-1'], noAlertForCanceled: true }, [{ metric: 'RUN_DURATION_SECONDS', op: 'GREATER_THAN', value: 900 }], { provider: 'gitLab', url: 'https://gitlab.com/example/etl', reference: { kind: 'tag', value: 'v1.2' } }]);
  const t0 = back.tasks[0]! as BundleTask & { source?: string; path?: string };
  assert.deepEqual([t0.source, t0.path, t0.retries, t0.notifications, t0.disabled, t0.health], ['GIT', 'notebooks/etl', { max: 2, minIntervalSeconds: 30, retryOnTimeout: false }, { onFailure: ['dest-2'], alertOnLastAttempt: true }, true, [{ metric: 'RUN_DURATION_SECONDS', op: 'GREATER_THAN', value: 60 }]]);
  for (const [trigger, expected] of [[{ kind: 'continuous' }, { kind: 'continuous' }], [{ kind: 'periodic', interval: 3, unit: 'days' }, { kind: 'periodic', interval: 3, unit: 'days' }], [{ kind: 'file_arrival', url: '/Volumes/a/b/c/' }, { kind: 'file_arrival', url: '/Volumes/a/b/c/' }]] as const) {
    const y = existingJobYaml({ ...job, schedule: null, trigger, scheduleState: 'active' } as unknown as Job, 'carga');
    const parsed = bundleConfig(root('bundle:\n  name: b\ninclude:\n  - resources/*.yml\n'), [{ path: 'resources/carga.job.yml', content: y }], ctx).jobs[0]!;
    assert.deepEqual([parsed.trigger, parsed.pauseStatus], [expected, 'UNPAUSED']);
  }
  for (const [patch, pattern] of [[{ schedule: { cron: '0 8 1 * 1', timezone: 'UTC' } }, /limits both the day of the month and the day of the week/], [{ schedule: null, trigger: { kind: 'periodic', interval: 5, unit: 'minutes' } }, /every 5 minutes/], [{ compute: { kind: 'serverless' } }, /a compute setting/], [{ runAs: 'bob' }, /Run as another identity/], [{ tasks: [{ id: 'v', kind: 'visual_preparation', visualPreparation: { id: 'x' } }] }, /visual preparation task/], [{ tasks: [{ id: 'n', kind: 'python_script', pythonScript: { path: '/x.py', source: 'GIT' } }] }, /Python file from a Git provider/], [{ tasks: [{ id: 'n', kind: 'notebook', notebook: { path: '/x' }, forEach: { inputs: ['a'] } }] }, /"forEach"/]] as const) {
    assert.throws(() => existingJobYaml({ ...job, ...patch } as unknown as Job, 'carga'), message(pattern), String(pattern));
  }
  // include: without the key, the list is born at the end; with a block list, the item enters the end of it; in brackets, the person decides.
  assert.deepEqual(includePatterns(readSource(root(addInclude('bundle:\n  name: b\n', 'resources/*.yml')!), true)), ['resources/*.yml']);
  const listed = addInclude('bundle:\n  name: b\ninclude:\n  - a.yml # c\n\n  - b.yml\ntargets:\n  dev: {}\n', 'resources/*.yml')!;
  assert.deepEqual(includePatterns(readSource(root(listed), true)), ['a.yml', 'b.yml', 'resources/*.yml']);
  assert.equal(addInclude('bundle:\n  name: b\ninclude: [a.yml]\n', 'resources/*.yml'), null);
});

test('bundle: Job editing returns to YAML only where it changed (variables, comments and relative paths stay; round 4)', async () => {
  const { mergeJobYaml, relativePath } = await import('../../src/bundles/writeback.ts');
  assert.equal(relativePath('/Users/ana/b/resources', '/Users/ana/b/src/nb'), '../src/nb');
  assert.equal(relativePath('/Users/ana/b', '/Users/ana/b/nb'), 'nb');
  const file = [
    '# Carga do bundle',
    'resources:',
    '    jobs:',
    '        carga:',
    '            name: ${var.prefix} Carga',
    '            # quem recebe os avisos',
    '            tags:',
    '                area: vendas',
    '            permissions:',
    '                - level: CAN_VIEW',
    '                  group_name: users',
    '            tasks:',
    '                - task_key: extrai',
    '                  notebook_task:',
    '                      notebook_path: ../src/extrai.ipynb',
    '                - task_key: carrega',
    '                  depends_on:',
    '                      - task_key: extrai',
    '                  notebook_task:',
    '                      notebook_path: ../src/carrega.ipynb',
    '        outro:',
    '            name: Outro',
    '',
  ].join('\n');
  const gen = (name: string, tags: string[], second: string[], extra: string[] = []) => ['resources:', '  jobs:', '    carga:', `      name: ${JSON.stringify(name)}`, ...extra,
    ...(tags.length ? ['      tags:', ...tags.map(t => `        ${t}`)] : []), '      tasks:', '        - task_key: extrai', '          notebook_task:', '            notebook_path: "../src/extrai"',
    '        - task_key: carrega', '          depends_on:', '            - task_key: extrai', ...second.map(l => `          ${l}`), ''].join('\n');
  const task = ['notebook_task:', '  notebook_path: "../src/carrega"'];
  const base = gen('dev Carga', ['"area": "vendas"'], task);
  assert.equal(mergeJobYaml(file, 'carga', base, base), file, 'nothing changed: the file looks the same');
  // Only the task loads won retries: the name with ${var.prefix}, tags, permissions and the task extracts stay as they were.
  const retried = mergeJobYaml(file, 'carga', base, gen('dev Carga', ['"area": "vendas"'], [...task, 'max_retries: 2']))!;
  assert.match(retried, /name: \$\{var\.prefix\} Carga/);
  assert.match(retried, /notebook_path: \.\.\/src\/extrai\.ipynb/);
  assert.match(retried, /\n {18}max_retries: 2\n/, 'the indentation of the file (4 spaces) is maintained');
  assert.match(retried, /permissions:\n {16}- level: CAN_VIEW/);
  assert.match(retried, /\n {8}outro:\n {12}name: Outro/, 'the other job in the file does not change');
  assert.doesNotMatch(retried, /carrega\.ipynb/, 'the task that has changed is rewritten');
  // Changed name, tag removed and new schedule: name and schedule rewritten, tags exit, comment before tags exits together.
  const renamed = mergeJobYaml(file, 'carga', base, gen('Carga nova', [], task, ['      schedule:', '        quartz_cron_expression: "0 0 6 * * ?"', '        timezone_id: "UTC"']))!;
  assert.match(renamed, /name: "Carga nova"/);
  assert.doesNotMatch(renamed, /area: vendas/);
  assert.match(renamed, /\n {12}schedule:\n {14}quartz_cron_expression: "0 0 6 \* \* \?"/);
  // Job in YAML flow or without key: null (the person edits by hand).
  assert.equal(mergeJobYaml('resources: {jobs: {carga: {name: x}}}\n', 'carga', base, base), null);
  assert.equal(mergeJobYaml(file, 'falta', base, base), null);
});
