// Configuration of a bundle (DAT-248, WSP-02; the reference product Asset Bundles): datacube.yml plus the `include` files, with `variables`
// (default, target value and ${var.<nome>}), ${bundle.*} and ${workspace.current_user.*} substitutions, `run_as`, `permissions` and jobs of
// resources.jobs with notebook_task, spark_python_task, sql_task and pipeline_task tasks. Round 4: schedule (Quartz), trigger, continued, tags,
// warnings, health, git_source and, in the tasks, depends_on (the current in which the Datacube runs the tasks), retracts and warnings. Path
// relative is worth from the file that wrote it, as in the reference. Also in the 4 round: resources.pipelines (Datacube ETL pipelines:
// catalog, schema, continued, serverless, library with file and glob of .sql and .py, permissions) and ${resources.pipelines.<chave>.id}.
// What stays outside of supported is refused with the key (or line), never ignored.
import { quartzToCron } from '@datacube/alerts';
import { Refusal } from '@datacube/contracts-ts';
import { BundleYamlError, parseYaml } from './yaml.ts';

export const BUNDLE_FILE = 'datacube.yml';
export const LEGACY_BUNDLE_FILE = 'databricks.yml';
export type Mode = 'development' | 'production';
export type PrincipalKind = 'user' | 'group' | 'service';
export interface PrincipalRef { kind: PrincipalKind; name: string; at: string }
export type Level = 'view' | 'run' | 'manage';
export interface Grant { principal: PrincipalRef; level: Level }
/** Notices by event: e-mails (email_notifications) or Datacube notification destinations (webhook_notifications, by id). */
export type Events<T> = { onStart?: T[]; onSuccess?: T[]; onFailure?: T[]; onDurationWarning?: T[] };
export type Retries = { max: number; minIntervalSeconds: number; retryOnTimeout: boolean };
export type HealthRule = { metric: 'RUN_DURATION_SECONDS'; op: 'GREATER_THAN'; value: number };
interface TaskBase {
  key: string; at: string; timeoutSeconds?: number;
  /** depends_on: the previous task of the current (here the tasks of a job run one after the other). */
  dependsOn: string | null;
  retries?: Retries; disabled?: boolean; notifications?: Events<string> & { alertOnLastAttempt?: boolean }; health?: HealthRule[];
}
export type BundleTask =
  | TaskBase & { kind: 'notebook'; path: string; parameters: Record<string, string>; source: 'WORKSPACE' | 'GIT' }
  | TaskBase & { kind: 'python_script'; path: string; args: string[] }
  | TaskBase & { kind: 'query'; queryId: string }
  | TaskBase & { kind: 'pipeline'; pipelineId: string; fullRefresh: boolean };
/** schedule (Quartz already converted to the five-field cron of the scheduler), trigger (periodic or file_arrival) or continued. */
export type BundleTrigger =
  | { kind: 'schedule'; cron: string; quartz: string; timezone: string }
  | { kind: 'periodic'; interval: number; unit: 'hours' | 'days' | 'weeks' }
  | { kind: 'file_arrival'; url: string; minTimeBetweenTriggersSeconds?: number; waitAfterLastChangeSeconds?: number }
  | { kind: 'continuous' };
export type PauseStatus = 'PAUSED' | 'UNPAUSED';
export interface BundleGitSource { provider: string; url: string; reference: { kind: 'branch' | 'tag' | 'commit'; value: string } }
export interface BundleJob {
  key: string; name: string; description?: string; maxConcurrentRuns?: number; timeoutSeconds?: number; queue?: boolean;
  parameters: { name: string; default: string }[]; tasks: BundleTask[]; grants: Grant[];
  /** Job schedule or trigger and pause_status written in YAML (without it: paused in development, active in production). */
  trigger?: BundleTrigger; pauseStatus?: PauseStatus;
  /** YAML tags (key and value): Job page tags. */
  tags: BundleTag[];
  emailNotifications?: Events<string>; notifications?: Events<string> & { noAlertForSkipped?: boolean; noAlertForCanceled?: boolean };
  health?: HealthRule[]; gitSource?: BundleGitSource;
  /** File (relative to the bundle folder) that defines the job; the path of the tasks depart from its folder. */
  file: string;
}
export interface BundleTarget { name: string; mode: Mode; default: boolean }
/** File or source folder of a pipeline (libraries: file or glob) relative to the bundle file that wrote it. */
export interface BundleLibrary { kind: 'file' | 'glob'; path: string; at: string }
/** resources.pipelines.<key>: a ETL (declarative) pipeline of Datacube, with the catalog and schema where it records the tables. */
export interface BundlePipeline { key: string; name: string; catalog: string; schema: string; continuous: boolean; libraries: BundleLibrary[]; grants: Grant[]; file: string }
export interface BundleDashboard { key: string; title?: string; assetPath: string; file: string; grants: Grant[] }
export interface BundleConfig { name: string; targets: BundleTarget[]; target: BundleTarget; jobs: BundleJob[]; pipelines: BundlePipeline[]; dashboards: BundleDashboard[]; runAs: PrincipalRef | null; include: string[] }
/** ${resources.pipelines.<chave>.id} in a task: the pipeline id that the same deploy deploys. */
export const PIPELINE_REF = /^\$\{resources\.pipelines\.([A-Za-z0-9_-]{1,100})\.id\}$/;
/** A bundle YAML file: path relative to the bundle folder and contents. */
export interface BundleSource { path: string; content: string }
export interface BundleContext { userName: string; target?: string }

const NAME = /^[A-Za-z0-9_-]{1,128}$/;
const KEY = /^[A-Za-z0-9_-]{1,100}$/;
const VAR = /^[A-Za-z_][A-Za-z0-9_-]{0,99}$/;
const ROOT_KEYS = ['bundle', 'include', 'variables', 'targets', 'resources', 'permissions', 'run_as'];
const INCLUDED_KEYS = ['resources', 'variables'];
const TASK_KINDS = ['notebook_task', 'spark_python_task', 'sql_task', 'pipeline_task'] as const;
export const MAX_INCLUDED = 50;

