// Bridge between Datacube Setup (Windows window, distribution/setup/) and CLI. Setup does not repeat logic: Call these commands with
// Node and CLI that it installed itself and only shows the result.
//
//   datacube setup check --json [--port N] machine check in JSON (Docker, memory, disk, port) datacube
//   setup install --progress-file F [--port N] [--project P]
//                                                    installs without questions and writes the progress in F, a single line, rerecorded:
//                                                      <0-100>|<text> during setup,
//                                                      done|<address> on completion (includes the first administrator link),
//                                                      error|<text>|<log>
//   datacube open turns Datacube on if it is stopped and opens in the browser (Sendback menu) datacube
//   open-link < address> meets the "Update" button of Datacube in the browser (datacube://update?ticket=...)
//
// The access key arrives by the DATACUBE_RELEASES_TOKEN variable (never by command line) and the `setup install` guard
// only for this user, for the following updates.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from '../types.ts';
import { UsageError } from '../output.ts';
import { openInBrowser } from '../interactive/browser-login.ts';
import { Layout, validPort, validProject } from './layout.ts';
import type { Env } from './layout.ts';
import { installRun, newState, prepare, startRun, updateRun } from './installer.ts';
import { claimTicket, logLink, registerLink, ticketOf } from './link.ts';
import { updateNotice } from './notice.ts';
import { noteLatest } from './update-status.ts';
import { checkComputer, mib, systemProbes } from './checks.ts';
import type { CheckResult } from './checks.ts';
import { setupRequired, setupUrl } from './engine.ts';
import { AccessKeyError, ReleaseSource, fetchManifest } from './releases.ts';
import type { Requirements } from './releases.ts';
import { installerText as t } from './strings.ts';

/** Bar slice per step: download takes most of the time and walks bytes of images. */
const STAGE_PERCENT: Record<string, number> = { download: 2, database: 72, catalog: 80, services: 88, ready: 96 };
const STAGE_TEXT: Record<string, string> = {
  download: 'Downloading services', database: 'Preparing the database', catalog: 'Preparing the catalog',
  services: 'Starting Datacube', ready: 'Checking that everything answers',
};

export function progressPercent(stage: string, done: number, total: number): number {
  if (stage === 'download' && total > 0) return Math.min(70, 2 + Math.floor((done / total) * 68));
  return STAGE_PERCENT[stage] ?? 0;
}

function writeProgress(file: string, line: string): void {
  // Full rule (temporary file + rename): Setup reads at any time and never sees half line.
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${line.replace(/[\r\n]+/g, ' ')}\n`);
  renameSync(tmp, file);
}

function readBytes(releaseDir: string): Record<string, number> {
  try { return (JSON.parse(readFileSync(join(releaseDir, 'distribution', 'release.json'), 'utf8')) as { bytes?: Record<string, number> }).bytes ?? {}; } catch { return {}; }
}

export const portOf = (value: unknown): number | undefined => {
  if (value === undefined) return undefined;
  const port = validPort(value);
  if (!port) throw new UsageError('--port must be a number from 1024 to 65535.');
  return port;
};

/** Compact profile requirements (distribution/profiles/compact.json) to check before you have the access key. */
export const DEFAULT_REQUIREMENTS: Requirements = { hostAvailableRamMiB: 1840, comfortRamMiB: 2944, diskFreeGiB: 6, composeMin: '2.20.0' };

/** One line per item, `item|status|texto`, for the Setup window read without JSON. */
export function checkLines(c: CheckResult, r: Requirements, port: number): string[] {
  const url = `http://localhost:${port}`;
  const docker = c.docker.status === 'ok' ? t.dockerRunning(c.docker.version ?? '') : c.docker.kind === 'missing' ? t.dockerMissing : c.docker.kind === 'stopped' ? t.dockerStopped : t.composeOld(c.docker.compose ?? '?', r.composeMin);
  return [
    `docker|${c.docker.status}|${c.docker.status === 'ok' ? docker : `${docker}|${c.docker.kind}`}`,
    `memory|${c.memory.status}|${t.memoryLow(mib(c.memory.freeMiB), mib(r.hostAvailableRamMiB))}`,
    `disk|${c.disk.status}|${t.diskOk(`${c.disk.freeGiB} GB`, `${r.diskFreeGiB} GB`)}`,
    `port|${c.port.status}|${c.port.status === 'ok' ? t.portFree(url) : t.portBusy(url)}`,
    `ready|${c.docker.status === 'ok' && c.disk.status === 'ok' ? 'ok' : 'fail'}|`,
  ];
}

