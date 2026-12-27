// Published versions: manifesto (which is the last and sha256 of the package) and datacube-<version>.tar.gz package.
// Default address on the Datacube website; DATACUBE_RELEASES_URL swap (company server, mirror, tests).
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readlinkSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, isAbsolute, join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Env, Layout } from './layout.ts';

// Public source dispenses credentials. A server itself is selected by DATACUBE_RELEASES_URL.
export const PUBLIC_RELEASES_URL = 'https://datacube.hypercubelabs.xyz/releases';
export const DEFAULT_RELEASES_URL = PUBLIC_RELEASES_URL;

export interface Manifest {
  schema: 1;
  latest: string;
  published?: string;
  bundle: { file: string; sha256: string; bytes: number };
  /** Approximate sum of what Docker lowers the first time. */
  downloadBytes?: number;
  /** The CLI in a single file (wheel on Node 24 that the install.sh / install.ps1 installed in < root>/runtime). */
  cli?: { version: string; file: string; sha256: string };
  /** CLI Node (install.sh / install.ps1 of this version): Whoever has already installed receives security corrections by update. */
  node?: { version: string };
  /** Page with the new version; without it the screen does not show "What's new". */
  notesUrl?: string;
}

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const SHA = /^[0-9a-f]{64}$/;

export function releasesUrl(env: Env): string {
  return (env.DATACUBE_RELEASES_URL || DEFAULT_RELEASES_URL).replace(/\/+$/, '');
}

/** The access key (or it is not valid) is missing: the screen asks for the key. */
export class AccessKeyError extends Error {}

/** Where the manifest and package come from: a common address or github:dono/repositório (last Release, with key). */
export class ReleaseSource {
  readonly url: string;
  readonly #token: string | undefined;
  readonly #fetch: typeof fetch;
  #assets: Map<string, string> | undefined;
  constructor(env: Env, token: string | undefined, doFetch: typeof fetch = fetch) {
    this.url = releasesUrl(env);
    this.#token = this.url === PUBLIC_RELEASES_URL ? undefined : token;
    this.#fetch = doFetch;
  }
  get github(): string | null { return this.url.startsWith('github:') ? this.url.slice('github:'.length) : null; }

  async #get(url: string, accept: string, timeout: number): Promise<Response> {
    const headers: Record<string, string> = { accept, 'user-agent': 'datacube-cli' };
    if (this.#token) headers.authorization = `Bearer ${this.#token}`;
    const r = await this.#fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
    if (this.url !== PUBLIC_RELEASES_URL && (r.status === 401 || r.status === 403 || (r.status === 404 && this.github))) throw new AccessKeyError(`${url}: HTTP ${r.status}`);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r;
  }

  async #assetUrl(name: string): Promise<string> {
    const repo = this.github;
    if (!repo) return `${this.url}/${name}`;
    if (!this.#token) throw new AccessKeyError('access key required');
    if (!this.#assets) {
      const r = await this.#get(`https://api.github.com/repos/${repo}/releases/latest`, 'application/vnd.github+json', 15_000);
      const release = (await r.json()) as { assets?: { name: string; url: string }[] };
      this.#assets = new Map((release.assets ?? []).map(a => [a.name, a.url]));
    }
    const url = this.#assets.get(name);
    if (!url) throw new Error(`${repo}: release has no ${name}`);
    return url;
  }

  async fetch(name: string, timeout = 15_000): Promise<Response> {
    // The complete Finder installer takes the manifest and package into Resources itself.
    if (isAbsolute(this.url)) {
      if (!name || name === '.' || name === '..' || basename(name) !== name) throw new Error('Invalid release file name');
      const stream = createReadStream(join(this.url, name));
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>);
    }
    const url = await this.#assetUrl(name);
    return this.#get(url, this.github ? 'application/octet-stream' : '*/*', timeout);
  }
}

export async function fetchManifest(source: ReleaseSource): Promise<Manifest> {
  const r = await source.fetch('manifest.json');
  const m = (await r.json()) as Manifest;
  if (m?.schema !== 1 || !VERSION.test(String(m.latest)) || !m.bundle || !SHA.test(String(m.bundle.sha256)) || m.bundle.file !== `datacube-${m.latest}.tar.gz`) {
    throw new Error(`${source.url}: invalid manifest`);
  }
  return m;
}

