import type {FeaturesService} from '@datacube/ml';
import type { FastifyInstance } from 'fastify';
import type { Database } from '@datacube/db';
import type { RunsService } from '@datacube/runs';
import type { IngestionService } from '@datacube/ingestion';
import type { PipelinesService } from '@datacube/pipelines';
import type { JobsService, Schedulable } from '@datacube/jobs';
import type { AlertsService } from '@datacube/alerts';
import type { AutomateService } from '@datacube/automate';
import type { NotificationsService } from '@datacube/notifications';
import type { NotificationSource } from '@datacube/notifications';
import type { ModelRouter } from '@datacube/ai-router';
import type { TessService } from '@datacube/ai-tess';
import type { TrafficGate } from '@datacube/backup';
import type { BrowserAuth } from '@datacube/installation';
import type { SecretsService } from '@datacube/secrets';
import type { SecurityRuntime } from './auth.ts';
import type { OntologyContext } from '@datacube/ontology';

export interface ReadinessCheck {
  name: string;
  check(): Promise<void>;
}

export interface ApiContext {
  features?:FeaturesService;
  registeredModels?: import('@datacube/ml').RegisteredModelsService;
  /** DAT-248 (CAT-02): Catalog's secrets in schema; created in app.ts with the installation safe and connected to the Schema rename/delete. */
  catalogSecrets?: import('@datacube/catalog').CatalogSecretsService;
  skills?: import('@datacube/catalog').SkillsService;
  experiments?: import('@datacube/ml').ExperimentsService;
  /** Publication times: narrow door, connected to the facility's written logger. */
  /** Time of each step of GET /v1/lineage-graph in millisconds, with its database round trips and the slowest tables (no ids, names or parameters). */
  onLineageTiming?: (event: { phasesMs: Record<string, number>; queries: Record<string, number>; dbMs: Record<string, number>; sharedHits: number; topTables: string[]; topStatements: string[]; helpers: number; requestId: string }) => void;
  onOntologyTiming?: (event: { stage: Parameters<NonNullable<OntologyContext['onTiming']>>[0]; durationMs: number; requestId: string }) => void;
  /** Persistent storage of optional maps. Absent: unavailable management. */
  mapRegionsDirectory?: string;
  /** Public source checked from the HS2 gateway installed; missing keeps external connection disabled. */
  sqlGateway?: { origin: string };
  runListingSources?: import('@datacube/runs').RunListingSource[];
  readiness: ReadinessCheck[];
  /** Maximum time of each /readyz check. */
  readinessTimeoutMs?: number;
  db?: Database;
  /** Identity, policy and search (DAT-30). Absent: every protected route responds 503 (closed failure). */
  security?: SecurityRuntime;
  /** Execution (DAT-34). Absent: API mounts the default service from `security` (no secret vault: definition with secret is refused). */
  runs?: RunsService;
  /** File Ingestion (DAT-38). Absent: API mounts the default from `security` and `runs` (the load commit only publishes with the storage configured). */
  ingestion?: IngestionService;
  /** Orchestration DAT-40; uses the same runs and instance catalog. */
  pipelines?: PipelinesService;
  /** Jobs DAT-62: agenda and sequence by the same public execution record. */
  jobs?: JobsService;
  alerts?: AlertsService;
  /** DAT-132. Automate on objects; created by API module. */
  automate?: AutomateService;
  notifications?: NotificationsService;
  notificationSource?: NotificationSource;
  /** Model router (DAT-43). Absent: API mounts the default from `security` and `db` (without a secret vault: provider with key is refused and call to provider with closed key). */
  models?: ModelRouter;
  /** DAT-248 (WSP-01): Network to Git provider (released hosts and output gateway). Absent: environment read; null: Off Git folders (503). */
  gitNetwork?: import('./git/transport.ts').GitNetwork | null;
  /** DAT-279 (CMP-05): Postgres server of the projects of Datacube Database. Absent: read from environment (DATACUBE_LAKEBASE_ADMIN_URL); null: Datacube Database offline (503). */
  lakebase?: import('./lakebase/host.ts').LakebaseHost | null;
  /** Transport of restoration jobs in time of Datacube Database (volume shared with sidecar). undefined: reads from environment; null: off. */
  /** Synced tables: source reader (tests inject a fake engine; null shuts down) and limits. */
  syncedSource?: import('./lakebase/synced.ts').SyncedSource | null;
  syncedOptions?: { capacityBytes?: number; maxRows?: number; beforeFinish?: () => Promise<void> };
  /** Datacube Database CDF: Slot reader (tests inject the disposable server) and feed rhythm. */
  lakebaseCdf?: import('./lakebase/cdf.ts').LakebaseCdf | null;
  cdfFeedsOptions?: { batchMs?: number; pollMs?: number };
  lakebaseRestore?: import('./lakebase/restore-jobs.ts').LakebaseRestoreJobs | null;
  /** Secret vault: the password entered from a database connection is stored on it (DAT-55). Absent: only SecretRef. */
  secrets?: SecretsService;
  /** DAT-248 (slice 4): OAuth of managed connectors; tests inject simulated provider, source and local egress. */
  managedOauth?: Partial<import('../../ingestion/src/managed-oauth.ts').ManagedOAuthRuntimeOptions>;
  /** CAT-07: Open recipient OIDC federation; tests inject local egress and accept http emitter. */
  openSharingOidc?: import('./modules/open-sharing-oidc.ts').OpenSharingOidcOptions;
  /** CON-06: OpenSharing consumer (imported provider); tests inject loopback egress and accept http endpoint. */
  openSharingConsumer?: import('./modules/open-sharing-providers.ts').OpenSharingConsumerOptions;
  tess?: TessService;
  /** DAT-174: Live text (memory bar) and the dedicated LISTEN that wakes up executor and SSE connections. */
  tessLive?: { bus: import('@datacube/ai-tess').LiveBus; listener: import('./tess-listener.ts').TessListener | null };
  /** Traffic Gate (DAT-35): In a restored installation, all route (less /healthz) responds 503 with Problem until the gate opens. Absent: no gate. */
  gate?: TrafficGate;
  browserAuth?: BrowserAuth;
  /** Common record, filled in by the modules before the onReady scheduler. */
  schedulables?: Schedulable[];
}

/** Each API module records its routes here; the list is in modules.ts (one line per module). */
export interface ApiModule {
  name: string;
  register(app: FastifyInstance, context: ApiContext): void | Promise<void>;
}
