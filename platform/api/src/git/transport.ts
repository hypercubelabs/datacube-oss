// Git's HTTP protocol client (DAT-248, WSP-01): lists the references, searches for a commit (rare, depth 1) and sends the push.
// Only https, port 443, operator list exact host (DATACUBE_GIT_HOSTS), always by output gateway (DATACUBE_GIT_EGRESS_PROXY, CONNECT), no
// redirection, no URL credentials. The credentials only goes in the Authorization header and never appears in error, log or answer:
// The mistakes here only lead to the failure type.
import http from 'node:http';
import net from 'node:net';
import type tls from 'node:tls';
import { connectTunnel } from '../../../ai/router/src/tunnel.ts';
import { FLUSH, PktReader, pkt } from './pkt.ts';
import { GitFormatError, SHA, ZERO_SHA, parseCommit, parseTree, TREE_MODE } from './objects.ts';
import type { Commit } from './objects.ts';
import { PackLimitError, parsePack } from './pack.ts';
import type { GitObject, PackLimits } from './pack.ts';

export interface GitNetwork {
  /** Installation exit porter (http://host:porta, CONNECT). */
  proxy: string;
  /** Hosts released by the operator, exact and in tiny. */
  hosts: string[];
  /** Just tests: CA from the test server. Never comes from the environment. */
  tls?: tls.ConnectionOptions;
  timeoutMs?: number;
  limits?: Partial<GitLimits>;
}
export interface GitLimits extends PackLimits { maxResponseBytes: number; maxFiles: number; maxDepth: number }
export const defaultGitLimits: GitLimits = { maxResponseBytes: 64 * 1024 * 1024, maxObjects: 20000, maxObjectBytes: 16 * 1024 * 1024, maxTotalBytes: 128 * 1024 * 1024, maxFiles: 2000, maxDepth: 32 };
export const limitsOf = (network: GitNetwork): GitLimits => ({ ...defaultGitLimits, ...network.limits });

export type GitFailure = 'disabled' | 'url' | 'auth' | 'not_found' | 'network' | 'protocol' | 'too_large' | 'rejected' | 'unsafe_path';
export class GitRemoteError extends Error {
  readonly failure: GitFailure;
  readonly detail: string | undefined;
  constructor(failure: GitFailure, detail?: string) { super(failure); this.name = 'GitRemoteError'; this.failure = failure; this.detail = detail; }
}

export function gitNetworkFromEnv(env: Record<string, string | undefined>): GitNetwork | null {
  const hosts = (env.DATACUBE_GIT_HOSTS ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean), proxy = env.DATACUBE_GIT_EGRESS_PROXY?.trim();
  return hosts.length && proxy ? { proxy, hosts } : null;
}

/** URL of the repository accepts: https, no user/password, no port other than 443, no query or fragment, host of the list, path with owner and repository. */
export function remoteUrl(value: string, hosts: string[] | null): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new GitRemoteError('url'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.port && url.port !== '443')) throw new GitRemoteError('url');
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) || !/^[a-z0-9.-]+$/.test(url.hostname)) throw new GitRemoteError('url');
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length < 2 || segments.some(s => s === '.' || s === '..' || /%2f|%5c|%00/i.test(s))) throw new GitRemoteError('url');
  if (hosts && !hosts.includes(url.hostname.toLowerCase())) throw new GitRemoteError('url', 'host');
  return url;
}

export interface GitAuth { username: string; token: string }

class TunnelAgent extends http.Agent {
  private readonly socket: net.Socket;
  constructor(socket: net.Socket) { super({ keepAlive: false, maxSockets: 1 }); this.socket = socket; }
  override createConnection() { return this.socket; }
}

