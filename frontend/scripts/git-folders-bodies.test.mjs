// Git folders (DAT-248: WSP-01, WSP-07, SQL-09): what the screens send matches with the v1 contract; the token of the credentials only leaves
// in the body of the recording request (never in URL, never drawn back); Create › Git folder, the Type filter › Git folders, Repos, the Git dialogue,
// Settings › Linked accounts and Commit to Git... from SQL Editor are connected (no control off).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const fn = ajv.getSchema('datacube#/$defs/' + name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };

await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/workspace'});
const git = await import('../src/services/git-api.js');
const {gitDialog, gitCreateDialog, linkedAccountsContent, credentialDialog, credentialMenu, gitFolderButton} = await import('../src/components/git-folders.js');
const TOKEN = 'ghp_' + 'x'.repeat(36);
const folder = (extra = {}) => ({id: 'f1', name: 'analytics', path: '/Repos/ana@example.invalid/analytics', url: 'https://github.com/org/analytics.git', provider: 'gitHub', branch: 'main', branchPublished: true,
  head: {sha: 'a'.repeat(40), message: 'Initial commit', author: 'ana', authoredAt: '2026-11-02T12:00:00Z'},
  changes: [{path: 'etl.py', change: 'modified', kind: 'notebook', assetId: 'n1'}, {path: 'novo.txt', change: 'added', kind: 'file', assetId: 'f2'}],
  repositoryOnly: ['logo.png'], revision: 3, canWrite: true, credential: {id: 'c1', provider: 'gitHub', username: 'ana'}, ...extra});

test('bodies of Create Git folder, credentials, commit and branch accepted by the contract; URL with secret, http and token with space refused', () => {
  valid('GitFolderRequest', git.gitFolderBody({url: ' https://github.com/org/analytics.git ', provider: 'gitHub', name: 'analytics', parentId: 'p1'}));
  valid('GitCredentialRequest', git.credentialBody({provider: 'gitLab', username: 'ana@example.invalid', token: TOKEN, isDefault: true}));
  valid('GitCredentialUpdateRequest', git.credentialBody({username: 'ana', token: ''}, {editing: true}));
  assert.deepEqual(git.credentialBody({username: 'ana', token: ''}, {editing: true}), {username: 'ana'}, 'edit without token keeps the token saved');
  valid('GitCommitRequest', git.commitBody({message: ' Atualiza ETL ', description: 'detalhe'}));
  valid('GitPullRequest', {strategy: 'take_incoming'});
  valid('GitBranchCreateRequest', {name: git.branchName('feature/x'), base: 'main'});
  for (const url of ['http://github.com/org/a.git', `https://ana:${TOKEN}@github.com/org/a.git`, 'https://github.com:8443/org/a.git', 'https://github.com/org/a.git?token=1', 'https://github.com/a', 'file:///etc/passwd'])
    assert.throws(() => git.gitFolderBody({url, provider: 'gitHub', name: 'a', parentId: 'p1'}), /https URL/, url);
  assert.throws(() => git.gitFolderBody({url: 'https://github.com/org/a.git', provider: 'svn', name: 'a', parentId: 'p1'}), /Git provider/);
  assert.throws(() => git.gitFolderBody({url: 'https://github.com/org/a.git', provider: 'gitHub', name: 'a/b', parentId: 'p1'}), /slashes/);
  assert.throws(() => git.credentialBody({provider: 'gitHub', username: 'ana', token: 'com espaço'}), /token/);
  assert.throws(() => git.credentialBody({provider: 'gitHub', username: '', token: TOKEN}), /username/);
  for (const name of ['../x', '-x', 'a..b', 'a b', 'x.lock', 'x/', '@']) assert.throws(() => git.branchName(name), /branch/, name);
  assert.throws(() => git.commitBody({message: '  '}), /commit message/);
  assert.deepEqual([git.providerFromUrl('https://github.com/o/r.git'), git.providerFromUrl('https://gitlab.com/o/r'), git.providerFromUrl('https://bitbucket.org/o/r.git'), git.providerFromUrl('https://dev.azure.com/o/p/_git/r'), git.providerFromUrl('https://git-codecommit.us-east-1.amazonaws.com/v1/repos/r'), git.providerFromUrl('https://git.example.com/o/r.git')],
    ['gitHub', 'gitLab', 'bitbucketCloud', 'azureDevOpsServices', 'awsCodeCommit', null]);
  assert.deepEqual([git.folderNameFromUrl('https://github.com/org/analytics.git'), git.folderNameFromUrl('https://dev.azure.com/o/p/_git/meu%20repo')], ['analytics', 'meu repo']);
});