/** 0.10.0 > 0.9.3; pre-versions (0.3.0-rc.1) come before the final version. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): [number[], string] => { const [main = '', pre = ''] = v.split('-', 2); return [main.split('.').map(Number), pre]; };
  const [am, ap] = parse(a), [bm, bp] = parse(b);
  for (let i = 0; i < 3; i++) if ((am[i] ?? 0) !== (bm[i] ?? 0)) return (am[i] ?? 0) - (bm[i] ?? 0);
  if (ap === bp) return 0;
  if (!ap) return 1;
  if (!bp) return -1;
  return ap < bp ? -1 : 1;
}

/** Lower, check sha256 and open the package in releases/<version>. Already open: does nothing. */
export async function ensureBundle(layout: Layout, manifest: Manifest, source: ReleaseSource): Promise<string> {
  const target = layout.release(manifest.latest);
  if (existsSync(layout.script(manifest.latest))) return target;
  mkdirSync(layout.releases, { recursive: true });
  const archive = join(layout.releases, manifest.bundle.file);
  const partial = `${archive}.part`;
  const r = await source.fetch(manifest.bundle.file, 300_000);
  if (!r.body) throw new Error(`${manifest.bundle.file}: empty response`);
  const hash = createHash('sha256');
  await pipeline(Readable.fromWeb(r.body as never), async function* (source) { for await (const chunk of source) { hash.update(chunk as Buffer); yield chunk; } }, createWriteStream(partial));
  if (hash.digest('hex') !== manifest.bundle.sha256) { rmSync(partial, { force: true }); throw new ChecksumError('checksum mismatch'); }
  renameSync(partial, archive);
  const staging = `${target}.part`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  // Opens inside the folder, with relative paths: Git tar for Windows does not understand "C:\..." in -f or -C.
  const tar = spawnSync('tar', ['-xzf', relative(staging, archive).replace(/\\/g, '/'), '--strip-components=1'], { cwd: staging, stdio: 'ignore' });
  if (tar.error) throw new Error('tar');
  if (tar.status !== 0) throw new Error(`tar exited ${tar.status}`);
  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  rmSync(archive, { force: true });
  return target;
}

export class ChecksumError extends Error {}

/** Package profile (doctor limits): profiles/compact.json. */
export interface Requirements { hostAvailableRamMiB: number; comfortRamMiB: number; diskFreeGiB: number; composeMin: string }
export function readRequirements(releaseDir: string): Requirements {
  const profile = JSON.parse(readFileSync(join(releaseDir, 'distribution', 'profiles', 'compact.json'), 'utf8')) as { requirements?: Partial<Requirements> };
  const r = profile.requirements ?? {};
  return {
    hostAvailableRamMiB: Number(r.hostAvailableRamMiB ?? 1840),
    comfortRamMiB: Number(r.comfortRamMiB ?? 2944),
    diskFreeGiB: Number(r.diskFreeGiB ?? 8),
    composeMin: String(r.composeMin ?? '2.20.0'),
  };
}

/** Swap CLI in <root>/cli/datacube.mjs to the manifest (checked by sha256). Return false if there was nothing to exchange. */
export async function updateCliFile(layout: Layout, manifest: Manifest, source: ReleaseSource, currentVersion: string): Promise<boolean> {
  const cli = manifest.cli;
  if (!cli || !VERSION.test(cli.version) || !SHA.test(cli.sha256) || compareVersions(cli.version, currentVersion) <= 0) return false;
  const target = join(layout.root, 'cli', 'datacube.mjs');
  // Running by source code or npm: who updates is npm, not CLI.
  if (!existsSync(target)) return false;
  const r = await source.fetch(cli.file, 120_000);
  const body = Buffer.from(await r.arrayBuffer());
  if (createHash('sha256').update(body).digest('hex') !== cli.sha256) throw new ChecksumError('checksum mismatch');
  const part = `${target}.${process.pid}.part`;
  writeFileSync(part, body);
  renameSync(part, target);
  return true;
}

const NODE_VERSION = /^24\.[0-9]{1,3}\.[0-9]{1,3}$/;
const LAUNCHER_NODE = /(\\runtime\\node-v)([0-9]+\.[0-9]+\.[0-9]+)(\\node\.exe)/;

