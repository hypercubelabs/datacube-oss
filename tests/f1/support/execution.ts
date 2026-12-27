// Real execution at the gate: the production dispatcher (scan, lease, heartbeat, commit with physical CAS in Polaris) with the restricted proxy of Docker and
// the sandbox in real container, mounted in process as in workers/dispatcher/src/main.ts, against the PostgreSQL, Polaris and SeaweedFS of the installation.
// The compact installation does not yet bring the `dispatcher` service (planned in the profile): meanwhile, the gate climbs it here, inside the test
// container, with the Docker socket mounted. The worker directory goes to the sandbox by named VOLUME (F1_WORKER_VOLUME), never by host path.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatalogService } from '../../../platform/catalog/src/index.ts';
import type { Budget, ExecutionRequest, ResourceRef, SecretRef, SnapshotRef } from '../../../platform/contracts-ts/src/generated/types.ts';
import { createRunsService, createSnapshotCommitPublisher, createWorkScanner } from '../../../platform/runs/src/index.ts';
import type { WorkScanner } from '../../../platform/runs/src/index.ts';
import { adminContext, publishFunction, testBudget } from '../../../platform/runs/src/testing.ts';
import type { SeededEngine } from '../../../platform/runs/src/testing.ts';
import { createSecrets, keyringFromEnv } from '../../../platform/secrets/src/index.ts';
import type { SecretsService } from '../../../platform/secrets/src/index.ts';
import { commitPortsOf } from '../../../platform/storage/src/index.ts';
import { createDispatcher } from '../../../workers/dispatcher/src/dispatcher.ts';
import type { DispatchEvent, Dispatcher } from '../../../workers/dispatcher/src/dispatcher.ts';
import { createDockerClient } from '../../../workers/dispatcher/src/docker-client.ts';
import type { DockerClient } from '../../../workers/dispatcher/src/docker-client.ts';
import { createDockerProxy } from '../../../workers/dispatcher/src/docker-proxy.ts';
import type { DockerProxy } from '../../../workers/dispatcher/src/docker-proxy.ts';
import { createPageInputReader, createScanMaterializer, createTableMaterializer } from '../../../workers/dispatcher/src/inputs.ts';
import { loadProfiles } from '../../../workers/dispatcher/src/profiles.ts';
import type { RuntimeProfile } from '../../../workers/dispatcher/src/profiles.ts';
import { dockerSandbox } from '../../../workers/dispatcher/src/sandbox.ts';
import type { SandboxResult } from '../../../workers/dispatcher/src/sandbox.ts';
import { createOutputPreparer } from '../../../workers/dispatcher/src/staging.ts';
import { pythonScan, pythonScanStream, pythonStage } from '../../../workers/dispatcher/src/python-adapter.ts';
import { config, until } from './config.ts';
import { disableSystemLogin, enableDispatcherLogin } from './database.ts';
import { dockerSocket, imagePresent } from './docker.ts';
import { WS1 } from './world.ts';
import type { Tools } from './world.ts';
import type { DatasetFixture, Mini } from './world.ts';
import { adapterOptions } from './storage.ts';

export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const sharedDir = (): string => process.env.F1_SHARED ?? '/shared';
/** Key safe folder: a volume apart from JWKS, so idp-teste never mounts the key. */
export const vaultDir = (): string => process.env.F1_VAULT ?? '/vault';

/** Key to the secret vault of this round (the API reads it from the same file, by Compose add-on). */
export const vaultKey = (): string => readFileSync(join(vaultDir(), 'secret-key'), 'utf8').trim();

export const terminal = (state: string): boolean => ['succeeded', 'failed', 'canceled', 'expired'].includes(state);

export interface Execution {
  dispatcher: Dispatcher;
  events: DispatchEvent[];
  /** What went wrong underneath (proxy rejects, Docker errors, dispatcher errors): without this a run ending at 503 does not say why. */
  trouble: string[];
  /** Sandbox result by attempt (the value returned by function is visible only here in the tests). */
  results: Map<string, SandboxResult>;
  secrets: SecretsService;
  proxy: DockerProxy;
  client: DockerClient;
  profiles: RuntimeProfile[];
  workerId: string;
  stop(): Promise<void>;
}

export interface ExecutionOptions {
  workerId?: string;
  maxParallel?: number;
  /** The master key of the vault; without it the dispatcher stays with the vault closed (failure closed). */
  vault?: string | null;
}

