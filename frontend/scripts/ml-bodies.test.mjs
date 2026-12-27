// Front R5B (DAT-248): Models, Experiments and Features connected to the server. The screen test runs in a process with the Vite (CSS
// and JSON) charger and the minimum DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('ML: screen controls connected to the server, no workspace log or invented data', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./ml-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stderr || run.stdout);
});
