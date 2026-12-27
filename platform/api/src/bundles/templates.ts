// Create › Bundle models (DAT-248, WSP-02) and the YAML panel that the Deployments panel writes (Add › New job definition, Add existing job,
// New ETL pipeline and Add existing pipeline). The models follow those of the reference in what exists in the Datacube: Empty project.
// datacube.yml), Default Python (e.g. notebook and in the Next step, example pipeline), Default SQL (a job running an SQL
// notebook) and Data Flows pipelines (a ETL pipeline with src/<key>/transformations code and a job updating it). Every YAML generated here
// is read back by config.ts.
import type { BundleTemplateOptions, DeclarativePipeline, Job, JobTask, NotebookCell } from '@datacube/contracts-ts';
import { Refusal } from '@datacube/contracts-ts';

export const BUNDLE_TEMPLATES = ['empty', 'default-python', 'default-sql', 'lakeflow-pipelines'] as const;
export type BundleTemplate = typeof BUNDLE_TEMPLATES[number];
export type TemplateItem =
  | { path: string; kind: 'file'; content: string }
  | { path: string; kind: 'notebook'; language: 'python' | 'sql'; cells: NotebookCell[] };

const q = (value: string) => JSON.stringify(value);
/** datacube.yml of models: includes resources/*.yml (where the panel records jobs) and targets dev (default) and prod. */
export const bundleYaml = (name: string) => `# Bundle ${name}: resources and deployment targets (Datacube Asset Bundles).\nbundle:\n  name: ${name}\n\ninclude:\n  - resources/*.yml\n\ntargets:\n  dev:\n    mode: development\n    default: true\n  prod:\n    mode: production\n`;
/** File of a job with a notebook task (path relative to the resources/ folder). */
export const notebookJobYaml = (comment: string, key: string, name: string, taskKey: string, notebookPath: string) =>
  `# ${comment}\nresources:\n  jobs:\n    ${key}:\n      name: ${q(name)}\n      tasks:\n        - task_key: ${taskKey}\n          notebook_task:\n            notebook_path: ${q(notebookPath)}\n`;

/** Where the ETL pipeline writes: the catalog and schema (null: the personal schema, ${workspace.current_user.short_name}), and the language of the code. */
export interface EtlOptions { catalog: string; schema: string | null; language: 'sql' | 'python' }
export const PERSONAL_SCHEMA = '${workspace.current_user.short_name}';
/** The New ETL pipeline ETL reference: serverless, catalog, schema and code transformation folder glob. */
export const etlPipelineYaml = (comment: string, key: string, name: string, o: EtlOptions, include: string) =>
  `# ${comment}\nresources:\n  pipelines:\n    ${key}:\n      name: ${q(name)}\n      catalog: ${o.catalog}\n      schema: ${o.schema ?? PERSONAL_SCHEMA}\n      serverless: true\n      libraries:\n        - glob:\n            include: ${include}\n`;
