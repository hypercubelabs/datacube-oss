// Real Docker proof world (DAT-34): Real PostgreSQL, Real API (Fastify + IdP test), Restricted Docker proxy
// and real dispatcher. Only runs on the runner (workflow execucao.yml); in PC each file refuses to run, so
// as not to climb process pump, memory burst or CPU loop on the user machine.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRunsWorld, A, WS } from '../../../../platform/api/test/pg/runs-world.ts';
import type { RunsWorld } from '../../../../platform/api/test/pg/runs-world.ts';
import { createWorkScanner } from '../../../../platform/runs/src/index.ts';
import type { RunsService, WorkScanner } from '../../../../platform/runs/src/index.ts';
import { publishFunction, testBudget } from '../../../../platform/runs/src/testing.ts';
import { createDispatcher } from '../../src/dispatcher.ts';
import type { DispatchEvent, Dispatcher } from '../../src/dispatcher.ts';
import { createDockerClient } from '../../src/docker-client.ts';
import type { DockerClient } from '../../src/docker-client.ts';
import { createDockerProxy } from '../../src/docker-proxy.ts';
import type { DockerProxy, Endpoint } from '../../src/docker-proxy.ts';
import { loadProfiles } from '../../src/profiles.ts';
import type { RuntimeProfile } from '../../src/profiles.ts';
import { dockerSandbox } from '../../src/sandbox.ts';
import type { SandboxResult } from '../../src/sandbox.ts';

export { A, WS };
export const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

/** Heavy tests: only on a disposable machine (home server, never the working computer), which connects the two variables. */
export const heavy = process.env.DATACUBE_MAQUINA_DESCARTAVEL === '1' && process.env.DATACUBE_DOCKER_TESTS === '1';
/** The lease test uses a small sleeping container; it can run on PC with DATACUBE_DOCKER_TESTS=lease (one at a time). */
export const lightLease = heavy || process.env.DATACUBE_DOCKER_TESTS === 'lease';
export const skipHeavy = heavy ? false : 'prova pesada: roda só em máquina descartável (DATACUBE_MAQUINA_DESCARTAVEL=1 e DATACUBE_DOCKER_TESTS=1)';
export const skipLease = lightLease ? false : 'defina DATACUBE_DOCKER_TESTS=lease (um contêiner pequeno) ou rode na máquina descartável';

export const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export async function until<T>(check: () => Promise<T | undefined | false> | T | undefined | false, ms = 30_000, step = 100): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`condition not reached in ${ms} ms`);
    await wait(step);
  }
}

/** Docker CLI command for evidence to inspect and kill containers (dispatcher never uses CLI). */
export const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();

/** Dispatcher containers (any instance whose label starts with `prefix`) that still exist, live or not. */
export function leftoverContainers(prefix: string): string[] {
  return docker('ps', '-a', '--filter', 'label=datacube.managed=1', '--format', '{{.ID}} {{.Label "datacube.worker"}}')
    .split(String.fromCharCode(10)).filter(Boolean).map(line => line.split(' ')).filter(([, worker]) => worker?.startsWith(prefix)).map(([id]) => id!);
}

export interface HeavyWorld extends RunsWorld {
  profiles: RuntimeProfile[];
  proxy: DockerProxy;
  client: DockerClient;
  scanner: WorkScanner;
  /** Identifier of this suite on container labels. */
  label: string;
  events: DispatchEvent[];
  /** Sandbox result by attempt (the value returned by function is visible only here in the tests). */
  results: Map<string, SandboxResult>;
  dispatcher(options?: { workerId?: string; runs?: RunsService; maxParallel?: number }): Dispatcher;
  /** Post a function in the tenant and return the reference. */
  fn(tenant: string, id: string, source: string): Promise<{ tenantId: string; workspaceId: string; kind: string; id: string; version: string }>;
  /** POST /v1/runs as the Tenant `ana`. */
  submit(tenant: string, definition: { tenantId: string; workspaceId: string; kind: string; id: string; version: string }, key: string, budget?: Partial<typeof testBudget>): Promise<string>;
  state(runId: string): Promise<{ state: string; receipt: any; failure: any; attempts: any[] }>;
  stop(): Promise<void>;
}

