import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('Anthropic/OpenAI card usage, form and system table in the catalog (DAT-248 CON-12)', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./ai-usage-card-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 90000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /ai-usage-card-probe: ok/);
});