/** Table name from resource key (o - is not accepted in table name). */
export const tableName = (key: string) => key.replace(/-/g, '_').replace(/^(\d)/, '_$1').slice(0, 56);
/** Example file in the transformations folder. It defines one table, like the first file in the Datacube ETL pipeline editor. */
export function sampleTransformation(key: string, language: 'sql' | 'python'): { name: string; content: string } {
  const table = `sample_${tableName(key)}`;
  if (language === 'python') return { name: `${table}.py`, content: `# A table of this pipeline. Each .py file in this folder defines one table with @dp.table and its columns (schema="name TYPE, ...").\nfrom pyspark import pipelines as dp\n\n\n@dp.table(schema="example BIGINT")\ndef ${table}():\n    return [{"example": 1}]\n` };
  return { name: `${table}.sql`, content: `-- A table of this pipeline. Each .sql file in this folder is one table: CREATE MATERIALIZED VIEW <name> AS SELECT ... or a SELECT named after the file.\nCREATE MATERIALIZED VIEW ${table} (example BIGINT) AS SELECT 1 AS example\n` };
}
/** The job that updates the bundle pipeline (pipeline_task with the resource id), and then runs the example notebook when there is. */
function refreshJobYaml(comment: string, key: string, name: string, pipelineKey: string, notebookPath: string | null): string {
  const tasks = [...(notebookPath ? ['        - task_key: notebook_task', '          notebook_task:', `            notebook_path: ${q(notebookPath)}`] : []),
    '        - task_key: refresh_pipeline', ...(notebookPath ? ['          depends_on:', '            - task_key: notebook_task'] : []), '          pipeline_task:', `            pipeline_id: \${resources.pipelines.${pipelineKey}.id}`];
  return `# ${comment}\nresources:\n  jobs:\n    ${key}:\n      name: ${q(name)}\n      tasks:\n${tasks.join('\n')}\n`;
}
const optionError = (field: string, message: string) => new Refusal(400, 'invalid_schema', [{ field: `options.${field}`, reason: 'invalid' }], { message });
/** Next step options for each model (those not in the model are rejected), with reference standards. */
export function templateOptions(template: BundleTemplate, o: BundleTemplateOptions = {}): { notebook: boolean; etl: EtlOptions | null } {
  const allowed: Record<BundleTemplate, (keyof BundleTemplateOptions)[]> = { 'empty': [], 'default-sql': [], 'default-python': ['notebook', 'pipeline', 'catalog', 'personalSchema', 'schema'], 'lakeflow-pipelines': ['catalog', 'personalSchema', 'schema', 'language'] };
  const extra = Object.keys(o).find(k => !allowed[template].includes(k as keyof BundleTemplateOptions));
  if (extra) throw optionError(extra, `The template ${template} has no option "${extra}".`);
  const etl = (language: 'sql' | 'python'): EtlOptions => {
    if (!o.catalog) throw optionError('catalog', 'Choose the default catalog of the pipeline.');
    const personal = o.personalSchema !== false;
    if (personal && o.schema) throw optionError('schema', 'With a personal schema, the schema is your user name; leave the schema out.');
    if (!personal && !o.schema) throw optionError('schema', 'Choose the schema of the pipeline, or use a personal schema.');
    return { catalog: o.catalog, schema: personal ? null : o.schema!, language };
  };
  if (template === 'lakeflow-pipelines') return { notebook: false, etl: etl(o.language ?? 'sql') };
  if (template === 'default-python') {
    if (!o.pipeline && (o.catalog || o.personalSchema !== undefined || o.schema)) throw optionError('pipeline', 'The catalog and schema are for the sample pipeline; include it or leave them out.');
    return { notebook: o.notebook !== false, etl: o.pipeline ? etl('python') : null };
  }
  return { notebook: template === 'default-sql', etl: null };
}

export function templateItems(name: string, template: BundleTemplate, options: BundleTemplateOptions = {}): TemplateItem[] {
  const items: TemplateItem[] = [{ path: 'datacube.yml', kind: 'file', content: bundleYaml(name) }];
  if (template === 'empty') return items;
  const chosen = templateOptions(template, options), job = `${name}_job`;
  if (template === 'lakeflow-pipelines' || template === 'default-python' && chosen.etl) {
    // Data Flows pipelines: resources/<name>_etl.pipeline.yml, src/<name>_etl/transformations code and job updating the pipeline.
    const etl = template === 'lakeflow-pipelines' ? `${name}_etl` : `${name}_pipeline`, sample = sampleTransformation(etl, chosen.etl!.language);
    items.push({ path: `resources/${etl}.pipeline.yml`, kind: 'file', content: etlPipelineYaml(`The ETL pipeline of ${name}. Each .sql or .py file in src/${etl}/transformations is a table; deploy the bundle to create or update it.`, etl, etl, chosen.etl!, `../src/${etl}/transformations/**`) });
    items.push({ path: `src/${etl}/transformations/${sample.name}`, kind: 'file', content: sample.content });
    if (template === 'default-python' && chosen.notebook) items.push(notebookItem(name, true, `resources/${job}.job.yml`));
    items.push({ path: `resources/${job}.job.yml`, kind: 'file', content: refreshJobYaml(`The job of ${name}: ${template === 'default-python' && chosen.notebook ? 'runs the sample notebook, then updates' : 'updates'} the pipeline ${etl}.`, job, job, etl, template === 'default-python' && chosen.notebook ? '../src/notebook' : null) });
    return items;
  }
  if (!chosen.notebook) return items;
  const python = template === 'default-python';
  items.push({ path: `resources/${name}.job.yml`, kind: 'file', content: notebookJobYaml(`The main job for ${name}.`, job, job, python ? 'notebook_task' : 'query_task', `../src/${python ? 'notebook' : 'query'}`) }, notebookItem(name, python, `resources/${name}.job.yml`));
  return items;
}
function notebookItem(name: string, python: boolean, jobFile: string): TemplateItem {
  const notebook = python ? 'notebook' : 'query';
  const intro = `# ${python ? 'Default notebook' : 'Default query'}\n\nThis ${python ? 'notebook' : 'SQL notebook'} runs in the job defined in ${jobFile}. Deploy the bundle from the Deployments panel, then run the job.`;
  return { path: `src/${notebook}`, kind: 'notebook', language: python ? 'python' : 'sql', cells: [
    { id: 'intro', kind: 'markdown', source: intro },
    python ? { id: 'main', kind: 'code', language: 'python', source: `print(${q(`Hello from the ${name} bundle`)})` } : { id: 'main', kind: 'code', language: 'sql', source: `SELECT ${`'Hello from the ${name} bundle'`} AS greeting` },
  ] as NotebookCell[] };
}

