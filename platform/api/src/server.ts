// API process. Environment configuration; does not apply migrations (this is from the bootstrap/migrate command).
import { readFileSync } from 'node:fs';
import { sqlGatewayFromEnvironment } from './sql-gateway-config.ts';
import { createDatabase } from '@datacube/db';
import { createRunsService, createSnapshotCommitPublisher, runsConfigFromEnv } from '@datacube/runs';
import { createIngestionService, limitsFromEnv } from '@datacube/ingestion';
import { fileGate, gatePathFromEnvironment } from '@datacube/backup';
import { createSecrets, keyringFromEnv, platformVault, sealerOf } from '@datacube/secrets';
import { createPlatformConfig, createPlatformReader, installationTenant, platformModelResolver } from '@datacube/settings';
import { createMigrationsCheck, readSecret, browserAuthFromEnvironment } from '@datacube/installation';
import { commitPortsOf, createStorage, storageConfigFromEnv } from '@datacube/storage';
import type { Storage } from '@datacube/storage';
import { createTelemetry, installStepTelemetry, installStdioRedaction, instrumentApp, instrumentDatabase, registerSecretsFromEnvironment } from '@datacube/telemetry';
import { buildApp } from './app.ts';
import type { ApiContext } from './module.ts';
import { startTessExecutor } from './tess-executor.ts';
import { startTessListener } from './tess-listener.ts';
import { tessLiveFor } from './tess-live.ts';
import { modelRouterFromEnv } from './models-env.ts';
import { securityFromEnv } from './security-env.ts';
import { rebuildSearchOnce, searchIndexGeneration } from './search-rebuild.ts';

// First the secrets: everything that the process print from here on out goes through the writing (SEC-11).
registerSecretsFromEnvironment(process.env, path => readFileSync(path, 'utf8'));
installStdioRedaction();

let url: string | undefined;
try {
  url = readSecret(process.env, 'DATACUBE_DATABASE_URL');
} catch {
  url = undefined;
}
if (!url) {
  console.error('define DATACUBE_DATABASE_URL or DATACUBE_DATABASE_URL_FILE (datacube_app paper)');
  process.exit(64);
}
const port = Number(process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Invalid PORT');
  process.exit(64);
}

const telemetry = createTelemetry({
  serviceName: 'datacube-api',
  serviceVersion: process.env.DATACUBE_VERSION ?? '0.0.0',
  // Without OTEL_EXPORTER_OTLP_ENDPOINT traces do not leave the process; logs follow to container stdout.
  ...(process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? { otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT } : {}),
});

// DAT-178 T6: spans by call to the model and by Tess tool (only ids and numbers).
installStepTelemetry(telemetry);

