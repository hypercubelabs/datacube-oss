// Coded notebook task in Git (DAT-248, JOB-07; "Git provider" of job tasks in reference).
// At the beginning of the execution: set the Git settings reference commit (branch, tag or commit), once per execution; search this commit with
// the Git credentials of the person running (Settings › Linked accounts; no credentials, only public repository); Find the notebook on the way
// from the task, from the repository root (without extension, as in reference, or with it); and keep the code in an ephemeral notebook of the
// hidden folder "Job checksouts" of who performs (outside the tree and search). The execution runs the version of this notebook with the commit code.
// Same Git client as Git folders: https only through the output gateway, operator hosts, no hooks, with the same limits.
import { record } from '@datacube/audit';
import { ensureJobCheckoutFolder, lockWorkspace, unwrap, Denied } from '@datacube/catalog';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { JobGitSource, NotebookDocument, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { JobGitCheckout } from '@datacube/jobs';
import type { NotebooksService } from '@datacube/notebooks';
import { currentPolicyVersion } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { CatalogService } from '@datacube/catalog';
import { gitRefusal, notebookDigest, planOf } from './folders.ts';
import { fetchSnapshot, GitRemoteError, listRefs, remoteUrl } from './transport.ts';
import { assertGitUrlAllowed } from './allowlist.ts';
import type { GitNetwork, RemoteRefs, Snapshot } from './transport.ts';
import type { GitCredentialsService } from './credentials.ts';

type Ctx = { requestId: string };
const NOTEBOOK_FILES = ['', '.py', '.sql', '.scala', '.r', '.ipynb'];
const SHA = /^[0-9a-f]{40}$/;

/** Git settings reference commit. Short hash only solves when it is the tip of a branch or tag (the search is shallow). */
export function commitOf(refs: RemoteRefs, reference: JobGitSource['reference']): string {
  if (reference.kind === 'branch') { const sha = refs.refs.get(`refs/heads/${reference.value}`); if (!sha) throw new GitRemoteError('not_found'); return sha; }
  if (reference.kind === 'tag') { const sha = refs.refs.get(`refs/tags/${reference.value}`); if (!sha) throw new GitRemoteError('not_found'); return sha; }
  const value = reference.value.toLowerCase();
  if (SHA.test(value)) return value;
  const tips = [...new Set([...refs.refs.values()].filter(sha => sha.startsWith(value)))];
  if (tips.length === 1) return tips[0]!;
  throw new Refusal(422, 'capability_unsupported', [{ field: 'gitSource.reference', reason: 'unsupported' }], { message: 'Use the full 40-character commit hash in the Git settings: a short hash only works when it is the tip of a branch or tag.' });
}

/** The notebook file in commit: the task path from the repository root, without extension or with it. */
export function notebookFile(snap: Snapshot, path: string): { path: string; mode: string; content: Buffer | null } {
  const relative = path.replace(/^\/+/, '');
  const segments = relative.split('/');
  if (!relative || segments.some(p => !p || p === '.' || p === '..')) throw new Refusal(400, 'invalid_schema', [{ field: 'tasks.notebook.path', reason: 'invalid' }]);
  const found = NOTEBOOK_FILES.map(ext => relative + ext).filter(p => snap.files.has(p));
  if (!found.length) throw new Refusal(404, 'not_found', [{ field: 'tasks.notebook.path', reason: 'invalid' }], { message: `No notebook at "${relative}" in the repository at commit ${snap.commitSha.slice(0, 7)}.` });
  if (found.length > 1 && !found.includes(relative)) throw new Refusal(422, 'capability_unsupported', [{ field: 'tasks.notebook.path', reason: 'unsupported' }], { message: `More than one notebook matches "${relative}" in the repository (${found.join(', ')}). Use the path with the file extension.` });
  const chosen = found.includes(relative) ? relative : found[0]!;
  return { path: chosen, ...snap.files.get(chosen)! };
}

export function createJobGitCheckout(options: { network: GitNetwork | null; credentials: GitCredentialsService; catalog: CatalogService; notebooks: NotebooksService; policy: DecideOptions }): JobGitCheckout {
  const { network, credentials, catalog, notebooks } = options;
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const childOf = async (s: TenantSession, i: ResolvedIdentity, parent: string, name: string, kind: 'folder' | 'notebook') =>
    (await s.query<{ asset_id: string }>('SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name=$4 AND kind=$5 AND deleted_at IS NULL', [s.tenantId, ws(i), parent, name, kind])).rows[0]?.asset_id ?? null;
  return {
    async notebook(s, i, input, c) {
      if (!network) gitRefusal(new GitRemoteError('disabled'), false);
      let url: URL;
      try { url = remoteUrl(input.source.url, network.hosts); } catch (e) { gitRefusal(e, false); }
      await assertGitUrlAllowed(s, ws(i), url, 'read');
      const auth = await credentials.authFor(s, i, input.source.provider, c);
      let snap: Snapshot;
      try {
        const refs = await listRefs(network, url, auth);
        snap = await fetchSnapshot(network, url, auth, refs, input.commit ?? commitOf(refs, input.source.reference));
      } catch (e) { gitRefusal(e, !!auth); }
      const file = notebookFile(snap, input.path);
      const plan = planOf(s.tenantId, ws(i), file.path, file.mode, file.content);
      if (plan?.kind !== 'notebook') throw new Refusal(422, 'capability_unsupported', [{ field: 'tasks.notebook.path', reason: 'unsupported' }], { message: `"${file.path}" in the repository is not a notebook. A source file needs "Datacube notebook source" on its first line; .ipynb files are notebooks.` });
      // Same lock of the owners (catalogue and notebooks): two plays of the same job do not create the same folder or record the same version together.
      await lockWorkspace(s, ws(i));
      const actor = { principal: i.principal, requestId: c.requestId };
      const key = (what: string) => `job-git-${what}-${digest({ run: input.runId, task: input.taskId }).slice(7, 47)}`;
      const root = await ensureJobCheckoutFolder(s, ws(i), i.principal, actor);
      const folder = await childOf(s, i, root, input.jobId, 'folder')
        ?? unwrap(await catalog.createFolder(s, i, { name: input.jobId, parent: { tenantId: s.tenantId, workspaceId: ws(i), kind: 'folder', id: root, version: 'current' } }, key('folder'), c)).ref.id;
      const existing = await childOf(s, i, folder, input.taskId, 'notebook');
      let doc: NotebookDocument;
      if (existing) {
        const current = await notebooks.get(s, i, existing, null, c);
        if (current instanceof Denied) throw current.refusal;
        doc = current.language === plan.language && notebookDigest(current.language, current.cells) === plan.digest ? current
          : unwrap(await notebooks.save(s, i, existing, { language: plan.language, cells: plan.cells }, current.revision, key('save'), c));
      } else doc = unwrap(await notebooks.create(s, i, { name: input.taskId, parentId: folder, language: plan.language, cells: plan.cells }, key('create'), c));
      await record(s, { principal: i.principal, operation: 'git.job.fetch', resource: { kind: 'job', id: input.jobId }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), options.policy.versionKey), requestId: c.requestId,
        payload: { runId: input.runId, taskId: input.taskId, commit: snap.commitSha, path: file.path, notebook: doc.version.ref.id, version: doc.version.ref.version, credential: auth ? auth.credentialId : null } });
      const ref: ResourceRef = doc.version.ref;
      return { ref, commit: snap.commitSha };
    },
  };
}
