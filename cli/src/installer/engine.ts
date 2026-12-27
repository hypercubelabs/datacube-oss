// Runs the package CLI (datacube.sh / datacube.ps1) with DATACUBE_HOME, port and installation project, reading the milestones
// "::datacube-progress:" to the screen. Everything that the script prints goes to log/ record (never secrets: script does not print them).
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Env, InstallState, Layout } from './layout.ts';
import { adaptReleaseForEmulation } from './emulation.ts';

export type ProgressEvent =
  | { kind: 'step'; step: string }
  | { kind: 'download'; image: string; cached: boolean }
  | { kind: 'setup'; required: boolean }
  | { kind: 'done'; url: string }
  | { kind: 'line'; text: string };

const MARK = '::datacube-progress:: ';

export function parseLine(line: string): ProgressEvent {
  if (!line.startsWith(MARK)) return { kind: 'line', text: line };
  const [what = '', a = '', b = ''] = line.slice(MARK.length).trim().split(/\s+/);
  if (what === 'step') return { kind: 'step', step: a };
  if (what === 'download') return { kind: 'download', image: a, cached: b === 'cached' };
  if (what === 'setup-ticket') return { kind: 'setup', required: true };
  if (what === 'setup-ready') return { kind: 'setup', required: false };
  if (what === 'done') return { kind: 'done', url: a };
  return { kind: 'line', text: line };
}

export interface RunOptions {
  onEvent?: (e: ProgressEvent) => void;
  signal?: AbortSignal;
  extraEnv?: Env;
  /** Inherit the terminal (for commands that talk to the person, as restor). */
  inherit?: boolean;
}

export function scriptEnv(layout: Layout, state: Pick<InstallState, 'port' | 'project'>, env: Env): Env {
  return {
    ...env,
    DATACUBE_HOME: layout.home,
    DATACUBE_PORT: String(state.port),
    DATACUBE_PROJECT: state.project,
    DATACUBE_PROGRESS: '1',
    // The package never opens the browser itself: CLI is the opener, which also shows the address.
    DATACUBE_NO_BROWSER: '1',
  };
}

export function runScript(layout: Layout, state: Pick<InstallState, 'version' | 'port' | 'project'>, args: string[], env: Env, opts: RunOptions = {}): Promise<{ code: number; log: string }> {
  mkdirSync(layout.logs, { recursive: true });
  mkdirSync(layout.home, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const log = join(layout.logs, `${args[0] ?? 'run'}-${stamp}.log`);
  const file = createWriteStream(log);
  const script = layout.script(state.version);
  // Apple Chip: larger memory limits for emulated amd64 images (packages published before fixing in datacube.sh).
  try { adaptReleaseForEmulation(layout.release(state.version)); } catch { /* without writing permission: script follows as is */ }
  const [cmd, argv] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args]]
    : ['sh', [script, ...args]];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd as string, argv as string[], {
      env: { ...scriptEnv(layout, state, env), ...opts.extraEnv },
      stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      signal: opts.signal,
    });
    let buffer = '';
    const feed = (chunk: Buffer): void => {
      file.write(chunk);
      buffer += chunk.toString('utf8');
      let i: number;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).replace(/\r$/, '');
        buffer = buffer.slice(i + 1);
        opts.onEvent?.(parseLine(line));
      }
    };
    child.stdout?.on('data', feed);
    child.stderr?.on('data', (chunk: Buffer) => file.write(chunk));
    child.on('error', e => { file.end(); if ((e as { name?: string }).name === 'AbortError') resolve({ code: 130, log }); else reject(e); });
    child.on('close', code => { if (buffer) opts.onEvent?.(parseLine(buffer)); file.end(); resolve({ code: code ?? 1, log }); });
  });
}

/** Address of the screen to create the administrator, with the 10-minute link that the package recorded in home/secrets (only this user). */
export function setupUrl(layout: Layout, port: number, env: Env = process.env): string | null {
  try {
    const raw = readFileSync(join(layout.home, 'secrets', 'browser_setup_ticket'), 'utf8');
    const { token } = JSON.parse(raw) as { token?: string };
    return token && /^[A-Za-z0-9_-]+$/.test(token) ? `${layout.publicUrl(port, env)}/auth/setup#setup=${token}` : null;
  } catch { return null; }
}

/** Has the administrator account been created? (GET /auth/state, public, the same as the query package.)
 * `target`: the port (127.0.0.1 address) or the installation address; with its own address, only it accepts the login. */
export async function setupRequired(target: number | string, doFetch: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const base = typeof target === 'number' ? `http://127.0.0.1:${target}` : target;
    const r = await doFetch(`${base}/auth/state`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (!r.ok) return null;
    const s = (await r.json()) as { setupRequired?: unknown };
    return typeof s.setupRequired === 'boolean' ? s.setupRequired : null;
  } catch { return null; }
}