let security;
let storage: Storage | undefined;
try {
  // Storage (DAT-33): Polaris and SeaweedFS. S3 keys per file (NOME_FILE) or environment; without DATACUBE_POLARIS_* it is turned off
  // and the snapshot commit responds 503. The Polaris credentials are read on demand of the volume that storage-init fills.
  const storageEnv: Record<string, string | undefined> = { ...process.env };
  for (const name of ['DATACUBE_STORAGE_ACCESS_KEY', 'DATACUBE_STORAGE_SECRET_KEY'] as const) storageEnv[name] = readSecret(process.env, name);
  const storageConfig = storageConfigFromEnv(storageEnv);
  storage = storageConfig ? createStorage(storageConfig) : undefined;
  // The two keys of DAT-30 (cursor and version of the policy) come either by file (NOME_FILE, secret of Compose) or by environment;
  // securityFromEnv reads only the environment, so the values solved enter a copy. Equal keys are refused there.
  const securityEnv: Record<string, string | undefined> = { ...process.env };
  for (const name of ['DATACUBE_CURSOR_KEY', 'DATACUBE_POLICY_KEY'] as const) securityEnv[name] = readSecret(process.env, name);
  security = securityFromEnv(securityEnv, storage) ?? undefined;
} catch (error) {
  console.error(`invalid security configuration: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exit(64);
}
if (!security) telemetry.logger.warn('DATACUBE_OIDC_* is missing. Protected routes return 503 until identity is configured');

// Local secret vault (DAT-34): without DATACUBE_SECRET_KEY it is closed and definition declaring secret is refused.
// Keys come by file (NOME_FILE, Compose secret) or by environment, such as DAT-30.
let secrets;
let mfaCipher;
try {
  const secretsEnv: Record<string, string | undefined> = { ...process.env };
  for (const name of ['DATACUBE_SECRET_KEY', 'DATACUBE_SECRET_KEY_PREVIOUS'] as const) secretsEnv[name] = readSecret(process.env, name);
  const keyring = keyringFromEnv(secretsEnv);
  secrets = createSecrets({ keyring });
  // DAT-272 (SET-06): The secret of the local MFA authenticator is encrypted with the same key as the installation.
  mfaCipher = sealerOf(keyring, { tenantId: 'installation', workspaceId: 'default', provider: 'local-mfa' });
} catch (error) {
  console.error(`Invalid secret safe configuration: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exit(64);
}
if (!secrets.isOpen) telemetry.logger.warn('DATACUBE_SECRET_KEY is missing. The vault is locked and definitions that require secrets are rejected');
// With configured storage and catalog, the run commit publishes actual snapshot (DAT-36): receipt, lineage and physical CAS in the commit transaction,
// and the definition declaring table output is now admitted. Without them the service gets the commit "without publication" (output table is refused).
const commitPorts = storage && security?.catalog ? commitPortsOf(storage, security.catalog) : undefined;
const runs = security
  ? createRunsService({ policy: security.policy, config: runsConfigFromEnv(process.env), secrets, ...(commitPorts ? { publisher: createSnapshotCommitPublisher(commitPorts.publication), outputs: commitPorts.outputs } : {}) })
  : undefined;

// File Ingestion (DAT-38): Upload goes to storage staging and the load is an execution (the same `runs` above with the publisher). Without storage, the upload answers 503.
let ingestionLimits;
try {
  ingestionLimits = limitsFromEnv(process.env);
} catch (error) {
  console.error(`invalid intake configuration: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exit(64);
}
const ingestion = security?.catalog && runs
  ? createIngestionService({ catalog: security.catalog, runs, policy: security.policy, limits: ingestionLimits, ...(storage ? { gateway: storage.gateway } : {}) })
  : undefined;

// Those who wait for a lock held by a large load give up before the gateway cut (35 s) and read the reason (DAT-359).
const rawDb = createDatabase({ connectionString: url, lock_timeout: 10_000 });
const db = instrumentDatabase(rawDb, telemetry);
const migrations = createMigrationsCheck({ connectionString: url });
// Model router (DAT-43): Workspace providers, key to the secret vault, only fixed mode and rules (Jev, OpenAI Decisions and automatics are turned off and without transport).
let models;
try {
  // Platform configuration (DAT-179 T7): Tess model and .env Read Decision API after registration after today's registration.
  const platformConfig = createPlatformConfig({ vault: platformVault(secrets) });
  models = security ? modelRouterFromEnv(process.env, { policy: security.policy, db, secrets, platformModel: platformModelResolver(createPlatformReader({ config: platformConfig }), platformConfig, fn => db.withTenant(installationTenant, fn)), log: (event, fields) => telemetry.logger.info(event, fields) }) : undefined;
} catch (error) {
  console.error(`invalid template router configuration: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exit(64);
}
// Restored installation (DAT-35): the gate (volume file) only opens when the exclusion ledger has been reapplied and the catalogue reconciled.
// DATACUBE_RESTORE_GATE_FILE or, without it, the default volume file if it exists (a later `up` does not open before the time). Normal installation has no gate.
const gatePath = gatePathFromEnvironment(process.env);
const gate = gatePath ? fileGate(gatePath) : undefined;
const browserAuth = security ? browserAuthFromEnvironment(process.env, db, security.identity, security.policy, mfaCipher) : undefined;
// Do not import credentials or allow setup/reset for closed rest.
let identityReady = false;
const initializeIdentity = async () => {
  if (identityReady || !browserAuth) return;
  if (gate && !(await gate.check()).open) throw new Error('restore closed');
  await migrations.check();
  await browserAuth.initialize(); identityReady = true;
};
if (gate) telemetry.logger.warn('The traffic gate for this restore is active. Requests remain blocked until the gate file permits access');
const sqlGateway = sqlGatewayFromEnvironment(process.env);
// /readyz: database responds And migrations applied (same files and checksums of this version of the code).
const apiContext: ApiContext = { db, security, runs, ingestion, models, gate, secrets, sqlGateway, mapRegionsDirectory: process.env.DATACUBE_MAP_REGIONS_DIR,
    onOntologyTiming: ({ stage, durationMs, requestId }) => telemetry.logger.info('ontology.version.timing', { stage, durationMs, requestId }),
    onLineageTiming: ({ phasesMs, queries, dbMs, sharedHits, topTables, topStatements, helpers, requestId }) => telemetry.logger.info('lineage.graph.timing', { ...phasesMs, durationMs: Object.values(phasesMs).reduce((a, b) => a + b, 0), queries: Object.values(queries).reduce((a, b) => a + b, 0), queriesByStep: queries, dbMsByStep: dbMs, sharedHits, topTables, topStatements, helpers, requestId }),
    browserAuth: browserAuth ? { ...browserAuth, register(instance) {
      instance.addHook('onRequest', async request => { if (request.url.startsWith('/auth/') || request.url.startsWith('/v1/')) await initializeIdentity(); });
      browserAuth.register(instance);
    } } : undefined,
    readiness: [{ name: 'database', check: () => rawDb.ping() }, migrations, { name: 'browser-identity', check: initializeIdentity }] };
const app = buildApp({ context: apiContext, onError: (error, requestId) => telemetry.logger.error('erro inesperado', { requestId, error }) });
instrumentApp(app, telemetry);
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port });
telemetry.logger.info('api iniciada', { port });
// Search index: After the installation update, rebuilds once per generation (what already existed of a type that was indexed appears in the
// search without manual step). In the background; restored installation with closed gate waits for the next climb.
if (security?.catalog) {
  const catalog = security.catalog;
  void (async () => {
    if (gate && !(await gate.check()).open) return;
    const rebuilt = await rebuildSearchOnce(db, installationTenant, catalog);
    if (rebuilt) telemetry.logger.info('search.rebuild', { generation: searchIndexGeneration, workspaces: rebuilt.workspaces.length });
  })().catch(error => telemetry.logger.error('search.rebuild falhou', { error }));
}
// DAT-173: Tess executable (hard call). DATACUBE_TESS_EXECUTOR=off off.
// DAT-174: LISTEN dedicated (outside the tenant pool). Wake up the executor and SSE connections; the timer of the executable becomes a reserve.
const tessListener = startTessListener({ connectionString: url, log: (event, fields) => telemetry.logger.info(event, fields) });
tessLiveFor(apiContext).listener = tessListener;
const tessExecutor = startTessExecutor(apiContext, { log: (event, fields) => telemetry.logger.info(event, fields) });

