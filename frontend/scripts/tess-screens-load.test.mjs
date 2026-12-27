// Regression (DAT-206/207): the MCP servers and Connectors screens stayed on their loading squares because the services read the list from the
// request() envelope instead of its body. Empty list and one-server list must reach "ready" and render the empty state / the card, with the admin buttons.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('MCP servers and Connectors: empty and non-empty lists leave the loading state and render', () => {
  const loader = new URL('./loader/register.mjs', import.meta.url).href;
  const suite = fileURLToPath(new URL('./tess-screens-load-suite.mjs', import.meta.url));
  const run = spawnSync(process.execPath, ['--import', loader, '--test', '--test-force-exit', suite], {encoding: 'utf8', timeout: 90000, env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT'))});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /ℹ pass 4/);
});
