// DAT-248 (WSP-01, WSP-07, SQL-09): Git folders, as in reference) and Git credentials per person (Settings › Linked accounts).
// Owner: foundation (workspace tree). The token of the credentials only enters the recording request and goes to the safe; no answer returns it.
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

export const gitProviders = ['gitHub', 'gitHubEnterprise', 'bitbucketCloud', 'bitbucketServer', 'azureDevOpsServices', 'gitLab', 'gitLabEnterpriseEdition', 'awsCodeCommit'];
const provider = en(...gitProviders);
const sha = { type: 'string', pattern: '^[0-9a-f]{40}$' };
const url = { type: 'string', pattern: '^https://[^\\s/@:]+/[^\\s@?#]+$', maxLength: 2048 };
const branch = { type: 'string', minLength: 1, maxLength: 255, pattern: '^[^\\s~^:?*\\[\\\\]+$' };
const token = { type: 'string', minLength: 1, maxLength: 4096, pattern: '^[\\x21-\\x7e]+$', writeOnly: true };
const path = str(4096);
const bundleKey = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,100}$' };
const bundleName = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' };
export const bundleTemplates = ['empty', 'default-python', 'default-sql', 'lakeflow-pipelines'];
const sqlName = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,62}$' };
const bundleUpdate = en('production', 'development', 'none');
const credential = { id, provider, username: str(256), isDefault: bool, createdAt: time, updatedAt: time, revision: int(1) };
export const schemas = {
  GitCredentialRequest: obj({ provider, username: str(256), token, isDefault: bool }, ['isDefault']),
  GitCredentialUpdateRequest: { ...obj({ username: str(256), token, isDefault: bool }, ['username', 'token', 'isDefault']), minProperties: 1 },
  GitCredential: obj(credential),
  GitCredentialPage: obj({ items: arr(ref('GitCredential'), 0, 10) }),
  GitFolderRequest: obj({ url, provider, parentId: id, name: str(256), branch }, ['branch']),
  GitCommitInfo: obj({ sha, message: { type: 'string', maxLength: 4000 }, author: { type: 'string', maxLength: 512 }, authoredAt: nullable(time) }),
  GitChange: obj({ path, change: en('added', 'modified', 'deleted'), kind: en('notebook', 'file', 'query'), assetId: nullable(id) }),
  GitConflict: obj({ path, kind: en('notebook', 'file', 'query', 'repository_file') }),
  GitFolder: obj({
    id, name: str(256), path: str(32768), url, provider, branch, branchPublished: bool, head: nullable(ref('GitCommitInfo')),
    changes: arr(ref('GitChange'), 0, 5000), repositoryOnly: arr(path, 0, 5000), revision: int(1), canWrite: bool,
    credential: nullable(obj({ id, provider, username: str(256) })),
  }),
  GitFolderPage: obj({ items: arr(ref('GitFolder'), 0, 200) }),
  GitBranchPage: obj({ branches: arr(branch, 0, 1000), current: branch, defaultBranch: nullable(branch) }),
  GitPullRequest: obj({ strategy: en('keep_current', 'take_incoming') }, ['strategy']),
  GitCheckoutRequest: obj({ branch }),
  GitBranchCreateRequest: obj({ name: branch, base: branch }),
  GitCommitRequest: obj({ message: str(1000), description: { type: 'string', maxLength: 10000 } }, ['description']),
  GitResetRequest: obj({ branch }),
  GitOperationResult: obj({ folder: ref('GitFolder'), conflicts: arr(ref('GitConflict'), 0, 5000), commit: nullable(sha) }),
  // WSP-02 (the reference product Asset Bundles): workspace folder with datacube.yml. Deploy (or only Validate) creates or updates the jobs of the target.
  // R3C: Create › Bundle with the models Empty project, Default Python and Default SQL (POST /v1/bundles, all in a transaction).
  // Round 4: Next step of the models (template options of reference). Data Flows pipelines: catalog, personal schema (or schema) and language;
  // Default Python: Example notebook and example pipeline (this one with catalog and schema). Each template accepts only its options.
  BundleTemplateOptions: obj({ notebook: bool, pipeline: bool, catalog: sqlName, personalSchema: bool, schema: sqlName, language: en('sql', 'python') }, ['notebook', 'pipeline', 'catalog', 'personalSchema', 'schema', 'language']),
  BundleCreateRequest: obj({ parentId: id, name: bundleName, template: en(...bundleTemplates), options: ref('BundleTemplateOptions') }, ['template', 'options']),
  BundleCreated: obj({ folder: ref('WorkspaceEntry'), file: ref('WorkspaceFile') }),
  BundleDeployRequest: obj({ target: bundleKey, validateOnly: bool }, ['target', 'validateOnly']),
  // R3C: delete = resource that exited YAML (Deploy deletes job) or that Destroy deleted. file/fileId: YAML that defines resource.
  // Round 4: Kind pipeline = resources.pipelines (a ETL pipeline of Datacube); pipelineId is the implanted pipeline (jobId gets null).
  BundleResource: obj({ key: bundleKey, kind: en('job', 'pipeline', 'dashboard'), name: str(4096), action: en('create', 'update', 'unchanged', 'delete'), jobId: nullable(id), pipelineId: nullable(id), dashboardId: nullable(id), file: nullable(str(4096)), fileId: nullable(id) }, ['file', 'fileId', 'pipelineId', 'dashboardId']),
  // R3C: shared = target in production mode (one deployment for all); runAs = who jobs execute (run_as of YAML) or null (who implements).
  BundleDeployment: obj({ folderId: id, name: bundleName, target: bundleKey, mode: en('development', 'production'), targets: arr(bundleKey, 1, 20),
    validateOnly: bool, fileRevision: int(1), resources: arr(ref('BundleResource'), 0, 100), deployedAt: nullable(time),
    operation: en('validate', 'deploy', 'destroy'), shared: bool, runAs: nullable(obj({ kind: en('human', 'service'), id, name: str(256) })) }, ['operation', 'shared', 'runAs']),
  // R3C: Target bundle destroy: erases the implanted jobs (from the person in development, those shared in production) and the bond.
  BundleDestroyRequest: obj({ target: bundleKey }),
  // R3C: Bundle resources › Add: New job definition (name) or Add existing job (job), and in which deployments the existing job is updated.
  // Round 4: New ETL pipeline (name, catalog, personal schema or schema, code language) and Add existing pipeline (pipeline ETL and update).
  BundleResourceRequest: { oneOf: [
    obj({ kind: { const: 'job' }, name: str(4096) }),
    obj({ kind: { const: 'job' }, jobId: id, update: bundleUpdate }),
    obj({ kind: { const: 'pipeline' }, name: str(200), catalog: sqlName, personalSchema: bool, schema: sqlName, language: en('sql', 'python') }, ['schema']),
    obj({ kind: { const: 'pipeline' }, pipelineId: id, update: bundleUpdate }),
  ] },
  BundleResourceAdded: obj({ resource: ref('BundleResource'), file: ref('WorkspaceFile'), bundleFile: ref('WorkspaceFile'), bound: arr(bundleKey, 0, 20) }),
  // Round 4: Job implanted by a bundle (job page). editMode as the reference jobs: UI_LOCKED (screen does not edit; every deploy
  // returns to it) or EDITABLE (Disconnect from source). writesYaml: the person's own development implementation, whose edition returns to YAML.
  // name/file/fileId is null when the person asking does not read the folder or the YAML of the bundle.
  BundleJobLink: obj({ jobId: id, bundle: nullable(obj({ folderId: id, name: nullable(str(256)), target: bundleKey, mode: en('development', 'production'), resourceKey: bundleKey,
    file: nullable(str(4096)), fileId: nullable(id), editMode: en('UI_LOCKED', 'EDITABLE'), writesYaml: bool, deployedAt: time })) }),
  // Round 4: the YAML of the feature after receiving what changed in the job (changed false: YAML already said the same).
  BundleJobYaml: obj({ link: ref('BundleJobLink'), file: ref('WorkspaceFile'), changed: bool }),
};
const folder = { id: 'f7d9c1de-3c0a-4c1f-9d55-0c2a4b6e8f10', name: 'analytics', path: '/Repos/ana@example.invalid/analytics', url: 'https://github.com/example/analytics.git', provider: 'gitHub', branch: 'main', branchPublished: true,
  head: { sha: 'a'.repeat(40), message: 'Initial commit', author: 'Ana', authoredAt: '2026-11-02T12:00:00Z' }, changes: [{ path: 'etl.py', change: 'modified', kind: 'notebook', assetId: 'nb-1' }], repositoryOnly: ['logo.png'], revision: 3, canWrite: true,
  credential: { id: 'cred-1', provider: 'gitHub', username: 'ana@example.invalid' } };
