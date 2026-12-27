import { resolveConfig } from './config.ts';
import type { Config, ConfigOptions } from './config.ts';
import { HttpClient } from './http.ts';
import type { ApiResponse, ClientOptions, HttpMethod, QueryParameters } from './http.ts';
import { CatalogsService } from './services/catalogs.ts';
import { CurrentUserService } from './services/current-user.ts';
import { SchemasService } from './services/schemas.ts';
import { TablesService } from './services/tables.ts';
import { VolumesService } from './services/volumes.ts';
import { AppsService, DashboardsService } from './services/apps.ts';
import { ConnectionsService, NotificationDestinationsService, PermissionsService, ServicePrincipalsService, TessAgentsService, TokensService } from './services/admin.ts';
import { FilesService } from './services/files.ts';
import { PipelinesService } from './services/pipelines.ts';
import { TrashService, WorkspaceService } from './services/workspace.ts';
import { AlertsService } from './services/alerts.ts';
import { JobsService } from './services/jobs.ts';
import { QueriesService } from './services/queries.ts';
import { QueryHistoryService } from './services/query-history.ts';
import { RunsService } from './services/runs.ts';
import { SqlService } from './services/sql.ts';
import { WarehousesService } from './services/warehouses.ts';
import { MetricViewsService } from './services/metric-views.ts';
import { ActionDefinitionsService, ActionInvocationsService, ActionProposalsService, AnalysesService, ApprovalsService, ObjectTypeGroupsService, ObjectTypesService, ObjectsService, OntologyFunctionsService, RuntimesService } from './services/ontology.ts';
import { AccessRequestDestinationsService, AuditService, CertificationService, DataClassificationService, DataClassifiersService, DataQualityService, FunctionsService, GovernedTagsService, GroupNestingService, PoliciesService, PreferencesService, QualityMonitorsService, SqlCommandsService, TagAutomationsService, TagsService, WorkspaceSettingsService } from './services/governance.ts';
import { CommentsService, PresenceService } from './services/collaboration.ts';
import { ActivityService, AssetsService, BackupsService, DatasetsService, EnginesService, FeedbackService, InstallationService, NotificationDeliveriesService, PrincipalsService, SearchService, WorkspaceFilesService } from './services/assets.ts';
import { NotebooksService, OrchestrationService, WorkspaceItemsService } from './services/workflows.ts';
import { ConnectorsService, ConversationsService, IngestionsService, MemoriesService, ModelProvidersService, ModelsService, RoutingPoliciesService, TessAssistantService, TessService } from './services/ai.ts';

export type WorkspaceClientOptions = ConfigOptions & ClientOptions;

/** Generic call to any route (equivalent to Databricks SDK `ApiClient.do`). */
export class ApiClient {
  readonly #http: HttpClient;
  constructor(http: HttpClient) {
    this.#http = http;
  }

  async do<T = unknown>(method: HttpMethod, path: string, options: { body?: unknown; query?: QueryParameters; etag?: string; idempotencyKey?: string } = {}): Promise<T> {
    return (await this.doRaw<T>(method, path, options)).data;
  }

  /** Equal to `do`, but also returns status, ETag and headers. */
  doRaw<T = unknown>(method: HttpMethod, path: string, options: { body?: unknown; query?: QueryParameters; etag?: string; idempotencyKey?: string } = {}): Promise<ApiResponse<T>> {
    return this.#http.request<T>({ method, path, ...options });
  }
}

/**
 * * SDK entry point, such as Databricks `WorkspaceClient`. *
 const
 * w = new WorkspaceClient({ profile: 'dev'
 * }); for await (const c of w.catalogs.list()) console.log(c.name);
 *
 * Value setting: argument > environment variable (DATACUBE_HOST, DATACUBE_TOKEN) > ~/.datacubecfg profile.
 */