async function exchange(network: GitNetwork, url: URL, method: 'GET' | 'POST', path: string, headers: Record<string, string>, auth: GitAuth | null, body?: Buffer): Promise<Buffer> {
  const limits = limitsOf(network), signal = AbortSignal.timeout(network.timeoutMs ?? 60000);
  let socket: net.Socket;
  try { socket = await connectTunnel(network.proxy, url.hostname, signal, 10000, network.tls); } catch { throw new GitRemoteError('network'); }
  const agent = new TunnelAgent(socket);
  const all: Record<string, string> = { host: url.hostname, 'user-agent': 'git/2.43.0 (datacube)', 'accept-encoding': 'identity', connection: 'close', ...headers };
  if (auth) all.authorization = 'Basic ' + Buffer.from(`${auth.username}:${auth.token}`, 'utf8').toString('base64');
  if (body) all['content-length'] = String(body.length);
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const request = http.request({ method, hostname: url.hostname, port: 443, path, headers: all, agent, signal, maxHeaderSize: 16384 }, response => {
        const status = response.statusCode ?? 0;
        if (status === 401 || status === 403) { response.destroy(); reject(new GitRemoteError('auth')); return; }
        if (status === 404) { response.destroy(); reject(new GitRemoteError('not_found')); return; }
        if (status !== 200 || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) { response.destroy(); reject(new GitRemoteError('protocol')); return; }
        if (Number(response.headers['content-length'] ?? 0) > limits.maxResponseBytes) { response.destroy(); reject(new GitRemoteError('too_large')); return; }
        const expected = headers['x-expect-type'];
        if (expected && (response.headers['content-type'] ?? '').split(';')[0]!.trim() !== expected) { response.destroy(); reject(new GitRemoteError('protocol')); return; }
        const chunks: Buffer[] = []; let length = 0;
        response.on('data', (chunk: Buffer) => { length += chunk.length; if (length > limits.maxResponseBytes) { response.destroy(); reject(new GitRemoteError('too_large')); } else chunks.push(chunk); });
        response.on('error', () => reject(new GitRemoteError('network')));
        response.on('end', () => resolve(Buffer.concat(chunks)));
      });
      // No network error loads the request (with the credential header) out.
      request.on('error', () => reject(new GitRemoteError('network')));
      if (body) request.end(body); else request.end();
    });
  } finally { agent.destroy(); socket.destroy(); }
}

export interface RemoteRefs { head: string | null; refs: Map<string, string>; caps: Set<string> }

const base = (url: URL) => url.pathname.replace(/\/+$/, '');

/** Announced references (git ls-remote). For annotated tag is commit (line ^{}). */
export async function listRefs(network: GitNetwork, url: URL, auth: GitAuth | null, service: 'git-upload-pack' | 'git-receive-pack' = 'git-upload-pack'): Promise<RemoteRefs> {
  const body = await exchange(network, url, 'GET', `${base(url)}/info/refs?service=${service}`, { accept: '*/*', 'x-expect-type': `application/x-${service}-advertisement` }, auth);
  try {
    const reader = new PktReader(body);
    if (reader.nextText() !== `# service=${service}`) throw new GitRemoteError('protocol');
    if (reader.next() !== null) throw new GitRemoteError('protocol');
    const refs = new Map<string, string>(), caps = new Set<string>();
    let head: string | null = null, first = true;
    for (let line = reader.next(); line; line = reader.next()) {
      let text = line.toString('utf8').replace(/\n$/, '');
      if (first) { const nul = text.indexOf('\0'); if (nul >= 0) { for (const cap of text.slice(nul + 1).split(' ').filter(Boolean)) caps.add(cap); text = text.slice(0, nul); } first = false; }
      const [sha, name] = text.split(' ');
      if (!sha || !name || !SHA.test(sha)) throw new GitRemoteError('protocol');
      if (name === 'capabilities^{}') continue;
      if (name.endsWith('^{}')) refs.set(name.slice(0, -3), sha); else if (!refs.has(name)) refs.set(name, sha);
    }
    for (const cap of caps) if (cap.startsWith('symref=HEAD:')) head = cap.slice(12);
    return { head, refs, caps };
  } catch (e) { if (e instanceof GitRemoteError) throw e; throw new GitRemoteError('protocol'); }
}

export interface Snapshot { commitSha: string; commit: Commit; files: Map<string, { mode: string; sha: string; content: Buffer | null }>; trees: Map<string, string> }