// The Problem field is an identifier: tasks[0] turns tasks.0 (the readable path goes in the message).
const fieldOf = (path: string) => path.replace(/\[(\d+)\]/g, '.$1').replace(/[^A-Za-z0-9_.:-]/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 128) || 'yaml';
export const problem = (field: string, message: string, file = BUNDLE_FILE) => new Refusal(422, 'capability_unsupported', [{ field: fieldOf(field), reason: 'unsupported' }], { message: `${file}: ${message}` });
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const joined = (path: string, key: string) => path ? `${path}.${key}` : key;
function only(value: Record<string, unknown>, path: string, keys: readonly string[], file: string) {
  for (const k of Object.keys(value)) if (!keys.includes(k)) throw problem(joined(path, k), `"${joined(path, k)}" is not supported in this installation (supported here: ${keys.join(', ')}).`, file);
}
const scalarText = (v: unknown) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/** Reads a YAML file from the bundle (the root or one included) and checks the first level keys. */
export function readSource(source: BundleSource, root: boolean): Record<string, unknown> {
  let doc: unknown;
  try { doc = parseYaml(source.content); } catch (e) { if (e instanceof BundleYamlError) throw problem('yaml', `line ${e.line}: ${e.message}`, source.path); throw e; }
  if (doc === null && !root) return {};
  if (!isMap(doc)) throw problem('yaml', root ? 'the file must be a mapping with "bundle".' : 'the file must be a mapping.', source.path);
  only(doc, '', root ? ROOT_KEYS : INCLUDED_KEYS, source.path);
  return doc;
}

/** datacube.yml `include` Standards: paths relative to the bundle folder, with * and ** (as in reference). */
export function includePatterns(doc: Record<string, unknown>): string[] {
  if (doc.include === undefined || doc.include === null) return [];
  if (!Array.isArray(doc.include)) throw problem('include', '"include" is a list of paths.');
  if (doc.include.length > MAX_INCLUDED) throw problem('include', `up to ${MAX_INCLUDED} paths in "include".`);
  return doc.include.map((p, n) => {
    if (typeof p !== 'string' || !p.trim()) throw problem(`include[${n}]`, `"include[${n}]" must be a path.`);
    const clean = p.trim().replace(/^\.\//, '');
    if (clean.startsWith('/') || clean.split('/').some(part => part === '..' || part === '')) throw problem(`include[${n}]`, `"${p}" must be a path inside the bundle folder.`);
    if (!/\.ya?ml$/i.test(clean)) throw problem(`include[${n}]`, `"${p}" must name .yml or .yaml files.`);
    return clean;
  });
}
/** Home a pattern of inclusion with a relative path: * is only one folder; ** covers zero or more folders. */
export function matchInclude(pattern: string, path: string): boolean {
  let re = '';
  for (let k = 0; k < pattern.length; k++) {
    const c = pattern[k]!;
    if (c === '*' && pattern[k + 1] === '*') { re += pattern[k + 2] === '/' ? '(?:[^/]+/)*' : '.*'; k += pattern[k + 2] === '/' ? 2 : 1; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(path);
}
export const isGlob = (pattern: string) => /[*?]/.test(pattern);

// —— Substitutions ——
/** short_name of the reference: the user part before @, with what is not letter or number exchanged by _. */
export const shortName = (userName: string) => (userName.split('@')[0] || userName).replace(/[^A-Za-z0-9]+/g, '_').toLowerCase().slice(0, 64) || 'user';
const REF = /\$\{([^}]*)\}/g;
function substitute(value: unknown, path: string, file: string, lookup: (ref: string, path: string, file: string) => string): unknown {
  if (typeof value === 'string') return value.includes('${') ? value.replace(REF, (_m, ref: string) => lookup(ref.trim(), path, file)) : value;
  if (Array.isArray(value)) return value.map((v, n) => substitute(v, `${path}[${n}]`, file, lookup));
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, joined(path, k), file, lookup)]));
  return value;
}

// —— Field readers ———
const text = (v: unknown, path: string, file: string, max = 4096): string => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw problem(path, `"${path}" must be a text.`, file); return v; };
function integer(v: unknown, path: string, file: string, min: number, max: number): number {
  const n = typeof v === 'string' && /^-?[0-9]{1,10}$/.test(v.trim()) ? Number(v.trim()) : v;
  if (!Number.isInteger(n) || (n as number) < min || (n as number) > max) throw problem(path, `"${path}" is a whole number from ${min} to ${max}.`, file);
  return n as number;
}
function boolean(v: unknown, path: string, file: string): boolean {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 'false') return v === 'true';
  throw problem(path, `"${path}" is true or false.`, file);
}
function principal(v: Record<string, unknown>, path: string, file: string, kinds: PrincipalKind[], extra: string[] = []): PrincipalRef {
  const fields: Record<PrincipalKind, string> = { user: 'user_name', group: 'group_name', service: 'service_principal_name' };
  only(v, path, [...kinds.map(k => fields[k]), ...extra], file);
  const found = kinds.filter(k => v[fields[k]] !== undefined);
  if (found.length !== 1) throw problem(path, `"${path}" names exactly one of ${kinds.map(k => fields[k]).join(', ')}.`, file);
  const kind = found[0]!;
  return { kind, name: text(v[fields[kind]], joined(path, fields[kind]), file, 256), at: path };
}
const TOP_LEVELS: Record<string, Level> = { CAN_VIEW: 'view', CAN_RUN: 'run', CAN_MANAGE: 'manage' };
const JOB_LEVELS: Record<string, Level> = { CAN_VIEW: 'view', CAN_MANAGE_RUN: 'run', CAN_MANAGE: 'manage' };
const RANK: Record<Level, number> = { view: 1, run: 2, manage: 3 };
function grants(v: unknown, path: string, file: string, levels: Record<string, Level>): Grant[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 100) throw problem(path, `"${path}" is a list of up to 100 permissions.`, file);
  return v.map((item, n) => {
    const at = `${path}[${n}]`;
    if (!isMap(item)) throw problem(at, `"${at}" must be a mapping with level and user_name, group_name or service_principal_name.`, file);
    if (item.level === 'IS_OWNER') throw problem(`${at}.level`, 'IS_OWNER is not supported here: the person who first deploys the job owns it.', file);
    const level = typeof item.level === 'string' ? levels[item.level] : undefined;
    if (!level) throw problem(`${at}.level`, `"level" is one of ${Object.keys(levels).join(', ')}.`, file);
    return { principal: principal(item, at, file, ['user', 'group', 'service'], ['level']), level };
  });
}
/** Add the upper permissions (every job) with the job: per person or group is worth the highest level. */
function mergeGrants(...lists: Grant[][]): Grant[] {
  const out = new Map<string, Grant>();
  for (const g of lists.flat()) {
    const id = `${g.principal.kind}\n${g.principal.name}`, prev = out.get(id);
    if (!prev || RANK[g.level] > RANK[prev.level]) out.set(id, g);
  }
  return [...out.values()];
}
function runAsOf(v: unknown, path: string, file: string): PrincipalRef | null {
  if (v === undefined || v === null) return null;
  if (!isMap(v)) throw problem(path, `"${path}" is a mapping with user_name or service_principal_name.`, file);
  return principal(v, path, file, ['user', 'service']);
}

