// Runtime profiles: the LISTA FECHADA of images, commands and limits that the dispatcher (and Docker proxy) know.
// They come from adapters/engines/<motor>/adapter.json, versioned in the repository. The runtime digest registered
// in ExecutionSpec chooses the profile; no field of client request arrives here (image, command, mounts and flags are
// from this file, not from the contract or the client).
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync, lstatSync, openSync, readSync, closeSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { stampNameOf, stampProves } from './runtime-stamps.ts';
import { digest as canonicalDigest } from '../../../platform/contracts-ts/src/canonical.ts';

export interface SandboxLimits {
  pidsLimit: number;
  tmpfsBytes: number;
  maxMemoryBytes: number;
  nanoCpus: number;
  stdinMaxBytes: number;
  stderrTailBytes: number;
  /** The container memory floor of this engine (the proxy refuses below). Pattern: the general proxy floor. DuckDB does not rise with less than this. */
  minMemoryBytes?: number;
}

/**
 * * Engine libraries, mounted only LEITURA next to the worker (DAT-39, ADR-22): the lock DuckDB wheel, extracted by
 * adapters/engines/duckdb/install_libs.py. `treeDigest` identifies the contents of the folder; the dispatcher only offers the engine if the folder hits.
 */
export interface LibsMount {
  package: string;
  version: string;
  /** Folder in HOST (absolute). */
  dir: string;
  mountPoint: string;
  treeDigest: string;
}

export interface RuntimeProfile {
  prepare?: { protocol: 'datacube.prepare.v1'; fingerprint: string };
  /** Only database-python: Unix gateway socket, fixed by the administrator. */
  databaseSocket?: string;
  /** Only database-python: folder (volume Docker) of drivers that Hypercube does not redistribute (Teradata), mounted read only; the worker reconfigures the SHA-256 of each file before importing. */
  vendorDrivers?: { dir: string; mountPoint: string };
  engineId: string;
  dialect: string;
  /** Runtime catalog entry (DAT-110) for this engine, in `name@version` format (e.g. `python-3.12-data@1`). Older engines omit it. */
  environment?: string;
  /** sha256:... from runtime; it is `runtimeDigest` from EngineAdapter and ExecutionSpec. Without libraries it is the image; with them, the composition image + libraries. */
  digest: string;
  image: string;
  /** sha256:... from the base image (the part after @). */
  imageDigest: string;
  /** Libraries mounted next to the worker, or null. */
  libs: LibsMount | null;
  platform: string;
  /** Worker directory in HOST (absolute), mounted read only in `mountPoint`. */
  workerDir: string;
  mountPoint: string;
  command: string[];
  user: string;
  sandbox: SandboxLimits;
}

const digestPattern = /^sha256:[a-f0-9]{64}$/;

function number(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new Error(`adapter: Invalid ${name}`);
  return value;
}

/**
 * * runtimeDigest of an engine with mounted libraries: SHA-256 canonical {image, libsTree }. Change if the image or contents of libraries change. Engines
 * of a catalog runtime (DAT-110, `runtime.environment`) divide libraries with another engine of the same runtime (python-data and duckdb-data): the digest
 * adds the name of the runtime and the command for each engine to have its own. The old adaptives don't have `environment` and their digest doesn't change.
 */
export const composedRuntimeDigest = (imageDigest: string, treeDigest: string, environment?: { name: string; command: readonly string[] }): string =>
  canonicalDigest(environment ? { image: imageDigest, libsTree: treeDigest, environment: environment.name, command: environment.command } : { image: imageDigest, libsTree: treeDigest });

function fileSha256(path: string): string {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1 << 20);
  const descriptor = openSync(path, 'r');
  try {
    for (;;) {
      const read = readSync(descriptor, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(descriptor);
  }
  return hash.digest('hex');
}

/**
 * * SHA-256 of `<caminho>\0<sha256 do arquivo>\n` by common folder file, in order of path (UTF-8 bytes). Symbolic link or any other type of
 * input is error. It is the same adapters/engines/duckdb/install_libs.py account (`tree_digest`).
 */
export function treeDigestOf(directory: string): string {
  const files: Array<[string, string]> = [];
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const info = lstatSync(path);
      if (info.isDirectory()) walk(path, relative);
      else if (info.isFile()) files.push([relative, fileSha256(path)]);
      else throw new Error(`input that is not common file: ${relative}`);
    }
  };
  walk(directory, '');
  files.sort((a, b) => Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8')));
  const total = createHash('sha256');
  for (const [relative, hex] of files) total.update(Buffer.concat([Buffer.from(relative, 'utf8'), Buffer.from([0]), Buffer.from(hex, 'ascii'), Buffer.from('\n')]));
  return `sha256:${total.digest('hex')}`;
}

/**
 * * The folder exists and its contents are exactly that of the adapter (treeDigest). No libraries in the profile, nothing to check. `seen` avoids retrace the account of the same folder (two engines from the
 * same runtime). DAT-171: with `stampsDir`, a runtime-init seal that ties this treeDigest to the current fingerprint of the folder does not reread the content (see runtime-stamps.ts for justification).
 * Without stamp, with seal of another digest or with folder changed from the seal, the full conference turns and refuses any divergence.
 */
