// Changing only the hash must always draw the page of the new route (the router never leaves a stale page).
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('hash navigation redraws every enabled screen', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./screens-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