// — — — — Agenda, trigger, warnings, health, Git and tags (such as job keys in reference) — — — —
const EVENT_KEYS: Record<string, keyof Events<string>> = { on_start: 'onStart', on_success: 'onSuccess', on_failure: 'onFailure', on_duration_warning_threshold_exceeded: 'onDurationWarning' };
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,189}$/;
/** email_notifications (e-mails) or webhook_notifications (notification destinations: [{id}]) per event. */
function events(v: unknown, path: string, file: string, kind: 'email' | 'destination', extra: string[] = []): Events<string> {
  if (!isMap(v)) throw problem(path, `"${path}" must be a mapping.`, file);
  only(v, path, [...Object.keys(EVENT_KEYS), ...extra], file);
  const out: Events<string> = {};
  for (const [key, field] of Object.entries(EVENT_KEYS)) {
    const list = v[key];
    if (list === undefined || list === null) continue;
    const at = `${path}.${key}`, max = kind === 'email' ? 20 : 3;
    if (!Array.isArray(list) || list.length > max) throw problem(at, `"${at}" is a list of up to ${max} ${kind === 'email' ? 'e-mail addresses' : 'notification destinations ({id: ...})'}.`, file);
    const values = list.map((item, n) => {
      if (kind === 'email') { if (typeof item !== 'string' || !EMAIL.test(item.trim())) throw problem(`${at}[${n}]`, `"${at}[${n}]" is an e-mail address.`, file); return item.trim(); }
      if (!isMap(item)) throw problem(`${at}[${n}]`, `"${at}[${n}]" is a mapping with the id of a notification destination.`, file);
      only(item, `${at}[${n}]`, ['id'], file);
      return text(String(item.id ?? ''), `${at}[${n}].id`, file, 128);
    });
    if (new Set(values).size !== values.length) throw problem(at, `each value appears once in "${at}".`, file);
    if (values.length) out[field] = values;
  }
  return out;
}
function healthRules(v: unknown, path: string, file: string): HealthRule[] {
  if (!isMap(v)) throw problem(path, `"${path}" is a mapping with "rules".`, file);
  only(v, path, ['rules'], file);
  if (!Array.isArray(v.rules) || v.rules.length > 1) throw problem(`${path}.rules`, `"${path}.rules" has one rule here (RUN_DURATION_SECONDS GREATER_THAN a number of seconds).`, file);
  return v.rules.map((r, n) => {
    const at = `${path}.rules[${n}]`;
    if (!isMap(r)) throw problem(at, `"${at}" must be a mapping.`, file);
    only(r, at, ['metric', 'op', 'value'], file);
    if (r.metric !== 'RUN_DURATION_SECONDS') throw problem(`${at}.metric`, '"metric" is RUN_DURATION_SECONDS here.', file);
    if (r.op !== 'GREATER_THAN') throw problem(`${at}.op`, '"op" is GREATER_THAN.', file);
    return { metric: 'RUN_DURATION_SECONDS' as const, op: 'GREATER_THAN' as const, value: integer(r.value, `${at}.value`, file, 1, 2147483647) };
  });
}
function pauseStatus(v: unknown, path: string, file: string): PauseStatus | undefined {
  if (v === undefined || v === null) return undefined;
  if (v !== 'PAUSED' && v !== 'UNPAUSED') throw problem(path, '"pause_status" is PAUSED or UNPAUSED.', file);
  return v;
}
const PROVIDERS = ['gitHub', 'gitHubEnterprise', 'bitbucketCloud', 'bitbucketServer', 'azureDevOpsServices', 'gitLab', 'gitLabEnterpriseEdition', 'awsCodeCommit'];
function gitSourceOf(v: unknown, path: string, file: string): BundleGitSource {
  if (!isMap(v)) throw problem(path, `"${path}" must be a mapping.`, file);
  only(v, path, ['git_url', 'git_provider', 'git_branch', 'git_tag', 'git_commit'], file);
  const url = text(v.git_url, `${path}.git_url`, file, 2048);
  if (!/^https:\/\/[^\s/@]+\/[^\s@]+$/.test(url)) throw problem(`${path}.git_url`, '"git_url" is an https URL of the repository, without a user name or token.', file);
  if (typeof v.git_provider !== 'string' || !PROVIDERS.includes(v.git_provider)) throw problem(`${path}.git_provider`, `"git_provider" is one of ${PROVIDERS.join(', ')}.`, file);
  const refs = (['branch', 'tag', 'commit'] as const).filter(k => v[`git_${k}`] !== undefined);
  if (refs.length !== 1) throw problem(path, `"${path}" names exactly one of git_branch, git_tag, git_commit.`, file);
  const kind = refs[0]!;
  return { provider: v.git_provider, url, reference: { kind, value: text(String(v[`git_${kind}`] ?? ''), `${path}.git_${kind}`, file, 255) } };
}
const knownZone = (zone: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; } };
const PERIODIC_UNITS: Record<string, 'hours' | 'days' | 'weeks'> = { HOURS: 'hours', DAYS: 'days', WEEKS: 'weeks' };
/** schedule, trigger and continued from the job (only one of them, as in the reference) and the pause_status. */
function triggerOf(value: Record<string, unknown>, path: string, file: string): { trigger?: BundleTrigger; pauseStatus?: PauseStatus } {
  const given = (['schedule', 'trigger', 'continuous'] as const).filter(k => value[k] !== undefined && value[k] !== null);
  if (given.length > 1) throw problem(path, `a job has only one of schedule, trigger and continuous (here: ${given.join(', ')}).`, file);
  if (!given.length) return {};
  const key = given[0]!, at = `${path}.${key}`, v = value[key];
  if (!isMap(v)) throw problem(at, `"${at}" must be a mapping.`, file);
  if (key === 'continuous') {
    only(v, at, ['pause_status'], file);
    return { trigger: { kind: 'continuous' }, pauseStatus: pauseStatus(v.pause_status, `${at}.pause_status`, file) };
  }
  if (key === 'schedule') {
    only(v, at, ['quartz_cron_expression', 'timezone_id', 'pause_status'], file);
    const quartz = text(v.quartz_cron_expression, `${at}.quartz_cron_expression`, file, 128).trim().replace(/\s+/g, ' ');
    let cron: string;
    try { cron = quartzToCron(quartz); } catch { throw problem(`${at}.quartz_cron_expression`, `"${quartz}" is not a Quartz cron expression this installation runs: seconds 0, then minutes, hours, day of month, month and day of week (one of them ?), without L, W or #. Example: "0 0 8 * * ?".`, file); }
    const timezone = text(v.timezone_id, `${at}.timezone_id`, file, 64);
    if (!/^(UTC|[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2})$/.test(timezone) || !knownZone(timezone)) throw problem(`${at}.timezone_id`, `"${timezone}" is not a time zone ID this installation knows (for example UTC or America/Sao_Paulo).`, file);
    return { trigger: { kind: 'schedule', cron, quartz, timezone }, pauseStatus: pauseStatus(v.pause_status, `${at}.pause_status`, file) };
  }
  only(v, at, ['pause_status', 'periodic', 'file_arrival', 'table_update'], file);
  if (v.table_update !== undefined) throw problem(`${at}.table_update`, '"table_update" triggers are not supported in this installation (supported here: periodic, file_arrival).', file);
  const kinds = (['periodic', 'file_arrival'] as const).filter(k => v[k] !== undefined);
  if (kinds.length !== 1) throw problem(at, `"${at}" has exactly one of periodic, file_arrival.`, file);
  const pause = pauseStatus(v.pause_status, `${at}.pause_status`, file), body = v[kinds[0]!], bodyAt = `${at}.${kinds[0]}`;
  if (!isMap(body)) throw problem(bodyAt, `"${bodyAt}" must be a mapping.`, file);
  if (kinds[0] === 'periodic') {
    only(body, bodyAt, ['interval', 'unit'], file);
    const unit = typeof body.unit === 'string' ? PERIODIC_UNITS[body.unit] : undefined;
    if (!unit) throw problem(`${bodyAt}.unit`, '"unit" is HOURS, DAYS or WEEKS.', file);
    return { trigger: { kind: 'periodic', interval: integer(body.interval, `${bodyAt}.interval`, file, 1, 1000), unit }, pauseStatus: pause };
  }
  only(body, bodyAt, ['url', 'min_time_between_triggers_seconds', 'wait_after_last_change_seconds'], file);
  const trigger: BundleTrigger = { kind: 'file_arrival', url: text(body.url, `${bodyAt}.url`, file, 1100) };
  if (!/^\/Volumes\/[^/]+\/[^/]+\/[^/]+(\/[^/]+)*\/?$/.test(trigger.url)) throw problem(`${bodyAt}.url`, '"url" is a folder of a volume: /Volumes/<catalog>/<schema>/<volume>/...', file);
  if (body.min_time_between_triggers_seconds !== undefined) trigger.minTimeBetweenTriggersSeconds = integer(body.min_time_between_triggers_seconds, `${bodyAt}.min_time_between_triggers_seconds`, file, 60, 86400);
  if (body.wait_after_last_change_seconds !== undefined) trigger.waitAfterLastChangeSeconds = integer(body.wait_after_last_change_seconds, `${bodyAt}.wait_after_last_change_seconds`, file, 60, 86400);
  return { trigger, pauseStatus: pause };
}
// Job tags: same as in the Job page Tags section (optional key and value; key without . , - = / or :) up to 50.
export interface BundleTag { key: string; value: string }
export const MAX_TAGS = 50;
const TAG_KEY = /^[^.,\-=/:\s][^.,\-=/:]{0,255}$/;
function tagsOf(v: unknown, path: string, file: string): BundleTag[] {
  if (v === undefined || v === null) return [];
  if (!isMap(v)) throw problem(path, `"${path}" is a mapping of tag keys and values.`, file);
  const out = Object.entries(v).map(([key, value]) => {
    if (value !== null && !scalarText(value)) throw problem(`${path}.${key}`, 'a tag value is a text.', file);
    const text = value === null ? '' : String(value);
    if (!TAG_KEY.test(key)) throw problem(`${path}.${key}`, `the tag key "${key}" cannot contain . , - = / or : (up to 256 characters).`, file);
    if (text.length > 256) throw problem(`${path}.${key}`, 'a tag value has up to 256 characters.', file);
    return { key, value: text };
  });
  if (out.length > MAX_TAGS) throw problem(path, `up to ${MAX_TAGS} tags per job.`, file);
  return out;
}