export function libsMatch(profile: Pick<RuntimeProfile, 'libs'> & { engineId?: string }, seen?: Map<string, string | null>, stampsDir?: string): boolean {
  if (!profile.libs) return true;
  const dir = profile.libs.dir;
  if (!seen?.has(dir)) {
    let found: string | null = null;
    try {
      const stamp = stampsDir && profile.engineId ? stampNameOf(profile.engineId) : undefined;
      if (stamp && existsSync(dir) && stampProves(stampsDir!, stamp, dir, profile.libs.treeDigest)) found = profile.libs.treeDigest;
      else found = existsSync(dir) ? treeDigestOf(dir) : null;
    } catch { found = null; }
    if (!seen) return found === profile.libs.treeDigest;
    seen.set(dir, found);
  }
  return seen.get(dir) === profile.libs.treeDigest;
}

/**
 * * Libraries folders per engine from the environment (the same ones in the dispatcher, proxy and installation record).The runtime python-3.12-data (DAT-110) is a single
 * folder mounted on both engines of the system (python-data and duckdb-data).
 */
export function libsDirsFromEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  return { 'migration-sql': env.DATACUBE_MIGRATION_LIBS, duckdb: env.DATACUBE_DUCKDB_LIBS, 'duckdb-preview':env.DATACUBE_DUCKDB_PREVIEW_LIBS, 'database-python': env.DATACUBE_DATABASE_LIBS, 'custom-python': env.DATACUBE_CUSTOM_LIBS, 'python-data': env.DATACUBE_PYTHON_DATA_LIBS, 'duckdb-data': env.DATACUBE_PYTHON_DATA_LIBS, 'python-data-v2': env.DATACUBE_PYTHON_DATA_V2_LIBS, 'python-ml':env.DATACUBE_PYTHON_ML_LIBS, 'media-extraction':env.DATACUBE_MEDIA_LIBS, 'semantic-embedding':env.DATACUBE_SEMANTIC_LIBS };
}

/** Validate adapter.json and resolve the worker directory (and library directory) against the repository root. */
export function profileFromAdapter(adapter: any, repoRoot: string, libsDirOverride?: string): RuntimeProfile {
  const { engine, runtime, sandbox } = adapter ?? {};
  if (adapter?.schema !== 1 || !engine || !runtime || !sandbox) throw new Error('adapter: unknown format');
  const digest = engine.runtimeDigest;
  if (typeof digest !== 'string' || !digestPattern.test(digest)) throw new Error('adapter: Invalid runtimeDigest');
  // The image is always by digest. Without libraries, the digest is the same as the EngineAdapter (mobile tag does not enter); with libraries, the EngineAdapter is the image + library composition.
  const imageDigest = typeof runtime.image === 'string' ? /^[a-z0-9./_-]+@(sha256:[a-f0-9]{64})$/.exec(runtime.image)?.[1] : undefined;
  if (!imageDigest) throw new Error('adapter: image needs to be fixed by the digest of runtime');
  if (!Array.isArray(runtime.command) || runtime.command.length === 0 || runtime.command.some((part: unknown) => typeof part !== 'string')) throw new Error('adapter: invalid command');
  if (typeof runtime.user !== 'string' || !/^[1-9][0-9]*:[1-9][0-9]*$/.test(runtime.user)) throw new Error('adapter: user needs to be non root (uid:gid)');
  if (typeof runtime.mountPoint !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(runtime.mountPoint)) throw new Error('adapter: Invalid mountPoint');
  if (typeof runtime.workerDir !== 'string' || typeof runtime.platform !== 'string') throw new Error('adapter: workerDir/platform invalid');
  // Relative path in Docker mount (`dir:destino:ro`) would be read as NOME of VOLUME, not as folder: the exchange of library folder requires absolute path.
  if (libsDirOverride !== undefined && !isAbsolute(libsDirOverride)) throw new Error('adaptive: library folder (DATACUBE_DUCKDB_LIBS) needs to be an absolute path');
  let libs: LibsMount | null = null;
  if (runtime.libs !== undefined) {
    const entry = runtime.libs;
    const valid = typeof entry === 'object' && entry !== null && typeof entry.package === 'string' && typeof entry.version === 'string' && typeof entry.dir === 'string'
      && /^\/[A-Za-z0-9_./-]+$/.test(String(entry.mountPoint)) && digestPattern.test(String(entry.treeDigest));
    if (!valid) throw new Error('adapter: invalid libs');
    const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
    if (overlaps(entry.mountPoint, runtime.mountPoint)) throw new Error('adapter: libs.mountPoint overrides the worker');
    libs = { package: entry.package, version: entry.version, dir: libsDirOverride ?? (isAbsolute(entry.dir) ? entry.dir : resolve(repoRoot, entry.dir)), mountPoint: entry.mountPoint, treeDigest: entry.treeDigest };
  }
  let environment: string | undefined;
  if (runtime.environment !== undefined) {
    if (typeof runtime.environment !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,62}@[1-9][0-9]{0,8}$/.test(runtime.environment)) throw new Error('adaptation: invalid environment');
    environment = runtime.environment;
  }
  const expected = libs ? composedRuntimeDigest(imageDigest, libs.treeDigest, environment ? { name: environment, command: runtime.command } : undefined) : imageDigest;
  if (digest !== expected) throw new Error(libs ? 'Adapter runtimeDigest does not match the image and library set' : 'adapter: image precisa ser fixada pelo digest do runtime');
  const workerDir = isAbsolute(runtime.workerDir) ? runtime.workerDir : resolve(repoRoot, runtime.workerDir);
  if (runtime.prepareProtocol !== undefined && (runtime.prepareProtocol !== 'datacube.prepare.v1' || !['duckdb','duckdb-preview','python-sandbox'].includes(engine.id))) throw new Error('adapter: Invalid prepareProtocol');
  return {
    ...(runtime.prepareProtocol ? {prepare:{protocol:runtime.prepareProtocol,fingerprint:canonicalDigest({protocol:runtime.prepareProtocol,runtime:digest,worker:treeDigestOf(workerDir),command:runtime.command,sandbox})}} : {}),
    ...(['database-python','custom-python'].includes(engine.id) ? { databaseSocket: '/run/datacube/database-egress.sock' } : {}),
    engineId: String(engine.id),
    dialect: String(engine.dialect),
    ...(environment ? { environment } : {}),
    digest,
    image: runtime.image,
    imageDigest,
    libs,
    platform: runtime.platform,
    workerDir,
    mountPoint: runtime.mountPoint,
    command: runtime.command,
    user: runtime.user,
    sandbox: {
      pidsLimit: number(sandbox.pidsLimit, 'pidsLimit'),
      tmpfsBytes: number(sandbox.tmpfsBytes, 'tmpfsBytes'),
      maxMemoryBytes: number(sandbox.maxMemoryBytes, 'maxMemoryBytes'),
      nanoCpus: number(sandbox.nanoCpus, 'nanoCpus'),
      stdinMaxBytes: number(sandbox.stdinMaxBytes, 'stdinMaxBytes'),
      stderrTailBytes: number(sandbox.stderrTailBytes, 'stderrTailBytes'),
      ...(sandbox.minMemoryBytes !== undefined ? { minMemoryBytes: number(sandbox.minMemoryBytes, 'minMemoryBytes') } : {}),
    },
  };
}

