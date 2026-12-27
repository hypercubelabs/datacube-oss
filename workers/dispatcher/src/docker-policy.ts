// Docker proxy policy, in pure functions (testable without Docker): (1) the closed call list to the Docker API and (2)
// the exact body of `containers/create`. The accepted body is reconstructed from the runtime profile and compared,
// field to field, with what has arrived: any field more, less or different (network, privilege, assembly, image,
// user, capabilities...) is refused. Dispatcher uses the same function to assemble the body as the valid proxy.
import { createHash } from 'node:crypto';
import { canonical } from '../../../platform/contracts-ts/src/canonical.ts';
import type { RuntimeProfile } from './profiles.ts';
import type { AppProfile } from './app-profiles.ts';

export const MANAGED_LABEL = 'datacube.managed';
export const ATTEMPT_LABEL = 'datacube.attempt';
export const PROCESS_LABEL = 'datacube.process';
export const WORKER_LABEL = 'datacube.worker';
/** DAT-279 (CMP-06): container of a hosted app (running). The label takes `<app>.<deployment>` and separates it from run executables in the capacity account. */
export const APP_LABEL = 'datacube.app';
export const MIN_MEMORY_BYTES = 32 * 1024 * 1024;
const attemptPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;
const workerPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** Dispatcher instance label from the environment. Dispatcher and proxy use the same account: if they differed, the proxy would refuse all create. */
export const workerIdFrom = (value: string): string => value.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 63);
/** Label of the apps containers hosted from the same instance (separated from the executables: each side only cleans yours). */
export const appsWorkerOf = (worker: string): string => `apps-${createHash('sha256').update(worker).digest('hex').slice(0, 32)}`;
const derivedWorker = (kind: string, worker: string): string => `${kind}-${createHash('sha256').update(worker).digest('hex').slice(0, 40)}`;
/** Internal sandboxes of the same instance. Each loop only wipes yours; the proxy needs to know all (sandboxWorkersOf). */
export const mediaWorkerOf = (worker: string): string => derivedWorker('media', worker);
export const semanticWorkerOf = (worker: string): string => derivedWorker('semantic', worker);
export const migrationWorkerOf = (worker: string): string => derivedWorker('migration', worker);
/** List all dispatcher worker labels except those for apps. Register new labels here or the proxy will refuse to start their containers. */
export const sandboxWorkersOf = (worker: string): string[] => [worker, mediaWorkerOf(worker), semanticWorkerOf(worker), migrationWorkerOf(worker)];

export interface SandboxRequest {
  /** Try memory tete (budget.memoryBytes); no additional swap. */
  memoryBytes: number;
  /** Dispatcher instance identifier: allows finding and cleaning of containers after a drop. */
  worker: string;
  process?: boolean;
}

/** Sandbox `POST /containers/create` body. Everything is profile, minus memory and try label. */
export function buildCreateBody(profile: RuntimeProfile, request: SandboxRequest, attempt: string): Record<string, unknown> {
  const [uid, gid] = profile.user.split(':');
  return {
    Image: profile.image,
    // The profile command runs as it is: Empty entrypoint cancels the ENTRYPOINT of the image (media one brings ["bash","-c",], which transformed the
    // command into shell script and Python read the stdin document as a program — Document Parsing and media extraction failed). Docker guard [] and does not inherit.
    Entrypoint: [],
    Cmd: profile.command,
    User: profile.user,
    WorkingDir: '/tmp',
    Env: ['PYTHONDONTWRITEBYTECODE=1', 'PYTHONUNBUFFERED=1', 'HOME=/tmp'],
    Labels: { [MANAGED_LABEL]: '1', [request.process ? PROCESS_LABEL : ATTEMPT_LABEL]: attempt, [WORKER_LABEL]: request.worker },
    // Default input loads job (parameters and secrets): never argv, environment or disk.
    OpenStdin: true,
    StdinOnce: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
    NetworkDisabled: true,
    HostConfig: {
      NetworkMode: 'none',
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      Privileged: false,
      PidsLimit: profile.sandbox.pidsLimit,
      Memory: request.memoryBytes,
      MemorySwap: request.memoryBytes,
      NanoCpus: profile.sandbox.nanoCpus,
      // The worker and, when the engine has, the libraries (the wheel of DuckDB): the two only read, nothing more.
      Binds: [`${profile.workerDir}:${profile.mountPoint}:ro`, ...(profile.libs ? [`${profile.libs.dir}:${profile.libs.mountPoint}:ro`] : []), ...(profile.databaseSocket ? [`${profile.databaseSocket}:/run/datacube/database-egress.sock:ro`] : []), ...(profile.vendorDrivers ? [`${profile.vendorDrivers.dir}:${profile.vendorDrivers.mountPoint}:ro`] : [])],
      Tmpfs: { '/tmp': `rw,noexec,nosuid,nodev,size=${profile.sandbox.tmpfsBytes},uid=${uid},gid=${gid},mode=700` },
      LogConfig: { Type: 'none' },
      AutoRemove: false,
      // Init (tini) as PID 1: the kernel ignores limit signals (SIGXCPU) sent to PID 1 from a container, and Python as PID
      // 1 let the CPU burst become a generic SIGKILL (exit 137, read as infrastructure failure). Also reapplies zombies.
      Init: true,
      Ulimits: [{ Name: 'nofile', Soft: 256, Hard: 256 }, { Name: 'core', Soft: 0, Hard: 0 }],
    },
  };
}