function task(raw: unknown, at: string, file: string, git: boolean): BundleTask {
  if (!isMap(raw)) throw problem(at, `"${at}" must be a mapping.`, file);
  only(raw, at, ['task_key', ...TASK_KINDS, 'timeout_seconds', 'depends_on', 'run_if', 'max_retries', 'min_retry_interval_millis', 'retry_on_timeout', 'disabled', 'webhook_notifications', 'notification_settings', 'health'], file);
  const key = text(raw.task_key, `${at}.task_key`, file, 100);
  if (!KEY.test(key)) throw problem(`${at}.task_key`, '"task_key" has only letters, numbers, dashes and underscores.', file);
  const kinds = TASK_KINDS.filter(k => raw[k] !== undefined);
  if (kinds.length !== 1) throw problem(at, `each task needs exactly one of ${TASK_KINDS.join(', ')} (the task types supported in this installation).`, file);
  // depends_on: here the tasks of a job run one after another, so each task depends on at most one (the previous).
  let dependsOn: string | null = null;
  if (raw.depends_on !== undefined && raw.depends_on !== null) {
    const list = raw.depends_on, dAt = `${at}.depends_on`;
    if (!Array.isArray(list) || list.length > 1) throw problem(dAt, 'the tasks of a job run one after another in this installation: "depends_on" names the one task that runs before this one.', file);
    if (list.length) {
      const item = list[0];
      if (!isMap(item)) throw problem(`${dAt}[0]`, `"${dAt}[0]" is a mapping with "task_key".`, file);
      only(item, `${dAt}[0]`, ['task_key'], file);
      dependsOn = text(item.task_key, `${dAt}[0].task_key`, file, 100);
    }
  }
  if (raw.run_if !== undefined && raw.run_if !== 'ALL_SUCCESS') throw problem(`${at}.run_if`, '"run_if" is ALL_SUCCESS here: a task runs when the task before it succeeded.', file);
  const base: TaskBase = { key, at, dependsOn, ...(raw.timeout_seconds !== undefined ? { timeoutSeconds: integer(raw.timeout_seconds, `${at}.timeout_seconds`, file, 0, 2147483647) } : {}) };
  if (raw.max_retries !== undefined || raw.min_retry_interval_millis !== undefined || raw.retry_on_timeout !== undefined) {
    const millis = raw.min_retry_interval_millis === undefined ? 0 : integer(raw.min_retry_interval_millis, `${at}.min_retry_interval_millis`, file, 0, 86400000);
    if (millis % 1000) throw problem(`${at}.min_retry_interval_millis`, '"min_retry_interval_millis" is a whole number of seconds here (a multiple of 1000).', file);
    base.retries = { max: raw.max_retries === undefined ? 0 : integer(raw.max_retries, `${at}.max_retries`, file, -1, 100), minIntervalSeconds: millis / 1000, retryOnTimeout: raw.retry_on_timeout === undefined ? false : boolean(raw.retry_on_timeout, `${at}.retry_on_timeout`, file) };
  }
  if (raw.disabled !== undefined) base.disabled = boolean(raw.disabled, `${at}.disabled`, file);
  if (raw.webhook_notifications !== undefined || raw.notification_settings !== undefined) {
    const n: NonNullable<TaskBase['notifications']> = raw.webhook_notifications === undefined || raw.webhook_notifications === null ? {} : events(raw.webhook_notifications, `${at}.webhook_notifications`, file, 'destination');
    if (raw.notification_settings !== undefined && raw.notification_settings !== null) {
      const s = raw.notification_settings, sAt = `${at}.notification_settings`;
      if (!isMap(s)) throw problem(sAt, `"${sAt}" must be a mapping.`, file);
      only(s, sAt, ['alert_on_last_attempt'], file);
      if (s.alert_on_last_attempt !== undefined) n.alertOnLastAttempt = boolean(s.alert_on_last_attempt, `${sAt}.alert_on_last_attempt`, file);
    }
    base.notifications = n;
  }
  if (raw.health !== undefined && raw.health !== null) base.health = healthRules(raw.health, `${at}.health`, file);
  const kind = kinds[0]!, path = `${at}.${kind}`, body = raw[kind];
  if (!isMap(body)) throw problem(path, `"${path}" must be a mapping.`, file);
  const workspaceSource = () => { if (body.source !== undefined && body.source !== 'WORKSPACE') throw problem(`${path}.source`, '"source" is WORKSPACE here: only notebook tasks run code from a Git provider.', file); };
  if (kind === 'notebook_task') {
    only(body, path, ['notebook_path', 'base_parameters', 'source'], file);
    // source: GIT (or no source in a job with git_source, as in the reference): the path starts from the root of the Git settings repository.
    if (body.source !== undefined && body.source !== 'WORKSPACE' && body.source !== 'GIT') throw problem(`${path}.source`, '"source" is WORKSPACE or GIT.', file);
    const source = body.source === 'GIT' || (body.source === undefined && git) ? 'GIT' : 'WORKSPACE';
    if (source === 'GIT' && !git) throw problem(`${path}.source`, '"source: GIT" needs "git_source" on the job.', file);
    const parameters: Record<string, string> = {}, params = body.base_parameters ?? {};
    if (!isMap(params)) throw problem(`${path}.base_parameters`, '"base_parameters" must be a mapping.', file);
    for (const [p, v] of Object.entries(params)) { if (!scalarText(v)) throw problem(`${path}.base_parameters.${p}`, 'parameter values are texts.', file); parameters[p] = String(v); }
    return { ...base, kind: 'notebook', path: text(body.notebook_path, `${path}.notebook_path`, file, 1024), parameters, source };
  }
  if (kind === 'spark_python_task') {
    only(body, path, ['python_file', 'parameters', 'source'], file); workspaceSource();
    const pythonFile = text(body.python_file, `${path}.python_file`, file, 1024);
    if (!/\.py$/i.test(pythonFile)) throw problem(`${path}.python_file`, '"python_file" names a .py file.', file);
    const args = body.parameters ?? [];
    if (!Array.isArray(args) || args.length > 100 || args.some(a => !scalarText(a))) throw problem(`${path}.parameters`, '"parameters" is a list of up to 100 texts.', file);
    return { ...base, kind: 'python_script', path: pythonFile, args: args.map(String) };
  }
  if (kind === 'sql_task') {
    only(body, path, ['query'], file);
    if (!isMap(body.query)) throw problem(`${path}.query`, '"sql_task.query.query_id" names a saved query (SQL files and alerts are not supported here).', file);
    only(body.query, `${path}.query`, ['query_id'], file);
    return { ...base, kind: 'query', queryId: text(String(body.query.query_id ?? ''), `${path}.query.query_id`, file, 128) };
  }
  only(body, path, ['pipeline_id', 'full_refresh'], file);
  return { ...base, kind: 'pipeline', pipelineId: text(String(body.pipeline_id ?? ''), `${path}.pipeline_id`, file, 128), fullRefresh: body.full_refresh === undefined ? false : boolean(body.full_refresh, `${path}.full_refresh`, file) };
}

