import { acceptForecast, ForecastResultRejected } from '../../../platform/ml/src/forecasts.ts';
import { createMediaRuntime, createAdmissionLock } from './media-extraction.ts';
import {createSemanticRuntime} from './semantic-search.ts';
import {createMigrationSqlRuntime} from './migration-sql.ts';
import {createAppsHost} from './apps-host.ts';
import {createHostedAppResources} from '../../../platform/apps/src/hosted-resources.ts';
import {installedAppRuntime} from './compact.ts';
import {identityRole,lakebaseAppRunnerFromEnv} from '../../../platform/api/src/lakebase/host.ts';
import {parseChannelEndpoint} from '../../../platform/apps/src/hosted-channel.ts';
import { createWritebackWorker } from './writeback-worker.ts';
// Dispatcher process. Environment configuration; no secret on the command line.
//   DATACUBE_DATABASE_URL application role (datacube_app): Tenant readings and writing, with RLS
//   DATACUBE_SYSTEM_DATABASE_URL system role (datacube_system): only discovers where there is
//   restricted Docker DATACUBE_DOCKER_PROXY proxy work: `unix:/caminho.sock` or `tcp:127.0.0.1:2375` (never Docker socket)
//   DATACUBE_SECRET_KEY key of the secret vault installation (optional: without it, attempt with closed failure)
//   DATACUBE_DISPATCHER_ACCOUNT service account that removes attempts (standard svc-dispatcher)
//   DATACUBE_POLARIS_* / DATACUBE_STORAGE_* (DAT-36) Iceberg storage: with it, run with input or output in table runs; without it, fails as
//                                 infrastructure. It also requires DATACUBE_POLICY_KEY, the same as the API: the policy is decided on the commit (catalogue) and the version of the policy
//                                 that comes out in the decision and track is calculated with this key. NO DATACUBE_CURSOR_KEY Requires: the cursors of the entry pages are born and
//                                 die within a reading in this process (own random key). Requires Python adapter (DATACUBE_PYDEPS with lock wheels;
//                                 optional DATACUBE_PYTHON; DATACUBE_ADAPTER_MEMORY_BYTES is the adapter memory limit, standard 3 GiB)
//   DATACUBE_PROJECTION Set to `off` to disable the dataset-to-object projection worker. Enabled by default when storage is available.
//                       The dispatcher has the Iceberg adapter, Polaris credentials and system role to find tenants with pending events.
//                       Running projections here keeps background work from competing with API requests for memory and connections.
//                       DATACUBE_PROJECT_POLL_MS sets the polling interval in milliseconds (default 5000).
//   DATACUBE_DUCKDB_LIBS folder with DuckDB wheel (adapters/engines/duckdb/install_libs.py); adapters/engines/duckdb/libs pattern. Without it, or if it does not match treeDigest
//                                 the adaptive engine is out of the box (python-sandbox follows) and the dispatcher warns.
//   DATACUBE_PYTHON_DATA_LIBS library folder of the python-3.12-data runtime (DAT-110, lock on adapters/runtimes/python-3.12-data); without it, or if it does not match with treeDigest, the python-data and duckdb-data engines stay out and the rest follows.
//   DATACUBE_INGEST_* (DAT-38) file intake limits (size, lines, line, sample, budget): the MESMAS API variables, see platform/ingestion/README.md
//   DATACUBE_WORKER_ID label of this instance (worker-<host> standard)
//   DATACUBE_COMPUTE_IDLE_SECONDS seconds an empty executable is turned on and idle after the last use of pool (standard 300; 0 shuts down
//   soon) DATACUBE_PROCESS_TICK_MS executable reconciliation interval (standard 500)
//   DATACUBE_MAX_PARALLEL / DATACUBE_POLL_MS simultaneous attempts in this host (standard 2) and scanning interval (standard 1000)
//   DATACUBE_SHUTDOWN_MS (DAT-151) closure limit after SIGTERM/SIGINT (standard 20000), below the 30-s stop_grace_period of Compose). Passed from the limit, the process
//                                 closes what you gave and exits: code 0 if no commit was ongoing; code 75 if commit was in progress, whose outcome is in doubt (backup refuses).
import { createPipelinesService } from '../../../platform/pipelines/src/index.ts';
import { createPipelineUpdates } from './pipeline-updates.ts';
import { fileGate, gatePathFromEnvironment } from '../../../platform/backup/src/index.ts';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../../../platform/db/src/index.ts';
import { createCatalogService,createCleanRoomOutputs,createSecretScopesService } from '../../../platform/catalog/src/index.ts';
import { createVolumeCleanupReconciler,createVolumesService } from '../../../platform/volumes/src/index.ts';
import { createOntologyService, createProjectionWorker } from '../../../platform/ontology/src/index.ts';
import type { ProjectionWorker } from '../../../platform/ontology/src/index.ts';
import { Refusal } from '../../../platform/contracts-ts/src/index.ts';
import { createQueryResultPublisher } from '../../../platform/queries/src/index.ts';
import { createQueriesService, expandFunctionCalls, expandSystemTables } from '../../../platform/queries/src/index.ts';
import { createNotebooksService, createNotebookPublisher, createNotebookResultSink, NotebookResultRejected, createFilePublisher, createFileResultSink, FileResultRejected } from '../../../platform/notebooks/src/index.ts';
import type { NotebooksService } from '../../../platform/notebooks/src/index.ts';
import { createFunctionPublisher, createFunctionResultSink, createFunctionParameters, FunctionResultRejected } from '../../../platform/functions/src/index.ts';
import { executionIdentity, resolveSqlPolicyFunction, noPublication } from '../../../platform/runs/src/index.ts';
import { workspacePrincipalEmail } from '../../../platform/identity/src/index.ts';
import { ResultRejected } from './files.ts';
import type { CatalogService } from '../../../platform/catalog/src/index.ts';
import { createIngestionService, createIngestionWorker, limitsFromEnv } from '../../../platform/ingestion/src/index.ts';
import { readSecret } from '../../../platform/installation/src/index.ts';
import { createEventScanner, createRunsService, createSnapshotCommitPublisher, createWorkScanner, runsConfigFromEnv } from '../../../platform/runs/src/index.ts';
import type { EventScanner } from '../../../platform/runs/src/index.ts';
import type { RunsServiceOptions } from '../../../platform/runs/src/index.ts';
import { createSecrets, keyringFromEnv,lakebaseVault,workspaceSecretVault } from '../../../platform/secrets/src/index.ts';
import { commitPortsOf, createStorage, createTableCleaner, storageConfigFromEnv } from '../../../platform/storage/src/index.ts';
import type { Storage } from '../../../platform/storage/src/index.ts';
import { createDispatcher } from './dispatcher.ts';
import type { DispatcherOptions } from './dispatcher.ts';
import { createDockerClient } from './docker-client.ts';
import { parseEndpoint } from './docker-proxy.ts';
import { workerIdFrom } from './docker-policy.ts';
import { createPageInputReader, createScanMaterializer, createTableMaterializer, createTableMemory } from './inputs.ts';
import { createCleanRoomInputReader } from './clean-room-inputs.ts';
import pg from '../../../platform/db/src/pg.ts';
import { createCleanRoomOutputPublisher } from './clean-room-outputs.ts';
import { createCleanRoomExpiry } from './clean-room-expiry.ts';
import type { CleanRoomExpiry } from './clean-room-expiry.ts';
import { pythonParquetRows, pythonScan, pythonScanStream, pythonStage } from './python-adapter.ts';
import type { AdapterOptions } from './python-adapter.ts';
import { installedProfilesOffThread } from './profiles-offthread.ts';
import { createPythonSnapshotReader } from './snapshot-reader.ts';
import { dockerSandbox } from './sandbox.ts';
import { createOutputPreparer } from './staging.ts';
import { hl7VolumeReader } from './hl7-volume.ts';
import { customLibraryReader } from './custom-libraries.ts';
import { createDatabaseSandboxPreparation } from './database.ts';
import { destinationsFromEnv } from '../../../platform/ingestion/src/database-egress.ts';
import { managedEgressFromEnv } from '../../../platform/ingestion/src/managed-egress.ts';
import { acquireComputeHost,createComputeProcessScanner } from '../../../platform/runs/src/compute-host.ts';
import { createComputeProcesses } from './compute-processes.ts';

