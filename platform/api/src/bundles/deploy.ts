// Bundles (DAT-248, WSP-02; the reference product Asset Bundles on the workspace screen): a workspace folder with datacube.yml.
// Deploy validates the configuration (datacube.yml, include, variables, run_as, permissions) and creates, updates or erases, for the target
// chosen (targets: dev/prod), the jobs described in resources.jobs; the bond feature of bundle → job stays in fundacao.bundle_deployments. In mode
// development the implementation is of the person (each has its copy, with the prefix [dev <user>]); in production it is shared: who implements
// updates the same jobs (can manage needs in them). Validate is the same path without recording anything (validateOnly). Destroying erases the
// Target jobs; Add (New job definition, Add existing job) saves the YAML of the resource; Create creates the folder by templates.
// Jobs are born and changed by Jobs service and permissions by permission service, with the usual checks.
import { record } from '@datacube/audit';
import { beginIdempotent, createFilesService, Denied, finishIdempotent, unwrap as unwrapCatalog } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { BundleCreated, BundleCreateRequest, BundleDeployment, BundleJobLink, BundleJobYaml, DashboardDraftRequest, DashboardVersion, DeclarativePipeline, DeclarativePipelineRequest, BundleDeployRequest, BundleDestroyRequest, BundleResource, BundleResourceAdded, BundleResourceRequest, ItemPermissions, Job, JobCreateRequest, JobTask, PermissionsRequest, WorkspaceEntry, WorkspaceFile } from '@datacube/contracts-ts';
import { validateDashboardDraft } from '@datacube/dashboards';
import type { DashboardsService } from '@datacube/dashboards';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { JobsService } from '@datacube/jobs';
import type { NotebooksService } from '@datacube/notebooks';
import { currentPolicyVersion } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { BUNDLE_FILE, LEGACY_BUNDLE_FILE, bundleConfig, fileDir, includePatterns, isGlob, matchInclude, MAX_TAGS, NOTEBOOK_EXT, PIPELINE_REF, problem, readSource, shortName, workspacePath } from './config.ts';
import type { BundleConfig, BundleDashboard, BundleJob, BundlePipeline, BundleSource, BundleTag, Grant, PrincipalRef } from './config.ts';
import { pipelineSources } from './pipelines.ts';
import type { InputTable, PipelineFile } from './pipelines.ts';
import { addInclude, etlPipelineYaml, existingJobYaml, existingPipelineYaml, notebookJobYaml, resourceKey, sampleTransformation, templateItems, templateOptions } from './templates.ts';
import { mergeJobYaml, relativePath } from './writeback.ts';
import type { BundleTemplate } from './templates.ts';

export { BUNDLE_FILE } from './config.ts';
export { bundleYaml } from './templates.ts';
export type BundlePrecondition = { revision: number; fileId?: string };

