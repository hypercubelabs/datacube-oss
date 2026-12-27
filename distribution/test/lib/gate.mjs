// Execution of `datacube gate f1` in the tests: the actual CLI (sh on Linux, bash on Windows, or PowerShell) against a double `docker` that only records calls.
// Each execution wins a lie installation folder (installation.json and segredo-marcador), the stunter's log and the doc's facts.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { distribution } from './load.mjs';
import { hasPowerShell, hasShell, okFacts, tempDir } from './cli.mjs';

export { hasPowerShell, hasShell };

export const fakeGateShDir = `${distribution}test/fixtures/fake-docker-gate`;
export const fakeGateWinDir = `${distribution}test/fixtures/fake-docker-gate-win`;
export const stubCliShDir = `${distribution}test/fixtures/stub-cli`;
export const stubCliWinDir = `${distribution}test/fixtures/stub-cli-win`;
export const noBackupShDir = `${distribution}test/fixtures/stub-cli-sem-backup`;
export const noBackupWinDir = `${distribution}test/fixtures/stub-cli-sem-backup-win`;
const shell = process.platform === 'win32' ? 'bash' : 'sh';

/** Fake installation folder, stunt log and doctor's suits. */
export function gateSandbox({ facts = {} } = {}) {
  const dir = tempDir('datacube-gate-');
  const home = join(dir, 'home');
  mkdirSync(join(home, 'secrets'), { recursive: true });
  writeFileSync(join(home, 'installation.json'), '{"installationId":"inst-teste","installedAt":"2026-10-22T00:00:00Z","version":"0.0.0-test","profile":"compact"}\n');
  writeFileSync(join(home, 'secrets', 'pg_superuser_password'), 'x');
  const log = join(dir, 'docker.log');
  writeFileSync(log, '');
  const factsFile = join(dir, 'facts.txt');
  writeFileSync(factsFile, `${Object.entries({ ...okFacts, ...facts }).map(([key, value]) => `${key}=${value}`).join('\n')}\n`);
  return { dir, home, log, factsFile, lines: () => readFileSync(log, 'utf8').replace(/\r\n/g, '\n').split('\n').filter(Boolean) };
}

const normalize = result => ({ status: result.status, stdout: (result.stdout ?? '').replace(/\r\n/g, '\n'), stderr: (result.stderr ?? '').replace(/\r\n/g, '\n') });

/**
 * * Which CLI the gate calls for backup and restore: 'sem-backup' (default; a tree without DAT-35, step (c) is jumped), 'stub' (double with backup and restor) or
 * 'real' (the datacube.sh/.ps1 itself of this repository, which already has backup and restor).
 */
const cliChoice = ({ stub, cli }) => cli ?? (stub ? 'stub' : 'sem-backup');

export function runGateSh(args, sandbox, { env = {}, stub = false, cli, cwd } = {}) {
  chmodSync(`${fakeGateShDir}/docker`, 0o755);
  const choice = cliChoice({ stub, cli });
  for (const dir of [stubCliShDir, noBackupShDir]) chmodSync(`${dir}/datacube.sh`, 0o755);
  const gateCli = choice === 'stub' ? { DATACUBE_GATE_CLI: `${stubCliShDir}/datacube.sh` } : choice === 'sem-backup' ? { DATACUBE_GATE_CLI: `${noBackupShDir}/datacube.sh` } : {};
  const path = `${fakeGateShDir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`;
  const result = spawnSync(shell, [`${distribution}cli/datacube.sh`, ...args], {
    encoding: 'utf8', timeout: 120_000, ...(cwd ? { cwd } : {}),
    env: {
      ...process.env, PATH: path, DATACUBE_HOME: sandbox.home, DATACUBE_DOCTOR_FACTS: sandbox.factsFile, FAKE_DOCKER_LOG: sandbox.log,
      ...gateCli, ...env,
    },
  });
  return normalize(result);
}

export function runGatePs(args, sandbox, { env = {}, stub = false, cli, viaCmd = false, cwd } = {}) {
  const choice = cliChoice({ stub, cli });
  const gateCli = choice === 'stub' ? { DATACUBE_GATE_CLI: join(stubCliWinDir, 'datacube.ps1') } : choice === 'sem-backup' ? { DATACUBE_GATE_CLI: join(noBackupWinDir, 'datacube.ps1') } : {};
  const path = `${fakeGateWinDir};${process.env.PATH}`;
  const environment = {
    ...process.env, PATH: path, DATACUBE_HOME: sandbox.home, DATACUBE_DOCTOR_FACTS: sandbox.factsFile, FAKE_DOCKER_LOG: sandbox.log,
    ...gateCli, ...env,
  };
  const result = viaCmd
    ? spawnSync('cmd.exe', ['/c', `${distribution}cli/datacube.cmd`, ...args], { encoding: 'utf8', timeout: 180_000, env: environment, ...(cwd ? { cwd } : {}) })
    : spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${distribution}cli/datacube.ps1`, ...args], { encoding: 'utf8', timeout: 180_000, env: environment, ...(cwd ? { cwd } : {}) });
  return normalize(result);
}

/** Position of the first line of the log after `from` that marries the pattern (-1 if not). */
export function indexOfLine(lines, pattern, from = 0) {
  for (let index = from; index < lines.length; index += 1) if (pattern.test(lines[index])) return index;
  return -1;
}

/** The lines marry the patterns, in this order (may have others in the middle). */
export function assertInOrder(assert, lines, patterns) {
  let at = -1;
  for (const pattern of patterns) {
    const found = indexOfLine(lines, pattern, at + 1);
    assert.ok(found > at, `passo ausente ou fora de ordem: ${pattern}\n--- log ---\n${lines.join('\n')}`);
    at = found;
  }
}

export const exists = path => existsSync(path);