const check: Command = {
  path: ['setup', 'check'],
  summary: 'Check this computer for the Datacube Setup window.',
  maxArgs: 0,
  options: {
    json: { type: 'boolean', description: 'Print JSON instead of one line per item.' },
    port: { type: 'string', description: 'Port to check (default 8470).' },
  },
  async run(ctx) {
    const layout = new Layout(ctx.io.env);
    const port = portOf(ctx.flags.port) ?? 8470;
    // With the key (or public versions), it uses the requirements of the version; without it, the ones of the compact profile.
    let requirements = DEFAULT_REQUIREMENTS;
    let version: string | null = null;
    try {
      const prepared = await prepare(layout, ctx.io.env);
      requirements = prepared.requirements;
      version = prepared.manifest.latest;
    } catch { /* no key or no internet: matches standard requirements */ }
    const c = await checkComputer(requirements, { port, folder: layout.root }, systemProbes(ctx.io.env));
    if (ctx.flags.json === true) ctx.out.stdout(`${JSON.stringify({ version, requirements, ...c })}\n`);
    else ctx.out.stdout(`${checkLines(c, requirements, port).join('\n')}\n`);
  },
};

/** Progress lines from `setup install` use the same format as the file, with `<0-100>|<text>`, `done|<address>` or `error|<text>|<log>`. */
export type SetupLine = string;

/**
 * * Install no questions (the Windows window and the window in the Mac browser use this same function). The access key, if
 * it came by DATACUBE_RELEASES_TOKEN, is saved only for this user. Returns the last line (done... or error...).
 */
export async function setupInstall(env: Env, opts: { port?: number }, onLine: (line: SetupLine) => void): Promise<SetupLine> {
  const layout = new Layout(env);
  const emit = (line: string): string => { const l = line.replace(/[\r\n]+/g, ' '); onLine(l); return l; };
  emit(`1|${t.gettingReady}`);
  let prepared;
  try { prepared = await prepare(layout, env); } catch (e) {
    return emit(`error|${e instanceof AccessKeyError ? 'The access key was not accepted. Check it and try again.' : 'Could not reach the Datacube downloads. Check the internet connection.'}|`);
  }
  // The key came by variable: save only for this user, for the following updates.
  if (env.DATACUBE_RELEASES_TOKEN) layout.saveAccessKey(env.DATACUBE_RELEASES_TOKEN, env);
  const state = newState(layout, prepared.manifest.latest, opts.port ? { port: opts.port } : {});
  const bytes = readBytes(prepared.releaseDir);
  const total = Object.values(bytes).reduce((a, b) => a + b, 0);
  const downloaded = new Set<string>();
  let stage = 'download';
  let setup: boolean | null = null;
  const show = (): void => {
    const done = [...downloaded].reduce((a, n) => a + (bytes[n] ?? 0), 0);
    emit(`${progressPercent(stage, done, total)}|${STAGE_TEXT[stage] ?? stage}`);
  };
  show();
  const r = await installRun(layout, state, env, e => {
    if (e.kind === 'step') { stage = e.step; show(); }
    else if (e.kind === 'download') { downloaded.add(e.image); show(); }
    else if (e.kind === 'setup') setup = e.required;
  }).catch((): { code: number; log: string } => ({ code: 1, log: layout.logs }));
  if (r.code !== 0) return emit(`error|Datacube could not be installed.|${r.log}`);
  const base = layout.publicUrl(state.port, env);
  const url = setup === false ? base : (setupUrl(layout, state.port, env) ?? base);
  return emit(`done|${url}`);
}