export interface LoadProfilesOptions {
  /** Administrative Opt-in; no socket for existing engines. */
  database?: boolean;
  customConnector?: boolean;
  databaseSocket?: string;
  /** Library folder for engine id (e.g. `{ duckdb: process.env.DATACUBE_DUCKDB_LIBS }`); replaces `runtime.libs.dir` from the adapter. */
  libsDirs?: Readonly<Record<string, string | undefined>>;
  /**
   * * `verify` (default): The engine with libraries only enters if the folder exists and matches the treeDigest of the adapter; otherwise it is left out (and `onSkip` warns) and the other
   * engines follow. `trust`: does not check the folder (proxy policy tests, which do not need libraries).
   */
  libs?: 'verify' | 'trust';
  /** DAT-171: runtime-init stamps folder (read only here); a valid seal does not reread libraries. */
  stampsDir?: string;
  onSkip?: (engineId: string, reason: string) => void;
}

/** Load all `<repoRoot>/adapters/engines/*` adapters in engine id order. */
export function loadProfiles(repoRoot: string, options: LoadProfilesOptions = {}): RuntimeProfile[] {
  const base = join(repoRoot, 'adapters', 'engines');
  const profiles: RuntimeProfile[] = [];
  const seen = new Map<string, string | null>();
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if(entry.name==='database-python' && options.database!==true)continue;
    if(entry.name==='custom-python' && options.customConnector!==true)continue;
    const file = join(base, entry.name, 'adapter.json');
    if (!entry.isDirectory() || !existsSync(file)) continue;
    let profile:RuntimeProfile;
    try { profile = profileFromAdapter(JSON.parse(readFileSync(file, 'utf8')), repoRoot, options.libsDirs?.[entry.name] || undefined); }
    catch(error) { if(entry.name!=='media-extraction')throw error; options.onSkip?.(entry.name,'perfil de mídia inválido'); continue; }
    if ((options.libs ?? 'verify') === 'verify' && !libsMatch(profile, seen, options.stampsDir)) {
      options.onSkip?.(profile.engineId, 'as bibliotecas do motor faltam ou não batem com o treeDigest do adapter');
      continue;
    }
    if(profile.databaseSocket&&options.databaseSocket){if(!isAbsolute(options.databaseSocket)||options.databaseSocket.includes(':'))throw new Error('invalid bank socket');profile.databaseSocket=options.databaseSocket;}
    profiles.push(profile);
  }
  if (profiles.length === 0) throw new Error('no engine adapter found');
  const digests = new Set(profiles.map(profile => profile.digest));
  if (digests.size !== profiles.length) throw new Error('adapters repetem o mesmo runtimeDigest');
  profiles.sort((a, b) => (a.engineId < b.engineId ? -1 : a.engineId > b.engineId ? 1 : 0));
  return profiles;
}