/** App container limits that the administrator has fixed (DATACUBE_APPS_MEMORY_BYTES and DATACUBE_APPS_NANO_CPUS): the same in the dispatcher and proxy. */
export interface AppLimits { memoryBytes: number; nanoCpus: number }
const appLabelPattern = /^[0-9a-f]{32}\.[0-9a-f]{32}$/;

/**
 * * Body of `containers/create` from a hosted app (DAT-279). The same isolation of runes (read-only network, rootfs, no capabilities, no root, init
 * as PID 1, no Docker log) and differences of a server that runs: no timeframe, more processes and open files, tmpfs larger for the code and
 * cache of the framework. The default input is open for life (the frames of the HTTP bridge); if the dispatcher falls, it closes and the app dies.
 */
export function buildAppCreateBody(profile: AppProfile, limits: AppLimits, worker: string, label: string): Record<string, unknown> {
  const [uid, gid] = profile.user.split(':');
  return {
    Image: profile.image,
    Cmd: profile.command,
    User: profile.user,
    WorkingDir: '/tmp',
    Env: ['PYTHONDONTWRITEBYTECODE=1', 'PYTHONUNBUFFERED=1', 'HOME=/tmp'],
    Labels: { [MANAGED_LABEL]: '1', [APP_LABEL]: label, [WORKER_LABEL]: worker },
    OpenStdin: true,
    StdinOnce: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
    NetworkDisabled: true,
    HostConfig: {
      NetworkMode: 'none',
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      Privileged: false,
      PidsLimit: profile.sandbox.pidsLimit,
      Memory: limits.memoryBytes,
      MemorySwap: limits.memoryBytes,
      NanoCpus: limits.nanoCpus,
      Binds: [`${profile.workerDir}:${profile.mountPoint}:ro`, ...(profile.libs ? [`${profile.libs.dir}:${profile.libs.mountPoint}:ro`] : [])],
      Tmpfs: { '/tmp': `rw,noexec,nosuid,nodev,size=${profile.sandbox.tmpfsBytes},uid=${uid},gid=${gid},mode=700` },
      LogConfig: { Type: 'none' },
      AutoRemove: false,
      Init: true,
      Ulimits: [{ Name: 'nofile', Soft: profile.sandbox.nofile, Hard: profile.sandbox.nofile }, { Name: 'core', Soft: 0, Hard: 0 }],
    },
  };
}

