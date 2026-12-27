// TABELAS (DAT-36) end-to-end world: dispatcher + running service + logical catalog + storage gateway + Polaris publisher.
// The same scenarios run in two modes, changing only the `Backend`:
//   - Fake (test/pg/tabelas.test.ts, PC): FakeAws and FakePolaris in process, `stage` of the adapter and fake worker;
//   - real (test/integration/tabelas.test.ts, only in job armazenamento.yml): SeaweedFS and Polaris real, Python adapter with PyIceberg/PyArrow and the
//     worker.py of truth as subprocess (the function "aggregate dataset" writes Parquet of truth).
// Nothing here is production code.
import { randomBytes } from 'node:crypto';
import type { Database, TenantSession } from '../../../../platform/db/src/index.ts';
import { createCatalogService, unwrap } from '../../../../platform/catalog/src/index.ts';
import type { CatalogService } from '../../../../platform/catalog/src/index.ts';
import type { LogicalSchema, Principal, SnapshotCommit, SnapshotRef, TypedValue, WorkspaceAsset } from '../../../../platform/contracts-ts/src/generated/types.ts';
import type { ResolvedIdentity } from '../../../../platform/identity/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { createIngestionService } from '../../../../platform/ingestion/src/index.ts';
import type { IngestionLimits, IngestionService, ParquetRowsFn } from '../../../../platform/ingestion/src/index.ts';
import { createSnapshotCommitPublisher, createWorkScanner } from '../../../../platform/runs/src/index.ts';
import type { WorkScanner } from '../../../../platform/runs/src/index.ts';
import { adminContext, publishFunction, seedDuckdbEngine } from '../../../../platform/runs/src/testing.ts';
import { createQueryResultPublisher } from '../../../../platform/queries/src/index.ts';
import { WS as WORKSPACE, buildWorld } from '../../../../platform/runs/test/pg/world.ts';
import type { World as RunsWorld } from '../../../../platform/runs/test/pg/world.ts';
import { PageReader, PolarisSnapshotPublisher, StorageGateway, commitPortsOf, createTableCleaner } from '../../../../platform/storage/src/index.ts';
import type { PolarisClient, S3Client } from '../../../../platform/storage/src/index.ts';
import type { PublishRequest, PublishResult, SnapshotPublisher } from '../../../../platform/catalog/src/index.ts';
import { createDispatcher } from '../../src/dispatcher.ts';
import type { DispatchEvent, Dispatcher, DispatcherOptions } from '../../src/dispatcher.ts';
import { createPageInputReader, createScanMaterializer, createTableMaterializer } from '../../src/inputs.ts';
import { createCleanRoomInputReader } from '../../src/clean-room-inputs.ts';
import { createCleanRoomOutputPublisher } from '../../src/clean-room-outputs.ts';
import { parquetNdjson } from './parquet-lite.ts';
import { createCleanRoomOutputs } from '../../../../platform/catalog/src/index.ts';
import type { CleanRoomOutputs } from '../../../../platform/catalog/src/index.ts';
import { ScanNotFound } from '../../src/inputs.ts';
import type { ScanFn, ScanStreamFn } from '../../src/inputs.ts';
import { loadProfiles } from '../../src/profiles.ts';
import type { SandboxArgs, SandboxInput, SandboxRunner } from '../../src/sandbox.ts';
import { createOutputPreparer } from '../../src/staging.ts';
import type { OutputPreparer, StageFn } from '../../src/staging.ts';
import { fileURLToPath } from 'node:url';

export const A = 'tenant-a';
export const WS = WORKSPACE;
// `trust`: The test sandbox is a stunt or subprocess, never the container; the duckdb profile only needs to exist (the actual libraries are proven in execucao.yml).
export const profiles = loadProfiles(fileURLToPath(new URL('../../../../', import.meta.url)), { libs: 'trust' });

export const inputSchema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string', nullable: false }, { name: 'valor', type: 'integer', nullable: false }] };
export const outputSchema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string', nullable: false }, { name: 'total', type: 'integer', nullable: false }] };
export const vendas: Array<[string, number]> = [['sul', 10], ['norte', 5], ['sul', 7], ['leste', 1], ['norte', 2]];
/** Both DuckDB and its test double (fake-backend.ts) group rows by region, count them and sum `valor`. */
export const groupBySql = (dataset: string): string => `SELECT regiao, count(*) AS n, sum(valor) AS total FROM "${dataset}" GROUP BY regiao ORDER BY regiao`;
/** Count rows by region for the delegated service that cannot access `valor`. */
export const countBySql = (dataset: string): string => `SELECT regiao, count(*) AS n FROM "${dataset}" GROUP BY regiao ORDER BY regiao`;
export const typedRow = (regiao: string, valor: number): TypedValue[] => [{ type: 'string', value: regiao }, { type: 'integer', value: String(valor) }];

