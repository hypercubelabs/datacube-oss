// Profiles of the Apps runtime (DAT-279, CMP-06): the LISTA FECHADA of images, commands and limits of the app containers. They come
// from adapters/apps/<runtime>/adapter.json, versioned in the repository, separated from the run engines (adapters/engines): an app is not a run and
// Docker's proxy and dispatcher carry the same profiles and assemble the same body as the create.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { LibsMount } from './profiles.ts';
import { libsMatch } from './profiles.ts';

export interface AppSandbox { pidsLimit: number; tmpfsBytes: number; minMemoryBytes: number; maxMemoryBytes: number; nofile: number }
export interface AppProfile {
  id: string;
  runtime: 'python' | 'node';
  image: string;
  imageDigest: string;
  platform: string;
  workerDir: string;
  mountPoint: string;
  command: string[];
  user: string;
  libs: LibsMount | null;
  /** Packages that runtime has installed (standard name PEP 503 -> version), read from library lock. */
  packages: Record<string, string>;
  sandbox: AppSandbox;
}

const digestPattern = /^sha256:[a-f0-9]{64}$/;
export const normalizePackage = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-');
const positive = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`app adapter: Invalid ${name}`);
  return value;
};

/** Lockfile entries use `name==version --hash=...`, the same format as adapters/engines/duckdb/install_libs.py. */
export function packagesOfLock(text: string): Record<string, string> {
  const packages: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z0-9_.-]+)==([A-Za-z0-9_.!+-]+) --hash=sha256:[a-f0-9]{64}/.exec(line);
    if (!match) throw new Error('app adapter: lock out of format');
    packages[normalizePackage(match[1]!)] = match[2]!;
  }
  return packages;
}

export function appProfileFromAdapter(adapter: any, repoRoot: string, libsDirOverride?: string): AppProfile {
  const { app, runtime, sandbox } = adapter ?? {};
  if (adapter?.schema !== 1 || !app || !runtime || !sandbox) throw new Error('app adapter: unknown format');
  if (typeof app.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(app.id) || !['python', 'node'].includes(app.runtime)) throw new Error('app adapter: invalid id or runtime');
  const imageDigest = typeof runtime.image === 'string' ? /^[a-z0-9./_-]+@(sha256:[a-f0-9]{64})$/.exec(runtime.image)?.[1] : undefined;
  if (!imageDigest) throw new Error('app adapter: image needs to be fixed by digest');
  if (!Array.isArray(runtime.command) || runtime.command.length === 0 || runtime.command.some((part: unknown) => typeof part !== 'string')) throw new Error('app adapter: invalid command');
  if (typeof runtime.user !== 'string' || !/^[1-9][0-9]*:[1-9][0-9]*$/.test(runtime.user)) throw new Error('app adapter: user needs to be non root (uid:gid)');
  if (typeof runtime.mountPoint !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(runtime.mountPoint) || typeof runtime.workerDir !== 'string') throw new Error('app adapter: workerDir/mountPoint invalid');
  if (libsDirOverride !== undefined && !isAbsolute(libsDirOverride)) throw new Error('app adapter: library folder needs to be an absolute path');
  let libs: LibsMount | null = null, packages: Record<string, string> = {};
  if (runtime.libs !== undefined) {
    const entry = runtime.libs;
    if (typeof entry?.package !== 'string' || typeof entry.version !== 'string' || typeof entry.dir !== 'string' || typeof entry.lock !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(String(entry.mountPoint)) || !digestPattern.test(String(entry.treeDigest))) throw new Error('app adapter: invalid libs');
    libs = { package: entry.package, version: entry.version, dir: libsDirOverride ?? (isAbsolute(entry.dir) ? entry.dir : resolve(repoRoot, entry.dir)), mountPoint: entry.mountPoint, treeDigest: entry.treeDigest };
    packages = packagesOfLock(readFileSync(resolve(repoRoot, entry.lock), 'utf8'));
  }
  return {
    id: app.id, runtime: app.runtime, image: runtime.image, imageDigest, platform: String(runtime.platform ?? 'linux/amd64'),
    workerDir: isAbsolute(runtime.workerDir) ? runtime.workerDir : resolve(repoRoot, runtime.workerDir), mountPoint: runtime.mountPoint,
    command: runtime.command, user: runtime.user, libs, packages,
    sandbox: { pidsLimit: positive(sandbox.pidsLimit, 'pidsLimit'), tmpfsBytes: positive(sandbox.tmpfsBytes, 'tmpfsBytes'), minMemoryBytes: positive(sandbox.minMemoryBytes, 'minMemoryBytes'), maxMemoryBytes: positive(sandbox.maxMemoryBytes, 'maxMemoryBytes'), nofile: positive(sandbox.nofile, 'nofile') },
  };
}

/** Library folder by app runtime, from the environment (the same in dispatcher and proxy). */
export const appLibsDirsFromEnv = (env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> => ({ 'apps-python': env.DATACUBE_APPS_PYTHON_LIBS });

/**
 * * Loads adapters/apps/* profiles. A runtime whose libraries are missing or not matching with treeDigest stays out (onSkip warns) and the others follow;
 * `libs: 'trust'` does not check the folder (proxy policy tests).
 */
export function loadAppProfiles(repoRoot: string, options: { libsDirs?: Readonly<Record<string, string | undefined>>; libs?: 'verify' | 'trust'; stampsDir?: string; onSkip?: (id: string, reason: string) => void } = {}): AppProfile[] {
  const base = join(repoRoot, 'adapters', 'apps');
  if (!existsSync(base)) return [];
  const profiles: AppProfile[] = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const file = join(base, entry.name, 'adapter.json');
    if (!entry.isDirectory() || !existsSync(file)) continue;
    const profile = appProfileFromAdapter(JSON.parse(readFileSync(file, 'utf8')), repoRoot, options.libsDirs?.[entry.name] || undefined);
    if ((options.libs ?? 'verify') === 'verify' && !libsMatch({ libs: profile.libs, engineId: profile.id }, undefined, options.stampsDir)) {
      options.onSkip?.(profile.id, 'as bibliotecas do runtime de Apps faltam ou não batem com o treeDigest do adapter');
      continue;
    }
    profiles.push(profile);
  }
  return profiles.sort((a, b) => (a.id < b.id ? -1 : 1));
}