const cred = { id: 'cred-1', provider: 'gitHub', username: 'ana@example.invalid', isDefault: true, createdAt: '2026-11-02T12:00:00Z', updatedAt: '2026-11-02T12:00:00Z', revision: 1 };
const fileRef = (id, revision) => ({ tenantId: 't', workspaceId: 'w', kind: 'file', id, version: String(revision) });
const wsFile = (id, name, content, revision) => ({ ref: fileRef(id, revision), asset: { ref: fileRef(id, revision), parent: null, kind: 'file', name, ownerSubjectId: 'ana', classification: 'internal', revision }, name, content, language: 'yaml', sizeBytes: content.length, revision });
const jobLink = { jobId: 'job-1', bundle: { folderId: 'f-bundle', name: 'vendas_etl', target: 'dev', mode: 'development', resourceKey: 'carga', file: 'resources/carga.job.yml', fileId: 'f-carga', editMode: 'UI_LOCKED', writesYaml: true, deployedAt: '2026-11-02T12:00:00Z' } };
export const examples = {
  GitCredentialRequest: { provider: 'gitHub', username: 'ana@example.invalid', token: 'ghp_exampleexampleexample' },
  GitCredentialUpdateRequest: { isDefault: true },
  GitCredential: cred, GitCredentialPage: { items: [cred] },
  GitFolderRequest: { url: 'https://github.com/example/analytics.git', provider: 'gitHub', parentId: 'f-home', name: 'analytics' },
  GitCommitInfo: folder.head, GitChange: folder.changes[0], GitConflict: { path: 'etl.py', kind: 'notebook' },
  GitFolder: folder, GitFolderPage: { items: [folder] },
  GitBranchPage: { branches: ['main', 'dev'], current: 'main', defaultBranch: 'main' },
  GitPullRequest: {}, GitCheckoutRequest: { branch: 'dev' }, GitBranchCreateRequest: { name: 'feature', base: 'main' },
  GitCommitRequest: { message: 'Atualiza o ETL' }, GitResetRequest: { branch: 'main' },
  GitOperationResult: { folder, conflicts: [], commit: 'b'.repeat(40) },
  BundleDeployRequest: { target: 'dev', validateOnly: true },
  BundleResource: { key: 'carga', kind: 'job', name: '[dev] Carga diária', action: 'create', jobId: null },
  BundleDeployment: { folderId: 'f-bundle', name: 'vendas_etl', target: 'dev', mode: 'development', targets: ['dev', 'prod'], validateOnly: true, fileRevision: 1, resources: [{ key: 'carga', kind: 'job', name: '[dev ana] Carga diária', action: 'create', jobId: null, file: 'resources/carga.job.yml', fileId: 'f-carga' }], deployedAt: null, operation: 'validate', shared: false, runAs: null },
  BundleCreateRequest: { parentId: 'f-home', name: 'vendas_etl', template: 'lakeflow-pipelines', options: { catalog: 'vendas', personalSchema: true, language: 'sql' } },
  BundleTemplateOptions: { notebook: true, pipeline: true, catalog: 'vendas', personalSchema: false, schema: 'bronze' },
  BundleCreated: { folder: { ref: { tenantId: 't', workspaceId: 'w', kind: 'folder', id: 'f-bundle', version: '1' }, parent: { tenantId: 't', workspaceId: 'w', kind: 'folder', id: 'f-home', version: '1' }, kind: 'folder', name: 'vendas_etl', ownerSubjectId: 'ana', classification: 'internal', revision: 1, createdAt: '2026-11-02T12:00:00Z', updatedAt: '2026-11-02T12:00:00Z', path: '/Users/ana@example.invalid/vendas_etl', role: null }, file: wsFile('f-yml', 'datacube.yml', 'bundle:\n  name: vendas_etl\n', 1) },
  BundleDestroyRequest: { target: 'dev' },
  BundleResourceRequest: { kind: 'job', jobId: 'job-1', update: 'production' },
  BundleJobLink: jobLink,
  BundleJobYaml: { link: jobLink, file: wsFile('f-carga', 'carga.job.yml', 'resources: {}\n', 2), changed: true },
  BundleResourceAdded: { resource: { key: 'carga', kind: 'job', name: 'Carga diária', action: 'update', jobId: 'job-1', file: 'resources/carga.job.yml', fileId: 'f-carga' }, file: wsFile('f-carga', 'carga.job.yml', 'resources: {}\n', 1), bundleFile: wsFile('f-yml', 'datacube.yml', 'bundle:\n  name: vendas_etl\n', 2), bound: ['prod'] },
};
export const rejected = [
  ...Object.keys(schemas).filter(k => schemas[k].required?.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })),
  { schema: 'GitFolderRequest', name: 'URL http', data: { url: 'http://github.com/example/a.git', provider: 'gitHub', parentId: 'f', name: 'a' } },
  { schema: 'GitFolderRequest', name: 'credencial na URL', data: { url: 'https://ana:tok@github.com/example/a.git', provider: 'gitHub', parentId: 'f', name: 'a' } },
  { schema: 'GitFolderRequest', name: 'provedor desconhecido', data: { url: 'https://github.com/example/a.git', provider: 'svn', parentId: 'f', name: 'a' } },
  { schema: 'GitCredentialRequest', name: 'token com espaço', data: { provider: 'gitHub', username: 'ana', token: 'a b' } },
  { schema: 'GitCredentialUpdateRequest', name: 'vazio', data: {} },
  { schema: 'GitCheckoutRequest', name: 'branch com espaço', data: { branch: 'a b' } },
  { schema: 'GitPullRequest', name: 'estratégia desconhecida', data: { strategy: 'merge' } },
  { schema: 'BundleDeployRequest', name: 'alvo com espaço', data: { target: 'dev prod' } },
  { schema: 'BundleCreateRequest', name: 'modelo desconhecido', data: { parentId: 'f', name: 'b', template: 'mlops' } },
  { schema: 'BundleCreateRequest', name: 'nome com espaço', data: { parentId: 'f', name: 'b c' } },
  { schema: 'BundleResourceRequest', name: 'job existente sem update', data: { kind: 'job', jobId: 'job-1' } },
  { schema: 'BundleResourceRequest', name: 'tipo desconhecido', data: { kind: 'dashboard', name: 'p' } },
  { schema: 'BundleResourceRequest', name: 'pipeline sem catálogo', data: { kind: 'pipeline', name: 'p', personalSchema: true, language: 'sql' } },
  { schema: 'BundleResourceRequest', name: 'pipeline em scala', data: { kind: 'pipeline', name: 'p', catalog: 'c', personalSchema: true, language: 'scala' } },
  { schema: 'BundleResourceRequest', name: 'pipeline existente sem update', data: { kind: 'pipeline', pipelineId: 'p-1' } },
  { schema: 'BundleTemplateOptions', name: 'catálogo com ponto', data: { catalog: 'a.b' } },
];
const g = 'fundacao';
export const endpoints = [
  ['get', '/v1/git-credentials', g, 'GitCredentialPage'],
  ['post', '/v1/git-credentials', g, 'GitCredential', 'GitCredentialRequest'],
  ['patch', '/v1/git-credentials/{id}', g, 'GitCredential', 'GitCredentialUpdateRequest'],
  ['delete', '/v1/git-credentials/{id}', g, 'GitCredential'],
  ['get', '/v1/git-folders', g, 'GitFolderPage'],
  ['post', '/v1/git-folders', g, 'GitFolder', 'GitFolderRequest'],
  ['get', '/v1/git-folders/{id}', g, 'GitFolder'],
  ['get', '/v1/git-folders/{id}/branches', g, 'GitBranchPage'],
  ['post', '/v1/git-folders/{id}/pull', g, 'GitOperationResult', 'GitPullRequest'],
  ['post', '/v1/git-folders/{id}/checkout', g, 'GitOperationResult', 'GitCheckoutRequest'],
  ['post', '/v1/git-folders/{id}/branches', g, 'GitOperationResult', 'GitBranchCreateRequest'],
  ['post', '/v1/git-folders/{id}/commit', g, 'GitOperationResult', 'GitCommitRequest'],
  ['post', '/v1/git-folders/{id}/reset', g, 'GitOperationResult', 'GitResetRequest'],
  ['post', '/v1/bundles', g, 'BundleCreated', 'BundleCreateRequest'],
  ['post', '/v1/bundles/{id}/deploy', g, 'BundleDeployment', 'BundleDeployRequest'],
  ['post', '/v1/bundles/{id}/destroy', g, 'BundleDeployment', 'BundleDestroyRequest'],
  ['post', '/v1/bundles/{id}/resources', g, 'BundleResourceAdded', 'BundleResourceRequest'],
  ['get', '/v1/bundles/jobs/{id}', g, 'BundleJobLink'],
  ['post', '/v1/bundles/jobs/{id}/disconnect', g, 'BundleJobLink'],
  ['post', '/v1/bundles/jobs/{id}/yaml', g, 'BundleJobYaml'],
];
const actions = /^\/v1\/git-folders\/\{id\}\/(pull|checkout|branches|commit|reset)$/;
export function decorateOperation(method, route, op) {
  if (route === '/v1/bundles' || route === '/v1/bundles/{id}/destroy' || route === '/v1/bundles/{id}/resources') {
    op.parameters = (op.parameters ?? []).filter(p => p.$ref !== '#/components/parameters/IfMatch');
    if (!op.parameters.some(p => p.$ref === '#/components/parameters/IdempotencyKey')) op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    if (route === '/v1/bundles') {
      op.description = 'Create › Bundle: creates, in a transaction, the bundle folder with datacube.yml (targets dev and prod) and the template files: empty (only datacube.yml), default-python (resources/<name>.job.yml and Python src/notebook) or default-sql notebook (resources/<name>.job.yml and SQL src/query notebook). Nothing is deployed here; Create and deploy the screen calls the deploy next.';
      return;
    }
    if (route === '/v1/bundles/{id}/destroy') {
      op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
      op.responses['200'] = { ...op.responses['201'], description: 'Deleted Jobs (action delete) and removed links.' };
      delete op.responses['201'];
      op.description = 'bundle destroy: erases the jobs deployed to the target (in development, those of the person himself; in production, shared deployment) and the link feature → job. The files of the bundle stay. Requires Can Manage in each job and If-Match with the datacube.yml revision (target mode comes from it).';
      return;
    }
    op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
    op.description = 'Bundle resources › Add. New job definition ({kind, name}): save resources/<key>.job.yml with a job whose task runs the first notebook of the bundle. Add existing job ({kind, jobId, update}): saves the existing job YAML and, with update production or development, connects the job to the deployments in that way (the next Deploy updates this job instead of creating another job); none does not. Includes resources/*.yml in datacube.yml when missing. If-Match with datacube.yml revision.';
    return;
  }
  if (route.startsWith('/v1/bundles/jobs/')) {
    op.parameters = op.parameters ?? [];
    if (method === 'get') { op.parameters = op.parameters.filter(p => p.$ref !== '#/components/parameters/IfMatch'); op.description = 'The bundle that implanted the job (bundle null when none): target, mode, resource file and editMode. The job page shows the warning, locks the edit (UI_LOCKED) or, in the person\'s own development deployment, saves what to change in YAML. Ask to see the job.'; return; }
    // If-Match: the job review that the page showed (the job changed in the middle = 409).
    for (const name of ['IdempotencyKey', 'IfMatch']) if (!op.parameters.some(p => p.$ref === `#/components/parameters/${name}`)) op.parameters.push({ $ref: `#/components/parameters/${name}` });
    if (op.responses['201']) { op.responses['200'] = op.responses['201']; delete op.responses['201']; }
    op.description = route.endsWith('/disconnect')
      ? 'Disconnect from source (as in reference): the job implanted by a bundle passes to EDITABLE and the job page re-edits it; the next deploy of the bundle writes the job by YAML again and locks it (UI_LOCKED). Ask Can Manage at the job and If-Match with the job review.'
      : 'Edit bundle resources (Datacube): saves on the YAML of the feature which changed in the job deployed in development by the person himself. Only the keys and tasks that have changed in relation to what the bundle defines are rewritten (variables, comments and relative paths of the rest remain); permissions do not return to YAML. Production never (409). If-Match with the job review that the page saved. The job continues as it is; the following deploy writes it by the new YAML.';
    return;
  }
  if (route === '/v1/bundles/{id}/deploy') {
    // Deploy: Idempotency-Key and If-Match with the review of datacube.yml that Validate showed (YAML changed in the middle = 409).
    // Validate accepts If-Match: * and returns ETag from the root. The legacy numerical flow is in docs/contratos/semantics.md.
    op.parameters = op.parameters ?? [];
    op.parameters = op.parameters.filter(p => p.$ref !== '#/components/parameters/IfMatch');
    if (!op.parameters.some(p => p.$ref === '#/components/parameters/IdempotencyKey')) op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    op.parameters.push({ name: 'If-Match', in: 'header', required: true, schema: { type: 'string', pattern: '^(?:\\*|"[^" ]+")$' }, description: 'In Validate, use * to receive ETag from the readable root. In Deploy, resend ETag. Numerical revision is valid for the legacy file.' });
    op.responses['200'] = { ...op.responses['201'], description: 'Plan (Validate) or Deploy result: each job of bundle created, updated or without change.' };
    op.responses['200'].headers.ETag.description = 'Identity and revision of the legible root, to reuse in If-Match. Returned in Validate with If-Match: *.';
    delete op.responses['201'];
    op.description = 'Bundle (Datacube Asset Bundles): reads the datacube.yml folder (and include files), solves variables and ${...}, validates and without validateOnly, creates, updates or deletes it on target (targets; default: the default) jobs of resources.jobs (tasks notebook_task, spark_python_task, sql_task and pipeline_task), with run_as and permissions. In development the implementation is of the person; in production it is shared. The same feature updates the same job in the following projects; feature taken from YAML has job deleted. Features and keys outside supported answered 422 with path in YAML.';
    return;
  }
  if (!route.startsWith('/v1/git-')) return;
  const drop = ['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'];
  op.parameters = (op.parameters ?? []).filter(p => !drop.includes(p.$ref));
  if (route === '/v1/git-credentials') {
    if (method === 'post') op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    op.description = method === 'get' ? 'The person\'s own Git credentials (Settings › Linked accounts). Token never returns.' : 'Connect a Git (provider, user or e-mail and token) credentials. Token goes to the Datacube (cabled); up to 10 per person; the first of each provider is the default. No DATACUBE_SECRET_KEY answers 503.';
    return;
  }
  if (route === '/v1/git-credentials/{id}') {
    op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
    op.description = method === 'patch' ? 'Switch user, token (repeat previous revision in the safe) or provider default. Only the owner; from someone else is 404.' : 'Remove the credentials and revoke the token in the safe. Only the owner; from someone else is 404.';
    if (method === 'delete') { op.responses['200'] = op.responses['204'] ?? op.responses['200']; delete op.responses['204']; op.responses['200'] = { description: 'Credencial removida.', content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/GitCredential' } } } }; }
    return;
  }
  if (route === '/v1/git-folders' && method === 'get') {
    op.parameters.push({ name: 'containing', in: 'query', required: true, schema: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' }, description: 'Workspace entry: returns the Git folder that contains it (empty list if not in a Git folder or if the person does not read the folder).' });
    op.description = 'Git Folder containing an item (SQL Editor › Commit to Git...).';
    return;
  }
  if (route === '/v1/git-folders' && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    op.description = 'Create › Git folder: clones the repository (https, host released by the operator in DATACUBE_GIT_HOSTS, by the DATACUBE_GIT_EGRESS_PROXY gateway) in the given folder. Notebooks (.py/.sql/.scala/.r with notebook header, .ipynb), queries (.dbquery.ipynb) and text files have seen workspace items; binaries and large files are only in the repository. Uses the default person credentials for the provider (no credentials: only public repository). No operator settings: 503 with motive. Git folder inside Git folder: 409.';
    return;
  }
  if (actions.test(route) && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    op.responses['200'] = { ...op.responses['201'], description: 'Operation completed; ETag with new revision of Git folder.' };
    delete op.responses['201'];
    op.description = {
      pull: 'Pull: Search the new branch commit and apply to the items. Conflict (the same file changed here and in remote) does not apply anything and returns conflicts; strategy keep_current (Keep all current changes) or take_incoming (Take all incoming changes) solves all.',
      checkout: 'Branch change: local changes move to the new branch when they do not conflict; with conflict nothing changes and conflicts return filled.',
      branches: 'Create branch: creates the branch from another (it exists in the remote after the first Commit & Push) and starts using it.',
      commit: 'Commit & Push: Save changes to items as a commit (author = user of the credentials) and send to remote. Requires credential; remote front responds 409 (do Pull before).',
      reset: 'Reset: Discard local changes and return to the branch commit on the remote.',
    }[route.split('/').pop() === 'branches' ? 'branches' : route.split('/').pop()];
  }
  if (route === '/v1/git-folders/{id}/branches' && method === 'get') op.description = 'Remote Branches (see the provider with the person\'s credentials).';
}