/**
 * * The order of tasks by depends_on. In Datacube the jobs of a job run one after another (each when the previous one ends well),
 * then YAML describes a current: the first without depends_on and each one depending on one, without two in the same. What
 * Datacube does not run like this (tasks in parallel, various dependencies) is refused with the motive, never reordered in silence.
 */
function chain(tasks: BundleTask[], path: string, file: string): BundleTask[] {
  if (tasks.length === 1) {
    if (tasks[0]!.dependsOn) throw problem(`${tasks[0]!.at}.depends_on`, `"${tasks[0]!.dependsOn}" is not a task of this job.`, file);
    return tasks;
  }
  const rule = 'the tasks of a job run one after another in this installation: the first task has no depends_on and each other task depends_on the task before it';
  const roots = tasks.filter(t => !t.dependsOn);
  if (roots.length !== 1) throw problem(`${path}.tasks`, `${rule} (here ${roots.length ? roots.map(t => `"${t.key}"`).join(', ') + ' have' : 'every task has'} no depends_on).`, file);
  const byParent = new Map<string, BundleTask>();
  for (const t of tasks) {
    if (!t.dependsOn) continue;
    if (!tasks.some(o => o.key === t.dependsOn)) throw problem(`${t.at}.depends_on`, `"${t.dependsOn}" is not a task of this job.`, file);
    if (t.dependsOn === t.key) throw problem(`${t.at}.depends_on`, 'a task cannot depend on itself.', file);
    const other = byParent.get(t.dependsOn);
    if (other) throw problem(`${t.at}.depends_on`, `${rule}; "${other.key}" and "${t.key}" both depend on "${t.dependsOn}".`, file);
    byParent.set(t.dependsOn, t);
  }
  const out: BundleTask[] = [roots[0]!];
  for (let next = byParent.get(roots[0]!.key); next; next = byParent.get(next.key)) out.push(next);
  if (out.length !== tasks.length) throw problem(`${path}.tasks`, `${rule}; the depends_on of ${tasks.filter(t => !out.includes(t)).map(t => `"${t.key}"`).join(', ')} make a cycle.`, file);
  return out;
}

const SQL_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
/**
 * * resources.pipelines.<key>, as in the reference: name, catalog, schema (or target), continued, library (file and glob with .sql and .py)
 * and permissions. Each file turns into a ETL pipeline table of Datacube (see pipelines.ts). serverless only true; Only CURRENT channel.
 */
