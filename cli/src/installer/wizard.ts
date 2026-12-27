// First guided execution of the installer.
// Boas-vindas → Machine check → installation with progress → administrator in browser → ready.
// Without JSX: the code runs directly by Node (type removal), then the elements exit createElement.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createElement as h, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Text, render, useApp, useInput } from 'ink';
import { GraphicsContext, TessImage } from '../interactive/tess-image.ts';
import { detectGraphics, imageStdout } from '../interactive/terminal-image.ts';
import { openInBrowser } from '../interactive/browser-login.ts';
import { CLI_VERSION } from '../version.ts';
import { installerText as t } from './strings.ts';
import { Layout, humanBytes, humanDuration, validPort, projectFor } from './layout.ts';
import type { Env, InstallState } from './layout.ts';
import { installRun, newState, prepare } from './installer.ts';
import type { Prepared } from './installer.ts';
import { blocking, checkComputer, mib, systemProbes } from './checks.ts';
import type { CheckResult } from './checks.ts';
import { setupRequired, setupUrl } from './engine.ts';
import { releasesUrl, AccessKeyError, ChecksumError } from './releases.ts';

const C = { ink: '#EEEEEA', steel: '#9C9EA3', dim: '#6E7076', lime: '#C7FF9F', warn: '#E8C77A', err: '#FF9E8A' } as const;
const STAGES = ['download', 'database', 'catalog', 'services', 'ready'] as const;
const DOCKER_PAGE = 'https://www.docker.com/products/docker-desktop/';

export type WizardResult = 'start' | 'connect' | 'quit';

export interface WizardProps {
  env: Env;
  reduceMotion: boolean;
  skipChoice?: boolean;
  port?: number;
  /** Login of this CLI to the new installation, by the browser (the same session that just created the administrator). Returns e-mail. */
  signIn?: (host: string, open: (url: string) => void) => Promise<string | null>;
  onExit: (r: WizardResult) => void;
  /** Testes trocam a rede e o Docker. */
  deps?: Partial<Deps>;
}

interface Deps {
  prepare: typeof prepare;
  checkComputer: typeof checkComputer;
  installRun: typeof installRun;
  setupRequired: typeof setupRequired;
  setupUrl: typeof setupUrl;
  open: (url: string) => void;
  now: () => number;
}

type Screen =
  | { kind: 'choose'; selected: number }
  | { kind: 'preparing' }
  | { kind: 'check'; result: CheckResult; selected: number }
  | { kind: 'port'; value: string; error?: string }
  | { kind: 'key'; value: string; wrong: boolean }
  | { kind: 'installing' }
  | { kind: 'admin'; url: string | null }
  | { kind: 'signin' }
  | { kind: 'done'; account: string | null }
  | { kind: 'error'; lines: string[] };

interface Option { label: string; hint?: string; run: () => void }

const row = (...children: ReactNode[]): ReactNode => h(Text, null, ...children);
const dim = (text: string): ReactNode => h(Text, { color: C.dim }, text);
const steel = (text: string): ReactNode => h(Text, { color: C.steel }, text);
const mark = (color: string, sign: string) => (text: ReactNode, key?: string): ReactNode => h(Text, { key }, '  ', h(Text, { color }, sign), ' ', text);
const ok = mark(C.lime, '✓');
const warn = mark(C.warn, '!');
const fail = mark(C.err, '✗');

function Options({ options, selected }: { options: Option[]; selected: number }): ReactNode {
  return h(Box, { flexDirection: 'column' }, ...options.map((o, i) => h(Box, { key: i, flexDirection: 'column' },
    i === selected
      ? h(Text, { color: C.lime }, `  › ${i + 1}. ${o.label}`, o.hint && !o.hint.startsWith('\n') ? h(Text, { color: C.dim }, ` ${o.hint}`) : '')
      : h(Text, null, `    ${i + 1}. ${o.label}`, o.hint && !o.hint.startsWith('\n') ? h(Text, { color: C.dim }, ` ${o.hint}`) : ''),
    o.hint?.startsWith('\n') ? h(Text, { color: C.dim }, `     ${o.hint.slice(1)}`) : null)));
}

