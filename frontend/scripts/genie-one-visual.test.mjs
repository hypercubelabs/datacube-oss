// DAT-203: Tess engine over the real Tess. The suite (genie-one-visual-suite.mjs) imports CSS and JSON like Vite; runs on a child with the front loader.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Tess and Tess visual: hexagon, cards, closed SQL and scrolling', () => {
  const loader = new URL('./loader/register.mjs', import.meta.url).href;
  const extra = process.env.TEST_EXTRA_IMPORT ? ['--import', process.env.TEST_EXTRA_IMPORT] : [];
  const suite = fileURLToPath(new URL('./genie-one-visual-suite.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [...extra, '--import', loader, '--test', '--test-force-exit', suite], {encoding: 'utf8', timeout: 90000, env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT'))});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /ℹ pass 4/);
});
