// DAT-272 (SET-03) Settings › Workspace admin › Development: "Git URL allow list permission" and "Git URL allow list", as in the reference,
// against a repository served in the test itself (git http-backend in HTTPS behind a CONNECT gateway). Only the administrator changes the list;
// URL with user, token or http is refused; restrict_all clone, pull and commit bar outside the list; restrict_write Commit & Push; only bar
// the comparison is prefix, without case differences. The refusal comes before any connection with the provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import { startGitServer } from '../fixtures/git-server.ts';
import { gitUrlAllowed } from '../../src/git/allowlist.ts';

const TOKEN = 'ghp_teste_' + randomBytes(12).toString('hex');
const workspace = { name: 'Acervo', defaultTimezone: 'UTC', queryLimits: { timeoutSeconds: 300, maxRows: 10000 }, trashRetentionDays: 30, creationPermissions: {} };

test('list prefix: no case difference, no joker', () => {
  assert.equal(gitUrlAllowed(['https://GitHub.com/Acervo'], 'https://github.com/acervo/etl.git'), true);
  assert.equal(gitUrlAllowed(['https://github.com/acervo/'], 'https://github.com/outro/etl.git'), false);
  assert.equal(gitUrlAllowed(['https://github.com/*'], 'https://github.com/acervo/etl.git'), false);
  assert.equal(gitUrlAllowed([], 'https://github.com/acervo/etl.git'), false);
});

test('Git URL allow list: only administrator changes; restrict_all and restrict_write in Git folders (DAT-272 SET-03)', async () => {
  const server = await startGitServer({ auth: { username: 'ana-git', token: TOKEN } });
  server.repo('analytics', { 'README.md': '# Analytics\n' });
  server.repo('outro', { 'README.md': '# Outro\n' });
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), gitNetwork: server.network };
  const w = await dat100World(extra);
  try {
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'admin-project', workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'project', id: WS }, operations: ['read', 'write'] }));
    const settings = async () => { const r = await w.call('GET', '/v1/workspace-settings', undefined, 'admin'); assert.equal(r.statusCode, 200, r.body); return r; };
    const put = async (body: Record<string, unknown>, who = 'admin') => w.call('PUT', '/v1/workspace-settings', { ...workspace, ...body }, who, { 'if-match': (await settings()).headers.etag as string });
    const first = (await settings()).json();
    assert.deepEqual([first.gitUrlAllowlistPermission, first.gitUrlAllowlist], ['disabled', []], 'default: no restriction');

    // List only with https prefixes, no user, token, Query or space; those who do not manage do not change.
    for (const bad of [`https://ana-git:${TOKEN}@git.datacube.test/org`, 'https://ana@git.datacube.test/org', 'http://git.datacube.test/org', 'https://git.datacube.test/org?x=1', 'git.datacube.test/org', 'https://git.datacube.test/o rg']) {
      const r = await put({ gitUrlAllowlistPermission: 'restrict_all', gitUrlAllowlist: [bad] });
      assert.equal(r.statusCode, 400, `${bad}: ${r.body}`); assert.ok(!r.body.includes(TOKEN));
    }
    assert.equal((await put({ gitUrlAllowlistPermission: 'restrict_all', gitUrlAllowlist: [] }, 'ana')).statusCode, 404, 'ana does not manage workspace');
    assert.equal((await put({ gitUrlAllowlistPermission: 'everything' })).statusCode, 400);

    // Ana's credentials and her Repos folder.
    assert.equal((await w.call('POST', '/v1/git-credentials', { provider: 'gitHub', username: 'ana-git', token: TOKEN }, 'ana', { 'idempotency-key': 'cred' })).statusCode, 201);
    const reposHome = await w.app.withTenant(A, async s => (await s.query<{ asset_id: string }>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role='repos_home' AND owner_subject_id='ana'", [A, WS])).rows[0]!.asset_id);
    const clone = (name: string) => w.call('POST', '/v1/git-folders', { url: server.url(name), provider: 'gitHub', parentId: reposHome, name }, 'ana');
    const prefix = server.url('analytics').replace(/\.git$/, '').replace('https://git.', 'https://GIT.').replace('/analytics', '/Analytics');

    // restrict_all: clone only of what is on the list (prefix with other capitals valley); the other repository is refused and nothing is created.
    let r = await put({ gitUrlAllowlistPermission: 'restrict_all', gitUrlAllowlist: [prefix] });
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual([r.json().gitUrlAllowlistPermission, r.json().gitUrlAllowlist], ['restrict_all', [prefix]]);
    r = await clone('outro');
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /Git URL allow list/);
    assert.deepEqual((await w.call('GET', `/v1/folders/${reposHome}/items`)).json().items, []);
    r = await clone('analytics');
    assert.equal(r.statusCode, 201, r.body);
    let folder = r.json();

    // The list changes (analytics exit): pull, branches and commit of the already cloned folder are now rejected.
    assert.equal((await put({ gitUrlAllowlist: ['https://git.datacube.test/org/outro'] })).statusCode, 200);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/pull`, {}, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /Git URL allow list/);
    assert.equal((await w.call('GET', `/v1/git-folders/${folder.id}/branches`)).statusCode, 403);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/commit`, { message: 'mudança' }, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /Commit & Push/);

    // restrict_write: Free clone, pull and branches; Commit & Push continues only for the list.
    assert.equal((await put({ gitUrlAllowlistPermission: 'restrict_write' })).statusCode, 200);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/pull`, {}, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 200, r.body); folder = r.json().folder;
    assert.equal((await w.call('GET', `/v1/git-folders/${folder.id}/branches`)).statusCode, 200);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/commit`, { message: 'mudança' }, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 403, r.body); assert.match(r.json().message, /Commit & Push/);

    // Off: commit goes from the list and reaches the following rule (nothing has changed to send).
    assert.equal((await put({ gitUrlAllowlistPermission: 'disabled' })).statusCode, 200);
    r = await w.call('POST', `/v1/git-folders/${folder.id}/commit`, { message: 'mudança' }, 'ana', { 'if-match': `"${folder.revision}"` });
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /no changes to commit/);
  } finally { await w.close(); await server.close(); }
});