// Closing (DAT-170). `app.close()` waits for open connections (keep-alive of the gateway, long flows) and without a limit pass from the stop_grace_period of 30 s:
// Docker killed 137 and backup refused. The idle close now; the active have DATACUBE_API_DRAIN_MS (default 5 s) to finish and then cut.
let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(75), Math.max(1000, Number(process.env.DATACUBE_SHUTDOWN_MS ?? 20_000))).unref(); // limit: exit 75 = cut orders, outcome in doubt
    const shutdown = app.close();
    app.server.closeIdleConnections();
    setTimeout(() => app.server.closeAllConnections(), Math.max(0, Number(process.env.DATACUBE_API_DRAIN_MS ?? 5000))).unref();
    const began = Date.now();
    const step = (name: string): void => console.log(JSON.stringify({ at: new Date().toISOString(), type: 'shutdown', step: name, ms: Date.now() - began }));
    await shutdown; step('http');
    browserAuth?.close();
    await tessExecutor?.stop(); await tessListener?.stop(); step('tess-executor');
    // The final discharge of telemetry cannot hold the closure (exporter without response has gone beyond 20 s): it is no more than 3 s.
    await Promise.race([telemetry.shutdown().catch(() => {}), new Promise<void>(resolve => setTimeout(resolve, 3000).unref())]); step('telemetry');
    await Promise.all([db.close(), migrations.close()]); step('db');
    process.exit(0);
  });
}