export class WorkspaceClient {
  readonly config: Config;
  readonly apiClient: ApiClient;
  readonly currentUser: CurrentUserService;
  readonly catalogs: CatalogsService;
  readonly schemas: SchemasService;
  readonly tables: TablesService;
  readonly volumes: VolumesService;
  readonly jobs: JobsService;
  readonly runs: RunsService;
  readonly sql: SqlService;
  readonly queries: QueriesService;
  readonly queryHistory: QueryHistoryService;
  readonly warehouses: WarehousesService;
  readonly alerts: AlertsService;
  readonly workspace: WorkspaceService;
  readonly trash: TrashService;
  readonly files: FilesService;
  readonly pipelines: PipelinesService;
  readonly dashboards: DashboardsService;
  /** `dashboards` aliases, like Databricks. */
  readonly lakeview: DashboardsService;
  readonly apps: AppsService;
  readonly permissions: PermissionsService;
  readonly tokens: TokensService;
  readonly servicePrincipals: ServicePrincipalsService;
  readonly notificationDestinations: NotificationDestinationsService;
  readonly connections: ConnectionsService;
  readonly tessAgents: TessAgentsService;
  /** Reusable semantic Metric views (Datacube extension to A12). */
  readonly metricViews: MetricViewsService;
  /** Ontology: object types, groups, objects and analyses. */
  readonly objectTypes: ObjectTypesService;
  readonly objectTypeGroups: ObjectTypeGroupsService;
  readonly objects: ObjectsService;
  readonly analyses: AnalysesService;
  /** ontology functions and execution environments. */
  readonly ontologyFunctions: OntologyFunctionsService;
  readonly runtimes: RuntimesService;
  /** Actions: definitions, proposals, decisions and executions (approve and execute are only on screen). */
  readonly actionDefinitions: ActionDefinitionsService;
  readonly actionProposals: ActionProposalsService;
  readonly approvals: ApprovalsService;
  readonly actionInvocations: ActionInvocationsService;
  /** Data Quality: monitoring by schema and table monitors. */
  readonly dataQuality: DataQualityService;
  readonly qualityMonitors: QualityMonitorsService;
  /** Data Classification and custom classifiers. */
  readonly dataClassification: DataClassificationService;
  readonly dataClassifiers: DataClassifiersService;
  /** Governance: policies, governed tags, SQL functions, governance commands and tag automations. */
  readonly policies: PoliciesService;
  readonly governedTags: GovernedTagsService;
  readonly functions: FunctionsService;
  readonly sqlCommands: SqlCommandsService;
  readonly groupNesting: GroupNestingService;
  readonly tagAutomations: TagAutomationsService;
  /** Metadata of any object: tags, certification and destination of access requests. */
  readonly tags: TagsService;
  readonly certification: CertificationService;
  readonly accessRequestDestinations: AccessRequestDestinationsService;
  readonly audit: AuditService;
  readonly preferences: PreferencesService;
  readonly workspaceSettings: WorkspaceSettingsService;
  /** Collaboration in queries and notebooks. */
  readonly comments: CommentsService;
  readonly presence: PresenceService;
  /** Generic catalog, activity, search and installation. */
  readonly assets: AssetsService;
  readonly datasets: DatasetsService;
  readonly activity: ActivityService;
  readonly feedback: FeedbackService;
  readonly workspaceFiles: WorkspaceFilesService;
  readonly search: SearchService;
  readonly principals: PrincipalsService;
  readonly installation: InstallationService;
  readonly backups: BackupsService;
  readonly engines: EnginesService;
  readonly notificationDeliveries: NotificationDeliveriesService;
  /** Notebooks by id, Workspace operations by id and step pipelines. */
  readonly notebooks: NotebooksService;
  readonly workspaceItems: WorkspaceItemsService;
  readonly orchestration: OrchestrationService;
  /** IA: Model router, memories, Tess, conversations, assistant and file intake. */
  readonly modelProviders: ModelProvidersService;
  readonly models: ModelsService;
  readonly routingPolicies: RoutingPoliciesService;
  readonly memories: MemoriesService;
  readonly tess: TessService;
  readonly conversations: ConversationsService;
  readonly tessAssistant: TessAssistantService;
  readonly connectors: ConnectorsService;
  readonly ingestions: IngestionsService;