test('real routes: Create, actions with If-Match and Idempotency-Key, token-free credentials in URL, SQL Editor containering', async () => {
  const calls = [];
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    calls.push({path, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, key: init.headers?.['Idempotency-Key'] ?? null, etag: init.headers?.['If-Match'] ?? null});
    const answer = path.startsWith('/v1/git-credentials') ? (init.method ? {id: 'c1', provider: 'gitHub', username: 'ana', isDefault: true, createdAt: '2026-11-02T12:00:00Z', updatedAt: '2026-11-02T12:00:00Z', revision: 2} : {items: []})
      : path.startsWith('/v1/git-folders?') ? {items: [folder()]} : path.endsWith('/branches') && !init.method ? {branches: ['main'], current: 'main', defaultBranch: 'main'} : init.method === 'POST' && path !== '/v1/git-folders' ? {folder: folder({revision: 4}), conflicts: [], commit: null} : folder();
    return {ok: true, status: 200, json: async () => answer, headers: {get: () => null}};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  await git.gitApi.create({url: 'https://github.com/org/analytics.git', provider: 'gitHub', name: 'analytics', parentId: 'p1'});
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, typeof calls.at(-1).key], ['/v1/git-folders', 'POST', 'string']);
  const f = folder();
  await git.gitApi.pull(f, 'keep_current');
  await git.gitApi.checkout(f, 'dev');
  await git.gitApi.createBranch(f, 'feature/x', 'main');
  await git.gitApi.commit(f, {message: 'Mensagem'});
  await git.gitApi.reset(f, 'main');
  const actions = calls.slice(-5);
  assert.deepEqual(actions.map(c => [c.path, c.etag, typeof c.key]), [['/v1/git-folders/f1/pull', '"3"', 'string'], ['/v1/git-folders/f1/checkout', '"3"', 'string'], ['/v1/git-folders/f1/branches', '"3"', 'string'], ['/v1/git-folders/f1/commit', '"3"', 'string'], ['/v1/git-folders/f1/reset', '"3"', 'string']]);
  valid('GitPullRequest', actions[0].body); valid('GitCheckoutRequest', actions[1].body); valid('GitBranchCreateRequest', actions[2].body); valid('GitCommitRequest', actions[3].body); valid('GitResetRequest', actions[4].body);
  await git.gitApi.addCredential({provider: 'gitHub', username: 'ana', token: TOKEN});
  const add = calls.at(-1);
  assert.equal(add.path, '/v1/git-credentials'); assert.ok(!add.path.includes(TOKEN)); assert.equal(add.body.token, TOKEN); valid('GitCredentialRequest', add.body);
  await git.gitApi.setDefault({id: '0d4f0d4f-0000-4000-8000-000000000001', revision: 2});
  assert.deepEqual([calls.at(-1).method, calls.at(-1).etag, calls.at(-1).body], ['PATCH', '"2"', {isDefault: true}]);
  await git.gitApi.removeCredential({id: '0d4f0d4f-0000-4000-8000-000000000001', revision: 3});
  assert.deepEqual([calls.at(-1).method, calls.at(-1).etag], ['DELETE', '"3"']);
  const found = await git.gitApi.containing('query-1');
  assert.deepEqual([calls.at(-1).path, found.id], ['/v1/git-folders?containing=query-1', 'f1']);
  assert.ok(calls.every(c => !c.path.includes(TOKEN)), 'o token nunca vai na URL');
});

test('Workspace: Git folder in Create and Type filter, Repos real, Git... on branch line and button', async () => {
  const {entryRow, displayName} = await import('../src/services/workspace-api.js');
  const {withRepos} = await import('../src/components/workspace-order.js');
  const {createEntries, rowEntries} = await import('../src/components/workspace-menus.js');
  const ref = id => ({tenantId: 't', workspaceId: 'w', kind: 'folder', id, version: 'current'});
  const entry = (id, extra) => ({ref: ref(id), kind: 'folder', name: id, parent: ref('root'), ownerSubjectId: 'ana', revision: 1, classification: 'internal', ...extra});
  const repos = entryRow(entry('repos', {role: 'repos', name: 'Repos'})), home = entryRow(entry('ana@example.invalid', {role: 'repos_home'}));
  const row = entryRow(entry('analytics', {gitFolder: {provider: 'gitHub', url: 'https://github.com/org/analytics.git', branch: 'main'}}));
  assert.deepEqual([row.type, row.kind, row.gitFolder.branch, row.canCreate], ['Git folder', 'folder', 'main', true]);
  assert.deepEqual([repos.canCreate, repos.protected, displayName(repos), home.canCreate, home.protected], [false, true, 'Repos', true, true]);
  const root = withRepos([{id: 's', role: 'shared'}, repos, {id: 'u', role: 'users'}], {role: 'root'});
  assert.deepEqual(root.map(r => r.role), ['users', 'repos', 'shared'], 'Real repos in place of line off');
  assert.ok(!root.some(r => r.virtual), 'without the line off when the server has Repos');
  assert.equal(createEntries(true).find(e => e?.v === 'Git folder').off, false, 'Create › Git folder ligado');
  const git = rowEntries(row, {favorite: false, favoriteOk: true, shareOk: true}).find(e => e?.a === 'gitOpenRow');
  assert.deepEqual([git?.t, git?.off, git?.data?.id], ['Git...', undefined, 'analytics']);
  assert.ok(!rowEntries(entryRow(entry('pasta', {})), {favorite: false, favoriteOk: true, shareOk: true}).some(e => e?.a === 'gitOpenRow'), 'common folder has no Git...');
  assert.match(gitFolderButton(row), /data-a="gitOpen" data-id="analytics"[^>]*>.*main/);
  const filter = readFileSync(new URL('../src/overlays/workspace.js', import.meta.url), 'utf8');
  assert.match(filter, /REAL_TYPES=\[[^\]]*'Git folder'/, 'Type › Git folders ligado');
  const editor = readFileSync(new URL('../src/overlays/editor.js', import.meta.url), 'utf8');
  assert.match(editor, /\[phrase\('Commit to Git\.\.\.'\),'commitToGit'\]/, 'Commit to Git... linked to Git dialogue');
});

