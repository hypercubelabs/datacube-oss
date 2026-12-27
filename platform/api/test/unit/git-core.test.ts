// Git core (DAT-248, WSP-01) against the actual Git: hash and tree equal to Git's, read and mounted package, ls-remote, shallow search and
// push by `git http-backend` in HTTPS behind the CONNECT gateway. Abuses: URL out of the rule, wrong credentials, path that would escape
// folder, too large package and credential never in URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { encodeCommit, encodeTree, objectId, parseTree, safeEntryName, signature, ZERO_SHA } from '../../src/git/objects.ts';
import { applyDelta, buildPack, parsePack } from '../../src/git/pack.ts';
import { fetchSnapshot, listRefs, push, remoteUrl, GitRemoteError } from '../../src/git/transport.ts';
import { startGitServer, GIT_HOST } from '../fixtures/git-server.ts';

const auth = { username: 'ana', token: 'tok-SECRET-1234567890' };
const limits = { maxObjects: 100, maxObjectBytes: 1 << 20, maxTotalBytes: 1 << 22 };

test('hash, tree and commit in Git format', () => {
  assert.equal(objectId('blob', Buffer.from('hello\n')), execFileSync('git', ['hash-object', '--stdin'], { input: 'hello\n', encoding: 'utf8' }).trim());
  const blob = objectId('blob', Buffer.from('x')), tree = encodeTree([{ mode: '100644', name: 'b', sha: blob }, { mode: '40000', name: 'a', sha: objectId('tree', Buffer.alloc(0)) }, { mode: '100644', name: 'a.txt', sha: blob }]);
  assert.deepEqual(parseTree(tree).map(e => e.name), ['a.txt', 'a', 'b']);
  const commit = encodeCommit({ tree: objectId('tree', tree), parents: [], author: signature('Ana', 'ana@example.invalid', new Date(0)), committer: signature('Ana <x>', 'ana@example.invalid', new Date(0)), message: 'm' });
  assert.match(commit.toString(), /^tree [0-9a-f]{40}\nauthor Ana <ana@example.invalid> 0 \+0000\ncommitter Ana x <ana@example.invalid> 0 \+0000\n\nm\n$/);
  for (const bad of ['.git', '.GIT', '.git.', 'git~1', '..', '.', 'a/b', 'a\\b', 'a\u0000', '']) assert.equal(safeEntryName(bad), false, bad);
  for (const ok of ['.gitignore', 'notebook.py', 'Análise.sql']) assert.equal(safeEntryName(ok), true, ok);
});

test('package: mount, read, apply delta and refuse tampered or too large', () => {
  const objects = [{ type: 'blob' as const, body: Buffer.from('um') }, { type: 'blob' as const, body: Buffer.alloc(3000, 'a') }];
  const pack = buildPack(objects), read = parsePack(pack, limits);
  assert.equal(read.size, 2);
  assert.ok(read.has(objectId('blob', Buffer.from('um'))));
  const tampered = Buffer.from(pack); tampered[20] = tampered[20]! ^ 1;
  assert.throws(() => parsePack(tampered, limits));
  assert.throws(() => parsePack(pack, { ...limits, maxObjects: 1 }), /pack-limit/);
  assert.throws(() => parsePack(pack, { ...limits, maxObjectBytes: 100 }), /pack-limit/);
  // delta: copy 2 bytes from the base and insert "x"
  assert.equal(applyDelta(Buffer.from('ab'), Buffer.from([2, 3, 0x90, 2, 1, 0x78]), 10).toString(), 'abx');
  assert.throws(() => applyDelta(Buffer.from('ab'), Buffer.from([2, 3, 0x90, 9, 1, 0x78]), 10));
  // REF_DELTA whose base is not in the package (fine package) is refused
  const head = Buffer.alloc(12); head.write('PACK', 0, 'latin1'); head.writeUInt32BE(2, 4); head.writeUInt32BE(1, 8);
  const delta = Buffer.from([2, 3, 0x90, 2, 1, 0x78]);
  const body = Buffer.concat([head, Buffer.from([0x70 | delta.length]), Buffer.alloc(20, 7), deflateSync(delta)]);
  assert.throws(() => parsePack(Buffer.concat([body, createHash('sha1').update(body).digest()]), limits), /thin-pack/);
});

test('Repository URL: https only, host released, no credentials, port, IP, Query or "..."', () => {
  assert.equal(remoteUrl(`https://${GIT_HOST}/org/repo.git`, [GIT_HOST]).hostname, GIT_HOST);
  for (const bad of [`http://${GIT_HOST}/org/repo.git`, `https://ana:tok@${GIT_HOST}/org/repo.git`, `https://tok@${GIT_HOST}/org/repo.git`, `https://${GIT_HOST}:8443/org/repo.git`, 'https://127.0.0.1/org/repo.git', 'https://[::1]/org/repo.git',
    `https://${GIT_HOST}/org/repo.git?x=1`, `https://${GIT_HOST}/repo.git`, `https://${GIT_HOST}/org/../repo.git`, 'https://outro.example.invalid/org/repo.git', `ssh://${GIT_HOST}/org/repo.git`, `file:///etc/org/repo`])
    assert.throws(() => remoteUrl(bad, [GIT_HOST]), GitRemoteError, bad);
});