const need = (name: string): string => {
  const value = readSecret(process.env, name);
  if (!value) {
    console.error(`defina ${name}`);
    process.exit(64);
  }
  return value;
};

const stop = new AbortController();
// Closure (DAT-151). The backup of CLI to the dispatcher with `docker compose stop` and only accepts clean output. No limit, any wait that ignores the signal
// (slow query, slow Docker, attached connection) led to SIGKILL (137) from the end of stop_grace_period. Now: the signal aborts all ties and begins a limit;
// on the limit the process leaves with 0 if no commit was in progress and with 75 (outcome in doubt) if there was. Waiting for a commit in progress remains right up to the limit.
const shutdownMs = Math.max(1000, Number(process.env.DATACUBE_SHUTDOWN_MS ?? 20_000));
let shutdownStarted = 0;
let started = false;
let committingProbe = (): number => 0;
const leave = (code: number, detail: string): never => {
  console.log(JSON.stringify({ at: new Date().toISOString(), type: 'shutdown', detail, code, ms: shutdownStarted ? Date.now() - shutdownStarted : 0 }));
  process.exit(code);
};
const beginShutdown = (): void => {
  if (shutdownStarted) return;
  shutdownStarted = Date.now();
  stop.abort();
  // Still in the match (conferring profiles, recovering): nothing in flight and no commit possible; leaves on time.
  if (!started) leave(0, 'encerrado durante a partida');
  setTimeout(() => {
    const doubtful = committingProbe();
    if (doubtful > 0) leave(75, `prazo estourado com ${doubtful} commit(s) em curso: desfecho em dúvida`);
    leave(0, 'prazo estourado; o que estava em voo vira lost e o lease vencido passa para outro worker');
  }, shutdownMs);
};
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, beginShutdown);
console.log(JSON.stringify({ at: new Date().toISOString(), type: 'starting' }));
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const profilesStarted = Date.now();
const profiles = await installedProfilesOffThread(repoRoot);
// DAT-171: ready line of the profile conference (seconds with runtime-init seal; minutes without it).
console.log(JSON.stringify({ at: new Date().toISOString(), type: 'profiles-ready', ms: Date.now() - profilesStarted, engines: profiles.map(profile => profile.engineId) }));
const db = createDatabase({ connectionString: need('DATACUBE_DATABASE_URL') });
const scanner = createWorkScanner({ connectionString: need('DATACUBE_SYSTEM_DATABASE_URL') });
const proxy = createDockerClient(parseEndpoint(need('DATACUBE_DOCKER_PROXY')));
const keyring = keyringFromEnv({ ...process.env, DATACUBE_SECRET_KEY: readSecret(process.env, 'DATACUBE_SECRET_KEY') });
const secrets = createSecrets({ keyring });
if (!secrets.isOpen) console.warn('Absent DATACUBE_SECRET_KEY: attempts to declare secret fail closed');
const workerId = workerIdFrom(process.env.DATACUBE_WORKER_ID ?? `worker-${process.env.DATACUBE_COMPUTE_HOST_ID??'local-docker'}`);
const actor = { subjectId: process.env.DATACUBE_DISPATCHER_ACCOUNT ?? 'svc-dispatcher', workerId };
const gatePath = gatePathFromEnvironment(process.env);
const gate = gatePath ? fileGate(gatePath) : undefined;