/** Sum of the bytes of the images in the package (release.json) for the download bar. */
function readBytes(releaseDir: string): Record<string, number> {
  try { return (JSON.parse(readFileSync(join(releaseDir, 'distribution', 'release.json'), 'utf8')) as { bytes?: Record<string, number> }).bytes ?? {}; } catch { return {}; }
}

function installDocker(): void {
  // winget asks for Windows permission in a window itself; CLI continues and the person chooses "check again" later.
  try {
    const child = spawn('cmd.exe', ['/c', 'start', '""', 'winget', 'install', '-e', '--id', 'Docker.DockerDesktop', '--accept-package-agreements', '--accept-source-agreements'], { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
  } catch { /* without winget: the person uses the page */ }
}

export function Wizard(props: WizardProps): ReactNode {
  const { env, reduceMotion, onExit } = props;
  const deps: Deps = { prepare, checkComputer, installRun, setupRequired, setupUrl, open: openInBrowser, now: Date.now, ...props.deps };
  const layout = useRef(new Layout(env)).current;
  const app = useApp();
  const [screen, setScreen] = useState<Screen>(props.skipChoice ? { kind: 'preparing' } : { kind: 'choose', selected: 0 });
  const prepared = useRef<Prepared | null>(null);
  const state = useRef<InstallState | null>(null);
  const [stage, setStage] = useState<string>('download');
  const [doneStages, setDoneStages] = useState<string[]>([]);
  const [downloaded, setDownloaded] = useState<Set<string>>(new Set());
  const [, setTick] = useState(0);
  const started = useRef(0);
  const stageStarted = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const memoryAccepted = useRef(false);

  const finish = (r: WizardResult): void => { onExit(r); app.exit(); };
  const elapsed = (from: number): string => humanDuration(deps.now() - from);

  // Screen clock (step time).
  useEffect(() => {
    if (screen.kind !== 'installing' && screen.kind !== 'admin' && screen.kind !== 'preparing') return;
    const id = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(id);
  }, [screen.kind]);

  async function runChecks(): Promise<void> {
    setScreen({ kind: 'preparing' });
    try {
      if (!prepared.current) prepared.current = await deps.prepare(layout, env);
      const p = prepared.current;
      if (!state.current) state.current = newState(layout, p.manifest.latest, props.port ? { port: props.port } : {});
      const result = await deps.checkComputer(p.requirements, { port: state.current.port, folder: layout.root }, systemProbes(env));
      setScreen({ kind: 'check', result, selected: 0 });
    } catch (e) {
      if (e instanceof AccessKeyError) { setScreen({ kind: 'key', value: '', wrong: Boolean(layout.accessKey(env)) }); return; }
      const message = e instanceof ChecksumError ? t.badChecksum : /tar/.test(String((e as Error).message)) && (e as NodeJS.ErrnoException).code === 'ENOENT' ? t.needTar : t.unreachableReleases(releasesUrl(env));
      setScreen({ kind: 'error', lines: [message] });
    }
  }

  async function runInstall(): Promise<void> {
    const p = prepared.current!, s = state.current!;
    started.current = deps.now();
    stageStarted.current = deps.now();
    setStage('download');
    setDoneStages([]);
    setScreen({ kind: 'installing' });
    const controller = new AbortController();
    abort.current = controller;
    let setup: boolean | null = null;
    const r = await deps.installRun(layout, s, env, e => {
      if (e.kind === 'step') {
        setStage(prev => { if (prev !== e.step) setDoneStages(d => (d.includes(prev) ? d : [...d, prev])); return e.step; });
        stageStarted.current = deps.now();
      } else if (e.kind === 'download') setDownloaded(prev => new Set(prev).add(e.image));
      else if (e.kind === 'setup') setup = e.required;
    }, controller.signal).catch((): { code: number; log: string } => ({ code: 1, log: layout.logs }));
    abort.current = null;
    if (controller.signal.aborted) { setScreen({ kind: 'error', lines: [t.pausedResume] }); return; }
    if (r.code !== 0) { setScreen({ kind: 'error', lines: [t.failed, t.failedLog(r.log), t.failedRetry] }); return; }
    setDoneStages([...STAGES]);
    void p;
    if (setup === true) {
      const url = deps.setupUrl(layout, s.port, env);
      if (!url) { setScreen({ kind: 'error', lines: [t.setupLinkMissing] }); return; }
      deps.open(url);
      setScreen({ kind: 'admin', url });
    } else void afterAdmin();
  }

  async function afterAdmin(): Promise<void> {
    const host = layout.publicUrl(state.current!.port, env);
    let account: string | null = null;
    if (props.signIn) {
      setScreen({ kind: 'signin' });
      account = await props.signIn(host, url => deps.open(url)).catch(() => null);
    }
    setScreen({ kind: 'done', account });
  }

  // Wait for the administrator account to be created in the browser.
  useEffect(() => {
    if (screen.kind !== 'admin') return;
    let alive = true;
    const base = layout.publicUrl(state.current!.port, env);
    const poll = async (): Promise<void> => {
      while (alive) {
        if ((await deps.setupRequired(base)) === false) { if (alive) void afterAdmin(); return; }
        await new Promise(r => setTimeout(r, 2000));
      }
    };
    void poll();
    return () => { alive = false; };
  }, [screen.kind]);

  useEffect(() => { if (props.skipChoice) void runChecks(); }, []);

  const checkOptions = (result: CheckResult): Option[] => {
    const again: Option = { label: t.checkAgain, run: () => void runChecks() };
    const quit: Option = { label: t.quit, run: () => finish('quit') };
    const changePort: Option = { label: t.changeSettings.replace('the folder or ', ''), hint: `(${state.current!.port})`, run: () => setScreen({ kind: 'port', value: String(state.current!.port) }) };
    if (result.docker.kind === 'missing') {
      return [
        ...(process.platform === 'win32' ? [{ label: t.installDockerWinget, hint: t.installDockerWingetHint, run: () => installDocker() }] : []),
        { label: t.openDockerPage, run: () => deps.open(DOCKER_PAGE) },
        { label: t.installedCheckAgain, run: () => void runChecks() },
      ];
    }
    if (result.docker.status === 'fail') return [again, { label: t.openDockerPage, run: () => deps.open(DOCKER_PAGE) }, quit];
    if (result.port.status === 'fail') return [changePort, again, quit];
    if (result.disk.status === 'fail') return [again, quit];
    if (result.memory.status === 'warn' && !memoryAccepted.current) return [again, { label: t.installAnyway, hint: t.installAnywayHint, run: () => { memoryAccepted.current = true; void runInstall(); } }, quit];
    return [{ label: t.installNow, run: () => void runInstall() }, changePort];
  };

  const chooseOptions: Option[] = [
    { label: t.installHere, hint: `\n${t.installHereHint}`, run: () => void runChecks() },
    { label: t.connectExisting, hint: `\n${t.connectExistingHint}`, run: () => finish('connect') },
  ];

  useInput((input, key) => {
    if (screen.kind === 'choose' || screen.kind === 'check') {
      const options = screen.kind === 'choose' ? chooseOptions : checkOptions(screen.result);
      const n = Number(input);
      if (Number.isInteger(n) && n >= 1 && n <= options.length) { options[n - 1]!.run(); return; }
      if (key.upArrow) setScreen({ ...screen, selected: (screen.selected + options.length - 1) % options.length });
      else if (key.downArrow) setScreen({ ...screen, selected: (screen.selected + 1) % options.length });
      else if (key.return) options[screen.selected]!.run();
      else if (key.escape) { if (screen.kind === 'check' && !props.skipChoice) setScreen({ kind: 'choose', selected: 0 }); else finish('quit'); }
      return;
    }
    if (screen.kind === 'port') {
      if (key.escape) { void runChecks(); return; }
      if (key.return) {
        const port = validPort(screen.value);
        if (!port) { setScreen({ ...screen, error: '1024–65535' }); return; }
        state.current = { ...state.current!, port, project: layout.readState()?.project ?? layout.project ?? projectFor(port) };
        void runChecks();
        return;
      }
      if (key.backspace || key.delete) setScreen(s => (s.kind === 'port' ? { kind: 'port', value: s.value.slice(0, -1) } : s));
      else if (/^[0-9]+$/.test(input)) setScreen(s => (s.kind === 'port' ? { kind: 'port', value: (s.value + input).slice(0, 5) } : s));
      return;
    }
    if (screen.kind === 'key') {
      if (key.escape) { finish('quit'); return; }
      if (key.return) { const v = screen.value.trim(); if (v) { layout.saveAccessKey(v, env); void runChecks(); } return; }
      if (key.backspace || key.delete) setScreen(s => (s.kind === 'key' ? { ...s, value: s.value.slice(0, -1) } : s));
      else if (input && !key.ctrl && !key.meta) setScreen(s => (s.kind === 'key' ? { ...s, value: s.value + input.replace(/\s/g, '') } : s));
      return;
    }
    if (screen.kind === 'installing' && key.escape) { abort.current?.abort(); return; }
    if (screen.kind === 'admin') {
      if (key.escape) finish('quit');
      else if (input === 'r' && screen.url) deps.open(screen.url);
      return;
    }
    if (screen.kind === 'done') {
      if (key.return) finish('start');
      else if (input === 'o') deps.open(`${layout.publicUrl(state.current!.port, env)}/`);
      else if (key.escape) finish('quit');
      return;
    }
    if (screen.kind === 'error' && (key.return || key.escape)) finish('quit');
  });

  const url = state.current ? layout.publicUrl(state.current.port, env) : '';
  const big = h(TessImage, { state: screen.kind === 'done' ? 'answer' : 'idle', size: 'large', reduceMotion });
  const thinking = (label: string, detail: ReactNode, from: number, hint: string): ReactNode => h(Box, { flexDirection: 'row', gap: 2 },
    h(TessImage, { state: 'think', size: 'small', reduceMotion }),
    h(Box, { flexDirection: 'column', justifyContent: 'center' },
      row(h(Text, { bold: true, color: C.steel }, label), dim(` (${elapsed(from)} • ${hint})`)),
      h(Text, { color: C.dim }, '  └ ', detail)));

  switch (screen.kind) {
    case 'choose':
      return h(Box, { flexDirection: 'column', paddingTop: 1 },
        h(Box, { flexDirection: 'row', gap: 2 }, big, h(Box, { flexDirection: 'column', justifyContent: 'center' },
          row(h(Text, { bold: true }, t.welcome), dim(` v${CLI_VERSION}`)), steel(t.tagline), steel(t.license))),
        h(Text, null, ' '),
        h(Text, { bold: true }, `  ${t.howToUse}`), h(Text, null, ' '),
        h(Options, { options: chooseOptions, selected: screen.selected }), h(Text, null, ' '),
        dim(`  ${t.chooseFooter}`));
    case 'preparing':
      return h(Box, { flexDirection: 'column', paddingTop: 1 }, thinking(t.gettingReady, releasesUrl(env), started.current || deps.now(), t.escToCancel));
    case 'check': {
      const r = screen.result, req = prepared.current!.requirements;
      const items: ReactNode[] = [];
      if (r.docker.status === 'ok') items.push(ok(t.dockerRunning(r.docker.version ?? ''), 'd'));
      else {
        items.push(fail(r.docker.kind === 'missing' ? t.dockerMissing : r.docker.kind === 'stopped' ? t.dockerStopped : t.composeOld(r.docker.compose ?? '?', req.composeMin), 'd'));
        const explain = r.docker.kind === 'missing' ? t.dockerExplain : t.dockerStoppedExplain;
        items.push(h(Text, { key: 'dx' }, ' '), ...explain.map((l, i) => h(Text, { key: `de${i}`, color: C.steel }, `    ${l}`)));
      }
      if (r.docker.status === 'ok') {
        items.push(r.memory.status === 'ok' ? ok(t.memoryOk(mib(r.memory.freeMiB), mib(req.hostAvailableRamMiB), mib(req.comfortRamMiB)), 'm') : warn(t.memoryLow(mib(r.memory.freeMiB), mib(req.hostAvailableRamMiB)), 'm'));
        if (r.memory.status !== 'ok') items.push(...t.memoryExplain.map((l, i) => h(Text, { key: `me${i}`, color: C.steel }, `    ${l}`)));
        items.push(r.disk.status === 'ok' ? ok(t.diskOk(`${r.disk.freeGiB} GB`, `${req.diskFreeGiB} GB`), 'k') : fail(t.diskLow(`${r.disk.freeGiB} GB`, `${req.diskFreeGiB} GB`), 'k'));
        if (r.disk.status !== 'ok') items.push(...t.diskExplain.map((l, i) => h(Text, { key: `ke${i}`, color: C.steel }, `    ${l}`)));
        items.push(r.port.status === 'ok' ? ok(t.portFree(url), 'p') : fail(t.portBusy(url), 'p'));
        if (r.port.status !== 'ok') items.push(...t.portExplain.map((l, i) => h(Text, { key: `pe${i}`, color: C.steel }, `    ${l}`)));
      }
      const size = prepared.current!.manifest.downloadBytes;
      const ready = !blocking(r) && r.memory.status === 'ok';
      return h(Box, { flexDirection: 'column', paddingTop: 1 },
        h(Text, { bold: true }, `  ${t.checking}`), h(Text, null, ' '), ...items, h(Text, null, ' '),
        ready ? row('  ', h(Text, { bold: true }, t.allReady), size ? ` ${t.willDownload(humanBytes(size))}` : '') : null,
        ready ? h(Text, null, ' ') : null,
        h(Options, { options: checkOptions(r), selected: screen.selected }), h(Text, null, ' '),
        dim(`  ${props.skipChoice ? t.chooseFooter : t.backFooter}`));
    }
    case 'port':
      return h(Box, { flexDirection: 'column', paddingTop: 1 },
        h(Text, null, `  ${t.portPrompt}`),
        row('  ', h(Text, { bold: true }, '❯ '), screen.value, h(Text, { color: C.dim }, '█')),
        screen.error ? h(Text, { color: C.err }, `  ${screen.error}`) : null,
        dim('  enter confirm · esc back'));
    case 'key':
      return h(Box, { flexDirection: 'column', paddingTop: 1 },
        h(Text, { bold: true }, `  ${t.accessKeyTitle}`),
        ...t.accessKeyExplain.map((l, i) => h(Text, { key: i, color: C.steel }, `  ${l}`)), h(Text, null, ' '),
        // The key never appears on the screen: only one point per character.
        row('  ', h(Text, { bold: true }, '❯ '), '•'.repeat(Math.min(screen.value.length, 40)), h(Text, { color: C.dim }, '█')),
        screen.wrong ? h(Text, { color: C.err }, `  ${t.accessKeyWrong}`) : null, h(Text, null, ' '),
        dim(`  ${t.accessKeyFooter}`));
    case 'installing': {
      const p = prepared.current!;
      const bytes = readBytes(p.releaseDir);
      const total = Object.values(bytes).reduce((a, b) => a + b, 0);
      const done = [...downloaded].reduce((a, n) => a + (bytes[n] ?? 0), 0);
      const index = Math.max(0, STAGES.indexOf(stage as (typeof STAGES)[number]));
      let detail: ReactNode = t.stepOf(index + 1, STAGES.length);
      if (stage === 'download' && total > 0) {
        const filled = Math.round(Math.min(1, done / total) * 32);
        detail = h(Text, null, h(Text, { color: C.lime }, '█'.repeat(filled)), h(Text, { color: C.dim }, '░'.repeat(32 - filled)), h(Text, { color: C.steel }, ` ${t.ofSize(humanBytes(done), humanBytes(total))}`));
      }
      return h(Box, { flexDirection: 'column', paddingTop: 1 },
        row('  ', h(Text, { bold: true }, t.installing), dim(` · ${layout.root}`)), h(Text, null, ' '),
        ...STAGES.filter(s => doneStages.includes(s) && s !== stage).map(s => ok(t.stages[s]!, s)),
        h(Text, null, ' '),
        thinking(t.stages[stage] ?? stage, detail, stageStarted.current, t.escToPause));
    }
    case 'admin':
      return h(Box, { flexDirection: 'column', paddingTop: 1 },
        ok(row(t.runningAt(''), h(Text, { bold: true }, url))), h(Text, null, ' '),
        h(Text, { bold: true }, `  ${t.createAdmin}`),
        ...t.browserOpened.map((l, i) => h(Text, { key: i, color: C.steel }, `  ${l}`)), h(Text, null, ' '),
        dim(`  ${t.didntOpen}`), screen.url ? h(Text, { color: C.steel }, `  ${screen.url}`) : null, h(Text, null, ' '),
        thinking(t.waitingAccount, t.adminFooter, stageStarted.current, t.escToCancel));
    case 'signin':
      return h(Box, { flexDirection: 'column', paddingTop: 1 }, thinking(t.signingIn, url, deps.now(), t.escToCancel));
    case 'done': {
      const w = 62;
      const line = (content: ReactNode, plain: string, key: string): ReactNode => h(Text, { key }, h(Text, { color: C.dim }, '  │ '), content, ' '.repeat(Math.max(0, w - 2 - plain.length)), h(Text, { color: C.dim }, ' │'));
      return h(Box, { flexDirection: 'column', paddingTop: 1 },
        h(Box, { flexDirection: 'row', gap: 2 }, big, h(Box, { flexDirection: 'column', justifyContent: 'center' },
          h(Text, { bold: true }, t.ready), steel(t.installedIn(elapsed(started.current))))),
        h(Text, null, ' '),
        dim(`  ╭${'─'.repeat(w)}╮`),
        line(row(`${t.address.padEnd(12)}`, h(Text, { bold: true }, url)), `${t.address.padEnd(12)}${url}`, 'a'),
        screen.account ? line(row(`${t.account.padEnd(12)}${screen.account}`, dim(` · ${t.administrator}`)), `${t.account.padEnd(12)}${screen.account} · ${t.administrator}`, 'c') : null,
        line(row(`${t.data.padEnd(12)}`, steel(layout.root)), `${t.data.padEnd(12)}${layout.root}`, 'f'),
        line('', '', 'b'),
        line(row(h(Text, { color: C.warn }, '!'), ` ${t.keepRecovery}`), `! ${t.keepRecovery}`, 'r'),
        line(dim(`  ${t.keepRecoveryWhy}`), `  ${t.keepRecoveryWhy}`, 'w'),
        dim(`  ╰${'─'.repeat(w)}╯`), h(Text, null, ' '),
        h(Text, null, `  ${t.nextTime}`), h(Text, null, ' '),
        dim(`  ${t.doneFooter}`));
    }
    case 'error':
      return h(Box, { flexDirection: 'column', paddingTop: 1 }, ...screen.lines.map((l, i) => (i === 0 ? fail(l, `e${i}`) : h(Text, { key: `e${i}`, color: C.steel }, `    ${l}`))), h(Text, null, ' '), dim('  enter quit'));
  }
}

async function mount(env: Env, props: Omit<WizardProps, 'env' | 'onExit'>): Promise<WizardResult> {
  // Same opening cube: real image when the terminal shows image. Then, clean terminal, as in approved opening.
  const graphics = await detectGraphics(env);
  if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
  const stdout = graphics.kind === 'sixel' ? imageStdout(process.stdout) : process.stdout;
  let result: WizardResult = 'quit';
  const instance = render(h(GraphicsContext.Provider, { value: graphics }, h(Wizard, { ...props, env, onExit: (r: WizardResult) => { result = r; } })), { exitOnCtrlC: true, stdout });
  await instance.waitUntilExit();
  return result;
}

/** First guided execution, alone (datacube install in a terminal). */
export async function startWizard(env: Env, opts: { skipChoice?: boolean; port?: number; reduceMotion?: boolean; signIn?: WizardProps['signIn'] } = {}): Promise<number> {
  await mount(env, { reduceMotion: opts.reduceMotion ?? false, ...(opts.skipChoice ? { skipChoice: true } : {}), ...(opts.port ? { port: opts.port } : {}), ...(opts.signIn ? { signIn: opts.signIn } : {}) });
  return 0;
}

/** Same screen before interactive mode, returning what the person chose (the conversation continues with "start" or "connect"). */
export function runWizard(env: Env, opts: { reduceMotion: boolean; signIn?: WizardProps['signIn'] }): Promise<WizardResult> {
  return mount(env, { reduceMotion: opts.reduceMotion, ...(opts.signIn ? { signIn: opts.signIn } : {}) });
}