test('Git, Create Git folder and Linked accounts dialogue: all connected, no token on screen', () => {
  const base = {status: 'ready', view: 'main', kebab: false, branches: {branches: ['dev', 'main'], current: 'main'}, conflicts: [], draft: {message: '', description: '', name: '', base: '', resetBranch: ''}, busy: false, error: null};
  let html = gitDialog({...base, folder: folder()});
  for (const action of ['gitBranchPick', 'gitBranchOpen', 'gitPull', 'gitKebab', 'gitCommit']) assert.match(html, new RegExp(`data-(a|in|submit)="${action}"`), action);
  assert.match(html, /etl\.py/); assert.match(html, /novo\.txt/); assert.match(html, /2 changed files/); assert.match(html, /1 file stays only in the repository/);
  assert.match(html, /<button type="submit" class="btn primary">Commit &amp; Push<\/button>/, 'Commit & Push connected with changes and credentials');
  html = gitDialog({...base, folder: folder({credential: null})});
  assert.match(html, /Add one in Settings › Linked accounts/); assert.match(html, /type="submit" class="btn primary" disabled aria-disabled="true">Commit/);
  html = gitDialog({...base, kebab: true, folder: folder()});
  assert.match(html, /data-a="gitResetOpen"/);
  html = gitDialog({...base, view: 'reset', folder: folder()});
  assert.match(html, /data-submit="gitResetSubmit"/); assert.match(html, /Run Git Reset/);
  html = gitDialog({...base, view: 'conflicts', conflictOp: 'pull', conflicts: [{path: 'etl.py', kind: 'notebook'}], folder: folder()});
  assert.match(html, /Keep all current changes/); assert.match(html, /Take all incoming changes/); assert.match(html, /Abort/);
  assert.doesNotMatch(gitDialog({...base, view: 'conflicts', conflictOp: 'checkout', conflicts: [{path: 'etl.py', kind: 'notebook'}], folder: folder()}), /Take all incoming/);
  assert.match(gitDialog({status: 'none', title: 'q'}), /not in a Git folder/);
  html = gitCreateDialog({draft: {url: 'https://github.com/org/a.git', provider: 'gitHub', name: 'a'}, busy: false, error: null});
  for (const label of ['Git repository URL', 'Git provider', 'Git folder name', 'Create Git folder']) assert.ok(html.includes(label), label);
  html = linkedAccountsContent({status: 'ready', items: [{id: 'c1', provider: 'gitHub', username: 'ana', isDefault: true, revision: 1}]});
  assert.match(html, /Add Git credential/); assert.match(html, /GitHub/); assert.match(html, /Default/); assert.match(html, /data-a="gitCredentialMenu"/);
  assert.match(credentialMenu({id: 'c1', isDefault: false}), /Set as default/);
  html = credentialDialog({kind: 'add', draft: {provider: 'gitHub', username: 'ana', token: TOKEN, isDefault: false}, busy: false, error: null});
  assert.ok(!html.includes(TOKEN), 'the typed token never returns to HTML');
  assert.match(html, /type="password"/); assert.match(html, /Git provider username or email/);
  const nav = readFileSync(new URL('../src/core/settings-navigation.js', import.meta.url), 'utf8');
  assert.match(nav, /'linked-accounts':\{admin:false\}/, 'Settings › Linked accounts ligado');
});

