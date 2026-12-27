// Git Folders (DAT-248, WSP-01; the reference product Git folders): the remote repository lives as a workspace folder. Notebooks, queries
// and commit text files have seen workspace items by each of the owner services (with the same permission checks);
// Commit & Push transforms the items back into repository files. What does not turn item (binary, large file, symbolic link,
// submodule) is only in the saved tree and returns intact in each commit.
// Saved state (fundacao.git_folders): branch, commit base and commit base tree. For each file that turned item is the summary of imported
// content (canonical digest): local change is "the item today has another summary", without rereading the repository.
// Pull and branch swap make the three-way junction per file: only remote changed = apply; only local changed = maintain; both = conflict (nothing is
// applied without the person's choice: Keep all current changes / Take all incoming changes). Reset makes everything look like the remote.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { GitBranchCreateRequest, GitCheckoutRequest, GitCommitRequest, GitFolder, GitFolderRequest, GitOperationResult, GitPullRequest, GitResetRequest, NotebookCell, NotebookDocument, SavedQuery, WorkspaceEntry } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { beginIdempotent, createFilesService, Denied, finishIdempotent, lockWorkspace, unwrap } from '@datacube/catalog';
import { decideAndAudit, currentPolicyVersion } from '@datacube/policy';
import { exportNotebook, parseWorkspaceImport } from '@datacube/notebooks';
import { normalizeRequest, queryDialect } from '@datacube/queries';
import type { ApiContext } from '../module.ts';
import type { SecurityRuntime } from '../auth.ts';
import { workspaceServices } from '../workspace-services.ts';
import { encodeCommit, encodeTree, FILE_MODE, objectId, parseSignature, signature, TREE_MODE, ZERO_SHA } from './objects.ts';
import type { TreeEntry } from './objects.ts';
import { buildPack } from './pack.ts';
import type { GitObject } from './pack.ts';
import { fetchSnapshot, GitRemoteError, limitsOf, listRefs, push, remoteUrl } from './transport.ts';
import { assertGitUrlAllowed } from './allowlist.ts';
import type { GitAuth, GitNetwork, RemoteRefs, Snapshot } from './transport.ts';
import type { GitCredentialsService } from './credentials.ts';

type Kind = 'notebook' | 'file' | 'query';
type Format = 'notebook-source' | 'notebook-source-databricks' | 'notebook-ipynb' | 'query' | 'file';
type Language = NotebookDocument['language'];
/** An input from the commit base tree. Folder: m = 40000. k/f/d only for what became workspace item. */
interface BaseEntry { p: string; m: string; s: string; k?: Kind; f?: Format; d?: string }
interface Row { folder_id: string; url: string; provider: GitFolder['provider']; branch: string; head_commit: string | null; head_message: string | null; head_author: string | null; head_at: Date | null; branch_published: boolean; base_tree: BaseEntry[]; created_by: string; revision: number }
type Plan =
  | { kind: 'notebook'; name: string; language: Language; cells: NotebookCell[]; format: Format; digest: string }
  | { kind: 'file'; name: string; content: string; format: 'file'; digest: string }
  | { kind: 'query'; name: string; query: QueryContent; format: 'query'; digest: string };
interface QueryContent { sql: string; parameters?: unknown; parameterDefaults?: unknown; parameterLabels?: unknown; visualizations?: unknown }
interface WorkItem { path: string; dir: string; kind: Kind; assetId: string; name: string; revision: number; digest: string; format: Format; notebook?: NotebookDocument; query?: SavedQuery; content?: string }
interface Work { items: Map<string, WorkItem>; dirs: Map<string, string> }
type Ctx = { requestId: string };

const NOTEBOOK_EXT: Record<Language, string> = { python: '.py', sql: '.sql', scala: '.scala', r: '.r' };
const QUERY_SUFFIX = '.dbquery.ipynb';
const MAX_TEXT = 1048576;
const conflictRefusal = (message: string) => new Refusal(409, 'revision_conflict', [], { message });

/** Canonical summary of the contents of each type (the same calculation for the repository file and for the workspace item). */
export const notebookDigest = (language: Language, cells: NotebookCell[]) => digest({ k: 'notebook', language, cells: cells.map(c => c.kind === 'code' ? { kind: 'code', language: c.language ?? language, source: c.source } : { kind: 'markdown', source: c.source }) });
export const fileDigest = (content: string) => digest({ k: 'file', content });
function queryNormal(tenantId: string, workspaceId: string, q: QueryContent) {
  const n = normalizeRequest({ queryId: 'git-query', sql: q.sql, dialect: queryDialect, ...(q.parameters ? { parameters: q.parameters } : {}), ...(q.parameterDefaults ? { parameterDefaults: q.parameterDefaults } : {}), ...(q.parameterLabels ? { parameterLabels: q.parameterLabels } : {}), ...(q.visualizations ? { visualizations: q.visualizations } : {}) }, tenantId, workspaceId);
  return { sql: n.sql, parameters: n.parameters, parameterDefaults: n.parameterDefaults, parameterLabels: n.parameterLabels, visualizations: n.visualizations };
}
const queryDigest = (n: ReturnType<typeof queryNormal>) => digest({ k: 'query', ...n });