/** Version of the Node that the launcher uses (runtime/node on macOS and Linux; bin\datacube.cmd on Windows). null: CLI did not come from the installer. */
export function runtimeNodeVersion(layout: Layout, platform: NodeJS.Platform = process.platform): string | null {
  try {
    if (platform === 'win32') return LAUNCHER_NODE.exec(readFileSync(join(layout.bin, 'datacube.cmd'), 'utf8'))?.[2] ?? null;
    return /^node-v([0-9]+\.[0-9]+\.[0-9]+)$/.exec(basename(readlinkSync(join(layout.root, 'runtime', 'node'))))?.[1] ?? null;
  } catch { return null; }
}

/** The manifesto calls for a node younger than the pitcher's? */
export function runtimeNodeBehind(layout: Layout, wanted: string | undefined, platform: NodeJS.Platform = process.platform): boolean {
  if (!wanted || !NODE_VERSION.test(wanted)) return false;
  const current = runtimeNodeVersion(layout, platform);
  return current !== null && compareVersions(wanted, current) > 0;
}

/**
 * * Swap the CLI Node with the manifest, downloaded from nodejs.org and checked by SHASUMS256 (like install.sh / install.ps1). Each version has
 * its own folder and the launcher only changes at the end: a mid-failure leaves the previous Node valid. It's false if there was nothing to change.
 */
export async function updateRuntimeNode(layout: Layout, manifest: Manifest, doFetch: typeof fetch = fetch, platform: NodeJS.Platform = process.platform, arch: string = process.arch): Promise<boolean> {
  const version = manifest.node?.version;
  if (!version || !runtimeNodeBehind(layout, version, platform)) return false;
  const windows = platform === 'win32';
  // The request goes to nodejs.org without the access key for Datacube versions.
  const base = `https://nodejs.org/dist/v${version}`;
  const get = async (name: string, timeout: number): Promise<Buffer> => {
    const r = await doFetch(`${base}/${name}`, { signal: AbortSignal.timeout(timeout) });
    if (!r.ok) throw new Error(`${base}/${name}: HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  const name = windows ? `win-${arch}/node.exe` : `node-v${version}-${platform}-${arch}.tar.gz`;
  const expected = (await get('SHASUMS256.txt', 15_000)).toString('utf8').split('\n').map(l => l.trim().split(/\s+/)).find(l => l[1] === name)?.[0];
  if (!expected || !SHA.test(expected)) throw new Error(`${name}: not in SHASUMS256`);
  const body = await get(name, 300_000);
  if (createHash('sha256').update(body).digest('hex') !== expected) throw new ChecksumError('checksum mismatch');

  const runtime = join(layout.root, 'runtime');
  const previous = `node-v${runtimeNodeVersion(layout, platform)}`;
  const target = join(runtime, `node-v${version}`);
  const staging = `${target}.${process.pid}.part`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    if (windows) writeFileSync(join(staging, 'node.exe'), body);
    else {
      const tar = spawnSync('tar', ['-xzf', '-', '--strip-components=1'], { cwd: staging, input: body, stdio: ['pipe', 'ignore', 'ignore'] });
      if (tar.error || tar.status !== 0) throw new Error('tar');
    }
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
  } finally { rmSync(staging, { recursive: true, force: true }); }

  if (windows) {
    const launcher = join(layout.bin, 'datacube.cmd');
    const part = `${launcher}.${process.pid}.part`;
    writeFileSync(part, readFileSync(launcher, 'utf8').replace(LAUNCHER_NODE, `$1${version}$3`));
    renameSync(part, launcher);
    // The old folders stay: the Setup uninstaller calls the node.exe with which it was mounted.
  } else {
    const link = join(runtime, `node.${process.pid}.part`);
    rmSync(link, { force: true });
    symlinkSync(`node-v${version}`, link);
    renameSync(link, join(runtime, 'node'));
    for (const dir of readdirSync(runtime)) if (/^node-v[0-9.]+$/.test(dir) && dir !== previous && dir !== `node-v${version}`) rmSync(join(runtime, dir), { recursive: true, force: true });
  }
  return true;
}