// Iceberg Storage (DAT-36). With it the commit of run publishes snapshot (recipo, lineage and physical CAS in transaction) and the dispatcher reads the
// entries and prepares the outputs. The policy is decided on COMMIT (catalogue), so the policy key is that of API; without storage the key below only satisfies the builder.
const storageEnv: Record<string, string | undefined> = { ...process.env };
for (const name of ['DATACUBE_STORAGE_ACCESS_KEY', 'DATACUBE_STORAGE_SECRET_KEY'] as const) storageEnv[name] = readSecret(process.env, name);
const storageConfig = storageConfigFromEnv(storageEnv);
let policyKey: Uint8Array = randomBytes(32);
let runsExtra: Pick<RunsServiceOptions, 'publisher' | 'outputs'> = {};
let projection: ProjectionWorker | null = null;
let events: EventScanner | null = null;
let tables: Pick<DispatcherOptions, 'inputs' | 'outputs' | 'cleanRoomInputs' | 'cleanRoomOutputs'> = {};
let catalog: CatalogService | undefined;
let cleanRoomExpiry: CleanRoomExpiry | undefined;
let expiryPool: pg.Pool | undefined;
let storage: Storage | undefined;
let python: AdapterOptions = {};
let writebackEvents: EventScanner | undefined;
let writeback: ReturnType<typeof createWritebackWorker> | undefined;
if (storageConfig) {
  const policyText = readSecret(process.env, 'DATACUBE_POLICY_KEY');
  policyKey = policyText ? Buffer.from(policyText, 'base64') : Buffer.alloc(0);
  if (policyKey.length < 32) {
    console.error('set DATACUBE_POLICY_KEY (base64 of at least 32 bytes, the same as API) to use storage');
    process.exit(64);
  }
  // The cursor of an input page is signed and checked within the same reading in this process: the key does not need to be that of the API.
  const cursorKey = randomBytes(32);
  storage = createStorage(storageConfig);
  catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey }, publisher: storage.publisher, sqlFunctions: resolveSqlPolicyFunction });
  const ports = commitPortsOf(storage, catalog);
  const memory = Number(process.env.DATACUBE_ADAPTER_MEMORY_BYTES);
  python = { ...(process.env.DATACUBE_PYTHON ? { python: process.env.DATACUBE_PYTHON } : {}), ...(Number.isInteger(memory) && memory > 0 ? { memoryBytes: memory } : {}) };
  // The result of an SQL query (duckdb engine commit annex) is recorded by the catalog in the commit transaction; the other runs are going to the snapshot publisher.
  runsExtra = { publisher: createQueryResultPublisher(createSnapshotCommitPublisher(ports.publication), { catalog, policy: { versionKey: policyKey } }), outputs: ports.outputs };
  if (process.env.DATACUBE_PROJECTION !== 'off') {
    // Dataset projection -> objects: the production reader is the `scan` of the Iceberg adapter; the worker finds the tenants with event by the role of system.
    const ontology = createOntologyService({ cursorKey, policy: { versionKey: policyKey }, catalog, reader: createPythonSnapshotReader(python) });
    events = createEventScanner({ connectionString: need('DATACUBE_SYSTEM_DATABASE_URL') }, { eventTypes: ['dataset.snapshot_committed','ontology.type_sources_changed','ontology.type_definition_changed','ontology.type_sync_requested','ontology.writeback_pending'] });
    const scannerOfEvents = events;
    projection = createProjectionWorker({
      ...(gate ? { gate } : {}),
      db, ontology, tenants: () => scannerOfEvents.tenants(), subject: actor.subjectId, intervalMs: Number(process.env.DATACUBE_PROJECT_POLL_MS ?? 5000),
      log: event => console.log(JSON.stringify({ at: new Date().toISOString(), source: 'projection', ...event })),
    });
  }
  writebackEvents = createEventScanner({ connectionString: need('DATACUBE_SYSTEM_DATABASE_URL') }, { eventTypes: ['ontology.writeback_pending'] });
  const wbEvents = writebackEvents;
  writeback = createWritebackWorker({ db, catalog, stage: pythonStage(python), tenants: () => wbEvents.tenants(), workerId, ...(gate ? {gate} : {}), log: event => console.log(JSON.stringify({source:'writeback',...event})) });
  const cleanRoomPurger = createCleanRoomOutputs({ catalog, cleaner: createTableCleaner({ polaris: storage.polaris, s3: storage.s3 }) });
  expiryPool = new pg.Pool({ connectionString: need('DATACUBE_SYSTEM_DATABASE_URL'), max: 1 });
  const duePool = expiryPool;
  cleanRoomExpiry = createCleanRoomExpiry({ db, tenants: async at => (await duePool.query<{ tenant_id: string }>('SELECT tenant_id FROM dados.clean_room_tenants_due($1::timestamptz)', [at])).rows.map(r => r.tenant_id), outputs: cleanRoomPurger, subject: actor.subjectId, onError: () => console.warn('clean_room_expiry_failed') });
  const tableMemory = createTableMemory();
  const materializeTable = createTableMaterializer({ catalog, gateway: storage.gateway, scan: pythonScanStream(python) });
  tables = {
    cleanRoomOutputs: createCleanRoomOutputPublisher({ db, catalog, gateway: storage.gateway, stage: pythonStage(python), rows: pythonParquetRows(python), purger: cleanRoomPurger, subject: actor.subjectId }),
    outputs: createOutputPreparer({ gateway: storage.gateway, stage: pythonStage(python) }),
    inputs: createPageInputReader({
      db, reader: storage.bind(catalog, cursorKey).reader, subject: actor.subjectId,
      materialize: createScanMaterializer({ catalog, gateway: storage.gateway, scan: pythonScan(python) }),
      materializeTable, memory: tableMemory,
    }),
    cleanRoomInputs: createCleanRoomInputReader({
      db, reader: storage.bind(catalog, cursorKey).reader, subject: actor.subjectId, catalog,
      materialize: createScanMaterializer({ catalog, gateway: storage.gateway, scan: pythonScan(python) }),
      materializeTable, memory: tableMemory,
    }),
  };
} else {
  console.warn('Missing DATACUBE_POLARIS_*: runs with input or output table fail as infrastructure');
}
// The notebooks sink also exists without storage (Python without datasets). Commit and read use the same owner.
const notebookPolicyText = readSecret(process.env, 'DATACUBE_POLICY_KEY');
if (!storageConfig && notebookPolicyText) policyKey = Buffer.from(notebookPolicyText, 'base64');
const notebookCatalog = catalog ?? createCatalogService({ cursorKey: randomBytes(32), policy: { versionKey: policyKey }, sqlFunctions: resolveSqlPolicyFunction });
let notebooks: NotebooksService;
const functionOntology = createOntologyService({cursorKey:randomBytes(32), policy:{versionKey:policyKey}, catalog:notebookCatalog, reader:createPythonSnapshotReader(python)});
const runs = createRunsService({ policy: { versionKey: policyKey }, config: runsConfigFromEnv(process.env), ...runsExtra, publisher: createFunctionPublisher(createFilePublisher(createNotebookPublisher(runsExtra.publisher ?? noPublication, () => notebooks)), { versionKey: policyKey }, functionOntology) });
notebooks = createNotebooksService({ catalog: notebookCatalog, queries: createQueriesService({ runs, catalog: notebookCatalog, policy: { versionKey: policyKey } }), runs, policy: { versionKey: policyKey }, cursorKey: randomBytes(32) });
const notebookSink = createNotebookResultSink({ db, subject: actor.subjectId, runs, service: notebooks });
// .py file run and Python script task (DAT-248): the output of the script is saved by try and only goes with commit.
const fileSink = createFileResultSink({ db, subject: actor.subjectId, runs });
// Functions on ontology (DAT-120): the result (envelope with value and logs) is saved by trying and only goes with the commit, which confers digest and politics.
const functionSink = createFunctionResultSink({ db, subject: actor.subjectId, runs });
const pipelines = catalog ? createPipelinesService({ catalog, runs, policy: { versionKey: policyKey } }) : undefined;
const pipelineUpdates = pipelines ? createPipelineUpdates({
  db, system: { connectionString: need('DATACUBE_SYSTEM_DATABASE_URL') }, pipelines,
  ...(gate ? { gate } : {}),
  onError: code => console.warn(JSON.stringify({ at: new Date().toISOString(), type: 'error', detail: code })),
}) : undefined;
// File Ingestion (DAT-38): Dispatcher delivers to sandbox the upload file (staging read with hash checked; Parquet standardized by adapter, outside the sandbox)
// and saves the validation report before commit. It requires storage, like tables.
let ingestion: Pick<DispatcherOptions, 'files' | 'results'> = {};
let ingestionEvents: EventScanner | undefined;
let ingestionUpdates: ReturnType<typeof createIngestionWorker> | undefined;
let ingestionService: ReturnType<typeof createIngestionService> | undefined;
if (catalog && storage) {
  const service = createIngestionService({ catalog, runs, gateway: storage.gateway, policy: { versionKey: policyKey }, limits: limitsFromEnv(process.env) });
  ingestionService = service;
  const hooks = service.hooks({ db, subject: actor.subjectId, parquetRows: pythonParquetRows(python), readHl7Volume:hl7VolumeReader(catalog,{versionKey:policyKey},storage.s3), readCustomLibrary:customLibraryReader(catalog,{versionKey:policyKey},storage.s3) });
  ingestionEvents = createEventScanner({ connectionString: need('DATACUBE_SYSTEM_DATABASE_URL') }, { eventTypes: ['run.succeeded', 'run.failed', 'run.canceled', 'run.expired'] });
  const scannerOfIngestions = ingestionEvents;
  ingestionUpdates = createIngestionWorker({ db, ingestion: service, tenants: () => scannerOfIngestions.tenants(), subject: actor.subjectId,
    ...(gate ? { gate } : {}), onError: code => console.warn(JSON.stringify({ source: 'ingestion', code })),
  });
  ingestion = { files: { read: (scope, spec) => hooks.readFiles(scope, spec) }, results: { accept: async (scope, spec, value) => {
    await hooks.acceptResult(scope, spec, value);
    await db.withTenant(scope.tenantId, session => pipelines!.declarative.observeResult(session, scope.workspaceId, scope.runId, scope.attemptId, value), { subject: actor.subjectId });
  } } };
}
const admit = createAdmissionLock();
const appsRuntime=installedAppRuntime(repoRoot);
const appsEndpoint=parseChannelEndpoint(process.env.DATACUBE_APPS_CHANNEL_LISTEN);
if(appsRuntime&&!appsEndpoint)throw new Error('internal channel of missing Apps server');
const managedVolumes=storage&&catalog?createVolumesService({catalog,policy:{versionKey:policyKey},s3:storage.s3}):undefined;
const volumeCleanup=managedVolumes?createVolumeCleanupReconciler({db,owner:managedVolumes,systemUrl:need('DATACUBE_SYSTEM_DATABASE_URL'),
 ...(gate?{gate}:{}),onError:()=>console.warn('volume_cleanup_reconcile_failed')}):undefined;