/** The test function sums `valor` by `regiao` and uses `write_parquet` to write the result to tmpfs. */
export const aggregateSource = [
  'def main(parameters, secrets):',
  '    linhas = read_dataset(parameters["entrada"])',
  '    totais = {}',
  '    for linha in linhas:',
  '        totais[linha["regiao"]] = totais.get(linha["regiao"], 0) + linha["valor"]',
  '    colunas = [{"name": "regiao", "type": "string", "nullable": False}, {"name": "total", "type": "integer", "nullable": False}]',
  '    write_parquet(parameters["saida"], colunas, sorted(totais.items()))',
  '    return {"grupos": len(totais), "linhas": len(linhas)}',
  '',
].join('\n');

/** What real storage (or fake) and Python (or stuntman) do. */
export interface Backend {
  mode: 'fake' | 'real';
  s3: S3Client;
  polaris: PolarisClient;
  /** `stage` of the adapter for an output in Parquet. */
  stage: StageFn;
  /** `scan` of the adapter. */
  scan: ScanFn;
  /** `scan` in flow and compact, from SQL queries. Without it, the values leave `scan`. */
  scanStream?: ScanStreamFn;
  /** Prepares the snapshot of an input dataset with these lines; returns the descriptor digest (metadataDigest). */
  stageRows(input: { tenantId?: string; workspaceId?: string; datasetId: string; runId: string; attemptId: string; snapshotId: string; expectedSnapshotId: string | null; schema: LogicalSchema; rows: TypedValue[][] }): Promise<string>;
  /** Sandbox controllable by the scene. */
  sandbox: ControlledSandbox;
  close(): Promise<void>;
}

/** `scan` in flow from the common `scan`: the same lines, only with the values. */
const compactScan = (scan: ScanFn): ScanStreamFn => async function* (request) {
  const body = await scan(request);
  if (body === null) throw new ScanNotFound();
  for (const line of Buffer.from(body).toString('utf8').split('\n').filter(Boolean)) yield Buffer.from(`${JSON.stringify((JSON.parse(line) as TypedValue[]).map(cell => cell.value))}\n`);
};

/** What the engine received: Job entries and, in SQL query, the tables that follow after it (with schema type in each value). */
export function receivedInputs(job: SandboxArgs['job']): Record<string, SandboxInput> | undefined {
  if (!job.tables) return job.inputs;
  return Object.fromEntries(job.tables.tables.map(table => [table.name, {
    schema: table.schema,
    rows: Buffer.concat(table.chunks).toString('utf8').split('\n').filter(Boolean).map(line => (JSON.parse(line) as unknown[]).map((value, index) => (value === null ? { type: 'null', value } : { type: table.schema.columns[index]!.type, value }) as TypedValue)),
  }]));
}

/** What the sandbox does in the NEXT execution: normal behavior (aggregates), dying from outside, or writing a file out of scope. */
export type SandboxMode = 'aggregate' | 'killed' | 'stray-file';
export interface ControlledSandbox extends SandboxRunner {
  next: SandboxMode[];
  /** Called with the job before running (for tests to look at what the worker received and act in the middle of execution). */
  seen: Array<{ attempt: string; inputs: Record<string, unknown> | undefined; parameters: Record<string, unknown> }>;
  hook?: (attempt: string) => Promise<void> | void;
}

/** Physical publisher who can "die" after publishing: CAS went to Polaris, the database transaction does not reach COMMIT. */
export class CrashingPublisher implements SnapshotPublisher {
  crashAfterPublish = 0;
  /** It runs after the physical CAS and before the "fall": tests change the world here (for example, they revoke the policy between the first and second commit attempt). */
  afterCrash?: () => Promise<void>;
  published: PublishRequest[] = [];
  private readonly inner: SnapshotPublisher;
  constructor(inner: SnapshotPublisher) {
    this.inner = inner;
  }
  async publish(request: PublishRequest): Promise<PublishResult> {
    const result = await this.inner.publish(request);
    this.published.push(request);
    if (this.crashAfterPublish > 0) {
      this.crashAfterPublish -= 1;
      await this.afterCrash?.();
      throw new Error('fall after physical commit');
    }
    return result;
  }
}