/** Resource key from a name (letters, numbers, - and _), such as the reference when generating the YAML of a job. */
export const resourceKey = (name: string) => name.replace(/^\[dev [^\]]*\]\s*/, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 100) || 'job';

const unsupported = (job: Job, what: string) => new Refusal(422, 'capability_unsupported', [{ field: 'jobId', reason: 'unsupported' }], { message: `The job "${job.name}" uses ${what}, which a bundle here cannot describe yet; it would be lost on the next deploy.` });
const empty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) ? !v.length : typeof v === 'object' ? Object.values(v as object).every(empty) : false);
const indent = (lines: string[], n: number) => lines.map(l => ' '.repeat(n) + l);
const EVENTS = [['onStart', 'on_start'], ['onSuccess', 'on_success'], ['onFailure', 'on_failure'], ['onDurationWarning', 'on_duration_warning_threshold_exceeded']] as const;
/** email_notifications (e-mails) or webhook_notifications (destinations: [{id}]) per event. */
function eventLines(name: string, value: Record<string, unknown> | undefined, destination: boolean): string[] {
  const out: string[] = [];
  for (const [field, key] of EVENTS) {
    const list = value?.[field];
    if (Array.isArray(list) && list.length) out.push(`  ${key}:`, ...list.map(v => destination ? `    - id: ${q(String(v))}` : `    - ${q(String(v))}`));
  }
  return out.length ? [`${name}:`, ...out] : [];
}
const healthLines = (name: string, rules: { metric: string; op: string; value: number }[] | undefined) => rules?.length ? [`${name}:`, '  rules:', ...rules.flatMap(r => [`    - metric: ${r.metric}`, `      op: ${r.op}`, `      value: ${r.value}`])] : [];
/** Five-field timer (Sun = 0) for the reference Quartz (Sun = 1; day of month or week with ?). */
export function cronToQuartz(cron: string): string | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];
  if (dom !== '*' && dow !== '*') return null;
  const days = dow === '*' ? '?' : dow.split(',').map(item => { const [range, step] = item.split('/'); return (range === '*' ? '*' : range!.split('-').map(n => String(Number(n) + 1)).join('-')) + (step ? `/${step}` : ''); }).join(',');
  return `0 ${minute} ${hour} ${dow === '*' ? dom : '?'} ${month} ${days}`;
}
const PERIODIC: Record<string, string> = { hours: 'HOURS', days: 'DAYS', weeks: 'WEEKS' };
/** schedule, trigger or continue from the job, with the pause_status now. */
function triggerLines(job: Job): string[] {
  const pause = `pause_status: ${job.scheduleState === 'paused' ? 'PAUSED' : 'UNPAUSED'}`;
  if (job.schedule) {
    const quartz = cronToQuartz(job.schedule.cron);
    if (!quartz) throw unsupported(job, `a schedule ("${job.schedule.cron}") that limits both the day of the month and the day of the week`);
    return ['schedule:', `  quartz_cron_expression: ${q(quartz)}`, `  timezone_id: ${q(job.schedule.timezone)}`, `  ${pause}`];
  }
  const t = job.trigger;
  if (!t) return [];
  if (t.kind === 'continuous') return ['continuous:', `  ${pause}`];
  if (t.kind === 'periodic') {
    if (!PERIODIC[t.unit]) throw unsupported(job, `a periodic trigger every ${t.interval} ${t.unit} (bundle triggers count hours, days or weeks)`);
    return ['trigger:', `  ${pause}`, '  periodic:', `    interval: ${t.interval}`, `    unit: ${PERIODIC[t.unit]}`];
  }
  return ['trigger:', `  ${pause}`, '  file_arrival:', `    url: ${q(t.url)}`,
    ...(t.minTimeBetweenTriggersSeconds !== undefined ? [`    min_time_between_triggers_seconds: ${t.minTimeBetweenTriggersSeconds}`] : []),
    ...(t.waitAfterLastChangeSeconds !== undefined ? [`    wait_after_last_change_seconds: ${t.waitAfterLastChangeSeconds}`] : [])];
}
const DEV_PREFIX = /^\[dev [^\]]*\]\s*/;
/** Generated YAML options: path writes the path of a notebook or workspace file (default: /Workspace/...); bundleRunAs accepts Run
 * as coming from datacube.yml run_as (the job deployed by a bundle with run_as). */