export async function buildHeavyWorld(): Promise<HeavyWorld> {
  // Real clock: the lease actually wins (3 s) and the time frame of the dispatcher are those of the wall clock.
  const base = await buildRunsWorld({ realClock: true, config: { leaseSeconds: 3, deadlineGraceSeconds: 5, maxAttempts: 3, tenantMaxActiveRuns: 6, tenantMaxPendingRuns: 100 } });
  await base.testDb.admin.query('UPDATE fundacao.compute_pools SET max_concurrent_runs = 6, max_queued_runs = 100');
  const profiles = loadProfiles(repoRoot);
  const upstream: Endpoint = { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? (process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock') };
  const proxy = createDockerProxy({ upstream, profiles });
  const endpoint = await proxy.listen(process.platform === 'win32' ? { host: '127.0.0.1', port: 0 } : { socketPath: join(mkdtempSync(join(tmpdir(), 'dc-proxy-')), 'docker.sock') });
  const client = createDockerClient(endpoint);
  await client.ping();
  const scanner = createWorkScanner({ connectionString: base.testDb.systemUrl });
  const label = `heavy-${randomBytes(4).toString('hex')}`;
  const events: DispatchEvent[] = [];
  const results = new Map<string, SandboxResult>();
  const real = dockerSandbox(client);
  const running: Dispatcher[] = [];
  const world: HeavyWorld = {
    ...base, profiles, proxy, client, scanner, label, events, results,
    dispatcher(options = {}) {
      const dispatcher = createDispatcher({
        db: base.app, runs: options.runs ?? base.runs, scanner, secrets: null, profiles,
        sandbox: async args => { const result = await real(args); results.set(args.attempt, result); return result; },
        actor: { subjectId: 'svc-dispatcher', workerId: options.workerId ?? `${label}-w1` }, maxParallel: options.maxParallel ?? 4, log: event => events.push(event),
      });
      running.push(dispatcher);
      return dispatcher;
    },
    fn: (tenant, id, source) => base.app.withTenant(tenant, s => publishFunction(s, { actor: { tenantId: tenant, workspaceId: WS, subjectId: 'system-installer', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }, requestId: 'seed' }, WS, { id, source })),
    async submit(tenant, definition, key, budget = {}) {
      const reply = await base.req('POST', '/v1/runs', await base.user('ana', tenant), {
        body: { definition, runtime: base.seeded[tenant]!.runtime, inputs: [], parameters: {}, budget: { ...testBudget, memoryBytes: 64 * 1024 ** 2, cpuMillis: 2000, timeoutSeconds: 10, ...budget } },
        headers: { 'idempotency-key': key },
      });
      if (reply.status !== 202) throw new Error(`submit ${key}: ${reply.status} ${reply.raw}`);
      return reply.body.ref.id as string;
    },
    async state(runId) {
      const run = (await base.testDb.admin.query('SELECT state, receipt, failure FROM fundacao.runs WHERE run_id = $1', [runId])).rows[0];
      const attempts = (await base.testDb.admin.query('SELECT attempt_id, number, fencing_token, state, outcome, worker_id FROM fundacao.run_attempts WHERE run_id = $1 ORDER BY number', [runId])).rows;
      return { ...run, attempts };
    },
    async stop() {
      for (const dispatcher of running) await dispatcher.idle().catch(() => {});
      // Security net: Nothing in this world can remain alive on the runner.
      const leftovers = leftoverContainers(label);
      if (leftovers.length) docker('rm', '-f', ...leftovers);
      await scanner.close();
      await proxy.close();
      await base.close();
    },
  };
  return world;
}

export const terminal = (state: string): boolean => ['succeeded', 'failed', 'canceled', 'expired'].includes(state);