function pipeline(key: string, value: unknown, file: string, topGrants: Grant[]): BundlePipeline {
  const path = `resources.pipelines.${key}`;
  if (!KEY.test(key)) throw problem(path, `the pipeline key "${key}" has only letters, numbers, dashes and underscores.`, file);
  if (!isMap(value)) throw problem(path, `"${path}" must be a mapping.`, file);
  if (value.development !== undefined) throw problem(`${path}.development`, 'development mode of ETL pipelines is not available in this installation; remove "development".', file);
  for (const [k, what] of [['clusters', 'classic compute'], ['configuration', 'pipeline configuration'], ['notifications', 'pipeline notifications'], ['photon', 'Photon'], ['edition', 'pipeline editions'], ['root_path', 'root_path'], ['environment', 'pipeline environments'], ['trigger', 'pipeline triggers (schedule the pipeline with a job and a pipeline_task)']] as const)
    if (value[k] !== undefined) throw problem(`${path}.${k}`, `${what} of ETL pipelines ${k === 'trigger' ? 'are' : 'is'} not available in this installation.`, file);
  only(value, path, ['name', 'catalog', 'schema', 'target', 'continuous', 'serverless', 'channel', 'libraries', 'permissions'], file);
  if (value.serverless !== undefined && boolean(value.serverless, `${path}.serverless`, file) !== true) throw problem(`${path}.serverless`, 'ETL pipelines run on serverless compute here; remove "serverless: false".', file);
  if (value.channel !== undefined && value.channel !== 'CURRENT') throw problem(`${path}.channel`, '"channel" is CURRENT here.', file);
  if (value.schema !== undefined && value.target !== undefined) throw problem(`${path}.target`, 'give "schema" or "target", not both.', file);
  const sqlName = (v: unknown, at: string) => { const t = text(v, at, file, 63); if (!SQL_NAME.test(t)) throw problem(at, `"${at}" has letters, numbers and underscores and does not start with a number.`, file); return t; };
  const catalog = sqlName(value.catalog, `${path}.catalog`), schema = sqlName(value.schema ?? value.target, `${path}.${value.target !== undefined ? 'target' : 'schema'}`);
  if (!Array.isArray(value.libraries) || !value.libraries.length || value.libraries.length > 50) throw problem(`${path}.libraries`, `"${path}.libraries" is a list of 1 to 50 items (file or glob).`, file);
  const libraries = value.libraries.map((item, n): BundleLibrary => {
    const at = `${path}.libraries[${n}]`;
    if (!isMap(item)) throw problem(at, `"${at}" must be a mapping with file or glob.`, file);
    if (item.notebook !== undefined) throw problem(`${at}.notebook`, 'notebooks as pipeline source code are not available here; use .sql or .py files (file or glob).', file);
    only(item, at, ['file', 'glob'], file);
    const kind = item.file !== undefined ? 'file' : 'glob', body = item[kind];
    if (item.file !== undefined && item.glob !== undefined || !isMap(body)) throw problem(at, `"${at}" names exactly one of file ({path}) or glob ({include}).`, file);
    only(body, `${at}.${kind}`, [kind === 'file' ? 'path' : 'include'], file);
    return { kind, path: text(body[kind === 'file' ? 'path' : 'include'], `${at}.${kind}.${kind === 'file' ? 'path' : 'include'}`, file), at: `${at}.${kind}` };
  });
  return { key, name: text(value.name ?? key, `${path}.name`, file, 200), catalog, schema, continuous: value.continuous === undefined ? false : boolean(value.continuous, `${path}.continuous`, file), libraries,
    grants: mergeGrants(topGrants, grants(value.permissions, `${path}.permissions`, file, TOP_LEVELS)), file };
}

function dashboard(key: string, value: unknown, file: string, topGrants: Grant[]): BundleDashboard {
  const path = `resources.dashboards.${key}`;
  if (!KEY.test(key)) throw problem(path, 'dashboard keys use letters, numbers, dashes and underscores.', file);
  if (!isMap(value)) throw problem(path, `"${path}" must be a mapping.`, file);
  only(value, path, ['display_name', 'file_path', 'embed_credentials', 'permissions'], file);
  if (value.embed_credentials !== undefined && boolean(value.embed_credentials, `${path}.embed_credentials`, file))
    throw problem(`${path}.embed_credentials`, 'dashboards always use viewer credentials in this installation.', file);
  const assetPath = text(value.file_path, `${path}.file_path`, file);
  if (!assetPath.endsWith('.dashboard.json')) throw problem(`${path}.file_path`, 'use a Datacube dashboard export (.dashboard.json).', file);
  const levels = { CAN_VIEW: 'view', CAN_MANAGE: 'manage' } as const;
  return { key, assetPath, file, ...(value.display_name === undefined ? {} : { title: text(value.display_name, `${path}.display_name`, file, 120) }),
    grants: mergeGrants(topGrants.filter(grant => grant.level !== 'run'), grants(value.permissions, `${path}.permissions`, file, levels)) };
}

function job(key: string, value: unknown, file: string, topGrants: Grant[]): BundleJob {
  const path = `resources.jobs.${key}`;
  if (!KEY.test(key)) throw problem(path, `the job key "${key}" has only letters, numbers, dashes and underscores.`, file);
  if (!isMap(value)) throw problem(path, `"${path}" must be a mapping.`, file);
  only(value, path, ['name', 'description', 'max_concurrent_runs', 'timeout_seconds', 'queue', 'parameters', 'permissions', 'tasks', 'schedule', 'trigger', 'continuous', 'tags',
    'email_notifications', 'webhook_notifications', 'notification_settings', 'health', 'git_source'], file);
  const out: BundleJob = { key, name: text(value.name ?? key, `${path}.name`, file), parameters: [], tasks: [], grants: [], tags: tagsOf(value.tags, `${path}.tags`, file), file, ...triggerOf(value, path, file) };
  if (value.email_notifications !== undefined && value.email_notifications !== null) out.emailNotifications = events(value.email_notifications, `${path}.email_notifications`, file, 'email');
  if (value.webhook_notifications !== undefined && value.webhook_notifications !== null) out.notifications = events(value.webhook_notifications, `${path}.webhook_notifications`, file, 'destination');
  if (value.notification_settings !== undefined && value.notification_settings !== null) {
    const s = value.notification_settings, at = `${path}.notification_settings`;
    if (!isMap(s)) throw problem(at, `"${at}" must be a mapping.`, file);
    only(s, at, ['no_alert_for_skipped_runs', 'no_alert_for_canceled_runs'], file);
    out.notifications = { ...out.notifications };
    if (s.no_alert_for_skipped_runs !== undefined) out.notifications.noAlertForSkipped = boolean(s.no_alert_for_skipped_runs, `${at}.no_alert_for_skipped_runs`, file);
    if (s.no_alert_for_canceled_runs !== undefined) out.notifications.noAlertForCanceled = boolean(s.no_alert_for_canceled_runs, `${at}.no_alert_for_canceled_runs`, file);
  }
  if (value.health !== undefined && value.health !== null) out.health = healthRules(value.health, `${path}.health`, file);
  if (value.git_source !== undefined && value.git_source !== null) out.gitSource = gitSourceOf(value.git_source, `${path}.git_source`, file);
  if (value.description !== undefined) out.description = text(value.description, `${path}.description`, file, 27700);
  if (value.max_concurrent_runs !== undefined) out.maxConcurrentRuns = integer(value.max_concurrent_runs, `${path}.max_concurrent_runs`, file, 1, 1000);
  if (value.timeout_seconds !== undefined) out.timeoutSeconds = integer(value.timeout_seconds, `${path}.timeout_seconds`, file, 0, 2147483647);
  if (value.queue !== undefined) {
    if (!isMap(value.queue)) throw problem(`${path}.queue`, '"queue" is a mapping with "enabled".', file);
    only(value.queue, `${path}.queue`, ['enabled'], file);
    out.queue = boolean(value.queue.enabled, `${path}.queue.enabled`, file);
  }
  if (value.parameters !== undefined) {
    if (!Array.isArray(value.parameters) || value.parameters.length > 100) throw problem(`${path}.parameters`, '"parameters" is a list of up to 100 job parameters.', file);
    out.parameters = value.parameters.map((p, n) => {
      const at = `${path}.parameters[${n}]`;
      if (!isMap(p)) throw problem(at, `"${at}" is a mapping with name and default.`, file);
      only(p, at, ['name', 'default'], file);
      const name = text(p.name, `${at}.name`, file, 128);
      if (!/^[A-Za-z0-9_.-]{1,128}$/.test(name)) throw problem(`${at}.name`, 'a parameter name has only letters, numbers, dots, dashes and underscores.', file);
      if (p.default !== undefined && !scalarText(p.default)) throw problem(`${at}.default`, '"default" is a text.', file);
      return { name, default: p.default === undefined || p.default === null ? '' : String(p.default) };
    });
    if (new Set(out.parameters.map(p => p.name)).size !== out.parameters.length) throw problem(`${path}.parameters`, 'each parameter name appears once.', file);
  }
  if (!Array.isArray(value.tasks) || !value.tasks.length || value.tasks.length > 50) throw problem(`${path}.tasks`, `"${path}.tasks" is a list of 1 to 50 tasks.`, file);
  const tasks = value.tasks.map((t, n) => task(t, `${path}.tasks[${n}]`, file, !!out.gitSource));
  if (new Set(tasks.map(t => t.key)).size !== tasks.length) throw problem(`${path}.tasks`, 'each "task_key" appears once per job.', file);
  out.tasks = chain(tasks, path, file);
  out.grants = mergeGrants(topGrants, grants(value.permissions, `${path}.permissions`, file, JOB_LEVELS));
  return out;
}