const install: Command = {
  path: ['setup', 'install'],
  summary: 'Install Datacube for the Setup window, writing progress to a file.',
  maxArgs: 0,
  options: {
    'progress-file': { type: 'string', description: 'File the progress line is written to.' },
    port: { type: 'string', description: 'Port for the local address (default 8470).' },
    project: { type: 'string', description: 'Docker Compose project name.' },
  },
  async run(ctx) {
    const file = ctx.flags['progress-file'];
    if (typeof file !== 'string' || !file) throw new UsageError('--progress-file is required.');
    const port = portOf(ctx.flags.port);
    const project = ctx.flags.project === undefined ? undefined : validProject(ctx.flags.project);
    if (project === null) throw new UsageError('--project must use lowercase letters, digits, - and _.');
    const env = project ? { ...ctx.io.env, DATACUBE_PROJECT: project } : ctx.io.env;
    const last = await setupInstall(env, port ? { port } : {}, line => writeProgress(file, line));
    if (last.startsWith('error|')) throw new Error(last.split('|')[1]);
  },
};

const open: Command = {
  path: ['open'],
  summary: 'Start Datacube if it is stopped and open it in the browser.',
  maxArgs: 0,
  async run(ctx) {
    const layout = new Layout(ctx.io.env);
    const state = layout.installed();
    if (!state) throw new Error(t.notInstalled);
    const base = layout.publicUrl(state.port, ctx.io.env);
    if ((await setupRequired(base)) === null) {
      ctx.out.stdout(`Starting Datacube...\n`);
      const r = await startRun(layout, ctx.io.env);
      if (r.code !== 0) throw new Error(`${t.failed} ${t.failedLog(r.log)}`);
    }
    const required = await setupRequired(base);
    const url = required === true ? (setupUrl(layout, state.port, ctx.io.env) ?? base) : base;
    openInBrowser(url);
    ctx.out.stdout(`${base}\n`);
    // Already opened: registers the datacube:// address (who installed before it) and leaves the new version in Settings › Advanced.
    registerLink(layout);
    await updateNotice(ctx.io.env).catch(() => null);
  },
};

const openLink: Command = {
  path: ['open-link'],
  summary: 'Handle a datacube:// address opened by the browser (used by the Update button).',
  usage: '<address>',
  maxArgs: 1,
  async run(ctx) {
    const layout = new Layout(ctx.io.env);
    try {
      const ticket = ticketOf(ctx.args[0] ?? '');
      if (!ticket) throw new UsageError('This is not a Datacube update address.');
      const state = layout.installed();
      if (!state) throw new Error(t.notInstalled);
      const action = await claimTicket(layout.publicUrl(state.port, ctx.io.env), ticket);
      if (!action) throw new Error('No administrator asked for this in Datacube, or the request expired. Use the Update button again.');
      if (action === 'check') {
        const manifest = await fetchManifest(new ReleaseSource(ctx.io.env, layout.accessKey(ctx.io.env)));
        noteLatest(layout, manifest);
        logLink(layout, `check: ${manifest.latest}`);
        ctx.out.stdout(`${manifest.latest}\n`);
        return;
      }
      logLink(layout, 'update: started');
      const r = await updateRun(layout, ctx.io.env, (step, ok) => logLink(layout, `update: ${step} ${ok ? 'ok' : 'failed'}`));
      if (r.code !== 0) throw new Error(`${t.failed} ${t.failedLog(r.log ?? layout.logs)}`);
      logLink(layout, `update: ${r.to}`);
      ctx.out.stdout(`${t.upToDate(r.to)}\n`);
    } catch (e) { logLink(layout, `error: ${(e as Error).message}`); throw e; }
  },
};

export const setupBridgeCommands: Command[] = [check, install, open, openLink];