// DAT-248 (WSP-02): bundles. Create › Bundle asks the server for the folder with the template files (POST /v1/bundles) and deploys the default
// target; the Deployments valida panel (validateOnly, keyless), deploys and destroys with If-Match of validated review and Idempotency-Key, and
// Bundle resources › Add saves YAML from a new or existing job. The screen templates are those of the server.
test('bundle: bodies accepted by contract, models equal to those of the server, real routes with If-Match and Idempotency-Key', async () => {
  const bundle = await import('../src/services/bundle-api.js');
  valid('BundleDeployRequest', bundle.deployBody({validateOnly: true}));
  valid('BundleDeployRequest', bundle.deployBody({target: 'prod'}));
  assert.deepEqual(bundle.deployBody({}), {});
  for (const name of ['vendas etl', '../x', '', 'a/b', 'x'.repeat(129)]) assert.throws(() => bundle.bundleName(name), /letters, numbers, dashes and underscores/, name);
  assert.throws(() => bundle.deployBody({target: 'a b'}), /target/);
  const server = readFileSync(new URL('../../platform/api/src/bundles/templates.ts', import.meta.url), 'utf8').match(/export const BUNDLE_TEMPLATES = \[([^\]]*)\] as const;/)[1];
  assert.deepEqual(bundle.BUNDLE_TEMPLATES, JSON.parse(`[${server.replaceAll("'", '"')}]`), 'the screen templates are those of the server');
  const contract = readFileSync(new URL('../../contracts/src/git-folders.mjs', import.meta.url), 'utf8').match(/export const bundleTemplates = \[([^\]]*)\];/)[1];
  assert.deepEqual(bundle.BUNDLE_TEMPLATES, JSON.parse(`[${contract.replaceAll("'", '"')}]`), 'and those of the contract');
  for (const template of bundle.BUNDLE_TEMPLATES) valid('BundleCreateRequest', bundle.createBody({name: 'vendas_etl', parentId: 'home', template}));
  assert.throws(() => bundle.createBody({name: 'vendas_etl', parentId: 'home', template: 'mlops'}), /template/);
  valid('BundleDestroyRequest', bundle.destroyBody('prod'));
  assert.throws(() => bundle.destroyBody(''), /target/);
  valid('BundleResourceRequest', bundle.resourceBody({name: '  Carga diária '}));
  assert.deepEqual(bundle.resourceBody({name: '  Carga diária '}), {kind: 'job', name: 'Carga diária'});
  for (const update of bundle.BUNDLE_UPDATES) valid('BundleResourceRequest', bundle.resourceBody({jobId: 'job-1', update}));
  assert.throws(() => bundle.resourceBody({name: '  '}), /job name/);
  assert.throws(() => bundle.resourceBody({jobId: 'job-1', update: 'always'}), /when deploys update/);
  assert.throws(() => bundle.resourceBody({jobId: '', update: 'none'}), /Choose a job/);
  assert.deepEqual(bundle.bundleFileOf([{kind: 'folder', name: 'datacube.yml'}, {kind: 'file', name: 'datacube.yml', id: 'y1'}])?.id, 'y1');
  assert.equal(bundle.bundleFileOf([{kind: 'file', name: 'databricks.yml', id: 'legacy'}])?.id, 'legacy');
  // Round 4: New ETL pipeline and Add existing pipeline; Next step options for each model.
  const etlBody = bundle.resourceBody({kind: 'pipeline', name: ' Vendas ', catalog: 'vendas', personalSchema: true, schema: 'ignorado', language: 'python'});
  assert.deepEqual(etlBody, {kind: 'pipeline', name: 'Vendas', catalog: 'vendas', personalSchema: true, language: 'python'});
  valid('BundleResourceRequest', etlBody);
  valid('BundleResourceRequest', bundle.resourceBody({kind: 'pipeline', name: 'v', catalog: 'vendas', personalSchema: false, schema: 'bronze', language: 'sql'}));
  for (const update of bundle.BUNDLE_UPDATES) valid('BundleResourceRequest', bundle.resourceBody({pipelineId: 'p-1', update}));
  assert.throws(() => bundle.resourceBody({kind: 'pipeline', name: 'v', catalog: '', personalSchema: true, language: 'sql'}), /Choose a catalog/);
  assert.throws(() => bundle.resourceBody({kind: 'pipeline', name: 'v', catalog: 'vendas', personalSchema: false, language: 'sql'}), /Choose a schema/);
  assert.throws(() => bundle.resourceBody({kind: 'pipeline', name: 'v', catalog: 'vendas', personalSchema: true, language: 'scala'}), /SQL or Python/);
  assert.throws(() => bundle.resourceBody({kind: 'pipeline', name: ' ', catalog: 'vendas', personalSchema: true, language: 'sql'}), /pipeline name/);
  assert.throws(() => bundle.resourceBody({pipelineId: '', update: 'none'}), /Choose a pipeline/);
  const lake = bundle.createBody({name: 'lake', parentId: 'home', template: 'lakeflow-pipelines', options: {catalog: 'vendas', personalSchema: true, language: 'python', notebook: true}});
  assert.deepEqual(lake, {parentId: 'home', name: 'lake', template: 'lakeflow-pipelines', options: {catalog: 'vendas', personalSchema: true, language: 'python'}}, 'only the options of the model');
  valid('BundleCreateRequest', lake);
  const py = bundle.createBody({name: 'py', parentId: 'home', template: 'default-python', options: {notebook: false, pipeline: true, catalog: 'vendas', personalSchema: false, schema: 'bronze'}});
  valid('BundleCreateRequest', py);
  assert.deepEqual(py.options, {notebook: false, pipeline: true, catalog: 'vendas', personalSchema: false, schema: 'bronze'});
  assert.deepEqual(bundle.createBody({name: 'py', parentId: 'home', template: 'default-python', options: {notebook: true, catalog: 'vendas'}}).options, {notebook: true, pipeline: false}, 'without example pipeline, without catalog');
  assert.equal(bundle.createBody({name: 's', parentId: 'home', template: 'default-sql', options: {catalog: 'x'}}).options, undefined, 'Default SQL without step Next');
  assert.throws(() => bundle.createBody({name: 'lake', parentId: 'home', template: 'lakeflow-pipelines', options: {personalSchema: true}}), /Choose a catalog/);

  const calls = [];
  const ref = (id, kind = 'folder') => ({tenantId: 't', workspaceId: 'w', kind, id, version: 'current'});
  const plan = (extra = {}) => ({folderId: 'b1', name: 'vendas_etl', target: 'dev', mode: 'development', targets: ['dev', 'prod'], validateOnly: true, fileRevision: 2, resources: [], deployedAt: null, operation: 'validate', shared: false, runAs: null, ...extra});
  const file = (id, name, revision) => ({ref: ref(id, 'file'), name, content: '', revision});
  globalThis.fetch = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({path, method: init.method || 'GET', body, key: init.headers?.['Idempotency-Key'] ?? null, etag: init.headers?.['If-Match'] ?? null});
    const answer = path === '/v1/bundles' ? {folder: {ref: ref('b1'), kind: 'folder', name: 'vendas_etl', parent: ref('home'), ownerSubjectId: 'ana', revision: 1, classification: 'internal'}, file: file('y1', 'datacube.yml', 1)}
      : path.endsWith('/resources') ? {resource: {key: 'carga', kind: 'job', name: 'Carga', action: 'create', jobId: null, file: 'resources/carga.job.yml', fileId: 'f2'}, file: file('f2', 'carga.job.yml', 1), bundleFile: file('y1', 'datacube.yml', 3), bound: []}
      : path.endsWith('/destroy') ? plan({validateOnly: false, operation: 'destroy', resources: [{key: 'carga', kind: 'job', name: '[dev ana] Carga', action: 'delete', jobId: 'j1'}]})
      : plan(body?.validateOnly ? {} : {validateOnly: false, operation: 'deploy', deployedAt: '2026-11-02T12:00:00Z'});
    return {ok: true, status: path === '/v1/bundles' || path.endsWith('/resources') ? 201 : 200, json: async () => answer, headers: {get: name => name === 'etag' && body?.validateOnly ? '"y1/2"' : null}};
  };
  const created = await bundle.bundleApi.create({name: 'vendas_etl', parent: {id: 'home', ref: ref('home')}, template: 'default-python'});
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, calls.at(-1).body, typeof calls.at(-1).key, created.file.revision], ['/v1/bundles', 'POST', {parentId: 'home', name: 'vendas_etl', template: 'default-python'}, 'string', 1]);
  assert.equal(calls.length, 1, 'a call: folder and template files in a server transaction');
  const checked = await bundle.bundleApi.validate('b1', 'prod');
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, calls.at(-1).body, calls.at(-1).etag, checked.validateOnly, checked.rootEtag], ['/v1/bundles/b1/deploy', 'POST', {target: 'prod', validateOnly: true}, '*', true, '"y1/2"']);
  await bundle.bundleApi.deploy('b1', 'dev', checked.rootEtag);
  assert.deepEqual([calls.at(-1).body, calls.at(-1).etag, typeof calls.at(-1).key], [{target: 'dev'}, '"y1/2"', 'string']);
  valid('BundleDeployRequest', calls.at(-1).body);
  await assert.rejects(bundle.bundleApi.deploy('b1', 'dev', undefined), /changed since it was validated/, 'sem revisão validada não implanta');
  const destroyed = await bundle.bundleApi.destroy('b1', 'dev', checked.rootEtag);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).body, calls.at(-1).etag, typeof calls.at(-1).key, destroyed.operation], ['/v1/bundles/b1/destroy', {target: 'dev'}, '"y1/2"', 'string', 'destroy']);
  await assert.rejects(bundle.bundleApi.destroy('b1', 'dev', null), /changed since it was validated/);
  const added = await bundle.bundleApi.addResource('b1', {jobId: 'job-1', update: 'development'}, checked.rootEtag);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).body, calls.at(-1).etag, typeof calls.at(-1).key, added.resource.file], ['/v1/bundles/b1/resources', {kind: 'job', jobId: 'job-1', update: 'development'}, '"y1/2"', 'string', 'resources/carga.job.yml']);
  await bundle.bundleApi.addResource('b1', {name: 'Carga'}, checked.rootEtag);
  assert.deepEqual(calls.at(-1).body, {kind: 'job', name: 'Carga'});
});

