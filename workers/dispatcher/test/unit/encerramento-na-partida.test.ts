import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// DAT-170: SIGTERM during the match (slow profile conferencing, slow disk) needs to close on time. Before the conference was synchronous in the main wire:
// The signal was not treated, the container (PID 1) ignored it and Docker killed with 137, which refused backup. No need database: the departure for before him.
// In Windows, Node does not deliver SIGTERM; the test runs on Linux (dispatcher container).
const root = fileURLToPath(new URL('../../../../', import.meta.url));

test('SIGTERM with profile conference still in progress: leaves with 0 in a few seconds', { skip: process.platform === 'win32' }, async () => {
  const inherited = { ...process.env };
  delete inherited.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, ['workers/dispatcher/src/main.ts'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...inherited, DATACUBE_DATABASE_URL: 'postgres://x', DATACUBE_SYSTEM_DATABASE_URL: 'postgres://x', DATACUBE_DOCKER_PROXY: 'tcp:127.0.0.1:1', DATACUBE_PROFILES_CHECK_DELAY_MS: '120000' },
  });
  let output = '';
  child.stdout!.on('data', d => { output += d; });
  child.stderr!.on('data', d => { output += d; });
  const exited = new Promise<{ code: number | null; signal: string | null }>(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
  // Expects the process to record signal treatment (the `starting` line); slow conference is still running in thread.
  for (let i = 0; i < 120 && !output.includes('"starting"') && child.exitCode === null; i++) await new Promise(resolve => setTimeout(resolve, 250));
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(child.exitCode, null, 'saiu antes do sinal:\n' + output);
  const sent = Date.now();
  child.kill('SIGTERM');
  const result = await Promise.race([exited, new Promise<null>(resolve => setTimeout(() => resolve(null), 10_000))]);
  if (result === null) child.kill('SIGKILL');
  assert.deepEqual(result, { code: 0, signal: null }, output);
  assert.ok(Date.now() - sent < 5000);
  assert.match(output, /encerrado durante a partida/);
});
