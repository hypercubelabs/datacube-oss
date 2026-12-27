// Machine check before installing, in simple words. The `doctor` of the package remains the real lock inside
// `up`; this only shows the list on the screen and decides what to offer (install Docker, release memory, another port).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statfsSync } from 'node:fs';
import { freemem } from 'node:os';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import type { Requirements } from './releases.ts';
import { compareVersions } from './releases.ts';

export type CheckStatus = 'ok' | 'warn' | 'fail';
export interface CheckResult {
  docker: { status: CheckStatus; kind: 'running' | 'missing' | 'stopped' | 'compose-old'; version?: string; compose?: string };
  memory: { status: CheckStatus; freeMiB: number };
  disk: { status: CheckStatus; freeGiB: number };
  port: { status: CheckStatus; port: number };
}

export interface Probes {
  docker(args: string[]): { code: number; out: string };
  freeMiB(): number;
  freeGiB(path: string): number;
  portFree(port: number): Promise<boolean>;
}

export const systemProbes = (env: Record<string, string | undefined> = process.env): Probes => ({
  docker(args) {
    const r = spawnSync('docker', args, { encoding: 'utf8', timeout: 20_000, windowsHide: true, env });
    return { code: r.error ? 127 : (r.status ?? 1), out: (r.stdout ?? '').trim() };
  },
  freeMiB() {
    // Linux: MemAvailable counts the cache the system returns; freemem() alone underestimates a lot.
    try {
      const m = /MemAvailable:\s+(\d+) kB/.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (m) return Math.floor(Number(m[1]) / 1024);
    } catch { /* off Linux */ }
    // macOS: freemem() only counts free pages; inactive and speculative pages also come back on time (as datacube.sh measures).
    if (process.platform === 'darwin') {
      const r = spawnSync('vm_stat', [], { encoding: 'utf8', timeout: 5_000 });
      const free = r.status === 0 ? darwinAvailableMiB(r.stdout) : null;
      if (free !== null) return free;
    }
    return Math.floor(freemem() / 1024 / 1024);
  },
  freeGiB(path) {
    let p = path;
    while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
    try { const s = statfsSync(p); return Math.floor((s.bavail * s.bsize) / 1024 ** 3); } catch { return Number.POSITIVE_INFINITY; }
  },
  portFree(port) {
    return new Promise(resolve => {
      const server = createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
  },
});

/** Memory available in macOS by output vm_stat: free, inactive and speculative pages. */
export function darwinAvailableMiB(vmStat: string): number | null {
  const size = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  if (!size) return null;
  let pages = 0;
  for (const m of vmStat.matchAll(/^Pages (free|inactive|speculative):\s+(\d+)\.?$/gm)) pages += Number(m[2]);
  return Math.floor((pages * size) / 1024 / 1024);
}

export async function checkComputer(req: Requirements, opts: { port: number; folder: string; ours?: boolean }, probes: Probes = systemProbes()): Promise<CheckResult> {
  let docker: CheckResult['docker'];
  const version = probes.docker(['version', '--format', '{{.Client.Version}}']);
  if (version.code === 127 || (version.code !== 0 && !version.out)) docker = { status: 'fail', kind: 'missing' };
  else if (probes.docker(['info', '--format', '{{.ServerVersion}}']).code !== 0) docker = { status: 'fail', kind: 'stopped', version: version.out };
  else {
    const compose = probes.docker(['compose', 'version', '--short']).out.replace(/^v/, '');
    docker = !compose || compareVersions(compose, req.composeMin) < 0
      ? { status: 'fail', kind: 'compose-old', version: version.out, compose: compose || '?' }
      : { status: 'ok', kind: 'running', version: version.out, compose };
  }
  const freeMiB = probes.freeMiB();
  const freeGiB = probes.freeGiB(opts.folder);
  // The door of the installation itself (already in the air) does not count as busy.
  const portOk = opts.ours === true || (await probes.portFree(opts.port));
  return {
    docker,
    memory: { status: freeMiB >= req.hostAvailableRamMiB ? 'ok' : 'warn', freeMiB },
    disk: { status: freeGiB >= req.diskFreeGiB ? 'ok' : 'fail', freeGiB },
    port: { status: portOk ? 'ok' : 'fail', port: opts.port },
  };
}

/** Can you install already? Low memory only warns (one chooses to follow); Docker, disk and port block. */
export function blocking(result: CheckResult): boolean {
  return result.docker.status === 'fail' || result.disk.status === 'fail' || result.port.status === 'fail';
}

export const mib = (n: number): string => (n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${n} MB`);