test('bundle: Create › Bundle, Deployments panel with Add, Edit, Destroy and Project output connected', async () => {
  const {bundleCreateDialog, bundleDialog, bundleButton, projectOutput, writeOutput, outputOf, deployedPlan, deployedResources} = await import('../src/components/bundles.js');
  const {createEntries} = await import('../src/components/workspace-menus.js');
  assert.equal(createEntries(true).find(e => e?.v === 'Bundle').off, false, 'Create › Bundle on');
  let html = bundleCreateDialog({draft: {name: 'vendas_etl', template: 'empty'}, busy: false, error: null});
  for (const text of ['Create a bundle', 'Name', 'Template', 'Empty bundle', 'Default Python', 'Default SQL', 'Create and deploy']) assert.ok(html.includes(text), text);
  assert.match(html, /data-submit="bundleCreateSubmit"/);
  assert.match(bundleCreateDialog({draft: {name: 'x', template: 'default-sql'}, busy: false}), /<option value="default-sql" selected>Default SQL<\/option>[\s\S]*src\/query/);
  // Templates with options: Next (as in reference) and step with options; what Datacube has not appears turned off, with the reason.
  html = bundleCreateDialog({draft: {name: 'lake', template: 'lakeflow-pipelines'}, busy: false});
  assert.match(html, /<option value="lakeflow-pipelines" selected>Data Flows pipelines<\/option>/); assert.match(html, /data-submit="bundleCreateNext"/); assert.match(html, />Next<\/button>/); assert.match(html, /Click Next to finish configuring/);
  html = bundleCreateDialog({draft: {name: 'lake', template: 'lakeflow-pipelines', options: {catalog: 'vendas', personalSchema: false}}, step: 'options', catalogs: ['main', 'vendas'], schemas: ['bronze'], busy: false});
  for (const text of ['Default catalog', 'Use personal schema', 'Default schema', 'Language', 'SQL', 'Python', 'Create and deploy']) assert.ok(html.includes(text), text);
  assert.match(html, /<option value="vendas" selected>vendas<\/option>/); assert.match(html, /name="personalSchema" value="no" data-in="bundleCreateOption" checked/); assert.match(html, /data-a="bundleCreateBack"/); assert.match(html, /data-submit="bundleCreateSubmit"/);
  html = bundleCreateDialog({draft: {name: 'py', template: 'default-python', options: {}}, step: 'options', catalogs: 'loading', busy: false});
  assert.match(html, /name="notebook" data-in="bundleCreateOption" checked/); assert.match(html, /name="pipeline" data-in="bundleCreateOption">/); assert.doesNotMatch(html, /Default catalog/, 'catalog with example pipeline only');
  assert.match(html, /name="package" data-in="bundleCreateOption" disabled[^>]*>[\s\S]*Python packages \(wheel tasks\) are not available/); assert.match(html, /name="serverless" data-in="bundleCreateOption" checked disabled/);
  assert.match(bundleCreateDialog({draft: {name: 'py', template: 'default-python', options: {pipeline: true}}, step: 'options', catalogs: 'loading', busy: false}), /Loading catalogs/);
  const folderRow = {id: 'b1', kind: 'folder', name: 'vendas_etl'};
  assert.match(bundleButton(folderRow, [{kind: 'file', name: 'datacube.yml'}]), /data-a="bundleOpen" data-id="b1"[^>]*>.*Deployments/);
  assert.equal(bundleButton(folderRow, [{kind: 'file', name: 'outro.yml'}]), '', 'folder without datacube.yml has no Deployments');

  const plan = (extra = {}) => ({folderId: 'b1', name: 'vendas_etl', target: 'dev', mode: 'development', targets: ['dev', 'prod'], validateOnly: true, fileRevision: 2, deployedAt: null, operation: 'validate', shared: false, runAs: null,
    resources: [{key: 'carga', kind: 'job', name: '[dev ana] Carga', action: 'create', jobId: null, file: 'resources/carga.job.yml', fileId: 'f2'}], ...extra});
  const ready = {status: 'ready', view: 'main', plan: plan(), busy: false, running: null, error: null, fileHref: '#/editor?id=file-y1', output: []};
  html = bundleDialog(ready);
  for (const action of ['data-in="bundleTarget"', 'data-a="bundleValidate"', 'data-a="bundleDeployOpen"', 'href="#/editor?id=file-y1"', 'data-a="bundleAddMenu"']) assert.ok(html.includes(action), action);
  assert.match(html, /<option value="prod">prod<\/option>/); assert.match(html, /Bundle resources/); assert.match(html, /Not deployed/); assert.match(html, /Development mode/);
  assert.match(html, /href="#\/editor\?id=file-f2"[^>]*aria-label="Edit resources\/carga\.job\.yml"/, 'Edit opens the YAML resource');
  assert.doesNotMatch(html, /bundleRun/, 'No job deployed there is no Run');
  assert.match(html, /data-a="bundleDestroyOpen" disabled[^>]*title="Nothing is deployed to dev\."/, 'Destroying without anything implanted gets turned off, with motive');
  assert.doesNotMatch(html, /Project output/, 'dead end yet, no window');
  // Add Menu: ETL jobs and pipelines connected (New ETL pipeline instead of New pipeline definition, as in reference); dashboards
  // on the menu, off, with motive.
  html = bundleDialog({...ready, addMenu: true});
  assert.match(html, /data-a="bundleAddJobOpen">New job definition</); assert.match(html, /data-a="bundleAddExistingOpen">Add existing job</);
  assert.match(html, /data-a="bundleAddEtlOpen">New ETL pipeline</); assert.match(html, /data-a="bundleAddExistingPipelineOpen">Add existing pipeline</); assert.doesNotMatch(html, /New pipeline definition/);
  for (const text of ['New dashboard definition', 'Add existing dashboard']) assert.match(html, new RegExp(`disabled aria-disabled="true" title="Add the dashboard in YAML with a [.]dashboard[.]json file">${text}<`), text);
  // Deplanted: Run, Job Link, Deployed; Destroyed on; Shared Production and run_as appear.
  const live = plan({mode: 'production', target: 'prod', shared: true, runAs: {kind: 'service', id: 'sp-1', name: 'etl-bot'}, deployedAt: '2026-11-02T12:00:00Z', validateOnly: false,
    resources: [{key: 'carga', kind: 'job', name: 'Carga', action: 'unchanged', jobId: 'j1', file: 'resources/carga.job.yml', fileId: 'f2'}, {key: 'velho', kind: 'job', name: 'Velho', action: 'delete', jobId: 'j9', file: null, fileId: null}]});
  html = bundleDialog({...ready, plan: live});
  assert.match(html, /data-a="bundleRun" data-id="j1"/); assert.doesNotMatch(html, /data-a="bundleRun" data-id="j9"/, 'job leaving YAML has no Run');
  assert.match(html, /href="#\/jobs-and-pipelines\?id=j1"/); assert.match(html, /Deployed/); assert.match(html, /Removed from the bundle/); assert.match(html, /Last deployed to prod/);
  assert.match(html, /are shared\. Everyone who deploys this target updates the same resources/); assert.match(html, /Jobs run as etl-bot\./);
  assert.match(html, /data-a="bundleDestroyOpen">Destroy</);
  html = bundleDialog({...ready, plan: live, view: 'confirm'});
  assert.match(html, /Deploy to prod/); assert.match(html, /1 job will be deleted/); assert.match(html, /1 job stays as it is/); assert.match(html, /shared production deployment/); assert.match(html, /executes code as you/); assert.match(html, /data-a="bundleDeploy"/);
  html = bundleDialog({...ready, plan: live, view: 'destroy'});
  assert.match(html, /Destroy the prod deployment/); assert.match(html, /deletes the 2 resources of the shared prod deployment, for everyone/); assert.match(html, /<li><span class="bundle-kind">Job<\/span>Carga<\/li><li><span class="bundle-kind">Job<\/span>Velho<\/li>/);
  assert.match(html, /class="btn danger" data-a="bundleDestroy"/); assert.match(html, /bundle files stay in the workspace/);
  assert.deepEqual(deployedResources(plan()).length, 0); assert.deepEqual(deployedResources(live).map(r => r.jobId), ['j1', 'j9']);
  // Pipeline ETL from bundle: Pipeline type, pipeline page link, Run starting an update; Deploy and Destroy count the pipelines.
  const withEtl = plan({validateOnly: false, deployedAt: '2026-11-02T12:00:00Z', resources: [{key: 'etl', kind: 'pipeline', name: '[dev ana] ETL', action: 'unchanged', jobId: null, pipelineId: 'p1', file: 'resources/etl.pipeline.yml', fileId: 'f3'}, {key: 'novo', kind: 'pipeline', name: 'Novo', action: 'create', jobId: null, pipelineId: null, file: 'resources/novo.pipeline.yml', fileId: 'f4'}, {key: 'carga', kind: 'job', name: 'Carga', action: 'update', jobId: 'j1', file: 'resources/carga.job.yml', fileId: 'f2'}]});
  html = bundleDialog({...ready, plan: withEtl});
  assert.match(html, /<span class="bundle-kind">Pipeline<\/span><a class="bundle-resource-name" href="#\/jobs-and-pipelines\?pipeline=p1"/);
  assert.match(html, /data-a="bundleRun" data-id="p1" data-kind="pipeline" aria-label="Start an update of \[dev ana\] ETL"/); assert.match(html, /data-a="bundleRun" data-id="j1" data-kind="job"/);
  assert.doesNotMatch(html, /data-id="null"/, 'pipeline not yet implanted has no Run');
  assert.deepEqual(deployedResources(withEtl).map(r => r.key), ['etl', 'carga']);
  html = bundleDialog({...ready, plan: withEtl, view: 'confirm'});
  assert.match(html, /1 job will be updated/); assert.match(html, /1 ETL pipeline will be created/); assert.match(html, /1 ETL pipeline stays as it is/);
  html = bundleDialog({...ready, plan: withEtl, view: 'destroy'});
  assert.match(html, /<li><span class="bundle-kind">Pipeline<\/span>\[dev ana\] ETL<\/li><li><span class="bundle-kind">Job<\/span>Carga<\/li>/);
  const withDashboard = plan({resources: [{key: 'resumo', kind: 'dashboard', name: 'Resumo', action: 'update', jobId: null, dashboardId: 'd1'}]});
  valid('BundleDeployment', withDashboard);
  html = bundleDialog({...ready, plan: withDashboard});
  assert.match(html, /bundle-kind">Dashboard</);
  assert.ok(html.includes('href="#/dashboards?id=d1&mode=draft"'));
  assert.doesNotMatch(html, /bundleRun/);
  assert.match(bundleDialog({...ready, plan: withDashboard, view: 'confirm'}), /1 dashboard will be updated/);
  // Add › New ETL pipeline: Name, Use personal schema, catalog and schema, language; Add and deploy.
  html = bundleDialog({...ready, view: 'addEtl', draft: {pipelineName: 'Vendas', catalog: '', personalSchema: true, language: 'sql'}, catalogs: ['vendas']});
  assert.match(html, /New ETL pipeline/); assert.match(html, /Name<input name="pipelineName"[^>]*value="Vendas"/); assert.match(html, /data-submit="bundleAddEtlSubmit"/);
  assert.match(html, /name="personalSchema" value="yes" data-in="bundleDraft" checked/); assert.match(html, /name="language" value="sql" data-in="bundleDraft" checked/);
  assert.match(html, /type="submit" class="btn primary" disabled[^>]*>Add and deploy/, 'no catalog, Add and deploy off');
  html = bundleDialog({...ready, view: 'addEtl', draft: {pipelineName: 'Vendas', catalog: 'vendas', personalSchema: false, schema: '', language: 'python'}, catalogs: ['vendas'], schemas: ['bronze']});
  assert.match(html, /Default schema<select name="schema"/); assert.match(html, /type="submit" class="btn primary" disabled/, 'without schema (and without personal schema), off');
  html = bundleDialog({...ready, view: 'addEtl', draft: {pipelineName: 'Vendas', catalog: 'vendas', personalSchema: false, schema: 'bronze', language: 'python'}, catalogs: ['vendas'], schemas: ['bronze']});
  assert.match(html, /type="submit" class="btn primary">Add and deploy/); assert.match(html, /<option value="bronze" selected>/);
  // Add › Add existing pipeline: the pipeline and the three update modes.
  html = bundleDialog({...ready, view: 'addExistingPipeline', draft: {pipelineId: 'p5', update: 'development'}, jobs: [{id: 'p5', name: 'Resumo'}]});
  assert.match(html, /Add existing pipeline/); assert.match(html, /Pipeline<select name="pipelineId"/); assert.match(html, /<option value="p5" selected>Resumo<\/option>/);
  assert.match(html, /value="development" data-in="bundleDraft" checked/); assert.match(html, /Your development deploys update this pipeline/); assert.match(html, /type="submit" class="btn primary">Add pipeline/);
  assert.match(bundleDialog({...ready, view: 'addExistingPipeline', draft: {}, jobs: []}), /No other ETL pipelines are shared with you/);
  // Add › New job definition ("Create job definition": Job name, Create) and Add existing job (job and the three update modes).
  html = bundleDialog({...ready, view: 'addJob', draft: {jobName: 'Carga'}});
  assert.match(html, /Create job definition/); assert.match(html, /Job name<input name="jobName"[^>]*value="Carga"/); assert.match(html, /data-submit="bundleAddJobSubmit"/); assert.match(html, />Create<\/button>/);
  html = bundleDialog({...ready, view: 'addExisting', draft: {jobId: '', update: 'production'}, jobs: [{id: 'j5', name: 'Relatório'}]});
  assert.match(html, /Add existing job/); assert.match(html, /Job<select name="jobId"/); assert.match(html, /<option value="j5">Relatório<\/option>/);
  for (const text of ['Update on production deploys', 'Update on development deploys', '(Advanced) Don&#39;t update']) assert.ok(html.includes(text), text);
  assert.match(html, /value="production" data-in="bundleDraft" checked/); assert.match(html, /type="submit" class="btn primary" disabled/, 'no job chosen, add job off');
  html = bundleDialog({...ready, view: 'addExisting', draft: {jobId: 'j5', update: 'none'}, jobs: [{id: 'j5', name: 'Relatório'}]});
  assert.match(html, /<option value="j5" selected>/); assert.match(html, /value="none" data-in="bundleDraft" checked/); assert.match(html, /type="submit" class="btn primary">Add job/);
  assert.match(bundleDialog({...ready, view: 'addExisting', draft: {}, jobs: []}), /No other jobs are shared with you/);
  assert.match(bundleDialog({...ready, view: 'addExisting', draft: {}, jobs: 'loading'}), /Loading jobs/);
  // Project output: Each operation writes what the server responded; Deploy leaves the plan as deployed.
  const o = {output: []};
  writeOutput(o, 'Deploying bundle vendas_etl to prod…');
  outputOf(o, {operation: 'deploy', target: 'prod', resources: [{key: 'carga', name: 'Carga', action: 'create'}, {key: 'velho', name: 'Velho', action: 'delete'}]});
  writeOutput(o, 'Error: datacube.yml: line 3', 'error');
  assert.deepEqual(o.output.map(l => l.text), ['Deploying bundle vendas_etl to prod…', 'Created job Carga', 'Deleted job Velho', 'Deployment complete!', 'Error: datacube.yml: line 3']);
  outputOf(o, {operation: 'deploy', target: 'dev', resources: [{key: 'etl', kind: 'pipeline', name: 'ETL', action: 'update'}, {key: 'x', kind: 'pipeline', name: 'X', action: 'create'}]});
  assert.deepEqual(o.output.slice(-3).map(l => l.text), ['Updated pipeline ETL', 'Created pipeline X', 'Deployment complete!']);
  outputOf(o, {operation: 'destroy', target: 'dev', resources: [{key: 'carga', name: '[dev ana] Carga', action: 'delete'}]});
  assert.equal(o.output.at(-1).text, 'Destroy complete!');
  for (let n = 0; n < 250; n++) writeOutput(o, `linha ${n}`);
  assert.equal(o.output.length, 200, 'guard the last 200 lines');
  html = projectOutput([{at: '2026-11-02T12:00:00Z', text: 'Deployment complete!', level: 'info'}, {at: '2026-11-02T12:00:01Z', text: 'Error: <x>', level: 'error'}]);
  assert.match(html, /Project output/); assert.match(html, /role="log"/); assert.match(html, /bundle-log-error[^>]*><time[^>]*>[^<]*<\/time><span>Error: &lt;x&gt;/);
  assert.match(bundleDialog({...ready, output: [{at: '2026-11-02T12:00:00Z', text: 'Validation OK! 1 resource in dev.', level: 'info'}]}), /Project output[\s\S]*Validation OK!/);
  const after = deployedPlan(live);
  assert.deepEqual(after.resources.map(r => [r.key, r.action]), [['carga', 'unchanged']], 'after Deploy: all deployed, deleted is off the list');
  html = bundleDialog({status: 'error', title: 'vendas_etl', error: 'datacube.yml: line 3: Indent with spaces, not tabs.', fileHref: '#/editor?id=file-y1'});
  assert.match(html, /line 3: Indent with spaces/); assert.match(html, /Open datacube\.yml/);
  const page = readFileSync(new URL('../src/pages/workspace.js', import.meta.url), 'utf8');
  assert.match(page, /bundleButton\(item,u\.items\)/, 'Deployments button in folder header');
  // Each control of the panel has its action, and each action calls for the actual route.
  const actions = readFileSync(new URL('../src/actions/bundles.js', import.meta.url), 'utf8');
  for (const name of ['bundleAddMenu', 'bundleAddJobOpen', 'bundleAddExistingOpen', 'bundleAddExistingPipelineOpen', 'bundleAddEtlOpen', 'bundleDestroyOpen', 'bundleDestroy', 'bundleDeploy', 'bundleRun', 'bundleDraft', 'bundleAddJobSubmit', 'bundleAddExistingSubmit', 'bundleAddEtlSubmit', 'bundleCreateSubmit', 'bundleCreateNext', 'bundleCreateBack', 'bundleCreateOption']) assert.match(actions, new RegExp(`\\b${name}\\(`), name);
  for (const call of ['bundleApi.destroy(', 'bundleApi.addResource(', 'bundleApi.deploy(', 'bundleApi.create(', 'jobsApi.list()', 'declarativePipelines.list()', 'declarativePipelines.start(', 'catalogApi.listCatalogs()', 'catalogApi.listSchemas(']) assert.ok(actions.includes(call), call);
});

test('Workspace: without Legacy Alert (DAT-248 E6-22); a legacy alert that the installer did not convert appears as Alert', async () => {
  const {entryRow} = await import('../src/services/workspace-api.js');
  const ref = id => ({tenantId: 't', workspaceId: 'w', kind: 'alert', id, version: 'current'});
  const entry = (id, extra) => ({ref: ref(id), kind: 'alert', name: id, parent: {...ref('home'), kind: 'folder'}, ownerSubjectId: 'ana', revision: 1, classification: 'internal', ...extra});
  assert.equal(entryRow(entry('a1', {alertKind: 'legacy'})).type, 'Alert');
  assert.equal(entryRow(entry('a2', {alertKind: 'alert'})).type, 'Alert');
  assert.equal(entryRow(entry('a3', {})).type, 'Alert', 'old server without alertKind: Alert');
  valid('WorkspaceEntry', {...entry('a1', {alertKind: 'legacy'}), createdAt: '2026-11-02T12:00:00Z', updatedAt: '2026-11-02T12:00:00Z', path: '/Users/ana/a1', role: null});
  const filter = readFileSync(new URL('../src/overlays/workspace.js', import.meta.url), 'utf8');
  assert.doesNotMatch(filter, /Legacy Alert/, 'Type without Legacy Alerts');
  const menus = readFileSync(new URL('../src/components/workspace-menus.js', import.meta.url), 'utf8');
  assert.doesNotMatch(menus.match(/CREATE_TYPES=\[[^\]]*\]/)[0], /Legacy Alert/, 'Create without Legacy Alert');
  const {MORE_TYPES} = await import('../src/services/search-filters.js');
  assert.equal(MORE_TYPES.some(([label]) => /legacy/i.test(label)), false, 'Search and Discover without Legacy Alerts');
  for (const removed of ['Serving endpoint', 'Library']) assert.doesNotMatch(filter, new RegExp(`'${removed}'`), `${removed} removed from the project filter`);
});

