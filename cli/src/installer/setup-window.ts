// Datacube Setup in browser (Mac Installer): The Datacube.app app calls `datacube setup window`, which opens a local page
// with the same Windows Setup screens (boas-vindas and license, machine check, where and how, progress, ready) and ends
// on the screen to create the first administrator. No installation logic lives here: the page only asks and shows, and who
// checks and installs are the same functions of `setup check` and `setup install`.
//
//   datacube setup window [--port N] [--assets PASTA] [--no-open]
//
// The page is only in 127.0.0.1, in a free port, behind a random path (/<code>/) and only accepts the address itself in Host:
// another site opened in the browser cannot call the installation. The access key goes in the body of a POST, never in the URL,
// and only stays in memory until the installation to be stored in credentials.json (only this user reads).
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Command } from '../types.ts';
import { openInBrowser } from '../interactive/browser-login.ts';
import { Layout, validPort } from './layout.ts';
import type { Env } from './layout.ts';
import { prepare } from './installer.ts';
import { checkComputer, mib, systemProbes } from './checks.ts';
import type { CheckResult, Probes } from './checks.ts';
import { AccessKeyError } from './releases.ts';
import type { Requirements } from './releases.ts';
import { DEFAULT_REQUIREMENTS, portOf, setupInstall } from './setup-bridge.ts';
import { installerText as t } from './strings.ts';

export type KeyStatus = 'ok' | 'missing' | 'wrong' | 'offline';

export interface CheckItem { id: 'docker' | 'memory' | 'disk' | 'port'; status: CheckResult['docker']['status']; text: string; kind?: string }

/** The conference as the page shows: one item per line, and you can already follow (Docker and disk; the door changes on the next screen). */
export function checkItems(c: CheckResult, r: Requirements, port: number): { items: CheckItem[]; ready: boolean } {
  const url = `http://localhost:${port}`;
  const docker = c.docker.status === 'ok' ? t.dockerRunning(c.docker.version ?? '')
    : c.docker.kind === 'missing' ? t.dockerMissing : c.docker.kind === 'stopped' ? t.dockerStopped : t.composeOld(c.docker.compose ?? '?', r.composeMin);
  return {
    items: [
      { id: 'docker', status: c.docker.status, text: docker, kind: c.docker.kind },
      { id: 'memory', status: c.memory.status, text: t.memoryLow(mib(c.memory.freeMiB), mib(r.hostAvailableRamMiB)) },
      { id: 'disk', status: c.disk.status, text: t.diskOk(`${c.disk.freeGiB} GB`, `${r.diskFreeGiB} GB`) },
      { id: 'port', status: c.port.status === 'ok' ? 'ok' : 'warn', text: c.port.status === 'ok' ? t.portFree(url) : t.portBusy(url) },
    ],
    ready: c.docker.status === 'ok' && c.disk.status === 'ok',
  };
}

/** Direct Docker Desktop link to this computer (Apple or Intel chip). */
export function dockerDownloadUrl(platform = process.platform, arch = process.arch): string {
  if (platform === 'darwin') return `https://desktop.docker.com/mac/main/${arch === 'arm64' ? 'arm64' : 'amd64'}/Docker.dmg`;
  if (platform === 'win32') return 'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe';
  return 'https://docs.docker.com/engine/install/';
}