// Apps database feature (DAT-279): The Datacube Database Postgres server only when the operator connects it. Dispatcher only receives the address (DATACUBE_LAKEBASE_APP_HOST) and reads from the vault the password of the role for each App; never the administrative credentials.
const lakebaseRunner=lakebaseAppRunnerFromEnv(process.env);
const apps=appsRuntime&&appsEndpoint?createAppsHost({db,systemUrl:need('DATACUBE_SYSTEM_DATABASE_URL'),worker:workerId,
 client:proxy,...appsRuntime,endpoint:appsEndpoint,policyKey,...(gate?{gate}:{}),
 ...(managedVolumes&&catalog?{resources:createHostedAppResources({db,systemUrl:need('DATACUBE_SYSTEM_DATABASE_URL'),runs,queries:createQueriesService({runs,catalog,policy:{versionKey:policyKey}}),catalog,
  volumeAccess:managedVolumes,volumeWriteOwner:managedVolumes,
  ...(secrets.isOpen?{secretAccess:{scopes:createSecretScopesService({policy:{versionKey:policyKey}}),vault:workspaceSecretVault(secrets)}}:{}),...(gate?{gate}:{}),
  ...(lakebaseRunner&&secrets.isOpen?{lakebase:{runner:lakebaseRunner,vault:lakebaseVault(secrets),policy:{versionKey:policyKey},identityRole}}:{})})}:{})}):undefined;