test('ls-remote, shallow search and push against git http-backend', async t => {
  const server = await startGitServer({ auth });
  t.after(() => server.close());
  server.repo('demo', { 'README.md': '# Demo\n', 'src/etl.py': '# Datacube notebook source\nprint(1)\n', 'bin/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]) }, { branches: { dev: { 'src/dev.sql': 'SELECT 1' } } });
  const url = remoteUrl(server.url('demo'), server.network.hosts);
  await assert.rejects(listRefs(server.network, url, null), (e: GitRemoteError) => e.failure === 'auth');
  await assert.rejects(listRefs(server.network, url, { ...auth, token: 'errado' }), (e: GitRemoteError) => e.failure === 'auth');
  await assert.rejects(listRefs(server.network, remoteUrl(server.url('nao-existe'), server.network.hosts), auth), (e: GitRemoteError) => e.failure === 'not_found');
  const refs = await listRefs(server.network, url, auth);
  assert.equal(refs.head, 'refs/heads/main');
  assert.deepEqual([...refs.refs.keys()].filter(r => r.startsWith('refs/heads/')).sort(), ['refs/heads/dev', 'refs/heads/main']);
  const main = refs.refs.get('refs/heads/main')!;
  const snap = await fetchSnapshot(server.network, url, auth, refs, main);
  assert.deepEqual([...snap.files.keys()].sort(), ['README.md', 'bin/logo.png', 'src/etl.py']);
  assert.equal(snap.files.get('README.md')!.content!.toString(), '# Demo\n');
  assert.equal(snap.trees.get('src'), server.git('demo', 'rev-parse', 'main:src'));
  // new commit: swaps README and adds a file in src
  const readme = Buffer.from('# Demo\n\nNovo\n'), added = Buffer.from('x = 1\n');
  const srcTree = encodeTree([...parseTree(execFileSync('git', ['cat-file', 'tree', 'main:src'], { cwd: server.root + '/repos/org/demo.git' })), { mode: '100644', name: 'novo.py', sha: objectId('blob', added) }]);
  const root = encodeTree([{ mode: '100644', name: 'README.md', sha: objectId('blob', readme) }, { mode: '40000', name: 'bin', sha: snap.trees.get('bin')! }, { mode: '40000', name: 'src', sha: objectId('tree', srcTree) }]);
  const commit = encodeCommit({ tree: objectId('tree', root), parents: [main], author: signature('Ana', 'ana@example.invalid', new Date()), committer: signature('Ana', 'ana@example.invalid', new Date()), message: 'Muda o README' });
  const pack = buildPack([{ type: 'blob', body: readme }, { type: 'blob', body: added }, { type: 'tree', body: srcTree }, { type: 'tree', body: root }, { type: 'commit', body: commit }]);
  await assert.rejects(push(server.network, url, { ...auth, token: 'errado' }, 'refs/heads/main', main, objectId('commit', commit), pack), (e: GitRemoteError) => e.failure === 'auth');
  await push(server.network, url, auth, 'refs/heads/main', main, objectId('commit', commit), pack);
  assert.equal(server.git('demo', 'rev-parse', 'main'), objectId('commit', commit));
  assert.equal(server.git('demo', 'show', 'main:README.md'), '# Demo\n\nNovo');
  server.git('demo', 'fsck', '--strict');
  // push with old base (other person already sent) is rejected by server
  await assert.rejects(push(server.network, url, auth, 'refs/heads/main', main, objectId('commit', commit), pack), (e: GitRemoteError) => e.failure === 'rejected' || e.failure === 'protocol');
  // new branch from commit
  await push(server.network, url, auth, 'refs/heads/feature', ZERO_SHA, objectId('commit', commit), buildPack([]));
  assert.equal(server.git('demo', 'rev-parse', 'feature'), objectId('commit', commit));
  // the credentials only goes in the header
  assert.ok(server.requests.length > 5);
  for (const r of server.requests) assert.ok(!r.path.includes(auth.token) && !r.path.includes('ana:'), r.path);
});

test('repository with input ".git" or "..." in the tree is refused whole; package larger than the limit also', async t => {
  const server = await startGitServer({ auth, anonymousRead: true });
  t.after(() => server.close());
  server.repo('evil', { 'ok.txt': 'ok' });
  const bare = server.root + '/repos/org/evil.git', blob = server.git('evil', 'rev-parse', 'main:ok.txt');
  for (const name of ['.git', '..']) {
    const tree = execFileSync('git', ['mktree'], { cwd: bare, input: `100644 blob ${blob}\tok.txt\n040000 tree ${execFileSync('git', ['mktree'], { cwd: bare, input: `100644 blob ${blob}\thooks-post-checkout\n`, encoding: 'utf8' }).trim()}\t${name}\n`, encoding: 'utf8' }).trim();
    const commit = execFileSync('git', ['commit-tree', tree, '-m', 'evil'], { cwd: bare, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' } }).trim();
    server.git('evil', 'update-ref', `refs/heads/evil-${name === '..' ? 'dots' : 'git'}`, commit);
  }
  const url = remoteUrl(server.url('evil'), server.network.hosts), refs = await listRefs(server.network, url, null);
  for (const branch of ['evil-git', 'evil-dots']) await assert.rejects(fetchSnapshot(server.network, url, null, refs, refs.refs.get(`refs/heads/${branch}`)!), (e: GitRemoteError) => e.failure === 'unsafe_path', branch);
  const small = { ...server.network, limits: { maxResponseBytes: 64 } };
  await assert.rejects(fetchSnapshot(small, url, null, refs, refs.refs.get('refs/heads/main')!), (e: GitRemoteError) => e.failure === 'too_large');
});
