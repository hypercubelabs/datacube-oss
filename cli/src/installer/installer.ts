// Installation on this computer without screen: what the first guided execution and install/update/start/stop/uninstall commands do.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Env, InstallState } from './layout.ts';
import { DEFAULT_PORT, Layout, projectFor } from './layout.ts';
import { spawnSync } from 'node:child_process';
import { ReleaseSource, compareVersions, ensureBundle, fetchManifest, readRequirements, updateCliFile, updateRuntimeNode } from './releases.ts';
import { CLI_VERSION } from '../version.ts';
import type { Manifest, Requirements } from './releases.ts';
import { runScript, setupRequired } from './engine.ts';
import type { ProgressEvent } from './engine.ts';
import { registerLink, unregisterLink } from './link.ts';
import { lockUpdate, noteLatest, writeStatus } from './update-status.ts';
import type { RunStep, UpdateRunStatus } from './update-status.ts';

export interface Prepared { manifest: Manifest; releaseDir: string; requirements: Requirements }

/** Download and open the package of the latest version (small: only scripts and Compose). */
export async function prepare(layout: Layout, env: Env, doFetch: typeof fetch = fetch): Promise<Prepared> {
  const source = new ReleaseSource(env, layout.accessKey(env), doFetch);
  const manifest = await fetchManifest(source);
  const releaseDir = await ensureBundle(layout, manifest, source);
  return { manifest, releaseDir, requirements: readRequirements(releaseDir) };
}

export function newState(layout: Layout, version: string, opts: { port?: number; project?: string } = {}): InstallState {
  const previous = layout.readState();
  const port = opts.port ?? previous?.port ?? DEFAULT_PORT;
  return {
    schema: 1,
    version,
    port,
    project: opts.project ?? previous?.project ?? layout.project ?? projectFor(port),
    installedAt: previous?.installedAt ?? new Date().toISOString(),
  };
}

/** Slow service failure on first climb (not configuration): it is worth waiting and trying again. */
export function slowStart(log: string): boolean {
  let text = '';
  try { text = readFileSync(log, 'utf8').slice(-4000); } catch { return false; }
  return /did not become ready for sign-in|is unhealthy|não ficaram saudáveis/.test(text);
}

/** Maximum time to wait for login before repeating setup (changes tests). */
export let retryWaitMs = 180_000;
export function setRetryWaitMs(ms: number): void { retryWaitMs = ms; }

async function waitForSignIn(port: number, maxMs: number): Promise<void> {
  const until = Date.now() + maxMs;
  while (Date.now() < until) {
    if ((await setupRequired(port)) !== null) return;
    await new Promise(r => setTimeout(r, 5000));
  }
}

/** Up the Datacube and prepare the administrator screen (setup = up + first administrator link). */
export async function installRun(layout: Layout, state: InstallState, env: Env, onEvent: (e: ProgressEvent) => void, signal?: AbortSignal): Promise<{ code: number; log: string }> {
  layout.writeState(state);
  if (!registryLogin(layout, env)) return { code: 1, log: 'docker login ghcr.io' };
  let r = await runScript(layout, state, ['setup'], env, { onEvent, ...(signal ? { signal } : {}) });
  // On the first emulada climb (Apple chip), services take a while to respond: the script gives up the login conference (10 s) or a service that
  // is not yet healthy. What has already gone up stays; wait for the login to reply and run the setup again (fast, everything in the air), up to 2 times.
  for (let attempt = 0; r.code !== 0 && attempt < 2 && !signal?.aborted && slowStart(r.log); attempt++) {
    onEvent({ kind: 'step', step: 'ready' });
    await waitForSignIn(state.port, retryWaitMs);
    r = await runScript(layout, state, ['setup'], env, { onEvent, ...(signal ? { signal } : {}) });
  }
  // Full installation: Mac app opens Datacube instead of Setup (half way, opens Setup again and continues).
  if (r.code === 0) { try { writeFileSync(layout.setupDoneFile, `${new Date().toISOString()}\n`); } catch { /* only one marker */ } registerLink(layout); }
  return r;
}

export type UpdateStep = 'cli' | 'node' | 'backup' | 'download' | 'restart' | 'rollback';