const migration = createMigrationSqlRuntime({db,systemUrl:need('DATACUBE_SYSTEM_DATABASE_URL'),worker:workerId,client:proxy,profiles,
 reserve:(id,bytes)=>admit(()=>processes.reserveExternal('migration-'+id,bytes)),release:id=>processes.releaseExternal('migration-'+id),...(gate?{gate}:{})});
const media = storage&&catalog ? createMediaRuntime({db,catalog,storage,reader:createPythonSnapshotReader(python),policyKey,systemUrl:need('DATACUBE_SYSTEM_DATABASE_URL'),subject:actor.subjectId,worker:workerId,client:proxy,profiles,...(ingestionService?{ingestion:ingestionService}:{}),reserve:(id,bytes)=>admit(()=>processes.reserveExternal(id,bytes)),release:id=>processes.releaseExternal(id),...(gate?{gate}:{})}) : undefined;
const semantic=storage&&catalog?createSemanticRuntime({db,catalog,storage,reader:createPythonSnapshotReader(python),policyKey,systemUrl:need('DATACUBE_SYSTEM_DATABASE_URL'),subject:actor.subjectId,worker:workerId,client:proxy,profiles,reserve:(id,bytes)=>admit(()=>processes.reserveExternal(id,bytes)),release:id=>processes.releaseExternal(id),...(gate?{gate}:{})}):undefined;
const processScanner=createComputeProcessScanner(need('DATACUBE_SYSTEM_DATABASE_URL'));
const processes=createComputeProcesses({db,scanner:processScanner,client:proxy,profiles,worker:workerId,subject:actor.subjectId,
 maxMemoryBytes:Number(process.env.DATACUBE_WORKER_MEMORY_BYTES??536870912),maxProcesses:Number(process.env.DATACUBE_MAX_PARALLEL??2),idleMs:Math.max(0,Number(process.env.DATACUBE_COMPUTE_IDLE_SECONDS??300))*1000,...(gate?{gate}:{}),
 onError:code=>console.warn(JSON.stringify({source:'compute-processes',code}))});