/** The app body is exactly what an app profile would produce with the administrator's limits? */
export function validateAppCreateBody(body: Record<string, any>, profiles: readonly AppProfile[], limits: AppLimits | undefined): { ok: true; profile: AppProfile } | { ok: false; reason: string } {
  if (!limits) return { ok: false, reason: 'apps_disabled' };
  const label = body.Labels?.[APP_LABEL], worker = body.Labels?.[WORKER_LABEL];
  if (typeof label !== 'string' || !appLabelPattern.test(label) || typeof worker !== 'string' || !workerPattern.test(worker)) return { ok: false, reason: 'label_invalid' };
  const candidates = profiles.filter(profile => profile.image === body.Image && canonical(profile.command) === canonical(body.Cmd));
  if (candidates.length === 0) return { ok: false, reason: 'image_not_allowed' };
  for (const profile of candidates) if (firstDifference(buildAppCreateBody(profile, limits, worker, label), body, '') === null) return { ok: true, profile };
  return { ok: false, reason: `body_differs:${firstDifference(buildAppCreateBody(candidates[0]!, limits, worker, label), body, '')}` };
}

export type Verdict = { ok: true; profile: RuntimeProfile } | { ok: false; reason: string };
const deny = (reason: string): Verdict => ({ ok: false, reason });

/** First path in which the two values differ (for the reason of refusal; never prints values). */
function firstDifference(expected: unknown, received: unknown, path: string): string | null {
  if (canonical(expected) === canonical(received)) return null;
  if (typeof expected === 'object' && expected !== null && typeof received === 'object' && received !== null && !Array.isArray(expected) && !Array.isArray(received)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(received)]);
    for (const key of [...keys].sort()) {
      const found = firstDifference((expected as Record<string, unknown>)[key], (received as Record<string, unknown>)[key], path ? `${path}.${key}` : key);
      if (found) return found;
    }
  }
  return path || 'corpo';
}

/** Is the body exactly what the profile would produce? Returns the profile when it does. */
export function validateCreateBody(body: unknown, profiles: readonly RuntimeProfile[]): Verdict {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return deny('body_shape');
  const received = body as Record<string, any>;
  // Engines can share the base image (python-sandbox and duckdb use the same): the command chooses the profile, and the whole body is checked against ELE.
  const sameImage = profiles.filter(candidate => candidate.image === received.Image);
  // Two engines may also have the same control (python-sandbox and python-data, DAT-110): only the assemblies separate them. It is the one that matches with the whole body;
  // Without any, the first of the command gives the reason for refusal.
  const sameCommand = sameImage.filter(candidate => canonical(candidate.command) === canonical(received.Cmd));
  const matching = (candidate: RuntimeProfile): boolean => {
    const labels = received.Labels ?? {}, process = labels[PROCESS_LABEL] !== undefined;
    const label = labels[process ? PROCESS_LABEL : ATTEMPT_LABEL], worker = labels[WORKER_LABEL], memory = received.HostConfig?.Memory;
    return typeof label === 'string' && typeof worker === 'string' && Number.isInteger(memory)
      && firstDifference(buildCreateBody(candidate, { memoryBytes: memory, worker, ...(process ? { process: true } : {}) }, label), received, '') === null;
  };
  const profile = sameCommand.find(matching) ?? sameCommand[0] ?? sameImage[0];
  if (!profile) return deny('image_not_allowed');
  const memory = received.HostConfig?.Memory;
  if (!Number.isInteger(memory) || memory < Math.max(MIN_MEMORY_BYTES, profile.sandbox.minMemoryBytes ?? 0) || memory > profile.sandbox.maxMemoryBytes) return deny('memory_out_of_range');
  const process = received.Labels?.[PROCESS_LABEL] !== undefined;
  if (process && !profile.prepare) return deny('prepare_not_allowed');
  const attempt = received.Labels?.[process ? PROCESS_LABEL : ATTEMPT_LABEL];
  if (typeof attempt !== 'string' || !attemptPattern.test(attempt)) return deny('label_invalid');
  const worker = received.Labels?.[WORKER_LABEL];
  if (typeof worker !== 'string' || !workerPattern.test(worker)) return deny('label_invalid');
  const difference = firstDifference(buildCreateBody(profile, { memoryBytes: memory, worker, ...(process?{process:true}:{}) }, attempt), received, '');
  return difference ? deny(`body_differs:${difference}`) : { ok: true, profile };
}

export type ContainerAction = 'attach' | 'start' | 'wait' | 'kill' | 'inspect' | 'remove';
export type Route = { kind: 'ping' } | { kind: 'create'; name: string | null } | { kind: 'list'; worker: string } | { kind: 'container'; action: ContainerAction; id: string };

