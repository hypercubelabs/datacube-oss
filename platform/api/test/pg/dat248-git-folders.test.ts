// DAT-248 (WSP-01, WSP-07, SQL-09): Git folders from end to end against a repository served in the test itself (git http-backend in HTTPS, behind
// a CONNECT gateway): accreditation per person in the vault, clone, changes, Commit & Push, Pull with and without conflict, branches, reset.
// Abuse: never in response token, database (outside the vault), audit, receipt, URL or commit; only https without URL credentials; host out of the list;
// forbidden path in repository; too large repository; other person, other tenant, no login.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';
import { startGitServer } from '../fixtures/git-server.ts';

const TOKEN = 'ghp_teste_' + randomBytes(12).toString('hex');
const NOTEBOOK = '# Datacube notebook source\nprint(1)\n\n# COMMAND ----------\n\n# MAGIC %md\n# MAGIC # Título\n';
const QUERY = JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: { language_info: { name: 'sql' } }, cells: [{ cell_type: 'code', id: 'q', metadata: {}, source: 'SELECT 1 AS um', execution_count: null, outputs: [] }] });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0xff, 0x00, 0x10]);

test('pasta Git: credencial, clone, commit, pull, conflito, branches, reset e abusos (DAT-248 WSP-01, WSP-07, SQL-09)', async () => {
  const server = await startGitServer({ auth: { username: 'ana-git', token: TOKEN } });
  server.repo('analytics', { 'etl.py': NOTEBOOK, 'report.dbquery.ipynb': QUERY, 'README.md': '# Analytics\n', 'src/util.py': 'def f():\n    return 1\n', 'assets/logo.png': PNG },
    { branches: { dev: { 'dev.txt': 'só no dev\n' } } });
  const big: Record<string, string> = {};
  for (let n = 0; n < 45; n++) big[`f${n}.txt`] = `${n}\n`;
  server.repo('big', big);
  server.repo('evil', { 'ok.txt': 'ok' });
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), gitNetwork: { ...server.network, limits: { maxFiles: 40 } } };
  const w = await dat100World(extra);
  try {
    const reposHome = await w.app.withTenant(A, async s => (await s.query<{ asset_id: string }>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role='repos_home' AND owner_subject_id='ana'", [A, WS])).rows[0]!.asset_id);
    const root = (await w.call('GET', '/v1/workspace')).json().root.ref.id;
    const top = (await w.call('GET', `/v1/folders/${root}/items`)).json().items;
    const repos = top.find((e: any) => e.role === 'repos');
    assert.equal(repos?.name, 'Repos', 'System repos folder in root');
    assert.deepEqual((await w.call('GET', `/v1/folders/${repos.ref.id}/items`)).json().items.map((e: any) => [e.name, e.role]), [['ana@example.invalid', 'repos_home']]);
    assert.equal((await w.call('POST', '/v1/folders', { name: 'solta', parent: repos.ref })).statusCode, 404, 'nothing loose directly in /Repos (read only)');
    const clone = (name: string, extraBody: Record<string, unknown> = {}, who = 'ana', headers: Record<string, string> = {}) =>
      w.call('POST', '/v1/git-folders', { url: server.url(name), provider: 'gitHub', parentId: reposHome, name, ...extraBody }, who, headers);

    // Private repository without credentials: the provider requests login and the message leads to Linked accounts. Nothing is created.
    let r = await clone('analytics');
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /Linked accounts/);
    assert.deepEqual((await w.call('GET', `/v1/folders/${reposHome}/items`)).json().items, []);

    // Credential: Only the person, token encrypted in the vault, never comes back.
    assert.equal((await w.call('GET', '/v1/git-credentials', undefined, null)).statusCode, 401);
    r = await w.call('POST', '/v1/git-credentials', { provider: 'gitHub', username: 'ana-git', token: 'errado' }, 'ana', { 'idempotency-key': 'cred-1' });
    assert.equal(r.statusCode, 201, r.body); assert.ok(!r.body.includes('errado'));
    let credential = r.json();
    assert.deepEqual([credential.provider, credential.username, credential.isDefault, 'token' in credential], ['gitHub', 'ana-git', true, false]);
    assert.equal((await w.call('POST', '/v1/git-credentials', { provider: 'gitHub', username: 'ana-git', token: 'errado' }, 'ana', { 'idempotency-key': 'cred-1' })).json().id, credential.id, 'replay');
    assert.equal((await w.call('POST', '/v1/git-credentials', { provider: 'gitHub', username: 'x', token: 'com espaço' })).statusCode, 400);
    assert.equal((await w.call('POST', '/v1/git-credentials', { provider: 'svn', username: 'x', token: 'y' })).statusCode, 400);
    r = await clone('analytics');
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /rejected your credential/);
    assert.deepEqual((await w.call('GET', '/v1/git-credentials', undefined, 'bob')).json().items, [], 'bob doesn\'t see the ana\'s credentials');
    assert.equal((await w.call('PATCH', `/v1/git-credentials/${credential.id}`, { token: TOKEN }, 'bob', { 'if-match': `"${credential.revision}"` })).statusCode, 404);
    assert.equal((await w.call('PATCH', `/v1/git-credentials/${credential.id}`, { token: TOKEN }, 'ana', { 'if-match': `"${credential.revision}"` }, B)).statusCode, 404, 'other tenant');
    assert.equal((await w.call('PATCH', `/v1/git-credentials/${credential.id}`, { token: TOKEN }, 'ana', { 'if-match': '"9"' })).statusCode, 409);
    r = await w.call('PATCH', `/v1/git-credentials/${credential.id}`, { token: TOKEN }, 'ana', { 'if-match': `"${credential.revision}"` });
    assert.equal(r.statusCode, 200, r.body); assert.ok(!r.body.includes(TOKEN)); credential = r.json();

    // URL: https only, no credentials, no port; host outside the operator list.
    for (const url of [`http://git.datacube.test/org/analytics.git`, `https://ana-git:${TOKEN}@git.datacube.test/org/analytics.git`, 'https://git.datacube.test:8443/org/analytics.git', 'https://git.datacube.test/org/../analytics.git', 'file:///etc/passwd']) {
      r = await clone('analytics', { url });
      assert.ok([400].includes(r.statusCode), `${url}: ${r.statusCode} ${r.body}`); assert.ok(!r.body.includes(TOKEN));
    }
    r = await clone('analytics', { url: 'https://github.com/org/analytics.git' });
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /administrator to enable it/);
    assert.equal((await clone('nao-existe')).statusCode, 404);
    assert.equal((await clone('big')).statusCode, 422, 'overruns file limit');
    assert.equal((await clone('analytics', {}, 'bob')).statusCode, 404, 'bob does not read the ana folder');

    // Repository with forbidden path (.git, ..): refused whole, not imported.
    const bare = `${server.root}/repos/org/evil.git`, blob = server.git('evil', 'rev-parse', 'main:ok.txt');
    const inner = execFileSync('git', ['mktree'], { cwd: bare, input: `100644 blob ${blob}\tpost-checkout\n`, encoding: 'utf8' }).trim();
    const evilTree = execFileSync('git', ['mktree'], { cwd: bare, input: `100644 blob ${blob}\tok.txt\n040000 tree ${inner}\t.git\n`, encoding: 'utf8' }).trim();
    const evilCommit = execFileSync('git', ['commit-tree', evilTree, '-m', 'evil'], { cwd: bare, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' } }).trim();
    server.git('evil', 'update-ref', 'refs/heads/main', evilCommit);
    r = await clone('evil');
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /forbidden path/);
    assert.deepEqual((await w.call('GET', `/v1/folders/${reposHome}/items`)).json().items, []);

    // Real clone: notebook, query and files have seen items; binary is only in the repository.
    r = await clone('analytics', {}, 'ana', { 'idempotency-key': 'clone-1' });
    assert.equal(r.statusCode, 201, r.body);
    let folder = r.json();
    const mainSha = server.git('analytics', 'rev-parse', 'main').trim();
    assert.deepEqual([folder.branch, folder.head.sha, folder.head.message, folder.changes, folder.repositoryOnly, folder.canWrite, folder.credential.username, folder.path],
      ['main', mainSha, 'Initial commit', [], ['assets/logo.png'], true, 'ana-git', '/Repos/ana@example.invalid/analytics']);
    assert.equal((await clone('analytics', {}, 'ana', { 'idempotency-key': 'clone-1' })).json().id, folder.id, 'clone replay');
    const items = async (id: string) => Object.fromEntries((await w.call('GET', `/v1/folders/${id}/items`)).json().items.map((e: any) => [e.name, e]));
    let top2 = await items(folder.id);
    assert.deepEqual(Object.keys(top2).sort(), ['README.md', 'etl', 'report', 'src'], 'binary only folder is only in repository (listed in repositoryOnly)');
    assert.deepEqual([top2.etl.kind, top2.report.kind, top2['README.md'].kind, top2.src.kind], ['notebook', 'query', 'file', 'folder']);
    assert.equal((await items(top2.src.ref.id))['util.py'].kind, 'file', 'py without notebook header is file, as in reference');
    const entry = (await items(reposHome)).analytics;
    assert.deepEqual(entry.gitFolder, { provider: 'gitHub', url: server.url('analytics'), branch: 'main' }, 'WorkspaceEntry marca a pasta Git (filtro Type › Git folder)');
    assert.equal((await clone('dentro', { parentId: folder.id, url: server.url('analytics') })).statusCode, 409, 'Git folder inside Git folder');

    // The credentials only travels in the Authorization header; never on the way.
    assert.ok(server.requests.length > 0 && server.requests.every(q => !q.path.includes(TOKEN) && !q.path.includes('ana-git')));
    assert.ok(server.requests.some(q => q.authorization === `Basic ${Buffer.from(`ana-git:${TOKEN}`).toString('base64')}`));

    // Reading by someone else, another tenant, no login.
    assert.equal((await w.call('GET', `/v1/git-folders/${folder.id}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', `/v1/git-folders/${folder.id}`, undefined, 'ana', {}, B)).statusCode, 404);
    assert.equal((await w.call('GET', `/v1/git-folders/${folder.id}`, undefined, null)).statusCode, 401);

    // Local changes: edited notebook, new file, query changed (SQL-09) and deleted file.
    const nb = (await w.call('GET', `/v1/notebooks/${top2.etl.ref.id}`)).json();
    r = await w.call('PUT', `/v1/notebooks/${nb.ref.id}`, { cells: [...nb.cells, { id: 'novo', kind: 'code', language: 'python', source: 'print(2)' }] }, 'ana', { 'if-match': `"${nb.revision}"` });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await w.call('POST', '/v1/files', { name: 'novo.txt', parentId: folder.id, content: 'arquivo novo\n' })).statusCode, 201);
    const query = (await w.call('GET', `/v1/queries/${top2.report.ref.id}`)).json();
    r = await w.call('POST', `/v1/queries/${query.ref.id}/versions`, { queryId: query.ref.id, dialect: query.dialect, sql: 'SELECT 2 AS dois', parameters: null, datasets: query.datasets }, 'ana', { 'if-match': `"${query.revision}"` });
    assert.equal(r.statusCode, 201, r.body);
    const readme = top2['README.md'];
    assert.equal((await w.call('POST', `/v1/assets/${readme.ref.id}/trash`, undefined, 'ana')).statusCode, 200);
    folder = (await w.call('GET', `/v1/git-folders/${folder.id}`)).json();
    assert.deepEqual(folder.changes.map((c: any) => [c.path, c.change, c.kind]), [['README.md', 'deleted', 'file'], ['etl.py', 'modified', 'notebook'], ['novo.txt', 'added', 'file'], ['report.dbquery.ipynb', 'modified', 'query']]);

    // SQL-09: query finds Git folder containing it; out of Git folder the list is empty.
    assert.deepEqual((await w.call('GET', `/v1/git-folders?containing=${query.ref.id}`)).json().items.map((f: any) => f.id), [folder.id]);
    assert.deepEqual((await w.call('GET', `/v1/git-folders?containing=${w.home}`)).json().items, []);
    assert.deepEqual((await w.call('GET', `/v1/git-folders?containing=${query.ref.id}`, undefined, 'bob')).json().items, []);

    // Commit & Push: If-Match, permission, author = credential user; binary back intact; the reference product format preserved.
    const commitBody = { message: 'Atualiza ETL e consulta', description: 'Feito pelo Datacube' };
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/commit`, commitBody, 'ana', { 'if-match': '"99"' })).statusCode, 409);
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/commit`, commitBody, 'ana')).statusCode, 400, 'without If-Match');
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/commit`, commitBody, 'bob', { 'if-match': `"${folder.revision}"` })).statusCode, 404);
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/commit`, { message: '  ' }, 'ana', { 'if-match': `"${folder.revision}"` })).statusCode, 400);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/commit`, commitBody, 'ana', { 'if-match': `"${folder.revision}"`, 'idempotency-key': 'commit-1' });
    assert.equal(r.statusCode, 200, r.body);
    let result = r.json();
    assert.equal(result.commit, server.git('analytics', 'rev-parse', 'main').trim());
    assert.deepEqual([result.folder.changes, result.folder.head.sha, r.headers.etag], [[], result.commit, `"${result.folder.revision}"`]);
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/commit`, commitBody, 'ana', { 'if-match': `"${folder.revision}"`, 'idempotency-key': 'commit-1' })).json().commit, result.commit, 'replay does not send again');
    assert.equal(server.git('analytics', 'log', '-1', '--format=%an|%s|%b', 'main').trim(), 'ana-git|Atualiza ETL e consulta|Feito pelo Datacube');
    assert.deepEqual(server.git('analytics', 'ls-tree', '-r', '--name-only', 'main').trim().split('\n').sort(), ['assets/logo.png', 'etl.py', 'novo.txt', 'report.dbquery.ipynb', 'src/util.py']);
    assert.ok(Buffer.from(execFileSync('git', ['cat-file', 'blob', 'main:assets/logo.png'], { cwd: bare.replace('evil', 'analytics') })).equals(PNG));
    const etl = server.git('analytics', 'show', 'main:etl.py');
    assert.match(etl, /^# Datacube notebook source\n/); assert.match(etl, /print\(2\)/);
    assert.equal(JSON.parse(server.git('analytics', 'show', 'main:report.dbquery.ipynb')).cells[0].source, 'SELECT 2 AS dois');
    assert.equal(server.git('analytics', 'rev-parse', 'main:src/util.py'), server.git('analytics', 'rev-parse', 'main~1:src/util.py'), 'file without change looks the same');
    server.git('analytics', 'fsck', '--strict');
    folder = result.folder;

    // Pull without conflict: the remote changes one file and creates another.
    server.commitRemote('analytics', 'main', { 'novo.txt': 'mudado no provedor\n', 'docs/guia.md': '# Guia\n' }, 'Mudança no provedor');
    r = await w.call('POST', `/v1/git-folders/${folder.id}/pull`, {}, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 200, r.body);
    result = r.json(); folder = result.folder;
    assert.deepEqual([result.conflicts, folder.changes, folder.head.message], [[], [], 'Mudança no provedor']);
    top2 = await items(folder.id);
    assert.equal((await w.call('GET', `/v1/files/${top2['novo.txt'].ref.id}`)).json().content, 'mudado no provedor\n');
    assert.equal((await items(top2.docs.ref.id))['guia.md'].kind, 'file');

    // Conflict: the same file changed here and in the provider. Nothing changes without choice; then Keep all current changes.
    const novo = (await w.call('GET', `/v1/files/${top2['novo.txt'].ref.id}`)).json();
    assert.equal((await w.call('PUT', `/v1/files/${novo.ref.id}`, { content: 'mudado aqui\n' }, 'ana', { 'if-match': `"${novo.revision}"` })).statusCode, 200);
    server.commitRemote('analytics', 'main', { 'novo.txt': 'mudado lá de novo\n', 'src/util.py': 'def f():\n    return 2\n' }, 'Outra mudança');
    r = await w.call('POST', `/v1/git-folders/${folder.id}/pull`, {}, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().conflicts, [{ path: 'novo.txt', kind: 'file' }]);
    assert.equal(r.json().folder.revision, folder.revision, 'nada aplicado');
    assert.equal((await w.call('GET', `/v1/files/${novo.ref.id}`)).json().content, 'mudado aqui\n');
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/commit`, { message: 'x' }, 'ana', { 'if-match': `"${folder.revision}"` })).statusCode, 409, 'remote ahead: Pull');
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/pull`, { strategy: 'merge' }, 'ana', { 'if-match': `"${folder.revision}"` })).statusCode, 400);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/pull`, { strategy: 'keep_current' }, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 200, r.body);
    folder = r.json().folder;
    assert.equal((await w.call('GET', `/v1/files/${novo.ref.id}`)).json().content, 'mudado aqui\n', 'keeps local change');
    assert.deepEqual(folder.changes.map((c: any) => c.path), ['novo.txt']);
    assert.equal((await w.call('GET', `/v1/files/${(await items(top2.src.ref.id))['util.py'].ref.id}`)).json().content, 'def f():\n    return 2\n', 'The rest of the remote has entered');

    // Take all incoming changes.
    server.commitRemote('analytics', 'main', { 'novo.txt': 'versão do provedor\n' }, 'Terceira');
    r = await w.call('POST', `/v1/git-folders/${folder.id}/pull`, { strategy: 'take_incoming' }, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 200, r.body); folder = r.json().folder;
    assert.equal((await w.call('GET', `/v1/files/${novo.ref.id}`)).json().content, 'versão do provedor\n');
    assert.deepEqual(folder.changes, []);

    // Branches: list, switch to dev, create feature from dev and send the new branch.
    r = await w.call('GET', `/v1/git-folders/${folder.id}/branches`);
    assert.deepEqual(r.json(), { branches: ['dev', 'main'], current: 'main', defaultBranch: 'main' });
    r = await w.call('POST', `/v1/git-folders/${folder.id}/checkout`, { branch: 'dev' }, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 200, r.body); folder = r.json().folder;
    assert.equal(folder.branch, 'dev'); top2 = await items(folder.id);
    assert.ok(top2['dev.txt'] && !top2['novo.txt'], 'dev tree');
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/checkout`, { branch: 'nao-existe' }, 'ana', { 'if-match': `"${folder.revision}"` })).statusCode, 404);
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/checkout`, { branch: '../x' }, 'ana', { 'if-match': `"${folder.revision}"` })).statusCode, 400);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/branches`, { name: 'feature/x', base: 'dev' }, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 200, r.body); folder = r.json().folder;
    assert.deepEqual([folder.branch, folder.branchPublished], ['feature/x', false]);
    assert.deepEqual((await w.call('GET', `/v1/git-folders/${folder.id}/branches`)).json().branches, ['dev', 'feature/x', 'main']);
    const devFile = (await w.call('GET', `/v1/files/${top2['dev.txt'].ref.id}`)).json();
    assert.equal((await w.call('PUT', `/v1/files/${devFile.ref.id}`, { content: 'na feature\n' }, 'ana', { 'if-match': `"${devFile.revision}"` })).statusCode, 200);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/commit`, { message: 'Primeiro commit da feature' }, 'ana', { 'if-match': `"${(await w.call('GET', `/v1/git-folders/${folder.id}`)).json().revision}"` });
    assert.equal(r.statusCode, 200, r.body); folder = r.json().folder;
    assert.equal(server.git('analytics', 'show', 'feature/x:dev.txt'), 'na feature', 'git output without final break');
    assert.equal(server.git('analytics', 'rev-parse', 'feature/x^').trim(), server.git('analytics', 'rev-parse', 'dev').trim(), 'feature born of dev');
    assert.equal(folder.branchPublished, true);

    // Reset: Discard the local change and return to the remote commit.
    assert.equal((await w.call('POST', '/v1/files', { name: 'rascunho.txt', parentId: folder.id, content: 'descartar' })).statusCode, 201);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/reset`, { branch: 'feature/x' }, 'ana', { 'if-match': `"${(await w.call('GET', `/v1/git-folders/${folder.id}`)).json().revision}"` });
    assert.equal(r.statusCode, 200, r.body); folder = r.json().folder;
    assert.deepEqual(folder.changes, []); assert.ok(!(await items(folder.id))['rascunho.txt']);

    // Those who read but do not write: do not operate the Git folder.
    await w.app.withTenant(A, async s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-git-read', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'folder', id: reposHome }, operations: ['read'] }));
    await w.app.withTenant(A, async s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-git-read-folder', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'folder', id: folder.id }, operations: ['read'] }));
    assert.equal((await w.call('POST', `/v1/git-folders/${folder.id}/pull`, {}, 'bob', { 'if-match': `"${folder.revision}"` })).statusCode, 403);

    // Remove the token from the token; the token is not in any table outside the vault (and there encrypted).
    const leaks = await w.app.withTenant(A, async s => ({
      credentials: (await s.query("SELECT 1 FROM fundacao.git_credentials c WHERE row_to_json(c)::text LIKE '%'||$1||'%'", [TOKEN])).rowCount,
      folders: (await s.query("SELECT 1 FROM fundacao.git_folders g WHERE row_to_json(g)::text LIKE '%'||$1||'%'", [TOKEN])).rowCount,
      audit: (await s.query("SELECT 1 FROM fundacao.audit a WHERE row_to_json(a)::text LIKE '%'||$1||'%'", [TOKEN])).rowCount,
      receipts: (await s.query("SELECT 1 FROM fundacao.idempotency i WHERE row_to_json(i)::text LIKE '%'||$1||'%'", [TOKEN])).rowCount,
      vault: (await s.query("SELECT 1 FROM fundacao.secrets x WHERE row_to_json(x)::text LIKE '%'||$1||'%'", [TOKEN])).rowCount,
      sealed: (await s.query("SELECT 1 FROM fundacao.secrets WHERE secret_id LIKE 'git.%'")).rowCount,
    }));
    assert.deepEqual(leaks, { credentials: 0, folders: 0, audit: 0, receipts: 0, vault: 0, sealed: leaks.sealed });
    assert.ok(leaks.sealed! >= 1);
    assert.ok(!server.git('analytics', 'log', '--all', '-p').includes(TOKEN), 'token out of history');
    r = await w.call('DELETE', `/v1/git-credentials/${credential.id}`, undefined, 'ana', { 'if-match': `"${credential.revision}"` });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual((await w.call('GET', '/v1/git-credentials')).json().items, []);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/commit`, { message: 'sem credencial' }, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 403, r.body);
  } finally {
    await w.close();
    await server.close();
  }
});

test('Git folder off operator and closed safe: 503 with motive (DAT-248 WSP-01)', async () => {
  const extra = { gitNetwork: null } as unknown as Parameters<typeof dat100World>[0];
  const w = await dat100World(extra);
  try {
    let r = await w.call('POST', '/v1/git-credentials', { provider: 'gitHub', username: 'ana', token: 'abc' });
    assert.equal(r.statusCode, 503); assert.match(r.json().message, /DATACUBE_SECRET_KEY/);
    r = await w.call('POST', '/v1/git-folders', { url: 'https://git.datacube.test/org/x.git', provider: 'gitHub', parentId: w.home, name: 'x' });
    assert.equal(r.statusCode, 503); assert.match(r.json().message, /disabled in this installation/);
    assert.equal((await w.call('GET', '/v1/git-folders/nao-existe')).statusCode, 404);
  } finally { await w.close(); }
});