const host=await acquireComputeHost(need('DATACUBE_DATABASE_URL'),process.env.DATACUBE_COMPUTE_HOST_ID??'local-docker',()=>{processes.invalidate();beginShutdown();void processes.close();});
const dispatcher = createDispatcher({
  ...(gate ? { gate } : {}),
  db, runs, scanner, secrets, sandbox: dockerSandbox(proxy,processes.take), profiles, ...tables, ...ingestion,
  results: { async accept(scope, spec, value) {
    await ingestion.results?.accept(scope, spec, value);
    try { await db.withTenant(scope.tenantId,session=>acceptForecast(session,scope,spec,value),{subject:actor.subjectId}); }
    catch (error) { if (error instanceof ForecastResultRejected) throw new ResultRejected(); throw error; }
    try { await notebookSink.accept(scope, spec, value); }
    catch (error) { if (error instanceof NotebookResultRejected) throw new ResultRejected(); throw error; }
    try { await fileSink.accept(scope, spec, value); }
    catch (error) { if (error instanceof FileResultRejected) throw new ResultRejected(); throw error; }
    try { await functionSink.accept(scope, spec, value); }
    catch (error) { if (error instanceof FunctionResultRejected) throw new ResultRejected(); throw error; }
  } },
  functionParameters: createFunctionParameters({db, subject:actor.subjectId, ontology:functionOntology, policy:{versionKey:policyKey}}),
  actor,
  // Resolve catalog functions at execution time using the current function version and the caller’s identity and groups, including nested groups.
  transformSource: (scope, spec, source) => db.withTenant(scope.tenantId, async session => {
    const identity = await executionIdentity(session, spec.principal, { refreshPrincipal: true });
    if (identity === null) throw new Refusal(403, 'forbidden');
    const groups = await notebookCatalog.nestedGroups(session, identity.principal.workspaceId, identity.principal.groups);
    // UDF Python (DAT-110): Only in the SQL engine of a catalog runtime (duckdb-data, DuckDB with numpy and pandas) and only those recorded in that same runtime.
    const environment = profiles.find(profile => profile.digest === spec.runtimeDigest && profile.dialect === 'duckdb')?.environment;
    const expanded = await expandFunctionCalls(source, name => notebookCatalog.functionForCall(session, identity, name, { requestId: 'fn-' + scope.attemptId }), { subject: (await workspacePrincipalEmail(session, identity.principal.workspaceId, identity.principal.subjectId)) ?? identity.principal.subjectId, groups }, environment ? { pythonUdfs: true, pythonRuntime: environment } : {});
    // system.ai.gateway_usage (DAT-248 CON-12): use of the AI Gateway of the workspace of those who run, only for administrator.
    return { ...expanded, sql: await expandSystemTables(expanded.sql, session, identity, { versionKey: policyKey }, 'fn-' + scope.attemptId) };
  }, { subject: actor.subjectId }),
  readyPools:processes.readyPools,
  reserveClaim:processes.reserveClaim,releaseClaim:processes.releaseClaim,
  ...(process.env.DATACUBE_DATABASE_CONNECTORS === 'on' ? {
    prepareSandbox: createDatabaseSandboxPreparation({
      db, policy: { versionKey: policyKey },
      capabilityKey: (() => {
        const key = Buffer.from(need('DATACUBE_DATABASE_EGRESS_KEY'), 'base64');
        if (key.length < 32) throw new Error('invalid bank output key');
        return key;
      })(),
      destinations: destinationsFromEnv(process.env), subject: actor.subjectId, customEnabled:process.env.DATACUBE_CUSTOM_CONNECTORS==='on', testLoopback: managedEgressFromEnv(process.env).testLoopback, secrets,
    }),
  } : {}),
  maxParallel: Number(process.env.DATACUBE_MAX_PARALLEL ?? 2),
  ...(process.env.DATACUBE_WORKER_MEMORY_BYTES?{maxMemoryBytes:Number(process.env.DATACUBE_WORKER_MEMORY_BYTES)}:{}),
  log: event => console.log(JSON.stringify({ at: new Date().toISOString(), ...event })),
});