type Ctx = { requestId: string; launchTrigger?: 'manual' | 'api' };
type Outcome<T> = { ok: true; value: T } | { ok: false; refusal: Refusal };
type Scope = 'user' | 'shared';
type Subject = { kind: 'human' | 'group' | 'service'; id: string };
interface ResolvedGrant { principal: Subject; level: 'view' | 'run' | 'manage' }
type EditMode = 'UI_LOCKED' | 'EDITABLE';
type Kind = 'job' | 'pipeline' | 'dashboard';
/** job_id: Job id or, in resource_kind pipeline, pipeline; job_revision: his revision. */
interface DeploymentRow { resource_key: string; job_id: string; definition_digest: string; job_revision: number; permissions: ResolvedGrant[]; scope: Scope; edit_mode: EditMode; adopted?: boolean }
/** The link of a job with the implantation of a bundle (job_id appears on a line per target and person). */
interface LinkRow { folder_id: string; target: string; subject_id: string; resource_key: string; scope: Scope; edit_mode: EditMode; deployed_at: Date }
interface TreeItem { entry: WorkspaceEntry; path: string }
export interface PermissionsPort {
  get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<ItemPermissions | null>;
  put(s: TenantSession, i: ResolvedIdentity, id: string, body: PermissionsRequest, etag: string, key: string, ctx: Ctx): Promise<ItemPermissions | null>;
}
/** Job Tags (the same section as Job page Tags): read and exchange, with the revision of tags. */
export interface TagsPort {
  get(s: TenantSession, i: ResolvedIdentity, jobId: string, ctx: Ctx): Promise<{ tags: BundleTag[]; revision: number }>;
  put(s: TenantSession, i: ResolvedIdentity, jobId: string, tags: BundleTag[], revision: number, key: string, ctx: Ctx): Promise<void>;
}
/** Pipelines ETL (declaratives) of Datacube, the pipeline service and his checks. */
export interface PipelinesPort {
  get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<DeclarativePipeline>;
  create(s: TenantSession, i: ResolvedIdentity, body: DeclarativePipelineRequest, key: string, ctx: Ctx): Promise<DeclarativePipeline>;
  edit(s: TenantSession, i: ResolvedIdentity, id: string, body: DeclarativePipelineRequest, expected: number, key: string, ctx: Ctx): Promise<DeclarativePipeline>;
  remove(s: TenantSession, i: ResolvedIdentity, id: string, expected: number, key: string, ctx: Ctx): Promise<void>;
  /** Askers can edit the pipeline (the bundle updates it in the deploy). */
  canWrite(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<boolean>;
}
export interface BundlesOptions {
  dashboards?: () => DashboardsService; dashboardPermissions?: PermissionsPort;
  /** resources.pipelines: Pipelines service, table read by full name (snapshot and columns) and pipeline permissions. */
  pipelines?: () => PipelinesPort; tables?: (s: TenantSession, i: ResolvedIdentity, full: string, ctx: Ctx) => Promise<InputTable | null>; pipelinePermissions?: PermissionsPort;
  catalog: CatalogService; jobs: () => JobsService; notebooks: () => NotebooksService; policy: DecideOptions;
  /** Newer save version of a query (sql_task); null if it does not exist or the person does not read. */
  queryVersion: (s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx) => Promise<string | null>;
  permissions: PermissionsPort; tags: TagsPort; now?: () => Date;
  /** The Job scheduler is on (DATACUBE_JOBS_SYSTEM_DATABASE_URL): without it, schedule, trigger and continued are refused. */
  scheduler?: boolean;
}

const MAX_TREE = 2000, MAX_DEPTH = 16;
// System tags (system.*, class.*, ai.*) have another owner: bundle does not write them or delete them.
const SYSTEM_TAG = /^(system|class|ai)\./;
// Link made by the Add existing job: no YAML has this summary, so the next Deploy updates the existing job.
const NO_DEFINITION = 'sha256:' + '0'.repeat(64);
const unwrap = <T>(outcome: Outcome<T>): T => { if (!outcome.ok) throw outcome.refusal; return outcome.value; };
const deny = (message: string) => new Refusal(403, 'forbidden', [], { message });
const childKey = (key: string, ...parts: unknown[]) => `bundle-${digest({ key, parts }).slice(7, 47)}`;

export function createBundles(options: BundlesOptions) {
  const { catalog } = options;
  const files = createFilesService(catalog);
  const now = options.now ?? (() => new Date());
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const folderRef = (s: TenantSession, i: ResolvedIdentity, id: string) => ({ tenantId: s.tenantId, workspaceId: ws(i), kind: 'folder' as const, id, version: 'current' });

  /** The items in the bundle folder (up to 16 levels and 2,000 items), with the relative path. The whole tree needs to be readable by those who ask. */
  async function tree(s: TenantSession, i: ResolvedIdentity, folderId: string, ctx: Ctx): Promise<TreeItem[]> {
    const out: TreeItem[] = [], queue: { id: string; path: string; depth: number }[] = [{ id: folderId, path: '', depth: 0 }];
    while (queue.length) {
      const { id, path, depth } = queue.shift()!;
      let cursor: string | undefined;
      do {
        const page = await catalog.listFolder(s, i, id, { limit: 200, ...(cursor ? { cursor } : {}) }, ctx);
        // Folder that the person does not list: her inclusion files would stay out and the plan would erase features that only seem missing.
        if (page instanceof Denied) throw deny(`You cannot list ${path ? `the folder ${path} of this bundle` : 'the files of this bundle'}, so it cannot be validated or deployed by you.`);
        for (const entry of page.items) {
          const rel = path ? `${path}/${entry.name}` : entry.name;
          if (out.length >= MAX_TREE) throw problem('include', `the bundle folder has more than ${MAX_TREE} items.`);
          out.push({ entry, path: rel });
          if (entry.kind === 'folder' && depth + 1 < MAX_DEPTH) queue.push({ id: entry.ref.id, path: rel, depth: depth + 1 });
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
    }
    return out;
  }
  /** Reference userName: the name of the person's Home folder (/Users/<name>). */
  async function userName(s: TenantSession, i: ResolvedIdentity): Promise<string> {
    return (await s.query<{ name: string }>("SELECT name FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND home_subject_id=$3 AND workspace_role='home' AND deleted_at IS NULL LIMIT 1", [s.tenantId, ws(i), i.principal.subjectId])).rows[0]?.name ?? i.principal.subjectId;
  }
  interface Loaded { folder: WorkspaceEntry; file: WorkspaceFile; config: BundleConfig; sources: Map<string, string>; texts: Map<string, string>; items: TreeItem[]; user: string }
  /** Bundle configuration in the folder + include files, read with the permissions of those asking, and target setting. */
  async function load(s: TenantSession, i: ResolvedIdentity, folderId: string, target: string | undefined, ctx: Ctx, expected: BundlePrecondition | null, legacyOnly = false): Promise<Loaded> {
    const folder = await catalog.readWorkspaceFolder(s, i, folderId, ctx);
    if (folder instanceof Denied) throw new Refusal(404, 'not_found');
    const candidates = (await s.query<{ asset_id: string }>(
      "SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name IN ($4,$5) AND kind='file' AND deleted_at IS NULL LIMIT 2",
      [s.tenantId, ws(i), folderId, legacyOnly ? LEGACY_BUNDLE_FILE : BUNDLE_FILE, LEGACY_BUNDLE_FILE])).rows;
    let file: WorkspaceFile | null = null;
    for (const { asset_id } of candidates) {
      // The conflict uses the same individual reading decision applied by the catalog.
      const candidate = await files.get(s, i, asset_id, ctx);
      if (candidate instanceof Denied) continue;
      if (file) throw new Refusal(409, 'revision_conflict', [], { message: 'This folder has two bundle configuration files. Keep only the one to deploy.' });
      file = candidate;
    }
    if (!file) throw new Refusal(404, 'not_found', [], { message: `This folder has no readable ${legacyOnly ? LEGACY_BUNDLE_FILE : `${BUNDLE_FILE} or ${LEGACY_BUNDLE_FILE}`}.` });
    // Checks the same root and revision before reading the plan or saving features.
    if (expected && (file.revision !== expected.revision || (expected.fileId && file.ref.id !== expected.fileId))) {
      throw new Refusal(409, 'revision_conflict', [], { message: 'The bundle configuration changed after validation. Validate again.' });
    }
    const root: BundleSource = { path: file.name, content: file.content };
    const patterns = includePatterns(readSource(root, true));
    const items = await tree(s, i, folderId, ctx);
    const included: BundleSource[] = [], sources = new Map<string, string>([[root.path, file.ref.id]]), texts = new Map<string, string>([[root.path, file.content]]);
    for (const [n, pattern] of patterns.entries()) {
      const matched = items.filter(item => item.entry.kind === 'file' && item.path !== root.path && matchInclude(pattern, item.path)).sort((a, b) => a.path.localeCompare(b.path));
      if (!matched.length && !isGlob(pattern)) throw problem(`include[${n}]`, `"${pattern}" is not a file of this bundle that you can read.`);
      for (const item of matched) {
        if (sources.has(item.path)) continue;
        if (sources.size > 50) throw problem('include', 'up to 50 included files.');
        const got = await files.get(s, i, item.entry.ref.id, ctx);
        if (got instanceof Denied) throw problem(`include[${n}]`, `you cannot read ${item.path}.`);
        included.push({ path: item.path, content: got.content }); sources.set(item.path, item.entry.ref.id); texts.set(item.path, got.content);
      }
    }
    const user = await userName(s, i);
    const config = bundleConfig(root, included, { userName: user, ...(target ? { target } : {}) });
    return { folder, file, config, sources, texts, items, user };
  }

  // —— YAML persons, groups and service accounts ——
  async function resolvePrincipal(s: TenantSession, i: ResolvedIdentity, p: PrincipalRef, file: string): Promise<Subject> {
    if (p.kind === 'user') {
      const id = (await s.query<{ id: string }>(`SELECT a.home_subject_id AS id FROM fundacao.assets a JOIN fundacao.memberships m ON m.tenant_id=a.tenant_id AND m.workspace_id=a.workspace_id AND m.subject_id=a.home_subject_id
        WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.workspace_role='home' AND a.name=$3 AND a.deleted_at IS NULL AND m.subject_kind='human' AND m.state='active' LIMIT 1`, [s.tenantId, ws(i), p.name])).rows[0]?.id;
      if (!id) throw problem(p.at, `no user named "${p.name}" in this workspace.`, file);
      return { kind: 'human', id };
    }
    if (p.kind === 'group') {
      const id = (await s.query<{ id: string }>('SELECT group_id AS id FROM fundacao.workspace_groups WHERE tenant_id=$1 AND workspace_id=$2 AND NOT deleted AND (name=$3 OR group_id=$3) ORDER BY (name=$3) DESC LIMIT 1', [s.tenantId, ws(i), p.name])).rows[0]?.id;
      if (!id) throw problem(p.at, `no group named "${p.name}" in this workspace.`, file);
      return { kind: 'group', id };
    }
    const found = (await s.query("SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND subject_kind='service' AND state='active'", [s.tenantId, ws(i), p.name])).rowCount;
    if (!found) throw problem(p.at, `no service principal "${p.name}" in this workspace.`, file);
    return { kind: 'service', id: p.name };
  }
  async function resolveGrants(s: TenantSession, i: ResolvedIdentity, grants: Grant[], file: string, rootFile: string): Promise<ResolvedGrant[]> {
    const out: ResolvedGrant[] = [];
    for (const g of grants) out.push({ principal: await resolvePrincipal(s, i, g.principal, g.principal.at.startsWith('permissions') ? rootFile : file), level: g.level });
    return out.sort((a, b) => `${a.principal.kind}:${a.principal.id}`.localeCompare(`${b.principal.kind}:${b.principal.id}`));
  }

  // —— Application for a job for each appeal ——
  /** pipeline_task with ${resources.pipelines.<chave>.id} still without pipeline implanted: provisional mark (the deploy swaps for id). */
  const PENDING = 'bundle-pipeline:';
  async function jobRequest(s: TenantSession, i: ResolvedIdentity, l: Loaded, job: BundleJob, runAs: string | null, ctx: Ctx, pipelineIds: Map<string, string> = new Map()): Promise<JobCreateRequest> {
    const dir = fileDir(l.folder.path, job.file), dev = l.config.target.mode === 'development';
    const tasks: JobTask[] = [];
    for (const t of job.tasks) {
      const settings = { ...(t.timeoutSeconds !== undefined ? { timeoutSeconds: t.timeoutSeconds } : {}), ...(t.retries ? { retries: t.retries } : {}), ...(t.disabled ? { disabled: true } : {}),
        ...(t.notifications ? { notifications: t.notifications } : {}), ...(t.health?.length ? { metricThresholds: { rules: t.health } } : {}) };
      if (t.kind === 'notebook' && t.source === 'GIT') {
        // Git Notebook (JOB-07): the path starts from the root of the job Git settings repository; the code is searched for at each run.
        const path = '/' + t.path.replace(/^\.?\//, '');
        tasks.push({ id: t.key, kind: 'notebook', notebook: { path, source: 'GIT', parameters: Object.fromEntries(Object.entries(t.parameters).map(([k, v]) => [k, { type: 'string', value: v }])) }, ...settings } as JobTask);
      } else if (t.kind === 'notebook' || t.kind === 'python_script') {
        const field = t.kind === 'notebook' ? `${t.at}.notebook_task.notebook_path` : `${t.at}.spark_python_task.python_file`;
        const path = workspacePath(dir, t.path, t.kind === 'notebook' ? NOTEBOOK_EXT : null, field, job.file);
        // Each notebook or .py file needs to exist and be readable by those who deploy (the same resolution that the job does when saving).
        const entry = await catalog.resolveWorkspacePath(s, i, path, ctx);
        if (t.kind === 'notebook' && (entry instanceof Denied || entry.kind !== 'notebook')) throw problem(field, `no notebook you can read at ${path}.`, job.file);
        if (t.kind === 'python_script' && (entry instanceof Denied || entry.kind !== 'file')) throw problem(field, `no Python file you can read at ${path}.`, job.file);
        tasks.push(t.kind === 'notebook'
          ? { id: t.key, kind: 'notebook', notebook: { path, parameters: Object.fromEntries(Object.entries(t.parameters).map(([k, v]) => [k, { type: 'string', value: v }])) }, ...settings } as JobTask
          : { id: t.key, kind: 'python_script', pythonScript: { path, parameters: t.args }, ...settings } as JobTask);
      } else if (t.kind === 'query') {
        // sql_task: Each run runs the newest save version of the query (such as sql_task reference).
        const version = await options.queryVersion(s, i, t.queryId, ctx);
        if (!version) throw problem(`${t.at}.sql_task.query.query_id`, `no saved query "${t.queryId}" you can read.`, job.file);
        tasks.push({ id: t.key, kind: 'query', query: { tenantId: s.tenantId, workspaceId: ws(i), kind: 'query', id: t.queryId, version }, latestVersion: true, ...settings } as JobTask);
      } else {
        const ref = PIPELINE_REF.exec(t.pipelineId)?.[1];
        tasks.push({ id: t.key, kind: 'pipeline', pipeline: { pipelineId: ref ? pipelineIds.get(ref) ?? PENDING + ref : t.pipelineId, fullRefresh: t.fullRefresh }, ...settings } as JobTask);
      }
    }
    // Developer mode, as in the reference: the name takes the prefix [dev <user>] (the dev tag enters the Job Tags); production uses YAML.
    const trigger = job.trigger;
    const request = { name: dev ? `[dev ${shortName(l.user)}] ${job.name}` : job.name,
      schedule: trigger?.kind === 'schedule' ? { cron: trigger.cron, timezone: trigger.timezone } : null,
      ...(trigger && trigger.kind !== 'schedule' ? { trigger } : {}),
      ...(job.description ? { description: job.description } : {}), ...(job.maxConcurrentRuns ? { maxConcurrentRuns: job.maxConcurrentRuns } : {}),
      ...(job.timeoutSeconds !== undefined ? { timeoutSeconds: job.timeoutSeconds } : {}), ...(job.queue !== undefined ? { queue: { enabled: job.queue } } : {}),
      ...(job.parameters.length ? { parameters: job.parameters } : {}), ...(runAs ? { runAs } : {}),
      ...(job.emailNotifications ? { emailNotifications: job.emailNotifications } : {}), ...(job.notifications ? { notifications: job.notifications } : {}),
      ...(job.health?.length ? { health: { rules: job.health } } : {}), ...(job.gitSource ? { gitSource: job.gitSource } : {}), tasks } as JobCreateRequest;
    if (!isValid('JobCreateRequest', request)) throw problem(`resources.jobs.${job.key}`, `the job "${job.key}" does not make a valid job.`, job.file);
    return request;
  }
  const pending = (request: JobCreateRequest) => request.tasks.some(t => t.kind === 'pipeline' && 'pipelineId' in t.pipeline && t.pipeline.pipelineId.startsWith(PENDING));

  // ——— resources.pipelines ———
  /** The .sql and .py files of libraries (file and glob), read with the permissions of those who deploy. */
  async function pipelineFiles(s: TenantSession, i: ResolvedIdentity, l: Loaded, p: BundlePipeline, ctx: Ctx): Promise<PipelineFile[]> {
    const dir = fileDir(l.folder.path, p.file), root = l.folder.path, out: PipelineFile[] = [];
    const read = async (id: string, path: string, at: string) => {
      const got = await files.get(s, i, id, ctx);
      if (got instanceof Denied) throw problem(at, `you cannot read ${path}.`, p.file);
      if (!out.some(f => f.path === path)) out.push({ path, content: got.content });
    };
    for (const lib of p.libraries) {
      const path = workspacePath(dir, lib.path, null, `${lib.at}.${lib.kind === 'file' ? 'path' : 'include'}`, p.file);
      if (lib.kind === 'file') {
        if (!/\.(sql|py)$/i.test(path)) throw problem(`${lib.at}.path`, `"${lib.path}" must be a .sql or .py file.`, p.file);
        const entry = await catalog.resolveWorkspacePath(s, i, path, ctx);
        if (entry instanceof Denied || entry.kind !== 'file') throw problem(`${lib.at}.path`, `no file you can read at ${path}.`, p.file);
        await read(entry.ref.id, path.startsWith(root + '/') ? path.slice(root.length + 1) : path, `${lib.at}.path`);
        continue;
      }
      // glob: the default starts from the file folder and stays inside the bundle (** covers the subfolders, * a name).
      if (!path.startsWith(root + '/')) throw problem(`${lib.at}.include`, `"${lib.path}" must stay inside the bundle folder.`, p.file);
      const pattern = path.slice(root.length + 1), matched = l.items.filter(item => item.entry.kind === 'file' && /\.(sql|py)$/i.test(item.path) && matchInclude(pattern, item.path)).sort((a, b) => a.path.localeCompare(b.path));
      if (!matched.length) throw problem(`${lib.at}.include`, `"${lib.path}" matches no .sql or .py file of this bundle.`, p.file);
      for (const item of matched) await read(item.entry.ref.id, item.path, `${lib.at}.include`);
    }
    return out;
  }
  /** The ETL pipeline that the resource describes: in development the name takes [dev <user>], as in the reference. */
  async function pipelineRequest(s: TenantSession, i: ResolvedIdentity, l: Loaded, p: BundlePipeline, ctx: Ctx): Promise<DeclarativePipelineRequest> {
    const table = options.tables;
    if (!table) throw new Refusal(503, 'dependency_unavailable');
    const found = await pipelineFiles(s, i, l, p, ctx);
    let sources;
    try { sources = await pipelineSources(found, p.catalog, p.schema, full => table(s, i, full, ctx)); }
    catch (e) { if (e instanceof Refusal && e.extras?.message) throw problem(`resources.pipelines.${p.key}.libraries`, e.extras.message, p.file); throw e; }
    const request = { name: l.config.target.mode === 'development' ? `[dev ${shortName(l.user)}] ${p.name}` : p.name, catalog: p.catalog, schema: p.schema, mode: p.continuous ? 'continuous' : 'triggered', dialect: 'sqlite',
      runtime: { tenantId: s.tenantId, workspaceId: ws(i), kind: 'runtime', id: 'python-3.12', version: '1' },
      budget: { cpuMillis: 60000, memoryBytes: 268435456, timeoutSeconds: 120, inputBytes: 1048576, outputBytes: 16777216, egressHosts: [], maxCalls: 0 }, sources } as DeclarativePipelineRequest;
    if (!isValid('DeclarativePipelineRequest', request)) throw problem(`resources.pipelines.${p.key}`, `the pipeline "${p.key}" does not make a valid ETL pipeline (names have letters, numbers and underscores; up to 200 characters in name).`, p.file);
    return request;
  }
  /** The pipeline service refusal dictates with the resource file and key. */
  function pipelineRefusal(p: BundlePipeline, refusal: unknown): unknown {
    if (!(refusal instanceof Refusal)) return refusal;
    const path = `resources.pipelines.${p.key}`;
    if (refusal.extras?.message) return problem(path, refusal.extras.message, p.file);
    if (refusal.status === 404) return problem(path, `the schema ${p.catalog}.${p.schema} or a table this pipeline reads does not exist or you cannot write to it.`, p.file);
    if (refusal.status === 403) return deny(`${p.file}: you cannot create or change the ETL pipeline "${p.key}" in ${p.catalog}.${p.schema}.`);
    if (refusal.status === 409) return problem(path, 'the pipeline is running an update; stop it or wait, then deploy again.', p.file);
    return refusal;
  }

  // The summary of what the bundle defines: the version of the query does not count (each run runs the newest one).
  // paused and tags only enter when they exist (the summary of the deployments from before remains the same).
  const definitionOf = (request: JobCreateRequest, grants: ResolvedGrant[], paused = false, tags: BundleTag[] = []) => digest({ request: { ...request, tasks: request.tasks.map(t => t.kind === 'query' ? { ...t, query: { ...t.query, version: '-' } } : t) }, grants, ...(paused ? { paused } : {}), ...(tags.length ? { tags } : {}) });
  /** YAML tags; in development, as in reference, plus the dev tag with the short name of the person who implements. */
  const tagsOf = (l: Loaded, job: BundleJob): BundleTag[] => {
    if (l.config.target.mode !== 'development') return job.tags;
    const tags = [...job.tags.filter(t => t.key !== 'dev'), { key: 'dev', value: shortName(l.user) }];
    if (tags.length > MAX_TAGS) throw problem(`resources.jobs.${job.key}.tags`, `up to ${MAX_TAGS - 1} tags per job in development mode (the dev tag is added).`, job.file);
    return tags;
  };
  const sameTags = (a: BundleTag[], b: BundleTag[]) => digest([...a].sort((x, y) => x.key.localeCompare(y.key))) === digest([...b].sort((x, y) => x.key.localeCompare(y.key)));
  /** pause_status, as in the reference: in development the schedule and trigger are paused, except with UNPAUSED; in production, only with PAUSED. */
  const pausedOf = (l: Loaded, job: BundleJob) => !!job.trigger && (l.config.target.mode === 'development' ? job.pauseStatus !== 'UNPAUSED' : job.pauseStatus === 'PAUSED');
  function jobRefusal(job: BundleJob, refusal: Refusal, runAs: PrincipalRef | null): Refusal {
    const path = `resources.jobs.${job.key}`;
    if (refusal.status === 404) return problem(path, `a query or pipeline of this job does not exist or is not shared with you${runAs ? `, or you cannot run jobs as "${runAs.name}" (run_as)` : ''}.`, job.file);
    if (refusal.extras?.message) return problem(path, refusal.extras.message, job.file);
    if (refusal.status === 409) return problem(path, 'a query or pipeline of this job is not published.', job.file);
    if (refusal.status === 403) return deny(`${job.file}: you cannot save the job "${job.key}" here.`);
    return refusal;
  }

  // —— Recorded deployments ——
  async function rows(s: TenantSession, i: ResolvedIdentity, folderId: string, target: string, scope: Scope, kind: Kind = 'job'): Promise<Map<string, DeploymentRow>> {
    const found = (await s.query<DeploymentRow>(`SELECT resource_key,job_id,definition_digest,job_revision,permissions,scope,edit_mode FROM fundacao.bundle_deployments
      WHERE tenant_id=$1 AND workspace_id=$2 AND folder_id=$3 AND target=$4 AND (scope='shared' AND $5 OR scope='user' AND subject_id=$6) AND resource_kind=$7 ORDER BY scope='shared' DESC, resource_key`,
    [s.tenantId, ws(i), folderId, target, scope === 'shared', i.principal.subjectId, kind])).rows;
    // Production: the shared deployment; the person himself made before (when it was per person) is adopted in the next deploy.
    const out = new Map<string, DeploymentRow>();
    for (const row of found) if (!out.has(row.resource_key)) out.set(row.resource_key, { ...row, adopted: row.scope !== scope });
    return out;
  }
  /** It takes the link from the resource: the shared of the target and that of the person himself (never that of another person). */
  const removeRow = (s: TenantSession, i: ResolvedIdentity, folderId: string, target: string, key: string, kind: Kind = 'job', scope?: Scope) => s.query(`DELETE FROM fundacao.bundle_deployments WHERE tenant_id=$1 AND workspace_id=$2 AND folder_id=$3 AND target=$4 AND resource_key=$5 AND (scope='shared' OR subject_id=$6) AND resource_kind=$7 AND ($8::text IS NULL OR scope=$8)`,
    [s.tenantId, ws(i), folderId, target, key, i.principal.subjectId, kind, scope ?? null]);
  async function saveRow(s: TenantSession, i: ResolvedIdentity, folderId: string, target: string, scope: Scope, key: string, jobId: string, definition: string, revision: number, grants: ResolvedGrant[], kind: Kind = 'job') {
    await removeRow(s, i, folderId, target, key, kind, kind === 'dashboard' && scope === 'user' ? scope : undefined);
    await s.query(`INSERT INTO fundacao.bundle_deployments (tenant_id,workspace_id,folder_id,target,subject_id,resource_key,job_id,definition_digest,job_revision,deployed_at,scope,permissions,resource_kind)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [s.tenantId, ws(i), folderId, target, i.principal.subjectId, key, jobId, definition, revision, now(), scope, JSON.stringify(grants), kind]);
    await s.query("UPDATE fundacao.bundle_deployments SET edit_mode='UI_LOCKED' WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND edit_mode<>'UI_LOCKED'", [s.tenantId, ws(i), jobId]);
  }
  /** The implementation that manages the job: the shared (production) before a person; the most recent among equals. */
  async function linkRow(s: TenantSession, i: ResolvedIdentity, jobId: string): Promise<LinkRow | null> {
    return (await s.query<LinkRow>(`SELECT folder_id,target,subject_id,resource_key,scope,edit_mode,deployed_at FROM fundacao.bundle_deployments
      WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND resource_kind='job' ORDER BY scope='shared' DESC, deployed_at DESC LIMIT 1`, [s.tenantId, ws(i), jobId])).rows[0] ?? null;
  }
  /** The job page warning: which bundle, target and file; locked (UI_LOCKED) or disconnected; and whether the edit returns to YAML. */
  async function linkOf(s: TenantSession, i: ResolvedIdentity, jobId: string, row: LinkRow, ctx: Ctx): Promise<BundleJobLink> {
    const folder = await catalog.getWorkspaceEntry(s, i, row.folder_id, ctx);
    let name: string | null = folder instanceof Denied ? null : folder.name, file: string | null = null, fileId: string | null = null;
    if (!(folder instanceof Denied)) {
      try {
        const l = await load(s, i, row.folder_id, row.target, ctx, null), job = l.config.jobs.find(j => j.key === row.resource_key);
        name = l.config.name;
        if (job) { file = job.file; fileId = l.sources.get(job.file) ?? null; }
      } catch (e) { if (!(e instanceof Refusal)) throw e; }
    }
    const mode = row.scope === 'shared' ? 'production' : 'development';
    // As in the reference: in development, what the person changes in his job returns to YAML; production never (edita-se the YAML and implanta-se).
    const writesYaml = mode === 'development' && row.subject_id === i.principal.subjectId && row.edit_mode === 'UI_LOCKED' && fileId !== null;
    return assertValid<BundleJobLink>('BundleJobLink', { jobId, bundle: { folderId: row.folder_id, name, target: row.target, mode, resourceKey: row.resource_key, file, fileId,
      editMode: row.edit_mode, writesYaml, deployedAt: new Date(row.deployed_at).toISOString() } });
  }

  /** YAML permissions in the job: grants the requested level and revokes what the bundle granted before and left YAML. Owner does not change. */
  async function applyGrants(s: TenantSession, i: ResolvedIdentity, jobId: string, desired: ResolvedGrant[], previous: ResolvedGrant[], key: string, ctx: Ctx, job: { key: string; file: string }, kind: Kind = 'job') {
    if (!desired.length && !previous.length) return;
    const port = kind === 'dashboard' ? options.dashboardPermissions : kind === 'pipeline' ? options.pipelinePermissions : options.permissions;
    if (!port) throw new Refusal(503, 'dependency_unavailable');
    const current = await port.get(s, i, jobId, ctx);
    if (!current) throw deny(`${job.file}: you cannot change the permissions of the ${kind} "${job.key}".`);
    const owner = (p: Subject) => p.id === current.ownerSubjectId && p.kind !== 'group';
    const same = (a: Subject, b: Subject) => a.kind === b.kind && a.id === b.id;
    const changes = [
      ...desired.filter(g => !owner(g.principal)).map(g => ({ principal: g.principal, level: g.level })),
      ...previous.filter(p => !owner(p.principal) && !desired.some(g => same(g.principal, p.principal))).map(p => ({ principal: p.principal, level: null })),
    ];
    if (!changes.length) return;
    if (!await port.put(s, i, jobId, { changes } as PermissionsRequest, current.etag, key, ctx)) throw deny(`${job.file}: you cannot change the permissions of the ${kind} "${job.key}".`);
  }

  interface Planned { job: BundleJob; request: JobCreateRequest; grants: ResolvedGrant[]; definition: string; paused: boolean; tags: BundleTag[]; tagsChanged: boolean; row: DeploymentRow | undefined; current: { revision: number } | null; resource: BundleResource }
  interface Removal { row: DeploymentRow; revision: number | null; resource: BundleResource; kind?: Kind }
  interface PlannedPipeline { pipeline: BundlePipeline; request: DeclarativePipelineRequest; grants: ResolvedGrant[]; definition: string; row: DeploymentRow | undefined; current: { revision: number } | null; resource: BundleResource }
  const pipelineResource = (key: string, name: string, action: BundleResource['action'], pipelineId: string | null, file: string | null, fileId: string | null): BundleResource => ({ key, kind: 'pipeline', name, action, jobId: null, pipelineId, file, fileId });
  /** Target pipelines: create, update or without change, and deployed ones whose feature has left the YAML (delete). */
  async function planPipelines(s: TenantSession, i: ResolvedIdentity, l: Loaded, scope: Scope, ctx: Ctx) {
    const { config, folder } = l, deployed = await rows(s, i, folder.ref.id, config.target.name, scope, 'pipeline'), planned: PlannedPipeline[] = [], removals: Removal[] = [];
    if (!config.pipelines.length && !deployed.size) return { planned, removals };
    const port = options.pipelines?.();
    if (!port) throw new Refusal(503, 'dependency_unavailable', [], { message: 'ETL pipelines are not available in this installation.' });
    const existing = async (id: string) => { try { return await port.get(s, i, id, ctx); } catch (e) { if (e instanceof Refusal && e.status === 404) return null; throw e; } };
    for (const p of config.pipelines) {
      const request = await pipelineRequest(s, i, l, p, ctx), grants = await resolveGrants(s, i, p.grants, p.file, l.file.name), definition = digest({ pipeline: request, grants }), row = deployed.get(p.key);
      const found = row ? await existing(row.job_id) : null, current = found ? { revision: found.revision } : null;
      const action: BundleResource['action'] = !current ? 'create' : row!.definition_digest === definition && row!.job_revision === current.revision ? 'unchanged' : 'update';
      planned.push({ pipeline: p, request, grants, definition, row, current, resource: pipelineResource(p.key, request.name, action, current ? row!.job_id : null, p.file, l.sources.get(p.file) ?? null) });
    }
    for (const row of deployed.values()) {
      if (config.pipelines.some(p => p.key === row.resource_key)) continue;
      const found = await existing(row.job_id);
      removals.push({ row, revision: found?.revision ?? null, kind: 'pipeline', resource: pipelineResource(row.resource_key, found?.definition.name ?? row.resource_key, 'delete', found ? row.job_id : null, null, null) });
    }
    return { planned, removals };
  }
  interface PlannedDashboard {
    dashboard: BundleDashboard; request: DashboardDraftRequest; grants: ResolvedGrant[]; definition: string;
    row?: DeploymentRow; current: DashboardVersion | null; resource: BundleResource;
  }
  const dashboardPort = () => {
    if (!options.dashboards) throw new Refusal(503, 'dependency_unavailable');
    return options.dashboards();
  };
  const dashboardResource = (key: string, name: string, action: BundleResource['action'], dashboardId: string | null, file: string | null, fileId: string | null): BundleResource =>
    ({ key, kind: 'dashboard', name, action, jobId: null, dashboardId, file, fileId });

  async function dashboardRequest(s: TenantSession, i: ResolvedIdentity, l: Loaded, dashboard: BundleDashboard, ctx: Ctx): Promise<DashboardDraftRequest> {
    const field = `resources.dashboards.${dashboard.key}.file_path`;
    if (dashboard.assetPath.startsWith('/')) throw problem(field, 'use a file path relative to the bundle YAML.', dashboard.file);
    const path = workspacePath(fileDir(l.folder.path, dashboard.file), dashboard.assetPath, null, field, dashboard.file);
    const item = l.items.find(entry => entry.entry.kind === 'file' && entry.entry.path === path);
    if (!item) throw problem(field, 'the dashboard file must be inside this bundle.', dashboard.file);
    const file = await files.get(s, i, item.entry.ref.id, ctx);
    if (file instanceof Denied) throw problem(field, 'the dashboard file is not readable.', dashboard.file);
    const malformed = () => problem(field, 'use a valid Datacube dashboard export.', dashboard.file);
    let parsed;
    try { parsed = JSON.parse(file.content); } catch { throw malformed(); }
    if (parsed?.format !== 'datacube-dashboard' || parsed.version !== 1 || typeof parsed.name !== 'string' || !parsed.document) throw malformed();
    const title = dashboard.title ?? parsed.name;
    const request = { title: l.config.target.mode === 'development' ? `[dev ${shortName(l.user)}] ${title}`.slice(0, 120) : title,
      pages: parsed.document.pages, ...(parsed.document.filters === undefined ? {} : { filters: parsed.document.filters }),
      ...(parsed.document.datasets === undefined ? {} : { datasets: parsed.document.datasets }) };
    if (!isValid('DashboardDraftRequest', request)) throw malformed();
    return validateDashboardDraft(request, s.tenantId, ws(i));
  }

  const dashboardDefinition = (request: DashboardDraftRequest, grants: ResolvedGrant[]) =>
    digest({ request: { ...request, filters: request.filters ?? [], datasets: request.datasets ?? [] }, grants });

  async function managedDashboard(s: TenantSession, i: ResolvedIdentity, row: DeploymentRow, ctx: Ctx, requested?: DashboardDraftRequest) {
    const doc = await dashboardPort().get(s, i, row.job_id, 'draft', ctx);
    if (doc instanceof Denied) throw deny(`You cannot manage the dashboard of "${row.resource_key}".`);
    if (row.job_revision !== doc.application.revision) {
      const current = dashboardDefinition({ title: doc.application.title, pages: doc.pages, filters: doc.filters, datasets: doc.datasets }, row.permissions);
      if (current !== row.definition_digest && (!requested || current !== dashboardDefinition(requested, row.permissions)))
        throw new Refusal(409, 'revision_conflict', [], { message: `Dashboard "${row.resource_key}" changed outside the bundle. Update the source with the current draft first.` });
    }
    return doc;
  }

  async function planDashboards(s: TenantSession, i: ResolvedIdentity, l: Loaded, scope: Scope, requests: DashboardDraftRequest[], ctx: Ctx) {
    const { config, folder } = l;
    const deployed = await rows(s, i, folder.ref.id, config.target.name, scope, 'dashboard');
    const planned: PlannedDashboard[] = [], removals: Array<{ row: DeploymentRow; current: DashboardVersion }> = [];
    for (const [index, dashboard] of config.dashboards.entries()) {
      const request = requests[index]!;
      const grants = await resolveGrants(s, i, dashboard.grants, dashboard.file, l.file.name);
      const definition = dashboardDefinition(request, grants);
      const row = deployed.get(dashboard.key);
      const current = row ? await managedDashboard(s, i, row, ctx, request) : null;
      const action = !current ? 'create' : row!.definition_digest === definition ? 'unchanged' : 'update';
      planned.push({ dashboard, request, grants, definition, row, current,
        resource: dashboardResource(dashboard.key, request.title, action, current?.application.ref.id ?? null, dashboard.file, l.sources.get(dashboard.file) ?? null) });
      deployed.delete(dashboard.key);
    }
    for (const row of deployed.values()) removals.push({ row, current: await managedDashboard(s, i, row, ctx) });
    return { planned, removals };
  }

  async function removeDashboard(s: TenantSession, i: ResolvedIdentity, folderId: string, target: string, row: DeploymentRow, current: DashboardVersion, ctx: Ctx) {
    unwrapCatalog(await dashboardPort().remove(s, i, row.job_id, current.application.revision, ctx));
    await removeRow(s, i, folderId, target, row.resource_key, 'dashboard', row.scope);
  }

  /** The target plan: each job of YAML (create, update, without change) and each job deployed whose feature has left YAML (delete). */
  async function plan(s: TenantSession, i: ResolvedIdentity, l: Loaded, ctx: Ctx) {
    const jobs = options.jobs(), { config, folder } = l, scope: Scope = config.target.mode === 'production' ? 'shared' : 'user';
    const deployed = await rows(s, i, folder.ref.id, config.target.name, scope);
    const runAs = config.runAs ? await resolvePrincipal(s, i, config.runAs, l.file.name) : null;
    const timed = config.jobs.find(j => j.trigger);
    if (timed && options.scheduler === false) throw new Refusal(503, 'dependency_unavailable', [{ field: `resources.jobs.${timed.key}`, reason: 'unsupported' }], { message: `${timed.file}: the job "${timed.key}" has a schedule or trigger, but the job scheduler is not turned on in this installation.` });
    const planned: Planned[] = [], removals: Removal[] = [];
    // Pipelines before jobs: the task with ${resources.pipelines.<chave>.id} uses the pipeline already deployed (or what deploy creates).
    const pipelines = await planPipelines(s, i, l, scope, ctx);
    const pipelineIds = new Map(pipelines.planned.filter(p => p.resource.pipelineId).map(p => [p.pipeline.key, p.resource.pipelineId!]));
    for (const job of config.jobs) {
      const request = await jobRequest(s, i, l, job, runAs?.id ?? null, ctx, pipelineIds);
      const grants = await resolveGrants(s, i, job.grants, job.file, l.file.name), paused = pausedOf(l, job), tags = tagsOf(l, job);
      const definition = definitionOf(request, grants, paused, tags), row = deployed.get(job.key);
      let current: { revision: number } | null = null;
      if (row) {
        const access = await jobs.access(s, i, row.job_id);
        // Shared deployment (production): Job is the one you first implemented; update asks Can Manage on it.
        if (access.exists && !access.manage) throw deny(`${job.file}: the job of "${job.key}" deployed to ${config.target.name} ${access.read ? 'is shared with you without Can Manage' : 'is not shared with you'}; ask its owner for Can Manage.`);
        if (access.exists) current = { revision: access.revision! };
      }
      // Job whose task uses a pipeline that this deploy creates: the job service confers on the deploy, with the id of the pipeline.
      const refusal = pending(request) ? null : await jobs.check(s, i, request, ctx, current ? row!.job_id : undefined);
      if (refusal) throw jobRefusal(job, refusal, config.runAs);
      // Tags exchanged on the job page are also change: the next Deploy goes back to what YAML says.
      const tagsChanged = !current || !sameTags((await options.tags.get(s, i, row!.job_id, ctx)).tags.filter(t => !SYSTEM_TAG.test(t.key)), tags);
      const action: BundleResource['action'] = !current ? 'create' : row!.definition_digest === definition && row!.job_revision === current.revision && !tagsChanged ? 'unchanged' : 'update';
      planned.push({ job, request, grants, definition, paused, tags, tagsChanged, row, current, resource: { key: job.key, kind: 'job', name: request.name, action, jobId: current ? row!.job_id : null, file: job.file, fileId: l.sources.get(job.file) ?? null } });
    }
    for (const row of deployed.values()) {
      if (config.jobs.some(j => j.key === row.resource_key)) continue;
      const access = await jobs.access(s, i, row.job_id);
      if (!access.exists) { removals.push({ row, revision: null, resource: { key: row.resource_key, kind: 'job', name: row.resource_key, action: 'delete', jobId: null, file: null, fileId: null } }); continue; }
      if (!access.manage) throw deny(`The job of "${row.resource_key}" deployed to ${config.target.name} was removed from the bundle, but you cannot delete it; ask its owner for Can Manage.`);
      const found = await jobs.get(s, i, row.job_id, ctx);
      removals.push({ row, revision: access.revision, resource: { key: row.resource_key, kind: 'job', name: found.ok ? found.value.name : row.resource_key, action: 'delete', jobId: row.job_id, file: null, fileId: null } });
    }
    return { planned, removals, scope, runAs, pipelines };
  }
  function result(l: Loaded, operation: 'validate' | 'deploy' | 'destroy', resources: BundleResource[], scope: Scope, runAs: Subject | null): BundleDeployment {
    const { config } = l;
    return assertValid<BundleDeployment>('BundleDeployment', { folderId: l.folder.ref.id, name: config.name, target: config.target.name, mode: config.target.mode, targets: config.targets.map(t => t.name),
      validateOnly: operation === 'validate', fileRevision: l.file.revision, resources, deployedAt: operation === 'validate' ? null : now().toISOString(), operation, shared: scope === 'shared',
      runAs: runAs && runAs.kind !== 'group' && config.runAs ? { kind: runAs.kind, id: runAs.id, name: config.runAs.name } : null });
  }
  async function audit(s: TenantSession, i: ResolvedIdentity, operation: string, folderId: string, payload: Record<string, unknown>, ctx: Ctx) {
    await record(s, { principal: i.principal, operation, resource: { kind: 'folder', id: folderId }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), options.policy.versionKey), requestId: ctx.requestId, payload });
  }
  const required = (key: string | null, expected: BundlePrecondition | null) => {
    if (!key) throw new Refusal(400, 'invalid_schema', [{ field: 'idempotency-key', reason: 'required' }]);
    if (expected === null) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  };

  return {
    async deploy(s: TenantSession, i: ResolvedIdentity, folderId: string, input: unknown, key: string | null, expected: BundlePrecondition | '*' | null, ctx: Ctx): Promise<{ value: BundleDeployment; etag?: string }> {
      if (!isValid('BundleDeployRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as BundleDeployRequest, validateOnly = body.validateOnly === true;
      if (!validateOnly && expected === '*') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
      const precondition = expected === '*' ? null : expected;
      if (!validateOnly) required(key, precondition);
      // Numerically revised clients continue in the fixed name of API v1.
      const legacyOnly = expected !== '*' && !precondition?.fileId;
      const l = await load(s, i, folderId, body.target, ctx, validateOnly ? null : precondition, legacyOnly);
      const requests: DashboardDraftRequest[] = [];
      for (const dashboard of l.config.dashboards) requests.push(await dashboardRequest(s, i, l, dashboard, ctx));
      const operation = 'bundle.deploy', hash = digest({ ws: ws(i), folderId, target: l.config.target.name, revision: l.file.revision, content: l.file.content,
        ...(precondition?.fileId ? { fileId: l.file.ref.id } : {}), included: [...l.sources.keys()], ...(requests.length ? { dashboards: requests, dashboardYaml: [...l.texts] } : {}) });
      if (!validateOnly) {
        const receipt = await beginIdempotent<BundleDeployment>(s, i.principal.subjectId, operation, key!, hash);
        if (receipt.replay) {
          for (const resource of receipt.replay.resources) {
            if (resource.kind !== 'dashboard' || !resource.dashboardId || resource.action === 'delete') continue;
            unwrapCatalog(await dashboardPort().get(s, i, resource.dashboardId, 'draft', ctx));
          }
          return { value: receipt.replay };
        }
      }
      const { planned, removals, scope, runAs, pipelines } = await plan(s, i, l, ctx);
      const dashboards = await planDashboards(s, i, l, scope, requests, ctx);
      if (!validateOnly) {
        const jobs = options.jobs(), target = l.config.target.name, ids = new Map<string, string>();
        // Pipelines first: created or updated by pipeline service (which confers schema, tables read and SQL).
        for (const p of pipelines.planned) {
          const port = options.pipelines!(), pk = childKey(key!, 'pipeline', folderId, target, p.pipeline.key);
          if (p.resource.action === 'unchanged') {
            ids.set(p.pipeline.key, p.row!.job_id);
            if (p.row?.adopted) await saveRow(s, i, folderId, target, scope, p.pipeline.key, p.row.job_id, p.definition, p.row.job_revision, p.grants, 'pipeline');
            continue;
          }
          let saved: DeclarativePipeline;
          try { saved = p.current ? await port.edit(s, i, p.row!.job_id, p.request, p.current.revision, pk, ctx) : await port.create(s, i, p.request, pk, ctx); }
          catch (e) { throw pipelineRefusal(p.pipeline, e); }
          await applyGrants(s, i, saved.id, p.grants, p.current && p.row ? p.row.permissions : [], childKey(key!, 'pipeline-grants', folderId, target, p.pipeline.key), ctx, { key: p.pipeline.key, file: p.pipeline.file }, 'pipeline');
          p.resource.pipelineId = saved.id; ids.set(p.pipeline.key, saved.id);
          await saveRow(s, i, folderId, target, scope, p.pipeline.key, saved.id, p.definition, saved.revision, p.grants, 'pipeline');
        }
        for (const p of dashboards.planned) {
          if (p.resource.action === 'unchanged' && !p.row?.adopted) continue;
          const port = dashboardPort(), dk = childKey(key!, 'dashboard', folderId, target, p.dashboard.key);
          const saved = p.resource.action === 'unchanged' ? p.current! : unwrapCatalog(p.current
            ? await port.edit(s, i, p.current.application.ref.id, p.request, p.current.application.revision, dk, ctx)
            : await port.create(s, i, { ...p.request, parentId: folderId }, dk, ctx));
          const id = saved.application.ref.id;
          await applyGrants(s, i, id, p.grants, p.row?.permissions ?? [], childKey(dk, 'grants'), ctx, p.dashboard, 'dashboard');
          p.resource.dashboardId = id;
          await saveRow(s, i, folderId, target, scope, p.dashboard.key, id, p.definition, saved.application.revision, p.grants, 'dashboard');
        }
        for (const { row, current } of dashboards.removals) await removeDashboard(s, i, folderId, target, row, current, ctx);
        for (const p of planned) {
          // Job with the pipeline this deploy created: the request wins his id and passes the job service conference.
          if (pending(p.request)) {
            p.request = await jobRequest(s, i, l, p.job, runAs?.id ?? null, ctx, ids);
            p.definition = definitionOf(p.request, p.grants, p.paused, p.tags);
            const refusal = await jobs.check(s, i, p.request, ctx, p.current ? p.row!.job_id : undefined);
            if (refusal) throw jobRefusal(p.job, refusal, l.config.runAs);
          }
          // Every deploy relocks the job edition by screen (UI_LOCKED), also which has been disconnected and has not changed.
          if (p.resource.action === 'unchanged') {
            if (p.row?.adopted) await saveRow(s, i, folderId, target, scope, p.job.key, p.row.job_id, p.definition, p.row.job_revision, p.grants);
            else if (p.row?.edit_mode === 'EDITABLE') await s.query("UPDATE fundacao.bundle_deployments SET edit_mode='UI_LOCKED' WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3", [s.tenantId, ws(i), p.row.job_id]);
            continue;
          }
          const k = childKey(key!, folderId, target, p.job.key);
          let saved: Job;
          // As in the reference, the job is written by YAML: what changed outside the bundle goes back to what YAML says. Old job
          // definition tags (the ones that the job guard route) stays; Job page tags come from YAML.
          if (p.current) {
            const before = unwrap(await jobs.get(s, i, p.row!.job_id, ctx));
            saved = unwrap(await jobs.update(s, i, p.row!.job_id, { ...p.request, ...(before.tags?.length ? { tags: before.tags } : {}) }, p.current.revision, k, ctx));
          } else saved = unwrap(await jobs.create(s, i, p.request, k, ctx));
          if (p.paused && saved.scheduleState === 'active') saved = unwrap(await jobs.setSchedule(s, i, saved.ref.id, false, saved.revision, childKey(key!, 'pause', folderId, target, p.job.key), ctx));
          // Edit the definition preserves the pause (jobs.update); the deploy writes YAML: without PAUSED (production) or with UNPAUSED (development) the schedule goes back to true.
          else if (!p.paused && p.job.trigger && saved.scheduleState === 'paused') saved = unwrap(await jobs.setSchedule(s, i, saved.ref.id, true, saved.revision, childKey(key!, 'unpause', folderId, target, p.job.key), ctx));
          // Job Tags (the Job page tags section) come from YAML; saving them also projects the keys in job definition.
          if (p.tagsChanged) {
            const now = await options.tags.get(s, i, saved.ref.id, ctx);
            await options.tags.put(s, i, saved.ref.id, [...now.tags.filter(t => SYSTEM_TAG.test(t.key)), ...p.tags], now.revision, childKey(key!, 'tags', folderId, target, p.job.key), ctx);
          }
          await applyGrants(s, i, saved.ref.id, p.grants, p.current && p.row ? p.row.permissions : [], childKey(key!, 'grants', folderId, target, p.job.key), ctx, p.job);
          const after = unwrap(await jobs.get(s, i, saved.ref.id, ctx));
          p.resource.jobId = saved.ref.id;
          await saveRow(s, i, folderId, target, scope, p.job.key, saved.ref.id, p.definition, after.revision, p.grants);
        }
        // Resource that exited YAML: the implanted job is deleted, as in the deploy of the reference.
        for (const r of removals) {
          if (r.revision !== null) unwrap(await jobs.remove(s, i, r.row.job_id, r.revision, childKey(key!, 'remove', folderId, target, r.row.resource_key), ctx));
          await removeRow(s, i, folderId, target, r.row.resource_key);
        }
        // Pipeline that came out of YAML: deleted after the jobs (which could use it).
        for (const r of pipelines.removals) {
          if (r.revision !== null) {
            try { await options.pipelines!().remove(s, i, r.row.job_id, r.revision, childKey(key!, 'pipeline-remove', folderId, target, r.row.resource_key), ctx); }
            catch (e) { if (e instanceof Refusal && (e.status === 403 || e.status === 404)) throw deny(`The pipeline of "${r.row.resource_key}" deployed to ${target} was removed from the bundle, but you cannot delete it; ask its owner for Can Manage.`); throw e; }
          }
          await removeRow(s, i, folderId, target, r.row.resource_key, 'pipeline');
        }
      }
      const out = result(l, validateOnly ? 'validate' : 'deploy', [...dashboards.planned.map(p => p.resource), ...dashboards.removals.map(({ row, current }) => dashboardResource(row.resource_key, current.application.title, 'delete', row.job_id, null, null)), ...pipelines.planned.map(p => p.resource), ...pipelines.removals.filter(r => r.resource.pipelineId).map(r => r.resource), ...planned.map(p => p.resource), ...removals.filter(r => r.resource.jobId).map(r => r.resource)], scope, runAs);
      if (!validateOnly) {
        await audit(s, i, operation, folderId, { target: out.target, shared: out.shared, resources: out.resources.map(r => ({ key: r.key, kind: r.kind, action: r.action, jobId: r.jobId, pipelineId: r.pipelineId ?? null, dashboardId: r.dashboardId ?? null })) }, ctx);
        await finishIdempotent(s, i.principal.subjectId, operation, key!, hash, out);
      }
      return expected === '*' ? { value: out, etag: `"${l.file.ref.id}/${l.file.revision}"` } : { value: out };
    },

    /** bundle destroy: erases the jobs implanted in the target (person's development, those shared in production) and the links. */
    async destroy(s: TenantSession, i: ResolvedIdentity, folderId: string, input: unknown, key: string | null, expected: BundlePrecondition | null, ctx: Ctx): Promise<BundleDeployment> {
      if (!isValid('BundleDestroyRequest', input)) throw new Refusal(400, 'invalid_schema');
      required(key, expected);
      const body = input as BundleDestroyRequest, operation = 'bundle.destroy';
      const l = await load(s, i, folderId, body.target, ctx, expected, !expected?.fileId);
      const hash = digest({ ws: ws(i), folderId, target: l.config.target.name, revision: l.file.revision, ...(expected?.fileId ? { fileId: l.file.ref.id } : {}) });
      const receipt = await beginIdempotent<BundleDeployment>(s, i.principal.subjectId, operation, key!, hash);
      if (receipt.replay) return receipt.replay;
      const jobs = options.jobs(), scope: Scope = l.config.target.mode === 'production' ? 'shared' : 'user', target = l.config.target.name;
      const deleted: BundleResource[] = [];
      for (const row of (await rows(s, i, folderId, target, scope)).values()) {
        const access = await jobs.access(s, i, row.job_id);
        if (access.exists) {
          if (!access.manage) throw deny(`You cannot delete the job of "${row.resource_key}" deployed to ${target}; ask its owner for Can Manage.`);
          const job = unwrap(await jobs.get(s, i, row.job_id, ctx));
          unwrap(await jobs.remove(s, i, row.job_id, access.revision!, childKey(key!, 'destroy', folderId, target, row.resource_key), ctx));
          deleted.push({ key: row.resource_key, kind: 'job', name: job.name, action: 'delete', jobId: row.job_id, file: null, fileId: null });
        }
        await removeRow(s, i, folderId, target, row.resource_key);
      }
      // Target pipelines, after the jobs that used them.
      for (const row of (await rows(s, i, folderId, target, scope, 'pipeline')).values()) {
        const port = options.pipelines?.();
        if (!port) throw new Refusal(503, 'dependency_unavailable');
        let found: DeclarativePipeline | null = null;
        try { found = await port.get(s, i, row.job_id, ctx); } catch (e) { if (!(e instanceof Refusal && e.status === 404)) throw e; }
        if (found) {
          try { await port.remove(s, i, row.job_id, found.revision, childKey(key!, 'destroy-pipeline', folderId, target, row.resource_key), ctx); }
          catch (e) { if (e instanceof Refusal && (e.status === 403 || e.status === 404)) throw deny(`You cannot delete the pipeline of "${row.resource_key}" deployed to ${target}; ask its owner for Can Manage.`); throw e; }
          deleted.push({ key: row.resource_key, kind: 'pipeline', name: found.definition.name, action: 'delete', jobId: null, pipelineId: row.job_id, file: null, fileId: null });
        }
        await removeRow(s, i, folderId, target, row.resource_key, 'pipeline');
      }
      for (const row of (await rows(s, i, folderId, target, scope, 'dashboard')).values()) {
        const current = await managedDashboard(s, i, row, ctx);
        await removeDashboard(s, i, folderId, target, row, current, ctx);
        deleted.push(dashboardResource(row.resource_key, current.application.title, 'delete', row.job_id, null, null));
      }
      const out = result(l, 'destroy', deleted, scope, null);
      await audit(s, i, operation, folderId, { target, shared: scope === 'shared', resources: deleted.map(r => ({ key: r.key, kind: r.kind, jobId: r.jobId, pipelineId: r.pipelineId ?? null, dashboardId: r.dashboardId ?? null })) }, ctx);
      await finishIdempotent(s, i.principal.subjectId, operation, key!, hash, out);
      return out;
    },

    /**
     * * Bundle resources › Add: New job definition, Add existing job, New ETL pipeline or Add existing pipeline. Save resources/<key>.job.yml
     * or resources/<key>.pipeline.yml (pipeline code in src/<key>/transformations) and, if necessary, include datacube.yml.
     */
    async addResource(s: TenantSession, i: ResolvedIdentity, folderId: string, input: unknown, key: string | null, expected: BundlePrecondition | null, ctx: Ctx): Promise<BundleResourceAdded> {
      if (!isValid('BundleResourceRequest', input)) throw new Refusal(400, 'invalid_schema');
      required(key, expected);
      const body = input as BundleResourceRequest, operation = 'bundle.resource.add';
      const hash = digest({ ws: ws(i), folderId, body, expected: expected?.fileId ? expected : expected?.revision });
      const receipt = await beginIdempotent<BundleResourceAdded>(s, i.principal.subjectId, operation, key!, hash);
      if (receipt.replay) {
        // The receipt contains both YAMLs. Reconfigures reading without requiring revision that the previous Add may have advanced.
        const { bundleFile, file } = receipt.replay;
        if (await catalog.readWorkspaceFolder(s, i, folderId, ctx) instanceof Denied
          || await files.get(s, i, bundleFile.ref.id, ctx) instanceof Denied
          || await files.get(s, i, file.ref.id, ctx) instanceof Denied) {
          throw new Refusal(404, 'not_found');
        }
        return receipt.replay;
      }
      const l = await load(s, i, folderId, undefined, ctx, expected, !expected?.fileId);
      const kind: Kind = body.kind, conflict = (field: string, message: string) => new Refusal(409, 'revision_conflict', [{ field, reason: 'conflict' }], { message });
      let existingId: string | null = null, existingRevision = 0, resourceName: string, content: string, code: { name: string; content: string }[] = [];
      if (body.kind === 'pipeline') {
        const port = options.pipelines?.();
        if (!port) throw new Refusal(503, 'dependency_unavailable', [], { message: 'ETL pipelines are not available in this installation.' });
        if ('pipelineId' in body) {
          let found: DeclarativePipeline;
          try { found = await port.get(s, i, body.pipelineId, ctx); }
          catch (e) { if (e instanceof Refusal && (e.status === 404 || e.status === 403)) throw new Refusal(404, 'not_found', [{ field: 'pipelineId', reason: 'denied' }], { message: 'No ETL pipeline with this ID is shared with you.' }); throw e; }
          resourceName = found.definition.name.replace(/^\[dev [^\]]*\]\s*/, '');
          if (body.update !== 'none' && !(await port.canWrite(s, i, body.pipelineId, ctx))) throw deny(`You need Can Manage on the ETL pipeline "${resourceName}" for the bundle to update it.`);
          existingId = found.id; existingRevision = found.revision;
          const generated = existingPipelineYaml(found, resourceKey(found.definition.name));
          content = generated.yaml; code = generated.files;
        } else {
          resourceName = body.name.trim();
          if (!resourceName) throw new Refusal(400, 'invalid_schema', [{ field: 'name', reason: 'required' }]);
          if (!body.personalSchema && !body.schema) throw new Refusal(400, 'invalid_schema', [{ field: 'schema', reason: 'required' }], { message: 'Choose the default schema, or use a personal schema.' });
          // Personal schema: the short name of those who add (${workspace.current_user.short_name}), as the "Use personal schema" of the reference.
          const schema = body.personalSchema ? shortName(l.user) : body.schema!;
          if (!await catalog.schemaExists(s, ws(i), body.catalog, schema)) throw new Refusal(422, 'capability_unsupported', [{ field: body.personalSchema ? 'personalSchema' : 'schema', reason: 'unsupported' }], { message: `The schema ${body.catalog}.${schema} does not exist or is not shared with you. Create it in Catalog${body.personalSchema ? ' (your personal schema is named after your user name)' : ''}, then add the pipeline.` });
          const rkey = resourceKey(resourceName), sample = sampleTransformation(rkey, body.language);
          content = etlPipelineYaml(`The ETL pipeline ${resourceName.replace(/\s+/g, ' ')}. Each .sql or .py file in src/${rkey}/transformations is a table; deploy the bundle to create or update it.`, rkey, resourceName, { catalog: body.catalog, schema: body.personalSchema ? null : schema, language: body.language }, `../src/${rkey}/transformations/**`);
          code = [sample];
        }
      } else {
        const jobs = options.jobs();
        if ('jobId' in body) {
          const found = await jobs.get(s, i, body.jobId, ctx);
          if (!found.ok) throw new Refusal(404, 'not_found', [{ field: 'jobId', reason: 'denied' }], { message: 'No job with this ID is shared with you.' });
          resourceName = found.value.name;
          const access = await jobs.access(s, i, body.jobId);
          if (body.update !== 'none' && !access.manage) throw deny(`You need Can Manage on the job "${resourceName}" for the bundle to update it.`);
          existingId = found.value.ref.id; existingRevision = access.revision ?? 0;
          content = existingJobYaml(found.value, resourceKey(resourceName), (await options.tags.get(s, i, existingId, ctx)).tags);
        } else {
          resourceName = body.name.trim();
          if (!resourceName) throw new Refusal(400, 'invalid_schema', [{ field: 'name', reason: 'required' }]);
          // The new definition starts with a task running the first bundle notebook (the path is relative to resources/).
          const notebook = l.items.filter(item => item.entry.kind === 'notebook' && !item.path.startsWith('resources/')).sort((a, b) => a.path.localeCompare(b.path))[0];
          if (!notebook) throw new Refusal(422, 'capability_unsupported', [{ field: 'name', reason: 'unsupported' }], { message: 'This bundle has no notebook yet. Create a notebook in the bundle folder, then add the job: its first task runs that notebook.' });
          content = notebookJobYaml(`The job definition for ${resourceName.replace(/\s+/g, ' ')}. Edit its tasks, then deploy the bundle.`, resourceKey(resourceName), resourceName, resourceKey(notebook.entry.name), `../${notebook.path}`);
        }
      }
      const rkey = resourceKey(resourceName), fileName = `${rkey}.${kind}.yml`, relative = `resources/${fileName}`, codeDir = `src/${rkey}/transformations`;
      if ((kind === 'job' ? l.config.jobs : l.config.pipelines).some(r => r.key === rkey)) throw conflict('name', `This bundle already has a ${kind} resource "${rkey}".`);
      if (l.items.some(item => item.path === relative)) throw conflict('name', `${relative} already exists in this bundle.`);
      if (code.length && l.items.some(item => item.path === `src/${rkey}`)) throw conflict('name', `src/${rkey} already exists in this bundle; the code of the pipeline goes there.`);
      // The new feature enters by including resources/*.yml; datacube.yml wins this include when no default covers the file.
      let bundleFile = l.file;
      if (!l.config.include.some(p => matchInclude(p, relative))) {
        const next = addInclude(l.file.content, 'resources/*.yml');
        if (next === null) throw conflict('include', `Add "${relative}" to "include" in ${l.file.name}, then try again.`);
        const saved = await files.save(s, i, l.file.ref.id, { content: next }, l.file.revision, ctx);
        if (saved instanceof Denied) throw deny(`You cannot change ${l.file.name}.`);
        bundleFile = saved;
      }
      // Missing folders (resources, src/<key>/transformations), created with the permissions of those who add.
      const made = new Map(l.items.filter(item => item.entry.kind === 'folder').map(item => [item.path, item.entry.ref.id]));
      const folderOf = async (path: string): Promise<string> => {
        if (!path) return folderId;
        const known = made.get(path);
        if (known) return known;
        const parent = await folderOf(path.split('/').slice(0, -1).join('/'));
        const created = await catalog.createFolder(s, i, { name: path.split('/').pop()!, parent: folderRef(s, i, parent) }, childKey(key!, 'folder', folderId, path), ctx);
        if (created instanceof Denied) throw deny('You cannot create items in this bundle.');
        made.set(path, created.ref.id);
        return created.ref.id;
      };
      const file = await files.create(s, i, { name: fileName, parentId: await folderOf('resources'), content }, childKey(key!, 'resource-file', folderId, rkey), ctx);
      if (file instanceof Denied) throw deny('You cannot create items in this bundle.');
      for (const f of code) {
        const saved = await files.create(s, i, { name: f.name, parentId: await folderOf(codeDir), content: f.content }, childKey(key!, 'code-file', folderId, rkey, f.name), ctx);
        if (saved instanceof Denied) throw deny('You cannot create items in this bundle.');
      }
      // Add existing: the feature starts to update the job or pipeline existing in the deployments of the chosen mode (the reference bind).
      const bound: string[] = [];
      if (existingId && 'update' in body && body.update !== 'none') {
        const mode = body.update, scope: Scope = mode === 'production' ? 'shared' : 'user';
        for (const t of l.config.targets.filter(t => t.mode === mode)) {
          if ((await rows(s, i, folderId, t.name, scope, kind)).has(rkey)) throw conflict(kind === 'job' ? 'jobId' : 'pipelineId', `The resource "${rkey}" is already deployed to ${t.name}.`);
          await saveRow(s, i, folderId, t.name, scope, rkey, existingId, NO_DEFINITION, existingRevision, [], kind);
          bound.push(t.name);
        }
      }
      const ids = kind === 'job' ? { jobId: bound.length ? existingId : null } : { jobId: null, pipelineId: bound.length ? existingId : null };
      const out = assertValid<BundleResourceAdded>('BundleResourceAdded', { resource: { key: rkey, kind, name: resourceName, action: bound.length ? 'update' : 'create', ...ids, file: relative, fileId: file.ref.id }, file, bundleFile, bound });
      await audit(s, i, operation, folderId, { key: rkey, kind, existing: existingId, bound }, ctx);
      await finishIdempotent(s, i.principal.subjectId, operation, key!, hash, out);
      return out;
    },

    /** The bundle that implanted the job (or bundle null): the job page shows the warning, freezes the editing or records in YAML. */
    async jobLink(s: TenantSession, i: ResolvedIdentity, jobId: string, ctx: Ctx): Promise<BundleJobLink> {
      if (!(await options.jobs().get(s, i, jobId, ctx)).ok) throw new Refusal(404, 'not_found');
      const row = await linkRow(s, i, jobId);
      return row ? linkOf(s, i, jobId, row, ctx) : assertValid<BundleJobLink>('BundleJobLink', { jobId, bundle: null });
    },

    /** Disconnect from source: job is no longer locked (EDITABLE) until the next deploy of bundle. Ask Can Manage. */
    async disconnect(s: TenantSession, i: ResolvedIdentity, jobId: string, key: string, expected: number, ctx: Ctx): Promise<BundleJobLink> {
      const operation = 'bundle.job.disconnect', hash = digest({ ws: ws(i), jobId, expected });
      const receipt = await beginIdempotent<BundleJobLink>(s, i.principal.subjectId, operation, key, hash);
      if (receipt.replay) return receipt.replay;
      const access = await options.jobs().access(s, i, jobId);
      if (!access.exists || !access.read) throw new Refusal(404, 'not_found');
      if (!access.manage) throw deny('You need Can Manage on this job to disconnect it from its bundle.');
      if (access.revision !== expected) throw new Refusal(409, 'revision_conflict', [], { message: 'This job changed somewhere else. Reload it and try again.' });
      const row = await linkRow(s, i, jobId);
      if (!row) throw new Refusal(409, 'revision_conflict', [], { message: 'This job is not deployed by a bundle.' });
      await s.query("UPDATE fundacao.bundle_deployments SET edit_mode='EDITABLE' WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3", [s.tenantId, ws(i), jobId]);
      const out = await linkOf(s, i, jobId, { ...row, edit_mode: 'EDITABLE' }, ctx);
      await audit(s, i, operation, row.folder_id, { jobId, target: row.target, resource: row.resource_key }, ctx);
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, out);
      return out;
    },

    /**
     * * Edit bundle resources: the job of the person who is deployed in development returns to the YAML of the resource. Only the keys (and tasks)
     * that have changed in relation to what the bundle defines are rewritten; the rest of the file stays as it is. Production never.
     */
    async writeJobYaml(s: TenantSession, i: ResolvedIdentity, jobId: string, key: string, expected: number, ctx: Ctx): Promise<BundleJobYaml> {
      const operation = 'bundle.job.yaml', jobs = options.jobs();
      const found = await jobs.get(s, i, jobId, ctx);
      if (!found.ok) throw new Refusal(404, 'not_found');
      const job = found.value, row = await linkRow(s, i, jobId);
      // YAML receives the job that the page saved: if it changed again in the middle, the page recharges before.
      if (job.revision !== expected) throw new Refusal(409, 'revision_conflict', [], { message: 'This job changed somewhere else. Reload it and try again.' });
      const hash = digest({ ws: ws(i), jobId, revision: job.revision });
      const receipt = await beginIdempotent<BundleJobYaml>(s, i.principal.subjectId, operation, key, hash);
      if (receipt.replay) return receipt.replay;
      const refuse = (message: string) => new Refusal(409, 'revision_conflict', [], { message });
      if (!row) throw refuse('This job is not deployed by a bundle.');
      if (row.scope === 'shared') throw refuse('Editing bundle resources is always turned off in production mode. Edit the YAML of the bundle and deploy it.');
      if (row.subject_id !== i.principal.subjectId) throw refuse('This development deployment belongs to another person; only they can write it back to the bundle.');
      if (row.edit_mode !== 'UI_LOCKED') throw refuse('This job was disconnected from its bundle; its changes are not written to the YAML.');
      const l = await load(s, i, row.folder_id, row.target, ctx, null);
      if (l.config.target.mode !== 'development') throw refuse('Editing bundle resources is always turned off in production mode. Edit the YAML of the bundle and deploy it.');
      const bj = l.config.jobs.find(j => j.key === row.resource_key);
      const fileId = bj ? l.sources.get(bj.file) : undefined, text = bj ? l.texts.get(bj.file) : undefined;
      if (!bj || !fileId || text === undefined) throw refuse(`The resource "${row.resource_key}" is no longer in this bundle.`);
      const runAs = l.config.runAs ? await resolvePrincipal(s, i, l.config.runAs, l.file.name) : null;
      const request = await jobRequest(s, i, l, bj, runAs?.id ?? null, ctx);
      // Run as comes from the whole bundle configuration.
      if ((job.runAs ?? job.ownerSubjectId) !== (request.runAs ?? job.ownerSubjectId)) throw problem(`resources.jobs.${bj.key}`, `Set the Run as for this job in ${l.file.name} under run_as.`, bj.file);
      const root = l.folder.path, dir = fileDir(root, bj.file);
      const path = (absolute: string) => absolute.startsWith(root + '/') ? relativePath(dir, absolute) : '/Workspace' + absolute;
      const scheduled = !!(request.schedule || request.trigger);
      const defined = { ...request, ref: job.ref, ownerSubjectId: job.ownerSubjectId, scheduleState: scheduled ? (pausedOf(l, bj) ? 'paused' : 'active') : 'none', nextRunAt: null, revision: 1, createdAt: job.createdAt } as unknown as Job;
      const own = (tags: BundleTag[]) => tags.filter(t => t.key !== 'dev' && !SYSTEM_TAG.test(t.key));
      let next: string | null;
      try {
        next = mergeJobYaml(text, bj.key, existingJobYaml(defined, bj.key, own(bj.tags), { path, bundleRunAs: true }), existingJobYaml(job, bj.key, own((await options.tags.get(s, i, jobId, ctx)).tags), { path, bundleRunAs: true }));
      } catch (e) { if (e instanceof Refusal) throw problem(`resources.jobs.${bj.key}`, e.extras?.message ?? 'this job cannot be written to the bundle.', bj.file); throw e; }
      if (next === null) throw problem(`resources.jobs.${bj.key}`, `the job "${bj.key}" is not written as a block mapping under resources.jobs, so its changes cannot be written back. Edit the YAML by hand.`, bj.file);
      // The new file needs to remain valid before it is saved.
      const sources = [...l.texts].map(([p, content]) => ({ path: p, content: p === bj.file ? next! : content }));
      bundleConfig(sources[0]!, sources.slice(1), { userName: l.user, target: row.target });
      let file = await files.get(s, i, fileId, ctx);
      if (file instanceof Denied) throw deny(`You cannot read ${bj.file}.`);
      const changed = next !== text;
      if (changed) {
        const saved = await files.save(s, i, fileId, { content: next }, file.revision, ctx);
        if (saved instanceof Denied) throw deny(`You cannot change ${bj.file}.`);
        file = saved;
      }
      const out = assertValid<BundleJobYaml>('BundleJobYaml', { link: await linkOf(s, i, jobId, row, ctx), file, changed });
      await audit(s, i, operation, row.folder_id, { jobId, resource: bj.key, file: bj.file, changed }, ctx);
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, out);
      return out;
    },

    /** Create › Bundle: the folder and the template files in a transaction (without deploy; the screen deploys then). */
    async create(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Ctx): Promise<BundleCreated> {
      if (!isValid('BundleCreateRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as BundleCreateRequest, template = (body.template ?? 'empty') as BundleTemplate, operation = 'bundle.create';
      const hash = digest({ ws: ws(i), body });
      const receipt = await beginIdempotent<BundleCreated>(s, i.principal.subjectId, operation, key, hash);
      if (receipt.replay) return receipt.replay;
      // Data Flows pipelines (and the default Python example pipeline): pipeline schema needs to exist before creating the folder.
      const chosen = templateOptions(template, body.options);
      if (chosen.etl) {
        const schema = chosen.etl.schema ?? shortName(await userName(s, i));
        if (!await catalog.schemaExists(s, ws(i), chosen.etl.catalog, schema)) throw new Refusal(422, 'capability_unsupported', [{ field: chosen.etl.schema ? 'options.schema' : 'options.personalSchema', reason: 'unsupported' }], { message: `The schema ${chosen.etl.catalog}.${schema} does not exist or is not shared with you. Create it in Catalog${chosen.etl.schema ? '' : ' (your personal schema is named after your user name)'}, then create the bundle.` });
      }
      const folder = await catalog.createFolder(s, i, { name: body.name, parent: folderRef(s, i, body.parentId) }, childKey(key, 'folder'), ctx);
      if (folder instanceof Denied) throw folder.refusal;
      const folders = new Map<string, string>([['', folder.ref.id]]);
      const parentOf = async (path: string): Promise<string> => {
        const dir = path.split('/').slice(0, -1).join('/');
        if (!folders.has(dir)) {
          const made = await catalog.createFolder(s, i, { name: dir.split('/').pop()!, parent: folderRef(s, i, await parentOf(dir)) }, childKey(key, 'folder', dir), ctx);
          if (made instanceof Denied) throw made.refusal;
          folders.set(dir, made.ref.id);
        }
        return folders.get(dir)!;
      };
      let bundleFile: WorkspaceFile | null = null;
      for (const item of templateItems(body.name, template, body.options)) {
        const parentId = await parentOf(item.path), name = item.path.split('/').pop()!;
        if (item.kind === 'file') {
          const made = await files.create(s, i, { name, parentId, content: item.content }, childKey(key, 'file', item.path), ctx);
          if (made instanceof Denied) throw made.refusal;
          if (item.path === BUNDLE_FILE) bundleFile = made;
        } else {
          const made = await options.notebooks().create(s, i, { name, parentId, language: item.language, cells: item.cells }, childKey(key, 'notebook', item.path), ctx);
          if (made instanceof Denied) throw made.refusal;
        }
      }
      const entry = await catalog.getWorkspaceEntry(s, i, folder.ref.id, ctx);
      if (entry instanceof Denied || !bundleFile) throw new Refusal(404, 'not_found');
      const out = assertValid<BundleCreated>('BundleCreated', { folder: entry, file: bundleFile });
      await audit(s, i, operation, folder.ref.id, { template }, ctx);
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, out);
      return out;
    },
  };
}
export type BundlesService = ReturnType<typeof createBundles>;