const versionPrefix = /^\/v1\.[0-9]{2,3}(?=\/)/;
const containerId = /^[a-f0-9]{12,64}$/;
const containerName = /^dc-[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;

/** The query parameters are exactly these (or none); any other drops the call. */
function queryIs(params: URLSearchParams, allowed: Record<string, readonly string[]>, required: readonly string[] = []): boolean {
  for (const key of params.keys()) if (!(key in allowed)) return false;
  for (const [key, value] of params) if (!allowed[key]!.includes(value)) return false;
  return required.every(key => params.has(key));
}

/** Closed call list to the Docker API. Any other route, method or parameter is refused. */
export function matchRoute(method: string, rawUrl: string): Route | null {
  // literal path: no percentage encoding, no `..`, no double bars (no deviations by normalization).
  // Only exception: the JSON filter from the container listing of the dispatcher itself, which Docker requires encoded.
  const isList = method === 'GET' && /^(\/v1\.[0-9]{2,3})?\/containers\/json\?/.test(rawUrl);
  if (rawUrl.length > 512 || (!isList && rawUrl.includes('%')) || rawUrl.includes('..') || rawUrl.includes('//') || rawUrl.includes('#') || !rawUrl.startsWith('/')) return null;
  const url = new URL(rawUrl, 'http://docker');
  const path = url.pathname.replace(versionPrefix, '');
  const params = url.searchParams;
  if (isList && path === '/containers/json') {
    // all=1 and filters = {"label":["datacube.managed=1","datacube.worker=<instant>"]}, nothing more.
    if (params.size !== 2 || params.get('all') !== '1') return null;
    try {
      const filters = JSON.parse(params.get('filters') ?? '') as { label?: unknown };
      const labels = filters.label;
      if (Object.keys(filters).length !== 1 || !Array.isArray(labels) || labels.length !== 2 || labels[0] !== `${MANAGED_LABEL}=1` || typeof labels[1] !== 'string') return null;
      const worker = /^datacube\.worker=(.+)$/.exec(labels[1])?.[1];
      return worker && workerPattern.test(worker) ? { kind: 'list', worker } : null;
    } catch {
      return null;
    }
  }
  if (path === '/_ping' && (method === 'GET' || method === 'HEAD') && queryIs(params, {})) return { kind: 'ping' };
  if (path === '/containers/create' && method === 'POST') {
    const name = params.get('name');
    const platformOk = !params.has('platform') || params.get('platform') === 'linux/amd64';
    for (const key of params.keys()) if (key !== 'name' && key !== 'platform') return null;
    if (!platformOk || (name !== null && !containerName.test(name))) return null;
    return { kind: 'create', name };
  }
  const match = /^\/containers\/([a-f0-9]{12,64})(?:\/(attach|start|wait|kill|json))?$/.exec(path);
  if (!match || !containerId.test(match[1]!)) return null;
  const id = match[1]!;
  const verb = match[2];
  if (method === 'POST' && verb === 'attach' && queryIs(params, { stream: ['1'], stdin: ['1'], stdout: ['1'], stderr: ['1'] }, ['stream', 'stdin', 'stdout', 'stderr'])) return { kind: 'container', action: 'attach', id };
  if (method === 'POST' && verb === 'start' && queryIs(params, {})) return { kind: 'container', action: 'start', id };
  if (method === 'POST' && verb === 'wait' && queryIs(params, { condition: ['not-running', 'next-exit', 'removed'] })) return { kind: 'container', action: 'wait', id };
  if (method === 'POST' && verb === 'kill' && queryIs(params, { signal: ['KILL', 'SIGKILL'] })) return { kind: 'container', action: 'kill', id };
  if (method === 'GET' && verb === 'json' && queryIs(params, { size: ['0', 'false'] })) return { kind: 'container', action: 'inspect', id };
  if (method === 'DELETE' && verb === undefined && queryIs(params, { force: ['1', 'true'], v: ['1', 'true'] })) return { kind: 'container', action: 'remove', id };
  return null;
}