export interface TableWorld {
  runs: RunsWorld;
  app: Database;
  catalog: CatalogService;
  gateway: StorageGateway;
  backend: Backend;
  publisher: CrashingPublisher;
  scanner: WorkScanner;
  preparer: OutputPreparer;
  /** Clean Room (slice 3c) exit deletion and retention on the same catalogue in the world. */
  cleanRoomOutputs: CleanRoomOutputs;
  /** Switch the Parquet reading of the Clean Room output (tests simulate a file that does not match the declared). */
  cleanRoomRows: { override?: typeof parquetNdjson };
  dispatcher: Dispatcher;
  /** Another dispatcher on the same world (for example, with one attempt to commit: the worker "die" after the first failure). */
  dispatcherWith(options: { commitTries?: number }): Dispatcher;
  /** Commit failures the world injects: replies lost after database confirms, and how many times commit has been requested. */
  faults: { loseCommitResponses: number; commitCalls: number };
  clock: { current: Date };
  /** Key to the world policy (for those who set up test authorizations). */
  policyKey: Buffer;
  events: DispatchEvent[];
  /** File Ingestion (DAT-38), when the world was assembled with `ingestion`; the dispatcher already delivers the file and saves the report. */
  ingestion?: IngestionService;
  /** Input reader test hooks. */
  inputHooks: { afterPage?: (page: number) => Promise<void> | void };
  rule(policyId: string, spec: { subject: { kind: 'human' | 'group' | 'service'; id: string }; datasetId: string; operations: string[]; columns: string[]; expired?: boolean }): Promise<void>;
  /** Creates a dataset and (if `rows`) its first snapshot. Returns the confirmed snapshot id and SnapshotRef. */
  dataset(name: string, seed?: { rows: TypedValue[][]; schema: LogicalSchema }): Promise<{ id: string; snapshot?: SnapshotRef }>;
  /** New snapshot of a dataset that already exists (another writer): prepares in storage and confirms in the catalog. */
  commitTo(datasetId: string, input: { rows: TypedValue[][]; schema: LogicalSchema; expectedSnapshotId: string | null }): Promise<SnapshotRef>;
  /** It publishes the "aggregate dataset" function with the declared output. */
  aggregator(name: string, output: string, schema?: LogicalSchema): Promise<{ tenantId: string; workspaceId: string; kind: string; id: string; version: string }>;
  close(): Promise<void>;
}

