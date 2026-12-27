// Datacube address:// from this computer: It is by it that the "Update" button of Datacube (Settings › Advanced) calls CLI.
// The browser asks the person if they can open Datacube and deliver datacube://update?ticket=< ticket>. CLI exchanges the ticket on Datacube
// DESTE computer (never at an address coming from the link) and only acts if it was ordered by an administrator and still applies.
//
//   Windows: HKCU\Software\Classes\datacube key, which calls bin\datacube-link.vbs (no terminal window);
//   macOS: A minimum link/Datacube.app app, mounted on this Mac with oscommile, because only one app gets addresses.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Env, Layout } from './layout.ts';

export const LINK = /^datacube:\/\/update\/?\?ticket=([A-Za-z0-9_-]{43})$/;
const TICKET = /^[A-Za-z0-9_-]{43}$/;
/** It changes when the content of the record changes, to remake it in those who already have the previous one. */
const FORMAT = '1';
const REG_KEY = 'HKCU\\Software\\Classes\\datacube';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export type Run = (cmd: string, args: string[]) => boolean;
const runQuiet: Run = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore', timeout: 60_000, windowsHide: true }).status === 0;

/** The ticket from a datacube:// address or the ticket itself; null for anything else. */
export function ticketOf(value: string): string | null {
  return LINK.exec(value)?.[1] ?? (TICKET.test(value) ? value : null);
}

/** Receives the address, checks the format and calls the hidden CLI with only the ticket: nothing of the link arrives raw to cmd. */
export const WINDOWS_SCRIPT = `Option Explicit
Dim shell, files, bin, pattern, found
If WScript.Arguments.Count <> 1 Then WScript.Quit 1
Set pattern = New RegExp
pattern.Pattern = "^datacube://update/?\\?ticket=([A-Za-z0-9_-]{43})$"
Set found = pattern.Execute(WScript.Arguments(0))
If found.Count <> 1 Then WScript.Quit 1
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
bin = files.GetParentFolderName(WScript.ScriptFullName)
shell.Environment("Process")("DATACUBE_ROOT") = files.GetParentFolderName(bin)
shell.Run """" & bin & "\\datacube.cmd"" open-link " & found(0).SubMatches(0), 0, False
`;

const shellQuote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;
const appleQuote = (s: string): string => `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

/** Opened by the browser, PATH is only the system: Docker and gh stay out of it (as in Datacube.sh). */
export function macScript(layout: Layout): string {
  const command = `PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"; export PATH; DATACUBE_ROOT=${shellQuote(layout.root)} nohup ${shellQuote(join(layout.bin, 'datacube'))} open-link `;
  return `on open location theLink\n  do shell script ${appleQuote(command)} & quoted form of theLink & " >/dev/null 2>&1 &"\nend open location\n`;
}

const marker = (layout: Layout): string => join(layout.root, 'link', 'registered');

/** Registers the datacube:// address for this user. No effect on other systems, in the CLI of npm and if it is already registered. */
export function registerLink(layout: Layout, platform: NodeJS.Platform = process.platform, run: Run = runQuiet, env: Env = process.env): boolean {
  if (platform !== 'win32' && platform !== 'darwin') return false;
  const wanted = `${FORMAT} ${layout.root}`;
  try { if (readFileSync(marker(layout), 'utf8') === wanted) return true; } catch { /* not yet registered */ }
  if (!existsSync(join(layout.bin, platform === 'win32' ? 'datacube.cmd' : 'datacube'))) return false;
  try {
    mkdirSync(join(layout.root, 'link'), { recursive: true });
    if (!(platform === 'win32' ? registerWindows(layout, run, env) : registerMac(layout, run))) return false;
    writeFileSync(marker(layout), wanted);
    return true;
  } catch { return false; }
}

function registerWindows(layout: Layout, run: Run, env: Env): boolean {
  const script = `${layout.bin}\\datacube-link.vbs`;
  writeFileSync(join(layout.bin, 'datacube-link.vbs'), WINDOWS_SCRIPT.replaceAll('\n', '\r\n'));
  const wscript = `${env.SystemRoot ?? 'C:\\Windows'}\\System32\\wscript.exe`;
  return run('reg.exe', ['add', REG_KEY, '/ve', '/d', 'URL:Datacube', '/f'])
    && run('reg.exe', ['add', REG_KEY, '/v', 'URL Protocol', '/d', '', '/f'])
    && run('reg.exe', ['add', `${REG_KEY}\\shell\\open\\command`, '/ve', '/d', `"${wscript}" //B //Nologo "${script}" "%1"`, '/f']);
}

function registerMac(layout: Layout, run: Run): boolean {
  const app = join(layout.root, 'link', 'Datacube.app');
  const plist = join(app, 'Contents', 'Info.plist');
  const source = join(layout.root, 'link', 'link.applescript');
  rmSync(app, { recursive: true, force: true });
  writeFileSync(source, macScript(layout));
  const set = (key: string, type: string, value: string): boolean => run('/usr/bin/plutil', ['-replace', key, type, value, plist]);
  return run('/usr/bin/osacompile', ['-o', app, source])
    && set('CFBundleIdentifier', '-string', 'xyz.hypercubelabs.datacube.link')
    && set('CFBundleName', '-string', 'Datacube')
    && set('LSUIElement', '-bool', 'true')
    && set('CFBundleURLTypes', '-json', '[{"CFBundleURLName":"Datacube","CFBundleURLSchemes":["datacube"]}]')
    // Changing Info.plist un-signs oscompile; on Apple chip the app does not open without a (local enough).
    && run('/usr/bin/codesign', ['--force', '--sign', '-', app])
    && run(LSREGISTER, ['-f', app]);
}

export function unregisterLink(layout: Layout, platform: NodeJS.Platform = process.platform, run: Run = runQuiet): void {
  if (!existsSync(marker(layout))) return;
  if (platform === 'win32') { run('reg.exe', ['delete', REG_KEY, '/f']); rmSync(join(layout.bin, 'datacube-link.vbs'), { force: true }); }
  if (platform === 'darwin') run(LSREGISTER, ['-u', join(layout.root, 'link', 'Datacube.app')]);
  rmSync(join(layout.root, 'link'), { recursive: true, force: true });
}

/** Exchange the ticket on Datacube of this computer. null: was not requested by an administrator, won or has already been used. */
export async function claimTicket(base: string, ticket: string, doFetch: typeof fetch = fetch): Promise<'check' | 'update' | null> {
  const r = await doFetch(`${base}/v1/installation/update-requests/claim`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket }), redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`claim: HTTP ${r.status}`);
  const { action } = (await r.json()) as { action?: unknown };
  return action === 'check' || action === 'update' ? action : null;
}

/** No terminal to show: what the link did goes to logs/link.log (never the ticket). */
export function logLink(layout: Layout, text: string): void {
  try { mkdirSync(layout.logs, { recursive: true }); appendFileSync(join(layout.logs, 'link.log'), `${new Date().toISOString()} ${text}\n`); } catch { /* only one record */ }
}