/**
 * * Update to manifest version: backup, new package, `up` with new package. If `up` fails, go back to the previous version
 * (old package continues in releases/) and rises again; the data is the same volumes in both. Each step goes to
 * updates/status.json, which the Settings › Advanced screen follows.
 */
export async function updateRun(layout: Layout, env: Env, onStep: (s: UpdateStep, ok: boolean, detail?: string) => void, onEvent: (e: ProgressEvent) => void = () => {}, doFetch: typeof fetch = fetch): Promise<{ from: string; to: string; code: number; log?: string }> {
  if (!layout.installed()) throw new NotInstalledError();
  const unlock = lockUpdate(layout);
  if (!unlock) throw new UpdateRunningError();
  try { return await updateLocked(layout, env, onStep, onEvent, doFetch); } finally { unlock(); }
}

async function updateLocked(layout: Layout, env: Env, onStep: (s: UpdateStep, ok: boolean, detail?: string) => void, onEvent: (e: ProgressEvent) => void, doFetch: typeof fetch): Promise<{ from: string; to: string; code: number; log?: string }> {
  const current = layout.installed();
  if (!current) throw new NotInstalledError();
  const source = new ReleaseSource(env, layout.accessKey(env), doFetch);
  const manifest = await fetchManifest(source);
  noteLatest(layout, manifest);
  registerLink(layout);
  registryLogin(layout, env);
  if (await updateCliFile(layout, manifest, source, CLI_VERSION)) onStep('cli', true);
  // Without nodejs.org the rest of the update follows: the previous Node continues to be valid and the next update tries again.
  try { if (await updateRuntimeNode(layout, manifest, doFetch)) onStep('node', true); } catch { onStep('node', false); }
  if (compareVersions(manifest.latest, current.version) <= 0) return { from: current.version, to: current.version, code: 0 };
  const run = track(layout, current.version, manifest.latest);
  try {
    const result = await replaceVersion(layout, env, current, manifest, source, onStep, onEvent, run.step);
    run.end(result.code === 0 ? 'done' : 'failed');
    return result;
  } catch (e) { run.end('failed'); throw e; }
}

/** Keeps the progress in the file: the time renews every 30 seconds, so the screen distinguishes a time-consuming step from a interrupted update. */
function track(layout: Layout, from: string, to: string): { step: (s: RunStep) => void; end: (state: 'done' | 'failed') => void } {
  const run: UpdateRunStatus = { from, to, state: 'running', step: 'backup', rolledBack: false, updatedAt: '' };
  const save = (): void => { run.updatedAt = new Date().toISOString(); writeStatus(layout, { run }); };
  save();
  const timer = setInterval(save, 30_000);
  return {
    step: s => { run.step = s; save(); },
    end: state => { clearInterval(timer); run.rolledBack = state === 'failed' && run.step === 'rollback'; run.state = state; save(); },
  };
}

async function replaceVersion(layout: Layout, env: Env, current: InstallState, manifest: Manifest, source: ReleaseSource, onStep: (s: UpdateStep, ok: boolean) => void, onEvent: (e: ProgressEvent) => void, begin: (s: RunStep) => void): Promise<{ from: string; to: string; code: number; log?: string }> {
  const backup = await runScript(layout, current, ['backup'], env);
  onStep('backup', backup.code === 0);
  if (backup.code !== 0) return { from: current.version, to: manifest.latest, code: backup.code, log: backup.log };
  begin('download');
  await ensureBundle(layout, manifest, source);
  onStep('download', true);
  const next: InstallState = { ...current, version: manifest.latest, updatedAt: new Date().toISOString() };
  layout.writeState(next);
  // The images still download inside the `up`, with Datacube in the air: only the first step after them is the restart.
  let restarting = false;
  const up = await runScript(layout, next, ['up'], env, { onEvent: e => {
    if (e.kind === 'step' && e.step !== 'download' && !restarting) { restarting = true; begin('restart'); }
    onEvent(e);
  } });
  if (up.code === 0) { onStep('restart', true); pruneReleases(layout, [next.version, current.version]); return { from: current.version, to: next.version, code: 0 }; }
  onStep('restart', false);
  begin('rollback');
  layout.writeState(current);
  const back = await runScript(layout, current, ['up'], env, { onEvent });
  onStep('rollback', back.code === 0);
  return { from: current.version, to: manifest.latest, code: up.code, log: up.log };
}

