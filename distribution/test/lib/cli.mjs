// CLI execution in the tests: sh (or bash on Windows) for datacube.sh and powershell for datacube.ps1.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { distribution } from './load.mjs';

export const shScript = `${distribution}cli/datacube.sh`;
export const psScript = `${distribution}cli/datacube.ps1`;
export const fakeDockerDir = `${distribution}test/fixtures/fake-docker`;
export const fakeDockerWinDir = `${distribution}test/fixtures/fake-docker-win`;
export const fakePs7Modules = `${distribution}test/fixtures/fake-ps7-modules`;
export const cmdScript = `${distribution}cli/datacube.cmd`;

const shell = process.platform === 'win32' ? 'bash' : 'sh';
// Installation tests only receive private configuration when fixture itself provides it.
const baseEnvironment=()=>Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('DATACUBE_PLATFORM_')));
export const hasShell = spawnSync(shell, ['-c', 'exit 0']).status === 0;
export const hasPowerShell = process.platform === 'win32' && spawnSync('powershell.exe', ['-NoProfile', '-Command', 'exit 0']).status === 0;

export function tempDir(prefix = 'datacube-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

export const okFacts = {
  docker_present: 'yes', docker_reachable: 'yes', compose_version: '2.38.2', vm_memory_mib: '7800', host_available_mib: '5000',
  disk_free_gib: '40', port_busy: 'no', port_ours: 'no', docker_arch: 'amd64', os_kind: 'linux',
};

export function writeFacts(dir, overrides = {}) {
  const facts = { ...okFacts, ...overrides };
  const file = join(dir, `facts-${Math.random().toString(16).slice(2)}.txt`);
  writeFileSync(file, `${Object.entries(facts).map(([key, value]) => `${key}=${value}`).join('\n')}\n`);
  return file;
}

export function runSh(args, { env = {}, fakeDocker = false } = {}) {
  const path = fakeDocker ? `${fakeDockerDir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}` : process.env.PATH;
  if (fakeDocker) chmodSync(`${fakeDockerDir}/docker`, 0o755);
  const result = spawnSync(shell, [shScript, ...args], { encoding: 'utf8', env: { ...baseEnvironment(), PATH: path, ...env }, timeout: 60_000 });
  return { status: result.status, stdout: result.stdout.replace(/\r\n/g, '\n'), stderr: result.stderr.replace(/\r\n/g, '\n') };
}

function windowsEnvironment(env, fakeDocker) {
  const path = fakeDocker ? `${fakeDockerWinDir};${process.env.PATH}` : process.env.PATH;
  return { ...baseEnvironment(), PATH: path, ...env };
}

const normalized = result => ({ status: result.status, stdout: (result.stdout ?? '').replace(/\r\n/g, '\n'), stderr: (result.stderr ?? '').replace(/\r\n/g, '\n') });

export function runPs(args, { env = {}, fakeDocker = false } = {}) {
  return normalized(spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript, ...args], {
    encoding: 'utf8',
    env: windowsEnvironment(env, fakeDocker),
    timeout: 120_000,
  }));
}

/** By datacube.cmd, the input that Windows user actually uses. */
export function runCmd(args, { env = {}, fakeDocker = false } = {}) {
  return normalized(spawnSync('cmd.exe', ['/c', cmdScript, ...args], {
    encoding: 'utf8',
    env: windowsEnvironment(env, fakeDocker),
    timeout: 120_000,
  }));
}