const principalOf = (subject: string, kind: Principal['subjectKind'], groups: string[] = []): Principal => ({
  tenantId: A, workspaceId: WS, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
const identityOf = (who: Principal): ResolvedIdentity => ({ principal: who, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
const digestOf = (char: string): string => `sha256:${char.repeat(64)}`;

export async function buildTableWorld(backend: Backend, options: { pageLimit?: number; windowBytes?: number; ingestion?: { limits?: Partial<IngestionLimits>; parquetRows?: ParquetRowsFn }; sandbox?: SandboxRunner; results?: import('../../src/files.ts').ResultSink; profiles?: typeof profiles; secrets?: NonNullable<Parameters<typeof buildWorld>[0]>['secrets']; prepareSandbox?: DispatcherOptions['prepareSandbox']; cleanRoom?: boolean; config?: Parameters<typeof buildWorld>[0] extends infer O ? (O extends { config?: infer C } ? C : never) : never } = {}): Promise<TableWorld> {
  const clock = { current: new Date('2026-10-22T12:00:00.000Z') };
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const gateway = new StorageGateway({ s3: backend.s3, polaris: backend.polaris });
  const publisher = new CrashingPublisher(new PolarisSnapshotPublisher({ polaris: backend.polaris, s3: backend.s3 }));
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey, now: () => clock.current }, publisher, now: () => clock.current });
  const ports = commitPortsOf({ gateway, polaris: backend.polaris }, catalog);
  const runs = await buildWorld({
    clock, policyKey, ...(options.secrets ? { secrets: options.secrets } : {}), budget: { timeoutSeconds: 60, outputBytes: 262_144, inputBytes: 16_384 }, config: { leaseSeconds: 30, maxAttempts: 3, tenantMaxActiveRuns: 10, tenantMaxPendingRuns: 50, ...options.config },
    // The SQL query result (duckdb engine commit attachment) is recorded by the catalog in the commit transaction; run from another engine passes directly to the snapshot publisher.
    publisher: createQueryResultPublisher(createSnapshotCommitPublisher(ports.publication), { catalog, policy: { versionKey: policyKey, now: () => clock.current } }), outputs: ports.outputs,
  });
  const app = runs.app;
  await app.withTenant(A, async s => {
    await seedDuckdbEngine(s, adminContext(A, WS), WS, { maxConcurrentRuns: 10, maxQueuedRuns: 50 });
    await s.query('UPDATE fundacao.compute_pools SET max_concurrent_runs = 10, max_queued_runs = 50');
    // DAT-79: Admission and clay require read+execut in pool (Can use) for the scenarios groups.
    for (const group of ['analysts', 'chefes', 'tess', 'admins', 'ingestors', 'uploaders', 'readers']) await publishPolicy(s, adminContext(A, WS), { policyId: `pool-use-${group}`, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind: 'compute_pool' }, operations: ['read', 'execute'] });
  });
  const scanner = createWorkScanner({ connectionString: runs.testDb.systemUrl });
  const events: DispatchEvent[] = [];
  const inputHooks: TableWorld['inputHooks'] = {};
  const reader = new PageReader({ catalog, s3: backend.s3, cursorKey, now: () => clock.current, windowBytes: options.windowBytes ?? 256 });
  const subject = 'svc-dispatcher';
  const preparer = createOutputPreparer({ gateway, stage: backend.stage });
  const cleanRoomRows: TableWorld['cleanRoomRows'] = {};
  const cleanRoomOutputs = createCleanRoomOutputs({ catalog, cleaner: createTableCleaner({ polaris: backend.polaris, s3: backend.s3 }), now: () => clock.current });
  const faults: TableWorld['faults'] = { loseCommitResponses: 0, commitCalls: 0 };
  // The service that the dispatcher sees: equal to the real one, but the commit can confirm in the database and lose the response (network drop after COMMIT).
  const service: RunsWorld['runs'] = {
    ...runs.runs,
    commit: async (...args: Parameters<RunsWorld['runs']['commit']>) => {
      faults.commitCalls += 1;
      const done = await runs.runs.commit(...args);
      if (faults.loseCommitResponses > 0) {
        faults.loseCommitResponses -= 1;
        throw new Error('lost commit response');
      }
      return done;
    },
  };
  const ingestion = options.ingestion
    ? createIngestionService({ catalog, runs: runs.runs, gateway, policy: { versionKey: policyKey, now: () => clock.current }, now: () => clock.current, ...(options.ingestion.limits ? { limits: options.ingestion.limits } : {}) })
    : undefined;
  const hooks = ingestion?.hooks({ db: app, subject, ...(options.ingestion?.parquetRows ? { parquetRows: options.ingestion.parquetRows } : {}) });
  const makeDispatcher = (extra: { commitTries?: number }): Dispatcher => createDispatcher({
    db: app, runs: service, scanner, secrets: (options.secrets ?? null) as never, sandbox: options.sandbox ?? backend.sandbox, ...(options.prepareSandbox ? { prepareSandbox: options.prepareSandbox } : {}),
    ...(hooks ? { files: { read: (scope, spec) => hooks.readFiles(scope, spec) }, results: { accept: (scope, spec, value) => hooks.acceptResult(scope, spec, value) } } : {}),  ...(options.results ? {results:options.results} : {}), profiles: options.profiles ?? profiles, actor: { subjectId: subject, workerId: 'worker-1' }, maxParallel: 2,
    log: event => events.push(event), now: () => clock.current, ...(extra.commitTries ? { commitTries: extra.commitTries } : {}),
    outputs: preparer,
    ...(options.cleanRoom ? { cleanRoomOutputs: createCleanRoomOutputPublisher({ db: app, catalog, gateway, stage: backend.stage, rows: (...args) => (cleanRoomRows.override ?? parquetNdjson)(...args), purger: cleanRoomOutputs, subject, now: () => clock.current }) } : {}),
    ...(options.cleanRoom ? { cleanRoomInputs: createCleanRoomInputReader({ db: app, reader, catalog, subject, pageLimit: 2, now: () => clock.current, materializeTable: createTableMaterializer({ catalog, gateway, scan: backend.scanStream ?? compactScan(request => backend.scan(request)), now: () => clock.current }), materialize: createScanMaterializer({ catalog, gateway, scan: backend.scan, now: () => clock.current }) }) } : {}),
    inputs: createPageInputReader({
      db: app, reader, subject, pageLimit: options.pageLimit ?? 2, now: () => clock.current,
      materialize: createScanMaterializer({ catalog, gateway, scan: backend.scan, now: () => clock.current }),
      materializeTable: createTableMaterializer({ catalog, gateway, scan: backend.scanStream ?? compactScan(request => backend.scan(request)), now: () => clock.current }),
      afterPage: page => inputHooks.afterPage?.(page),
    }),
  });
  const dispatcher = makeDispatcher({});

  const installer = principalOf('system-installer', 'service');
  const publish = (policyId: string, spec: Parameters<TableWorld['rule']>[1]) => app.withTenant(A, s => publishPolicy(s, { actor: installer, requestId: 'seed' }, {
    policyId, workspaceId: WS, subject: spec.subject, resource: { kind: 'dataset', id: spec.datasetId }, operations: spec.operations, allowedColumns: spec.columns,
    // The validity of the rule is checked by the database clock (clock_timestamp), not by the injectable watch: to revoke is to publish a version won in real time.
    ...(spec.expired ? { expiresAt: new Date(Date.now() - 60_000) } : {}),
  })).then(() => undefined);
  await app.withTenant(A, s => publishPolicy(s, { actor: installer, requestId: 'seed' }, { policyId: 'admins-datasets', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['regiao', 'valor', 'total'] }));
  const admin = identityOf(principalOf('admin', 'human', ['admins']));
  const seeder = identityOf(principalOf('svc-seed', 'service'));
  await app.withTenant(A, s => publishPolicy(s, { actor: installer, requestId: 'seed' }, { policyId: 'seed-datasets', workspaceId: WS, subject: { kind: 'service', id: 'svc-seed' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['regiao', 'valor', 'total'] }));

  let counter = 0;
  const world: TableWorld = {
    policyKey, runs, app, catalog, gateway, backend, publisher, scanner, preparer, cleanRoomOutputs, cleanRoomRows, dispatcher, dispatcherWith: makeDispatcher, faults, clock, events, inputHooks, ...(ingestion ? { ingestion } : {}),
    rule: publish,
    async commitTo(datasetId, input) {
      counter += 1;
      const snapshotId = `seed-${counter}`;
      const runId = `seed-run-${counter}`;
      const metadataDigest = await backend.stageRows({ datasetId, runId, attemptId: 'a1', snapshotId, expectedSnapshotId: input.expectedSnapshotId, schema: input.schema, rows: input.rows });
      const commit: SnapshotCommit = {
        dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'current' }, expectedSnapshotId: input.expectedSnapshotId, newSnapshotId: snapshotId, metadataDigest,
        runId, attemptId: 'a1', fencingToken: 1, idempotencyKey: `seed-${counter}-${datasetId}`, validatedOutputDigest: digestOf('2'),
      };
      const receipt = await app.withTenant(A, async s => unwrap(await catalog.commitSnapshot(s, seeder, {
        commit, schema: input.schema, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${datasetId}`, version: 'v1' },
      }, { requestId: 'seed' })));
      return receipt.outputs[0]!;
    },
    async dataset(name, seed) {
      const asset = await app.withTenant(A, async (s: TenantSession) => unwrap<WorkspaceAsset>(await catalog.createAsset(s, admin, { parent: null, kind: 'dataset', name, classification: 'internal' }, `key-${name}-${randomBytes(4).toString('hex')}`, { requestId: 'seed' })));
      const id = asset.ref.id;
      if (!seed) return { id };
      return { id, snapshot: await world.commitTo(id, { rows: seed.rows, schema: seed.schema, expectedSnapshotId: null }) };
    },
    async aggregator(name, output, schema = outputSchema) {
      return app.withTenant(A, s => publishFunction(s, adminContext(A, WS), WS, { id: name, source: aggregateSource, outputs: [{ dataset: output, schema }] }));
    },
    async close() {
      await scanner.close();
      await backend.close();
      await runs.close();
    },
  };
  return world;
}