export interface JobYamlOptions { path?: (absolute: string) => string; bundleRunAs?: boolean }
const workspaceFile = (absolute: string) => '/Workspace' + absolute;
function taskLines(job: Job, task: JobTask, key: string, previous: string | null, path: (absolute: string) => string = workspaceFile): string[] {
  const t = task as JobTask & Record<string, unknown>;
  for (const field of ['forEach', 'budget'] as const) if (!empty(t[field])) throw unsupported(job, `"${field}" on the task ${task.id}`);
  if (task.metricThresholds?.timeoutSeconds !== undefined && task.metricThresholds.timeoutSeconds !== null && task.metricThresholds.timeoutSeconds !== task.timeoutSeconds) throw unsupported(job, `a duration threshold on the task ${task.id}`);
  const out = [`- task_key: ${key}`, ...(previous ? ['  depends_on:', `    - task_key: ${previous}`] : [])];
  if (task.kind === 'notebook') {
    // In a job with git_source, notebook_task without source comes from Git (as in reference): the workspace takes source: WORKSPACE.
    const git = task.notebook.source === 'GIT';
    out.push('  notebook_task:', `    notebook_path: ${q(git ? task.notebook.path.replace(/^\//, '') : path(task.notebook.path))}`, ...(git ? ['    source: GIT'] : job.gitSource ? ['    source: WORKSPACE'] : []));
    const params = Object.entries(task.notebook.parameters ?? {});
    if (params.length) out.push('    base_parameters:', ...params.map(([k, v]) => `      ${q(k)}: ${q(String((v as { value?: unknown }).value ?? ''))}`));
  } else if (task.kind === 'python_script') {
    if (task.pythonScript.source === 'GIT') throw unsupported(job, `a Python file from a Git provider (task ${task.id})`);
    out.push('  spark_python_task:', `    python_file: ${q(path(task.pythonScript.path))}`);
    if (task.pythonScript.parameters?.length) out.push('    parameters:', ...task.pythonScript.parameters.map(p => `      - ${q(p)}`));
  } else if (task.kind === 'query') {
    if (!empty(task.parameters)) throw unsupported(job, `query parameters (task ${task.id})`);
    out.push('  sql_task:', '    query:', `      query_id: ${q(task.query.id)}`);
  } else if (task.kind === 'pipeline' && 'pipelineId' in task.pipeline) {
    out.push('  pipeline_task:', `    pipeline_id: ${q(task.pipeline.pipelineId)}`, ...(task.pipeline.fullRefresh ? ['    full_refresh: true'] : []));
  } else throw unsupported(job, `a ${task.kind === 'pipeline' ? 'versioned ETL pipeline' : task.kind.replace('_', ' ')} task (${task.id})`);
  if (task.timeoutSeconds !== undefined) out.push(`  timeout_seconds: ${task.timeoutSeconds}`);
  if (task.retries) out.push(`  max_retries: ${task.retries.max}`, `  min_retry_interval_millis: ${(task.retries.minIntervalSeconds ?? 0) * 1000}`, `  retry_on_timeout: ${task.retries.retryOnTimeout === true}`);
  if (task.disabled) out.push('  disabled: true');
  out.push(...indent(eventLines('webhook_notifications', task.notifications as Record<string, unknown> | undefined, true), 2));
  if (task.notifications?.alertOnLastAttempt !== undefined) out.push('  notification_settings:', `    alert_on_last_attempt: ${task.notifications.alertOnLastAttempt}`);
  out.push(...indent(healthLines('health', task.metricThresholds?.rules), 2));
  return out;
}
/**
 * * YAML of an existing job (Add existing job), such as the "bundle generator job" of the reference: agenda or trigger (with the pause_status of now),
 * tags, warnings, health, Git settings and tasks in the order they run (depends_on of the previous). He refuses what the bundle would lose in the deploy.
 */