  constructor(options: WorkspaceClientOptions = {}) {
    this.config = resolveConfig(options);
    const http = new HttpClient(this.config, options);
    this.apiClient = new ApiClient(http);
    this.currentUser = new CurrentUserService(http);
    this.catalogs = new CatalogsService(http);
    this.schemas = new SchemasService(http);
    this.tables = new TablesService(http);
    this.volumes = new VolumesService(http);
    this.jobs = new JobsService(http);
    this.runs = new RunsService(http);
    this.sql = new SqlService(http);
    this.queries = new QueriesService(http);
    this.queryHistory = new QueryHistoryService(http);
    this.warehouses = new WarehousesService(http);
    this.alerts = new AlertsService(http);
    this.workspace = new WorkspaceService(http);
    this.trash = new TrashService(http);
    this.files = new FilesService(http);
    this.pipelines = new PipelinesService(http);
    this.dashboards = new DashboardsService(http);
    this.lakeview = this.dashboards;
    this.apps = new AppsService(http);
    this.permissions = new PermissionsService(http);
    this.tokens = new TokensService(http);
    this.servicePrincipals = new ServicePrincipalsService(http);
    this.notificationDestinations = new NotificationDestinationsService(http);
    this.connections = new ConnectionsService(http);
    this.tessAgents = new TessAgentsService(http);
    this.metricViews = new MetricViewsService(http);
    this.objectTypes = new ObjectTypesService(http);
    this.objectTypeGroups = new ObjectTypeGroupsService(http);
    this.objects = new ObjectsService(http);
    this.analyses = new AnalysesService(http);
    this.ontologyFunctions = new OntologyFunctionsService(http);
    this.runtimes = new RuntimesService(http);
    this.actionDefinitions = new ActionDefinitionsService(http);
    this.actionProposals = new ActionProposalsService(http);
    this.approvals = new ApprovalsService(http);
    this.actionInvocations = new ActionInvocationsService(http);
    this.dataQuality = new DataQualityService(http);
    this.qualityMonitors = new QualityMonitorsService(http);
    this.dataClassification = new DataClassificationService(http);
    this.dataClassifiers = new DataClassifiersService(http);
    this.policies = new PoliciesService(http);
    this.governedTags = new GovernedTagsService(http);
    this.functions = new FunctionsService(http);
    this.sqlCommands = new SqlCommandsService(http);
    this.groupNesting = new GroupNestingService(http);
    this.tagAutomations = new TagAutomationsService(http);
    this.tags = new TagsService(http);
    this.certification = new CertificationService(http);
    this.accessRequestDestinations = new AccessRequestDestinationsService(http);
    this.audit = new AuditService(http);
    this.preferences = new PreferencesService(http);
    this.workspaceSettings = new WorkspaceSettingsService(http);
    this.comments = new CommentsService(http);
    this.presence = new PresenceService(http);
    this.assets = new AssetsService(http);
    this.datasets = new DatasetsService(http);
    this.activity = new ActivityService(http);
    this.feedback = new FeedbackService(http);
    this.workspaceFiles = new WorkspaceFilesService(http);
    this.search = new SearchService(http);
    this.principals = new PrincipalsService(http);
    this.installation = new InstallationService(http);
    this.backups = new BackupsService(http);
    this.engines = new EnginesService(http);
    this.notificationDeliveries = new NotificationDeliveriesService(http);
    this.notebooks = new NotebooksService(http);
    this.workspaceItems = new WorkspaceItemsService(http);
    this.orchestration = new OrchestrationService(http);
    this.modelProviders = new ModelProvidersService(http);
    this.models = new ModelsService(http);
    this.routingPolicies = new RoutingPoliciesService(http);
    this.memories = new MemoriesService(http);
    this.tess = new TessService(http);
    this.conversations = new ConversationsService(http);
    this.tessAssistant = new TessAssistantService(http);
    this.connectors = new ConnectorsService(http);
    this.ingestions = new IngestionsService(http);
  }
}
