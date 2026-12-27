// Profile memory budget: sum of limits against profile limit. Pure function (receives data), so
// the test can feed it with sabotaged profiles and prove it fails.
import { toMib } from './load.mjs';

/**
 * * @param profile profiles/compact.json content
 * @param composeServices Compose services (name -> definition), with mem_limit and profile
 * @returns list of problems (empty when budget closes)
 */
export function checkBudget(profile, composeServices, options = {}) {
  const problems = [];
  const runtime = profile.optionalRuntimes;
  if (options.apps && (!runtime || runtime.appsMemoryMiB !== 256 || runtime.appsMaxRunning !== 1 || runtime.appsNanoCpus !== 1000000000)) problems.push('Apps: Invalid compact budget');
  if (options.lakebase && (!runtime || runtime.lakebaseMemoryMiB !== 256 || runtime.lakebaseIngressMemoryMiB !== 64 || runtime.lakebaseArchiverMemoryMiB !== 128)) problems.push('Datacube Database: Invalid compact budget');
  const lakebase = options.lakebase && runtime ? runtime.lakebaseMemoryMiB + runtime.lakebaseIngressMemoryMiB + runtime.lakebaseArchiverMemoryMiB : 0;
  const extra = (options.apps && runtime ? runtime.appsMemoryMiB * runtime.appsMaxRunning : 0) + lakebase;
  const limit = profile.limitMiB + extra;
  const entries = Object.entries(profile.services);
  const active = entries.filter(([, service]) => service.state === 'active');
  const planned = entries.filter(([, service]) => service.state === 'planned');
  const sum = list => list.reduce((total, [, service]) => total + service.memoryMiB, 0);
  const reserves = profile.reservesMiB.vmDaemon + profile.reservesMiB.margin;

  // 1. Compose and profile speak of the same services (less transient ones, which are in the `tools` profile).
  const optionalActive = name => options.lakebase && ['lakebase','lakebase-connect','lakebase-archiver'].includes(name);
  const steady = Object.entries(composeServices).filter(([name, service]) => !(service.profiles ?? []).length || optionalActive(name));
  const transient = Object.entries(composeServices).filter(([name, service]) => (service.profiles ?? []).length && !optionalActive(name));
  const composeNames = steady.map(([name]) => name).sort();
  const activeNames = [...active.map(([name]) => name),...(options.lakebase?['lakebase','lakebase-archiver','lakebase-connect']:[])].sort();
  if (JSON.stringify(composeNames) !== JSON.stringify(activeNames)) {
    problems.push(`Compose services (${composeNames.join(', ')}) differ from active services in the profile (${activeNames.join(', ')})`);
  }

  // 2. Each service declares memory limit and it is exactly the profile budget.
  for (const [name, service] of Object.entries(composeServices)) {
    if (!service.mem_limit) {
      problems.push(`${name}: no mem_limit`);
      continue;
    }
    const declared = toMib(service.mem_limit);
    const budget = name==='lakebase'?runtime?.lakebaseMemoryMiB:name==='lakebase-connect'?runtime?.lakebaseIngressMemoryMiB:name==='lakebase-archiver'?runtime?.lakebaseArchiverMemoryMiB:profile.services[name]?.memoryMiB ?? profile.transient?.[name]?.memoryMiB;
    if (budget === undefined) problems.push(`${name}: no budget in profile`);
    else if (declared !== budget) problems.push(`${name}: mem_limit ${declared} MiB differs from budget ${budget} MiB`);
    if (service.memswap_limit && toMib(service.memswap_limit) !== declared) problems.push(`${name}: memswap_limit differs from mem_limit (swap allowed)`);
  }

  // 3. Sums against profile limit.
  const activeTotal = sum(active) + reserves + lakebase;
  const planTotal = sum(active) + sum(planned.filter(([, service]) => !service.exclusiveWith)) + reserves + extra;
  if (activeTotal > limit) problems.push(`active services and reserves = ${activeTotal} MiB exceeds the limit of ${limit} MiB`);
  if (planTotal > limit) problems.push(`F1 = ${planTotal} MiB exceeds the limit of ${limit} MiB`);
  const composeTotal = steady.reduce((total, [, service]) => total + (service.mem_limit ? toMib(service.mem_limit) : 0), 0) + reserves;
  if (composeTotal > profile.limitMiB + lakebase) problems.push(`Compose + reserve ceilings = ${composeTotal} MiB exceeds the limit of ${profile.limitMiB + lakebase} MiB`);

  // 4. Transitionals (bootstrap) fit in the margin: they run alone, when worker and backup do not exist. Backup is the exception declared in the profile
  // (exclusiveWith): it runs in place of the worker, which CLI stops before, so what is worth is to fit in the worker's limit.
  for (const [name, service] of transient) {
    const declared = service.mem_limit ? toMib(service.mem_limit) : 0;
    const partner = profile.services[name]?.exclusiveWith;
    if (partner !== undefined) {
      const slot = profile.services[partner]?.memoryMiB;
      if (slot === undefined) problems.push(`${name}: exclusiveWith points to ${partner}, which is not in the profile`);
      else if (declared > slot) problems.push(`${name} transitory ${declared} MiB service does not fit in ${partner} (${slot} MiB) space, with whom it shares memory`);
    } else if (declared > profile.reservesMiB.margin) {
      problems.push(`${declared} MiB transient service does not fit the margin of ${profile.reservesMiB.margin} MiB`);
    }
  }

  // 5. Doc requirements are derived from the budget.
  const expectedVm = sum(active) + profile.services.worker.memoryMiB + profile.reservesMiB.vmDaemon + profile.reservesMiB.margin;
  if (profile.requirements.vmMemoryMiB !== expectedVm) problems.push(`requirements.vmMemoryMiB ${profile.requirements.vmMemoryMiB} should be ${expectedVm}`);
  // RAM of the doctor, derived from the sum of the MEDIDOS peaks: refusal below 1.25x and only warns below 2x (never above the sum of the active limits).
  const peak = profile.measured?.peakSumMiB === undefined ? undefined : profile.measured.peakSumMiB + (profile.measured.unmeasuredAllowanceMiB ?? 0);
  if (peak === undefined) problems.push('Absent measured.peakSumMiB: the doctor\'s RAM requirement needs a measured base');
  else {
    const floor = Math.ceil(peak * 1.25);
    const comfort = Math.ceil(peak * 2);
    if (profile.requirements.hostAvailableRamMiB !== floor) problems.push(`requirements.hostAvailableRamMiB ${profile.requirements.hostAvailableRamMiB} should be 1.25x the measured peak (${floor})`);
    if (profile.requirements.comfortRamMiB !== comfort) problems.push(`requirements.comfortRamMiB ${profile.requirements.comfortRamMiB} should be 2x the measured peak (${comfort})`);
  }
  if (profile.requirements.comfortRamMiB > sum(active)) problems.push(`requirements.comfortRamMiB ${profile.requirements.comfortRamMiB} above the sum of active limits (${sum(active)})`);

  return problems;
}

export function totals(profile, options = {}) {
  const entries = Object.values(profile.services);
  const sum = state => entries.filter(service => service.state === state && !service.exclusiveWith).reduce((total, service) => total + service.memoryMiB, 0);
  const reserves = profile.reservesMiB.vmDaemon + profile.reservesMiB.margin;
  const apps = options.apps ? profile.optionalRuntimes.appsMemoryMiB * profile.optionalRuntimes.appsMaxRunning : 0;
  const lakebase = options.lakebase ? profile.optionalRuntimes.lakebaseMemoryMiB + profile.optionalRuntimes.lakebaseIngressMemoryMiB + profile.optionalRuntimes.lakebaseArchiverMemoryMiB : 0;
  return { active: sum('active') + lakebase, planned: sum('planned'), reserves, activeTotal: sum('active') + reserves + lakebase, planTotal: sum('active') + sum('planned') + reserves + apps + lakebase, limitMiB: profile.limitMiB + apps + lakebase };
}