export function existingJobYaml(job: Job, key: string, tags: { key: string; value?: string }[] = [], options: JobYamlOptions = {}): string {
  const j = job as Job & Record<string, unknown>;
  if (!empty(j.compute)) throw unsupported(job, 'a compute setting');
  if (!options.bundleRunAs && job.runAs && job.runAs !== job.ownerSubjectId) throw unsupported(job, 'Run as another identity (set run_as in datacube.yml instead)');
  const used = new Set<string>();
  const taskKey = (id: string) => { const base = id.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 90) || 'task'; let k = base; for (let n = 2; used.has(k); n++) k = `${base}_${n}`; used.add(k); return k; };
  const dev = DEV_PREFIX.test(job.name);
  const lines = [`name: ${q(job.name.replace(DEV_PREFIX, ''))}`];
  if (job.description) lines.push(`description: ${q(job.description)}`);
  if (job.maxConcurrentRuns) lines.push(`max_concurrent_runs: ${job.maxConcurrentRuns}`);
  if (job.timeoutSeconds) lines.push(`timeout_seconds: ${job.timeoutSeconds}`);
  if (job.queue) lines.push('queue:', `  enabled: ${job.queue.enabled === true}`);
  if (job.parameters?.length) lines.push('parameters:', ...job.parameters.flatMap(p => [`  - name: ${q(p.name)}`, `    default: ${q(p.default)}`]));
  lines.push(...triggerLines(job));
  // Job page tags have seen the map YAML tags (without system tags); the dev tag of a job deployed in development does not return (deploy puts yours).
  const own = tags.filter(tag => !/^(system|class|ai)\./.test(tag.key) && !(dev && tag.key === 'dev'));
  if (own.length) lines.push('tags:', ...own.map(tag => `  ${q(tag.key)}: ${q(tag.value ?? '')}`));
  lines.push(...eventLines('email_notifications', j.emailNotifications as Record<string, unknown> | undefined, false), ...eventLines('webhook_notifications', j.notifications as Record<string, unknown> | undefined, true));
  const n = job.notifications;
  if (n?.noAlertForSkipped !== undefined || n?.noAlertForCanceled !== undefined) lines.push('notification_settings:', ...(n.noAlertForSkipped !== undefined ? [`  no_alert_for_skipped_runs: ${n.noAlertForSkipped}`] : []), ...(n.noAlertForCanceled !== undefined ? [`  no_alert_for_canceled_runs: ${n.noAlertForCanceled}`] : []));
  const health = job.health?.rules?.length ? job.health.rules : job.health?.durationWarningSeconds ? [{ metric: 'RUN_DURATION_SECONDS', op: 'GREATER_THAN', value: job.health.durationWarningSeconds }] : undefined;
  lines.push(...healthLines('health', health));
  if (job.gitSource) lines.push('git_source:', `  git_url: ${q(job.gitSource.url)}`, `  git_provider: ${job.gitSource.provider}`, `  git_${job.gitSource.reference.kind}: ${q(job.gitSource.reference.value)}`);
  const keys = job.tasks.map(t => taskKey(t.id));
  lines.push('tasks:', ...indent(job.tasks.flatMap((t, n) => taskLines(job, t, keys[n]!, n ? keys[n - 1]! : null, options.path)), 2));
  return `# The job "${job.name.replace(/\s+/g, ' ')}", added with Bundle resources › Add existing job.\nresources:\n  jobs:\n    ${key}:\n${indent(lines, 6).join('\n')}\n`;
}