/** Find a commit and build the commit's flat list of files. Paths that would escape from the folder refuse everything (unsafe_path). */
export async function fetchSnapshot(network: GitNetwork, url: URL, auth: GitAuth | null, refs: RemoteRefs, commitSha: string): Promise<Snapshot> {
  const limits = limitsOf(network);
  if (!SHA.test(commitSha)) throw new GitRemoteError('protocol');
  const wanted = ['ofs-delta', 'shallow', 'no-progress'].filter(cap => refs.caps.has(cap));
  const request = Buffer.concat([pkt(`want ${commitSha} ${[...wanted, 'agent=git/2.43.0-datacube'].join(' ')}\n`), ...(refs.caps.has('shallow') ? [pkt('deepen 1\n')] : []), FLUSH, pkt('done\n')]);
  const body = await exchange(network, url, 'POST', `${base(url)}/git-upload-pack`, { 'content-type': 'application/x-git-upload-pack-request', accept: 'application/x-git-upload-pack-result', 'x-expect-type': 'application/x-git-upload-pack-result' }, auth, request);
  let objects: Map<string, GitObject>;
  try {
    const reader = new PktReader(body);
    if (refs.caps.has('shallow')) { for (let line = reader.nextText(); line !== null; line = reader.nextText()) if (line === undefined || !/^(un)?shallow [0-9a-f]{40}$/.test(line)) throw new GitRemoteError('protocol'); }
    for (;;) { const line = reader.nextText(); if (line === 'NAK') break; if (typeof line !== 'string' || !line.startsWith('ACK ')) throw new GitRemoteError('protocol'); }
    objects = parsePack(reader.rest(), limits);
  } catch (e) {
    if (e instanceof GitRemoteError) throw e;
    if (e instanceof PackLimitError) throw new GitRemoteError('too_large');
    throw new GitRemoteError('protocol');
  }
  const commitObject = objects.get(commitSha);
  if (!commitObject || commitObject.type !== 'commit') throw new GitRemoteError('protocol');
  const commit = parseCommit(commitObject.body);
  const files: Snapshot['files'] = new Map(), trees = new Map<string, string>();
  function walk(sha: string, prefix: string, depth: number) {
    if (depth > limits.maxDepth) throw new GitRemoteError('too_large');
    const tree = objects.get(sha);
    if (!tree || tree.type !== 'tree') throw new GitRemoteError('protocol');
    trees.set(prefix, sha);
    let entries;
    try { entries = parseTree(tree.body); } catch (e) { throw new GitRemoteError(e instanceof GitFormatError && e.reason === 'tree-name' ? 'unsafe_path' : 'protocol'); }
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.mode === TREE_MODE || entry.mode === '040000') { walk(entry.sha, path, depth + 1); continue; }
      if (files.size >= limits.maxFiles) throw new GitRemoteError('too_large');
      // Submodule (160000) has no object in the package: it is only in the tree.
      const blob = entry.mode === '160000' ? null : objects.get(entry.sha);
      if (entry.mode !== '160000' && (!blob || blob.type !== 'blob')) throw new GitRemoteError('protocol');
      files.set(path, { mode: entry.mode, sha: entry.sha, content: blob ? blob.body : null });
    }
  }
  walk(commit.tree, '', 0);
  return { commitSha, commit, files, trees };
}

/** Sends the package and moves an old to new reference (old = 40 zeros creates branch). Server refusal (out of order, protected) = rejected. */
export async function push(network: GitNetwork, url: URL, auth: GitAuth, ref: string, oldSha: string, newSha: string, pack: Buffer): Promise<void> {
  if (!/^refs\/heads\/[^\s~^:?*[\\]+$/.test(ref) || !SHA.test(newSha) || (oldSha !== ZERO_SHA && !SHA.test(oldSha))) throw new GitRemoteError('protocol');
  const request = Buffer.concat([pkt(`${oldSha} ${newSha} ${ref}\0report-status agent=git/2.43.0-datacube\n`), FLUSH, pack]);
  const body = await exchange(network, url, 'POST', `${base(url)}/git-receive-pack`, { 'content-type': 'application/x-git-receive-pack-request', accept: 'application/x-git-receive-pack-result', 'x-expect-type': 'application/x-git-receive-pack-result' }, auth, request);
  let unpack = false, updated = false;
  try {
    const reader = new PktReader(body);
    for (let line = reader.nextText(); typeof line === 'string'; line = reader.nextText()) {
      if (line === 'unpack ok') unpack = true;
      else if (line === `ok ${ref}`) updated = true;
      else if (line.startsWith(`ng ${ref}`)) throw new GitRemoteError('rejected');
    }
  } catch (e) { if (e instanceof GitRemoteError) throw e; throw new GitRemoteError('protocol'); }
  if (!unpack || !updated) throw new GitRemoteError('protocol');
}
