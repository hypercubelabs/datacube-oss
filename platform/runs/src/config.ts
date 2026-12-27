// Runtime limits and deadlines. Everything has a safe pattern; the installation overwrites by createRunsService({ config }).
import type { Budget } from '@datacube/contracts-ts';

export interface RunsConfig {
  /** Attempts by run (the first plus the returns). */
  maxAttempts: number;
  /** Duration of the lease and each renewal. The worker renews every ~1/3. */
  leaseSeconds: number;
  /** It's a good thing that budget.timeoutSeconds is added to the absolute limit of the attempt. */
  deadlineGraceSeconds: number;
  /** Admission: non-terminal runs of the tenant. Above that, 429. */
  tenantMaxPendingRuns: number;
  /** Execution: active attempts of the tenant at the same time. Dispatcher does not remove another above that. */
  tenantMaxActiveRuns: number;
  /** How long the result and record are retained (ExecutionSpec retention). */
  retentionDays: number;
  /** Budget limit per run; the smallest between this and the pool limit is worth. */
  budgetCeiling: Omit<Budget, 'egressHosts'>;
  /** Budget floor: below that the worker does not go up, so the request is refused instead of failing later. */
  budgetFloor: { memoryBytes: number; timeoutSeconds: number; cpuMillis: number };
  /** Validity of idempotence (the contract requires at least 24 h). */
  idempotencyHours: number;
  /** Maximum job size sent to the worker (source + parameters + secrets + limits); equal to the maximum input of the adapter. */
  maxJobBytes: number;
  /** Table entries per run (DAT-36). Above that admission answers 429. */
  maxTableInputs: number;
  /**
   * * How long, from the end of the lease, the reconciler insists on consulting the commit of an attempt with exits when the query fails (physical catalog
   * out of the air, inconsistency). The deadline expired, the run FALHA with the `unverified` motive: no eternal run in `running`.
   */
  recoverDeferSeconds: number;
  /** At most one audit line of "consultation delayed" by run in this interval (to each pass would be noise). */
  recoverAuditSeconds: number;
}

export const defaultRunsConfig: RunsConfig = {
  maxAttempts: 3,
  leaseSeconds: 30,
  deadlineGraceSeconds: 10,
  tenantMaxPendingRuns: 100,
  tenantMaxActiveRuns: 4,
  retentionDays: 30,
  // Output up to 16 MiB, the worker's tmpfs: the load of ingestion records there the Parquet of a file up to 16 MiB (the computer pool limits together).
  budgetCeiling: { cpuMillis: 3_600_000, memoryBytes: 2 * 1024 ** 3, timeoutSeconds: 3600, inputBytes: 1024 ** 2, outputBytes: 16 * 1024 ** 2, maxCalls: 0 },
  budgetFloor: { memoryBytes: 32 * 1024 ** 2, timeoutSeconds: 1, cpuMillis: 100 },
  idempotencyHours: 24,
  maxJobBytes: 1_048_576,
  maxTableInputs: 8,
  recoverDeferSeconds: 3600,
  recoverAuditSeconds: 900,
};

export function resolveRunsConfig(overrides: Partial<RunsConfig> = {}): RunsConfig {
  const config: RunsConfig = { ...defaultRunsConfig, ...overrides, budgetCeiling: { ...defaultRunsConfig.budgetCeiling, ...overrides.budgetCeiling }, budgetFloor: { ...defaultRunsConfig.budgetFloor, ...overrides.budgetFloor } };
  const positive: Array<keyof RunsConfig> = ['maxAttempts', 'leaseSeconds', 'deadlineGraceSeconds', 'tenantMaxPendingRuns', 'tenantMaxActiveRuns', 'retentionDays', 'idempotencyHours', 'maxJobBytes', 'maxTableInputs', 'recoverDeferSeconds', 'recoverAuditSeconds'];
  for (const key of positive) {
    const value = config[key] as number;
    if (!Number.isInteger(value) || value < 1) throw new RangeError(`${key} needs to be positive integer`);
  }
  if (config.maxAttempts > 20 || config.leaseSeconds > 3600) throw new RangeError('maxAttempts up to 20 and leaseSeconds up to 3600');
  if (config.idempotencyHours < 24) throw new RangeError('idempotencyHours: the contract requires at least 24 h');
  return config;
}

/**
 * * Environment execution service (DAT-147) limits: API and dispatcher read the variable MESMAS. `DATACUBE_RUNS_OUTPUT_BYTES_CEILING` changes the output limit of an execution
 * (default 16 MiB, the worker's tmpfs, which covers the load of a file up to 16 MiB from the screen or Object storage). Invalid value is climbing error.
 */
export function runsConfigFromEnv(env: Record<string, string | undefined>): Partial<RunsConfig> {
  const text = env.DATACUBE_RUNS_OUTPUT_BYTES_CEILING;
  if (text === undefined || text === '') return {};
  if (!/^[1-9][0-9]{0,11}$/.test(text)) throw new RangeError('DATACUBE_RUNS_OUTPUT_BYTES_CEILING needs to be a positive integer');
  return { budgetCeiling: { ...defaultRunsConfig.budgetCeiling, outputBytes: Number(text) } };
}