/** Adds a pattern to include datacube.yml (without including: create the list at the end; with block list: new item at the end of it). */
export function addInclude(source: string, pattern: string): string | null {
  const lines = source.split(/\r?\n/);
  const at = lines.findIndex(l => /^include\s*:/.test(l));
  if (at < 0) return `${source.replace(/\s*$/, '')}\n\ninclude:\n  - ${pattern}\n`;
  if (!/^include\s*:\s*(#.*)?$/.test(lines[at]!)) return null;
  let last = at, prefix = '  - ';
  for (let k = at + 1; k < lines.length; k++) {
    const l = lines[k]!;
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const m = /^(\s*)-\s/.exec(l);
    if (!m) break;
    last = k; prefix = `${m[1]}- `;
  }
  lines.splice(last + 1, 0, `${prefix}${pattern}`);
  return lines.join('\n');
}

const DDL: Record<string, string> = { string: 'STRING', integer: 'BIGINT', boolean: 'BOOLEAN', date: 'DATE', timestamp: 'TIMESTAMP', binary: 'BINARY' };
type SourceColumn = { name: string; type: string; nullable?: boolean; precision?: number; scale?: number };
const ddlOf = (columns: SourceColumn[]) => columns.map(c => `${c.name} ${c.type === 'decimal' ? `DECIMAL(${c.precision},${c.scale})` : DDL[c.type] ?? c.type.toUpperCase()}${c.nullable === false ? ' NOT NULL' : ''}`).join(', ');
const DEFAULT_BUDGET = { cpuMillis: 60000, memoryBytes: 268435456, timeoutSeconds: 120, inputBytes: 1048576, outputBytes: 16777216, egressHosts: [] as string[], maxCalls: 0 };
const pipelineUnsupported = (name: string, what: string) => new Refusal(422, 'capability_unsupported', [{ field: 'pipelineId', reason: 'unsupported' }], { message: `The ETL pipeline "${name}" uses ${what}, which a bundle here cannot describe yet; it would be lost on the next deploy.` });
/**
 * * Add existing pipeline, such as the "bundle generate pipeline" of the reference: the YAML of the resource (catalogue, schema, continued and code
 * glob) and a file per table in src/<key>/transformations (.sql with CREATE MATERIALIZED VIEW and columns; .py with schema= on @dp.table).
 */
export function existingPipelineYaml(pipeline: DeclarativePipeline, key: string): { yaml: string; files: { name: string; content: string }[] } {
  const d = pipeline.definition, name = d.name.replace(DEV_PREFIX, '');
  if (d.compute?.kind === 'pool') throw pipelineUnsupported(name, 'a compute pool');
  const b = d.budget as typeof DEFAULT_BUDGET;
  if (Object.entries(DEFAULT_BUDGET).some(([k, v]) => JSON.stringify(b[k as keyof typeof b]) !== JSON.stringify(v))) throw pipelineUnsupported(name, 'a compute budget other than the default one');
  const files = d.sources.map(source => {
    if (source.inputs.some(input => !input.followLatest)) throw pipelineUnsupported(name, `a table pinned to one version in ${source.name}`);
    const ddl = ddlOf(source.outputSchema.columns as SourceColumn[]);
    if (source.language === 'python') {
      const code = source.python ?? '', decorator = /@(\s*(?:dp|dlt)\s*\.\s*(?:table|materialized_view)\b)(\s*\(([^)]*)\))?/.exec(code);
      if (!decorator) throw pipelineUnsupported(name, `a Python file without @dp.table (${source.name})`);
      const args = (decorator[3] ?? '').replace(/(^|,)\s*schema\s*=\s*(['"])[^'"]*\2\s*/, '$1').replace(/^\s*,\s*|\s*,\s*$/g, '').trim();
      const fixed = `@${decorator[1]}(schema=${q(ddl)}${args ? `, ${args}` : ''})`;
      return { name: `${source.name}.py`, content: code.slice(0, decorator.index) + fixed + code.slice(decorator.index + decorator[0].length) };
    }
    const sql = (source.sql ?? '').replace(/;\s*$/, ''), lead = /^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*/.exec(sql)![0];
    return { name: `${source.name}.sql`, content: `${lead.trim() ? `${lead.trim()}\n` : ''}CREATE MATERIALIZED VIEW ${source.name} (${ddl}) AS\n${sql.slice(lead.length).trim()}\n` };
  });
  const lines = [`name: ${q(name)}`, `catalog: ${d.catalog}`, `schema: ${d.schema}`, 'serverless: true', ...(d.mode === 'continuous' ? ['continuous: true'] : []), 'libraries:', '  - glob:', `      include: ../src/${key}/transformations/**`];
  return { yaml: `# The ETL pipeline "${name.replace(/\s+/g, ' ')}", added with Bundle resources › Add existing pipeline.\nresources:\n  pipelines:\n    ${key}:\n${indent(lines, 6).join('\n')}\n`, files };
}
