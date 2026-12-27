// Installation commands on this computer: install, update, start, stop, status, doctor, uninstall.
// `install` in a terminal opens the first guided run; in script, it follows without questions (--yes).
import { rmSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import type { Command, Ctx } from '../types.ts';
import { UsageError } from '../output.ts';
import { installerText as t } from './strings.ts';
import { Layout, humanBytes, validBind, validPort, validProject, validPublicUrl } from './layout.ts';
import { NotInstalledError, installRun, newState, prepare, startRun, stopRun, uninstallRun, updateCliOnly, updateRun } from './installer.ts';
import { checkComputer, mib, systemProbes } from './checks.ts';
import { runScript } from './engine.ts';
import { AccessKeyError } from './releases.ts';
import { setupBridgeCommands } from './setup-bridge.ts';
import { setupWindowCommands } from './setup-window.ts';

async function ask(ctx: Ctx, question: string): Promise<string> {
  if (!ctx.io.isTTY) return '';
  const rl = createInterface({ input: ctx.io.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}

const installed = (layout: Layout) => {
  const state = layout.installed();
  if (!state) throw new NotInstalledError(t.notInstalled);
  return state;
};

async function prepareOrExplain(layout: Layout, env: Record<string, string | undefined>) {
  try { return await prepare(layout, env); } catch (e) {
    if (e instanceof AccessKeyError) throw new Error('The configured release server requires authentication. Run datacube in a terminal to paste your access key, or set DATACUBE_RELEASES_TOKEN.');
    throw e;
  }
}

const failWithLog = (log: string): never => { throw new Error(`${t.failed} ${t.failedLog(log)} ${t.failedRetry}`); };

const install: Command = {
  path: ['install'],
  summary: t.installSummary,
  maxArgs: 0,
  options: {
    port: { type: 'string', description: 'Port for the local address (default 8470).' },
    project: { type: 'string', description: 'Docker Compose project name (default datacube). Use another one next to an existing installation.' },
    yes: { type: 'boolean', short: 'y', description: 'Do not ask questions (scripts).' },
  },
  async run(ctx) {
    const port = ctx.flags.port === undefined ? undefined : validPort(ctx.flags.port);
    if (port === null) throw new UsageError('--port must be a number from 1024 to 65535.');
    const project = ctx.flags.project === undefined ? undefined : validProject(ctx.flags.project);
    if (project === null) throw new UsageError('--project must use lowercase letters, digits, - and _.');
    const env = project ? { ...ctx.io.env, DATACUBE_PROJECT: project } : ctx.io.env;
    if (ctx.io.isTTY && ctx.flags.yes !== true) {
      const { startWizard } = await import('./wizard.ts');
      const code = await startWizard(env, { skipChoice: true, ...(port ? { port } : {}) });
      if (code !== 0) throw new Error(t.failed);
      return;
    }
    const layout = new Layout(env);
    ctx.out.stdout(`${t.gettingReady}...\n`);
    const prepared = await prepareOrExplain(layout, env);
    const state = newState(layout, prepared.manifest.latest, port ? { port } : {});
    const check = await checkComputer(prepared.requirements, { port: state.port, folder: layout.root }, systemProbes(env));
    if (check.docker.status === 'fail') throw new Error(check.docker.kind === 'missing' ? t.dockerMissing : check.docker.kind === 'stopped' ? t.dockerStopped : t.composeOld(check.docker.compose ?? '?', prepared.requirements.composeMin));
    if (check.disk.status === 'fail') throw new Error(t.diskLow(`${check.disk.freeGiB} GB`, `${prepared.requirements.diskFreeGiB} GB`));
    if (check.port.status === 'fail') throw new Error(t.portBusy(`http://127.0.0.1:${state.port}`));
    ctx.out.stdout(`${t.installing} ${state.version}...\n`);
    let last = '';
    const r = await installRun(layout, state, env, e => {
      if (e.kind === 'step' && t.stages[e.step] && e.step !== last) { last = e.step; ctx.out.stdout(`  ${t.stages[e.step]}...\n`); }
    });
    if (r.code !== 0) failWithLog(r.log);
    ctx.out.stdout(`${t.runningAt(layout.publicUrl(state.port, env))}\n`);
  },
};

const update: Command = {
  path: ['update'],
  summary: t.updateSummary,
  maxArgs: 0,
  options: {
    yes: { type: 'boolean', short: 'y', description: 'Do not ask before restarting Datacube.' },
    auto: { type: 'string', description: 'on or off: update the CLI by itself when it opens (Datacube always asks).' },
  },
  async run(ctx) {
    const layout = new Layout(ctx.io.env);
    if (ctx.flags.auto !== undefined) {
      if (ctx.flags.auto !== 'on' && ctx.flags.auto !== 'off') throw new UsageError('--auto must be on or off.');
      layout.autoUpdateCli = ctx.flags.auto === 'on';
      // The next opening consults the manifesto at the time, without waiting for the saved consultation to win.
      rmSync(layout.updateCheckFile, { force: true });
      ctx.out.stdout(`${layout.autoUpdateCli ? t.autoOn : t.autoOff}\n`);
      return;
    }
    const state = layout.installed();
    if (ctx.flags.yes !== true) {
      if (!ctx.io.isTTY) throw new UsageError('Run datacube update --yes in scripts.');
      if (!/^y(es)?$/i.test(await ask(ctx, state ? t.confirmUpdate : t.confirmCliUpdate))) { ctx.out.stdout(`${t.cancelled}\n`); return; }
    }
    if (!state) {
      const r = await updateCliOnly(layout, ctx.io.env);
      ctx.out.stdout(`${r.updated ? t.cliOnlyUpdated(r.version) : t.cliOnlyUpToDate(r.version)}
`);
      if (r.node !== null) ctx.out.stdout(`  ${r.node ? '✓' : '✗'} ${t.nodeUpdated}\n`);
      return;
    }
    const marks: Record<string, string> = { cli: t.cliUpdated, node: t.nodeUpdated, backup: t.backupSaved, download: t.downloadedChanges, restart: t.restartedIntact, rollback: 'Went back to the previous version' };
    const r = await updateRun(layout, ctx.io.env, (step, ok) => ctx.out.stdout(`  ${ok ? '✓' : '✗'} ${marks[step]}\n`));
    if (r.from === r.to) { ctx.out.stdout(`${t.upToDate(state.version)}\n`); return; }
    if (r.code !== 0) failWithLog(r.log ?? layout.logs);
    ctx.out.stdout(`\n✔ ${t.upToDate(r.to)}\n`);
  },
};

const start: Command = {
  path: ['start'], summary: t.startSummary, maxArgs: 0,
  async run(ctx) {
    const r = await startRun(new Layout(ctx.io.env), ctx.io.env);
    if (r.code !== 0) failWithLog(r.log);
    ctx.out.stdout(`${t.started(new Layout(ctx.io.env).publicUrl(r.state.port, ctx.io.env))}\n`);
  },
};

const stop: Command = {
  path: ['stop'], summary: t.stopSummary, maxArgs: 0,
  async run(ctx) {
    const r = await stopRun(new Layout(ctx.io.env), ctx.io.env);
    if (r.code !== 0) failWithLog(r.log);
    ctx.out.stdout(`${t.stopped}\n`);
  },
};

const doctor: Command = {
  path: ['doctor'], summary: t.doctorSummary, maxArgs: 0,
  async run(ctx) {
    const layout = new Layout(ctx.io.env);
    const state = layout.installed();
    if (!state) {
      const prepared = await prepareOrExplain(layout, ctx.io.env);
      const c = await checkComputer(prepared.requirements, { port: 8470, folder: layout.root }, systemProbes(ctx.io.env));
      const r = prepared.requirements;
      ctx.out.stdout(`${t.checking}\n`);
      ctx.out.stdout(`  ${c.docker.status === 'ok' ? '✓' : '✗'} ${c.docker.status === 'ok' ? t.dockerRunning(c.docker.version ?? '') : c.docker.kind === 'missing' ? t.dockerMissing : t.dockerStopped}\n`);
      ctx.out.stdout(`  ${c.memory.status === 'ok' ? '✓' : '!'} ${t.memoryLow(mib(c.memory.freeMiB), mib(r.hostAvailableRamMiB))}\n`);
      ctx.out.stdout(`  ${c.disk.status === 'ok' ? '✓' : '✗'} ${t.diskOk(`${c.disk.freeGiB} GB`, `${r.diskFreeGiB} GB`)}\n`);
      ctx.out.stdout(`  ${c.port.status === 'ok' ? '✓' : '✗'} ${c.port.status === 'ok' ? t.portFree('http://127.0.0.1:8470') : t.portBusy('http://127.0.0.1:8470')}\n`);
      if (prepared.manifest.downloadBytes) ctx.out.stdout(`${t.willDownload(humanBytes(prepared.manifest.downloadBytes))}\n`);
      return;
    }
    const r = await runScript(layout, state, ['doctor'], ctx.io.env, { inherit: true });
    if (r.code !== 0) throw new Error(t.failed);
  },
};

const status: Command = {
  path: ['status'], summary: 'Show whether Datacube is running on this computer.', maxArgs: 0,
  async run(ctx) {
    const layout = new Layout(ctx.io.env);
    const state = installed(layout);
    ctx.out.stdout(`Datacube ${state.version} · ${layout.publicUrl(state.port, ctx.io.env)} · ${layout.root}\n`);
    const r = await runScript(layout, state, ['status'], ctx.io.env, { inherit: true });
    if (r.code !== 0) throw new Error(t.failed);
  },
};

const uninstall: Command = {
  path: ['uninstall'], summary: t.uninstallSummary, maxArgs: 0,
  options: {
    'delete-data': { type: 'boolean', description: 'Also delete all data, secrets and backups on this computer.' },
    yes: { type: 'boolean', short: 'y', description: 'Do not ask (with --delete-data, still requires typing delete in a terminal).' },
    confirm: { type: 'string', description: 'The word "delete", already confirmed by the person in the Datacube Setup window.' },
  },
  async run(ctx) {
    const layout = new Layout(ctx.io.env);
    installed(layout);
    const deleteData = ctx.flags['delete-data'] === true;
    // The Windows uninstaller (Datacube Setup) has already asked in the window itself and passes the word typed.
    const confirmedByWindow = deleteData && ctx.flags.confirm === 'delete';
    if (!confirmedByWindow && (ctx.flags.yes !== true || deleteData)) {
      if (!ctx.io.isTTY && !(ctx.flags.yes === true && !deleteData)) {
        // Erasing data is on purpose only with someone typing "delete" into a terminal: no script erases data alone.
        throw new UsageError(deleteData ? '--delete-data erases all data and always asks you to type "delete" in a terminal; --yes does not skip it.' : 'Run it in a terminal to confirm, or pass --yes.');
      }
      const answer = await ask(ctx, deleteData ? t.uninstallDataConfirm : t.uninstallConfirm);
      if (deleteData ? answer !== 'delete' : !/^y(es)?$/i.test(answer)) { ctx.out.stdout(`${t.cancelled}\n`); return; }
    }
    const r = await uninstallRun(layout, ctx.io.env, deleteData);
    if (r.code !== 0) failWithLog(r.log);
    ctx.out.stdout(`${deleteData ? t.uninstalledAll : t.uninstalled}\n`);
  },
};

const address: Command = {
  path: ['address'], summary: t.addressSummary, usage: '[url]', maxArgs: 1,
  options: {
    bind: { type: 'string', description: 'IPv4 address of this computer where the port opens (default 0.0.0.0 with an own address).' },
    local: { type: 'boolean', description: 'Go back to http://127.0.0.1 only (this computer).' },
  },
  async run(ctx) {
    const layout = new Layout(ctx.io.env);
    const state = installed(layout);
    const [value] = ctx.args;
    if (value === undefined && ctx.flags.local !== true) { ctx.out.stdout(`${layout.publicUrl(state.port, ctx.io.env)}\n`); return; }
    if (value !== undefined && ctx.flags.local === true) throw new UsageError(t.addressBoth);
    const url = value === undefined ? null : validPublicUrl(value);
    if (value !== undefined && url === null) throw new UsageError(t.addressInvalid);
    const bind = ctx.flags.bind === undefined ? undefined : validBind(ctx.flags.bind);
    if (bind === null) throw new UsageError(t.bindInvalid);
    if (bind !== undefined && url === null) throw new UsageError(t.addressBindNeedsUrl);
    layout.writeAddress(url, bind);
    // The command line address of the caller cannot win the newly recorded file.
    const env = { ...ctx.io.env, DATACUBE_PUBLIC_URL: undefined, DATACUBE_BIND: undefined };
    ctx.out.stdout(`${t.addressApplying}\n`);
    const r = await startRun(layout, env);
    if (r.code !== 0) failWithLog(r.log);
    ctx.out.stdout(`${t.started(layout.publicUrl(state.port, env))}\n`);
  },
};

export const installerCommands: Command[] = [install, update, start, stop, status, doctor, address, uninstall, ...setupBridgeCommands, ...setupWindowCommands];