/** Save only the specified versions (the current and the previous ones to return). */
export function pruneReleases(layout: Layout, keep: string[]): void {
  if (!existsSync(layout.releases)) return;
  for (const name of readdirSync(layout.releases)) if (!keep.includes(name)) rmSync(`${layout.releases}/${name}`, { recursive: true, force: true });
}

/** Without the Datacube installed: only change the CLI file. updated=false when already in the manifest version. */
export async function updateCliOnly(layout: Layout, env: Env, doFetch: typeof fetch = fetch): Promise<{ updated: boolean; version: string; node: boolean | null }> {
  const source = new ReleaseSource(env, layout.accessKey(env), doFetch);
  const manifest = await fetchManifest(source);
  const updated = await updateCliFile(layout, manifest, source, CLI_VERSION);
  let node: boolean | null = null;
  try { if (await updateRuntimeNode(layout, manifest, doFetch)) node = true; } catch { node = false; }
  return { updated, node, version: updated && manifest.cli ? manifest.cli.version : CLI_VERSION };
}

export class NotInstalledError extends Error {}
export class UpdateRunningError extends Error { constructor() { super('Datacube is already being updated on this computer.'); } }

export async function startRun(layout: Layout, env: Env): Promise<{ code: number; state: InstallState; log: string }> {
  const state = layout.installed();
  if (!state) throw new NotInstalledError();
  const r = await runScript(layout, state, ['up'], env);
  return { ...r, state };
}

export async function stopRun(layout: Layout, env: Env): Promise<{ code: number; log: string }> {
  const state = layout.installed();
  if (!state) throw new NotInstalledError();
  return runScript(layout, state, ['down'], env);
}

/** Remove the installation. Without deleteData, the volumes and secrets stay (a `datacube install` then returns with the same data). */
export async function uninstallRun(layout: Layout, env: Env, deleteData: boolean): Promise<{ code: number; log: string }> {
  const state = layout.installed();
  if (!state) throw new NotInstalledError();
  let r = await runScript(layout, state, deleteData ? ['purge', '--yes'] : ['down'], env);
  // If the script failed (incomplete package, refused folder, Compose without files), remove the containers from the project
  // directly on Docker by the Compose label: Uninstall can never leave Datacube running.
  if (r.code !== 0 && removeProjectContainers(state.project, deleteData)) r = { code: 0, log: r.log };
  if (r.code !== 0) return r;
  rmSync(layout.releases, { recursive: true, force: true });
  rmSync(layout.stateFile, { force: true });
  rmSync(layout.setupDoneFile, { force: true });
  unregisterLink(layout);
  return r;
}

/** Remove the containers (and, when deleting the data, the volumes) from the Compose project by label. true if nothing was running. */
export function removeProjectContainers(project: string, deleteData: boolean, docker = 'docker'): boolean {
  const run = (args: string[]) => spawnSync(docker, args, { encoding: 'utf8', timeout: 120_000, windowsHide: true });
  const label = `label=com.docker.compose.project=${project}`;
  const list = (args: string[]) => { const r = run(args); return r.status === 0 ? r.stdout.split(/\s+/).filter(Boolean) : null; };
  const containers = list(['ps', '-aq', '--filter', label]);
  if (containers === null) return false;
  if (containers.length && run(['rm', '-f', ...containers]).status !== 0) return false;
  if (deleteData) {
    const volumes = list(['volume', 'ls', '-q', '--filter', label]) ?? [];
    if (volumes.length) run(['volume', 'rm', '-f', ...volumes]);
  }
  const left = list(['ps', '-q', '--filter', label]);
  return left !== null && left.length === 0;
}

/**
 * * Private versions: enter the image log (ghcr.io) with the same key, by Docker (the key goes through the default input
 * and is stored by Docker himself). Without key or with public address, it does nothing.
 */
export function registryLogin(layout: Layout, env: Env): boolean {
  if (!env.DATACUBE_RELEASES_URL?.startsWith('github:')) return true;
  const key = layout.accessKey(env);
  if (!key) return true;
  const r = spawnSync('docker', ['login', 'ghcr.io', '--username', 'datacube', '--password-stdin'], { input: key, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return r.status === 0;
}