/** Put <root>/bin on Terminal PATH (the same line as install.sh), only once. */
export function addToShellPath(root: string, env: Env): string | null {
  if (process.platform === 'win32') return null;
  const home = env.HOME || homedir();
  const shell = env.SHELL ?? (process.platform === 'darwin' ? '/bin/zsh' : '');
  const zsh = shell.endsWith('/zsh');
  const zdir = env.ZDOTDIR || home;
  const rc = zsh ? join(zdir, '.zshrc') : shell.endsWith('/bash') ? join(home, process.platform === 'darwin' ? '.bash_profile' : '.bashrc') : join(home, '.profile');
  const bin = join(root, 'bin');
  const quoted = "'" + bin.replaceAll("'", "'\\''") + "'";
  const line = 'case ":$PATH:" in *:' + quoted + ':*) ;; *) export PATH=' + quoted + ':"$PATH" ;; esac';
  for (const file of zsh && process.platform === 'darwin' ? [join(zdir, '.zprofile'), rc] : [rc]) {
    let current = '';
    try { current = readFileSync(file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (!current.split('\n').includes(line) && !current.split('\n').includes(`export PATH="${bin}:$PATH"`)) {
      appendFileSync(file, `\n# Datacube\n${line}\n`);
    }
  }
  return rc;
}

function launch(cmd: string, args: string[]): void {
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* without the program: nothing to do */ }
}

export interface WindowOptions {
  env: Env;
  assets?: string;
  port?: number;
  probes?: Probes;
  /** How long the page can be closed before the server leaves (default 15 min; 2 min after ready). */
  idleMs?: number;
  /** Opens the browser (default) or something else in the tests. */
  open?: (url: string) => void;
  /** Actions that open programs (Docker, Finder): in tests, only registers. */
  launch?: (cmd: string, args: string[]) => void;
}

interface Progress { phase: 'idle' | 'installing' | 'done' | 'error'; percent: number; text: string; url?: string; error?: string; log?: string }

/** Up the Setup tab. Returns the address and a promise that ends when the server closes. */
export async function startSetupWindow(opts: WindowOptions): Promise<{ url: string; closed: Promise<void>; close: () => void }> {
  const env = opts.env;
  const layout = new Layout(env);
  const probes = opts.probes ?? systemProbes(env);
  const run = opts.launch ?? launch;
  const token = randomBytes(18).toString('base64url');
  const prefix = `/${token}/`;
  let key: string | undefined;
  let progress: Progress = { phase: 'idle', percent: 0, text: '' };
  let lastSeen = Date.now();
  const defaultPort = opts.port ?? layout.readState()?.port ?? 8470;

  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 65_536) throw new Error('too large'); }
    const value = raw ? JSON.parse(raw) as unknown : {};
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
  };
  const envWithKey = (): Env => (key ? { ...env, DATACUBE_RELEASES_TOKEN: key } : env);

  async function check(port: number): Promise<unknown> {
    let requirements = DEFAULT_REQUIREMENTS;
    let version: string | null = null;
    let keyStatus: KeyStatus = 'ok';
    const e = envWithKey();
    try {
      const prepared = await prepare(layout, e);
      requirements = prepared.requirements;
      version = prepared.manifest.latest;
    } catch (err) {
      keyStatus = err instanceof AccessKeyError ? (layout.accessKey(e) ? 'wrong' : 'missing') : 'offline';
    }
    const ours = layout.installed()?.port === port;
    const c = await checkComputer(requirements, { port, folder: layout.root, ours }, probes);
    return { ...checkItems(c, requirements, port), key: keyStatus, version, port };
  }

  async function install(port: number, cli: boolean): Promise<void> {
    progress = { phase: 'installing', percent: 1, text: t.gettingReady };
    const last = await setupInstall(envWithKey(), { port }, line => {
      const [a = '', b = '', c = ''] = line.split('|');
      if (a === 'done') progress = { phase: 'done', percent: 100, text: '', url: b };
      else if (a === 'error') progress = { phase: 'error', percent: progress.percent, text: '', error: b, ...(c ? { log: c } : {}) };
      else progress = { phase: 'installing', percent: Number(a) || progress.percent, text: b };
    });
    if (last.startsWith('done|')) {
      key = undefined;
      if (cli && existsSync(join(layout.root, 'bin'))) { try { addToShellPath(layout.root, env); } catch { /* PATH is an extra */ } }
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      const address = server.address() as AddressInfo;
      // Only the address itself: protects against another site that points a name to 127.0.0.1.
      if (req.headers.host !== `127.0.0.1:${address.port}` && req.headers.host !== `localhost:${address.port}`) { res.writeHead(403); res.end(); return; }
      const path = (req.url ?? '').split('?')[0] ?? '';
      if (!path.startsWith(prefix)) { res.writeHead(404); res.end(); return; }
      lastSeen = Date.now();
      const route = `${req.method} ${path.slice(prefix.length)}`;
      if (req.method === 'POST' && !(req.headers['content-type'] ?? '').startsWith('application/json')) { res.writeHead(415); res.end(); return; }
      try {
        switch (route) {
          case 'GET ': {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'", 'referrer-policy': 'no-referrer' });
            res.end(setupPage({ port: defaultPort, platform: process.platform, logo: Boolean(opts.assets && existsSync(join(opts.assets, 'logo-dark.svg')) && existsSync(join(opts.assets, 'logo-light.svg'))) }));
            return;
          }
          case 'GET logo-dark.svg':
          case 'GET logo-light.svg': {
            const file = opts.assets ? join(opts.assets, path.slice(prefix.length)) : '';
            if (!file || !existsSync(file)) { res.writeHead(404); res.end(); return; }
            res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
            res.end(readFileSync(file));
            return;
          }
          case 'GET license': {
            const file = opts.assets ? join(opts.assets, 'LICENSE') : '';
            res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
            res.end(file && existsSync(file) ? readFileSync(file) : 'Apache License 2.0 — https://www.apache.org/licenses/LICENSE-2.0\n');
            return;
          }
          case 'POST api/check': {
            const body = await readJson(req);
            if (typeof body.key === 'string' && body.key.trim()) key = body.key.trim();
            const port = validPort(body.port ?? defaultPort);
            if (!port) { json(res, 400, { error: 'The port must be a number from 1024 to 65535.' }); return; }
            json(res, 200, await check(port));
            return;
          }
          case 'POST api/install': {
            const body = await readJson(req);
            if (progress.phase === 'installing') { json(res, 409, { error: 'Already installing.' }); return; }
            const port = portOf(body.port ?? defaultPort) ?? defaultPort;
            void install(port, body.cli !== false).catch(() => { progress = { phase: 'error', percent: progress.percent, text: '', error: 'Datacube could not be installed.', log: layout.logs }; });
            json(res, 202, { ok: true });
            return;
          }
          case 'GET api/progress': json(res, 200, progress); return;
          case 'POST api/action': {
            const body = await readJson(req);
            const action = body.do;
            if (action === 'download-docker') openBrowser(dockerDownloadUrl());
            else if (action === 'start-docker') {
              if (process.platform === 'darwin') run('open', ['-a', 'Docker']);
              else if (process.platform === 'win32') run(join(env.ProgramFiles ?? 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe'), []);
            } else if (action === 'show-log') {
              const log = progress.log && existsSync(progress.log) ? progress.log : layout.logs;
              if (process.platform === 'darwin') run('open', ['-R', log]);
              else if (process.platform === 'win32') run('explorer.exe', [`/select,${log}`]);
              else run('xdg-open', [dirname(log)]);
            } else if (action === 'quit') { json(res, 200, { ok: true }); setTimeout(close, 300); return; }
            else { json(res, 400, { error: 'unknown action' }); return; }
            json(res, 200, { ok: true });
            return;
          }
          default: res.writeHead(404); res.end();
        }
      } catch (e) {
        if (!res.headersSent) json(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    })();
  });

  const openBrowser = opts.open ?? openInBrowser;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${prefix}`;
  let resolveClosed: () => void = () => {};
  const closed = new Promise<void>(r => { resolveClosed = r; });
  const idle = opts.idleMs ?? 15 * 60_000;
  const timer = setInterval(() => {
    const limit = progress.phase === 'done' ? Math.min(idle, 2 * 60_000) : idle;
    if (progress.phase !== 'installing' && Date.now() - lastSeen > limit) close();
  }, Math.min(30_000, idle));
  timer.unref();
  function close(): void {
    clearInterval(timer);
    server.close(() => resolveClosed());
    setTimeout(() => server.closeAllConnections(), 200).unref();
  }
  return { url, closed, close };
}

const windowCommand: Command = {
  path: ['setup', 'window'],
  summary: 'Open the Datacube Setup in the browser (the Mac installer uses it).',
  maxArgs: 0,
  options: {
    port: { type: 'string', description: 'Port for the local address (default 8470).' },
    assets: { type: 'string', description: 'Folder with logo-dark.svg, logo-light.svg and LICENSE for the page.' },
    'no-open': { type: 'boolean', description: 'Print the address instead of opening the browser.' },
  },
  async run(ctx) {
    const port = portOf(ctx.flags.port);
    const assets = typeof ctx.flags.assets === 'string' ? ctx.flags.assets : undefined;
    const w = await startSetupWindow({ env: ctx.io.env, ...(assets ? { assets } : {}), ...(port ? { port } : {}) });
    ctx.out.stdout(`Datacube Setup: ${w.url}\n`);
    // The Mac app reads this file: with Setup already open, a new click only brings the same page back (never two installations).
    const running = join(new Layout(ctx.io.env).root, 'setup-window.url');
    try { mkdirSync(dirname(running), { recursive: true }); writeFileSync(running, `${process.pid} ${w.url}\n`, { mode: 0o600 }); } catch { /* Just a shortcut */ }
    if (ctx.flags['no-open'] !== true) openInBrowser(w.url);
    await w.closed;
    try { if (readFileSync(running, 'utf8').startsWith(`${process.pid} `)) rmSync(running); } catch { /* It's gone. */ }
  },
};

export const setupWindowCommands: Command[] = [windowCommand];

// The page -------------------------------------------------------------------------------------------------------- A single
// page without anything outside (runs without internet until time to download). Brand colors (MARCA.md): Void, Graphite,
// Steel, Role and Lime only on the main button and bar; light and dark theme as per the system.

export function setupPage(o: { port: number; platform: string; logo: boolean }): string {
  const mac = o.platform === 'darwin';
  const computer = mac ? 'this Mac' : 'this computer';
  const config = JSON.stringify({ port: o.port, platform: o.platform }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Datacube Setup</title>
<style>
:root{--bg:#F4F4F1;--card:#FFFFFF;--text:#141518;--muted:#5F6166;--line:#DADAD4;--field:#FFFFFF;--accent:#C7FF9F;--on-accent:#0D0E10;--ok:#2F7D32;--warn:#9A6A00;--err:#B3261E;--err-bg:#FCEDEC}
@media (prefers-color-scheme:dark){:root{--bg:#0D0E10;--card:#16171A;--text:#EEEEEA;--muted:#9C9EA3;--line:#2C2E33;--field:#0F1012;--ok:#8FD694;--warn:#F2C14E;--err:#FF8A80;--err-bg:#2A1615}}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:var(--bg);color:var(--text);font:15px/1.5 "Instrument Sans",-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{max-width:600px;margin:0 auto;padding:8vh 16px 48px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:32px}
.brand{height:28px;margin-bottom:28px;display:block}
.steps{display:flex;gap:16px;margin:0 0 24px;padding:0;list-style:none;color:var(--muted);font-size:13px;flex-wrap:wrap}
.steps li[aria-current]{color:var(--text);font-weight:600}
h1{font-size:26px;letter-spacing:-.03em;font-weight:600;margin:0 0 8px}
p{margin:0 0 12px}.muted{color:var(--muted)}
.actions{display:flex;gap:10px;justify-content:flex-end;margin-top:28px;flex-wrap:wrap}
button{font:inherit;border-radius:8px;padding:9px 16px;border:1px solid var(--line);background:transparent;color:var(--text);cursor:pointer}
button.primary{background:var(--accent);color:var(--on-accent);border-color:var(--accent);font-weight:600}
button:disabled{opacity:.45;cursor:default}
button:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid var(--text);outline-offset:2px}
a{color:inherit}
label.check{display:flex;gap:10px;align-items:flex-start;margin-top:16px}
label.check input{margin-top:4px}
.items{list-style:none;padding:0;margin:20px 0 0}
.items li{display:grid;grid-template-columns:22px 1fr;gap:6px;padding:10px 0;border-top:1px solid var(--line)}
.items li:first-child{border-top:0}
.mark{font-weight:700}.mark.ok{color:var(--ok)}.mark.warn{color:var(--warn)}.mark.fail{color:var(--err)}
.hint{grid-column:2;color:var(--muted);font-size:14px}
.inline{grid-column:2;display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}
.field{margin-top:18px}.field label{display:block;font-weight:600;margin-bottom:6px}
.field input{width:100%;font:inherit;padding:9px 12px;border-radius:8px;border:1px solid var(--line);background:var(--field);color:var(--text)}
.field .hint{margin-top:6px}
.error{color:var(--err);font-size:14px;margin-top:6px}
.alert{background:var(--err-bg);color:var(--err);border-radius:8px;padding:12px 14px;margin-top:16px}
.bar{height:8px;border-radius:99px;background:var(--line);overflow:hidden;margin:24px 0 10px}
.bar i{display:block;height:100%;width:0;background:var(--accent);transition:width .6s ease}
@media (prefers-reduced-motion:reduce){.bar i{transition:none}}
[hidden]{display:none!important}
</style></head>
<body><main><div class="card">
${o.logo ? '<picture><source srcset="logo-dark.svg" media="(prefers-color-scheme: dark)"><img class="brand" src="logo-light.svg" alt="Datacube"></picture>' : ''}
<ol class="steps" aria-label="Setup steps"><li data-s="welcome">Welcome</li><li data-s="check">Check</li><li data-s="options">Where and how</li><li data-s="progress">Install</li><li data-s="done">Ready</li></ol>

<section id="welcome">
<h1>Welcome to Datacube</h1>
<p>This installs Datacube on ${computer}. Your data stays here, on your machine.</p>
<p class="muted">You will need about 6 GB of free disk and around 20 minutes the first time, while the services download.</p>
<label class="check"><input type="checkbox" id="accept"><span>I accept the license (Apache-2.0). <a href="license" target="_blank" rel="noopener">Read the license</a></span></label>
<div class="actions"><button class="primary" id="go-check" disabled>Continue</button></div>
</section>

<section id="check" hidden>
<h1>Checking ${computer}</h1>
<p class="muted">Datacube runs inside Docker. Everything else comes with it.</p>
<ul class="items" id="items" aria-live="polite"><li><span></span><span>Checking...</span></li></ul>
<div class="actions"><button id="back-welcome">Back</button><button class="primary" id="go-options" disabled>Continue</button></div>
</section>

<section id="options" hidden>
<h1>Where and how</h1>
<p class="muted">Datacube is installed in your home folder, in .datacube. Nothing else on ${computer} changes.</p>
<div class="field"><label for="port">Port</label><input id="port" inputmode="numeric" autocomplete="off">
<div class="hint" id="port-hint"></div><div class="error" id="port-error" hidden></div></div>
<div class="field" id="key-field" hidden><label for="key">Access key</label><input id="key" type="password" autocomplete="off" spellcheck="false">
<div class="hint">Enter the access key for the configured release server. It is saved only on ${computer}.</div>
<div class="error" id="key-error" hidden></div></div>
${o.platform === 'win32' ? '' : '<label class="check"><input type="checkbox" id="cli" checked><span>Install the datacube command for the Terminal</span></label>'}
<div class="actions"><button id="back-check">Back</button><button class="primary" id="go-install">Install</button></div>
</section>

<section id="progress" hidden>
<h1>Installing Datacube</h1>
<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-label="Installation progress"><i id="bar"></i></div>
<p id="stage" aria-live="polite">Getting the installer ready</p>
<p class="muted" id="wait">You can leave this page open. The first time takes around 20 minutes.</p>
<div class="alert" id="fail" hidden></div>
<div class="actions" id="fail-actions" hidden><button id="show-log">Show details</button><button class="primary" id="retry">Try again</button></div>
</section>

<section id="done" hidden>
<h1>Datacube is ready</h1>
<p>Datacube is running at <span id="address"></span>.</p>
<p class="muted">Next, create the first administrator in your browser.</p>
<div class="actions"><button class="primary" id="go-admin">Create the administrator</button></div>
</section>
</div></main>
<script>
const CFG=${config};
const $=id=>document.getElementById(id);
const api=(path,body)=>fetch('api/'+path,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json().then(j=>{if(!r.ok&&!j.items)throw new Error(j.error||('HTTP '+r.status));return j;}));
let screen='welcome',last=null,timer=null,poll=null;
function show(id){screen=id;for(const s of document.querySelectorAll('section'))s.hidden=s.id!==id;for(const li of document.querySelectorAll('.steps li')){if(li.dataset.s===id)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');}
 const h=document.querySelector('#'+id+' h1');if(h){h.tabIndex=-1;h.focus({preventScroll:true});}
 clearTimeout(timer);}
function portValue(){return Number($('port').value.trim());}
function mark(s){return s==='ok'?'✓':s==='warn'?'!':'✗';}
function row(it){const li=document.createElement('li');const m=document.createElement('span');m.className='mark '+it.status;m.textContent=mark(it.status);m.setAttribute('aria-label',it.status==='ok'?'OK':it.status==='warn'?'Warning':'Problem');
 const tx=document.createElement('span');tx.textContent=it.text;li.append(m,tx);
 const hint=(t)=>{const d=document.createElement('div');d.className='hint';d.textContent=t;li.append(d);};
 const btns=(list)=>{const d=document.createElement('div');d.className='inline';for(const [label,fn,primary] of list){const b=document.createElement('button');b.textContent=label;if(primary)b.className='primary';b.onclick=fn;d.append(b);}li.append(d);};
 if(it.id==='docker'&&it.status!=='ok'){
  if(it.kind==='stopped'){hint('Open Docker Desktop and wait until it says it is running. This page checks again by itself.');if(CFG.platform!=='linux')btns([['Open Docker Desktop',()=>api('action',{do:'start-docker'}).then(()=>runCheck())]]);}
  else{hint(it.kind==='missing'?'Datacube runs inside Docker, a free program that keeps each part of the system in its own box. Download it, open the file and drag Docker to Applications.':'Download the new Docker Desktop and install it over the old one.');btns([['Download Docker Desktop',()=>api('action',{do:'download-docker'}),true],['I installed it, check again',()=>runCheck()]]);}
 }
 if(it.id==='memory'&&it.status!=='ok')hint('Close a few programs, or give Docker more memory in its settings. You can still install, it may be slow.');
 if(it.id==='disk'&&it.status!=='ok')hint('Free some space on this disk and check again.');
 if(it.id==='port'&&it.status!=='ok')hint('Another program uses this port. Choose another one in the next step.');
 return li;}
async function runCheck(){clearTimeout(timer);const port=portValue()||CFG.port;let r;
 try{r=await api('check',{port});}catch(e){$('items').replaceChildren(row({id:'x',status:'fail',text:'Could not check: '+e.message}));return;}
 last=r;if(screen!=='check')return;$('items').replaceChildren(...r.items.map(row));$('go-options').disabled=!r.ready;
 if(r.key==='offline'){const li=row({id:'net',status:'warn',text:'Could not reach the Datacube downloads. Check the internet connection.'});$('items').append(li);}
 if(!r.ready&&r.items[0].status!=='ok')timer=setTimeout(runCheck,4000);}
function portHint(){const p=portValue();$('port-hint').textContent=p?'Datacube will open at http://localhost:'+p+'.':'';}
async function startInstall(){const port=portValue();$('port-error').hidden=true;$('key-error').hidden=true;
 if(!Number.isInteger(port)||port<1024||port>65535){$('port-error').textContent='Use a number from 1024 to 65535.';$('port-error').hidden=false;$('port').focus();return;}
 const keyBox=!$('key-field').hidden;const key=keyBox?$('key').value.trim():'';
 if(keyBox&&!key){$('key-error').textContent='Paste the access key to continue.';$('key-error').hidden=false;$('key').focus();return;}
 $('go-install').disabled=true;$('go-install').textContent='Checking...';
 let r;try{r=await api('check',key?{port,key}:{port});}catch(e){r=null;}
 $('go-install').disabled=false;$('go-install').textContent='Install';
 if(!r){$('port-error').textContent='Could not check this computer. Try again.';$('port-error').hidden=false;return;}
 if(r.key==='wrong'||r.key==='missing'){$('key-field').hidden=false;$('key-error').textContent=r.key==='wrong'?'This key did not work. Check it and paste again.':'Paste the access key to continue.';$('key-error').hidden=false;$('key').focus();return;}
 if(r.key==='offline'){$('port-error').textContent='Could not reach the Datacube downloads. Check the internet connection and try again.';$('port-error').hidden=false;return;}
 const p=r.items.find(i=>i.id==='port');if(p&&p.status!=='ok'){$('port-error').textContent='This port is already in use. Choose another one, for example '+(port+1)+'.';$('port-error').hidden=false;$('port').focus();return;}
 const cli=$('cli')?$('cli').checked:false;
 try{await api('install',{port,cli});}catch(e){$('port-error').textContent=e.message;$('port-error').hidden=false;return;}
 $('fail').hidden=true;$('fail-actions').hidden=true;$('wait').hidden=false;show('progress');watch();}
function watch(){clearInterval(poll);poll=setInterval(async()=>{let p;try{p=await api('progress');}catch{return;}
 $('bar').style.width=p.percent+'%';document.querySelector('.bar').setAttribute('aria-valuenow',String(p.percent));if(p.text)$('stage').textContent=p.text;
 if(p.phase==='done'){clearInterval(poll);$('address').textContent=new URL(p.url).origin;$('go-admin').onclick=()=>{location.href=p.url;};show('done');}
 if(p.phase==='error'){clearInterval(poll);$('wait').hidden=true;$('fail').textContent=p.error+' What is already done is kept, so trying again continues from where it stopped.';$('fail').hidden=false;$('fail-actions').hidden=false;$('show-log').hidden=!p.log;}
},1000);}
$('port').value=CFG.port;portHint();$('port').oninput=portHint;
$('accept').onchange=()=>{$('go-check').disabled=!$('accept').checked;};
$('go-check').onclick=()=>{show('check');runCheck();};
$('back-welcome').onclick=()=>show('welcome');
$('go-options').onclick=()=>{$('key-field').hidden=!(last&&(last.key==='missing'||last.key==='wrong'));show('options');};
$('back-check').onclick=()=>{show('check');runCheck();};
$('go-install').onclick=startInstall;
$('retry').onclick=()=>show('options');
$('show-log').onclick=()=>api('action',{do:'show-log'});
api('progress').then(p=>{if(p.phase==='installing'||p.phase==='done'){show('progress');watch();}}).catch(()=>{});
show('welcome');
</script></body></html>`;
}