// DAT-248 (WSP-02, round 4): the job page asks for the bundle that implanted the job; Disconnect from source and the edition that returns to the
// YAML (person's own development) go with If-Match of the job review and Idempotency-Key; the answers follow the contract.
test('bundle: Job link, Disconnect from source and edit returned to YAML by real routes', async () => {
  const bundle = await import('../src/services/bundle-api.js');
  const calls = [], bundleLink = {folderId: 'b1', name: 'vendas_etl', target: 'dev', mode: 'development', resourceKey: 'carga', file: 'resources/carga.job.yml', fileId: 'f2', editMode: 'UI_LOCKED', writesYaml: true, deployedAt: '2026-11-02T12:00:00Z'};
  const fileRef = {tenantId: 't', workspaceId: 'w', kind: 'file', id: 'f2', version: '4'};
  const yamlFile = {ref: fileRef, asset: {ref: fileRef, parent: null, kind: 'file', name: 'carga.job.yml', ownerSubjectId: 'ana', classification: 'internal', revision: 4}, content: 'resources: {}\n', contentType: 'text/yaml', revision: 4};
  globalThis.fetch = async (path, init = {}) => {
    calls.push({path, method: init.method || 'GET', body: init.body ?? null, key: init.headers?.['Idempotency-Key'] ?? null, etag: init.headers?.['If-Match'] ?? null});
    const answer = path.endsWith('/yaml') ? {link: {jobId: 'j1', bundle: bundleLink}, file: yamlFile, changed: true} : {jobId: 'j1', bundle: path.endsWith('/disconnect') ? {...bundleLink, editMode: 'EDITABLE', writesYaml: false} : bundleLink};
    return {ok: true, status: 200, json: async () => answer, headers: {get: () => null}};
  };
  const link = await bundle.bundleApi.jobLink('j1');
  valid('BundleJobLink', link);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, calls.at(-1).etag], ['/v1/bundles/jobs/j1', 'GET', null]);
  const loose = await bundle.bundleApi.disconnect('j1', 7);
  valid('BundleJobLink', loose);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, calls.at(-1).body, calls.at(-1).etag, typeof calls.at(-1).key, loose.bundle.editMode], ['/v1/bundles/jobs/j1/disconnect', 'POST', null, '"7"', 'string', 'EDITABLE']);
  const back = await bundle.bundleApi.writeJobYaml('j1', 8);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, calls.at(-1).etag, typeof calls.at(-1).key, back.changed], ['/v1/bundles/jobs/j1/yaml', 'POST', '"8"', 'string', true]);
  valid('BundleJobLink', back.link);
  await assert.rejects(() => bundle.bundleApi.disconnect('j1', 0), /datacube\.yml changed|changed/);
  const actions = readFileSync(new URL('../src/actions/job-details.js', import.meta.url), 'utf8');
  assert.match(actions, /await toBundle\(u,record,done\)/, 'each job recording passes the edition returned to YAML');
  assert.match(readFileSync(new URL('../src/actions/job-config.js', import.meta.url), 'utf8'), /jobToBundle\(u, null, phrase\('Tags saved'\)\)/, 'tags also');
});
