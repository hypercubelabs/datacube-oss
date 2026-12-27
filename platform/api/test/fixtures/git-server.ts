// Test Git Server (DAT-248, WSP-01): local repository served by Git's own `git http-backend`, in HTTPS with a CA generated in the
// test, behind an installation-like CONNECT gateway. Nothing exits the machine: no external network, no provider account.
import 'reflect-metadata';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { webcrypto } from 'node:crypto';
import { X509CertificateGenerator, BasicConstraintsExtension, KeyUsagesExtension, KeyUsageFlags, SubjectAlternativeNameExtension, cryptoProvider } from '@peculiar/x509';
import type { GitNetwork } from '../../src/git/transport.ts';

cryptoProvider.set(webcrypto as unknown as Crypto);
export const GIT_HOST = 'git.datacube.test';

async function certificate() {
  const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const generate = () => webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const ca = await generate(), leafKeys = await generate();
  const validity = { notBefore: new Date(Date.now() - 300_000), notAfter: new Date(Date.now() + 86400_000) };
  const caCert = await X509CertificateGenerator.createSelfSigned({ ...validity, name: 'CN=Datacube Git test CA', keys: ca as unknown as CryptoKeyPair, signingAlgorithm: alg,
    extensions: [new BasicConstraintsExtension(true, 0, true), new KeyUsagesExtension(KeyUsageFlags.keyCertSign, true)] });
  const leaf = await X509CertificateGenerator.create({ ...validity, subject: `CN=${GIT_HOST}`, issuer: 'CN=Datacube Git test CA', publicKey: leafKeys.publicKey as unknown as CryptoKey,
    signingKey: ca.privateKey as unknown as CryptoKey, signingAlgorithm: alg, extensions: [new BasicConstraintsExtension(false, undefined, true), new SubjectAlternativeNameExtension([{ type: 'dns', value: GIT_HOST }])] });
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', leafKeys.privateKey)).toString('base64');
  return { ca: caCert.toString('pem'), cert: leaf.toString('pem'), key: `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n` };
}

export interface GitTestServer {
  network: GitNetwork;
  root: string;
  url(repo: string): string;
  /** Requests received (method, query path and Authorization header) to check that the credentials only go in the header. */
  requests: { method: string; path: string; authorization: string | null }[];
  /** Create a naked repository with the files given in the main branch (and other optional branches). */
  repo(name: string, files: Record<string, string | Buffer>, options?: { branches?: Record<string, Record<string, string | Buffer>>; message?: string }): void;
  git(repo: string, ...args: string[]): string;
  /** Write files on a working clone and send (like someone else working directly on the provider). */
  commitRemote(name: string, branch: string, files: Record<string, string | Buffer | null>, message?: string): string;
  close(): Promise<void>;
}

const gitEnv = (home: string) => ({ ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), GIT_AUTHOR_NAME: 'Provider', GIT_AUTHOR_EMAIL: 'provider@example.invalid', GIT_COMMITTER_NAME: 'Provider', GIT_COMMITTER_EMAIL: 'provider@example.invalid', GIT_TERMINAL_PROMPT: '0' });