/** datacube.yml targets (without target, a default in development). */
export function targetsOf(doc: Record<string, unknown>): BundleTarget[] {
  const targets: BundleTarget[] = [];
  if (doc.targets !== undefined && doc.targets !== null) {
    if (!isMap(doc.targets)) throw problem('targets', '"targets" must be a mapping of target names.');
    for (const [key, value] of Object.entries(doc.targets)) {
      if (!KEY.test(key)) throw problem(`targets.${key}`, `the target name "${key}" has only letters, numbers, dashes and underscores.`);
      const t = value ?? {};
      if (!isMap(t)) throw problem(`targets.${key}`, `"targets.${key}" must be a mapping.`);
      only(t, `targets.${key}`, ['mode', 'default', 'variables', 'run_as'], BUNDLE_FILE);
      if (t.mode !== undefined && t.mode !== 'development' && t.mode !== 'production') throw problem(`targets.${key}.mode`, '"mode" is development or production.');
      if (t.default !== undefined && typeof t.default !== 'boolean') throw problem(`targets.${key}.default`, '"default" is true or false.');
      targets.push({ name: key, mode: (t.mode as Mode | undefined) ?? 'development', default: t.default === true });
    }
  }
  if (!targets.length) targets.push({ name: 'default', mode: 'development', default: true });
  if (targets.length > 20) throw problem('targets', 'up to 20 targets.');
  if (targets.filter(t => t.default).length > 1) throw problem('targets', 'only one target can be the default.');
  return targets;
}

/**
 * * Target setting: datacube.yml (already read) plus the included files, with the variables and the substitutions resolved. `included`
 * brings each file that some pattern of inclusion married (the caller reads the files with the permissions of the asker).
 */