/** Docker client that notes (and shows in the gate log) each error that the dispatcher would swallow as "infrastructure". Messages have only HTTP status and Docker text. */
function watched(inner: DockerClient, note: (line: string) => void): DockerClient {
  const wrap = <A extends unknown[], R>(name: string, call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    try {
      return await call(...args);
    } catch (error) {
      note(`Docker ${name}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  };
  return {
    ping: wrap('ping', () => inner.ping()),
    create: wrap('create', (body, name) => inner.create(body, name)),
    attach: wrap('attach', id => inner.attach(id)),
    start: wrap('start', id => inner.start(id)),
    wait: wrap('wait', id => inner.wait(id)),
    kill: wrap('kill', id => inner.kill(id)),
    inspect: wrap('inspect', id => inner.inspect(id)),
    remove: wrap('remove', id => inner.remove(id)),
    listManaged: wrap('listManaged', worker => inner.listManaged(worker)),
  };
}

/** Up the restricted proxy and dispatcher (continuous loop) against the installation. `stop()` closes everything and untraces the system login. */
export async function startExecution(t: Tools, options: ExecutionOptions = {}): Promise<Execution> {
  const storage = t.storage;
  if (!storage) throw new Error('the execution of the precise gate of the actual storage');
  const volume = process.env.F1_WORKER_VOLUME;
  const profiles = loadProfiles(repoRoot).map(profile => (volume ? { ...profile, workerDir: volume } : profile));
  const trouble: string[] = [];
  // Line limit: a loop of attempts cannot fill the IC record.
  const note = (line: string): void => {
    if (trouble.length >= 60) return;
    trouble.push(line);
    console.error(`[door] ${line}`);
  };
  // Failure early and with motive: without the image of runtime the sandbox is not born and each run would only say "unavailable dependence" (503).
  for (const profile of profiles) {
    if (!(await imagePresent(profile.image))) throw new Error(`the image of the ${profile.image} runtime is not in the Docker: the gate down before (datacube gate f1); running the suite by hand, do "docker pull --platform ${profile.platform} ${profile.image}"`);
  }
  const proxy = createDockerProxy({ upstream: { socketPath: dockerSocket() }, profiles, onEvent: event => { if (event.type === 'denied') note(`proxy do Docker recusou: ${event.reason}`); } });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  const client = watched(createDockerClient(endpoint), note);
  await client.ping();

  const password = randomBytes(18).toString('hex');
  const systemUrl = await enableDispatcherLogin(t.db.admin, password);
  const scanner: WorkScanner = createWorkScanner({ connectionString: systemUrl });

  const vault = options.vault === undefined ? vaultKey() : options.vault;
  const secrets = createSecrets({ keyring: vault ? keyringFromEnv({ DATACUBE_SECRET_KEY: vault }) : null });
  // As in the main.ts of the dispatcher: the policy is decided in COMMIT (catalogue), with the key to the installation; the cursor of the input pages is only of this process.
  const catalog = createCatalogService({ cursorKey: randomBytes(32), policy: { versionKey: t.policyKey }, publisher: storage.publisher });
  const ports = commitPortsOf(storage, catalog);
  const runs = createRunsService({ policy: { versionKey: t.policyKey }, secrets, publisher: createSnapshotCommitPublisher(ports.publication), outputs: ports.outputs });
  const python = adapterOptions();
  const workerId = (options.workerId ?? `f1-${randomBytes(3).toString('hex')}`).replace(/[^A-Za-z0-9_.-]/g, '-');
  const actor = { subjectId: 'svc-dispatcher', workerId };
  const events: DispatchEvent[] = [];
  const results = new Map<string, SandboxResult>();
  const real = dockerSandbox(client);
  const dispatcher = createDispatcher({
    db: t.db.app, runs, scanner, secrets, profiles, actor, maxParallel: options.maxParallel ?? 2, log: event => { events.push(event); if (event.type === 'error') note(`dispatcher: erro em ${event.detail ?? 'desconhecido'}`); },
    sandbox: async args => { const result = await real(args); results.set(args.attempt, result); return result; },
    outputs: createOutputPreparer({ gateway: storage.gateway, stage: pythonStage(python) }),
    inputs: createPageInputReader({
      db: t.db.app, reader: storage.bind(catalog, randomBytes(32)).reader, subject: actor.subjectId,
      materialize: createScanMaterializer({ catalog, gateway: storage.gateway, scan: pythonScan(python) }),
      materializeTable: createTableMaterializer({ catalog, gateway: storage.gateway, scan: pythonScanStream(python) }),
    }),
  });
  const stopping = new AbortController();
  const loop = dispatcher.run(stopping.signal, 500).catch(() => {});
  return {
    dispatcher, events, trouble, results, secrets, proxy, client, profiles, workerId,
    async stop() {
      stopping.abort();
      await loop;
      await dispatcher.idle().catch(() => {});
      await scanner.close();
      await proxy.close();
      await disableSystemLogin(t.db.admin);
    },
  };
}

/** A world of execution in a proper tenant: the `mini` input dataset, an empty output dataset, Python engine, pool and the rules of who submits. */
export interface ExecWorld {
  mini: Mini;
  tenant: string;
  engine: SeededEngine;
  input: DatasetFixture;
  output: { id: string };
  /** Token of whom he submits (rita, `readers` group). */
  token: string;
  /** It publishes a Python function; `output` is the output dataset it declares (regiao/total scheme). */
  fn(id: string, source: string, extra?: { secrets?: SecretRef[]; output?: string }): Promise<ResourceRef>;
  /** Creates an empty output dataset and gives the group of readers permission to write on it. */
  newOutput(label: string): Promise<string>;
  /** POST /v1/runs by gateway. Returns run id. */
  submit(definition: ResourceRef, extra?: { inputs?: SnapshotRef[]; parameters?: Record<string, unknown>; budget?: Partial<Budget>; key?: string }): Promise<string>;
  /** Run line and attempts, read as administrator (nothing passes through API). */
  state(runId: string): Promise<{ state: string; receipt: any; failure: any; attempts: Array<{ attempt_id: string; number: number; fencing_token: number; state: string; outcome: string | null; worker_id: string | null }> }>;
  /** Wait for the run to reach a terminal state. */
  finished(runId: string, ms?: number): Promise<Awaited<ReturnType<ExecWorld['state']>>>;
}

export const outputSchema = { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string', nullable: false }, { name: 'total', type: 'integer', nullable: false }] } as const;

/** The test function sums `valor` by `regiao` and writes the result to Parquet on tmpfs. The delay `pausa` (seconds) keeps the worker alive long enough for the gate to terminate it. */
export const aggregateSource = [
  'import time',
  'def main(parameters, secrets):',
  '    linhas = read_dataset(parameters["entrada"])',
  '    time.sleep(int(parameters.get("pausa", 0)))',
  '    totais = {}',
  '    for linha in linhas:',
  '        totais[linha["regiao"]] = totais.get(linha["regiao"], 0) + linha["valor"]',
  '    colunas = [{"name": "regiao", "type": "string", "nullable": False}, {"name": "total", "type": "integer", "nullable": False}]',
  '    write_parquet(parameters["saida"], colunas, sorted(totais.items()))',
  '    return {"grupos": len(totais), "linhas": len(linhas)}',
  '',
].join('\n');

export async function execWorld(t: Tools, name: string): Promise<ExecWorld> {
  const mini = await t.mini(name);
  const tenant = mini.tenant;
  const engine = await t.engine(tenant);
  const outputId = await t.dataset(tenant, WS1, `Saida ${name} F1 ${t.cfg.round}`);
  await t.rule(tenant, WS1, { policyId: 'readers-execute', subject: { kind: 'group', id: 'readers' }, resource: { kind: 'action' }, operations: ['execute'] });
  await t.rule(tenant, WS1, { policyId: 'readers-write-out', subject: { kind: 'group', id: 'readers' }, resource: { kind: 'dataset', id: outputId }, operations: ['write'], allowedColumns: ['regiao', 'total'] });
  const token = mini.token(mini.reader);
  const state: ExecWorld['state'] = async runId => {
    const run = (await t.db.admin.query('SELECT state, receipt, failure FROM fundacao.runs WHERE tenant_id = $1 AND run_id = $2', [tenant, runId])).rows[0];
    const attempts = (await t.db.admin.query('SELECT attempt_id, number, fencing_token::int AS fencing_token, state, outcome, worker_id FROM fundacao.run_attempts WHERE tenant_id = $1 AND run_id = $2 ORDER BY number', [tenant, runId])).rows;
    return { ...run, attempts };
  };
  return {
    mini, tenant, engine, input: mini.dataset, output: { id: outputId }, token,
    fn: (id, source, extra = {}) => t.db.app.withTenant(tenant, session => publishFunction(session, adminContext(tenant, WS1), WS1, {
      id, source, ...(extra.secrets ? { secrets: extra.secrets } : {}), ...(extra.output ? { outputs: [{ dataset: extra.output, schema: outputSchema as never }] } : {}),
    })),
    async newOutput(label) {
      const id = await t.dataset(tenant, WS1, `Saida ${label} F1 ${t.cfg.round}`);
      await t.rule(tenant, WS1, { policyId: `readers-write-${label}`, subject: { kind: 'group', id: 'readers' }, resource: { kind: 'dataset', id }, operations: ['write'], allowedColumns: ['regiao', 'total'] });
      return id;
    },
    async submit(definition, extra = {}) {
      const body: ExecutionRequest = {
        definition, runtime: engine.runtime, inputs: extra.inputs ?? [], parameters: (extra.parameters ?? {}) as ExecutionRequest['parameters'],
        budget: { ...testBudget, memoryBytes: 128 * 1024 ** 2, cpuMillis: 5000, timeoutSeconds: 60, inputBytes: 65_536, outputBytes: 262_144, ...extra.budget },
      };
      const reply = await t.api.post('/v1/runs', { token, body, headers: { 'idempotency-key': extra.key ?? `f1-run-${randomBytes(6).toString('hex')}` } });
      if (reply.status !== 202) throw new Error(`POST /v1/runs answered ${reply.status}: ${reply.raw.slice(0, 300)}`);
      return reply.body.ref.id as string;
    },
    state,
    finished: (runId, ms = 120_000) => until(async () => { const current = await state(runId); return terminal(current.state) ? current : undefined; }, ms, 500),
  };
}

/** Typed parameters of the "aggregate dataset" function. */
export const aggregateParameters = (inputId: string, outputId: string, pause = 0): Record<string, unknown> => ({
  entrada: { type: 'string', value: inputId }, saida: { type: 'string', value: outputId }, ...(pause > 0 ? { pausa: { type: 'integer', value: String(pause) } } : {}),
});