/** auth: user and token accepted; anonymousRead releases the reading without credentials (public repository). */
export async function startGitServer(options: { auth: { username: string; token: string }; anonymousRead?: boolean }): Promise<GitTestServer> {
  const root = mkdtempSync(join(tmpdir(), 'dc-git-')), home = join(root, '.home'), repos = join(root, 'repos');
  mkdirSync(home); mkdirSync(repos); writeFileSync(join(home, 'gitconfig'), '[init]\n\tdefaultBranch = main\n');
  const env = gitEnv(home), run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const requests: GitTestServer['requests'] = [];
  const { ca, cert, key } = await certificate();
  const expected = 'Basic ' + Buffer.from(`${options.auth.username}:${options.auth.token}`).toString('base64');
  const server = https.createServer({ cert, key }, (req, res) => {
    const url = new URL(req.url ?? '/', `https://${GIT_HOST}`);
    requests.push({ method: req.method ?? '', path: req.url ?? '', authorization: req.headers.authorization ?? null });
    const write = url.searchParams.get('service') === 'git-receive-pack' || url.pathname.endsWith('/git-receive-pack');
    if (req.headers.authorization !== expected && (write || !options.anonymousRead)) { res.writeHead(401, { 'www-authenticate': 'Basic realm="test"' }); res.end(); return; }
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const cgi = spawn('git', ['http-backend'], { env: { ...env, GIT_PROJECT_ROOT: repos, GIT_HTTP_EXPORT_ALL: '1', REMOTE_USER: options.auth.username, PATH_INFO: decodeURIComponent(url.pathname), REQUEST_METHOD: req.method ?? 'GET', QUERY_STRING: url.search.slice(1), CONTENT_TYPE: req.headers['content-type'] ?? '', CONTENT_LENGTH: String(body.length) } });
      const out: Buffer[] = [];
      cgi.stdout.on('data', c => out.push(c));
      cgi.stdin.end(body);
      cgi.on('close', () => {
        const all = Buffer.concat(out), split = all.indexOf('\r\n\r\n');
        const head = all.subarray(0, split).toString('latin1').split('\r\n'), headers: Record<string, string> = {};
        let status = 200;
        for (const line of head) { const i = line.indexOf(':'); const name = line.slice(0, i).toLowerCase(), value = line.slice(i + 1).trim(); if (name === 'status') status = Number(value.split(' ')[0]); else headers[name] = value; }
        res.writeHead(status, headers); res.end(all.subarray(split + 4));
      });
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const proxy = http.createServer((_req, res) => { res.writeHead(405); res.end(); });
  const sockets = new Set<net.Socket>();
  const track = (socket: net.Socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); };
  server.on('connection', track);
  proxy.on('connect', (req, client, head) => {
    track(client as net.Socket);
    if (req.url !== `${GIT_HOST}:443`) { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const upstream = net.connect(port, '127.0.0.1', () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) upstream.write(head); upstream.pipe(client); client.pipe(upstream); });
    track(upstream);
    upstream.on('error', () => client.destroy()); client.on('error', () => upstream.destroy());
    upstream.on('close', () => client.destroy()); client.on('close', () => upstream.destroy());
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const proxyPort = (proxy.address() as net.AddressInfo).port;
  const work = (name: string) => join(root, 'work', name);
  function writeFiles(dir: string, files: Record<string, string | Buffer | null>) {
    for (const [path, content] of Object.entries(files)) {
      const file = join(dir, path);
      if (content === null) { rmSync(file, { force: true }); continue; }
      mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content);
    }
  }
  const api: GitTestServer = {
    network: { proxy: `http://127.0.0.1:${proxyPort}`, hosts: [GIT_HOST], tls: { ca }, timeoutMs: 20000 },
    root, requests,
    url: repo => `https://${GIT_HOST}/org/${repo}.git`,
    repo(name, files, extra = {}) {
      const bare = join(repos, 'org', `${name}.git`);
      mkdirSync(bare, { recursive: true }); run(bare, 'init', '--bare', '-q', '-b', 'main');
      run(bare, 'config', 'uploadpack.allowReachableSHA1InWant', 'true'); run(bare, 'config', 'http.receivepack', 'true');
      const dir = work(name); mkdirSync(dir, { recursive: true }); run(dir, 'init', '-q', '-b', 'main');
      writeFiles(dir, files); run(dir, 'add', '-A'); run(dir, 'commit', '-q', '--allow-empty', '-m', extra.message ?? 'Initial commit');
      run(dir, 'remote', 'add', 'origin', bare); run(dir, 'push', '-q', 'origin', 'main');
      for (const [branch, branchFiles] of Object.entries(extra.branches ?? {})) {
        run(dir, 'checkout', '-q', '-b', branch, 'main'); writeFiles(dir, branchFiles); run(dir, 'add', '-A'); run(dir, 'commit', '-q', '-m', `Work on ${branch}`); run(dir, 'push', '-q', 'origin', branch); run(dir, 'checkout', '-q', 'main');
      }
    },
    git: (repo, ...args) => run(join(repos, 'org', `${repo}.git`), ...args),
    commitRemote(name, branch, files, message = 'Remote change') {
      const dir = work(name);
      run(dir, 'fetch', '-q', 'origin'); run(dir, 'checkout', '-q', '-B', branch, `origin/${branch}`);
      writeFiles(dir, files); run(dir, 'add', '-A'); run(dir, 'commit', '-q', '-m', message); run(dir, 'push', '-q', 'origin', `${branch}:${branch}`);
      return run(dir, 'rev-parse', 'HEAD');
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections(); proxy.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve())); await new Promise<void>(resolve => proxy.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
  return api;
}
