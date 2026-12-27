// Up a Chrome headless own (temporary profile) for the replica.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

export async function launchHeadless(port = 9333) {
  const exe = CANDIDATES.find((p) => existsSync(p));
  if (!exe) throw new Error('Chrome not found; set CHROME_PATH');
  const dir = mkdtempSync(join(tmpdir(), 'qa-chrome-'));
  const proc = spawn(exe, [
    `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--headless=new', '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', `--force-device-scale-factor=${process.env.QA_NATIVE_DSF || 1}`,
    '--remote-allow-origins=*', 'about:blank',
  ], { stdio: 'ignore', detached: false });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return { proc, port, stop: () => { proc.kill(); /* temporary profile is deleted in the background when Chrome has already released the files */ spawn('cmd',['/c','ping -n 4 127.0.0.1 >/dev/null & rmdir /s /q "'+dir+'"'],{detached:true,stdio:'ignore',windowsHide:true}).unref(); } }; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  try { rmSync(dir,{recursive:true,force:true}); } catch {}
  throw new Error('Chrome headless did not respond');
}