// The offer of pools, durable clay and reserve must conclude before admitting media.
const dispatchTick=dispatcher.tick.bind(dispatcher);
dispatcher.tick=()=>admit(dispatchTick);
await proxy.ping();
// Containers that this instance left behind in a fall: removed before starting (their lease has already won or will win).
await processes.recover();
// Recover both closed runtimes before any host loop admits new work.
await media?.recover(stop.signal);
await semantic?.recover(stop.signal);
await migration?.recover(stop.signal);
await apps?.recover();
async function manageProcesses(){while(!stop.signal.aborted){try{await processes.tick();}catch{console.warn('compute_process_reconcile_failed');}await delay(Math.max(100,Number(process.env.DATACUBE_PROCESS_TICK_MS??500)),undefined,{signal:stop.signal}).catch(()=>{});}}
committingProbe = () => dispatcher.committing();
started = true;
const background=[
 () => apps?.run(stop.signal) ?? Promise.resolve(),
 () => volumeCleanup?.run(stop.signal) ?? Promise.resolve(),
 () => migration?.run(stop.signal) ?? Promise.resolve(),
 () => semantic ? semantic.run(stop.signal) : Promise.resolve(),
 () => media ? media.run(stop.signal) : Promise.resolve(),
 () => writeback ? writeback.run(stop.signal) : Promise.resolve(),
 () => cleanRoomExpiry ? cleanRoomExpiry.run(stop.signal, Number(process.env.DATACUBE_CLEAN_ROOM_EXPIRY_MS ?? 60000)) : Promise.resolve(),
 () => manageProcesses(),
 () => dispatcher.run(stop.signal,Number(process.env.DATACUBE_POLL_MS??1000),Math.floor(shutdownMs*0.4)),
 () => projection ? projection.run(stop.signal) : Promise.resolve(),
 () => pipelineUpdates ? pipelineUpdates.run(stop.signal) : Promise.resolve(),
 () => ingestionUpdates ? ingestionUpdates.run(stop.signal) : Promise.resolve(),
];
await Promise.allSettled(background.map(run=>Promise.resolve().then(run).catch(error=>{
 if(!stop.signal.aborted)console.warn('background_worker_failed');
 beginShutdown();throw error;
})));
// Closing: Executors first (use database), then the rest in parallel, all under the limit of the closure. Failed to close one item does not prevent the others.
await Promise.allSettled([processes.close()]);
await Promise.allSettled([apps?.close()]);
await Promise.allSettled([processScanner.close(), host.close(), pipelineUpdates?.close(), scanner.close(), events?.close(), ingestionEvents?.close(), writebackEvents?.close(), media?.close(), semantic?.close(), migration?.close(), volumeCleanup?.close(), expiryPool?.end()]);
await Promise.allSettled([db.close()]);
// It explicitly exits: a forgotten socket or timer cannot keep the process alive until SIGKILL.
leave(committingProbe() > 0 ? 75 : 0, 'encerrado');