const utf8 = (content: Buffer): string | null => { try { const text = new TextDecoder('utf-8', { fatal: true }).decode(content); return text.includes('\0') ? null : text; } catch { return null; } };

/** What a repository file turns into in workspace; null = is only in the repository. */
export function planOf(tenantId: string, workspaceId: string, path: string, mode: string, content: Buffer | null): Plan | null {
  if (!content || (mode !== '100644' && mode !== '100755') || content.length > MAX_TEXT) return null;
  const text = utf8(content);
  if (text === null) return null;
  const name = path.split('/').pop()!, lower = name.toLowerCase();
  const asFile = (): Plan => ({ kind: 'file', name, content: text, format: 'file', digest: fileDigest(text) });
  if (lower.endsWith(QUERY_SUFFIX) && name.length > QUERY_SUFFIX.length) {
    try {
      const doc = JSON.parse(text), cell = Array.isArray(doc?.cells) ? doc.cells.find((c: { cell_type?: string }) => c?.cell_type === 'code') : null;
      const source = cell ? (Array.isArray(cell.source) ? cell.source.join('') : cell.source) : '';
      const meta = doc?.metadata?.datacube ?? {};
      const query: QueryContent = { sql: typeof source === 'string' ? source : '', ...(meta.parameters ? { parameters: meta.parameters } : {}), ...(meta.parameterDefaults ? { parameterDefaults: meta.parameterDefaults } : {}), ...(meta.parameterLabels ? { parameterLabels: meta.parameterLabels } : {}), ...(meta.visualizations ? { visualizations: meta.visualizations } : {}) };
      return { kind: 'query', name: name.slice(0, -QUERY_SUFFIX.length), query, format: 'query', digest: queryDigest(queryNormal(tenantId, workspaceId, query)) };
    } catch { return asFile(); }
  }
  if (/\.(ipynb|py|sql|scala|r)$/i.test(name)) {
    try {
      const [item] = parseWorkspaceImport(name, content);
      if (item?.kind === 'notebook' && item.path.length <= 120 && item.path.length > 0) {
        const format: Format = lower.endsWith('.ipynb') ? 'notebook-ipynb' : /^\s*(?:#|--|\/\/) (?:Databricks|Datacube) notebook source/.test(text) ? 'notebook-source-databricks' : 'notebook-source';
        return { kind: 'notebook', name: item.path, language: item.language, cells: item.cells, format, digest: notebookDigest(item.language, item.cells) };
      }
    } catch { /* not notebook: turns file */ }
  }
  return asFile();
}

/** Item content as repository file. */
function serialize(item: WorkItem): Buffer {
  if (item.kind === 'file') return Buffer.from(item.content ?? '', 'utf8');
  if (item.kind === 'notebook') {
    const doc = item.notebook!;
    const text = (format: 'ipynb' | 'source') => { const c = exportNotebook(doc, format).content; return typeof c === 'string' ? c : c.toString('utf8'); };
    if (item.format === 'notebook-ipynb') return Buffer.from(text('ipynb'), 'utf8');
    const source = text('source');
    return Buffer.from(item.format === 'notebook-source-databricks' ? source.replace(/^(#|--|\/\/) (?:Databricks|Datacube) notebook source/, '$1 Datacube notebook source') : source, 'utf8');
  }
  const q = item.query!;
  return Buffer.from(JSON.stringify({ nbformat: 4, nbformat_minor: 5,
    metadata: { language_info: { name: 'sql' }, datacube: { kind: 'query', dialect: q.dialect, parameters: q.parameters, ...(q.parameterDefaults ? { parameterDefaults: q.parameterDefaults } : {}), ...(q.parameterLabels ? { parameterLabels: q.parameterLabels } : {}), ...(q.visualizations?.length ? { visualizations: q.visualizations } : {}) } },
    cells: [{ cell_type: 'code', id: 'query', metadata: { language: 'sql' }, source: q.sql, execution_count: null, outputs: [] }] }, null, 1) + '\n', 'utf8');
}

const dirOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const join = (dir: string, name: string) => dir ? `${dir}/${name}` : name;
const branchRef = (branch: string) => `refs/heads/${branch}`;
function checkBranch(name: string) {
  if (/(^[-/.])|[\s~^:?*[\\\u0000-\u001f\u007f]|\.\.|@\{|\/\/|\.lock$|[/.]$/.test(name) || name === '@') throw new Refusal(400, 'invalid_schema', [{ field: 'branch', reason: 'invalid' }]);
}

/** Translates provider failure to Problem; never loads credential, URL with secret or response body. */
export function gitRefusal(e: unknown, hadCredential: boolean): never {
  if (!(e instanceof GitRemoteError)) throw e;
  switch (e.failure) {
    case 'url': throw e.detail === 'host' ? new Refusal(403, 'forbidden', [{ field: 'url', reason: 'denied' }], { message: 'This installation does not allow connections to this Git provider host. Ask your administrator to enable it.' }) : new Refusal(400, 'invalid_schema', [{ field: 'url', reason: 'invalid' }], { message: 'Use the https URL of the repository, without user name, password, port or parameters.' });
    case 'auth': throw new Refusal(403, 'forbidden', [], { message: hadCredential ? 'The Git provider rejected your credential. Check the token in Settings › Linked accounts.' : 'The Git provider asked for a credential. Add one in Settings › Linked accounts.' });
    case 'not_found': throw new Refusal(404, 'not_found', [], { message: 'Repository or branch not found at the Git provider.' });
    case 'too_large': throw new Refusal(422, 'quota_exceeded', [], { message: 'The repository is over the limits of this installation (transfer size, number of files or folder depth).' });
    case 'rejected': throw conflictRefusal('The remote rejected the push because the branch has new commits. Pull, then commit and push again.');
    case 'unsafe_path': throw new Refusal(422, 'capability_unsupported', [], { message: 'The repository has a forbidden path (".git", "..", backslash or control character), so nothing was imported.' });
    case 'disabled': throw new Refusal(503, 'dependency_unavailable', [], { message: 'Git folders are disabled in this installation. Ask your administrator to enable Git access.' });
    default: throw new Refusal(503, 'dependency_unavailable', [], { message: 'The Git provider did not answer as expected. Try again.' });
  }
}

export interface GitFoldersOptions { network: GitNetwork | null; credentials: GitCredentialsService; now?: () => Date }
export type GitFoldersService = ReturnType<typeof createGitFolders>;

export function createGitFolders(context: ApiContext, security: SecurityRuntime, options: GitFoldersOptions) {
  const { catalog, notebooks, queries } = workspaceServices(context, security);
  const files = createFilesService(catalog);
  const now = options.now ?? (() => new Date());
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const folderRef = (s: TenantSession, i: ResolvedIdentity, id: string) => ({ tenantId: s.tenantId, workspaceId: ws(i), kind: 'folder', id, version: 'current' });
  const network = () => { if (!options.network) gitRefusal(new GitRemoteError('disabled'), false); return options.network!; };

  async function load(s: TenantSession, i: ResolvedIdentity, id: string, forUpdate = false): Promise<{ row: Row; entry: WorkspaceEntry }> {
    const entry = await catalog.getWorkspaceEntry(s, i, id, { requestId: 'git' });
    if (entry instanceof Denied || entry.kind !== 'folder') throw new Refusal(404, 'not_found');
    const row = (await s.query<Row>(`SELECT * FROM fundacao.git_folders WHERE tenant_id=$1 AND workspace_id=$2 AND folder_id=$3${forUpdate ? ' FOR UPDATE' : ''}`, [s.tenantId, ws(i), id])).rows[0];
    if (!row) throw new Refusal(404, 'not_found');
    return { row, entry };
  }
  async function canWrite(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx) {
    return (await decideAndAudit(s, i, { resource: folderRef(s, i, id), operation: 'write', purpose: i.principal.purpose }, ctx, security.policy)).decision.allow;
  }
  async function requireWrite(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx) { if (!(await canWrite(s, i, id, ctx))) throw new Refusal(403, 'forbidden'); }

  /** Live items from Git folder (notebook, file, query) as files. Item that the person does not read refuses the whole operation: never sees "delete". */
  async function walk(s: TenantSession, i: ResolvedIdentity, folderId: string, base: Map<string, BaseEntry>, ctx: Ctx, limit: number): Promise<Work> {
    const rows = (await s.query<{ asset_id: string; kind: string; parent_id: string; name: string; depth: number }>(`WITH RECURSIVE tree AS (
      SELECT asset_id,kind,parent_id,name,0 AS depth FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND deleted_at IS NULL
      UNION ALL SELECT a.asset_id,a.kind,a.parent_id,a.name,t.depth+1 FROM fundacao.assets a JOIN tree t ON a.parent_id=t.asset_id AND t.kind='folder'
        WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_at IS NULL AND t.depth<64)
      SELECT * FROM tree ORDER BY depth, name`, [s.tenantId, ws(i), folderId])).rows;
    if (rows.length > limit * 2) gitRefusal(new GitRemoteError('too_large'), false);
    const dirs = new Map<string, string>([['', folderId]]), dirPath = new Map<string, string>([[folderId, '']]), items = new Map<string, WorkItem>();
    const denied = () => new Refusal(403, 'forbidden', [], { message: 'This Git folder has items you cannot read, so the operation was refused to keep them in the repository.' });
    for (const r of rows) {
      const dir = dirPath.get(r.parent_id);
      if (dir === undefined) continue;
      if (r.kind === 'folder') { const p = join(dir, r.name); dirs.set(p, r.asset_id); dirPath.set(r.asset_id, p); continue; }
      let item: WorkItem;
      if (r.kind === 'notebook') {
        const doc = await notebooks.get(s, i, r.asset_id, null, ctx);
        if (doc instanceof Denied) throw denied();
        const ipynb = base.get(join(dir, `${r.name}.ipynb`));
        const path = ipynb?.k === 'notebook' ? join(dir, `${r.name}.ipynb`) : join(dir, r.name + NOTEBOOK_EXT[doc.language]);
        const known = base.get(path);
        item = { path, dir, kind: 'notebook', assetId: r.asset_id, name: r.name, revision: doc.revision, notebook: doc, digest: notebookDigest(doc.language, doc.cells), format: ipynb?.k === 'notebook' ? 'notebook-ipynb' : known?.k === 'notebook' && known.f ? known.f : 'notebook-source' };
      } else if (r.kind === 'file') {
        const file = await files.get(s, i, r.asset_id, ctx);
        if (file instanceof Denied) throw denied();
        item = { path: join(dir, r.name), dir, kind: 'file', assetId: r.asset_id, name: r.name, revision: file.revision, content: file.content, digest: fileDigest(file.content), format: 'file' };
      } else if (r.kind === 'query') {
        const q = await queries.get(s, i, r.asset_id, null, ctx);
        if (q instanceof Denied) throw denied();
        item = { path: join(dir, r.name + QUERY_SUFFIX), dir, kind: 'query', assetId: r.asset_id, name: r.name, revision: q.revision, query: q, digest: queryDigest(queryNormal(s.tenantId, ws(i), q as QueryContent)), format: 'query' };
      } else continue;
      if (items.has(item.path)) throw conflictRefusal(`Two items of this Git folder map to the same file (${item.path}). Rename one of them.`);
      items.set(item.path, item);
    }
    return { items, dirs };
  }

  function changesOf(base: Map<string, BaseEntry>, work: Work) {
    const changes: GitFolder['changes'] = [];
    for (const item of work.items.values()) {
      const known = base.get(item.path);
      if (!known?.k) changes.push({ path: item.path, change: known ? 'modified' : 'added', kind: item.kind, assetId: item.assetId });
      else if (known.d !== item.digest || known.k !== item.kind) changes.push({ path: item.path, change: 'modified', kind: item.kind, assetId: item.assetId });
    }
    for (const entry of base.values()) if (entry.k && !work.items.has(entry.p)) changes.push({ path: entry.p, change: 'deleted', kind: entry.k, assetId: null });
    return changes.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }

  async function view(s: TenantSession, i: ResolvedIdentity, row: Row, entry: WorkspaceEntry, ctx: Ctx, work?: Work): Promise<GitFolder> {
    const base = new Map(row.base_tree.map(e => [e.p, e]));
    const current = work ?? await walk(s, i, row.folder_id, base, ctx, limitsOf(options.network ?? { proxy: '', hosts: [] }).maxFiles);
    return assertValid<GitFolder>('GitFolder', {
      id: row.folder_id, name: entry.name, path: entry.path, url: row.url, provider: row.provider, branch: row.branch, branchPublished: row.branch_published,
      head: row.head_commit ? { sha: row.head_commit, message: row.head_message ?? '', author: row.head_author ?? '', authoredAt: row.head_at?.toISOString() ?? null } : null,
      changes: changesOf(base, current), repositoryOnly: row.base_tree.filter(e => e.m !== TREE_MODE && !e.k).map(e => e.p).slice(0, 5000),
      revision: row.revision, canWrite: await canWrite(s, i, row.folder_id, ctx), credential: await options.credentials.describeFor(s, i, row.provider),
    });
  }

  async function ensureDir(s: TenantSession, i: ResolvedIdentity, work: Work, dir: string, key: string, ctx: Ctx): Promise<string> {
    const known = work.dirs.get(dir);
    if (known) return known;
    const parent = await ensureDir(s, i, work, dirOf(dir), key, ctx);
    const created = unwrap(await catalog.createFolder(s, i, { name: dir.split('/').pop()!, parent: folderRef(s, i, parent) }, digest({ key, dir }), ctx));
    work.dirs.set(dir, created.ref.id);
    return created.ref.id;
  }
  async function create(s: TenantSession, i: ResolvedIdentity, work: Work, path: string, plan: Plan, key: string, ctx: Ctx) {
    const parentId = await ensureDir(s, i, work, dirOf(path), key, ctx), childKey = digest({ key, path });
    if (plan.kind === 'notebook') unwrap(await notebooks.create(s, i, { name: plan.name, parentId, language: plan.language, cells: plan.cells }, childKey, ctx));
    else if (plan.kind === 'file') unwrap(await files.create(s, i, { name: plan.name, parentId, content: plan.content }, childKey, ctx));
    else {
      const saved = unwrap(await queries.save(s, i, { queryId: randomUUID(), dialect: queryDialect, ...plan.query }, childKey, ctx));
      const asset = unwrap(await catalog.getAsset(s, i, saved.ref.id, ctx));
      unwrap(await catalog.changeWorkspaceEntry(s, i, saved.ref.id, { name: plan.name, parent: folderRef(s, i, parentId) }, asset.revision, ctx));
    }
  }
  async function update(s: TenantSession, i: ResolvedIdentity, item: WorkItem, plan: Plan, key: string, ctx: Ctx) {
    const childKey = digest({ key, path: item.path, update: true });
    if (plan.kind === 'notebook') unwrap(await notebooks.save(s, i, item.assetId, { cells: plan.cells, language: plan.language }, item.revision, childKey, ctx));
    else if (plan.kind === 'file') unwrap(await files.save(s, i, item.assetId, { content: plan.content }, item.revision, ctx));
    else unwrap(await queries.saveVersion(s, i, item.assetId, { queryId: item.assetId, dialect: queryDialect, datasets: item.query!.datasets, ...plan.query }, item.revision, childKey, ctx));
  }
  const trash = async (s: TenantSession, i: ResolvedIdentity, item: WorkItem, ctx: Ctx) => { unwrap(await catalog.trashEntry(s, i, item.assetId, undefined, ctx)); };

  /** Apply destination snapshot to items. mode merge: three-way junction; reset: all the same as destination. Returns the new base tree and conflicts. */
  async function sync(s: TenantSession, i: ResolvedIdentity, row: Row, work: Work, target: Snapshot | null, mode: 'merge' | 'reset', strategy: GitPullRequest['strategy'], ctx: Ctx) {
    const base = new Map(row.base_tree.map(e => [e.p, e])), remote = new Map<string, { mode: string; sha: string; plan: Plan | null }>();
    for (const [path, f] of target?.files ?? []) remote.set(path, { mode: f.mode, sha: f.sha, plan: planOf(s.tenantId, ws(i), path, f.mode, f.content) });
    const paths = new Set([...base.keys(), ...remote.keys(), ...work.items.keys()].filter(p => base.get(p)?.m !== TREE_MODE));
    const conflicts: GitOperationResult['conflicts'] = [], actions: Array<() => Promise<void>> = [];
    const key = `git-sync-${randomUUID()}`;
    for (const path of [...paths].sort()) {
      const b = base.get(path), r = remote.get(path), w = work.items.get(path);
      const remoteChanged = (b?.s ?? null) !== (r?.sha ?? null) || (b && r && b.m !== r.mode);
      const localChanged = w ? !b?.k || w.digest !== b.d || w.kind !== b.k : !!b?.k;
      const apply = () => actions.push(async () => {
        const plan = r?.plan ?? null;
        if (!plan) { if (w) await trash(s, i, w, ctx); return; }
        if (w && w.kind === plan.kind && (w.kind !== 'notebook' || w.path === path)) { if (w.digest !== plan.digest) await update(s, i, w, plan, key, ctx); return; }
        if (w) await trash(s, i, w, ctx);
        await create(s, i, work, path, plan, key, ctx);
      });
      if (mode === 'reset') { if (remoteChanged || localChanged) apply(); continue; }
      if (!remoteChanged) continue;
      if (!localChanged) { apply(); continue; }
      // Both sides have changed: equals both sides is not conflict.
      if (w && r && objectId('blob', serialize(w)) === r.sha) continue;
      if (!w && !r) continue;
      if (strategy === 'take_incoming') apply();
      else if (strategy !== 'keep_current') conflicts.push({ path, kind: r?.plan?.kind ?? w?.kind ?? b?.k ?? 'repository_file' });
    }
    if (conflicts.length) return { conflicts, baseTree: null };
    for (const action of actions) await action();
    const baseTree: BaseEntry[] = [];
    for (const [dir, sha] of target?.trees ?? []) if (dir) baseTree.push({ p: dir, m: TREE_MODE, s: sha });
    for (const [path, r] of remote) baseTree.push(r.plan ? { p: path, m: r.mode, s: r.sha, k: r.plan.kind, f: r.plan.format, d: r.plan.digest } : { p: path, m: r.mode, s: r.sha });
    return { conflicts, baseTree };
  }

  async function snapshotOf(net: GitNetwork, url: URL, auth: GitAuth | null, refs: RemoteRefs, sha: string | null) {
    return sha ? fetchSnapshot(net, url, auth, refs, sha) : null;
  }
  const headOf = (snap: Snapshot | null) => {
    if (!snap) return { sha: null, message: null, author: null, at: null };
    const author = parseSignature(snap.commit.author);
    return { sha: snap.commitSha, message: snap.commit.message.replace(/\s+$/, '').slice(0, 4000), author: author?.name.slice(0, 512) ?? null, at: author?.at ?? null };
  };
  async function save(s: TenantSession, i: ResolvedIdentity, row: Row, patch: { branch?: string; head?: ReturnType<typeof headOf>; published?: boolean; baseTree?: BaseEntry[] }): Promise<Row> {
    return (await s.query<Row>(`UPDATE fundacao.git_folders SET branch=$4, head_commit=$5, head_message=$6, head_author=$7, head_at=$8, branch_published=$9, base_tree=$10, revision=revision+1, updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND workspace_id=$2 AND folder_id=$3 RETURNING *`, [s.tenantId, ws(i), row.folder_id, patch.branch ?? row.branch,
      patch.head ? patch.head.sha : row.head_commit, patch.head ? patch.head.message : row.head_message, patch.head ? patch.head.author : row.head_author, patch.head ? patch.head.at : row.head_at,
      patch.published ?? row.branch_published, JSON.stringify(patch.baseTree ?? row.base_tree)])).rows[0]!;
  }
  const audit = async (s: TenantSession, i: ResolvedIdentity, operation: string, id: string, ctx: Ctx, payload: Record<string, unknown>) =>
    record(s, { principal: i.principal, operation, resource: { kind: 'folder', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), security.policy.versionKey), requestId: ctx.requestId, payload });

  /** Common body of operations on a Git folder: lock the line, check If-Match and writing, idempotent receipt, network and credentials. */
  async function operate(s: TenantSession, i: ResolvedIdentity, id: string, name: string, body: unknown, expected: number, key: string, ctx: Ctx,
    fn: (x: { row: Row; entry: WorkspaceEntry; net: GitNetwork; url: URL; auth: (GitAuth & { credentialId: string }) | null }) => Promise<{ row: Row; conflicts: GitOperationResult['conflicts']; commit?: string | null; work?: Work }>): Promise<GitOperationResult> {
    await lockWorkspace(s, ws(i));
    const { row, entry } = await load(s, i, id, true);
    const hash = digest({ ws: ws(i), id, name, body, expected }), operation = `git.folder.${name}`;
    const receipt = await beginIdempotent<GitOperationResult>(s, i.principal.subjectId, operation, key, hash);
    if (receipt.replay) return receipt.replay;
    if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
    await requireWrite(s, i, id, ctx);
    const net = network(), url = remoteUrl(row.url, net.hosts);
    await assertGitUrlAllowed(s, ws(i), url, name === 'commit' ? 'write' : 'read');
    const auth = await options.credentials.authFor(s, i, row.provider, ctx);
    let out;
    try { out = await fn({ row, entry, net, url, auth }); } catch (e) { gitRefusal(e, !!auth); }
    const result = assertValid<GitOperationResult>('GitOperationResult', { folder: await view(s, i, out.row, entry, ctx, out.conflicts.length ? out.work : undefined), conflicts: out.conflicts, commit: out.commit ?? null });
    if (!out.conflicts.length) await audit(s, i, operation, id, ctx, { branch: out.row.branch, commit: out.row.head_commit });
    await finishIdempotent(s, i.principal.subjectId, operation, key, hash, result);
    return result;
  }

  const limits = () => limitsOf(options.network ?? { proxy: '', hosts: [] });
  return {
    async create(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Ctx): Promise<GitFolder> {
      if (!isValid('GitFolderRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as GitFolderRequest;
      if (body.branch !== undefined) checkBranch(body.branch);
      const net = network();
      let url: URL;
      try { url = remoteUrl(body.url, net.hosts); } catch (e) { gitRefusal(e, false); }
      await assertGitUrlAllowed(s, ws(i), url, 'read');
      await lockWorkspace(s, ws(i));
      const hash = digest({ ws: ws(i), body }), operation = 'git.folder.create';
      const receipt = await beginIdempotent<GitFolder>(s, i.principal.subjectId, operation, key, hash);
      if (receipt.replay) { const { row, entry } = await load(s, i, receipt.replay.id); return view(s, i, row, entry, ctx); }
      const parent = await catalog.getWorkspaceEntry(s, i, body.parentId, ctx);
      if (parent instanceof Denied || parent.kind !== 'folder') throw new Refusal(404, 'not_found');
      // Git folder inside Git folder does not exist in reference: no ancestor can be Git folder.
      const nested = await s.query(`WITH RECURSIVE up AS (SELECT asset_id,parent_id,0 AS depth FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3
        UNION ALL SELECT a.asset_id,a.parent_id,u.depth+1 FROM fundacao.assets a JOIN up u ON a.asset_id=u.parent_id WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND u.depth<128)
        SELECT 1 FROM up JOIN fundacao.git_folders g ON g.tenant_id=$1 AND g.workspace_id=$2 AND g.folder_id=up.asset_id LIMIT 1`, [s.tenantId, ws(i), body.parentId]);
      if (nested.rowCount) throw conflictRefusal('A Git folder cannot be created inside another Git folder.');
      const auth = await options.credentials.authFor(s, i, body.provider, ctx);
      let refs: RemoteRefs, snap: Snapshot | null, branch: string;
      try {
        refs = await listRefs(net, url, auth);
        branch = body.branch ?? (refs.head?.startsWith('refs/heads/') ? refs.head.slice(11) : null) ?? [...refs.refs.keys()].find(r => r.startsWith('refs/heads/'))?.slice(11) ?? 'main';
        const sha = refs.refs.get(branchRef(branch)) ?? null;
        if (!sha && body.branch !== undefined && refs.refs.size) throw new GitRemoteError('not_found');
        snap = await snapshotOf(net, url, auth, refs, sha);
      } catch (e) { gitRefusal(e, !!auth); }
      const folder = unwrap(await catalog.createFolder(s, i, { name: body.name, parent: folderRef(s, i, body.parentId) }, digest({ key, folder: true }), ctx));
      const work: Work = { items: new Map(), dirs: new Map([['', folder.ref.id]]) };
      const row: Row = { folder_id: folder.ref.id, url: url.href, provider: body.provider, branch, head_commit: null, head_message: null, head_author: null, head_at: null, branch_published: !!snap, base_tree: [], created_by: i.principal.subjectId, revision: 1 };
      await s.query('INSERT INTO fundacao.git_folders (tenant_id,workspace_id,folder_id,url,provider,branch,branch_published,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [s.tenantId, ws(i), row.folder_id, row.url, row.provider, row.branch, row.branch_published, row.created_by]);
      const synced = await sync(s, i, row, work, snap, 'reset', undefined, ctx);
      const saved = await save(s, i, row, { head: headOf(snap), baseTree: synced.baseTree! });
      await audit(s, i, operation, saved.folder_id, ctx, { provider: body.provider, host: url.hostname, branch, commit: saved.head_commit, files: snap?.files.size ?? 0 });
      const result = await view(s, i, saved, unwrap(await catalog.getWorkspaceEntry(s, i, saved.folder_id, ctx)), ctx);
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, result);
      return result;
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<GitFolder> {
      const { row, entry } = await load(s, i, id);
      return view(s, i, row, entry, ctx);
    },
    /** The Git folder containing the item (or the item itself, if it is the Git folder). Empty list when there is no or the person does not read. */
    async containing(s: TenantSession, i: ResolvedIdentity, assetId: string, ctx: Ctx): Promise<{ items: GitFolder[] }> {
      const found = (await s.query<{ folder_id: string }>(`WITH RECURSIVE up AS (SELECT asset_id,parent_id,0 AS depth FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND deleted_at IS NULL
        UNION ALL SELECT a.asset_id,a.parent_id,u.depth+1 FROM fundacao.assets a JOIN up u ON a.asset_id=u.parent_id WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND u.depth<128)
        SELECT g.folder_id FROM up JOIN fundacao.git_folders g ON g.tenant_id=$1 AND g.workspace_id=$2 AND g.folder_id=up.asset_id ORDER BY up.depth LIMIT 1`, [s.tenantId, ws(i), assetId])).rows[0];
      if (!found || await catalog.getWorkspaceEntry(s, i, assetId, ctx) instanceof Denied) return { items: [] };
      try { return { items: [await this.get(s, i, found.folder_id, ctx)] }; } catch (e) { if (e instanceof Refusal && (e.status === 404 || e.status === 403)) return { items: [] }; throw e; }
    },
    async branches(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx) {
      const { row } = await load(s, i, id);
      const net = network(), url = remoteUrl(row.url, net.hosts);
      await assertGitUrlAllowed(s, ws(i), url, 'read');
      const auth = await options.credentials.authFor(s, i, row.provider, ctx);
      let refs: RemoteRefs;
      try { refs = await listRefs(net, url, auth); } catch (e) { gitRefusal(e, !!auth); }
      const names = [...refs.refs.keys()].filter(r => r.startsWith('refs/heads/')).map(r => r.slice(11));
      if (!row.branch_published && !names.includes(row.branch)) names.push(row.branch);
      return { branches: names.sort().slice(0, 1000), current: row.branch, defaultBranch: refs.head?.startsWith('refs/heads/') ? refs.head.slice(11) : null };
    },
    async pull(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, expected: number, key: string, ctx: Ctx) {
      if (!isValid('GitPullRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as GitPullRequest;
      return operate(s, i, id, 'pull', body, expected, key, ctx, async ({ row, net, url, auth }) => {
        const refs = await listRefs(net, url, auth), sha = refs.refs.get(branchRef(row.branch)) ?? null;
        if (!sha) { if (row.branch_published) throw new GitRemoteError('not_found'); return { row, conflicts: [] }; }
        if (sha === row.head_commit) return { row, conflicts: [] };
        const snap = await fetchSnapshot(net, url, auth, refs, sha), work = await walk(s, i, id, new Map(row.base_tree.map(e => [e.p, e])), ctx, limits().maxFiles);
        const synced = await sync(s, i, row, work, snap, 'merge', body.strategy, ctx);
        if (!synced.baseTree) return { row, conflicts: synced.conflicts, work };
        return { row: await save(s, i, row, { head: headOf(snap), baseTree: synced.baseTree, published: true }), conflicts: [] };
      });
    },
    async checkout(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, expected: number, key: string, ctx: Ctx) {
      if (!isValid('GitCheckoutRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as GitCheckoutRequest;
      checkBranch(body.branch);
      return operate(s, i, id, 'checkout', body, expected, key, ctx, async ({ row, net, url, auth }) => {
        if (body.branch === row.branch) return { row, conflicts: [] };
        const refs = await listRefs(net, url, auth), sha = refs.refs.get(branchRef(body.branch));
        if (!sha) throw new GitRemoteError('not_found');
        const snap = await fetchSnapshot(net, url, auth, refs, sha), work = await walk(s, i, id, new Map(row.base_tree.map(e => [e.p, e])), ctx, limits().maxFiles);
        const synced = await sync(s, i, row, work, snap, 'merge', undefined, ctx);
        if (!synced.baseTree) return { row, conflicts: synced.conflicts, work };
        return { row: await save(s, i, row, { branch: body.branch, head: headOf(snap), baseTree: synced.baseTree, published: true }), conflicts: [] };
      });
    },
    async createBranch(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, expected: number, key: string, ctx: Ctx) {
      if (!isValid('GitBranchCreateRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as GitBranchCreateRequest;
      checkBranch(body.name); checkBranch(body.base);
      return operate(s, i, id, 'branch', body, expected, key, ctx, async ({ row, net, url, auth }) => {
        const refs = await listRefs(net, url, auth);
        if (refs.refs.has(branchRef(body.name))) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }], { message: 'A branch with this name already exists in the remote repository.' });
        if (body.base === row.branch) return { row: await save(s, i, row, { branch: body.name, published: false }), conflicts: [] };
        const sha = refs.refs.get(branchRef(body.base));
        if (!sha) throw new GitRemoteError('not_found');
        const snap = await fetchSnapshot(net, url, auth, refs, sha), work = await walk(s, i, id, new Map(row.base_tree.map(e => [e.p, e])), ctx, limits().maxFiles);
        const synced = await sync(s, i, row, work, snap, 'merge', undefined, ctx);
        if (!synced.baseTree) return { row, conflicts: synced.conflicts, work };
        return { row: await save(s, i, row, { branch: body.name, head: headOf(snap), baseTree: synced.baseTree, published: false }), conflicts: [] };
      });
    },
    async reset(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, expected: number, key: string, ctx: Ctx) {
      if (!isValid('GitResetRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as GitResetRequest;
      checkBranch(body.branch);
      return operate(s, i, id, 'reset', body, expected, key, ctx, async ({ row, net, url, auth }) => {
        const refs = await listRefs(net, url, auth);
        // Branch created here and not yet sent back to the commit from where he was born.
        const sha = refs.refs.get(branchRef(body.branch)) ?? (body.branch === row.branch && !row.branch_published ? row.head_commit : undefined);
        if (sha === undefined) throw new GitRemoteError('not_found');
        const snap = await snapshotOf(net, url, auth, refs, sha), work = await walk(s, i, id, new Map(row.base_tree.map(e => [e.p, e])), ctx, limits().maxFiles);
        const synced = await sync(s, i, row, work, snap, 'reset', undefined, ctx);
        return { row: await save(s, i, row, { branch: body.branch, head: headOf(snap), baseTree: synced.baseTree!, published: refs.refs.has(branchRef(body.branch)) }), conflicts: [] };
      });
    },
    async commit(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, expected: number, key: string, ctx: Ctx) {
      if (!isValid('GitCommitRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as GitCommitRequest;
      if (!body.message.trim()) throw new Refusal(400, 'invalid_schema', [{ field: 'message', reason: 'required' }]);
      return operate(s, i, id, 'commit', body, expected, key, ctx, async ({ row, net, url, auth }) => {
        if (!auth) throw new Refusal(403, 'forbidden', [], { message: 'Commit & Push needs a Git credential. Add one in Settings › Linked accounts.' });
        const base = new Map(row.base_tree.map(e => [e.p, e])), work = await walk(s, i, id, base, ctx, limits().maxFiles), changes = changesOf(base, work);
        if (!changes.length) throw new Refusal(409, 'invalid_transition', [], { message: 'There are no changes to commit.' });
        const refs = await listRefs(net, url, auth), remote = refs.refs.get(branchRef(row.branch)) ?? null;
        if (row.branch_published ? remote !== row.head_commit : remote !== null) throw new GitRemoteError('rejected');
        // New tree: the whole base, with the serialized changed items again and deleted them out.
        const files = new Map<string, BaseEntry>(), blobs: GitObject[] = [];
        for (const e of row.base_tree) if (e.m !== TREE_MODE) files.set(e.p, e);
        for (const change of changes) {
          if (change.change === 'deleted') { files.delete(change.path); continue; }
          const item = work.items.get(change.path)!, body = serialize(item), sha = objectId('blob', body);
          blobs.push({ type: 'blob', body });
          files.set(item.path, { p: item.path, m: base.get(item.path)?.m ?? FILE_MODE, s: sha, k: item.kind, f: item.format, d: item.digest });
        }
        const oldTrees = new Set(row.base_tree.filter(e => e.m === TREE_MODE).map(e => e.s)), trees: GitObject[] = [], treeEntries: BaseEntry[] = [];
        const children = new Map<string, TreeEntry[]>([['', []]]);
        const ensure = (dir: string): void => { if (children.has(dir)) return; children.set(dir, []); ensure(dirOf(dir)); children.get(dirOf(dir))!.push({ mode: TREE_MODE, name: dir.split('/').pop()!, sha: '' }); };
        for (const e of files.values()) { ensure(dirOf(e.p)); children.get(dirOf(e.p))!.push({ mode: e.m, name: e.p.split('/').pop()!, sha: e.s }); }
        const build = (dir: string): string => {
          const entries = children.get(dir)!.map(e => e.mode === TREE_MODE ? { ...e, sha: build(join(dir, e.name)) } : e);
          const encoded = encodeTree(entries), sha = objectId('tree', encoded);
          if (!oldTrees.has(sha)) trees.push({ type: 'tree', body: encoded });
          if (dir) treeEntries.push({ p: dir, m: TREE_MODE, s: sha });
          return sha;
        };
        const root = build('');
        if (root === objectId('tree', Buffer.alloc(0)) && !trees.length) trees.push({ type: 'tree', body: Buffer.alloc(0) });
        const when = now(), email = auth.username.includes('@') ? auth.username : '';
        const message = body.description?.trim() ? `${body.message.trim()}\n\n${body.description.trim()}` : body.message.trim();
        const commit = encodeCommit({ tree: root, parents: row.head_commit ? [row.head_commit] : [], author: signature(auth.username, email, when), committer: signature(auth.username, email, when), message });
        const commitSha = objectId('commit', commit);
        await push(net, url, auth, branchRef(row.branch), row.branch_published ? row.head_commit ?? ZERO_SHA : ZERO_SHA, commitSha, buildPack([...blobs, ...trees, { type: 'commit', body: commit }]));
        const saved = await save(s, i, row, { head: { sha: commitSha, message: message.slice(0, 4000), author: auth.username.slice(0, 512), at: new Date(Math.floor(when.getTime() / 1000) * 1000) }, published: true, baseTree: [...treeEntries, ...files.values()] });
        return { row: saved, conflicts: [], commit: commitSha };
      });
    },
  };
}
