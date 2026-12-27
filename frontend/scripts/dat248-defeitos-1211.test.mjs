// Defects of the 12/11 screen proofs (DAT-248): the Edit traffic total, readable owners and distinct Map tool icons.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {servedFoot} from '../src/services/serving-api.js';

test('Edit traffic: the total and the blocking problem follow every typed value', () => {
  const rows = [{name: 'main', model: 'a', trafficPercentage: 60}, {name: 'canary', model: 'b', trafficPercentage: 30}];
  const bad = servedFoot(rows);
  assert.equal(bad.sum, 90);
  assert.match(bad.problem, /add up to 100/);
  rows[1].trafficPercentage = 40;
  assert.deepEqual(servedFoot(rows), {sum: 100, problem: ''});
  rows[1].trafficPercentage = NaN;
  assert.equal(servedFoot(rows).sum, 60);
  assert.match(servedFoot(rows).problem, /whole number/);
});

test('owners are names and Map tools have their own icons', () => {
  const probe = new URL('./dat248-defeitos-1211-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, probe], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
