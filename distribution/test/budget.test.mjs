import test from 'node:test';
import assert from 'node:assert/strict';
import { composeServices, profile as loadProfile,read } from './lib/load.mjs';
import {parse} from 'yaml';
import { checkBudget, totals } from './lib/budget.mjs';

test('Compose limits and reserves fit the profile budget, including the full F2 plan', () => {
  const profile = loadProfile();
  assert.deepEqual(checkBudget(profile, composeServices()), []);
  const sums = totals(profile);
  assert.ok(sums.activeTotal <= profile.limitMiB);
  assert.ok(sums.planTotal <= profile.limitMiB);
  assert.equal(profile.limitMiB, 6144, 'profile limit: 5952 + 128 MiB models gateway + 64 MiB Docker proxy, measured in PC (DAT-53)');
  assert.equal(sums.planTotal, 6144, 'with the 128 MiB of Git gateway the plan occupies the entire limit; backup and worker divide a reserve; the renderer has 384 MiB own');
});

test('a service exceeding the profile budget fails validation', () => {
  const profile = loadProfile();
  const services = composeServices();
  services.postgres.mem_limit = '2g';
  services.postgres.memswap_limit = '2g';
  const problems = checkBudget(profile, services);
  assert.ok(problems.some(problem => /postgres: mem_limit 2048 MiB differs from budget 768/.test(problem)), problems.join('\n'));
  profile.services.postgres.memoryMiB = 2048;
  const stillWrong = checkBudget(profile, services);
  assert.ok(stillWrong.some(problem => /exceeds the limit/.test(problem)), stillWrong.join('\n'));
});

test('optional Apps reserve 256 MiB independently of the worker quota',()=>{
 const profile=loadProfile(),services=composeServices(),worker=profile.services.worker.memoryMiB;
 assert.deepEqual(checkBudget(profile,services,{apps:true}),[]);
 const sums=totals(profile,{apps:true});
 assert.equal(sums.planTotal,6400);assert.equal(sums.limitMiB,6400);
 assert.equal(profile.services.worker.memoryMiB,worker);assert.equal(worker,512);
 profile.optionalRuntimes.appsMaxRunning=2;
 assert.ok(checkBudget(profile,services,{apps:true}).some(x=>/Apps: Invalid compact budget/.test(x)));
});

test('managed database and ingress reservations coexist with Apps within the worker and Docker budgets',()=>{
 const profile=loadProfile(),services=composeServices(),optional=parse(read('compose/lakebase.yaml')).services;
 for(const name of ['lakebase','lakebase-archiver','lakebase-connect','lakebase-bootstrap'])services[name]=optional[name];
 assert.deepEqual(checkBudget(profile,services,{apps:true,lakebase:true}),[]);
 const sum=totals(profile,{apps:true,lakebase:true});assert.equal(sum.planTotal,6848);assert.equal(sum.limitMiB,6848);
 assert.equal(profile.services.worker.memoryMiB,512);assert.equal(profile.limitMiB,6144);
 assert.equal(optional.lakebase.ports,undefined,'the public door belongs only to the forwarder with gate');
 assert.deepEqual(optional.lakebase.networks,['lakebase_private']);
 profile.optionalRuntimes.lakebaseMemoryMiB=512;
 assert.ok(checkBudget(profile,services,{lakebase:true}).some(problem=>/Datacube Database: Invalid compact budget/.test(problem)));
});

test('validation rejects unbudgeted services, missing memory limits and enabled swap', () => {
  const profile = loadProfile();
  const services = composeServices();
  services.unbudgeted = { mem_limit: '128m', __file: 'idp.yaml' };
  assert.ok(checkBudget(profile, services).some(problem => /Compose services/.test(problem)), 'idp is still "planned": cannot start until marked active');
  const semTeto = composeServices();
  delete semTeto.api.mem_limit;
  assert.ok(checkBudget(profile, semTeto).some(problem => /api: no mem_limit/.test(problem)));
  const comSwap = composeServices();
  comSwap.api.memswap_limit = '4g';
  assert.ok(checkBudget(profile, comSwap).some(problem => /api: memswap_limit/.test(problem)));
});

test('doctor requirements derive from the budget', () => {
  const profile = loadProfile();
  profile.requirements.vmMemoryMiB = 2000;
  assert.ok(checkBudget(profile, composeServices()).some(problem => /requirements\.vmMemoryMiB/.test(problem)));
});

test('bootstrap fits within the temporary reserve', () => {
  const profile = loadProfile();
  const services = composeServices();
  services.bootstrap.mem_limit = '600m';
  services.bootstrap.memswap_limit = '600m';
  profile.transient.bootstrap.memoryMiB = 600;
  assert.ok(checkBudget(profile, services).some(problem => /does not fit the margin/.test(problem)));
});

test('doctor derives RAM requirements from measured usage', () => {
  const profile = loadProfile();
  assert.ok(profile.requirements.hostAvailableRamMiB < profile.requirements.comfortRamMiB, 'the refusal is lower than the comfort');
  // MEDIDO Peak of all services active in PC (DAT-53, script F2 on 8470): refusal below 1.25x, warns below 2x.
  assert.equal(profile.measured.peakSumMiB, 391 + 198 + 181 + 157 + 132 + 116 + 102 + 98 + 74 + 15 + 8);
  assert.equal(profile.measured.unmeasuredAllowanceMiB, profile.services['dashboard-renderer'].memoryMiB, 'the renderer uses its configured limit until the new joint measurement');
  assert.equal(profile.requirements.hostAvailableRamMiB, Math.ceil((profile.measured.peakSumMiB + profile.measured.unmeasuredAllowanceMiB) * 1.25));
  assert.equal(profile.requirements.comfortRamMiB, Math.ceil((profile.measured.peakSumMiB + profile.measured.unmeasuredAllowanceMiB) * 2));
  assert.match(profile.measured.note, /DAT-53/);
  const tooLow = loadProfile();
  tooLow.requirements.hostAvailableRamMiB = 300;
  assert.ok(checkBudget(tooLow, composeServices()).some(problem => /should be 1\.25x the measured peak/.test(problem)));
  const tooHigh = loadProfile();
  tooHigh.requirements.comfortRamMiB = totals(tooHigh).active + 1;
  assert.ok(checkBudget(tooHigh, composeServices()).some(problem => /above the sum of active limits/.test(problem)));
});