export function bundleConfig(root: BundleSource, included: BundleSource[], ctx: BundleContext): BundleConfig {
  const doc = readSource(root, true);
  if (!isMap(doc.bundle)) throw problem('bundle', '"bundle.name" is required.');
  only(doc.bundle, 'bundle', ['name'], BUNDLE_FILE);
  const name = text(doc.bundle.name, 'bundle.name', BUNDLE_FILE, 128);
  if (!NAME.test(name)) throw problem('bundle.name', '"bundle.name" has only letters, numbers, dashes and underscores.');
  const include = includePatterns(doc);
  const targets = targetsOf(doc);
  const target = ctx.target ? targets.find(t => t.name === ctx.target) : targets.find(t => t.default) ?? targets[0];
  if (!target) throw problem('target', `the target "${ctx.target}" is not in "targets" (${targets.map(t => t.name).join(', ')}).`);
  const targetDoc = isMap(doc.targets) && isMap(doc.targets[target.name]) ? doc.targets[target.name] as Record<string, unknown> : {};
  const sources = [{ source: root, doc }, ...included.map(source => ({ source, doc: readSource(source, false) }))];

  // Variables: declared in variable (description, default); the target gives the value in targets.<target>.variables.
  const declared = new Map<string, { value: unknown; file: string }>();
  for (const { source, doc: d } of sources) {
    if (d.variables === undefined || d.variables === null) continue;
    if (!isMap(d.variables)) throw problem('variables', '"variables" must be a mapping of variable names.', source.path);
    for (const [v, spec] of Object.entries(d.variables)) {
      const at = `variables.${v}`;
      if (!VAR.test(v)) throw problem(at, `the variable name "${v}" has only letters, numbers, dashes and underscores.`, source.path);
      if (declared.has(v)) throw problem(at, `the variable "${v}" is declared twice.`, source.path);
      const s = spec ?? {};
      if (!isMap(s)) throw problem(at, `"${at}" is a mapping with description and default.`, source.path);
      if (s.lookup !== undefined) throw problem(`${at}.lookup`, '"lookup" variables are not supported here; give the value in default or in the target.', source.path);
      if (s.type !== undefined) throw problem(`${at}.type`, 'complex variables are not supported here; use texts, numbers or true/false.', source.path);
      only(s, at, ['description', 'default'], source.path);
      if (s.description !== undefined) text(s.description, `${at}.description`, source.path, 10000);
      if (s.default !== undefined && s.default !== null && !scalarText(s.default)) throw problem(`${at}.default`, 'a variable value is a text, a number or true/false.', source.path);
      declared.set(v, { value: s.default ?? undefined, file: source.path });
    }
  }
  if (targetDoc.variables !== undefined && targetDoc.variables !== null) {
    if (!isMap(targetDoc.variables)) throw problem(`targets.${target.name}.variables`, '"variables" must be a mapping of variable values.');
    for (const [v, value] of Object.entries(targetDoc.variables)) {
      const at = `targets.${target.name}.variables.${v}`;
      if (!declared.has(v)) throw problem(at, `the variable "${v}" is not declared under "variables".`);
      const given = isMap(value) ? (only(value, at, ['default'], BUNDLE_FILE), value.default) : value;
      if (given === null || given === undefined || !scalarText(given)) throw problem(at, 'a variable value is a text, a number or true/false.');
      declared.get(v)!.value = given;
    }
  }
  const builtIn: Record<string, string> = { 'bundle.name': name, 'bundle.target': target.name, 'workspace.current_user.userName': ctx.userName, 'workspace.current_user.short_name': shortName(ctx.userName) };
  const resolving = new Set<string>(), resolved = new Map<string, string>();
  const lookup = (ref: string, path: string, file: string): string => {
    if (Object.prototype.hasOwnProperty.call(builtIn, ref)) return builtIn[ref]!;
    // The id of a bundle pipeline only exists in the deploy: it is marked and the deploy puts the id of the implanted pipeline.
    if (/^resources\.pipelines\.[A-Za-z0-9_-]{1,100}\.id$/.test(ref)) return `\${${ref}}`;
    const v = /^var\.([A-Za-z_][A-Za-z0-9_-]*)$/.exec(ref)?.[1] ?? /^variables\.([A-Za-z_][A-Za-z0-9_-]*)\.value$/.exec(ref)?.[1];
    if (!v) throw problem(path, `"\${${ref}}" is not supported here (supported: \${var.<name>}, \${bundle.name}, \${bundle.target}, \${workspace.current_user.userName}, \${workspace.current_user.short_name}, \${resources.pipelines.<key>.id}).`, file);
    const spec = declared.get(v);
    if (!spec) throw problem(path, `the variable "${v}" is not declared under "variables".`, file);
    if (resolved.has(v)) return resolved.get(v)!;
    if (spec.value === undefined || spec.value === null) throw problem(path, `the variable "${v}" has no value for the target "${target.name}": give it a default or set it in targets.${target.name}.variables.`, file);
    if (resolving.has(v)) throw problem(path, `the variable "${v}" refers to itself.`, file);
    resolving.add(v);
    const value = substitute(String(spec.value), `variables.${v}`, spec.file, lookup) as string;
    resolving.delete(v); resolved.set(v, value);
    return value;
  };

  const topGrants = grants(substitute(doc.permissions, 'permissions', BUNDLE_FILE, lookup), 'permissions', BUNDLE_FILE, TOP_LEVELS);
  const runAs = runAsOf(substitute(targetDoc.run_as ?? doc.run_as, targetDoc.run_as !== undefined ? `targets.${target.name}.run_as` : 'run_as', BUNDLE_FILE, lookup), targetDoc.run_as !== undefined ? `targets.${target.name}.run_as` : 'run_as', BUNDLE_FILE);
  const jobs: BundleJob[] = [], pipelines: BundlePipeline[] = [], dashboards: BundleDashboard[] = [];
  for (const { source, doc: d } of sources) {
    const resources = d.resources ?? {};
    if (!isMap(resources)) throw problem('resources', '"resources" must be a mapping.', source.path);
    only(resources, 'resources', ['jobs', 'pipelines', 'dashboards'], source.path);
    const dashboardMap = resources.dashboards ?? {};
    if (!isMap(dashboardMap)) throw problem('resources.dashboards', '"resources.dashboards" must be a mapping of dashboard keys.', source.path);
    for (const [key, value] of Object.entries(dashboardMap)) {
      const other = dashboards.find(dashboard => dashboard.key === key);
      if (other) throw problem(`resources.dashboards.${key}`, `the dashboard "${key}" is also defined in ${other.file}.`, source.path);
      dashboards.push(dashboard(key, substitute(value, `resources.dashboards.${key}`, source.path, lookup), source.path, topGrants));
    }
    const pipelineMap = resources.pipelines ?? {};
    if (!isMap(pipelineMap)) throw problem('resources.pipelines', '"resources.pipelines" must be a mapping of pipeline keys.', source.path);
    for (const [key, value] of Object.entries(pipelineMap)) {
      const other = pipelines.find(p => p.key === key);
      if (other) throw problem(`resources.pipelines.${key}`, `the pipeline "${key}" is also defined in ${other.file}.`, source.path);
      pipelines.push(pipeline(key, substitute(value, `resources.pipelines.${key}`, source.path, lookup), source.path, topGrants));
    }
    const jobMap = resources.jobs ?? {};
    if (!isMap(jobMap)) throw problem('resources.jobs', '"resources.jobs" must be a mapping of job keys.', source.path);
    for (const [key, value] of Object.entries(jobMap)) {
      const other = jobs.find(j => j.key === key);
      if (other) throw problem(`resources.jobs.${key}`, `the job "${key}" is also defined in ${other.file}.`, source.path);
      jobs.push(job(key, substitute(value, `resources.jobs.${key}`, source.path, lookup), source.path, topGrants));
    }
  }
  if (jobs.length > 100) throw problem('resources.jobs', 'up to 100 jobs.');
  if (dashboards.length > 50) throw problem('resources.dashboards', 'up to 50 dashboards.');
  if (pipelines.length > 50) throw problem('resources.pipelines', 'up to 50 pipelines.');
  for (const j of jobs) for (const t of j.tasks) {
    const ref = t.kind === 'pipeline' ? PIPELINE_REF.exec(t.pipelineId)?.[1] : undefined;
    if (ref && !pipelines.some(p => p.key === ref)) throw problem(`${t.at}.pipeline_task.pipeline_id`, `there is no pipeline "${ref}" under resources.pipelines.`, j.file);
  }
  return { name, targets, target, jobs, pipelines, dashboards, runAs, include };
}

/** Workspace path: relative to the file folder that wrote it (./src/etl.py) or absolute (/Workspace/Users/...). */
export function workspacePath(baseDir: string, value: string, stripExtension: RegExp | null, field = 'notebook_path', file = BUNDLE_FILE): string {
  const absolute = value.startsWith('/');
  const parts = (absolute ? value.replace(/^\/Workspace(?=\/)/, '') : `${baseDir}/${value}`).split('/').filter(p => p && p !== '.');
  const out: string[] = [];
  for (const p of parts) { if (p === '..') { if (!out.length) throw problem(field, `"${value}" goes above the workspace root.`, file); out.pop(); } else out.push(p); }
  if (!out.length) throw problem(field, `"${value}" is not a workspace path.`, file);
  if (stripExtension) out[out.length - 1] = out[out.length - 1]!.replace(stripExtension, '');
  return '/' + out.join('/');
}
export const NOTEBOOK_EXT = /\.(py|sql|scala|r|ipynb)$/i;
/** Folder (in workspace) of the bundle file that defined the resource. */
export const fileDir = (bundlePath: string, file: string) => [bundlePath, ...file.split('/').slice(0, -1)].join('/');
