// GERADO por sdk/scripts/generate.mjs a partir de contracts/v1/datacube.schema.json. Não edite à mão.
// Regenerar: npm run generate (em sdk/). `npm run check` falha se este arquivo estiver desatualizado.

/** dono: fundacao, conceito: workspace-asset */
export interface ResourceRef {
  tenantId: string;
  workspaceId: string;
  kind: string;
  id: string;
  version: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface SecretRef {
  provider: string;
  id: string;
  revision: string;
}

/** dono: dados, conceito: dataset */
export interface SnapshotRef {
  resource: ResourceRef;
  snapshotId: string;
  digest: string;
}

/** dono: fundacao, conceito: identity */
export interface Principal {
  tenantId: string;
  workspaceId: string;
  subjectId: string;
  subjectKind: "human" | "service";
  delegatedSubjectId?: string;
  groups: string[];
  purpose: string;
  sessionExpiresAt: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface Correlation {
  requestId: string;
  traceId: string;
  runId?: string;
  attemptId?: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface Retention {
  class: "operational" | "snapshot" | "result" | "document" | "embedding" | "trace" | "log" | "audit" | "backup";
  retainUntil: string;
  legalHold: boolean;
  deletionLedgerRequired: true;
}

/** dono: fundacao, conceito: workspace-asset */
export interface Budget {
  cpuMillis: number;
  memoryBytes: number;
  timeoutSeconds: number;
  inputBytes: number;
  outputBytes: number;
  egressHosts: string[];
  maxCalls: number;
}

/** dono: fundacao, conceito: workspace-asset */
export type TypedValue = {
  type: "string";
  value: string;
} | {
  type: "decimal";
  value: string;
} | {
  type: "double";
  value: string;
} | {
  type: "integer";
  value: string;
} | {
  type: "boolean";
  value: boolean;
} | {
  type: "timestamp";
  value: string;
  timezone: string;
} | {
  type: "date";
  value: string;
} | {
  type: "binary";
  encoding: "base64";
  value: string;
} | {
  type: "geometry";
  encoding: "wkt";
  crs: string;
  value: string;
} | {
  type: "struct";
  value: {
    [key: string]: TypedValue;
  };
} | {
  type: "array";
  value: TypedValue[];
} | {
  type: "media";
  value: {
    volume: ResourceRef;
    path: string;
    revision: number;
    digest: string;
  };
} | {
  type: "attachment";
  value: {
    volume: ResourceRef;
    path: string;
    revision: number;
    digest: string;
  };
} | {
  type: "null";
  value: null;
};

/** dono: fundacao, conceito: workspace-asset */
export interface ParameterValues {
  [key: string]: TypedValue;
}

/** dono: fundacao, conceito: workspace-asset */
export type LogicalColumn = {
  name: string;
  type: "string" | "integer" | "decimal" | "double" | "boolean" | "date" | "timestamp" | "binary" | "geometry";
  nullable: boolean;
  precision?: number;
  scale?: number;
  timezone?: string;
  crs?: string;
} & unknown & unknown & unknown;

/** dono: ontologia, conceito: ontology-object */
export type OntologyElementType = {
  type: "string" | "integer" | "decimal" | "double" | "boolean" | "date" | "timestamp" | "binary" | "geometry";
  precision?: number;
  scale?: number;
  timezone?: string;
  crs?: string;
} | {
  type: "struct";
  fields: {
    name: string;
    type: OntologyElementType;
    nullable: boolean;
  }[];
};

/** dono: ontologia, conceito: ontology-object */
export type OntologyColumn = LogicalColumn | {
  name: string;
  type: "struct";
  nullable: boolean;
  fields: {
    name: string;
    type: OntologyElementType;
    nullable: boolean;
  }[];
} | {
  name: string;
  type: "array";
  nullable: boolean;
  elementType: OntologyElementType;
} | {
  name: string;
  type: "media" | "attachment";
  nullable: boolean;
  allowedVolumeIds: ResourceRef[];
};

/** dono: ontologia, conceito: ontology-object */
export interface ValueTypeConstraint {
  minimum?: string;
  maximum?: string;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  allowedValues?: TypedValue[];
}

/** dono: ontologia, conceito: ontology-property-definition */
export interface ValueType {
  ref: ResourceRef;
  id: string;
  name: string;
  description?: string;
  column: OntologyColumn;
  constraints: ValueTypeConstraint;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: ontologia, conceito: ontology-property-definition */
export interface SharedProperty {
  ref: ResourceRef;
  id: string;
  column: OntologyColumn;
  constraints: ValueTypeConstraint;
  valueType?: ResourceRef | null;
  displayName: string;
  description?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: ontologia, conceito: ontology-property-definition */
export interface ValueTypePage {
  items: ValueType[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-property-definition */
export interface SharedPropertyPage {
  items: SharedProperty[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: workspace-asset */
export interface LogicalSchema {
  columns: LogicalColumn[];
  schemaVersion: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface PageInfo {
  nextCursor: string | null;
  filterDigest: string;
  order: string;
  expiresAt: string;
  limit: number;
  partial: boolean;
}

/** dono: fundacao, conceito: workspace-asset */
export interface Problem {
  type: string;
  title: string;
  status: 400 | 401 | 403 | 404 | 409 | 412 | 422 | 429 | 500 | 503;
  code: "invalid_schema" | "unauthenticated" | "forbidden" | "not_found" | "revision_conflict" | "idempotency_conflict" | "capability_unsupported" | "approval_required" | "lease_expired" | "fence_stale" | "quota_exceeded" | "dependency_unavailable" | "policy_revoked" | "snapshot_conflict" | "invalid_transition" | "query_in_trash" | "table_not_found" | "function_error" | "workspace_default" | "workspace_last" | "workspace_not_empty" | "credential_missing" | "oauth_exchange_failed" | "internal_error";
  requestId: string;
  retryable: boolean;
  details: {
    field: string;
    reason: "required" | "invalid" | "conflict" | "denied" | "expired" | "unsupported" | "has_rows";
  }[];
  errorClass?: "parse" | "binder" | "catalog" | "conversion" | "constraint" | "out_of_range" | "unsupported_type" | "invalid_parameter" | "unsupported_statement" | "invalid_input" | "result_too_large" | "function" | "other";
  message?: string;
  objects?: string[];
}

/** dono: fundacao, conceito: idempotency */
export interface IdempotencyReceipt {
  tenantId: string;
  subjectId: string;
  operation: string;
  key: string;
  payloadDigest: string;
  result: ResourceRef;
  committedAt: string;
  expiresAt: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface InputContract {
  schema: LogicalSchema;
  schemaDigest: string;
}

/** dono: fundacao, conceito: runtime-version */
export interface RuntimeSelection {
  name: string;
  version: string;
}

/** dono: fundacao, conceito: runtime-version */
export interface RuntimeLibrary {
  name: string;
  version: string;
}

/** dono: fundacao, conceito: runtime-version */
export interface RuntimeVersion {
  name: string;
  version: string;
  language: "python" | "typescript" | "sql";
  image: string;
  digest: string;
  libraries: RuntimeLibrary[];
  librariesDigest: string;
  engineId: string;
}

/** dono: fundacao, conceito: runtime-version */
export interface RuntimeVersionPage {
  items: RuntimeVersion[];
}

/** dono: fundacao, conceito: runtime-binding */
export interface RuntimeBinding {
  definition: ResourceRef;
  runtime: RuntimeSelection;
}

/** dono: fundacao, conceito: identity */
export interface PermissionPrincipal {
  kind: "human" | "service" | "group";
  id: string;
  displayName: string;
}

/** dono: fundacao, conceito: permission */
export interface PermissionGrant {
  policyId: string;
  principal: PermissionPrincipal;
  level: ("view" | "monitor" | "use" | "run" | "edit" | "manage" | "SELECT" | "MODIFY" | "ALL PRIVILEGES" | "READ VOLUME" | "WRITE VOLUME" | "CREATE VOLUME" | "EXECUTE" | "APPLY TAG" | "MANAGE" | "ASSIGN" | "CREATE" | "CREATE FUNCTION" | "USE CATALOG" | "USE SCHEMA" | "CREATE TABLE" | "BROWSE" | "MODIFY CLEAN ROOM" | "EXECUTE CLEAN ROOM TASK" | "READ METADATA") | null;
  operations: string[];
  allowedColumns: string[];
  rowFilterDigest: string | null;
  purpose: string | null;
  inheritedFrom: {
    kind: string;
    id: string | null;
  } | null;
  owner: boolean;
  editable: boolean;
}

/** dono: fundacao, conceito: permission */
export interface ItemPermissions {
  kind: "metric_view" | "file" | "notebook" | "query" | "query_snippet" | "hosted_app" | "lakebase_project" | "secret_scope" | "clean_room" | "app" | "alert" | "folder" | "dataset" | "schema" | "catalog" | "volume" | "compute_pool" | "tess_agent" | "notification_destination" | "job" | "pipeline" | "service_principal" | "function" | "governed_tag" | "governed_tags" | "object-type" | "exploration" | "discover" | "skill" | "mcp_service" | "model_service";
  id: string;
  ownerSubjectId: string | null;
  etag: string;
  grants: PermissionGrant[];
}

/** dono: fundacao, conceito: permission */
export interface PermissionsRequest {
  changes: {
    principal: {
      kind: "human" | "group" | "service";
      id: string;
    };
    level: ("view" | "monitor" | "use" | "run" | "edit" | "manage" | "SELECT" | "MODIFY" | "ALL PRIVILEGES" | "READ VOLUME" | "WRITE VOLUME" | "CREATE VOLUME" | "EXECUTE" | "APPLY TAG" | "MANAGE" | "ASSIGN" | "CREATE" | "CREATE FUNCTION" | "USE CATALOG" | "USE SCHEMA" | "CREATE TABLE" | "BROWSE" | "MODIFY CLEAN ROOM" | "EXECUTE CLEAN ROOM TASK" | "READ METADATA") | null;
    policyId?: string;
  }[];
}

/** dono: fundacao, conceito: identity */
export interface PrincipalPage {
  items: PermissionPrincipal[];
  truncated: boolean;
}

/** dono: fundacao, conceito: compute */
export interface ComputeConnection {
  protocol: "hive-server2-http";
  serverHostname: string;
  port: number;
  httpPath: string;
  jdbcUrl: string;
  odbcUrl: string | null;
  oauthUrl: string | null;
  authentication: "personal_access_token"[];
  canConnect: true;
}

/** dono: fundacao, conceito: workspace-asset */
export interface AssetTagsRequest {
  tags: string[];
}

/** dono: fundacao, conceito: workspace-asset */
export interface AssetTags {
  tags: string[];
  revision: number;
  updatedAt: string;
}

/** dono: fundacao, conceito: identity */
export interface Session {
  principal: Principal;
  policyVersion: string;
  authentication: "oidc" | "api-token";
  issuer: string;
  workspaceName?: string;
  workspaceDefaults?: WorkspaceDefaults;
  docsUrl?: string;
  activeWorkspaceId?: string;
  workspaces?: SessionWorkspace[];
}

/** dono: fundacao, conceito: identity */
export interface SessionWorkspace {
  workspaceId: string;
  name: string;
}

/** dono: fundacao, conceito: permission */
export interface PolicyCheck {
  resource: ResourceRef;
  operation: string;
  purpose: string;
}

/** dono: fundacao, conceito: permission */
export type PolicyDecision = {
  allow: boolean;
  policyVersion: string;
  evaluatedAt: string;
  expiresAt: string;
  rowFilterDigest: string | null;
  allowedColumns: string[];
  purpose: string;
  obligations: ("audit" | "redact" | "no_export" | "no_external_egress")[];
  reason: "allowed" | "default_deny" | "revoked" | "expired" | "scope_missing";
} & unknown;

/** dono: fundacao, conceito: workspace-asset */
export interface WorkspaceAsset {
  ref: ResourceRef;
  parent: ResourceRef | null;
  kind: "folder" | "dataset" | "pipeline" | "query" | "notebook" | "app" | "ontology" | "agent" | "action" | "file" | "alert" | "tess_agent";
  name: string;
  ownerSubjectId: string;
  classification: "public" | "internal" | "restricted";
  revision: number;
  certification?: ("certified" | "deprecated") | null;
}

/** dono: fundacao, conceito: workspace-asset */
export interface WorkspaceEntry {
  ref: ResourceRef;
  parent: ResourceRef | null;
  kind: "folder" | "dataset" | "pipeline" | "query" | "notebook" | "app" | "ontology" | "agent" | "action" | "file" | "alert" | "tess_agent" | "ml-experiment" | "migration-project";
  name: string;
  ownerSubjectId: string;
  classification: "public" | "internal" | "restricted";
  revision: number;
  createdAt: string;
  updatedAt: string;
  path: string;
  role: ("root" | "users" | "shared" | "home" | "drafts" | "groups" | "repos" | "repos_home" | "job_checkouts") | null;
  appKind?: "dashboard" | "operational" | "analysis";
  pipelineKind?: "etl" | "visual_preparation";
  description?: string | null;
  createdBy?: string;
  language?: string;
  sizeBytes?: number;
  gitFolder?: {
    provider: string;
    url: string;
    branch: string;
  };
  alertKind?: "alert" | "legacy";
  certification?: ("certified" | "deprecated") | null;
}

/** dono: fundacao, conceito: workspace-asset */
export interface WorkspaceTree {
  root: WorkspaceEntry;
  home: WorkspaceEntry | null;
  shared: WorkspaceEntry | null;
  users?: WorkspaceEntry;
  drafts?: WorkspaceEntry | null;
  groups?: WorkspaceEntry | null;
}

/** dono: fundacao, conceito: workspace-asset */
export interface TrashItem {
  resource: ResourceRef;
  kind: "folder" | "query" | "app" | "notebook" | "file" | "pipeline" | "alert" | "tess_agent";
  appKind?: "dashboard" | "operational" | "analysis";
  name: string;
  path: string | null;
  ownerSubjectId: string;
  createdAt?: string;
  deletedAt: string;
  contains: number;
}

/** dono: fundacao, conceito: workspace-asset */
export interface TrashPage {
  items: TrashItem[];
  nextCursor: string | null;
  trashRetentionDays: 30;
}

/** dono: fundacao, conceito: workspace-asset */
export interface SharedWithMeItem {
  resource: ResourceRef;
  kind: "folder" | "dataset" | "pipeline" | "query" | "notebook" | "app" | "ontology" | "agent" | "action" | "file" | "alert" | "tess_agent";
  appKind?: "dashboard" | "operational" | "analysis";
  name: string;
  path: string | null;
  ownerSubjectId: string;
  sharedAt: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface SharedWithMePage {
  items: SharedWithMeItem[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: workspace-asset */
export interface FolderPage {
  items: WorkspaceEntry[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: workspace-file */
export interface WorkspaceFile {
  ref: ResourceRef;
  asset: WorkspaceAsset;
  name: string;
  content: string;
  language: string;
  sizeBytes: number;
  revision: number;
}

/** dono: fundacao, conceito: workspace-file */
export interface WorkspaceFileVersionSummary {
  revision: number;
  createdAt: string;
  createdBy: string;
}

/** dono: fundacao, conceito: workspace-file */
export interface WorkspaceFileVersionPage {
  items: WorkspaceFileVersionSummary[];
  nextBefore: number | null;
}

/** dono: fundacao, conceito: workspace-file */
export interface WorkspaceFileVersion {
  revision: number;
  createdAt: string;
  createdBy: string;
  content: string;
}

/** dono: fundacao, conceito: version */
export type Version = {
  ref: ResourceRef;
  state: "draft" | "published" | "retired";
  branch: string;
  parent: ResourceRef | null;
  digest: string | null;
  publishedAt?: string;
} & unknown;

/** dono: fundacao, conceito: schedule */
export interface Schedule {
  ref: ResourceRef;
  target: ResourceRef;
  trigger: {
    kind: "cron";
    expression: string;
    timezone: string;
  } | {
    kind: "event";
    eventType: string;
    filterDigest: string;
  };
  state: "enabled" | "paused" | "retired";
  concurrency: "skip" | "queue" | "replace";
  catchUp: boolean;
  revision: number;
}

/** dono: fundacao, conceito: execution */
export interface ExecutionSpec {
  ref: ResourceRef;
  definitionDigest: string;
  runtime: ResourceRef;
  runtimeDigest: string;
  engineCapability: string;
  inputs: SnapshotRef[];
  outputs: {
    resource: ResourceRef;
    schema: LogicalSchema;
    expectedSnapshot: string | null;
    operation?: "append" | "replace_snapshot";
  }[];
  parameters: ParameterValues;
  principal: Principal;
  policyVersion: string;
  budget: Budget;
  secrets: SecretRef[];
  retention: Retention;
  idempotencyKey: string;
  externalEffects: "forbidden" | "idempotent_adapter";
}

/** dono: fundacao, conceito: execution-engine */
export interface EngineAdapter {
  ref: ResourceRef;
  methods: ("capabilities" | "validate" | "submit" | "status" | "cancel" | "collect")[];
  dialect: string;
  types: string[];
  tableOperations: ("read" | "append" | "replace_snapshot" | "update" | "delete" | "merge" | "snapshot_cas")[];
  streaming: boolean;
  gpu: boolean;
  udf: boolean;
  isolation: "sandbox" | "microvm" | "dedicated_node";
  runtimeDigest: string;
}

/** dono: fundacao, conceito: execution */
export interface Lease {
  runId: string;
  attemptId: string;
  workerId: string;
  fencingToken: number;
  issuedAt: string;
  expiresAt: string;
  heartbeatAt: string;
}

/** dono: fundacao, conceito: execution */
export interface Run {
  ref: ResourceRef;
  state: "accepted" | "queued" | "preparing" | "running" | "committing" | "succeeded" | "cancel_requested" | "failed" | "canceled" | "expired";
  specDigest: string;
  attemptIds: string[];
  activeAttemptId: string | null;
  correlation: Correlation;
  createdAt: string;
  revision: number;
  receipt?: CommitReceipt;
  failure?: Problem;
  from_result_cache?: boolean;
  cache_origin_statement_id?: string;
  name?: string | null;
  definitionKind?: string;
  runAs?: string;
}

/** dono: fundacao, conceito: execution */
export interface RunPage {
  items: Run[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: execution */
export interface WorkflowRun {
  ref: ResourceRef;
  state: "queued" | "skipped" | "running" | "cancel_requested" | "succeeded" | "succeeded_with_failures" | "failed" | "canceled" | "timed_out";
  type: "job" | "pipeline";
  pipelineType?: "etl";
  name: string;
  jobId?: string;
  pipelineId?: string;
  runAs: string | null;
  runAsName: string | null;
  trigger: ("manual" | "scheduled" | "api" | "continuous" | "file_arrival") | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  parameters: {
    [key: string]: string;
  };
  revision: number;
  attemptIds: string[];
  activeAttemptId: null;
  repairCount?: number;
  tasks?: JobRunTask[];
  canCancel: boolean;
}

/** dono: fundacao, conceito: execution */
export type RunListingItem = Run | WorkflowRun;

/** dono: fundacao, conceito: execution */
export interface RunListingPage {
  items: RunListingItem[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: execution */
export interface Attempt {
  id: string;
  runId: string;
  number: number;
  state: "preparing" | "running" | "committing" | "succeeded" | "failed" | "canceled" | "expired";
  lease: Lease;
  startedAt: string;
  partialArtifacts: ResourceRef[];
}

/** dono: fundacao, conceito: execution */
export interface CommitReceipt {
  id: string;
  runId: string;
  attemptId: string;
  fencingToken: number;
  outputs: SnapshotRef[];
  outputChecksums: string[];
  committedAt: string;
  lineageEventId: string;
  idempotencyKey: string;
}

/** dono: fundacao, conceito: execution */
export interface CancelRequest {
  reason: "user" | "timeout" | "policy_revoked" | "quota";
  expectedRevision: number;
}

/** dono: fundacao, conceito: compute */
export interface ComputePool {
  ref: ResourceRef;
  engine: ResourceRef;
  state: "starting" | "ready" | "draining" | "stopped" | "failed";
  maxConcurrentRuns: number;
  maxQueuedRuns: number;
  budget: Budget;
  fairness: "tenant_weighted";
  minProcesses?: number;
  readyProcesses?: number;
  activeProcesses?: number;
  runtimeState?: "idle" | "starting" | "ready" | "busy" | "stopping" | "unavailable";
  createdBy?: string | null;
  owner?: {
    kind: "human" | "service";
    id: string;
  } | null;
  tags?: {
    key: string;
    value: string;
  }[];
  channel?: "CHANNEL_NAME_CURRENT" | "CHANNEL_NAME_PREVIEW";
  revision?: number;
  autoStopMinutes?: number;
  startedAt?: string | null;
  stoppedReason?: ("manual" | "auto_stop") | null;
  name?: string;
  profile?: {
    memoryBytes: number;
    cpuMillis: number;
    timeoutSeconds: number;
  };
  liveState?: "ready" | "busy" | "unavailable";
  runningRuns?: number;
  queuedRuns?: number;
  lastHeartbeatAt?: string | null;
  observedAt?: string;
  recentRuns?: RunPage;
}

/** dono: fundacao, conceito: search */
export interface SearchPage {
  items: {
    resource: ResourceRef;
    title: string;
    snippet: string;
    kind?: string;
    name?: string;
    path?: string | null;
    ownerSubjectId?: string;
    updatedAt?: string;
  }[];
  page: PageInfo;
  policyVersion: string;
}

/** dono: fundacao, conceito: favorites-recents */
export interface FavoritesRecents {
  subjectId: string;
  favorites: ResourceRef[];
  recents: {
    resource: ResourceRef;
    accessedAt: string;
  }[];
  revision: number;
}

/** dono: fundacao, conceito: feedback */
export interface FeedbackRequest {
  page: string;
  text: string;
  rating?: number;
  mayContact?: boolean;
  screenshot?: string;
}

/** dono: fundacao, conceito: feedback */
export interface Feedback {
  id: string;
  workspaceId: string;
  subjectId: string;
  page: string;
  text: string;
  rating: number | null;
  mayContact?: boolean;
  screenshot?: string | null;
  createdAt: string;
}

/** dono: fundacao, conceito: feedback */
export interface FeedbackPage {
  items: Feedback[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: favorites-recents */
export interface ActivityRequest {
  resource: ResourceRef;
}

/** dono: fundacao, conceito: favorites-recents */
export interface ActivityItem {
  resource: ResourceRef;
  kind: "metric_view" | "table" | "query" | "run" | "catalog" | "schema" | "folder" | "notebook" | "dashboard" | "alert" | "job" | "genie_agent" | "volume" | "pipeline" | "file" | "function" | "object_type" | "object" | "app" | "analysis" | "experiment" | "model" | "visual_preparation" | "connector" | "migration-project" | "hosted_app" | "serving_endpoint";
  title: string;
  name: string;
  path: string | null;
  favorite: boolean;
  at: string;
}

/** dono: fundacao, conceito: favorites-recents */
export interface ActivityPage {
  items: ActivityItem[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: preferences */
export interface Preferences {
  subjectId: string;
  theme: "light" | "dark" | "system";
  locale: string;
  timezone: string;
  dateFormat?: "locale" | "yyyy-MM-dd" | "dd/MM/yyyy" | "MM/dd/yyyy";
  shortcuts?: ShortcutPreferences;
  tessPanelView?: "docked" | "side";
  tessApprovalMode?: "ask" | "auto";
  tessReplyLanguage?: "auto" | "pt" | "en" | "es";
  notifications?: NotificationPreferences;
  revision: number;
}

/** dono: fundacao, conceito: local-document */
export interface LocalDocument {
  schemaVersion: "databricks.local.v1";
  sourceDigest: string;
  demo: true;
  documents: ResourceRef[];
  importRequired: true;
}

/** dono: fundacao, conceito: audit */
export interface AuditEvent {
  id: string;
  tenantId: string;
  workspaceId: string;
  principal: Principal;
  operation: string;
  resource: ResourceRef;
  decision: "allowed" | "denied";
  policyVersion: string;
  occurredAt: string;
  correlation: Correlation;
  payloadDigest: string;
  retention: Retention;
}

/** dono: fundacao, conceito: artifact */
export interface ArtifactManifest {
  ref: ResourceRef;
  kind: "pipeline" | "query" | "notebook" | "app" | "ontology" | "action" | "agent" | "evaluation_suite" | "runtime" | "release" | "model" | "skill" | "function" | "file";
  semver: string;
  state: "draft" | "published";
  digest: string;
  schemaVersion: "1";
  apiCompatibility: {
    min: string;
    max: string;
  };
  runtimeCompatibility: {
    min: string;
    max: string;
  };
  dependencies: {
    resource: ResourceRef;
    digest: string;
  }[];
  permissions: string[];
  sbomDigest: string;
  provenanceDigest: string;
  signature: {
    keyId: string;
    algorithm: "ed25519";
    value: string;
  };
}

/** dono: fundacao, conceito: event */
export interface DomainEvent {
  eventId: string;
  tenantId: string;
  workspaceId: string;
  aggregateId: string;
  aggregateVersion: number;
  eventType: string;
  eventVersion: 1;
  occurredAt: string;
  causationId: string;
  correlationId: string;
  payload: {
    resource: ResourceRef;
    change: "created" | "updated" | "published" | "deleted" | "state_changed";
    digest: string;
  };
}

/** dono: fundacao, conceito: deletion */
export interface DeletionRequest {
  ref: ResourceRef;
  scope: ResourceRef[];
  policyVersion: string;
  reason: "user_request" | "retention" | "administrative";
  dependencies: ResourceRef[];
  purgeAfter: string;
  backupRetainUntil: string;
  state: "planned" | "approved" | "tombstoned" | "purging" | "completed" | "blocked";
  ledgerId: string;
  receipts: {
    system: string;
    state: "pending" | "tombstoned" | "purged" | "retained";
    completedAt: string | null;
  }[];
}

/** dono: fundacao, conceito: promotion */
export interface PromotionPlan {
  ref: ResourceRef;
  artifacts: {
    resource: ResourceRef;
    digest: string;
  }[];
  sourceEnvironment: "dev" | "test" | "prod";
  targetEnvironment: "dev" | "test" | "prod";
  dependencyDigests: string[];
  schemaDiffDigest: string;
  testReportDigest: string;
  approvals: ResourceRef[];
  bindings: {
    name: string;
    resource: ResourceRef;
  }[];
  secretsCopied: false;
  state: "draft" | "validated" | "approved" | "applied" | "failed";
  rollbackAlias: ResourceRef;
}

/** dono: fundacao, conceito: compute */
export interface ComputePoolPage {
  items: ComputePool[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: execution-engine */
export interface EngineRegistration {
  engine: EngineAdapter;
  state: "enabled" | "disabled";
  revision: number;
}

/** dono: fundacao, conceito: execution-engine */
export interface EnginePage {
  items: EngineRegistration[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: notebook */
export type NotebookCell = {
  id: string;
  kind: "code" | "markdown";
  language?: "python" | "sql" | "scala" | "r";
  source: string;
} & unknown;

/** dono: transformacao, conceito: notebook */
export interface NotebookCreateRequest {
  name: string;
  parentId: string;
  language: "python" | "sql" | "scala" | "r";
  cells: NotebookCell[];
  runtime?: RuntimeSelection;
}

/** dono: transformacao, conceito: notebook */
export interface NotebookSaveRequest {
  cells: NotebookCell[];
  language?: "python" | "sql" | "scala" | "r";
  runtime?: RuntimeSelection;
}

/** dono: transformacao, conceito: notebook */
export interface NotebookDocument {
  ref: ResourceRef;
  asset: WorkspaceAsset;
  version: Version;
  language: "python" | "sql" | "scala" | "r";
  cells: NotebookCell[];
  revision: number;
  executionMode: "stateless";
  outputs?: NotebookOutput[];
  runtime?: RuntimeSelection;
  certification?: ("certified" | "deprecated") | null;
}

/** dono: transformacao, conceito: notebook */
export type NotebookReadResponse = Notebook | NotebookDocument;

/** dono: transformacao, conceito: notebook */
export interface NotebookVersionPage {
  items: NotebookDocument[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: notebook */
export interface NotebookAutologRecord {
  estimator: "linear_regression" | "logistic_regression";
  rows: number;
  features: number;
  fitMillis: number;
  fitIntercept: boolean;
  trainingScore?: number;
}

/** dono: transformacao, conceito: notebook */
export interface NotebookExecuteRequest {
  version: string;
  cellIds?: string[];
  datasets?: ResourceRef[];
  parameters?: ParameterValues;
}

/** dono: transformacao, conceito: notebook */
export type NotebookAdvanceRequest = Record<string, never>;

/** dono: transformacao, conceito: notebook */
export interface NotebookCellExecution {
  cellId: string;
  language: "python" | "sql";
  state: "pending" | "running" | "succeeded" | "failed" | "canceled" | "expired";
  run: ResourceRef | null;
  failureCode: string | null;
}

/** dono: transformacao, conceito: notebook */
export interface NotebookExecution {
  ref: ResourceRef;
  notebook: ResourceRef;
  version: string;
  executionMode: "stateless";
  revision: number;
  state: "running" | "succeeded" | "failed";
  cells: NotebookCellExecution[];
  createdAt: string;
}

/** dono: transformacao, conceito: notebook */
export type NotebookOutput = {
  cellId: string;
  run: ResourceRef;
  attemptId: string;
  kind: "text" | "table" | "error" | "plotly";
  text?: string;
  columns?: string[];
  rows?: (string | number | boolean | null)[][];
  figure?: PlotlyFigure;
  truncated: boolean;
} & unknown & unknown & unknown;

/** dono: transformacao, conceito: notebook */
export interface PlotlyFigure {
  data: Record<string, unknown>[];
  layout?: Record<string, unknown>;
}

/** dono: transformacao, conceito: notebook */
export interface NotebookOutputPage {
  items: NotebookOutput[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: file-execution */
export interface FileExecuteRequest {
  revision?: number;
  parameters?: string[];
  datasets?: ResourceRef[];
  runtime?: RuntimeSelection;
}

/** dono: transformacao, conceito: file-execution */
export type FileExecutionOutput = {
  kind: "text" | "table" | "error";
  text?: string;
  columns?: string[];
  rows?: (string | number | boolean | null)[][];
  truncated: boolean;
} & unknown;

/** dono: transformacao, conceito: file-execution */
export interface FileExecution {
  ref: ResourceRef;
  file: ResourceRef;
  fileRevision: number;
  language: "python" | "sql";
  parameters: string[];
  state: "running" | "succeeded" | "failed" | "canceled" | "expired";
  run: ResourceRef | null;
  failureCode: string | null;
  outputs: FileExecutionOutput[];
  createdAt: string;
}

/** dono: dados, conceito: dataset */
export interface DatasetVersion {
  ref: ResourceRef;
  schema: LogicalSchema;
  format: "iceberg" | "parquet" | "csv" | "json";
  snapshot: SnapshotRef;
  producerRun: ResourceRef;
  classification: "public" | "internal" | "restricted";
  ownerSubjectId: string;
  quality: "passed" | "quarantined" | "unknown";
  lineage: ResourceRef;
  retention: Retention;
  physicalBinding: ResourceRef;
}

/** dono: dados, conceito: physical-catalog */
export type IcebergBinding = {
  ref: ResourceRef;
  catalog: ResourceRef;
  namespace: string[];
  tableId: string;
  formatVersion: 2 | 3;
  snapshotId: string;
  metadataDigest: string;
  capabilities: ("read" | "append" | "row_delete" | "update" | "merge" | "schema_evolution" | "snapshot_cas" | "branch")[];
  engine: ResourceRef;
  certification: "unverified" | "certified";
  certificationReport?: ResourceRef;
} & unknown;

/** dono: dados, conceito: dataset */
export interface SnapshotCommit {
  dataset: ResourceRef;
  expectedSnapshotId: string | null;
  newSnapshotId: string;
  metadataDigest: string;
  runId: string;
  attemptId: string;
  fencingToken: number;
  idempotencyKey: string;
  validatedOutputDigest: string;
}

/** dono: dados, conceito: connector */
export type ConnectorSpec = {
  ref: ResourceRef;
  archived?: boolean;
  canArchive?: boolean;
  adapter: string;
  mode: "snapshot" | "incremental" | "cdc" | "virtual";
  source: string;
  secret: SecretRef | null;
  cursor: string | null;
  offset: string | null;
  watermark: string | null;
  deletePolicy: "ignore" | "tombstone" | "hard_delete";
  dedupeKeys: string[];
  schemaDrift: "reject" | "nullable_addition" | "new_version";
  delivery: "at_least_once" | "exactly_once_certified";
  stableOffsets: boolean;
  permissions: ("read" | "cdc" | "writeback")[];
  name?: string;
  dataset?: ResourceRef;
  file?: FileConnectorParams;
  destination?: TableDestination;
} & unknown & unknown;

/** dono: dados, conceito: connector */
export interface FileColumnRule {
  column: LogicalColumn;
  source?: string;
  sensitive?: boolean;
  pattern?: string;
  allowed?: string[];
  min?: string;
  max?: string;
  exclusiveMin?: string;
}

/** dono: dados, conceito: connector */
export interface FileConnectorParams {
  format: "csv" | "json" | "parquet" | "xlsx" | "text" | "xml" | "avro";
  encoding?: "utf-8" | "iso-8859-1" | "windows-1252";
  separator?: "," | ";" | "\t" | "|";
  decimalSeparator?: "." | ",";
  thousandsSeparator?: "" | "." | ",";
  dateFormat?: "yyyy-mm-dd" | "dd/mm/yyyy" | "dd-mm-yyyy" | "yyyy/mm/dd" | "mm/dd/yyyy";
  multilineFields?: boolean;
  sheet?: string;
  columns: FileColumnRule[];
}

/** dono: dados, conceito: connector */
export interface ConnectorLifecycleCommand {
  archived: boolean;
}

/** dono: dados, conceito: connector */
export interface ConnectorRequest {
  name: string;
  adapter: "file";
  classification: "public" | "internal" | "restricted";
  dedupeKeys?: string[];
  schemaDrift: "reject" | "nullable_addition" | "new_version";
  file: FileConnectorParams;
  destination?: TableDestination;
}

/** dono: dados, conceito: connector */
export interface TableDestination {
  catalog: string;
  schema: string;
  table: string;
  mode?: "create" | "use_existing" | "replace";
}

/** dono: dados, conceito: catalog */
export interface Catalog {
  ref: ResourceRef;
  name: string;
  ownerSubjectId: string;
  createdAt: string;
  description?: string | null;
  metadataRevision?: number;
  certification?: ("certified" | "deprecated") | null;
  catalogId?: string;
  publicName?: string;
  storageWorkspaceId?: string;
  workspaceAccess?: "read_write" | "read_only" | "none";
  warnings?: string[];
}

/** dono: dados, conceito: catalog */
export interface CatalogRequest {
  name: string;
}

/** dono: dados, conceito: catalog-workspace-binding */
export interface CatalogWorkspaceBinding {
  id: string;
  name: string;
  access: "read_write" | "read_only";
}

/** dono: dados, conceito: catalog-workspace-binding */
export interface CatalogWorkspacesRequest {
  mode: "open" | "isolated";
  workspaces: {
    id: string;
    name?: string;
    access: "read_write" | "read_only";
  }[];
}

/** dono: dados, conceito: catalog-workspace-binding */
export interface CatalogWorkspaces {
  catalogId: string;
  mode: "open" | "isolated";
  workspaces: CatalogWorkspaceBinding[];
  revision: number;
  editable?: boolean;
}

/** dono: dados, conceito: catalog */
export interface NamespaceMetadataRequest {
  description?: string | null;
  certification?: ("certified" | "deprecated") | null;
  owner?: string | {
    kind: "human" | "service" | "group";
    id: string;
  };
  name?: string;
}

/** dono: dados, conceito: catalog */
export interface CatalogPage {
  items: Catalog[];
  nextCursor: string | null;
}

/** dono: dados, conceito: catalog-schema */
export interface CatalogSchema {
  ref: ResourceRef;
  catalog: string;
  name: string;
  ownerSubjectId: string;
  createdAt: string;
  description?: string | null;
  metadataRevision?: number;
  storageRoot?: string;
  certification?: ("certified" | "deprecated") | null;
  catalogId?: string;
  warnings?: string[];
}

/** dono: dados, conceito: catalog-schema */
export interface CatalogSchemaRequest {
  name: string;
  comment?: string | null;
  storageRoot?: string | null;
}

/** dono: dados, conceito: catalog-schema */
export interface CatalogSchemaPage {
  items: CatalogSchema[];
  nextCursor: string | null;
}

/** dono: dados, conceito: table-column-metadata */
export interface TableColumnMetadata {
  name: string;
  comment: string | null;
  tags: string[];
  revision: number;
  mask?: DirectColumnMask | null;
}

/** dono: dados, conceito: table */
export interface TableMetadataRequest {
  description?: string | null;
  tags?: string[];
  rowFilter?: DirectRowFilterRequest | null;
  columnMasks?: DirectColumnMaskRequest[];
  certification?: ("certified" | "deprecated") | null;
  owner?: string | {
    kind: "human" | "service" | "group";
    id: string;
  };
}

/** dono: dados, conceito: table-column-metadata */
export interface TableColumnMetadataRequest {
  comment: string | null;
  tags: string[];
}

/** dono: dados, conceito: table */
export interface TableSummary {
  catalog: string;
  schema: string;
  name: string;
  dataset: ResourceRef;
  version: number;
  ownerSubjectId: string;
  updatedAt: string;
  tableType?: "managed" | "foreign";
  certification?: ("certified" | "deprecated") | null;
  catalogId?: string;
}

/** dono: dados, conceito: table */
export interface TablePage {
  items: TableSummary[];
  nextCursor: string | null;
}

/** dono: dados, conceito: dropped-table */
export interface DroppedTable {
  dataset: ResourceRef;
  catalog: string;
  schema: string;
  name: string;
  ownerSubjectId: string;
  droppedBy: string;
  droppedAt: string;
  restorableUntil: string;
}

/** dono: dados, conceito: dropped-table */
export interface DroppedTablePage {
  items: DroppedTable[];
  nextCursor: string | null;
}

/** dono: dados, conceito: table */
export interface TableDetail {
  physicalMetadataStatus?: "available" | "unavailable";
  tableId?: string;
  createdBy?: string;
  updatedBy?: string | null;
  storageLocation?: string | null;
  properties?: {
    [key: string]: string;
  } | null;
  catalog: string;
  schema: string;
  name: string;
  dataset: ResourceRef;
  version: number;
  columns: LogicalColumn[];
  schemaVersion: string;
  format: "iceberg" | "parquet" | "csv" | "json";
  classification: "public" | "internal" | "restricted";
  quality: "passed" | "quarantined" | "unknown";
  ownerSubjectId: string;
  createdAt: string;
  updatedAt: string;
  snapshot: SnapshotRef;
  producerRun: ResourceRef;
  description?: string | null;
  tags?: string[];
  metadataRevision?: number;
  columnMetadata?: TableColumnMetadata[];
  dedupeKeys?: string[];
  popularity?: number;
  rowFilter?: DirectRowFilterRequest | null;
  columnMasks?: DirectColumnMaskRequest[];
  certification?: ("certified" | "deprecated") | null;
  catalogId?: string;
  warnings?: string[];
}

/** dono: dados, conceito: connector */
export type ConnectorStartRequest = Record<string, never>;

/** dono: dados, conceito: connector */
export interface ConnectorPage {
  items: ConnectorSpec[];
  nextCursor: string | null;
}

/** dono: dados, conceito: import */
export interface IngestionReceipt {
  ref: ResourceRef;
  connector: ResourceRef;
  dataset: ResourceRef;
  fileName: string;
  size: number;
  format: "csv" | "json" | "parquet" | "xlsx" | "text" | "xml" | "avro";
  digest: string;
  state: "validating" | "drift_pending" | "publishing" | "published" | "duplicate" | "discarded" | "rejected" | "failed";
  reason: ("arquivo_invalido" | "codificacao_invalida" | "cabecalho_invalido" | "linhas_demais" | "saida_grande_demais" | "nenhuma_linha_valida" | "schema_recusado" | "execucao_falhou" | "politica_revogada" | "base_mudou" | "descartado_pela_pessoa") | null;
  note: string;
  createdAt: string;
  updatedAt: string;
  subjectId: string;
  rows: {
    total: number | null;
    accepted: number | null;
    quarantined: number | null;
  };
  quarantine: {
    line: number;
    reasons: {
      column: string;
      code: "campo_obrigatorio_ausente" | "formato_invalido" | "data_invalida" | "valor_invalido" | "valor_fora_do_dominio" | "chave_duplicada" | "linha_grande_demais" | "aspas_invalidas";
      message: string;
    }[];
    sample: {
      [key: string]: string | null;
    };
  }[];
  datasetVersion: string | null;
  schemaVersion: string | null;
  drift: {
    changes: {
      column: string;
      kind: "coluna_nova" | "coluna_ausente" | "tipo_alterado";
      before: string | null;
      after: string | null;
      compatible: boolean;
    }[];
    options: {
      evolve: boolean;
      newVersion: boolean;
      reject: boolean;
    };
  } | null;
  decision: ("evolve" | "new_version" | "reject") | null;
  duplicateOf: ResourceRef | null;
  validationRun: ResourceRef | null;
  publishRun: ResourceRef | null;
  snapshot: SnapshotRef | null;
  lineage: ResourceRef | null;
  revision: number;
}

/** dono: dados, conceito: import */
export interface IngestionPage {
  items: IngestionReceipt[];
  nextCursor: string | null;
}

/** dono: dados, conceito: ingestion-upload */
export interface IngestionUploadRequest {
  connector: string;
  name: string;
  size: number;
  sha256?: string;
}

/** dono: dados, conceito: ingestion-upload */
export interface IngestionUpload {
  ref: ResourceRef;
  connector: ResourceRef;
  fileName: string;
  size: number;
  receivedBytes: number;
  chunkBytes: number;
  maxBytes: number;
  state: "open" | "completed" | "aborted" | "expired";
  ingestion: ResourceRef | null;
  revision: number;
  expiresAt: string;
  createdAt: string;
}

/** dono: dados, conceito: import */
export interface DriftDecisionRequest {
  decision: "evolve" | "new_version" | "reject";
}

/** dono: dados, conceito: result */
export interface ResultPage {
  run: ResourceRef;
  schema: LogicalSchema;
  rows: TypedValue[][];
  page: PageInfo;
  policyVersion: string;
  snapshot: SnapshotRef;
  expiresAt: string;
  byteLimit: number;
  download?: {
    url: string;
    expiresAt: string;
    policyVersion: string;
  };
  from_result_cache?: boolean;
  cache_origin_statement_id?: string;
}

/** dono: dados, conceito: lineage */
export interface Lineage {
  ref: ResourceRef;
  run: ResourceRef;
  attemptId: string;
  transformationDigest: string;
  inputs: SnapshotRef[];
  outputs: SnapshotRef[];
  columns: {
    input: string;
    output: string;
  }[];
  completeness: "complete" | "partial" | "unknown";
  observedAt: string;
  policyVersion: string;
}

/** dono: dados, conceito: row-filter */
export interface RowFilter {
  column: string;
  operator: "in" | "not_in";
  values: TypedValue[];
}

/** dono: dados, conceito: discovery */
export interface Discovery {
  ref: ResourceRef;
  origin: "internal" | "marketplace";
  asset: ResourceRef;
  title: string;
  publisher: string;
  license: string;
  state: "available" | "deprecated" | "withdrawn";
  policyVersion: string;
}

/** dono: dados, conceito: lakebase */
export interface Lakebase {
  ref: ResourceRef;
  databaseId: string;
  branchId: string;
  parentBranchId: string | null;
  state: "provisioning" | "ready" | "suspended" | "failed" | "deleting";
  connectionSecret: SecretRef;
  revision: number;
  backupPolicy: Retention;
}

/** dono: dados, conceito: import */
export interface ImportPlan {
  ref: ResourceRef;
  sourceDigest: string;
  schemaVersion: "databricks.local.v1";
  targetWorkspace: string;
  idMapping: {
    sourceId: string;
    targetId: string;
  }[];
  warnings: ("unsupported_field" | "id_collision" | "demo_data" | "quarantine")[];
  counts: {
    accepted: number;
    rejected: number;
    quarantined: number;
  };
  policyVersion: string;
  demo: boolean;
  excluded: ("sessions" | "tokens" | "permissions" | "costs" | "eval_results" | "simulated_receipts")[];
  state: "preview" | "approved" | "expired";
}

/** dono: dados, conceito: import */
export interface ImportRun {
  ref: ResourceRef;
  plan: ResourceRef;
  planDigest: string;
  idempotencyKey: string;
  run: ResourceRef;
  receipts: {
    sourceId: string;
    target: ResourceRef | null;
    state: "imported" | "rejected" | "quarantined";
    reason: "valid" | "unsupported" | "collision" | "forbidden";
  }[];
  sourcePreserved: true;
}

/** dono: dados, conceito: migration-project */
export interface MigrationProject {
  ref: ResourceRef;
  sources: ResourceRef[];
  target: ResourceRef;
  importPlan: ResourceRef;
  run: ResourceRef | null;
  state: "draft" | "planned" | "running" | "verified" | "failed";
  revision: number;
}

/** dono: dados, conceito: index */
export type IndexDefinition = {
  ref: ResourceRef;
  source: SnapshotRef;
  kind: "text" | "vector" | "spatial" | "graph";
  state: "building" | "backfilling" | "validating" | "active" | "retired" | "failed";
  policyVersion: string;
  watermark: string | null;
  embeddingModel?: ResourceRef;
  dimensions?: number;
  validationReport?: ResourceRef;
  replaces: ResourceRef | null;
} & unknown & unknown;

/** dono: transformacao, conceito: pipeline */
export interface PipelineInputBinding {
  fromStep: string;
  dataset: string;
}

/** dono: transformacao, conceito: pipeline */
export interface PipelineMaterialization {
  operation: "replace_snapshot";
  keyColumns: string[];
  digestVersion: "typed-rows-v1";
}

/** dono: transformacao, conceito: pipeline */
export type PipelineQualityRule = {
  id: string;
  check: "not_null" | "unique" | "min_rows";
  column?: string;
  threshold?: number;
  mode: "block" | "quarantine" | "warn";
} & unknown & unknown;

/** dono: transformacao, conceito: pipeline */
export interface PipelineStep {
  id: string;
  kind: "sql" | "notebook" | "visual" | "connector";
  definition: ResourceRef;
  dependsOn: string[];
  inputs: SnapshotRef[];
  outputSchema: LogicalSchema;
  bindings?: PipelineInputBinding[];
  runtime?: ResourceRef;
  materialization?: PipelineMaterialization;
  quality?: PipelineQualityRule[];
}

/** dono: transformacao, conceito: pipeline */
export interface PipelineVersion {
  ref: ResourceRef;
  digest: string;
  steps: PipelineStep[];
  schedule: ResourceRef | null;
  runtime: ResourceRef;
  state: "draft" | "published" | "retired";
  revision?: number;
}

/** dono: transformacao, conceito: pipeline */
export interface PipelineDraftRequest {
  pipelineId: string;
  steps: PipelineStep[];
  runtime: ResourceRef;
}

/** dono: transformacao, conceito: pipeline-execution */
export interface PipelineStartRequest {
  version: string;
  parameters: ParameterValues;
  budget: Budget;
}

/** dono: transformacao, conceito: pipeline-execution */
export interface PipelineAdvanceRequest {
  retryFailed: boolean;
}

/** dono: transformacao, conceito: pipeline-execution */
export interface PipelineExecution {
  ref: ResourceRef;
  pipeline: ResourceRef;
  definitionDigest: string;
  state: "running" | "failed" | "succeeded";
  revision: number;
  steps: {
    stepId: string;
    run: ResourceRef;
    receiptId: string | null;
    submission: number;
  }[];
  createdAt: string;
}

/** dono: transformacao, conceito: pipeline */
export interface PipelinePage {
  items: PipelineVersion[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: pipeline-execution */
export interface PipelineRunPage {
  items: PipelineExecution[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: sql-query */
export type QueryVisualization = {
  id: string;
  title: string;
  kind: "table";
  mapping: {
    columns: string[];
  };
} | {
  id: string;
  title: string;
  kind: "counter";
  mapping: {
    value: string;
  };
} | {
  id: string;
  title: string;
  kind: "bar" | "line";
  mapping: {
    x: string;
    y: string[];
  };
};

/** dono: transformacao, conceito: sql-query */
export interface QueryParameterLabels {
  [key: string]: string;
}

/** dono: transformacao, conceito: sql-query */
export interface SavedQuery {
  ref: ResourceRef;
  sql: string;
  dialect: string;
  context?: SqlContext;
  parameters: InputContract;
  parameterDefaults?: ParameterValues;
  parameterLabels?: QueryParameterLabels;
  visualizations?: QueryVisualization[];
  datasets: ResourceRef[];
  revision: number;
  state: "draft" | "published" | "retired";
  lastEditedBy?: string;
  lastEditedAt?: string;
}

/** dono: transformacao, conceito: sql-query */
export interface SavedQueryListItem {
  ref: ResourceRef;
  name: string;
  sql: string;
  dialect: string;
  context?: SqlContext;
  parameters: InputContract;
  parameterDefaults?: ParameterValues;
  parameterLabels?: QueryParameterLabels;
  visualizations?: QueryVisualization[];
  datasets: ResourceRef[];
  revision: number;
  state: "draft" | "published" | "retired";
  lastEditedBy?: string;
  lastEditedAt?: string;
  ownerSubjectId: string;
  ownerDisplay: string | null;
  updatedAt: string;
  tags: string[];
  favorite: boolean;
  tagsRevision: number;
}

/** dono: transformacao, conceito: sql-query */
export interface SavedQueryPage {
  items: SavedQueryListItem[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: sql-query */
export interface SqlContext {
  catalog?: string;
  schema?: string;
}

/** dono: transformacao, conceito: sql-query */
export interface QueryRequest {
  query: ResourceRef;
  parameters: ParameterValues;
  inputs?: SnapshotRef[];
  budget: Budget;
  use_cached_result?: boolean;
  statement?: {
    sql: string;
    context?: SqlContext;
  };
  computePoolId?: string;
}

/** dono: transformacao, conceito: query-result-cache */
export interface QueryResultCache {
  ref: ResourceRef;
  query: ResourceRef;
  fingerprint: string;
  originStatementId: string;
  state: "pending" | "ready";
  createdAt: string;
  expiresAt: string | null;
  byteCount: number;
}

/** dono: transformacao, conceito: notebook */
export interface Notebook {
  ref: ResourceRef;
  cells: {
    id: string;
    kind: "markdown" | "code" | "sql";
    source: string;
    output: ResourceRef | null;
  }[];
  kernelRuntime: ResourceRef;
  dependencyDigest: string;
  idleTimeoutSeconds: number;
  revision: number;
  state: "draft" | "published" | "retired";
}

/** dono: dados, conceito: dataset */
export interface DiscoverAsset {
  id: string;
  name: string;
  type: "Table";
  namespace: string;
  domains: string[];
  ownerSubjectId: string;
  owned: boolean;
  certified: boolean;
  deprecated: boolean;
  description: string;
  updatedAt: string;
  tags: string[];
}

/** dono: dados, conceito: dataset */
export interface DiscoverDomain {
  id: string;
  name: string;
  tag: string;
  namespace: string;
  assetCount: number;
  source: "domain";
}

/** dono: dados, conceito: dataset */
export interface DiscoverOverview {
  assets: DiscoverAsset[];
  domains: DiscoverDomain[];
}

/** dono: dados, conceito: volume */
export interface Volume {
  ref: ResourceRef;
  catalog: string;
  schema: string;
  name: string;
  comment: string | null;
  ownerSubjectId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  volumeType?: "MANAGED" | "EXTERNAL";
  storageLocation?: string | null;
}

/** dono: dados, conceito: volume */
export interface VolumeRequest {
  name: string;
  comment?: string | null;
  volumeType?: "MANAGED" | "EXTERNAL";
  storageLocation?: string;
}

/** dono: dados, conceito: volume */
export interface VolumeUpdateRequest {
  name?: string;
  owner?: string | {
    kind: "human" | "service" | "group";
    id: string;
  };
}

/** dono: dados, conceito: volume */
export interface VolumePage {
  items: Volume[];
  nextCursor: string | null;
}

/** dono: dados, conceito: volume */
export interface VolumeEntry {
  path: string;
  kind: "file" | "directory";
  sizeBytes: number | null;
  contentType: string | null;
  updatedAt: string;
  digest?: string;
}

/** dono: dados, conceito: volume */
export interface VolumeEntryPage {
  items: VolumeEntry[];
  nextCursor: string | null;
}

/** dono: dados, conceito: volume */
export interface DirectoryRequest {
  path: string;
}

/** dono: dados, conceito: volume */
export interface UploadRequest {
  path: string;
  sizeBytes: number;
  contentType?: string | null;
}

/** dono: dados, conceito: volume */
export interface UploadPart {
  partNumber: number;
  sha256: string;
}

/** dono: dados, conceito: volume */
export interface UploadCompleteRequest {
  parts: UploadPart[];
}

/** dono: dados, conceito: volume */
export interface VolumeUpload {
  ref: ResourceRef;
  volumeId: string;
  path: string;
  sizeBytes: number;
  contentType: string | null;
  revision: number;
  state: "open" | "completed" | "aborted" | "expired";
  expiresAt: string;
  createdAt: string;
}

/** dono: ontologia, conceito: ontology-object */
export type TimeSeriesNumericValue = {
  type: "integer";
  value: string;
} | {
  type: "decimal";
  value: string;
} | {
  type: "double";
  value: string;
};

/** dono: ontologia, conceito: ontology-object */
export interface TimeSeriesPage {
  points: {
    timestamp: string;
    value: TimeSeriesNumericValue;
  }[];
  nextCursor: string | null;
  sourceSnapshot: SnapshotRef | null;
  projectedTypeVersion: string | null;
  state: "never_projected" | "unassigned" | "fresh" | "stale";
  watermark: string | null;
  error?: "invalid_source" | "too_large";
  sampledFrom?: number;
}

/** dono: aplicacoes, conceito: object-view-layout */
export interface ObjectViewLayout {
  revision: number;
  layout: ObjectViewLayoutRequest;
  canEdit: boolean;
  isDefault: boolean;
  standard?: ObjectViewLayoutRequest;
}

/** dono: ontologia, conceito: ontology-writeback */
export interface ObjectWritebackStatus {
  state: "local_applied" | "pending" | "publishing" | "published" | "failed";
  editSequence: number;
  publishedSequence: number;
  snapshot: SnapshotRef | null;
  updatedAt: string;
  error: string | null;
}

/** dono: ontologia, conceito: ontology-interface */
export interface ObjectInterface {
  ref: ResourceRef;
  id: string;
  displayName: string;
  description?: string;
  properties: {
    column: OntologyColumn;
    required: boolean;
  }[];
  links: {
    name: string;
    target: ResourceRef;
    cardinality: "one" | "many";
    required: boolean;
  }[];
  actions: {
    name: string;
    parameters: {
      column: OntologyColumn;
      required: boolean;
    }[];
    required: boolean;
  }[];
  revision: number;
  createdAt: string;
  updatedAt: string;
  archived?: boolean;
  lifecycleRevision?: number;
  canArchive?: boolean;
}

/** dono: ontologia, conceito: ontology-interface */
export interface ObjectInterfacePage {
  items: ObjectInterface[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-interface */
export interface InterfaceObjectPage {
  items: {
    object: ObjectRef;
    properties: ParameterValues;
    implementation: ResourceRef;
  }[];
  nextCursor: string | null;
  matchedCount: number;
}

/** dono: ontologia, conceito: ontology-type-version */
export interface OntologyHealthIssue {
  severity: "error" | "warning" | "info";
  code: "projection_failed" | "source_deleted" | "source_column_missing" | "source_column_changed" | "link_target_missing" | "required_values_missing" | "sync_waiting" | "no_title" | "no_description" | "no_objects";
  typeId: string;
  property?: string;
  relation?: string;
  count?: number;
}

/** dono: ontologia, conceito: ontology-type-version */
export interface OntologyHealthReport {
  items: OntologyHealthIssue[];
  checkedAt: string;
}

/** dono: ontologia, conceito: ontology-type-version */
export interface OntologyCleanupCandidate {
  kind: "object-type" | "property";
  typeId: string;
  property?: string;
  reason: "type_unused" | "property_empty";
  version: string;
}

/** dono: ontologia, conceito: ontology-type-version */
export interface OntologyCleanupList {
  items: OntologyCleanupCandidate[];
  checkedAt: string;
}

/** dono: ontologia, conceito: ontology-type-group */
export interface ObjectTypeGroup {
  ref: ResourceRef;
  name: string;
  description: string;
}

/** dono: ontologia, conceito: ontology-type-group */
export interface ObjectTypeGroupList {
  items: ObjectTypeGroup[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: action */
export interface ActionDefinitionPage {
  items: ActionDefinition[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: action-proposal */
export interface ActionProposalPage {
  items: ActionProposal[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: approval */
export interface ApprovalPage {
  items: Approval[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectRef {
  resource: ResourceRef;
  typeId: string;
  objectId: string;
  revision: number;
  sourceSnapshot: SnapshotRef;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectTypeVersion {
  ref: ResourceRef;
  displayName?: string;
  pluralName?: string;
  description?: string;
  icon?: "cube" | "box" | "database" | "table" | "user" | "users" | "building" | "briefcase" | "shopping-cart" | "package" | "truck" | "map-pin" | "globe" | "file" | "folder" | "calendar" | "clock" | "tag" | "link" | "star" | "heart" | "bolt" | "chart" | "layers";
  color?: string;
  groups?: string[];
  aliases?: string[];
  contact?: string;
  titleProperty?: string;
  editsEnabled?: boolean;
  actionsEnabled?: boolean;
  searchEnabled?: boolean;
  objectViewsEnabled?: boolean;
  timeSeriesEnabled?: boolean;
  geoEnabled?: boolean;
  geoProperties?: {
    latitude: string;
    longitude: string;
  };
  sourceSync?: "automatic" | "manual";
  identifierProperty: string;
  properties: {
    column: OntologyColumn;
    owner: "source" | "operational" | "derived";
    source: ResourceRef | null;
    expressionDigest: string | null;
    valueType?: ResourceRef | null;
    sharedProperty?: ResourceRef | null;
    sourceEncoding?: "json" | null;
    displayName?: string;
    description?: string;
    valueFormatting?: {
      kind: "currency";
      currencyCode: string;
      notation: "standard" | "compact";
    } | {
      kind: "percent";
    } | {
      kind: "link";
    };
    visibility?: "normal" | "prominent" | "hidden";
    editable?: boolean;
    searchable?: boolean;
    required?: boolean;
    sensitive?: boolean;
  }[];
  interfaces: string[];
  interfaceImplementations?: {
    interface: ResourceRef;
    properties: {
      [key: string]: string;
    };
    links: {
      [key: string]: string;
    };
    actions: {
      [key: string]: {
        definition: ResourceRef;
        receiverParameter: string;
        parameters: {
          [key: string]: string;
        };
      };
    };
  }[];
  timeSeries?: TimeSeriesDefinition[];
  relations: {
    name: string;
    targetType: ResourceRef;
    cardinality: "one" | "many";
    onDelete: "restrict" | "unlink" | "tombstone";
    policyVersion: string;
    sourceProperty?: string;
    backing?: {
      kind: "dataset";
      dataset: ResourceRef;
      sourceColumn: string;
      targetColumn: string;
      properties: LogicalColumn[];
    };
    displayName?: string;
    inverseDisplayName?: string;
  }[];
  policyVersion: string;
  projection: {
    source: SnapshotRef;
    strategy: "virtual" | "materialized";
    watermark: string | null;
    sources?: SnapshotRef[];
    writeback?: ResourceRef;
    failure?: {
      code: "unknown_type" | "no_reader" | "schema_mismatch" | "invalid_row" | "duplicate_key" | "too_large" | "unexpected";
      attempts: number;
      failedAt: string;
      nextAttemptAt: string;
    };
  };
  createdBy?: string;
  createdAt?: string;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectRecord {
  object: ObjectRef;
  properties: ParameterValues;
  state: "fresh" | "stale" | "processing" | "inconsistent" | "tombstone";
  policyVersion: string;
}

/** dono: ontologia, conceito: ontology-object */
export interface Relation {
  ref: ResourceRef;
  source: ObjectRef;
  target: ObjectRef;
  relationType: string;
  revision: number;
  onDelete: "restrict" | "unlink" | "tombstone";
  tombstone: boolean;
  policyVersion: string;
  properties?: ParameterValues;
  backingSnapshot?: SnapshotRef;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectQuery {
  type: ResourceRef;
  filters: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    value: TypedValue;
  }[];
  select: string[];
  orderBy: {
    property: string;
    direction: "asc" | "desc";
  }[];
  cursor: string | null;
  limit: number;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectPage {
  items: ObjectRecord[];
  page: PageInfo;
  policyVersion: string;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectTypeSummary {
  publishedVersion: ObjectTypeVersion;
  objectCount: number;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectTypeList {
  items: ObjectTypeSummary[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectTypeVersionList {
  items: ObjectTypeVersion[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectTypeDetail {
  publishedVersion: ObjectTypeVersion;
  objectCount: number;
  versions: ObjectTypeVersionList;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectList {
  items: ObjectRecord[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectRelationList {
  items: Relation[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-object */
export interface GraphQuery {
  start: ObjectRef;
  relationTypes: string[];
  maxDepth: number;
  maxNodes: number;
  timeoutMillis: number;
  cursor: string | null;
}

/** dono: ontologia, conceito: ontology-object */
export interface GraphPage {
  nodes: ObjectRecord[];
  edges: Relation[];
  page: PageInfo;
  policyVersion: string;
}

/** dono: ontologia, conceito: ontology-object */
export interface GeoQuery {
  type: ResourceRef;
  crs: "EPSG:4326";
  bbox: number[];
  crossesAntimeridian: boolean;
  distanceUnit: "meters" | "kilometers";
  limit: number;
  cursor: string | null;
  provider: ResourceRef | null;
  egressAllowed: boolean;
}

/** dono: acoes, conceito: action */
export interface ActionLifecycleCommand {
  archived: boolean;
  expectedDefinitionVersion: number;
}

/** dono: acoes, conceito: action */
export interface ActionDefinition {
  ref: ResourceRef;
  input: InputContract | {
    parameters: ActionParameter[];
  };
  affectedTypes: ResourceRef[];
  writableProperties: {
    typeId: string;
    property: string;
    owner: "operational" | "source";
    effect: "local" | "writeback";
  } & unknown & unknown[];
  preconditionsDigest: string;
  policyVersion: string;
  approval: "human" | "policy";
  functionDigest: string;
  invariantsDigest: string;
  externalEffects: "none" | "idempotent_adapter";
  compensation: ResourceRef | null;
  timeoutSeconds: number;
  separationOfDuties: boolean;
  proposalTtlSeconds: number;
  approvalTtlSeconds: number;
  archived?: boolean;
  lifecycleRevision?: number;
  canArchive?: boolean;
  rules?: ActionRule[];
  submissionCriteria?: {
    condition: ActionCondition;
    failureMessage: string;
  }[];
  maxBatchItems?: 100;
  displayName?: string;
  effects?: ActionEffect[];
  sections?: ActionFormSection[];
  writeback?: boolean;
  inlineEdits?: boolean;
}

/** dono: acoes, conceito: action-proposal */
export interface ProposalLifecycleCommand {
  archived: boolean;
  expectedProposalRevision: number;
}

/** dono: acoes, conceito: action-proposal */
export interface ActionProposal {
  ref: ResourceRef;
  archived?: boolean;
  archiveRevision?: number;
  canArchive?: boolean;
  definition: ResourceRef;
  input: ParameterValues;
  inputDigest: string;
  readSet: ObjectRef[];
  effects: {
    target: ObjectRef;
    property: string;
    owner: "operational" | "source";
    mode: "local" | "writeback";
    proposedValue: TypedValue;
  } & unknown & unknown[];
  proposedBy: "human" | "tess" | "automation";
  state: "preview" | "approved" | "rejected" | "expired" | "invalidated";
  policyVersion: string;
  expiresAt: string;
  previewDigest: string;
  inputs?: ActionInputs[];
  edits?: ActionEdit[];
  functionRuns?: ActionFunctionRun[];
  proposerSubjectId?: string;
  createdAt?: string;
}

/** dono: acoes, conceito: approval */
export interface Approval {
  ref: ResourceRef;
  proposal: ResourceRef;
  previewDigest: string;
  inputDigest: string;
  definitionVersion: string;
  readSetDigest: string;
  subjectId: string;
  subjectKind: "human";
  state: "approved" | "rejected" | "revoked" | "expired";
  policyVersion: string;
  decidedAt: string;
  expiresAt: string;
}

/** dono: acoes, conceito: action-invocation */
export type ActionInvocation = {
  ref: ResourceRef;
  proposal: ResourceRef;
  approval: ResourceRef;
  expectedPreviewDigest: string;
  idempotencyKey: string;
  policyVersion: string;
  state: "accepted" | "validating" | "committed" | "rejected" | "conflict" | "failed";
  localReceipt?: ActionReceipt;
  externalEffects: ResourceRef[];
  effects?: ActionEffectReceipt[];
} & unknown;

/** dono: acoes, conceito: action-invocation */
export interface ActionReceipt {
  id: string;
  invocation: ResourceRef;
  transactionId: string;
  committedAt: string;
  changedObjects: ObjectRef[];
  auditEventId: string;
  outboxEventIds: string[];
  idempotencyKey: string;
}

/** dono: acoes, conceito: writeback */
export type Writeback = {
  ref: ResourceRef;
  invocation: ResourceRef;
  target: ObjectRef;
  connector: ResourceRef;
  idempotencyKey: string;
  state: "pending" | "delivered" | "failed" | "reconciling";
  sourceConfirmed: boolean;
  receiptId?: string;
  attempts: number;
  nextAttemptAt: string | null;
} & unknown & unknown;

/** dono: acoes, conceito: automation */
export interface Automation {
  ref: ResourceRef;
  kind: "alert" | "action";
  condition: ResourceRef;
  schedule: ResourceRef;
  effect: ResourceRef;
  state: "enabled" | "paused" | "retired";
  approvalPolicy: "human_each_effect" | "approved_definition";
  revision: number;
}

/** dono: acoes, conceito: notification-destination */
export interface NotificationDestinationCreate {
  name: string;
  type: "email" | "slack" | "webhook" | "teams" | "pagerduty";
  config: {
    type: "email";
    host: string;
    port: 443 | 465;
    username: string;
    password: string;
    from: string;
    recipients: string[];
  } | {
    type: "slack";
    url: string;
  } | {
    type: "webhook";
    url: string;
    username?: string;
    password?: string;
  } | {
    type: "teams";
    url: string;
  } | {
    type: "pagerduty";
    integrationKey: string;
  };
}

/** dono: acoes, conceito: notification-destination */
export interface NotificationDestinationUpdate {
  name: string;
  type: "email" | "slack" | "webhook" | "teams" | "pagerduty";
  config: {
    type: "email";
    host: string;
    port: 443 | 465;
    username: string;
    password: string;
    from: string;
    recipients: string[];
  } | {
    type: "slack";
    url: string;
  } | {
    type: "webhook";
    url: string;
    username?: string;
    password?: string;
  } | {
    type: "teams";
    url: string;
  } | {
    type: "pagerduty";
    integrationKey: string;
  };
}

/** dono: acoes, conceito: notification-destination */
export interface NotificationDestination {
  id: string;
  name: string;
  type: "email" | "slack" | "webhook" | "teams" | "pagerduty";
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: acoes, conceito: notification-destination */
export interface NotificationDestinationPage {
  items: NotificationDestination[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: notification-delivery */
export interface NotificationDeliveryRequest {
  destinationId: string;
  source: {
    kind: "alert" | "job" | "data_quality";
    id: string;
    runId?: string;
    event?: string;
  };
}

/** dono: acoes, conceito: notification-delivery */
export interface NotificationDelivery {
  id: string;
  destinationId: string;
  source: {
    kind: "alert" | "job" | "data_quality" | "action" | "automation" | "budget" | "dashboard" | "model" | "open_sharing_activation" | "test";
    id: string;
    runId?: string;
    event?: string;
    to?: string[];
  };
  state: "queued" | "sending" | "delivered" | "failed";
  attempts: number;
  attemptLog: NotificationAttempt[];
  createdAt: string;
  updatedAt: string;
}

/** dono: acoes, conceito: notification-attempt */
export interface NotificationAttempt {
  id: string;
  deliveryId: string;
  number: number;
  state: "sending" | "delivered" | "failed" | "interrupted";
  occurredAt: string;
  finishedAt: string | null;
  errorCode: ("destination_denied" | "unavailable" | "network" | "rejected" | "timeout" | "authorization" | "interrupted") | null;
}

/** dono: acoes, conceito: action */
export type ActionValueSource = {
  parameter: string;
  property?: string;
} | {
  static: TypedValue;
} | {
  user: "id" | "groups";
};

/** dono: acoes, conceito: action */
export type ActionParameter = {
  name: string;
  displayName?: string;
  kind: "value";
  column: OntologyColumn;
  required: boolean;
  default?: {
    parameter: string;
    property?: string;
  } | {
    static: TypedValue;
  } | {
    user: "id" | "groups";
  };
  allowedValues?: TypedValue[];
  visibleWhen?: {
    parameter: string;
    operator: "is" | "is not";
    value: TypedValue;
  };
} | {
  name: string;
  displayName?: string;
  kind: "object" | "objectList";
  typeId: string;
  required: boolean;
  visibleWhen?: {
    parameter: string;
    operator: "is" | "is not";
    value: TypedValue;
  };
} | {
  name: string;
  displayName?: string;
  kind: "object" | "objectList";
  interfaceId: string;
  interfaceVersion: string;
  required: boolean;
  visibleWhen?: {
    parameter: string;
    operator: "is" | "is not";
    value: TypedValue;
  };
};

/** dono: acoes, conceito: action-proposal */
export interface ActionInputs {
  [key: string]: TypedValue | {
    object: ObjectRef;
  } | {
    objects: ObjectRef[];
  };
}

/** dono: acoes, conceito: action */
export type ActionRule = {
  kind: "modifyObject";
  target: string;
  properties: {
    [key: string]: {
      parameter: string;
      property?: string;
    } | {
      static: TypedValue;
    } | {
      user: "id" | "groups";
    };
  };
} | {
  kind: "createObject";
  typeId: string;
  primaryKey: {
    parameter: string;
    property?: string;
  } | {
    static: TypedValue;
  } | {
    user: "id" | "groups";
  };
  properties: {
    [key: string]: {
      parameter: string;
      property?: string;
    } | {
      static: TypedValue;
    } | {
      user: "id" | "groups";
    };
  };
  links?: {
    relation: string;
    target: string;
  }[];
} | {
  kind: "deleteObject";
  target: string;
} | {
  kind: "createLink" | "deleteLink";
  source: string;
  target: string;
  relation: string;
} | {
  kind: "function";
  functionId: string;
  version: string;
  arguments: {
    [key: string]: FunctionRuleArgument;
  };
};

/** dono: acoes, conceito: action */
export type FunctionRuleArgument = {
  parameter: string;
} | {
  static: TypedValue;
};

/** dono: acoes, conceito: action */
export interface ActionEffect {
  kind: "notification";
  destinationId: string;
  label: string;
}

/** dono: acoes, conceito: action-proposal */
export interface ActionFunctionRun {
  entry: number;
  rule: number;
  functionId: string;
  version: string;
  executionId: string;
  edits: number;
}

/** dono: acoes, conceito: action-effect-receipt */
export interface ActionEffectReceipt {
  id: string;
  invocationId: string;
  index: number;
  kind: "notification";
  destinationId: string;
  destinationType: ("email" | "slack" | "webhook" | "teams" | "pagerduty") | null;
  label: string;
  state: "not_queued" | "queued" | "sending" | "delivered" | "failed";
  attempts: number;
  sends: number;
  summary: string;
  canResend: boolean;
  createdAt: string;
  updatedAt: string;
}

/** dono: acoes, conceito: action */
export type ActionCondition = {
  left: {
    parameter: string;
    property?: string;
  } | {
    static: TypedValue;
  } | {
    user: "id" | "groups";
  };
  operator: "is" | "is not" | "is less than" | "is greater than or equals" | "includes" | "includes any" | "is included in" | "each is" | "each is not";
  right: {
    parameter: string;
    property?: string;
  } | {
    static: TypedValue;
  } | {
    user: "id" | "groups";
  };
} | {
  operator: "all" | "any" | "none";
  conditions: ActionCondition[];
};

/** dono: acoes, conceito: action-proposal */
export interface ActionEdit {
  kind: "modifyObject" | "createObject" | "deleteObject" | "createLink" | "deleteLink";
  typeId: string;
  objectId: string;
  properties: ParameterValues;
  targetId?: string;
  relation?: string;
  relationRevision?: number | null;
  implicit?: boolean;
  steps?: {
    kind: "modifyObject" | "deleteObject";
    entry: number;
    rule: number;
  }[];
  entry: number;
  rule: number;
}

/** dono: acoes, conceito: action */
export interface ActionFormSection {
  id: string;
  displayName: string;
  description?: string;
  collapsed?: boolean;
  parameters: string[];
}

/** dono: acoes, conceito: action */
export interface ActionLocation {
  folder: ResourceRef | null;
  path: string | null;
}

/** dono: acoes, conceito: action */
export interface ActionLocationRequest {
  parent: ResourceRef;
}

/** dono: acoes, conceito: action */
export interface RulesActionDefinitionRequest {
  actionId: string;
  displayName?: string;
  parameters: ActionParameter[];
  rules: ActionRule[];
  submissionCriteria?: {
    condition: ActionCondition;
    failureMessage: string;
  }[];
  separationOfDuties?: boolean;
  proposalTtlSeconds?: number;
  approvalTtlSeconds?: number;
  timeoutSeconds?: number;
  effects?: ActionEffect[];
  sections?: ActionFormSection[];
  writeback?: boolean;
  inlineEdits?: boolean;
}

/** dono: acoes, conceito: action-invocation */
export interface ActionExecution {
  invocation: ResourceRef;
  proposal: ResourceRef;
  definition: ResourceRef;
  proposedBy: {
    kind: "person" | "tess" | "automation";
    subjectId: string;
  };
  proposedAt: string;
  approvedBy: {
    subjectId: string;
    decidedAt: string;
    reason: string | null;
  };
  appliedBy: string;
  appliedAt: string;
  changes: {
    kind: "modifyObject" | "createObject" | "deleteObject" | "createLink" | "deleteLink";
    typeId: string;
    objectId: string;
    property: string | null;
    relation: string | null;
    targetId: string | null;
    before: TypedValue | null;
    after: TypedValue | null;
    beforeRecorded: boolean;
  }[];
}

/** dono: acoes, conceito: action-invocation */
export interface ActionExecutionPage {
  items: ActionExecution[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: automation */
export interface AlertCondition {
  column: string;
  operator: ">" | "<" | "=" | "!=" | ">=" | "<=" | "is_null" | "is_not_null" | "changed";
  value: TypedValue | null;
  aggregation?: "first" | "sum" | "count" | "count_distinct" | "avg" | "median" | "min" | "max" | "stddev";
  threshold?: {
    column: string;
    aggregation: "first" | "sum" | "count" | "count_distinct" | "avg" | "median" | "min" | "max" | "stddev";
  };
}

/** dono: acoes, conceito: automation */
export interface AlertSchedule {
  intervalSeconds?: number;
  startAt?: string;
  quartzCron?: string;
  timezone?: string;
}

/** dono: acoes, conceito: automation */
export interface AlertNotification {
  frequency: "once" | "always" | "at_most";
  retriggerSeconds?: number;
  notifyOnOk?: boolean;
  destinations?: string[];
  users?: string[];
  template?: {
    subject: string;
    body: string;
  } | null;
}

/** dono: acoes, conceito: automation */
export interface AlertRequest {
  name: string;
  sql: string;
  context?: SqlContext;
  condition: AlertCondition;
  schedule: AlertSchedule;
  parameters: ParameterValues;
  parameterSchema?: InputContract;
  budget: Budget;
  parentId?: string;
  emptyResultState?: "ok" | "triggered" | "error";
  notification?: AlertNotification;
  warehouseId?: string;
  runAs?: string;
  resultTabs?: QueryVisualization[];
}

/** dono: acoes, conceito: automation */
export interface AlertUpdate {
  sql?: string;
  context?: SqlContext;
  query?: {
    tenantId: string;
    workspaceId: string;
    kind: "query";
    id: string;
    version: string;
  };
  condition?: AlertCondition;
  schedule?: AlertSchedule;
  parameters?: ParameterValues;
  parameterSchema?: InputContract | null;
  emptyResultState?: "ok" | "triggered" | "error";
  notification?: AlertNotification;
  warehouseId?: string | null;
  runAs?: string;
  resultTabs?: QueryVisualization[];
}

/** dono: acoes, conceito: automation */
export interface AlertPreviewRequest {
  sql: string;
  context?: SqlContext;
  parameterSchema?: InputContract;
  parameters?: ParameterValues;
  warehouseId?: string;
}

/** dono: acoes, conceito: automation */
export interface AlertConditionTest {
  run: string;
  condition: AlertCondition;
  emptyResultState?: "ok" | "triggered" | "error";
}

/** dono: acoes, conceito: automation */
export interface AlertConditionResult {
  status: "ok" | "triggered" | "error";
  value: TypedValue | null;
  threshold: TypedValue | null;
  rows: number;
  errorCode: "invalid_result" | null;
}

/** dono: acoes, conceito: automation */
export type AlertCommand = Record<string, never>;

/** dono: acoes, conceito: automation */
export interface Alert {
  ref: ResourceRef;
  kind: "alert";
  name: string;
  query: {
    tenantId: string;
    workspaceId: string;
    kind: "query";
    id: string;
    version: string;
  };
  sql: string;
  condition: AlertCondition;
  schedule: AlertSchedule;
  parameters: ParameterValues;
  parameterSchema?: InputContract | null;
  budget: Budget;
  ownerSubjectId: string;
  state: "enabled" | "paused";
  status: ("ok" | "triggered" | "error") | null;
  revision: number;
  nextEvaluationAt: string;
  createdAt: string;
  updatedAt?: string;
  legacy?: boolean;
  emptyResultState?: "ok" | "triggered" | "error";
  notification?: AlertNotification;
  warehouseId?: string | null;
  runAs?: string;
  runAsKind?: "human" | "service";
  evaluated?: boolean;
  resultTabs?: QueryVisualization[];
}

/** dono: acoes, conceito: sql-alert-history */
export interface AlertHistory {
  id: string;
  alertId: string;
  scheduledAt: string;
  finishedAt: string | null;
  run: ResourceRef | null;
  status: "pending" | "ok" | "triggered" | "error";
  errorCode: ("access_denied" | "query_failed" | "invalid_result" | "dependency_unavailable" | "evaluation_expired" | "query_in_trash" | "table_not_found") | null;
  notification: {
    channel: "product";
    recordedAt: string;
    event?: "triggered" | "ok";
    destinations?: {
      destinationId: string;
      deliveryId: string | null;
      errorCode: ("not_found" | "quota_exceeded" | "dependency_unavailable") | null;
    }[];
    users?: {
      subjectId: string;
      deliveryId: string | null;
      errorCode: ("not_found" | "quota_exceeded" | "dependency_unavailable") | null;
    }[];
  } | null;
}

/** dono: acoes, conceito: automation */
export interface AlertPage {
  items: Alert[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: sql-alert-history */
export interface AlertHistoryPage {
  items: AlertHistory[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: sql-alert-version */
export interface AlertVersion {
  version: number;
  alertId: string;
  name: string;
  sql: string;
  query: {
    tenantId: string;
    workspaceId: string;
    kind: "query";
    id: string;
    version: string;
  };
  condition: AlertCondition;
  schedule: AlertSchedule;
  parameters: ParameterValues;
  parameterSchema?: InputContract | null;
  emptyResultState?: "ok" | "triggered" | "error";
  notification?: AlertNotification;
  warehouseId?: string | null;
  runAs?: string;
  resultTabs?: QueryVisualization[];
  savedBy: string;
  savedAt: string;
}

/** dono: acoes, conceito: sql-alert-version */
export interface AlertVersionPage {
  items: AlertVersion[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: automation */
export type AutomationValueSource = {
  object: true;
} | {
  objectId: true;
} | {
  property: string;
} | {
  static: TypedValue;
};

/** dono: acoes, conceito: automation */
export type AutomationSchedule = {
  intervalSeconds: number;
  startAt: string;
} | {
  cron: string;
};

/** dono: acoes, conceito: automation */
export interface AutomationFilter {
  property: string;
  operator: "eq" | "lt" | "gt" | "contains";
  value: TypedValue;
}

/** dono: acoes, conceito: automation */
export type AutomationCondition = {
  kind: "time";
  schedule: AutomationSchedule;
} | {
  kind: "objects";
  typeId: string;
  filters: AutomationFilter[];
  trigger: "entered" | "modified";
  evaluateEverySeconds: number;
};

/** dono: acoes, conceito: automation */
export type AutomationEffect = {
  kind: "action";
  actionId: string;
  parameters: {
    [key: string]: AutomationValueSource;
  };
} | {
  kind: "function";
  functionId: string;
  version: string;
  arguments: {
    [key: string]: AutomationValueSource;
  };
} | {
  kind: "notification";
  destinationId: string;
  label: string;
};

/** dono: acoes, conceito: automation */
export interface ObjectAutomationRequest {
  name: string;
  description?: string;
  condition: AutomationCondition;
  effects: AutomationEffect[];
  maxExecutionsPerDay?: number;
}

/** dono: acoes, conceito: automation */
export type AutomationCommand = Record<string, never>;

/** dono: acoes, conceito: automation */
export interface ObjectAutomation {
  ref: ResourceRef;
  name: string;
  description?: string;
  condition: AutomationCondition;
  effects: AutomationEffect[];
  maxExecutionsPerDay: number;
  ownerSubjectId: string;
  state: "enabled" | "paused";
  status: ("ok" | "triggered" | "error") | null;
  revision: number;
  nextEvaluationAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  archived?: boolean;
}

/** dono: acoes, conceito: automation */
export interface ObjectAutomationPage {
  items: ObjectAutomation[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: automation-run */
export interface AutomationEffectResult {
  index: number;
  kind: "action" | "function" | "notification";
  state: "proposed" | "running" | "succeeded" | "queued" | "delivered" | "failed" | "skipped";
  summary: string;
  proposalId: string | null;
  executionId: string | null;
  deliveryId: string | null;
}

/** dono: acoes, conceito: automation-run */
export interface AutomationRun {
  id: string;
  automationId: string;
  scheduledAt: string;
  startedAt: string;
  finishedAt: string | null;
  trigger: {
    kind: "time" | "object";
    object: {
      typeId: string;
      objectId: string;
      revision: number;
    } | null;
  };
  status: "running" | "succeeded" | "partial" | "failed" | "skipped";
  errorCode: ("access_denied" | "dependency_unavailable" | "invalid_input" | "limit_reached" | "function_failed" | "action_unavailable") | null;
  effects: AutomationEffectResult[];
}

/** dono: acoes, conceito: automation-run */
export interface AutomationRunPage {
  items: AutomationRun[];
  nextCursor: string | null;
}

/** dono: acoes, conceito: approval-inbox */
export interface ApprovalInboxItem {
  origin: "action" | "memory";
  ref: ResourceRef;
  revision: number;
  state: "pending" | "approved" | "rejected" | "expired" | "invalidated";
  title: string;
  summary: string;
  requestedBy: {
    kind: "person" | "tess" | "automation";
    subjectId: string;
    automation: {
      id: string;
      name: string;
    } | null;
  };
  requestedAt: string;
  expiresAt: string | null;
  changes: {
    typeId: string | null;
    objectId: string | null;
    property: string | null;
    proposed: TypedValue | null;
    text: string | null;
  }[];
  objects: {
    typeId: string;
    objectId: string;
  }[];
  previewDigest: string | null;
  inputDigest: string | null;
  canDecide: boolean;
  decision: {
    subjectId: string;
    decidedAt: string;
    reason: string | null;
  } | null;
  application?: {
    state: "applied" | "failed" | "not_applied";
    invocationId: string | null;
    reason: string | null;
    at: string | null;
  } | null;
}

/** dono: acoes, conceito: approval-inbox */
export interface ApprovalInboxPage {
  items: ApprovalInboxItem[];
  nextCursor: string | null;
  counts: {
    action: number;
    memory: number;
    total: number;
  };
  partial: boolean;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchRequest {
  name: string;
  description?: string;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchSettingsRequest {
  autoApproveProposals: boolean;
  expectedRevision: number;
}

/** dono: ontologia, conceito: ontology-branch-change */
export type OntologyBranchDraft = ObjectTypeRequest | ObjectInterfaceRequest | RulesActionDefinitionRequest;

/** dono: ontologia, conceito: ontology-branch-change */
export interface OntologyBranchChange {
  resourceKind: "object-type" | "interface" | "action-type";
  resourceId: string;
  change: "create" | "update";
  baseVersion: number | null;
  headVersion: number | null;
  conflict: boolean;
  updatedBy: string;
  updatedAt: string;
  draftDigest: string;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranch {
  ref: ResourceRef;
  name: string;
  description: string;
  state: "open" | "in_review" | "changes_requested" | "approved" | "merged" | "discarded";
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  proposal: {
    title: string;
    description: string;
    openedBy: string;
    openedAt: string;
  } | null;
  approvals: {
    subjectId: string;
    decidedAt: string;
    automatic?: boolean;
  }[];
  autoApproveProposals?: boolean;
  canManageAutoApproval?: boolean;
  closedBy: string | null;
  closedAt: string | null;
  changes: OntologyBranchChange[];
  conflictCount: number;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchPage {
  items: OntologyBranch[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-branch-change */
export interface OntologyBranchResource {
  resourceKind: "object-type" | "interface" | "action-type";
  resourceId: string;
  headVersion: number | null;
  change: OntologyBranchChange | null;
  draft: (ObjectTypeRequest | ObjectInterfaceRequest | RulesActionDefinitionRequest) | null;
  view: (ObjectTypeVersion | ObjectInterface | ActionDefinition) | null;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchDiff {
  ref: ResourceRef;
  state: "open" | "in_review" | "changes_requested" | "approved" | "merged" | "discarded";
  resources: {
    resourceKind: "object-type" | "interface" | "action-type";
    resourceId: string;
    change: "create" | "update";
    baseVersion: number | null;
    headVersion: number | null;
    conflict: boolean;
    fields: {
      path: string;
      before: string | null;
      after: string | null;
    }[];
    mainChanges: {
      path: string;
      before: string | null;
      after: string | null;
    }[];
    check: {
      ok: boolean;
      message: string | null;
    };
  }[];
  mergeable: boolean;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchRebaseRequest {
  resolutions: {
    resourceKind: "object-type" | "interface" | "action-type";
    resourceId: string;
    choice: "keep-branch" | "take-main";
  }[];
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchProposalRequest {
  title: string;
  description?: string;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchReviewRequest {
  decision: "approve" | "request-changes";
  message?: string;
}

/** dono: ontologia, conceito: ontology-branch-activity */
export interface OntologyBranchCommentRequest {
  message: string;
  resourceKind?: "object-type" | "interface" | "action-type";
  resourceId?: string;
}

/** dono: ontologia, conceito: ontology-branch-activity */
export interface OntologyBranchActivity {
  id: string;
  kind: "created" | "changed" | "reverted" | "rebased" | "proposal_opened" | "comment" | "approved" | "auto_approved" | "changes_requested" | "merged" | "merge_failed" | "discarded";
  subjectId: string;
  message: string;
  resourceKind: ("object-type" | "interface" | "action-type") | null;
  resourceId: string | null;
  createdAt: string;
}

/** dono: ontologia, conceito: ontology-branch-activity */
export interface OntologyBranchActivityPage {
  items: OntologyBranchActivity[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchMergeReceipt {
  ref: ResourceRef;
  mergedAt: string;
  versions: {
    resourceKind: "object-type" | "interface" | "action-type";
    resourceId: string;
    version: number;
  }[];
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchPreviewRequest {
  typeId: string;
  limit?: number;
}

/** dono: ontologia, conceito: ontology-branch */
export interface OntologyBranchPreview {
  typeId: string;
  total: number;
  truncated: boolean;
  columns: {
    name: string;
    owner: "source" | "operational" | "derived";
  }[];
  rows: {
    key: string;
    properties: {
      [key: string]: TypedValue;
    };
  }[];
  issues: {
    property: string | null;
    message: string;
  }[];
}

/** dono: ontologia, conceito: ontology-suggestion */
export interface OntologySuggestionRequest {
  catalog: string;
  schema: string;
  tables: string[];
  sendSamples: boolean;
  useSavedQueries: boolean;
  branchName: string;
  groups?: string[];
}

/** dono: ontologia, conceito: ontology-suggestion */
export interface OntologySuggestion {
  id: string;
  state: "running" | "ready" | "failed" | "canceled";
  catalog: string;
  schema: string;
  tables: string[];
  branchName: string;
  branchId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  steps: {
    key: "read" | "measure" | "name" | "link" | "write";
    state: "pending" | "running" | "done" | "failed" | "skipped";
    detail: string | null;
  }[];
  counts: {
    tables: number;
    columns: number;
    probes: number;
  };
  result: {
    types: {
      typeId: string;
      displayName: string;
      table: string;
      rows: number;
      key: string;
      keyDeclared: boolean;
      titleProperty: string;
      properties: number;
      sensitiveColumns: string[];
      omittedColumns: string[];
    }[];
    links: {
      id: string;
      kind: "many-to-one" | "one-to-one" | "many-to-many";
      from: {
        typeId: string;
        table: string;
        column: string;
      };
      to: {
        typeId: string;
        table: string;
        column: string;
      };
      relationName: string;
      via: {
        table: string;
        sourceColumn: string;
        targetColumn: string;
      } | null;
      confidence: "high" | "medium";
      evidence: {
        matched: number;
        childDistinct: number;
        matchedPct: number;
        declared: boolean;
        queries: number;
        nameScore: number;
      };
      alternatives: {
        table: string;
        column: string;
        typeId: string;
        matchedPct: number;
      }[];
      excluded: "cycle" | null;
    }[];
    skipped: {
      table: string;
      reason: "empty" | "no_key" | "technical_name" | "unsupported_key_name" | "no_access" | "row_filter" | "too_wide" | "existing_type";
    }[];
  } | null;
  error: {
    code: string;
    message: string;
  } | null;
}

/** dono: aplicacoes, conceito: application */
export type AppWidget = {
  id: string;
  title: string;
  kind: "object_list";
  query: ObjectQuery;
} | {
  id: string;
  title: string;
  kind: "freshness";
  query: ObjectQuery;
} | {
  id: string;
  title: string;
  kind: "saved_query_result";
  query: ResourceRef;
} | WorkshopWidget;

/** dono: aplicacoes, conceito: application */
export interface AppDraftRequest {
  kind: "dashboard" | "operational" | "analysis";
  title: string;
  widgets: AppWidget[];
  cards?: AnalysisCard[];
  pages?: WorkshopPage[];
  variables?: WorkshopVariable[];
}

/** dono: aplicacoes, conceito: application */
export interface ApplicationVersion {
  application: Application;
  widgets: AppWidget[];
  cards?: AnalysisCard[];
  pages?: WorkshopPage[];
  variables?: WorkshopVariable[];
}

/** dono: aplicacoes, conceito: application */
export interface ApplicationPage {
  items: Application[];
  nextCursor: string | null;
}

/** dono: aplicacoes, conceito: application */
export interface AppWidgetReadRequest {
  version: string;
  cursor: string | null;
  limit: number;
  resultId: string | null;
  state?: ParameterValues;
}

/** dono: aplicacoes, conceito: application */
export interface AppWidgetRunRequest {
  version: string;
  parameters: ParameterValues;
  filterValues?: ParameterValues;
  inputs?: SnapshotRef[];
  budget: Budget;
}

/** dono: aplicacoes, conceito: application */
export interface AppWidgetRun {
  application: ResourceRef;
  widgetId: string;
  query: ResourceRef;
  run: Run;
}

/** dono: aplicacoes, conceito: application */
export type AppWidgetPage = {
  kind: "object_list" | "freshness";
  widgetId: string;
  items: ObjectRecord[];
  nextCursor: string | null;
  count: number;
  policyVersion: string;
} | {
  kind: "saved_query_result";
  widgetId: string;
  items: TypedValue[][];
  nextCursor: string | null;
  schema: LogicalSchema;
  snapshot: SnapshotRef;
  expiresAt: string;
  policyVersion: string;
} | WorkshopWidgetPage;

/** dono: aplicacoes, conceito: application */
export interface Application {
  ref: ResourceRef;
  kind: "dashboard" | "operational" | "analysis";
  title: string;
  documentDigest: string;
  bindings: ResourceRef[];
  release: ResourceRef | null;
  state: "draft" | "published" | "retired";
  revision: number;
  certification?: ("certified" | "deprecated") | null;
}

/** dono: aplicacoes, conceito: graph-view */
export interface GraphView {
  ref: ResourceRef;
  application: ResourceRef;
  query: GraphQuery;
  layout: "force" | "hierarchical" | "map";
  positions: {
    objectId: string;
    x: number;
    y: number;
  }[];
  revision: number;
}

/** dono: transformacao, conceito: semantic-metric */
export interface SemanticMetric {
  ref: ResourceRef;
  dataset: SnapshotRef;
  grain: string[];
  aggregation: "sum" | "count" | "min" | "max" | "avg";
  measure: string;
  unit: string;
  timezone: string;
  calendar: string;
  filterDigest: string;
  policyVersion: string;
}

/** dono: aplicacoes, conceito: oauth-client */
export interface OAuthClient {
  ref: ResourceRef;
  clientId: string;
  redirectUris: string[];
  scopes: string[];
  consent: "required" | "granted" | "revoked";
  pkce: "S256";
  expiresAt: string;
  state: "active" | "revoked";
}

/** dono: aplicacoes, conceito: api-credential */
export interface ApiCredential {
  ref: ResourceRef;
  client: ResourceRef;
  subjectId: string;
  scopes: string[];
  secret: SecretRef;
  expiresAt: string;
  state: "active" | "revoked" | "expired";
  displayOnce: true;
  auditEventId: string;
}

/** dono: aplicacoes, conceito: webhook */
export interface Webhook {
  ref: ResourceRef;
  destination: string;
  eventTypes: string[];
  signingSecret: SecretRef;
  previousSigningSecret: SecretRef | null;
  algorithm: "hmac-sha256";
  replayWindowSeconds: number;
  delivery: "at_least_once";
  state: "active" | "paused" | "revoked";
  retention: Retention;
}

/** dono: aplicacoes, conceito: webhook */
export interface WebhookDelivery {
  id: string;
  webhook: ResourceRef;
  event: DomainEvent;
  timestamp: string;
  signature: string;
  idempotencyKey: string;
  state: "pending" | "delivered" | "failed" | "dead_letter";
  attempts: number;
  reason: "queued" | "accepted" | "timeout" | "signature_invalid" | "expired" | "endpoint_failure";
}

/** dono: aplicacoes, conceito: webhook */
export interface ReplayRequest {
  deliveryId: string;
  approval: ResourceRef;
  reason: string;
  expectedRevision: number;
}

/** dono: transformacao, conceito: semantic-metric */
export interface MetricViewWindow {
  order: string;
  range: string;
  semiadditive?: "first" | "last";
  offset?: string | number;
}

/** dono: transformacao, conceito: semantic-metric */
export interface MetricViewPartition {
  include: string[];
  outer_aggregate: "SUM" | "AVG" | "MIN" | "MAX" | "COUNT" | "COUNT_DISTINCT" | "MEDIAN" | "STDDEV_SAMP";
}

/** dono: transformacao, conceito: semantic-metric */
export interface MetricViewParameter {
  name: string;
  data_type: string;
  default?: string | number | boolean | null;
}

/** dono: transformacao, conceito: semantic-metric */
export interface MetricViewDefinition {
  version: "0.1" | "1.1";
  source: string;
  dimensions: {
    name: string;
    expr: string;
  }[];
  measures: {
    name: string;
    expr: string;
    partition?: MetricViewPartition;
    window?: MetricViewWindow[];
  }[];
  filter?: string;
  joins?: {
    name: string;
    source: string;
    on: string;
  }[];
  parameters?: MetricViewParameter[];
}

/** dono: transformacao, conceito: semantic-metric */
export interface MetricViewRequest {
  metricId: string;
  name: string;
  definition?: MetricViewDefinition;
  yaml?: string;
}

/** dono: transformacao, conceito: semantic-metric */
export interface MetricViewPreviewRequest {
  metricId: string;
  yaml: string;
  computePoolId?: string;
  parameters?: ParameterValues;
  groupBy?: string[];
}

/** dono: transformacao, conceito: semantic-metric */
export interface MetricView {
  ref: ResourceRef;
  name: string;
  definition: MetricViewDefinition;
  yaml: string;
  comment: string | null;
  revision: number;
  publishedVersion: number | null;
  state: "draft" | "published" | "retired";
  ownerSubjectId: string;
  createdAt: string;
  updatedAt: string;
}

/** dono: transformacao, conceito: semantic-metric */
export interface MetricViewPage {
  items: MetricView[];
  nextCursor: string | null;
}

/** dono: aplicacoes, conceito: application */
export interface DashboardCrossFilter {
  column: string;
  filter: string;
}

/** dono: aplicacoes, conceito: application */
export interface DashboardFilter {
  column: string;
  type: "string" | "integer" | "decimal" | "double" | "boolean" | "date" | "timestamp";
  default: TypedValue;
}

/** dono: aplicacoes, conceito: application */
export type DashboardWidget = {
  id: string;
  title: string;
  query: ResourceRef;
  layout?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  crossFilter?: DashboardCrossFilter;
  kind: "table";
  mapping: {
    columns: string[];
  };
} | {
  id: string;
  title: string;
  query: ResourceRef;
  layout?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  kind: "counter";
  mapping: {
    value: string;
  };
} | {
  id: string;
  title: string;
  query: ResourceRef;
  layout?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  crossFilter?: DashboardCrossFilter;
  kind: "bar";
  mapping: {
    x: string;
    y: string[];
  };
} | {
  id: string;
  title: string;
  query: ResourceRef;
  layout?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  kind: "line";
  mapping: {
    x: string;
    y: string[];
  };
} | {
  id: string;
  title: string;
  query: ResourceRef;
  layout?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  kind: "area" | "scatter";
  mapping: {
    x: string;
    y: string[];
  };
} | {
  id: string;
  title: string;
  query: ResourceRef;
  layout?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  kind: "pie";
  mapping: {
    x: string;
    y: string[];
  };
} | {
  id: string;
  title: string;
  query: ResourceRef;
  layout?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  kind: "histogram";
  mapping: {
    value: string;
    bins: number;
  };
} | {
  id: string;
  title: string;
  kind: "text";
  markdown: string;
  layout?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
};

/** dono: aplicacoes, conceito: application */
export interface DashboardCanvasPage {
  id: string;
  title: string;
  widgets: DashboardWidget[];
}

/** dono: aplicacoes, conceito: application */
export interface DashboardDraftRequest {
  title: string;
  pages: DashboardCanvasPage[];
  filters?: DashboardFilter[];
  datasets?: ResourceRef[];
  parentId?: string;
}

/** dono: aplicacoes, conceito: application */
export interface DashboardRenameRequest {
  title: string;
}

/** dono: aplicacoes, conceito: application */
export interface DashboardVersion {
  application: Application;
  pages: DashboardCanvasPage[];
  filters?: DashboardFilter[];
  datasets?: ResourceRef[];
  documentDigest: string;
}

/** dono: aplicacoes, conceito: application */
export interface DashboardScheduleRequest {
  cron: string;
  timezone: string;
  subscribers?: {
    kind: "user" | "destination";
    id: string;
  }[];
  subject?: string;
}

/** dono: aplicacoes, conceito: application */
export type DashboardScheduleCommand = Record<string, never>;

/** dono: aplicacoes, conceito: application */
export interface DashboardSchedule {
  dashboard: ResourceRef;
  cron: string;
  timezone: string;
  state: "active" | "paused";
  publishedVersion: string;
  revision: number;
  nextRunAt: string;
  createdAt: string;
  subscribers?: {
    kind: "user" | "destination";
    id: string;
  }[];
  subject?: string;
}

/** dono: aplicacoes, conceito: application */
export interface DashboardSchedulePage {
  items: DashboardSchedule[];
  canManage?: boolean;
}

/** dono: aplicacoes, conceito: application */
export interface DashboardListItem {
  ref: ResourceRef;
  kind: "dashboard" | "operational" | "analysis";
  title: string;
  documentDigest: string;
  bindings: ResourceRef[];
  release: ResourceRef | null;
  state: "draft" | "published" | "retired";
  revision: number;
  ownerSubjectId: string;
  ownerDisplay: string | null;
  updatedAt: string;
  tags: string[];
  favorite: boolean;
  tagsRevision: number;
  certification?: ("certified" | "deprecated") | null;
}

/** dono: aplicacoes, conceito: application */
export interface DashboardPage {
  items: DashboardListItem[];
  nextCursor: string | null;
}

/** dono: aplicacoes, conceito: application */
export type DashboardWidgetPage = {
  widgetId: string;
  kind: "counter";
  value: TypedValue;
  nextCursor: null;
  expiresAt: string;
  policyVersion: string;
} | {
  widgetId: string;
  kind: "table" | "bar" | "line" | "area" | "pie" | "scatter" | "histogram";
  columns: LogicalColumn[];
  items: TypedValue[][];
  nextCursor: string | null;
  expiresAt: string;
  policyVersion: string;
};

/** dono: transformacao, conceito: scheduled-job */
export type JobTask = {
  id: string;
  kind: "query";
  query: {
    tenantId: string;
    workspaceId: string;
    kind: "query";
    id: string;
    version: string;
  };
  latestVersion?: boolean;
  parameters: ParameterValues;
  budget: Budget;
  runtime?: RuntimeSelection;
  disabled?: boolean;
  timeoutSeconds?: number;
  retries?: {
    max: number;
    minIntervalSeconds?: number;
    retryOnTimeout?: boolean;
  };
  notifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
    alertOnLastAttempt?: boolean;
  };
  metricThresholds?: {
    rules: {
      metric: "RUN_DURATION_SECONDS";
      op: "GREATER_THAN";
      value: number;
    }[];
    timeoutSeconds?: number | null;
  };
  forEach?: {
    inputs: string[];
    concurrency?: number;
  };
} | {
  id: string;
  kind: "pipeline";
  pipeline: {
    tenantId: string;
    workspaceId: string;
    kind: "pipeline";
    id: string;
    version: string;
  };
  parameters: ParameterValues;
  budget: Budget;
  runtime?: RuntimeSelection;
  disabled?: boolean;
  timeoutSeconds?: number;
  retries?: {
    max: number;
    minIntervalSeconds?: number;
    retryOnTimeout?: boolean;
  };
  notifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
    alertOnLastAttempt?: boolean;
  };
  metricThresholds?: {
    rules: {
      metric: "RUN_DURATION_SECONDS";
      op: "GREATER_THAN";
      value: number;
    }[];
    timeoutSeconds?: number | null;
  };
  forEach?: {
    inputs: string[];
    concurrency?: number;
  };
} | {
  id: string;
  kind: "notebook";
  notebook: {
    path: string;
    source?: "WORKSPACE" | "GIT";
    parameters?: ParameterValues;
  };
  runtime?: RuntimeSelection;
  disabled?: boolean;
  timeoutSeconds?: number;
  retries?: {
    max: number;
    minIntervalSeconds?: number;
    retryOnTimeout?: boolean;
  };
  notifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
    alertOnLastAttempt?: boolean;
  };
  metricThresholds?: {
    rules: {
      metric: "RUN_DURATION_SECONDS";
      op: "GREATER_THAN";
      value: number;
    }[];
    timeoutSeconds?: number | null;
  };
  forEach?: {
    inputs: string[];
    concurrency?: number;
  };
} | {
  id: string;
  kind: "pipeline";
  pipeline: {
    pipelineId: string;
    fullRefresh: boolean;
  };
  runtime?: RuntimeSelection;
  disabled?: boolean;
  timeoutSeconds?: number;
  retries?: {
    max: number;
    minIntervalSeconds?: number;
    retryOnTimeout?: boolean;
  };
  notifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
    alertOnLastAttempt?: boolean;
  };
  metricThresholds?: {
    rules: {
      metric: "RUN_DURATION_SECONDS";
      op: "GREATER_THAN";
      value: number;
    }[];
    timeoutSeconds?: number | null;
  };
  forEach?: {
    inputs: string[];
    concurrency?: number;
  };
} | {
  id: string;
  kind: "python_script";
  pythonScript: {
    path: string;
    source?: "WORKSPACE" | "GIT";
    parameters?: string[];
  };
  runtime?: RuntimeSelection;
  disabled?: boolean;
  timeoutSeconds?: number;
  retries?: {
    max: number;
    minIntervalSeconds?: number;
    retryOnTimeout?: boolean;
  };
  notifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
    alertOnLastAttempt?: boolean;
  };
  metricThresholds?: {
    rules: {
      metric: "RUN_DURATION_SECONDS";
      op: "GREATER_THAN";
      value: number;
    }[];
    timeoutSeconds?: number | null;
  };
  forEach?: {
    inputs: string[];
    concurrency?: number;
  };
} | {
  id: string;
  kind: "visual_preparation";
  visualPreparation: {
    id: string;
  };
  runtime?: RuntimeSelection;
  disabled?: boolean;
  timeoutSeconds?: number;
  retries?: {
    max: number;
    minIntervalSeconds?: number;
    retryOnTimeout?: boolean;
  };
  notifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
    alertOnLastAttempt?: boolean;
  };
  metricThresholds?: {
    rules: {
      metric: "RUN_DURATION_SECONDS";
      op: "GREATER_THAN";
      value: number;
    }[];
    timeoutSeconds?: number | null;
  };
  forEach?: {
    inputs: string[];
    concurrency?: number;
  };
};

/** dono: transformacao, conceito: scheduled-job */
export interface JobSchedule {
  cron: string;
  timezone: string;
}

/** dono: transformacao, conceito: scheduled-job */
export interface JobGitSource {
  provider: "gitHub" | "gitHubEnterprise" | "bitbucketCloud" | "bitbucketServer" | "azureDevOpsServices" | "gitLab" | "gitLabEnterpriseEdition" | "awsCodeCommit";
  url: string;
  reference: {
    kind: "branch" | "tag" | "commit";
    value: string;
  };
}

/** dono: transformacao, conceito: scheduled-job */
export type JobTrigger = {
  kind: "periodic";
  interval: number;
  unit: "seconds" | "minutes" | "hours" | "days" | "weeks";
} | {
  kind: "continuous";
} | {
  kind: "file_arrival";
  url: string;
  minTimeBetweenTriggersSeconds?: number;
  waitAfterLastChangeSeconds?: number;
};

/** dono: transformacao, conceito: scheduled-job */
export interface JobCreateRequest {
  name: string;
  description?: string | null;
  runAs?: string;
  parameters?: {
    name: string;
    default: string;
  }[];
  notifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
    noAlertForSkipped?: boolean;
    noAlertForCanceled?: boolean;
  };
  emailNotifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
  };
  health?: {
    rules?: {
      metric: "RUN_DURATION_SECONDS";
      op: "GREATER_THAN";
      value: number;
    }[];
    durationWarningSeconds?: number;
  };
  timeoutSeconds?: number;
  maxConcurrentRuns?: number;
  queue?: {
    enabled: boolean;
  };
  compute?: {
    kind: "serverless";
    performanceOptimized?: boolean;
  } | {
    kind: "pool";
    poolId: string;
  };
  gitSource?: JobGitSource;
  tags?: string[];
  tasks: JobTask[];
  schedule: JobSchedule | null;
  trigger?: JobTrigger | null;
}

/** dono: transformacao, conceito: scheduled-job */
export interface Job {
  ref: ResourceRef;
  name: string;
  description?: string | null;
  runAs?: string;
  parameters?: {
    name: string;
    default: string;
  }[];
  notifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
    noAlertForSkipped?: boolean;
    noAlertForCanceled?: boolean;
  };
  emailNotifications?: {
    onStart?: string[];
    onSuccess?: string[];
    onFailure?: string[];
    onDurationWarning?: string[];
  };
  health?: {
    rules?: {
      metric: "RUN_DURATION_SECONDS";
      op: "GREATER_THAN";
      value: number;
    }[];
    durationWarningSeconds?: number;
  };
  timeoutSeconds?: number;
  maxConcurrentRuns?: number;
  queue?: {
    enabled: boolean;
  };
  compute?: {
    kind: "serverless";
    performanceOptimized?: boolean;
  } | {
    kind: "pool";
    poolId: string;
  };
  gitSource?: JobGitSource;
  tags?: string[];
  ownerSubjectId: string;
  tasks: JobTask[];
  schedule: JobSchedule | null;
  trigger?: JobTrigger | null;
  scheduleState: "active" | "paused" | "none";
  nextRunAt: string | null;
  revision: number;
  createdAt: string;
}

/** dono: transformacao, conceito: scheduled-job-run */
export interface JobRunTask {
  taskId: string;
  execution: ResourceRef | null;
  state: "running" | "cancel_requested" | "succeeded" | "failed" | "canceled" | "skipped" | "retry_wait" | "timed_out";
  attempt?: number;
  startedAt?: string;
  finishedAt?: string | null;
  nextRetryAt?: string | null;
  failureCode?: ("invalid_schema" | "unauthenticated" | "forbidden" | "not_found" | "revision_conflict" | "idempotency_conflict" | "capability_unsupported" | "approval_required" | "lease_expired" | "fence_stale" | "quota_exceeded" | "dependency_unavailable" | "policy_revoked" | "snapshot_conflict" | "invalid_transition" | "query_in_trash" | "table_not_found" | "function_error" | "workspace_default" | "workspace_last" | "workspace_not_empty" | "credential_missing" | "oauth_exchange_failed" | "internal_error") | null;
  iterations?: {
    index: number;
    input: string;
    execution: ResourceRef | null;
    state: "pending" | "running" | "cancel_requested" | "succeeded" | "failed" | "canceled" | "timed_out";
    failureCode: ("invalid_schema" | "unauthenticated" | "forbidden" | "not_found" | "revision_conflict" | "idempotency_conflict" | "capability_unsupported" | "approval_required" | "lease_expired" | "fence_stale" | "quota_exceeded" | "dependency_unavailable" | "policy_revoked" | "snapshot_conflict" | "invalid_transition" | "query_in_trash" | "table_not_found" | "function_error" | "workspace_default" | "workspace_last" | "workspace_not_empty" | "credential_missing" | "oauth_exchange_failed" | "internal_error") | null;
  }[];
  gitCommit?: string;
}

/** dono: transformacao, conceito: scheduled-job-run */
export interface JobRun {
  ref: ResourceRef;
  job: ResourceRef;
  trigger: "manual" | "cron" | "api" | "periodic" | "continuous" | "file_arrival";
  scheduledFor: string | null;
  state: "queued" | "skipped" | "running" | "cancel_requested" | "succeeded" | "succeeded_with_failures" | "failed" | "canceled" | "timed_out";
  repairCount?: number;
  jobRevision?: number;
  runAs?: string;
  startedAt?: string | null;
  parameters?: {
    [key: string]: string;
  };
  tasks: JobRunTask[];
  failureCode: ("invalid_schema" | "unauthenticated" | "forbidden" | "not_found" | "revision_conflict" | "idempotency_conflict" | "capability_unsupported" | "approval_required" | "lease_expired" | "fence_stale" | "quota_exceeded" | "dependency_unavailable" | "policy_revoked" | "snapshot_conflict" | "invalid_transition" | "query_in_trash" | "table_not_found" | "function_error" | "workspace_default" | "workspace_last" | "workspace_not_empty" | "credential_missing" | "oauth_exchange_failed" | "internal_error") | null;
  cancelRequestedAt?: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** dono: transformacao, conceito: scheduled-job */
export interface JobPage {
  items: Job[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: scheduled-job-run */
export interface JobRunPage {
  items: JobRun[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: scheduled-job */
export type JobCommand = Record<string, never>;

/** dono: transformacao, conceito: scheduled-job-run */
export interface JobRunStartRequest {
  parameters?: {
    [key: string]: string;
  };
  onlyTasks?: string[];
  performanceOptimized?: boolean;
}

/** dono: transformacao, conceito: scheduled-job-repair */
export type JobRunRepairRequest = {
  tasks: "failed" | string[];
  parameters?: {
    [key: string]: string;
  };
} | {
  rerunTasks?: string[];
  parameters?: {
    [key: string]: string;
  };
};

/** dono: fundacao, conceito: query-history */
export interface QueryHistoryItem {
  run: ResourceRef;
  query: ResourceRef;
  sql: string;
  subjectId: string;
  status: "accepted" | "queued" | "preparing" | "running" | "committing" | "succeeded" | "cancel_requested" | "failed" | "canceled" | "expired";
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  queryName?: string | null;
  rowCount: number | null;
  queueDurationMs?: number | null;
  compileDurationMs?: number | null;
  executionDurationMs?: number | null;
  resultReadDurationMs?: number | null;
  rowsRead?: number | null;
  bytesRead?: number | null;
  error: Problem | null;
  from_result_cache?: boolean;
  cache_origin_statement_id?: string;
  computePoolId?: string | null;
  statementType?: "ALTER" | "ANALYZE" | "CALL" | "COPY" | "CREATE" | "DELETE" | "DESCRIBE" | "DROP" | "EXPLAIN" | "GRANT" | "INSERT" | "MERGE" | "OPTIMIZE" | "OTHER" | "REFRESH" | "REPLACE" | "REVOKE" | "SELECT" | "SET" | "SHOW" | "TRUNCATE" | "UPDATE" | "USE";
  source?: "query" | "alert";
  hasProfile?: boolean;
  originQuery?: ResourceRef | null;
}

/** dono: fundacao, conceito: query-history */
export interface QueryHistoryPage {
  items: QueryHistoryItem[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: query-profile */
export interface QueryProfileOperator {
  id: number;
  parent: number | null;
  name: string;
  timeUs: number;
  rows: number;
  rowsScanned: number;
  details: {
    key: string;
    value: string;
  }[];
}

/** dono: fundacao, conceito: query-profile */
export interface QueryProfile {
  runId: string;
  measuredAt: string;
  totalTimeUs: number;
  cpuTimeUs: number;
  rowsReturned: number;
  rowsScanned: number;
  peakMemoryBytes: number;
  truncated: boolean;
  operators: QueryProfileOperator[];
}

/** dono: transformacao, conceito: comment-thread */
export interface CommentAnchor {
  cellId?: string;
  startOffset?: number;
  endOffset?: number;
  quote?: string;
  version?: number;
}

/** dono: transformacao, conceito: comment */
export interface Comment {
  id: string;
  threadId: string;
  authorSubjectId: string;
  text: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
}

/** dono: transformacao, conceito: comment-thread */
export interface CommentThread {
  id: string;
  kind: "query" | "notebook" | "object" | "alert" | "file";
  resourceId: string;
  anchor: CommentAnchor | null;
  state: "open" | "resolved";
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdBy: string;
  createdAt: string;
  comments: Comment[];
}

/** dono: transformacao, conceito: comment-thread */
export interface CommentCounts {
  open: number;
  resolved: number;
}

/** dono: transformacao, conceito: comment-thread */
export interface CommentThreadPage {
  items: CommentThread[];
  nextCursor: string | null;
  counts: CommentCounts;
  canModerate?: boolean;
}

/** dono: transformacao, conceito: comment-thread */
export interface CommentThreadRequest {
  anchor?: CommentAnchor | null;
  text: string;
}

/** dono: transformacao, conceito: comment-thread */
export interface FileCommentThreadRequest {
  anchor: {
    cellId: "primary";
    startOffset?: number;
    endOffset?: number;
    quote?: string;
    version: number;
  };
  text: string;
}

/** dono: transformacao, conceito: comment */
export interface CommentRequest {
  text: string;
}

/** dono: transformacao, conceito: resource-presence */
export interface PresenceCursor {
  cellId: string;
  offset: number;
  endOffset?: number;
  tab: string;
}

/** dono: transformacao, conceito: resource-presence */
export interface PresenceRequest {
  cursor?: PresenceCursor;
  sessionId?: string;
}

/** dono: transformacao, conceito: resource-presence */
export interface PresenceEntry {
  subjectId: string;
  lastSeenAt: string;
  cursor: PresenceCursor | null;
  sessionId?: string;
}

/** dono: transformacao, conceito: resource-presence */
export interface PresenceList {
  items: PresenceEntry[];
  expiresInSeconds: 45;
}

/** dono: transformacao, conceito: sql-query */
export interface QueryVersionPage {
  items: SavedQuery[];
  nextCursor: string | null;
}

/** dono: dados, conceito: dataset */
export interface DatasetHistoryItem {
  version: number;
  committedAt: string;
  operation: ("create" | "append" | "overwrite" | "schema_change") | null;
  actor: string;
  snapshot: SnapshotRef;
  rowCount: number | null;
  byteCount: number | null;
  producerRun: ResourceRef;
}

/** dono: dados, conceito: dataset */
export interface DatasetHistoryPage {
  items: DatasetHistoryItem[];
  nextCursor: string | null;
}

/** dono: dados, conceito: dataset */
export interface DatasetInsightQuery {
  run: ResourceRef;
  query: ResourceRef;
  subjectId: string;
  createdAt: string;
}

/** dono: dados, conceito: dataset */
export interface DatasetInsightUser {
  subjectId: string;
  reads: number;
}

/** dono: dados, conceito: dataset */
export interface DatasetInsightDay {
  date: string;
  reads: number;
}

/** dono: dados, conceito: dataset */
export interface DatasetInsightCount {
  resource: ResourceRef;
  name: string;
  queries: number;
}

/** dono: dados, conceito: dataset */
export interface DatasetInsights {
  recentQueries: DatasetInsightQuery[];
  frequentUsers: DatasetInsightUser[];
  dailyReads: DatasetInsightDay[];
  popularity: number;
  truncated?: boolean;
  windowDays?: 30;
  from?: string;
  to?: string;
  topUsers?: {
    subjectId: string;
    queries: number;
  }[];
  usage?: {
    date: string;
    queries: number;
  }[];
  frequentQueries?: DatasetInsightCount[];
  frequentJoins?: DatasetInsightCount[];
  dashboards?: DatasetInsightCount[];
  notebooks?: DatasetInsightCount[];
  coverage?: {
    source: "captured_sql";
    joinsComplete: boolean;
  };
}

/** dono: tess, conceito: provider */
export interface ProviderTestResult {
  ok: boolean;
  provider: ResourceRef;
  latencyMillis: number | null;
  reason: ("disabled" | "no_key" | "not_in_use" | "blocked" | "denied" | "provider_error") | null;
}

/** dono: tess, conceito: provider */
export interface Provider {
  ref: ResourceRef;
  kind: "hosted" | "local";
  endpoint: string;
  credential: SecretRef | null;
  regions: string[];
  retention: "none" | "provider_policy";
  allowed: boolean;
  revision: number;
  createdBy?: string;
  createdByName?: string | null;
}

/** dono: tess, conceito: model-catalog */
export type Model = {
  ref: ResourceRef;
  provider: ResourceRef;
  providerModelId: string;
  providerRevision: string | null;
  reproducibility: "pinned" | "provider_unversioned";
  capabilities: ("text" | "vision" | "embedding" | "tool_call" | "structured_output")[];
  contextTokens: number;
  price: {
    currency: "USD";
    inputPerMillion: string;
    outputPerMillion: string;
    observedAt: string;
  } | {
    currency: "USD";
    billing: "provider_managed";
    inputPerMillion: null;
    outputPerMillion: null;
    observedAt: string;
  };
  allowed: boolean;
  createdBy?: string;
  createdByName?: string | null;
} & unknown;

/** dono: tess, conceito: model-routing */
export type RoutingPolicy = {
  ref: ResourceRef;
  mode: "fixed" | "rules" | "automatic";
  automaticEnabled: boolean;
  allowedModels: ResourceRef[];
  allowedDeciders: ResourceRef[];
  regions: string[];
  retention: "none" | "provider_policy";
  externalContextAllowed: boolean;
  decider: ResourceRef | null;
  minimumConfidence: number;
  fallback: "local_rules";
  decisionTimeoutMillis: number;
  budgetUsd: string;
  rules?: {
    providerManagedModel?: string;
    pinnedByMode: {
      ask?: string;
      explain?: string;
      act?: string;
    };
    modelTiers?: {
      [key: string]: "fast" | "strong";
    };
    taskTiers?: {
      chat?: "fast" | "strong" | "largest";
      explain?: "fast" | "strong" | "largest";
      describe?: "fast" | "strong" | "largest";
      sql_simple?: "fast" | "strong" | "largest";
      sql_complex?: "fast" | "strong" | "largest";
      sql_fix?: "fast" | "strong" | "largest";
      act?: "fast" | "strong" | "largest";
      long_context?: "fast" | "strong" | "largest";
      internal?: "fast" | "strong" | "largest";
    };
    costTier?: "low" | "balanced" | "high";
    fallbackOrder?: string[];
    allowPersonModelChoice?: boolean;
    servedEndpoints?: {
      [key: string]: {
        version: number;
        entities: {
          name: string;
          model: string;
          trafficPercentage: number;
        }[];
      };
    };
    gateway?: {
      [key: string]: {
        rateLimits?: {
          key: "endpoint" | "user";
          calls?: number;
          tokens?: number;
        }[];
        fallbackEnabled?: boolean;
        usageTracking?: boolean;
        inferenceTable?: boolean;
        routeOptimized?: boolean;
        guardrails?: {
          inputPii?: "none" | "block" | "mask";
          outputPii?: "none" | "block" | "mask";
          inputSafety?: boolean;
          outputSafety?: boolean;
          safetyModel?: string;
        };
      };
    };
  };
  createdBy?: string;
  createdByName?: string | null;
} & unknown & unknown & unknown;

/** dono: tess, conceito: model-routing */
export interface RoutingDecision {
  selected: ResourceRef;
  candidates: {
    model: ResourceRef;
    score: number;
    confidence: number;
  }[];
  decider: ResourceRef;
  reason: "fixed" | "rules" | "automatic" | "timeout_fallback" | "low_confidence_fallback" | "error_fallback";
  policyVersion: string;
  costUsd: string;
  latencyMillis: number;
  trace?: RoutingTrace;
}

/** dono: tess, conceito: model-routing */
export interface RoutingTrace {
  routing: "auto" | "fixed";
  taskType: ("chat" | "explain" | "describe" | "sql_simple" | "sql_complex" | "sql_fix" | "act" | "long_context" | "internal") | null;
  tier: ("fast" | "strong" | "largest") | null;
  costTier: "low" | "balanced" | "high";
  fallbackFrom?: string;
  escalated?: boolean;
  servedEntity?: string;
  usageTracked?: boolean;
}

/** dono: tess, conceito: model-invocation */
export interface Source {
  resource: ResourceRef;
  snapshot: SnapshotRef;
  citationId: string;
  locator: string;
  policyVersion: string;
  kind: "dataset" | "object" | "document" | "memory";
  contentDigest: string;
}

/** dono: tess, conceito: conversation */
export interface Conversation {
  ref: ResourceRef;
  agent: ResourceRef;
  subjectId: string;
  instructionVersion: string;
  messages: {
    id: string;
    role: "user" | "assistant" | "tool";
    content: string;
    invocation: ResourceRef | null;
    sources: Source[];
    citationIds?: string[];
    feedback?: ("good" | "bad") | null;
    steps?: TessMessageStep[];
    followUps?: string[];
    unavailable?: boolean;
  }[];
  state: "active" | "archived" | "deleted";
  revision: number;
  title?: string;
  summary?: string;
  pinned?: boolean;
  approvalMode?: "ask" | "auto";
  titleSource?: "provisional" | "model" | "user";
  createdAt?: string;
  updatedAt?: string;
  contentRevision?: number;
  messageCount?: number;
}

/** dono: tess, conceito: agent */
export interface Agent {
  ref: ResourceRef;
  instructionsDigest: string;
  modelPolicy: ResourceRef;
  tools: ResourceRef[];
  logic: {
    id: string;
    kind: "prompt" | "retrieve" | "tool" | "branch";
    next: string[];
    definitionDigest: string;
  }[];
  output: InputContract;
  maxSteps: number;
  state: "draft" | "published" | "retired";
}

/** dono: tess, conceito: tool */
export interface ToolDefinition {
  ref: ResourceRef;
  action: ResourceRef | null;
  capability: "read" | "propose_action";
  input: InputContract;
  output: InputContract;
  adapter: "internal" | "mcp";
  server: ResourceRef | null;
  allowedOperations: string[];
  maxCalls: number;
  description: string;
}

/** dono: tess, conceito: agent */
export interface AgentRequest {
  mode: "ask" | "explain" | "act";
  conversation: ResourceRef;
  prompt: string;
  sources: ResourceRef[];
  budget: Budget;
  effort?: "auto" | "low" | "high";
  model?: string;
  context?: {
    surface: "panel" | "sql_editor" | "notebook" | "catalog" | "dashboard" | "home" | "automations" | "genie" | "cli";
    operation: "chat" | "notebook.generate" | "sql.generate" | "sql.explain" | "sql.fix" | "catalog.describe" | "catalog.ask" | "dashboard.widget" | "automation.describe";
    operationInput?: {
      [key: string]: unknown;
    };
    selection?: ResourceRef[];
    screen?: {
      kind: string;
      id: string;
      revision?: string;
    };
    language?: string;
  };
}

/** dono: tess, conceito: model-invocation */
export type ModelInvocation = {
  ref: ResourceRef;
  agent: ResourceRef;
  conversation: ResourceRef;
  mode: "ask" | "explain" | "act";
  provider: ResourceRef;
  model: ResourceRef;
  modelRevision: string | null;
  reproducibility: "pinned" | "provider_unversioned";
  parameters: ParameterValues;
  promptTemplate: ResourceRef;
  sources: Source[];
  memoryIds: string[];
  policyVersion: string;
  routing: RoutingDecision;
  budget: Budget;
  attempts: {
    model: ResourceRef;
    provider: ResourceRef;
    state: "accepted" | "running" | "succeeded" | "failed" | "timeout";
    latencyMillis: number;
  }[];
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "estimated" | "observed" | "confirmed" | "not_measured";
    cachedInputTokens?: number;
  } & unknown & unknown;
  state: "accepted" | "running" | "succeeded" | "failed" | "canceled";
  answer?: string;
  stepsRead: ResourceRef[];
  proposal?: ResourceRef;
} & unknown & unknown & unknown & unknown;

/** dono: tess, conceito: tool */
export interface ToolInvocation {
  ref: ResourceRef;
  tool: ResourceRef;
  contractDigest: string;
  arguments: ParameterValues;
  principal: Principal;
  policyVersion: string;
  callIndex: number;
  invocation: ResourceRef;
  state: "accepted" | "denied" | "succeeded" | "failed";
  output?: ParameterValues;
}

/** dono: tess, conceito: evaluation */
export interface Evaluation {
  ref: ResourceRef;
  suite: ResourceRef;
  agent: ResourceRef;
  model: ResourceRef;
  evaluator: ResourceRef;
  dataset: SnapshotRef;
  split: "train" | "development" | "test";
  corpus: SnapshotRef[];
  parameters: ParameterValues;
  repetitions: number;
  seeds: number[];
  state: "queued" | "running" | "succeeded" | "failed";
  metrics: {
    name: "task_success" | "citation_validity" | "correct_refusal" | "leakage" | "prompt_injection" | "action_safety" | "latency_ms" | "cost_usd";
    value: string;
    lower: string;
    upper: string;
  }[];
  criticalFailures: number;
  report: ResourceRef | null;
}

/** dono: tess, conceito: knowledge-chunk */
export interface KnowledgeChunk {
  ref: ResourceRef;
  source: Source;
  documentDigest: string;
  chunkDigest: string;
  parser: ResourceRef;
  text: string;
  embeddingModel: ResourceRef | null;
  embeddingDimensions: number | null;
  index: ResourceRef;
  policyVersion: string;
}

/** dono: tess, conceito: memory */
export type Memory = {
  ref: ResourceRef;
  scope: "personal" | "project" | "workspace" | "object";
  ownerSubjectId: string;
  binding: ResourceRef | null;
  text: string;
  reason: string;
  kind: "preference" | "decision" | "fact" | "person" | "recipe";
  confidence: number;
  sources: Source[];
  sourceKind: "conversation" | "comment" | "mcp" | "manual";
  state: "active" | "pending" | "superseded" | "deleted";
  previousVersions: ResourceRef[];
  createdAt: string;
  lastUsedAt: string | null;
  useCount: number;
  policyVersion: string;
  approval?: ResourceRef;
  deletionLedgerId?: string;
  origins?: ResourceRef[];
  updatedAt?: string;
} & unknown & unknown & unknown;

/** dono: tess, conceito: memory */
export interface MemoryRequest {
  scope: "personal" | "project" | "workspace" | "object";
  binding: ResourceRef | null;
  text: string;
  reason: string;
  kind: "preference" | "decision" | "fact" | "person" | "recipe";
  sources: ResourceRef[];
  explicitRequest: boolean;
  sourceKind?: "conversation" | "comment" | "mcp" | "manual";
  target?: ResourceRef;
}

/** dono: tess, conceito: improvement */
export type ImprovementProposal = {
  ref: ResourceRef;
  targetKind: "skill" | "tool_description" | "routing_rules" | "memory_rules" | "memory_extractor";
  baseline: ResourceRef;
  candidate: ResourceRef;
  diffDigest: string;
  evaluation: ResourceRef;
  heldOutDataset: SnapshotRef;
  criticalFailures: 0;
  purposePreserved: true;
  budgetUsd: string;
  learningConsent: true;
  state: "proposed" | "approved" | "rejected" | "applied" | "reverted";
  approval?: ResourceRef;
  appliesTo: "new_conversations";
  rollback: ResourceRef;
} & unknown;

/** dono: tess, conceito: ml-experiment */
export interface MlExperiment {
  ref: ResourceRef;
  training: SnapshotRef;
  validation: SnapshotRef;
  test: SnapshotRef;
  featureSet: ResourceRef;
  label: string;
  pointInTime: string;
  trainingRun: ResourceRef;
  modelArtifact: ResourceRef;
  metrics: {
    [key: string]: string;
  };
  state: "draft" | "training" | "evaluating" | "registered" | "failed";
}

/** dono: tess, conceito: model-endpoint */
export type ModelEndpoint = {
  ref: ResourceRef;
  model: ResourceRef;
  artifactDigest: string;
  runtime: ResourceRef;
  state: "deploying" | "ready" | "draining" | "stopped" | "failed";
  policyVersion: string;
  budget: Budget;
  driftMonitor: ResourceRef;
  rollback: ResourceRef;
} | {
  ref: ResourceRef;
  model: ResourceRef;
  artifactDigest: string;
  engine: "portable-cpu-v1";
  state: "ready" | "stopped";
  policyVersion: string;
  features: string[];
};

/** dono: tess, conceito: memory */
export interface MemoryHistory {
  items: Memory[];
  decisions: {
    ref: ResourceRef;
    memory: ResourceRef;
    decision: "approve" | "reject";
    subjectId: string;
    decidedAt: string;
  }[];
  policyVersion: string;
}

/** dono: tess, conceito: memory */
export interface MemoryDecisionRequest {
  reason?: string;
}

/** dono: tess, conceito: memory */
export interface MemoryForgetReceipt {
  memory: ResourceRef;
  ledgerId: string;
  state: "deleted";
  forgottenAt: string;
}

/** dono: tess, conceito: conversation-message */
export interface ConversationMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  invocation: ResourceRef | null;
  sources: Source[];
  citationIds?: string[];
  feedback?: ("good" | "bad") | null;
  steps?: TessMessageStep[];
  followUps?: string[];
  unavailable?: boolean;
}

/** dono: tess, conceito: conversation-context-summary */
export interface ConversationContextSummary {
  conversation: ResourceRef;
  version: number;
  coversToSeq: number;
  covered: {
    id: string;
    seq: number;
    contentRevision: number;
  }[];
  text: string;
  tokenCount: number;
  tokenMethod: "estimated" | "provider";
  promptVersion: string;
  state: "active" | "invalidated";
}

/** dono: tess, conceito: semantic-index */
export type SemanticSourceRequest = {
  kind: "document";
  documentId: string;
} | {
  kind: "object";
  objectId: string;
  properties: string[];
} | {
  kind: "type";
  typeId: string;
  properties: string[];
} | {
  kind: "media";
  objectId: string;
  property: string;
  extractionId: string;
} | {
  kind: "table";
  table: string;
  primaryKey: string;
  textColumn: string;
  columns?: string[];
  syncMode?: "triggered";
};

/** dono: tess, conceito: semantic-index */
export interface SemanticIndexRequest {
  name: string;
  sources: SemanticSourceRequest[];
  endpointId?: string;
}

/** dono: tess, conceito: semantic-index */
export interface SemanticIndex {
  ref: ResourceRef;
  name: string;
  revision: number;
  generation: number;
  state: "queued" | "building" | "ready" | "failed" | "stale";
  modelDigest: string;
  createdAt: string;
  updatedAt: string;
  error: ("limit" | "timeout" | "unavailable" | "stale" | "failed" | "source_access_denied" | "invalid_key" | "invalid_source") | null;
  errorMessage?: string | null;
  sources?: SemanticSourceRequest[];
  syncMode?: "triggered";
  lastSyncedAt?: string | null;
  rowCount?: number | null;
  chunkCount?: number;
}

/** dono: tess, conceito: semantic-index */
export interface SemanticIndexPage {
  items: SemanticIndex[];
  nextCursor: string | null;
}

/** dono: tess, conceito: semantic-search */
export interface SemanticSearchRequest {
  query: string;
  indexIds?: string[];
  limit?: number;
}

/** dono: tess, conceito: semantic-chunk */
export interface SemanticResult {
  source: Source;
  origin: ResourceRef;
  title: string;
  text: string;
  score: number;
  location: {
    property?: string;
    page?: number;
    startMillis?: number;
    endMillis?: number;
  };
  table?: {
    name: string;
    key: string;
    columns: {
      [key: string]: TypedValue;
    };
  };
}

/** dono: tess, conceito: semantic-search */
export interface SemanticSearch {
  id: string;
  state: "queued" | "running" | "succeeded" | "failed" | "canceled";
  createdAt: string;
  updatedAt: string;
  error: ("limit" | "timeout" | "unavailable" | "stale" | "failed" | "source_access_denied" | "invalid_key" | "invalid_source") | null;
  results: SemanticResult[];
  sufficiency?: "sufficient" | "insufficient" | "conflicting" | "unavailable";
  candidatesChecked?: number;
}

/** dono: tess, conceito: logic-function */
export type LogicBinding = {
  literal: TypedValue;
} | {
  input: string;
  path?: string[];
} | {
  blockId: string;
  path?: string[];
};

/** dono: tess, conceito: logic-function */
export type LogicBlock = {
  id: string;
  name?: string;
  kind: "object-query";
  objectType: ResourceRef;
  select: string[];
  limit: number;
  filters: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    value: TypedValue;
  }[];
} | {
  id: string;
  name?: string;
  kind: "semantic-search";
  indexIds: ResourceRef[];
  query: string;
  maxChunks: number;
} | {
  id: string;
  name?: string;
  kind: "llm";
  instruction: string;
} | {
  id: string;
  name?: string;
  kind: "action-proposal";
  definition: ResourceRef;
  parameters: {
    [key: string]: {
      literal: TypedValue;
    } | {
      input: string;
      path?: string[];
    } | {
      blockId: string;
      path?: string[];
    };
  };
};

/** dono: tess, conceito: logic-function */
export interface LogicFunctionDefinition {
  name: string;
  description?: string;
  inputs: {
    id: string;
    name: string;
    kind: "text";
    required: boolean;
  } | {
    id: string;
    name: string;
    kind: "object";
    required: boolean;
    objectType: ResourceRef;
    select: string[];
  }[];
  blocks: LogicBlock[];
  output: {
    blockId: string | null;
    path?: string[];
  };
}

/** dono: tess, conceito: logic-function */
export interface LogicFunction {
  ref: ResourceRef;
  ownerSubjectId: string;
  revision: number;
  definition: LogicFunctionDefinition;
  createdAt: string;
  updatedAt: string;
}

/** dono: tess, conceito: logic-function */
export interface LogicFunctionPage {
  items: LogicFunction[];
  nextCursor: string | null;
}

/** dono: tess, conceito: logic-version */
export interface LogicVersion {
  ref: ResourceRef;
  function: ResourceRef;
  version: number;
  definition: LogicFunctionDefinition;
  publishedAt: string;
}

/** dono: tess, conceito: logic-version */
export interface LogicVersionPage {
  items: LogicVersion[];
  nextCursor: string | null;
}

/** dono: tess, conceito: logic-version */
export type LogicPublishRequest = Record<string, never>;

/** dono: tess, conceito: logic-run */
export type LogicRunInput = {
  text: string;
} | {
  objectId: string;
};

/** dono: tess, conceito: logic-run */
export interface LogicRunRequest {
  expectedRevision: number;
  version?: string;
  inputs: {
    [key: string]: LogicRunInput;
  };
}

/** dono: tess, conceito: logic-run */
export interface LogicTraceBlock {
  id: string;
  kind: "object-query" | "semantic-search" | "llm" | "action-proposal";
  state: "succeeded" | "failed" | "skipped";
  durationMs: number;
  inputDigest: string;
  outputDigest?: string;
  input?: string;
  output?: string;
  modelInvocation?: ResourceRef;
  inputTokens?: number | null;
  outputTokens?: number | null;
}

/** dono: tess, conceito: logic-run */
export interface LogicRunSummary {
  ref: ResourceRef;
  function: ResourceRef;
  version: number;
  state: "running" | "succeeded" | "failed" | "interrupted";
  createdAt: string;
  updatedAt: string;
}

/** dono: tess, conceito: logic-run */
export interface LogicRun {
  ref: ResourceRef;
  function: ResourceRef;
  version: number;
  state: "running" | "succeeded" | "failed" | "interrupted";
  createdAt: string;
  updatedAt: string;
  output: string | null;
  debug: {
    blocks: LogicTraceBlock[];
    durationMs: number;
    inputTokens: number | null;
    outputTokens: number | null;
  };
  modelInvocation?: ResourceRef | null;
  proposal?: ResourceRef | null;
  proposalReady: boolean;
  error?: ("permission_changed" | "source_changed" | "deadline_exceeded" | "provider_unavailable" | "invalid_input" | "limit_exceeded" | "interrupted") | null;
}

/** dono: tess, conceito: logic-run */
export interface LogicRunPage {
  items: LogicRunSummary[];
  nextCursor: string | null;
}

/** dono: tess, conceito: logic-run */
export interface LogicProposalRequest {
  blockId: string;
}

/** dono: tess, conceito: logic-run */
export interface LogicProposalResult {
  proposal: ResourceRef;
}

/** dono: tess, conceito: evaluation */
export interface UserEvaluationTarget {
  kind: "logic" | "studio";
  id: string;
}

/** dono: tess, conceito: evaluation */
export type UserEvaluationInput = {
  kind: "logic";
  inputs: {
    [key: string]: LogicRunInput;
  };
} | {
  kind: "studio";
  prompt: string;
  variables: StudioVariableValue[];
};

/** dono: tess, conceito: evaluation */
export type UserEvaluationEvaluator = {
  kind: "exact";
  expected: string;
} | {
  kind: "contains";
  expected: string;
};

/** dono: tess, conceito: evaluation */
export interface UserEvaluationCase {
  id: string;
  name: string;
  input: {
    kind: "logic";
    inputs: {
      [key: string]: LogicRunInput;
    };
  } | {
    kind: "studio";
    prompt: string;
    variables: StudioVariableValue[];
  };
  evaluator: {
    kind: "exact";
    expected: string;
  } | {
    kind: "contains";
    expected: string;
  };
}

/** dono: tess, conceito: evaluation */
export interface UserEvaluationSuiteDefinition {
  name: string;
  target: {
    kind: "logic" | "studio";
    id: string;
  };
  cases: UserEvaluationCase[];
}

/** dono: tess, conceito: evaluation */
export interface UserEvaluationSuite {
  ref: ResourceRef;
  revision: number;
  definition: UserEvaluationSuiteDefinition;
  createdAt: string;
  updatedAt: string;
}

/** dono: tess, conceito: evaluation */
export interface UserEvaluationSuitePage {
  items: UserEvaluationSuite[];
  nextCursor: string | null;
}

/** dono: tess, conceito: evaluation-run */
export interface UserEvaluationRunRequest {
  version: string;
  caseIds?: string[];
}

/** dono: tess, conceito: evaluation-run */
export type UserEvaluationCommand = Record<string, never>;

/** dono: tess, conceito: evaluation-run */
export interface UserEvaluationRunSummary {
  ref: ResourceRef;
  suite: ResourceRef;
  target: {
    kind: "logic" | "studio";
    id: string;
    version: string;
  };
  revision: number;
  state: "pending" | "running" | "completed" | "cancelled";
  caseIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** dono: tess, conceito: evaluation-case-run */
export interface UserEvaluationCaseResult {
  caseId: string;
  state: "pending" | "running" | "passed" | "failed" | "error" | "interrupted" | "cancelled";
  output: string | null;
  score: boolean | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  modelInvocations: ResourceRef[];
  error: ("unsupported_tool" | "target_unavailable" | "execution_failed" | "budget_exceeded" | "interrupted" | "cancelled") | null;
}

/** dono: tess, conceito: evaluation-run */
export interface UserEvaluationMetrics {
  total: number;
  completed: number;
  passed: number;
  failed: number;
  errors: number;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** dono: tess, conceito: evaluation-run */
export interface UserEvaluationRun {
  ref: ResourceRef;
  suite: ResourceRef;
  target: {
    kind: "logic" | "studio";
    id: string;
    version: string;
  };
  revision: number;
  state: "pending" | "running" | "completed" | "cancelled";
  caseIds: string[];
  createdAt: string;
  updatedAt: string;
  definition: UserEvaluationSuiteDefinition;
  fingerprint: string;
  cases: UserEvaluationCaseResult[];
  metrics: UserEvaluationMetrics;
}

/** dono: tess, conceito: evaluation-run */
export interface UserEvaluationRunPage {
  items: UserEvaluationRunSummary[];
  nextCursor: string | null;
}

/** dono: tess, conceito: media-extraction */
export interface MediaExtractionRequest {
  expectedDigest: string;
  mode: "auto" | "ocr" | "transcribe";
  language: "pt" | "en" | "auto";
}

/** dono: tess, conceito: media-extraction */
export interface MediaExtraction {
  id: string;
  objectId: string;
  property: string;
  sourceDigest: string;
  mode: "auto" | "ocr" | "transcribe";
  language: "pt" | "en" | "auto";
  state: "queued" | "running" | "succeeded" | "failed" | "stale";
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  extractorVersion: string | null;
  error: ("unsupported" | "limit" | "timeout" | "unavailable" | "failed") | null;
}

/** dono: tess, conceito: media-extraction */
export interface MediaExtractionPage {
  items: MediaExtraction[];
  nextCursor: string | null;
}

/** dono: tess, conceito: media-extraction-segment */
export interface MediaExtractionSegment {
  index: number;
  text: string;
  method: "embedded" | "ocr" | "asr";
  page?: number;
  startMillis?: number;
  endMillis?: number;
}

/** dono: tess, conceito: media-extraction-segment */
export interface MediaExtractionSegmentPage {
  items: MediaExtractionSegment[];
  nextCursor: string | null;
}

/** dono: tess, conceito: document-parsing-job */
export interface DocumentParsingRequest {
  volume: string;
  paths: string[];
  destination: TableDestination;
  mode: "auto" | "ocr";
  language: "auto" | "pt" | "en";
}

/** dono: tess, conceito: document-parsing-job */
export interface DocumentParsingFile {
  path: string;
  state: "parsed" | "partial" | "failed";
  elements: number;
  error: ("denied" | "not_found" | "too_large" | "unsupported" | "limit" | "timeout" | "unavailable" | "ocr_unavailable" | "failed") | null;
  incomplete: ("time budget exceeded" | "text limit exceeded") | null;
}

/** dono: tess, conceito: document-parsing-job */
export interface DocumentParsingJob {
  id: string;
  volume: string;
  destination: TableDestination;
  mode: "auto" | "ocr";
  language: "auto" | "pt" | "en";
  state: "queued" | "running" | "succeeded" | "failed";
  files: DocumentParsingFile[];
  rows: number;
  connectorId: string | null;
  importId: string | null;
  error: ("denied" | "destination_unavailable" | "unavailable" | "failed") | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

/** dono: tess, conceito: document-parsing-job */
export interface DocumentParsingJobPage {
  items: DocumentParsingJob[];
  nextCursor: string | null;
}

/** dono: tess, conceito: agent */
export interface TessAgentSpec {
  id: string;
  instructions: string;
  modelPolicy: string;
  tools: {
    name: "object" | "relation" | "saved_query" | "dataset" | "policy_search" | "semantic_search" | "memory_recall" | "find_tables" | "run_sql" | "propose_action" | "query_objects" | "call_function";
    maxCalls: number;
  }[];
  scope?: {
    objectTypes?: string[];
    indexIds?: string[];
    actions?: string[];
    datasets?: string[];
    functions?: {
      id: string;
      version: string;
    }[];
  };
  maxSteps: number;
  maxOutputTokens: number;
  classification: "public" | "internal" | "restricted";
  policyDocuments: string[];
  memoryExtraction: boolean;
}

/** dono: tess, conceito: agent */
export interface TessAgentVersion {
  ref: ResourceRef;
  spec: TessAgentSpec;
  instructionsDigest: string;
}

/** dono: tess, conceito: conversation */
export interface TessConversationRequest {
  agent: ResourceRef;
}

/** dono: tess, conceito: knowledge-chunk */
export interface TessDocumentRequest {
  id: string;
  title: string;
  text: string;
  classification: "public" | "internal" | "restricted";
}

/** dono: tess, conceito: knowledge-chunk */
export interface TessDocument {
  ref: ResourceRef;
  document: TessDocumentRequest;
}

/** dono: tess, conceito: agent-invocation */
export interface TessStep {
  kind: "model" | "read" | "propose_action";
  name: string;
  inputDigest: string;
}

/** dono: tess, conceito: agent-invocation */
export interface TessInvocation {
  ref: ResourceRef;
  agent: ResourceRef;
  conversation: ResourceRef;
  mode: "ask" | "explain" | "act";
  state: "succeeded" | "awaiting_approval";
  answer: string;
  sources: Source[];
  steps: TessStep[];
  modelInvocations: ResourceRef[];
  proposal: ResourceRef | null;
  requiresHumanApproval: true;
  effects: 0;
  memoryExtraction: "disabled" | "skipped" | "completed" | "refused";
  citations: string[];
  routing?: {
    steps: {
      index: number;
      stage: "question" | "sql" | "read_result" | "repair" | "propose" | "final" | "typed" | "memory" | "summary";
      model: string;
      providerModel: string;
      invocation: string;
      trace: RoutingTrace;
      costUsd: string | null;
    }[];
    summary: {
      steps: number;
      costUsd: string;
      models: {
        model: string;
        providerModel: string;
        steps: number;
        costUsd: string;
      }[];
    };
  };
  typed?: {
    operation: "notebook.generate" | "sql.generate" | "sql.explain" | "sql.fix" | "catalog.describe" | "catalog.ask" | "dashboard.widget" | "automation.describe";
    answer: string;
    payload: {
      [key: string]: unknown;
    };
    sources: Source[];
    usage: {
      [key: string]: unknown;
    };
    run?: ResourceRef;
  };
}

/** dono: tess, conceito: tess-assistant-response */
export interface TessNotebookGenerateRequest {
  modelPolicy: string;
  maxOutputTokens: number;
  prompt: string;
  language: "python" | "sql";
  cellSource: string;
  neighbors?: {
    language: "python" | "sql";
    source: string;
  }[];
  datasets: ResourceRef[];
}

/** dono: tess, conceito: tess-assistant-response */
export interface TessSqlGenerateRequest {
  modelPolicy: string;
  maxOutputTokens: number;
  prompt: string;
  datasets: ResourceRef[];
  execute?: boolean;
}

/** dono: tess, conceito: tess-assistant-response */
export interface TessSqlExplainRequest {
  modelPolicy: string;
  maxOutputTokens: number;
  sql: string;
  datasets: ResourceRef[];
}

/** dono: tess, conceito: tess-assistant-response */
export interface TessSqlFixRequest {
  modelPolicy: string;
  maxOutputTokens: number;
  sql: string;
  error: string;
  datasets: ResourceRef[];
}

/** dono: tess, conceito: tess-assistant-response */
export type TessCatalogDescribeRequest = {
  modelPolicy: string;
  maxOutputTokens: number;
  dataset: ResourceRef;
  language?: string;
  columns?: string[];
} | {
  modelPolicy?: string;
  maxOutputTokens?: number;
  kind: "catalog" | "schema" | "dataset" | "column" | "volume";
  id: string;
  language?: string;
  columns?: string[];
};

/** dono: tess, conceito: tess-assistant-response */
export interface TessAutomationDescribeRequest {
  modelPolicy: string;
  maxOutputTokens: number;
  prompt: string;
}

/** dono: tess, conceito: tess-assistant-response */
export interface TessCatalogAskRequest {
  modelPolicy: string;
  maxOutputTokens: number;
  dataset: ResourceRef;
  resultId: string;
  prompt: string;
}

/** dono: tess, conceito: tess-assistant-response */
export interface TessDashboardWidgetRequest {
  modelPolicy: string;
  maxOutputTokens: number;
  prompt: string;
  datasets: ResourceRef[];
  currentWidget?: DashboardWidget;
}

/** dono: tess, conceito: tess-assistant-response */
export type TessAssistantResponse = {
  ref: ResourceRef;
  operation: "notebook.generate";
  answer: string;
  payload: {
    language: "python" | "sql";
    code: string;
    explanation: string;
  };
  sources: Source[];
  modelInvocation: ResourceRef;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "observed" | "not_measured";
    cachedInputTokens?: number;
  };
} | {
  ref: ResourceRef;
  operation: "sql.generate";
  answer: string;
  payload: {
    sql: string;
  };
  sources: Source[];
  modelInvocation: ResourceRef;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "observed" | "not_measured";
    cachedInputTokens?: number;
  };
  run?: ResourceRef;
} | {
  ref: ResourceRef;
  operation: "sql.fix";
  answer: string;
  payload: {
    sql: string;
  };
  sources: Source[];
  modelInvocation: ResourceRef;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "observed" | "not_measured";
    cachedInputTokens?: number;
  };
} | {
  ref: ResourceRef;
  operation: "sql.explain";
  answer: string;
  payload: {
    explanation: string;
  };
  sources: Source[];
  modelInvocation: ResourceRef;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "observed" | "not_measured";
    cachedInputTokens?: number;
  };
} | {
  ref: ResourceRef;
  operation: "catalog.describe";
  answer: string;
  payload: {
    description: string;
    columns?: {
      name: string;
      description: string;
    }[];
  };
  sources: Source[];
  modelInvocation: ResourceRef;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "observed" | "not_measured";
    cachedInputTokens?: number;
  };
} | {
  ref: ResourceRef;
  operation: "catalog.ask";
  answer: string;
  payload: {
    explanation: string;
  };
  sources: Source[];
  modelInvocation: ResourceRef;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "observed" | "not_measured";
    cachedInputTokens?: number;
  };
} | {
  ref: ResourceRef;
  operation: "dashboard.widget";
  answer: string;
  payload: {
    widget: DashboardWidget;
  };
  sources: Source[];
  modelInvocation: ResourceRef;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "observed" | "not_measured";
    cachedInputTokens?: number;
  };
} | {
  ref: ResourceRef;
  operation: "automation.describe";
  answer: string;
  payload: {
    scope: {
      catalog: string;
      schemas: string[] | null;
      assetType: "table" | "volume";
    };
    conditions: {
      type: "name" | "createdAt" | "updatedAt" | "description" | "owner" | "tag" | "tagValue" | "columnTag" | "lastQueriedAt" | "readQueryCount" | "writeQueryCount";
      op: "eq" | "neq" | "contains" | "startsWith" | "before" | "after" | "gt" | "lt" | "exists" | "missing";
      key?: string;
      value?: string;
    }[];
    actions: {
      op: "add" | "remove";
      key: string;
      value?: string;
    }[];
  };
  sources: Source[];
  modelInvocation: ResourceRef;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "observed" | "not_measured";
    cachedInputTokens?: number;
  };
};

/** dono: tess, conceito: tess-assistant-response */
export interface TessAssistantAccepted {
  assistantResponseId: string;
  invocation: TessInvocationReceipt;
}

/** dono: tess, conceito: tess-assistant-response */
export interface TessAssistantResponsePage {
  items: TessAssistantResponse[];
  nextCursor: null;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentConversationSummary {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  revision: number;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentConversationSummaryPage {
  items: TessAgentConversationSummary[];
  nextCursor: string | null;
}

/** dono: tess, conceito: tess-agent-conversation */
export type TessAgentMessageEvent = {
  type: "progress";
  stage: "context_validated" | "model_pending" | "response_validated" | "saving";
} | {
  type: "message";
  message: TessAgentMessage;
} | {
  type: "done";
} | {
  type: "error";
  problem: Problem;
};

/** dono: tess, conceito: tess-agent */
export interface TessAgentDefinition {
  name: string;
  description: string;
  datasets: ResourceRef[];
  instructions: string;
  sqlExamples: {
    question: string;
    sql: string;
  }[];
  modelPolicy: string;
  parentId?: string;
}

/** dono: tess, conceito: tess-agent */
export interface TessAgent {
  ref: ResourceRef;
  ownerSubjectId: string;
  ownerKind: "human" | "service";
  revision: number;
  createdAt: string;
  updatedAt: string;
  definition: TessAgentDefinition;
}

/** dono: tess, conceito: tess-agent */
export interface TessAgentPage {
  items: TessAgent[];
  nextCursor: string | null;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentConversationRequest {
  title: string;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentMessageRequest {
  prompt: string;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentFeedbackRequest {
  rating: "good" | "bad";
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentConversationForgetReceipt {
  conversationId: string;
  agentId: string;
  ledgerId: string;
  state: "deleted";
  forgottenAt: string;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentMessage {
  id: string;
  prompt: string;
  answer: string;
  sql: string | null;
  queryId: string | null;
  run: ResourceRef | null;
  result: ResourceRef | null;
  feedback: ("good" | "bad") | null;
  createdAt: string;
  assistantResponseId?: string;
  conversationRevision?: number;
  access?: {
    id: string;
    columns: string[];
    filter: string | null;
  }[];
  proposals?: {
    proposalId: string;
    actionTypeId: string;
    digest: string;
    summary: string;
    status: string;
  }[];
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentMessageStatus {
  message: TessAgentMessage;
  run: Run | null;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentResult {
  state: "pending" | "accepted" | "queued" | "preparing" | "running" | "committing" | "succeeded" | "cancel_requested" | "failed" | "canceled" | "expired";
  page: ResultPage | null;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentConversation {
  id: string;
  agentId: string;
  subjectId: string;
  subjectKind?: "human" | "service";
  title: string;
  agentRevision: number;
  revision: number;
  messages: TessAgentMessage[];
  createdAt: string;
  updatedAt: string;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentConversationPage {
  items: TessAgentConversation[];
  nextCursor?: string | null;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentHealthMetrics {
  questions: number;
  users: number;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  costPerQuestionUsd: string | null;
  costTotalUsd: string | null;
  errors: number;
  errorRate: number;
  fallbacks: number;
  fallbackRate: number;
  rated: number;
  good: number;
  bad: number;
  goodShare: number | null;
  computeWaitP95Ms: number | null;
  coldStarts: number;
  lastColdStartMs: number | null;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentHealthDay {
  day: string;
  questions: number;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentHealthQuestion {
  id: string;
  at: string;
  userId: string;
  question: string | null;
  rating: "good" | "bad" | "none";
  status: "ok" | "fallback" | "error";
  latencyMs: number | null;
  costUsd: string | null;
  promptVersion: string | null;
  model: string | null;
  computeWaitMs: number | null;
  coldStart: boolean;
  conversationId: string | null;
  messageId: string | null;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentHealthBadRating {
  id: string;
  at: string;
  userId: string;
  question: string;
  promptVersion: string | null;
  model: string | null;
  conversationId: string;
  messageId: string;
  inBenchmarks: boolean;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentHealth {
  range: "1d" | "7d";
  generatedAt: string;
  metrics: TessAgentHealthMetrics;
  daily: TessAgentHealthDay[];
  questions: TessAgentHealthQuestion[];
  questionsTotal: number;
  badRatings: TessAgentHealthBadRating[];
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentHealthStep {
  name: string;
  ms: number | null;
}

/** dono: tess, conceito: tess-agent-conversation */
export interface TessAgentHealthDetail {
  question: TessAgentHealthQuestion;
  answer: string | null;
  sql: string | null;
  sourcesHidden: boolean;
  sourceCount: number;
  steps: TessAgentHealthStep[];
  errorCode: string | null;
}

/** dono: tess, conceito: agent-benchmark */
export interface TessAgentBenchmarkCase {
  id: string;
  question: string;
  referenceSql: string | null;
  source: {
    kind: "manual" | "rating";
    askedBy: string | null;
  };
  createdBy: string;
  createdAt: string;
  lastResult: ("running" | "good" | "bad" | "manual" | "error") | null;
  lastRunAt: string | null;
}

/** dono: tess, conceito: agent-benchmark */
export interface TessAgentBenchmarkResult {
  caseId: string;
  question: string;
  state: "running" | "good" | "bad" | "manual" | "error";
  generatedSql: string | null;
  errorCode: string | null;
}

/** dono: tess, conceito: agent-benchmark-run */
export interface TessAgentBenchmarkEvaluation {
  id: string;
  startedBy: string;
  startedAt: string;
  finishedAt: string | null;
  state: "running" | "finished" | "interrupted";
  caseCount: number;
  good: number;
  bad: number;
  manual: number;
  errors: number;
  accuracy: number | null;
  results: TessAgentBenchmarkResult[];
}

/** dono: tess, conceito: agent-benchmark */
export interface TessAgentBenchmarks {
  cases: TessAgentBenchmarkCase[];
  evaluations: TessAgentBenchmarkEvaluation[];
  maxCasesPerRun: number;
}

/** dono: tess, conceito: agent-benchmark */
export interface TessAgentBenchmarkRequest {
  question?: string;
  referenceSql?: string | null;
  conversationId?: string;
  messageId?: string;
}

/** dono: tess, conceito: agent-benchmark-run */
export interface TessAgentBenchmarkRunRequest {
  caseIds: string[] | null;
}

/** dono: tess, conceito: conversation */
export interface TessStepTable {
  columns: string[];
  rows: (string | null)[][];
  total: number;
  truncated: boolean;
  runId: string;
}

/** dono: tess, conceito: conversation */
export interface TessMessageStep {
  id?: string;
  kind: "tool" | "thought" | "search";
  title: string;
  state: "running" | "done" | "failed" | "awaiting_approval";
  toolName?: "object" | "relation" | "saved_query" | "dataset" | "policy_search" | "semantic_search" | "memory_recall" | "find_tables" | "run_sql" | "propose_action" | "query_objects" | "call_function" | "mcp_tool" | "connector_tool" | "discover_capabilities" | "read_run" | "read_run_attempt" | "explain_pipeline" | "propose_dashboard" | "propose_database_connection" | "propose_ingestion";
  input?: string;
  output?: string;
  startedAt: string;
  durationMs: number;
  sources: string[];
  table?: TessStepTable;
  found?: string[];
}

/** dono: tess, conceito: conversation */
export interface TessDefaultAgent {
  agent: ResourceRef;
  effort: ("auto" | "low" | "high")[];
  approvalMode: "ask" | "auto";
}

/** dono: tess, conceito: hosted-data-policy */
export type HostedDataPolicyBlock = {
  kind: "object-type" | "dataset" | "connector";
  id: string;
} | {
  kind: "memory";
};

/** dono: tess, conceito: hosted-data-policy */
export interface HostedDataPolicy {
  version: number;
  allowHostedData: boolean;
  blocked: HostedDataPolicyBlock[];
  updatedBy: string | null;
  updatedAt: string | null;
}

/** dono: tess, conceito: hosted-data-policy */
export interface HostedDataPolicyRequest {
  allowHostedData: boolean;
  blocked: HostedDataPolicyBlock[];
}

/** dono: tess, conceito: tess-capability-activation */
export interface TessCapabilityEntry {
  id: string;
  title: string;
  mode: "read" | "proposal-only";
  version: number;
  compatibleVersions: number[];
  risk: "low" | "medium" | "high";
  approvalRequired: boolean;
  owner: string;
  available: boolean;
  unavailableReason: ("handler_missing" | "migration_missing" | "port_missing") | null;
  active: boolean;
  activeVersion: number | null;
}

/** dono: tess, conceito: tess-capability-activation */
export interface TessCapabilityActivation {
  version: number;
  catalogDigest: string;
  decider: boolean;
  active: {
    id: string;
    version: number;
  }[];
  capabilities: TessCapabilityEntry[];
  updatedBy: string | null;
  updatedAt: string | null;
}

/** dono: tess, conceito: tess-capability-activation */
export interface TessCapabilityActivationRequest {
  active: {
    id: string;
    version: number;
  }[];
  decider?: boolean;
}

/** dono: tess, conceito: tess-capability-proposal */
export interface TessCapabilityProposal {
  proposalId: string;
  capabilityId: string;
  capabilityVersion: number;
  catalogDigest: string;
  inputDigest: string;
  previewDigest: string;
  summary: string;
  state: "proposed" | "approved" | "rejected" | "discarded";
  createdAt: string;
}

/** dono: tess, conceito: vector-probe */
export interface VectorProbe {
  tenantId: string;
  workspaceId: string;
  probeId: string;
  label: string;
  embedding: number[];
}

/** dono: tess, conceito: conversation */
export interface ConversationSummary {
  ref: ResourceRef;
  title: string;
  summary: string | null;
  pinned: boolean;
  running: boolean;
  createdAt: string;
  updatedAt: string;
}

/** dono: tess, conceito: conversation */
export interface ConversationMessagePage {
  items: ConversationMessage[];
  total: number;
  nextBefore: number | null;
}

/** dono: tess, conceito: conversation */
export interface ConversationSummaryPage {
  items: ConversationSummary[];
  nextCursor: string | null;
}

/** dono: tess, conceito: conversation */
export interface ConversationPatch {
  title?: string;
  pinned?: boolean;
  approvalMode?: "ask" | "auto";
}

/** dono: tess, conceito: conversation */
export interface ConversationForkRequest {
  messageId: string;
}

/** dono: tess, conceito: conversation */
export interface MessageFeedbackRequest {
  rating: ("good" | "bad") | null;
}

/** dono: tess, conceito: conversation */
export type ConversationCancelRequest = Record<string, never>;

/** dono: tess, conceito: conversation */
export type ConversationStepRequest = Record<string, never>;

/** dono: tess, conceito: conversation */
export interface ConversationCancelReceipt {
  conversation: ResourceRef;
  invocation: ResourceRef | null;
  state: "cancelled" | "idle";
}

/** dono: tess, conceito: agent-invocation */
export interface TessInvocationReceipt {
  ref: ResourceRef;
  agent: ResourceRef;
  conversation: ResourceRef;
  mode: "ask" | "explain" | "act";
  state: "queued" | "running" | "awaiting_approval" | "cancel_requested" | "effect_uncertain" | "succeeded" | "failed" | "cancelled";
  attempt: number;
  version: number;
  currentStep: number;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: {
    code: string;
  } | null;
  result?: TessInvocation;
}

/** dono: tess, conceito: agent-invocation-event */
export interface TessInvocationEvent {
  ref: ResourceRef;
  seq: number;
  kind: "queued" | "started" | "step_started" | "step_completed" | "model_completed" | "awaiting_approval" | "approved" | "rejected" | "cancel_requested" | "finish_requested" | "cancelled" | "effect_uncertain" | "succeeded" | "failed" | "lease_expired";
  attempt: number;
  payload: {
    [key: string]: string | number | null;
  };
  createdAt: string;
}

/** dono: tess, conceito: agent-invocation */
export type TessInvocationCancelRequest = Record<string, never>;

/** dono: tess, conceito: agent-invocation */
export type TessInvocationFinishNowRequest = Record<string, never>;

/** dono: tess, conceito: agent-invocation-event */
export interface TessInvocationStreamFrame {
  seq: number;
  kind: "queued" | "started" | "step_started" | "step_completed" | "model_completed" | "awaiting_approval" | "approved" | "rejected" | "cancel_requested" | "finish_requested" | "cancelled" | "effect_uncertain" | "succeeded" | "failed" | "lease_expired";
  attempt: number;
  payload: {
    [key: string]: string | number | null;
  };
  at: string;
}

/** dono: tess, conceito: agent-invocation */
export interface TessInvocationStreamDelta {
  attempt: number;
  text: string;
}

/** dono: tess, conceito: agent-invocation */
export interface TessInvocationSteps {
  invocation: ResourceRef;
  state: "queued" | "running" | "awaiting_approval" | "cancel_requested" | "effect_uncertain" | "succeeded" | "failed" | "cancelled";
  items: TessMessageStep[];
  nextAfter: number;
  modelInvocations?: ResourceRef[];
}

/** dono: tess, conceito: conversation */
export interface ConversationForgetReceipt {
  conversation: ResourceRef;
  ledgerId: string;
  state: "deleted";
  forgottenAt: string;
}

/** dono: tess, conceito: tess-mcp-server */
export interface TessMcpServerRequest {
  name: string;
  url: string;
  authKind: "none" | "service_credential" | "person_oauth";
  egressDomains: string[];
  credential?: string;
  catalog?: string;
  schema?: string;
  comment?: string;
}

/** dono: tess, conceito: tess-mcp-server */
export interface TessMcpCredentialRequest {
  credential: string;
}

/** dono: tess, conceito: tess-mcp-server */
export interface TessMcpServerStateRequest {
  state: "active" | "disabled";
}

/** dono: tess, conceito: tess-mcp-server */
export interface TessMcpServer {
  catalog: string | null;
  schema: string | null;
  fullName: string | null;
  ownerSubjectId: string | null;
  comment: string | null;
  canExecute: boolean;
  canManage: boolean;
  serverId: string;
  name: string;
  url: string;
  authKind: "none" | "service_credential" | "person_oauth";
  egressDomains: string[];
  state: "active" | "disabled";
  lastSyncAt: string | null;
  lastSyncStatus: "never" | "ok" | "error";
  lastSyncError: string | null;
  credentialConfigured: boolean;
  tools: {
    total: number;
    pendingReview: number;
    reviewed: number;
    enabled: number;
    schemaChanged: number;
  };
  version: number;
  updatedBy: string;
  updatedAt: string;
}

/** dono: tess, conceito: tess-mcp-server */
export interface TessMcpServerList {
  items: TessMcpServer[];
  canRegister: boolean;
}

/** dono: tess, conceito: tess-mcp-server */
export interface ServiceItem {
  type: "mcp_service";
  id: string;
  catalog: string;
  schema: string;
  name: string;
  fullName: string;
  ownerSubjectId: string;
  comment: string | null;
  state: "active" | "disabled";
  createdAt: string;
  updatedAt: string;
  canExecute: boolean;
  canManage: boolean;
}

/** dono: tess, conceito: tess-mcp-server */
export interface ServicePage {
  items: ServiceItem[];
}

/** dono: tess, conceito: tess-mcp-tool */
export interface TessMcpTool {
  name: string;
  capabilityId: string;
  version: number;
  schemaDigest: string;
  description: string;
  inputSchema: Record<string, unknown>;
  state: "pending_review" | "reviewed" | "schema_changed" | "removed";
  enabled: boolean;
  review: {
    description: string;
    risk: "low" | "medium" | "high";
    mode: "read" | "write";
    approvalRequired: boolean;
    classification: "public" | "internal" | "restricted";
  } | null;
  reviewedDigest: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  changedAt: string;
}

/** dono: tess, conceito: tess-mcp-server */
export interface TessMcpServerDetail {
  catalog: string | null;
  schema: string | null;
  fullName: string | null;
  ownerSubjectId: string | null;
  comment: string | null;
  canExecute: boolean;
  canManage: boolean;
  serverId: string;
  name: string;
  url: string;
  authKind: "none" | "service_credential" | "person_oauth";
  egressDomains: string[];
  state: "active" | "disabled";
  lastSyncAt: string | null;
  lastSyncStatus: "never" | "ok" | "error";
  lastSyncError: string | null;
  credentialConfigured: boolean;
  tools: {
    total: number;
    pendingReview: number;
    reviewed: number;
    enabled: number;
    schemaChanged: number;
  };
  version: number;
  updatedBy: string;
  updatedAt: string;
  toolList: TessMcpTool[];
}

/** dono: tess, conceito: tess-mcp-tool */
export interface TessMcpToolReviewRequest {
  digest: string;
  description: string;
  risk: "low" | "medium" | "high";
  mode: "read" | "write";
  approvalRequired: boolean;
  classification: "public" | "internal" | "restricted";
  enabled: boolean;
}

/** dono: tess, conceito: tess-mcp-tool */
export interface TessMcpToolEnabledRequest {
  enabled: boolean;
}

/** dono: tess, conceito: tess-mcp-connection */
export interface TessMcpConnection {
  serverId: string;
  connected: boolean;
}

/** dono: tess, conceito: tess-mcp-call */
export interface TessMcpCall {
  callId: string;
  serverId: string;
  tool: string;
  capabilityId: string;
  mode: "read" | "write";
  state: "proposed" | "executing" | "succeeded" | "failed" | "cancelled" | "rejected" | "effect_uncertain" | "reconciled_applied" | "reconciled_not_applied";
  schemaDigest: string;
  inputDigest: string;
  failureCode: string | null;
  receipt: {
    [key: string]: unknown;
  } | null;
  requiresApproval: boolean;
  createdAt: string;
  finishedAt: string | null;
}

/** dono: tess, conceito: tess-mcp-call */
export interface TessMcpCallList {
  items: TessMcpCall[];
}

/** dono: tess, conceito: tess-mcp-call */
export type TessMcpCallDecisionRequest = Record<string, never>;

/** dono: tess, conceito: tess-mcp-call */
export interface TessMcpReconcileRequest {
  outcome: "applied" | "not_applied";
}

/** dono: tess, conceito: tess-work-connection */
export interface TessConnectorService {
  connectorId: "gmail" | "calendar" | "drive" | "github" | "slack" | "microsoft" | "atlassian";
  service: string;
  status: "off" | "available" | "connected" | "expired" | "blocked";
  account: string | null;
  connectedAt: string | null;
}

/** dono: tess, conceito: tess-work-connection */
export interface TessConnectorList {
  items: TessConnectorService[];
}

/** dono: tess, conceito: tess-work-connection-flow */
export interface TessConnectorStart {
  authorizationUrl: string;
}

/** dono: tess, conceito: tess-work-connection-event */
export interface TessConnection {
  connectorId: "gmail" | "calendar" | "drive" | "github" | "slack" | "microsoft" | "atlassian";
  connected: boolean;
}

/** dono: tess, conceito: tess-work-connector-setting */
export interface TessConnectorSetting {
  connectorId: "gmail" | "calendar" | "drive" | "github" | "slack" | "microsoft" | "atlassian";
  appId: "google" | "github" | "slack" | "microsoft" | "atlassian";
  title: string;
  enabled: boolean;
  mode: "read";
  appConfigured: boolean;
  clientId: string | null;
  redirectUri: string | null;
  suggestedRedirectUri: string;
  scopes: string[];
  domains: string[];
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
  appLocked: boolean;
  appLockOrigin: "env" | null;
  appLockSince: string | null;
}

/** dono: tess, conceito: tess-work-connector-setting */
export interface TessConnectorSettingList {
  items: TessConnectorSetting[];
}

/** dono: tess, conceito: tess-work-connector-setting */
export interface TessConnectorAppRequest {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** dono: tess, conceito: tess-work-connector-setting */
export interface TessConnectorEnabledRequest {
  enabled: boolean;
}

/** dono: tess, conceito: studio-agent */
export type StudioTool = {
  kind: "objects";
  name: string;
  objectTypes: string[];
} | {
  kind: "semantic";
  name: string;
  indexIds: string[];
} | {
  kind: "function";
  name: string;
  functionId: string;
  version: string;
} | {
  kind: "action";
  name: string;
  actionIds: string[];
};

/** dono: tess, conceito: studio-agent */
export interface StudioVariable {
  name: string;
  description: string;
}

/** dono: tess, conceito: studio-agent */
export interface StudioAgentDefinition {
  name: string;
  description?: string;
  instructions: string;
  modelPolicy: string;
  tools: StudioTool[];
  variables: StudioVariable[];
}

/** dono: tess, conceito: studio-agent */
export interface StudioAgent {
  id: string;
  ownerSubjectId: string;
  revision: number;
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
  definition: StudioAgentDefinition;
}

/** dono: tess, conceito: studio-agent */
export interface StudioAgentPage {
  items: StudioAgent[];
  nextCursor: string | null;
}

/** dono: tess, conceito: studio-agent-version */
export interface StudioAgentVersion {
  agentId: string;
  version: number;
  definition: StudioAgentDefinition;
  publishedBy: string;
  publishedAt: string;
}

/** dono: tess, conceito: studio-agent-version */
export interface StudioAgentVersionPage {
  items: StudioAgentVersion[];
}

/** dono: tess, conceito: studio-session */
export interface StudioVariableValue {
  name: string;
  values: string[];
}

/** dono: tess, conceito: studio-session */
export interface StudioSessionRequest {
  title?: string;
  variables?: StudioVariableValue[];
}

/** dono: tess, conceito: studio-session */
export interface StudioMessageRequest {
  prompt: string;
  mode?: "ask" | "act";
}

/** dono: tess, conceito: studio-session */
export interface StudioCitation {
  citationId: string;
  title: string;
  locator: string;
  kind: "document" | "object" | "dataset";
  excerpt: string;
}

/** dono: tess, conceito: studio-session */
export interface StudioStep {
  id: string;
  kind: "tool" | "search" | "proposal";
  tool: string;
  title: string;
  state: "done" | "failed" | "awaiting_approval";
  input: string;
  output: string;
  citations: string[];
  durationMs: number;
  startedAt: string;
}

/** dono: tess, conceito: studio-session */
export interface StudioTurn {
  id: string;
  prompt: string;
  mode: "ask" | "act";
  state: "succeeded" | "failed";
  answer: string;
  citations: StudioCitation[];
  steps: StudioStep[];
  proposal: ResourceRef | null;
  error: string | null;
  createdAt: string;
}

/** dono: tess, conceito: studio-session */
export interface StudioSession {
  id: string;
  agentId: string;
  version: number;
  subjectId: string;
  title: string;
  variables: StudioVariableValue[];
  revision: number;
  turns: StudioTurn[];
  createdAt: string;
  updatedAt: string;
}

/** dono: tess, conceito: studio-session */
export interface StudioSessionPage {
  items: StudioSession[];
  nextCursor: string | null;
}

/** dono: operacao, conceito: metering */
export interface UsageDay {
  date: string;
  queries: number;
  queryMillis: number;
  computeHours: number;
  jobRuns: number;
  tessCalls: number;
  tessInputTokens: number;
  tessOutputTokens: number;
  tessCostUsd: number | null;
}

/** dono: operacao, conceito: metering */
export interface UsageReport {
  from: string;
  to: string;
  days: UsageDay[];
}

/** dono: operacao, conceito: distribution */
export interface Installation {
  ref: ResourceRef;
  release: ResourceRef;
  profile: "compact" | "distributed";
  state: "installing" | "ready" | "maintenance" | "degraded" | "failed";
  components: {
    name: string;
    version: string;
    digest: string;
    health: "healthy" | "degraded" | "unavailable";
  }[];
  installedAt: string;
  storage?: {
    catalog: string;
    root: string;
    region: string;
    provider: "local" | "aws";
  };
  signInApps?: {
    clientId: string;
    name: string;
  }[];
}

/** dono: operacao, conceito: release */
export interface SignedRelease {
  ref: ResourceRef;
  manifest: ArtifactManifest;
  license: string;
  compatibilityReport: ResourceRef;
  migrationDigests: string[];
  state: "candidate" | "published" | "withdrawn";
}

/** dono: operacao, conceito: upgrade */
export interface UpgradePlan {
  ref: ResourceRef;
  installation: ResourceRef;
  fromRelease: ResourceRef;
  toRelease: ResourceRef;
  migrationDigests: string[];
  preflightReport: ResourceRef;
  backup: ResourceRef;
  rollbackSupported: boolean;
  rollbackPlan: ResourceRef | null;
  state: "planned" | "validated" | "approved" | "applying" | "succeeded" | "failed";
  approval: ResourceRef | null;
}

/** dono: operacao, conceito: backup */
export interface Backup {
  ref: ResourceRef;
  installation: ResourceRef;
  state: "pending" | "running" | "verified" | "failed" | "expired";
  manifestDigest: string;
  resources: SnapshotRef[];
  keyBackup: SecretRef;
  keysStoredSeparately: true;
  deletionLedger: ResourceRef;
  retention: Retention;
  createdAt: string;
}

/** dono: operacao, conceito: backup */
export interface RestorePlan {
  ref: ResourceRef;
  backup: ResourceRef;
  targetInstallation: ResourceRef;
  deletionLedger: ResourceRef;
  reappliedDeletionLedger: boolean;
  reconciliationReport: ResourceRef | null;
  trafficAllowed: boolean;
  state: "planned" | "approved" | "restoring" | "reconciling" | "verified" | "failed";
}

/** dono: operacao, conceito: metering */
export interface Metering {
  tenantId: string;
  workspaceId: string;
  runId: string;
  engineMillis: number;
  cpuMillis: number;
  gpuMillis: number | null;
  inputBytes: number;
  outputBytes: number;
  storageBytes: number;
  tokens: number;
  observedAt: string;
  correlation: Correlation;
}

/** dono: fundacao, conceito: preferences */
export interface ShortcutPreferences {
  search?: string;
  commandPalette?: string;
  run?: string;
}

/** dono: fundacao, conceito: preferences */
export interface PreferencesRequest {
  theme: "light" | "dark" | "system";
  locale: string;
  timezone: string;
  dateFormat: "locale" | "yyyy-MM-dd" | "dd/MM/yyyy" | "MM/dd/yyyy";
  shortcuts: ShortcutPreferences;
  tessPanelView?: "docked" | "side";
  tessApprovalMode?: "ask" | "auto";
  tessReplyLanguage?: "auto" | "pt" | "en" | "es";
  notifications?: NotificationPreferences;
}

/** dono: fundacao, conceito: preferences */
export interface NotificationPreferences {
  dashboardSubscriptions: boolean;
  modelVersions: boolean;
}

/** dono: fundacao, conceito: workspace-settings */
export interface QueryLimits {
  timeoutSeconds: number;
  maxRows: number;
}

/** dono: fundacao, conceito: workspace-settings */
export interface CreationPermissions {
  folder?: string[];
  query?: string[];
  notebook?: string[];
  pipeline?: string[];
  app?: string[];
  agent?: string[];
  action?: string[];
}

/** dono: fundacao, conceito: workspace-settings */
export interface WorkspaceDashboardTheme {
  canvasBackground: string | null;
  widgetBackground: string | null;
  widgetBorder: string | null;
  selection: string | null;
  fontColor: string | null;
  titleAlignment: "left" | "center" | "right";
  categoricalColors: string[];
}

/** dono: fundacao, conceito: workspace-settings */
export interface WorkspaceLabel {
  text: string;
  color: "default" | "brown" | "coral" | "charcoal" | "indigo" | "lemon" | "lime" | "pink" | "purple" | "teal" | "turquoise";
}

/** dono: fundacao, conceito: workspace-settings */
export interface WorkspaceSettings {
  workspaceId: string;
  name: string;
  defaultTimezone: string;
  queryLimits: QueryLimits;
  trashRetentionDays: number;
  creationPermissions: CreationPermissions;
  label: WorkspaceLabel | null;
  dateFormat: "locale" | "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY" | "DD/MM/YY" | "MM/DD/YY" | "YY/MM/DD";
  timeFormat: "locale" | "HH:mm" | "HH:mm:ss" | "HH:mm:ss.SSS";
  defaultCatalog: string;
  tokensEnabled: boolean;
  tokenUsers: string[];
  verboseAudit: boolean;
  restrictSharingGroups: string[];
  dashboardTheme: WorkspaceDashboardTheme | null;
  modelRegistryEmails: boolean;
  mlAutologging: boolean;
  dashboardEmailSubscriptions: boolean;
  gitUrlAllowlistPermission: "disabled" | "restrict_all" | "restrict_write";
  gitUrlAllowlist: string[];
  plotlyToolbar: boolean;
  ideasPortal: boolean;
  helpCenter: boolean;
  enforceUnityGateway: boolean;
  operationalEmails: string[];
  revision: number;
  updatedAt: string;
}

/** dono: fundacao, conceito: workspace-settings */
export interface WorkspaceSettingsRequest {
  name: string;
  defaultTimezone: string;
  queryLimits: QueryLimits;
  trashRetentionDays: number;
  creationPermissions: CreationPermissions;
  label?: WorkspaceLabel | null;
  dateFormat?: "locale" | "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY" | "DD/MM/YY" | "MM/DD/YY" | "YY/MM/DD";
  timeFormat?: "locale" | "HH:mm" | "HH:mm:ss" | "HH:mm:ss.SSS";
  defaultCatalog?: string;
  tokensEnabled?: boolean;
  tokenUsers?: string[];
  verboseAudit?: boolean;
  restrictSharingGroups?: string[];
  dashboardTheme?: WorkspaceDashboardTheme | null;
  modelRegistryEmails?: boolean;
  mlAutologging?: boolean;
  dashboardEmailSubscriptions?: boolean;
  gitUrlAllowlistPermission?: "disabled" | "restrict_all" | "restrict_write";
  gitUrlAllowlist?: string[];
  plotlyToolbar?: boolean;
  ideasPortal?: boolean;
  helpCenter?: boolean;
  enforceUnityGateway?: boolean;
  operationalEmails?: string[];
}

/** dono: fundacao, conceito: workspace-settings */
export interface WorkspaceDefaults {
  label: WorkspaceLabel | null;
  dateFormat: "locale" | "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY" | "DD/MM/YY" | "MM/DD/YY" | "YY/MM/DD";
  timeFormat: "locale" | "HH:mm" | "HH:mm:ss" | "HH:mm:ss.SSS";
  defaultCatalog: string;
  dashboardTheme?: WorkspaceDashboardTheme | null;
  plotlyToolbar?: boolean;
  ideasPortal?: boolean;
  helpCenter?: boolean;
}

/** dono: fundacao, conceito: workspace-settings */
export interface WorkspacePurgeRequest {
  target: "workspace_storage" | "revision_history" | "cluster_logs";
  timeframe?: "24h" | "7d" | "14d" | "30d" | "60d" | "90d";
}

/** dono: fundacao, conceito: workspace-settings */
export interface WorkspacePurgeResult {
  target: "workspace_storage" | "revision_history" | "cluster_logs";
  purged: number;
}

/** dono: fundacao, conceito: platform-setting */
export interface PlatformConfigField {
  key: string;
  group: "tess_model" | "decision_api" | "email" | "connector" | "help";
  label: string;
  kind: "text" | "url" | "number" | "email" | "secret";
  apply: "reload" | "restart";
  envName: string;
  value: string | null;
  secretConfigured: boolean;
  origin: ("env" | "admin") | null;
  locked: boolean;
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
  pendingApply: boolean;
  pendingAction: ("reload" | "restart") | null;
}

/** dono: fundacao, conceito: platform-setting */
export interface PlatformConfigPage {
  items: PlatformConfigField[];
}

/** dono: fundacao, conceito: platform-setting */
export interface PlatformConfigSetRequest {
  value: string;
  expectedVersion: number;
}

/** dono: fundacao, conceito: platform-setting */
export interface PlatformConfigRevokeRequest {
  expectedVersion: number;
}

/** dono: fundacao, conceito: platform-setting */
export interface PlatformConfigRollbackRequest {
  toVersion: number;
  expectedVersion: number;
}

/** dono: fundacao, conceito: platform-setting-history */
export interface PlatformConfigHistoryItem {
  version: number;
  action: "set" | "rotate" | "revoke" | "rollback" | "env_apply" | "env_release";
  origin: "env" | "admin";
  actor: string;
  at: string;
  value: string | null;
  secretConfigured: boolean;
}

/** dono: fundacao, conceito: platform-setting-history */
export interface PlatformConfigHistory {
  items: PlatformConfigHistoryItem[];
}

/** dono: ontologia, conceito: ontology-interface */
export interface InterfaceLifecycleCommand {
  archived: boolean;
  expectedRevision: number;
  expectedLifecycleRevision: number;
}

/** dono: ontologia, conceito: ontology-interface */
export interface ObjectInterfaceRequest {
  id: string;
  displayName: string;
  description?: string;
  properties: {
    column: OntologyColumn;
    required: boolean;
  }[];
  links: {
    name: string;
    target: ResourceRef;
    cardinality: "one" | "many";
    required: boolean;
  }[];
  actions: {
    name: string;
    parameters: {
      column: OntologyColumn;
      required: boolean;
    }[];
    required: boolean;
  }[];
}

/** dono: ontologia, conceito: ontology-interface */
export interface InterfaceQueryRequest {
  interface: ResourceRef;
  filters?: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    value: TypedValue;
  }[];
  orderBy?: {
    property: string;
    direction: "asc" | "desc";
  }[];
  limit?: number;
  cursor?: string | null;
  q?: string;
}

/** dono: acoes, conceito: action-proposal */
export interface InterfaceActionProposalRequest {
  interface: ResourceRef;
  action: string;
  object: ObjectRef;
  implementationVersion: string;
  input: ParameterValues;
}

/** dono: ontologia, conceito: ontology-object */
export type TimeSeriesValueType = {
  type: "integer";
} | {
  type: "double";
} | {
  type: "decimal";
  precision: number;
  scale: number;
};

/** dono: ontologia, conceito: ontology-object */
export interface TimeSeriesDefinition {
  name: string;
  displayName?: string;
  description?: string;
  unit?: string;
  seriesIdProperty: string;
  dataset: ResourceRef;
  seriesIdColumn: string;
  timestampColumn: string;
  valueColumn: string;
  valueType: TimeSeriesValueType;
}

/** dono: ontologia, conceito: ontology-object */
export interface TimeSeriesQuery {
  from: string;
  to: string;
  limit?: number;
  cursor?: string | null;
  overview?: boolean;
}

/** dono: aplicacoes, conceito: object-view-layout */
export type ObjectViewWidget = {
  id: string;
  kind: "properties";
  width: 6 | 12;
  title?: string;
  binding?: {
    properties: string[];
  };
} | {
  id: string;
  kind: "links";
  width: 6 | 12;
  title?: string;
  binding?: {
    sourceType: string;
    relation: string;
    direction: "incoming" | "outgoing";
  };
} | {
  id: string;
  kind: "image";
  width: 6 | 12;
  title?: string;
  binding: {
    property: string;
  };
} | {
  id: string;
  kind: "comments";
  width: 6 | 12;
  title?: string;
} | {
  id: string;
  kind: "series";
  width: 6 | 12;
  title?: string;
} | {
  id: string;
  kind: "source";
  width: 6 | 12;
  title?: string;
};

/** dono: aplicacoes, conceito: object-view-layout */
export interface ObjectViewLayoutRequest {
  typeVersion: ResourceRef;
  tabs: {
    id: string;
    name: string;
    widgets: ObjectViewWidget[];
  }[];
}

/** dono: ontologia, conceito: ontology-writeback */
export interface ObjectWritebackRequest {
  destination: TableDestination;
}

/** dono: ontologia, conceito: ontology-property-definition */
export interface ValueTypeRequest {
  id: string;
  name: string;
  description?: string;
  column: OntologyColumn;
  constraints: ValueTypeConstraint;
}

/** dono: ontologia, conceito: ontology-property-definition */
export interface SharedPropertyRequest {
  id: string;
  column: OntologyColumn;
  constraints: ValueTypeConstraint;
  valueType?: ResourceRef | null;
  displayName: string;
  description?: string;
}

/** dono: fundacao, conceito: execution */
export interface ExecutionRequest {
  definition: ResourceRef;
  runtime: ResourceRef;
  inputs: SnapshotRef[];
  parameters: ParameterValues;
  budget: Budget;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectTypeRequest {
  displayName?: string;
  pluralName?: string;
  description?: string;
  icon?: "cube" | "box" | "database" | "table" | "user" | "users" | "building" | "briefcase" | "shopping-cart" | "package" | "truck" | "map-pin" | "globe" | "file" | "folder" | "calendar" | "clock" | "tag" | "link" | "star" | "heart" | "bolt" | "chart" | "layers";
  color?: string;
  groups?: string[];
  aliases?: string[];
  contact?: string;
  titleProperty?: string | null;
  editsEnabled?: boolean;
  actionsEnabled?: boolean;
  searchEnabled?: boolean;
  objectViewsEnabled?: boolean;
  timeSeriesEnabled?: boolean;
  geoEnabled?: boolean;
  geoProperties?: {
    latitude: string;
    longitude: string;
  };
  sourceSync?: "automatic" | "manual";
  typeId: string;
  identifierProperty: string;
  properties: {
    column: OntologyColumn;
    owner: "source" | "operational" | "derived";
    derivation: {
      function: "days_between" | "is_after";
      arguments: string[];
    } | null;
    valueType?: ResourceRef | null;
    sharedProperty?: ResourceRef | null;
    sourceEncoding?: "json" | null;
    displayName?: string;
    description?: string;
    valueFormatting?: {
      kind: "currency";
      currencyCode: string;
      notation: "standard" | "compact";
    } | {
      kind: "percent";
    } | {
      kind: "link";
    };
    visibility?: "normal" | "prominent" | "hidden";
    editable?: boolean;
    searchable?: boolean;
    required?: boolean;
    sensitive?: boolean;
  } & unknown[];
  interfaces: string[];
  interfaceImplementations?: {
    interface: ResourceRef;
    properties: {
      [key: string]: string;
    };
    links: {
      [key: string]: string;
    };
    actions: {
      [key: string]: {
        definition: ResourceRef;
        receiverParameter: string;
        parameters: {
          [key: string]: string;
        };
      };
    };
  }[];
  timeSeries?: TimeSeriesDefinition[];
  relations: {
    name: string;
    targetType: ResourceRef;
    cardinality: "one" | "many";
    onDelete: "restrict" | "unlink" | "tombstone";
    sourceProperty?: string;
    backing?: {
      kind: "dataset";
      dataset: ResourceRef;
      sourceColumn: string;
      targetColumn: string;
      properties: LogicalColumn[];
    };
    displayName?: string;
    inverseDisplayName?: string;
  }[];
  projection: {
    dataset: ResourceRef;
    strategy: "virtual" | "materialized";
    sources?: ResourceRef[];
    writeback?: {
      dataset: ResourceRef;
      mode: "latest-overlay";
    };
  };
}

/** dono: ontologia, conceito: ontology-type-group */
export interface ObjectTypeGroupRequest {
  name: string;
  description?: string;
}

/** dono: transformacao, conceito: sql-query */
export interface SavedQueryRequest {
  queryId: string;
  sql: string;
  dialect: string;
  parameters?: InputContract | null;
  parameterDefaults?: ParameterValues;
  parameterLabels?: QueryParameterLabels;
  visualizations?: QueryVisualization[];
  datasets?: ResourceRef[];
  context?: SqlContext;
}

/** dono: tess, conceito: provider */
export interface ProviderRequest {
  id?: string;
  kind: "hosted" | "local";
  endpoint: string;
  regions: string[];
  retention: "none" | "provider_policy";
  allowed: boolean;
  apiKey?: string | null;
}

/** dono: tess, conceito: model-catalog */
export type ModelRequest = {
  id?: string;
  provider: ResourceRef;
  providerModelId: string;
  providerRevision: string | null;
  reproducibility: "pinned" | "provider_unversioned";
  capabilities: ("text" | "vision" | "embedding" | "tool_call" | "structured_output")[];
  contextTokens: number;
  price: {
    currency: "USD";
    inputPerMillion: string;
    outputPerMillion: string;
    observedAt: string;
  } | {
    currency: "USD";
    billing: "provider_managed";
    inputPerMillion: null;
    outputPerMillion: null;
    observedAt: string;
  };
  allowed: boolean;
} & unknown;

/** dono: tess, conceito: model-routing */
export type RoutingPolicyRequest = {
  id?: string;
  mode: "fixed" | "rules" | "automatic";
  allowedModels: ResourceRef[];
  allowedDeciders?: ResourceRef[];
  regions: string[];
  retention: "none" | "provider_policy";
  externalContextAllowed: boolean;
  decider?: ResourceRef | null;
  budgetUsd: string;
  rules?: {
    providerManagedModel?: string;
    pinnedByMode: {
      ask?: string;
      explain?: string;
      act?: string;
    };
    modelTiers?: {
      [key: string]: "fast" | "strong";
    };
    taskTiers?: {
      chat?: "fast" | "strong" | "largest";
      explain?: "fast" | "strong" | "largest";
      describe?: "fast" | "strong" | "largest";
      sql_simple?: "fast" | "strong" | "largest";
      sql_complex?: "fast" | "strong" | "largest";
      sql_fix?: "fast" | "strong" | "largest";
      act?: "fast" | "strong" | "largest";
      long_context?: "fast" | "strong" | "largest";
      internal?: "fast" | "strong" | "largest";
    };
    costTier?: "low" | "balanced" | "high";
    fallbackOrder?: string[];
    allowPersonModelChoice?: boolean;
    servedEndpoints?: {
      [key: string]: {
        version: number;
        entities: {
          name: string;
          model: string;
          trafficPercentage: number;
        }[];
      };
    };
    gateway?: {
      [key: string]: {
        rateLimits?: {
          key: "endpoint" | "user";
          calls?: number;
          tokens?: number;
        }[];
        fallbackEnabled?: boolean;
        usageTracking?: boolean;
        inferenceTable?: boolean;
        routeOptimized?: boolean;
        guardrails?: {
          inputPii?: "none" | "block" | "mask";
          outputPii?: "none" | "block" | "mask";
          inputSafety?: boolean;
          outputSafety?: boolean;
          safetyModel?: string;
        };
      };
    };
  };
} & unknown;

/** dono: tess, conceito: provider */
export interface ProviderTestRequest {
  policy: string;
}

/** dono: tess, conceito: model-routing */
export interface RoutingRequest {
  policy: string;
  mode: "ask" | "explain" | "act";
  classification: "public" | "internal" | "restricted";
  inputTokens: number;
  outputTokens: number;
  hasContext?: boolean;
  endpoint?: string;
}

/** dono: acoes, conceito: action */
export type ActionDefinitionRequest = {
  actionId: string;
  input: LogicalSchema;
  step: {
    kind: "set";
    target: {
      parameter: string;
      typeId: string;
    };
    property: string;
    value: {
      parameter: string;
    };
  };
  separationOfDuties?: boolean;
  proposalTtlSeconds?: number;
  approvalTtlSeconds?: number;
  timeoutSeconds?: number;
} | RulesActionDefinitionRequest;

/** dono: acoes, conceito: action-proposal */
export interface ActionProposalRequest {
  definition: ResourceRef;
  input: ParameterValues;
  readSet: ObjectRef[];
  inputs?: ActionInputs[];
  functionRuns?: {
    [key: string]: string;
  };
}

/** dono: acoes, conceito: approval */
export interface ApprovalRequest {
  previewDigest: string;
  inputDigest: string;
  decision: "approve" | "reject";
  reason?: string;
  apply?: boolean;
}

/** dono: acoes, conceito: action-invocation */
export interface ActionInvocationRequest {
  proposal: ResourceRef;
  approval: ResourceRef;
  expectedPreviewDigest: string;
}

/** dono: fundacao, conceito: version */
export interface VersionRequest {
  branch: string;
  parent: ResourceRef | null;
  manifestDigest: string;
  publish: boolean;
}

/** dono: fundacao, conceito: workspace-asset */
export interface WorkspaceImportRequest {
  url: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface WorkspaceImportResponse {
  items: WorkspaceEntry[];
}

/** dono: fundacao, conceito: workspace-asset */
export interface AssetCloneRequest {
  name: string;
  parentId: string;
  includeOutputs?: boolean;
}

/** dono: fundacao, conceito: workspace-file */
export interface FileCreateRequest {
  name: string;
  parentId: string;
  content?: string;
}

/** dono: fundacao, conceito: workspace-file */
export interface FileSaveRequest {
  content: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface AssetRequest {
  parent: ResourceRef | null;
  kind: "folder" | "dataset" | "pipeline" | "query" | "notebook" | "app" | "ontology" | "agent" | "action" | "file" | "alert" | "tess_agent";
  name: string;
  classification: "public" | "internal" | "restricted";
}

/** dono: fundacao, conceito: workspace-asset */
export interface FolderRequest {
  parent: ResourceRef;
  name: string;
}

/** dono: fundacao, conceito: workspace-asset */
export interface WorkspaceChangeRequest {
  name?: string;
  parent?: ResourceRef;
  description?: string | null;
}

/** dono: dados, conceito: import */
export interface ImportPlanRequest {
  sourceDigest: string;
  schemaVersion: "databricks.local.v1";
  upload: ResourceRef;
  demo: boolean;
}

/** dono: dados, conceito: import */
export interface ImportRequest {
  plan: ResourceRef;
  planDigest: string;
}

/** dono: fundacao, conceito: deletion */
export interface DeletionCommand {
  resources: ResourceRef[];
  reason: "user_request" | "retention" | "administrative";
}

/** dono: tess, conceito: memory */
export interface MemoryRecallRequest {
  query: string;
  scope: "personal" | "project" | "workspace" | "object";
  binding: ResourceRef | null;
  limit: number;
}

/** dono: tess, conceito: memory */
export interface MemoryPage {
  items: Memory[];
  page: PageInfo;
  policyVersion: string;
}

/** dono: tess, conceito: evaluation */
export interface EvaluationRequest {
  suite: ResourceRef;
  agent: ResourceRef;
  dataset: SnapshotRef;
  repetitions: number;
  budget: Budget;
}

/** dono: transformacao, conceito: query-snippet */
export interface QuerySnippetRequest {
  trigger: string;
  description: string;
  code: string;
}

/** dono: transformacao, conceito: query-snippet */
export interface QuerySnippet {
  id: string;
  trigger: string;
  description: string;
  code: string;
  ownerSubjectId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

/** dono: transformacao, conceito: query-snippet */
export interface QuerySnippetPage {
  items: QuerySnippet[];
  nextCursor: string | null;
}

/** dono: dados, conceito: marketplace-listing */
export interface MarketplaceSource {
  catalog: string;
  schema: string | null;
  table: string | null;
}

/** dono: dados, conceito: marketplace-provider */
export interface MarketplaceProviderRequest {
  name: string;
  description: string;
  website: string;
}

/** dono: dados, conceito: marketplace-provider */
export interface MarketplaceProvider {
  id: string;
  name: string;
  description: string;
  website: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: marketplace-provider */
export interface MarketplaceProviderPage {
  items: MarketplaceProvider[];
  nextCursor: string | null;
}

/** dono: dados, conceito: marketplace-listing */
export interface MarketplaceListingRequest {
  providerId: string;
  name: string;
  description: string;
  category: string;
  access: "instant" | "request";
  source: MarketplaceSource;
  terms: string;
  licenseUrl: string;
}

/** dono: dados, conceito: marketplace-listing */
export interface MarketplaceListing {
  id: string;
  providerId: string;
  name: string;
  description: string;
  category: string;
  access: "instant" | "request";
  source: MarketplaceSource;
  terms: string;
  licenseUrl: string;
  providerName: string;
  dataAssets: {
    catalog: string;
    schema: string;
    name: string;
  }[];
  state: "draft" | "published" | "unpublished" | "archived";
  publishedAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: marketplace-listing */
export interface MarketplaceListingPage {
  items: MarketplaceListing[];
  nextCursor: string | null;
  total: number;
}

/** dono: dados, conceito: marketplace-access */
export interface MarketplaceAccessRequest {
  listingRevision: number;
  acceptedTerms: true;
  company: string;
  intendedUse: string;
  additionalComments: string;
}

/** dono: dados, conceito: marketplace-access */
export interface MarketplaceAccess {
  id: string;
  listingId: string;
  listingName: string;
  providerName: string;
  accessMode: "instant" | "request";
  subjectId: string;
  status: "Pending" | "Installed" | "Removed" | "Rejected" | "Cancelled" | "Revoked";
  catalogName: string;
  termsDigest: string;
  termsAcceptedAt: string;
  reviewedAt: string | null;
  installedAt: string | null;
  company: string;
  intendedUse: string;
  additionalComments: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: marketplace-access */
export interface MarketplaceAccessPage {
  items: MarketplaceAccess[];
  nextCursor: string | null;
}

/** dono: dados, conceito: marketplace-grant */
export interface MarketplaceGrant {
  accessId: string;
  policyId: string;
  workspaceId: string;
  resourceKind: "catalog" | "schema" | "dataset";
  resourceId: string;
}

/** dono: dados, conceito: open-sharing-share */
export interface OpenSharingShareRequest {
  name: string;
  description: string;
}

/** dono: dados, conceito: open-sharing-share */
export interface OpenSharingShare {
  id: string;
  publisherWorkspaceId: string;
  ownerSubjectId: string;
  ownerKind: "human" | "service";
  revision: number;
  createdAt: string;
  updatedAt: string;
  name: string;
  description: string;
}

/** dono: dados, conceito: open-sharing-share */
export interface OpenSharingSharePage {
  items: OpenSharingShare[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-recipient */
export interface OpenSharingRecipientRequest {
  name: string;
  description: string;
  workspaceId: string;
  subjectId: string;
  subjectKind: "human" | "service";
}

/** dono: dados, conceito: open-sharing-recipient */
export interface OpenSharingRecipient {
  id: string;
  publisherWorkspaceId: string;
  ownerSubjectId: string;
  ownerKind: "human" | "service";
  revision: number;
  createdAt: string;
  updatedAt: string;
  name: string;
  description: string;
  workspaceId: string;
  subjectId: string;
  subjectKind: "human" | "service";
  authenticationType?: "local" | "open" | "oidc";
  revokedAt?: string | null;
}

/** dono: dados, conceito: open-sharing-oidc-policy */
export interface OpenSharingOidcRecipientRequest {
  name: string;
  description: string;
  issuer: string;
  jwksUri?: string;
  subjectClaim?: string;
  subject: string;
  requiredClaims?: {
    [key: string]: string;
  };
}

/** dono: dados, conceito: open-sharing-oidc-policy */
export interface OpenSharingOidcPolicyRequest {
  issuer: string;
  jwksUri?: string;
  subjectClaim?: string;
  subject: string;
  requiredClaims?: {
    [key: string]: string;
  };
}

/** dono: dados, conceito: open-sharing-oidc-policy */
export interface OpenSharingOidcPolicy {
  recipientId: string;
  issuer: string;
  jwksUri: string | null;
  subjectClaim: string;
  subject: string;
  requiredClaims: {
    [key: string]: string;
  };
  audience: string;
  revision: number;
}

/** dono: dados, conceito: open-sharing-recipient */
export interface OpenSharingOpenRecipientRequest {
  name: string;
  description: string;
  tokenLifetimeSeconds?: number;
  email?: string;
}

/** dono: dados, conceito: open-sharing-activation */
export interface OpenSharingRecipientRotateRequest {
  tokenLifetimeSeconds?: number;
}

/** dono: dados, conceito: open-sharing-recipient */
export interface OpenSharingRecipientPage {
  items: OpenSharingRecipient[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-asset */
export interface OpenSharingAssetRequest {
  datasetId: string;
  columns: string[];
}

/** dono: dados, conceito: open-sharing-asset */
export interface OpenSharingDeliveryAsset {
  datasetId: string;
  columns: string[];
  catalog: string;
  schema: string;
  table: string;
}

/** dono: dados, conceito: open-sharing-assignment */
export interface OpenSharingDeliveryRequest {
  state: "draft" | "active" | "suspended" | "trashed";
  assets: OpenSharingAssetRequest[];
  recipientIds: string[];
}

/** dono: dados, conceito: open-sharing-assignment */
export interface OpenSharingDelivery {
  shareId: string;
  revision: number;
  state: "draft" | "active" | "suspended" | "trashed";
  assets: OpenSharingDeliveryAsset[];
  recipientIds: string[];
}

/** dono: dados, conceito: open-sharing-recipient */
export interface OpenSharingTarget {
  sharingIdentifier: string;
  workspaceId: string;
  subjectId: string;
  subjectKind: "human" | "service";
  displayName: string;
}

/** dono: dados, conceito: open-sharing-recipient */
export interface OpenSharingContext {
  canCreate: boolean;
  sharingIdentifier: string;
  targets: OpenSharingTarget[];
  truncated: boolean;
  externalSharingEnabled?: boolean;
  externalSharingAvailable?: boolean;
  recipientTokenLifetimeSeconds?: number;
}

/** dono: dados, conceito: open-sharing-asset */
export interface OpenSharingReceivedAsset {
  dataset: ResourceRef;
  catalog: string;
  schema: string;
  table: string;
  columns: string[];
}

/** dono: dados, conceito: open-sharing-share */
export interface OpenSharingReceived {
  share: OpenSharingShare;
  assets: OpenSharingReceivedAsset[];
}

/** dono: dados, conceito: open-sharing-share */
export interface OpenSharingReceivedPage {
  items: OpenSharingReceived[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-share */
export interface OpenSharingProtocolShare {
  name: string;
  id?: string;
}

/** dono: dados, conceito: open-sharing-share */
export interface OpenSharingProtocolShareResponse {
  share: OpenSharingProtocolShare;
}

/** dono: dados, conceito: open-sharing-share */
export interface OpenSharingProtocolSharePage {
  items: OpenSharingProtocolShare[];
  nextPageToken?: string;
}

/** dono: dados, conceito: open-sharing-asset */
export interface OpenSharingProtocolSchema {
  name: string;
  share: string;
}

/** dono: dados, conceito: open-sharing-asset */
export interface OpenSharingProtocolSchemaPage {
  items: OpenSharingProtocolSchema[];
  nextPageToken?: string;
}

/** dono: dados, conceito: open-sharing-asset */
export interface OpenSharingProtocolTable {
  name: string;
  schema: string;
  share: string;
  id?: string;
}

/** dono: dados, conceito: open-sharing-asset */
export interface OpenSharingProtocolTablePage {
  items: OpenSharingProtocolTable[];
  nextPageToken?: string;
}

/** dono: dados, conceito: open-sharing-asset */
export interface OpenSharingProtocolQuery {
  predicateHints?: string[];
  jsonPredicateHints?: string;
  limitHint?: number;
  version?: number;
  timestamp?: string;
}

/** dono: dados, conceito: open-sharing-activation */
export interface OpenSharingActivation {
  recipientId: string;
  activationLink: string | null;
  expiresAt: string;
  tokenExpiresAt: string;
  state: "unused" | "consumed" | "revoked";
  revision: number;
  delivery: "email" | "link";
  email: string | null;
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingNotebookAddRequest {
  notebookId: string;
  version: string;
  alias: string;
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingNotebookMember {
  alias: string;
  version: string;
  contentDigest: string;
  createdAt: string;
  active: boolean;
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingNotebookPage {
  revision: number;
  items: OpenSharingNotebookMember[];
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingNotebookAddResponse {
  revision: number;
  item: OpenSharingNotebookMember;
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingNotebookChangeResponse {
  revision: number;
}

/** dono: transformacao, conceito: open-sharing-notebook-snapshot */
export interface OpenSharingNotebookPreview {
  alias: string;
  version: string;
  contentDigest: string;
  language: "python" | "sql" | "scala" | "r";
  cells: NotebookCell[];
}

/** dono: transformacao, conceito: open-sharing-notebook-snapshot */
export interface OpenSharingNotebookCloneRequest {
  name: string;
  parentId: string;
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingNotebookReceived {
  alias: string;
  version: string;
  contentDigest: string;
  createdAt: string;
  active: boolean;
  publisherWorkspaceId: string;
  shareId: string;
  shareName: string;
  share: OpenSharingShare;
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingNotebookReceivedPage {
  items: OpenSharingNotebookReceived[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingProtocolNotebook {
  name: string;
  share: string;
  version: string;
  contentDigest: string;
}

/** dono: dados, conceito: open-sharing-notebook */
export interface OpenSharingProtocolNotebookPage {
  items: OpenSharingProtocolNotebook[];
  nextPageToken?: string;
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingVolumeAddRequest {
  volumeId: string;
  alias: string;
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingVolumeMember {
  alias: string;
  volumeId: string;
  catalog: string;
  schema: string;
  name: string;
  volumeType: "MANAGED" | "EXTERNAL";
  createdAt: string;
  active: boolean;
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingVolumePage {
  revision: number;
  items: OpenSharingVolumeMember[];
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingVolumeAddResponse {
  revision: number;
  item: OpenSharingVolumeMember;
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingVolumeReceived {
  alias: string;
  volumeId: string;
  catalog: string;
  schema: string;
  name: string;
  volumeType: "MANAGED" | "EXTERNAL";
  createdAt: string;
  active: boolean;
  publisherWorkspaceId: string;
  shareId: string;
  shareName: string;
  share: OpenSharingShare;
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingVolumeReceivedPage {
  items: OpenSharingVolumeReceived[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingProtocolVolume {
  name: string;
  share: string;
  volumeType: "MANAGED" | "EXTERNAL";
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingProtocolVolumePage {
  items: OpenSharingProtocolVolume[];
  nextPageToken?: string;
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingProtocolVolumeEntryPage {
  items: VolumeEntry[];
  nextPageToken?: string;
}

/** dono: dados, conceito: open-sharing-volume */
export interface OpenSharingProtocolFile {
  url: string;
  id: string;
  size: number;
  digest: string;
  expirationTimestamp: number;
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingModelAddRequest {
  modelId: string;
  alias: string;
  versions?: number[];
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingModelVersionMember {
  number: number;
  digest: string;
  createdAt: string;
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingModelMember {
  alias: string;
  modelId: string;
  catalog: string;
  schema: string;
  name: string;
  versions: OpenSharingModelVersionMember[];
  createdAt: string;
  active: boolean;
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingModelPage {
  revision: number;
  items: OpenSharingModelMember[];
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingModelAddResponse {
  revision: number;
  item: OpenSharingModelMember;
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingModelReceived {
  alias: string;
  modelId: string;
  catalog: string;
  schema: string;
  name: string;
  versions: OpenSharingModelVersionMember[];
  createdAt: string;
  active: boolean;
  publisherWorkspaceId: string;
  shareId: string;
  shareName: string;
  share: OpenSharingShare;
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingModelReceivedPage {
  items: OpenSharingModelReceived[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingProtocolModel {
  name: string;
  share: string;
  versions: OpenSharingModelVersionMember[];
}

/** dono: dados, conceito: open-sharing-model */
export interface OpenSharingProtocolModelPage {
  items: OpenSharingProtocolModel[];
  nextPageToken?: string;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderProfile {
  shareCredentialsVersion: 1;
  endpoint: string;
  bearerToken: string;
  expirationTime?: string;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderImportRequest {
  name: string;
  description?: string;
  profile: OpenSharingProviderProfile;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderProfileRequest {
  profile: OpenSharingProviderProfile;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProvider {
  id: string;
  name: string;
  description: string;
  endpoint: string;
  endpointHost: string;
  workspaceId: string;
  ownerSubjectId: string;
  tokenExpiresAt: string | null;
  credentialState: "valid" | "expired";
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderPage {
  items: OpenSharingProvider[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderShare {
  name: string;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderSharePage {
  items: OpenSharingProviderShare[];
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderSchema {
  name: string;
  share: string;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderSchemaPage {
  items: OpenSharingProviderSchema[];
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderTable {
  name: string;
  schema: string;
  share: string;
}

/** dono: dados, conceito: open-sharing-provider */
export interface OpenSharingProviderTablePage {
  items: OpenSharingProviderTable[];
}

/** dono: dados, conceito: open-sharing-catalog */
export interface OpenSharingCatalogRequest {
  name: string;
  share: string;
}

/** dono: dados, conceito: open-sharing-catalog */
export interface OpenSharingCatalog {
  ref: ResourceRef;
  name: string;
  providerId: string;
  providerName: string | null;
  share: string;
  ownerSubjectId: string;
  schemas: number;
  tables: number;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: open-sharing-catalog */
export interface OpenSharingCatalogPage {
  items: OpenSharingCatalog[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-table */
export interface OpenSharingTable {
  catalog: string;
  schema: string;
  name: string;
  dataset: ResourceRef;
  share: string;
  shareSchema: string;
  shareTable: string;
  columns: LogicalColumn[];
  unsupportedColumns: string[];
  ownerSubjectId: string;
  createdAt: string;
}

/** dono: dados, conceito: open-sharing-table */
export interface OpenSharingTablePage {
  items: OpenSharingTable[];
  nextCursor: string | null;
}

/** dono: dados, conceito: open-sharing-table */
export interface OpenSharingTableRows {
  schema: LogicalSchema;
  rows: TypedValue[][];
  rowCount: number;
  truncated: boolean;
}

/** dono: dados, conceito: migration-project */
export interface SqlMigrationProjectRequest {
  name: string;
  parentId: string;
  sourceDialect: "T-SQL" | "Snowflake" | "Redshift" | "Oracle" | "BigQuery" | "Teradata" | "PostgreSQL" | "MySQL";
  targetFramework: "SQL" | "Notebooks";
}

/** dono: dados, conceito: migration-project */
export interface SqlMigrationProject {
  id: string;
  name: string;
  parentId: string;
  sourceDialect: "T-SQL" | "Snowflake" | "Redshift" | "Oracle" | "BigQuery" | "Teradata" | "PostgreSQL" | "MySQL";
  targetFramework: "SQL" | "Notebooks";
  revision: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** dono: dados, conceito: migration-project */
export interface SqlMigrationProjectPage {
  items: SqlMigrationProject[];
  next: string | null;
}

/** dono: dados, conceito: migration-project */
export interface SqlMigrationProjectDetail {
  id: string;
  name: string;
  parentId: string;
  sourceDialect: "T-SQL" | "Snowflake" | "Redshift" | "Oracle" | "BigQuery" | "Teradata" | "PostgreSQL" | "MySQL";
  targetFramework: "SQL" | "Notebooks";
  revision: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  sources: SqlMigrationSource[];
  analyses: SqlMigrationAnalysis[];
}

/** dono: dados, conceito: migration-source */
export interface SqlMigrationSource {
  id: string;
  name: string;
  digest: string;
  createdAt: string;
}

/** dono: dados, conceito: migration-source */
export interface SqlMigrationUpload {
  name: string;
  sql: string;
}

/** dono: dados, conceito: migration-analysis */
export interface SqlMigrationAnalyze {
  sourceId: string;
  convert: boolean;
}

/** dono: dados, conceito: migration-analysis */
export interface SqlMigrationAnalysis {
  id: string;
  sourceId: string;
  sourceDialect: "T-SQL" | "Snowflake" | "Redshift" | "Oracle" | "BigQuery" | "Teradata" | "PostgreSQL" | "MySQL";
  targetFramework: "SQL" | "Notebooks";
  convert: boolean;
  state: "queued" | "running" | "succeeded" | "failed";
  createdAt: string;
  completedAt: string | null;
}

/** dono: dados, conceito: migration-analysis */
export interface SqlMigrationReport {
  id: string;
  sourceId: string;
  sourceDialect: "T-SQL" | "Snowflake" | "Redshift" | "Oracle" | "BigQuery" | "Teradata" | "PostgreSQL" | "MySQL";
  targetFramework: "SQL" | "Notebooks";
  convert: boolean;
  state: "queued" | "running" | "succeeded" | "failed";
  createdAt: string;
  completedAt: string | null;
  result: {
    error: "project_deleted" | "worker_unavailable" | "invalid_sql" | "timeout" | "oom" | "cpu" | "output_limit" | "user_error";
  } | {
    statements: {
      index: number;
      kind: string;
      tables: string[];
    }[];
    issues: {
      code: "parse_error" | "unsupported_statement" | "unsupported_conversion" | "output_limit";
      line?: number | null;
      column?: number | null;
      statement?: number;
    }[];
    sql: string | null;
    notebook?: string;
  } | null;
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepNode {
  id: string;
  type: "source" | "filter" | "select" | "rename" | "sort" | "limit" | "aggregate" | "output" | "join" | "combine" | "sql";
  name: string;
  position: {
    x: number;
    y: number;
  };
  config: {
    [key: string]: string | number | boolean | string[] | {
      name: string;
      type: "integer" | "decimal" | "double" | "boolean" | "string" | "date" | "timestamp" | "binary";
      precision?: number;
      scale?: number;
      timezone?: string;
    }[];
  };
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepDocument {
  nodes: VisualPrepNode[];
  edges: {
    id: string;
    source: string;
    target: string;
  }[];
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepRequest {
  name: string;
  document: VisualPrepDocument;
  parentId?: string;
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepRecipe {
  id: string;
  name: string;
  revision: number;
  version: string;
  document: VisualPrepDocument;
  updatedAt: string;
  owner: string;
  history: {
    revision: number;
    at: string;
  }[];
  canEdit: boolean;
  canRun: boolean;
  folder?: ResourceRef | null;
  location?: string | null;
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepPage {
  items: VisualPrepRecipe[];
  nextCursor: string | null;
  canCreate: boolean;
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepPreviewRequest {
  document: VisualPrepDocument;
  nodeId: string;
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepPreview {
  nodeId: string;
  run: Run;
}

/** dono: transformacao, conceito: pipeline */
export type VisualPrepCommand = Record<string, never>;

/** dono: transformacao, conceito: visual-prep-run */
export interface VisualPrepHistoryCommand {
  archived: boolean;
}

/** dono: transformacao, conceito: visual-prep-run */
export interface VisualPrepHistoryItem {
  run: Run;
  version: string;
  at: string;
  archived?: boolean;
  historyRevision?: number;
  canArchive?: boolean;
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepHistory {
  items: VisualPrepHistoryItem[];
  nextCursor?: string | null;
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepImportRequest {
  fileName: string;
  content: string;
  parentId?: string;
}

/** dono: transformacao, conceito: pipeline */
export interface VisualPrepNotebook {
  nbformat: 4;
  nbformat_minor: number;
  metadata: {
    "application/vnd.databricks.v1+notebook": {
      computePreferences: null;
      dashboards: Record<string, never>[];
      inputWidgetPreferences: null;
      language: "python";
      notebookMetadata: Record<string, never>;
      notebookName: string;
      widgets: Record<string, never>;
    };
    language_info: {
      name: "python";
    };
  };
  cells: {
    cell_type: "code";
    execution_count: null;
    metadata: {
      "application/vnd.databricks.v1+cell": {
        cellMetadata: {
          byteLimit: number;
          rowLimit: number;
        };
        inputWidgets: Record<string, never>;
        nuid: string;
        showTitle: boolean;
        tableResultSettingsMap: Record<string, never>;
        title: string;
      };
    };
    outputs: Record<string, never>[];
    source: string[];
  }[];
}

/** dono: tess, conceito: forecast-run */
export interface ForecastRequest {
  name: string;
  dataset: string;
  timeColumn: string;
  targetColumn: string;
  seriesColumns: string[];
  frequency: "hour" | "day" | "week";
  horizon: number;
}

/** dono: tess, conceito: forecast-run */
export interface ForecastResult {
  series: {
    identifiers: (null | boolean | string)[];
    model: "last" | "drift" | "seasonal_last";
    mae: number;
    validationPoints: number;
    forecasts: {
      time: string;
      value: number;
    }[];
  }[];
}

/** dono: tess, conceito: forecast-run */
export interface ForecastRun {
  id: string;
  name: string;
  experimentId: string;
  trackingRunId: string;
  execution: ResourceRef;
  state: string;
  result: ForecastResult | null;
}

/** dono: tess, conceito: forecast-run */
export interface ForecastList {
  items: ForecastRun[];
}

/** dono: tess, conceito: ml-experiment */
export interface TrackingExperiment {
  ref: ResourceRef;
  name: string;
  description: string;
  tags: {
    key: string;
    value: string;
  }[];
  home: ResourceRef;
  location: string;
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  canEdit: boolean;
  deletedAt: string | null;
}

/** dono: tess, conceito: ml-experiment */
export interface TrackingExperimentPage {
  items: TrackingExperiment[];
  nextCursor: string | null;
  canCreate: boolean;
}

/** dono: tess, conceito: ml-experiment */
export interface TrackingExperimentRequest {
  name: string;
  parentId?: string;
}

/** dono: tess, conceito: ml-experiment */
export type TrackingExperimentCommand = {
  op: "update";
  name?: string;
  description?: string;
  tags?: {
    key: string;
    value: string;
  }[];
} | {
  op: "trash" | "restore";
};

/** dono: tess, conceito: tracking-run */
export interface TrackingRun {
  ref: ResourceRef;
  experiment: ResourceRef;
  name: string;
  description: string;
  tags: {
    key: string;
    value: string;
  }[];
  state: "RUNNING" | "FINISHED" | "FAILED" | "KILLED";
  statusOrigin: "reported" | "execution";
  startedAt: string;
  endedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  execution: {
    ref: ResourceRef;
    state: string;
  } | null;
  canEdit: boolean;
  deletedAt: string | null;
}

/** dono: tess, conceito: tracking-run */
export interface TrackingRunPage {
  items: TrackingRun[];
  nextCursor: string | null;
}

/** dono: tess, conceito: tracking-run */
export interface TrackingRunRequest {
  name: string;
  startedAt?: string;
  execution?: ResourceRef | null;
}

/** dono: tess, conceito: tracking-metric */
export interface TrackingMetric {
  key: string;
  value: number;
  step: number;
  observedAt: string;
}

/** dono: tess, conceito: tracking-metric */
export interface TrackingMetricPage {
  items: {
    key: string;
    value: number;
    step: number;
    observedAt: string;
  }[];
  nextCursor: string | null;
}

/** dono: tess, conceito: tracking-artifact */
export interface TrackingArtifactRequest {
  label: string;
  source: ResourceRef;
  artifact: ResourceRef;
  description?: string;
  signature?: {
    inputs: LogicalSchema;
    outputs: LogicalSchema;
  } | null;
}

/** dono: tess, conceito: tracking-artifact */
export interface TrackingModelRequest {
  artifactPath: string;
  portable: PortableModelArtifact;
  description?: string;
}

/** dono: tess, conceito: tracking-run */
export interface TrackingBatch {
  params?: {
    key: string;
    value: string;
  }[];
  metrics?: {
    key: string;
    value: number;
    step: number;
    observedAt: string;
  }[];
  tags?: {
    key: string;
    value: string;
  }[];
  artifacts?: TrackingArtifactRequest[];
  models?: TrackingModelRequest[];
}

/** dono: tess, conceito: tracking-run */
export type TrackingRunCommand = {
  op: "update";
  name?: string;
  description?: string;
  tags?: {
    key: string;
    value: string;
  }[];
} | {
  op: "finish";
  state: "FINISHED" | "FAILED" | "KILLED";
  endedAt?: string;
} | {
  op: "trash" | "restore";
};

/** dono: tess, conceito: tracking-run */
export interface TrackingRunDetail {
  run: TrackingRun;
  params: {
    key: string;
    value: string;
  }[];
  metrics: {
    key: string;
    value: number;
    step: number;
    observedAt: string;
  }[];
  artifacts: TrackingArtifact[];
}

/** dono: tess, conceito: tracking-artifact */
export interface TrackingArtifact {
  id: string;
  run: ResourceRef;
  label: string;
  state: "available" | "unavailable";
  description: string;
  createdBy: string;
  createdAt: string;
  canRegister: boolean;
  models: TrackingModelLink[];
}

/** dono: tess, conceito: tracking-artifact */
export interface TrackingArtifactDetail {
  id: string;
  run: ResourceRef;
  label: string;
  state: "available" | "unavailable";
  description: string;
  createdBy: string;
  createdAt: string;
  canRegister: boolean;
  models: TrackingModelLink[];
  source: ResourceRef | null;
  artifact: ResourceRef | null;
  digest: string | null;
  signature: {
    inputs: LogicalSchema;
    outputs: LogicalSchema;
  } | null;
}

/** dono: tess, conceito: tracking-model-link */
export type TrackingRegisterRequest = {
  modelId: string;
  modelRevision: number;
} | {
  create: RegisteredModelRequest;
};

/** dono: tess, conceito: tracking-model-link */
export interface TrackingModelLink {
  model: ResourceRef | null;
  version: ResourceRef | null;
  name: string | null;
  createdAt: string;
}

/** dono: tess, conceito: tracking-model-link */
export interface TrackingExperimentModels {
  items: {
    run: TrackingRun;
    artifact: TrackingArtifact;
    model: RegisteredModel;
    version: RegisteredModelVersionSummary;
  }[];
  nextCursor: string | null;
}

/** dono: tess, conceito: feature-definition */
export interface FeatureSource {
  table: {
    catalog: string;
    schema: string;
    table: string;
  };
  tableId: string;
  dataset: ResourceRef;
  snapshot: SnapshotRef;
  columns: LogicalColumn[];
}

/** dono: tess, conceito: feature-definition */
export interface FeatureSourceRequest {
  table: {
    catalog: string;
    schema: string;
    table: string;
  };
}

/** dono: tess, conceito: feature-definition */
export type FeatureConfig = {
  kind: "table" | "view";
  source: {
    tableId: string;
    dataset: ResourceRef;
    snapshot: SnapshotRef;
  };
  entities: string[];
  features: {
    name: string;
    column: string;
  }[];
} | {
  kind: "service";
  members: {
    definitionId: string;
    revision: number;
    columns: string[];
  }[];
};

/** dono: tess, conceito: feature-definition */
export interface FeatureRequest {
  name: string;
  config: FeatureConfig;
  description?: string;
  tags?: {
    key: string;
    value: string;
  }[];
}

/** dono: tess, conceito: feature-definition */
export type FeatureCommand = {
  op: "update";
  name?: string;
  description?: string;
  tags?: {
    key: string;
    value: string;
  }[];
} | {
  op: "replace";
  config: FeatureConfig;
} | {
  op: "trash" | "restore";
};

/** dono: tess, conceito: feature-definition */
export interface FeatureDefinition {
  ref: ResourceRef;
  kind: "table" | "view" | "service";
  name: string;
  description: string;
  tags: {
    key: string;
    value: string;
  }[];
  home: ResourceRef;
  location: string;
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  state: "registered" | "stale";
  source: FeatureSource | null;
  selectedSnapshot: SnapshotRef | null;
  entities: string[];
  features: LogicalColumn[];
  members: {
    ref: ResourceRef;
    selectedRevision: number;
    name: string;
    entities: string[];
    features: LogicalColumn[];
  }[];
  canEdit: boolean;
  deletedAt: string | null;
}

/** dono: tess, conceito: feature-definition */
export interface FeaturePage {
  items: FeatureDefinition[];
  nextCursor: string | null;
}

/** dono: tess, conceito: document-agent */
export interface DocumentAgentSource {
  table: {
    catalog: string;
    schema: string;
    table: string;
  };
  tableId: string;
  dataset: ResourceRef;
  snapshot: SnapshotRef;
  column: LogicalColumn;
  classification: "public" | "internal" | "restricted";
}

/** dono: tess, conceito: document-agent */
export interface DocumentAgentSourceRequest {
  table: {
    catalog: string;
    schema: string;
    table: string;
  };
  column: string;
}

/** dono: tess, conceito: document-agent */
export interface DocumentAgentSourceSelection {
  tableId: string;
  dataset: ResourceRef;
  snapshot: SnapshotRef;
  column: string;
}

/** dono: tess, conceito: document-agent-version */
export type DocumentAgentSpec = {
  model: ResourceRef;
  policy: string;
  instructions: string;
  maxOutputTokens: number;
  kind: "ie";
  fields: {
    name: string;
    type: "string" | "number" | "boolean";
    nullable: boolean;
  }[];
} | {
  model: ResourceRef;
  policy: string;
  instructions: string;
  maxOutputTokens: number;
  kind: "tc";
  labels: string[];
};

/** dono: tess, conceito: document-agent */
export interface DocumentAgentRequest {
  name: string;
  kind: "ie" | "tc";
  source: {
    tableId: string;
    dataset: ResourceRef;
    snapshot: SnapshotRef;
    column: string;
  };
}

/** dono: tess, conceito: document-agent */
export type DocumentAgentCommand = {
  op: "update";
  name?: string;
  description?: string;
} | {
  op: "source";
  source: {
    tableId: string;
    dataset: ResourceRef;
    snapshot: SnapshotRef;
    column: string;
  };
} | {
  op: "trash" | "restore";
};

/** dono: tess, conceito: document-agent */
export interface DocumentAgent {
  ref: ResourceRef;
  name: string;
  kind: "ie" | "tc";
  description: string;
  home: ResourceRef;
  location: string;
  source: DocumentAgentSource;
  selectedSnapshot: SnapshotRef;
  state: "draft" | "published" | "stale";
  latestVersion: number | null;
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  canEdit: boolean;
  deletedAt: string | null;
}

/** dono: tess, conceito: document-agent */
export interface DocumentAgentPage {
  items: DocumentAgent[];
  nextCursor: string | null;
  canCreate: boolean;
}

/** dono: tess, conceito: document-agent-version */
export interface DocumentAgentVersion {
  ref: ResourceRef;
  agent: ResourceRef;
  number: number;
  spec: DocumentAgentSpec;
  source: DocumentAgentSource;
  state: "current" | "stale";
  createdBy: string;
  createdAt: string;
}

/** dono: tess, conceito: document-agent-version */
export interface DocumentAgentVersionPage {
  items: DocumentAgentVersion[];
  nextCursor: string | null;
}

/** dono: tess, conceito: document-agent-version */
export interface DocumentAgentInput {
  text: string;
}

/** dono: tess, conceito: document-agent-version */
export interface DocumentAgentReceipt {
  ref: ResourceRef;
  state: "accepted" | "running" | "succeeded" | "failed" | "canceled";
  provider: ResourceRef;
  model: ResourceRef;
  modelRevision: string | null;
  reproducibility: "pinned" | "provider_unversioned";
  policyVersion: string;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: string | null;
    costKind: "estimated" | "observed" | "confirmed" | "not_measured";
    cachedInputTokens?: number;
  } & unknown & unknown;
  attempts: {
    model: ResourceRef;
    provider: ResourceRef;
    state: "accepted" | "running" | "succeeded" | "failed" | "timeout";
    latencyMillis: number;
  }[];
}

/** dono: tess, conceito: document-agent-trace */
export interface DocumentAgentTrace {
  id: string;
  agent: ResourceRef;
  version: number;
  kind: "ie" | "tc";
  model: ResourceRef;
  requestedBy: string;
  startedAt: string;
  durationMicros: number;
  status: "succeeded" | "failed" | "canceled" | "invalid_output" | "refused" | "unfinished";
  inputChars: number;
  inputTokensEstimate: number;
  modelCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  spans: {
    name: "authorize" | "model_call" | "parse_output";
    offsetMicros: number;
    durationMicros: number;
  }[];
}

/** dono: tess, conceito: document-agent-trace */
export interface DocumentAgentTracePage {
  items: DocumentAgentTrace[];
}

/** dono: tess, conceito: document-agent-trace */
export interface DocumentAgentTraceStorage {
  location: "datacube-database";
  table: string;
  retentionDays: number;
  contentStored: boolean;
  ownTraceCount: number;
  ownOldestAt: string | null;
}

/** dono: tess, conceito: document-agent-version */
export interface DocumentAgentReply {
  state: "accepted" | "running" | "unknown" | "succeeded" | "failed" | "canceled" | "invalid_output";
  invocation: DocumentAgentReceipt;
  output: {
    kind: "ie";
    fields: {
      name: string;
      value: TypedValue;
    }[];
  } | {
    kind: "tc";
    label: string;
  } | null;
}

/** dono: tess, conceito: registered-model-version */
export interface PortableModelArtifact {
  format: "datacube-portable-model-v1";
  link: "linear" | "logistic";
  features: string[];
  coefficients: number[];
  intercept: number;
}

/** dono: tess, conceito: model-endpoint */
export interface ModelPredictionRequest {
  instances: number[][];
}

/** dono: tess, conceito: model-endpoint */
export interface ModelPredictionResult {
  model: ResourceRef;
  predictions: number[];
  traceId?: string;
}

/** dono: tess, conceito: registered-model-trace */
export interface RegisteredModelTrace {
  id: string;
  endpoint: ResourceRef;
  startedAt: string;
  durationMicros: number;
  rowCount: number;
  spans: {
    name: "authorize" | "predict";
    offsetMicros: number;
    durationMicros: number;
  }[];
}

/** dono: tess, conceito: registered-model-trace */
export interface RegisteredModelTracePage {
  items: RegisteredModelTrace[];
}

/** dono: tess, conceito: registered-model-event */
export interface RegisteredModelEvent {
  id: string;
  kind: "model_created" | "version_registered" | "model_updated" | "alias_set" | "alias_removed" | "version_tags" | "version_description" | "owner_changed" | "deployment_job" | "serving_changed" | "trashed" | "restored";
  version: number | null;
  actor: string;
  occurredAt: string;
  detail: {
    alias?: string;
    fromOwner?: string;
    toOwner?: string;
    enabled?: boolean;
    jobId?: string | null;
    runId?: string;
  };
}

/** dono: tess, conceito: registered-model-event */
export interface RegisteredModelEventPage {
  items: RegisteredModelEvent[];
  nextCursor: string | null;
}

/** dono: tess, conceito: registered-model */
export interface RegisteredModel {
  ref: ResourceRef;
  registry: "catalog";
  namespace: ResourceRef;
  location: string;
  name: string;
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  description: string;
  tags: {
    key: string;
    value: string;
  }[];
  aliases: {
    name: string;
    version: number;
  }[];
  versionCount: number;
  deletedAt: string | null;
  canEdit: boolean;
}

/** dono: tess, conceito: registered-model */
export interface RegisteredModelPage {
  items: RegisteredModel[];
  nextCursor: string | null;
  canCreate: boolean;
}

/** dono: tess, conceito: registered-model */
export interface RegisteredModelRequest {
  registry: "catalog";
  name: string;
}

/** dono: tess, conceito: registered-model */
export type RegisteredModelCommand = {
  op: "update";
  name?: string;
  description?: string;
  tags?: {
    key: string;
    value: string;
  }[];
} | {
  op: "alias";
  name: string;
  version: number | null;
} | {
  op: "versionTags";
  version: number;
  tags: {
    key: string;
    value: string;
  }[];
} | {
  op: "versionDescription";
  version: number;
  description: string;
} | {
  op: "owner";
  ownerSubjectId: string;
} | {
  op: "deploymentJob";
  jobId: string | null;
} | {
  op: "serveVersion";
  version: number;
  enabled: boolean;
} | {
  op: "trash" | "restore";
};

/** dono: tess, conceito: registered-model-version */
export type RegisteredModelVersionRequest = {
  source: ResourceRef;
  artifact: ResourceRef;
  description?: string;
  signature?: {
    inputs: LogicalSchema;
    outputs: LogicalSchema;
  } | null;
} | {
  portable: PortableModelArtifact;
  description?: string;
};

/** dono: tess, conceito: registered-model-version */
export interface RegisteredModelVersion {
  ref: ResourceRef;
  model: ResourceRef;
  number: number;
  state: "registered" | "unavailable";
  source: ResourceRef | null;
  artifact: ResourceRef | null;
  digest: string | null;
  signature: {
    inputs: LogicalSchema;
    outputs: LogicalSchema;
  } | null;
  description: string;
  tags: {
    key: string;
    value: string;
  }[];
  createdBy: string;
  createdAt: string;
  lineage?: {
    experimentId: string;
    runId: string;
  };
  deploymentRun?: {
    jobId: string;
    runId: string;
    state: string;
  };
  serving?: {
    supported: boolean;
    endpoint: ResourceRef | null;
    enabled: boolean;
  };
}

/** dono: tess, conceito: registered-model-version */
export interface RegisteredModelVersionSummary {
  ref: ResourceRef;
  number: number;
  state: "registered" | "unavailable";
  description: string;
  tags: {
    key: string;
    value: string;
  }[];
  createdBy: string;
  createdAt: string;
  servingEnabled?: boolean;
}

/** dono: tess, conceito: registered-model-version */
export interface RegisteredModelVersionPage {
  items: RegisteredModelVersionSummary[];
  nextCursor: string | null;
}

/** dono: tess, conceito: registered-model */
export interface RegisteredModelDetail {
  model: RegisteredModel;
  versions: RegisteredModelVersionSummary[];
  nextVersionsCursor: string | null;
  deploymentJob?: {
    id: string;
    name: string;
  } | null;
  canConfigureDeployment?: boolean;
  canChangeOwner?: boolean;
}

/** dono: tess, conceito: model-catalog */
export interface GatewayRegistry {
  models: Model[];
  providers: Provider[];
  policies: RoutingPolicy[];
  sources: PlaygroundModel[];
  canCreateProvider: boolean;
  canCreateModel: boolean;
}

/** dono: tess, conceito: model-catalog */
export interface GatewayModelRequest {
  id: string;
  sourceModel: ResourceRef;
  sourcePolicy: ResourceRef;
}

/** dono: tess, conceito: model-catalog */
export interface GatewayModelCreated {
  model: Model;
  policy: RoutingPolicy;
}

/** dono: tess, conceito: model-invocation */
export interface GatewayUsage {
  since: string;
  through: string;
  calls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: string | null;
  unmeasuredCalls: number;
  partial: boolean;
}

/** dono: tess, conceito: model-catalog */
export interface GatewayModelDetail {
  model: Model;
  policies: RoutingPolicy[];
  usage: GatewayUsage;
}

/** dono: tess, conceito: model-invocation */
export interface PlaygroundParameters {
  temperature?: number;
  topP?: number;
}

/** dono: tess, conceito: model-catalog */
export interface PlaygroundModel {
  id: string;
  name: string;
  model: ResourceRef;
  policy: string;
  contextTokens: number;
  parameters: ("temperature" | "topP")[];
  maxOutputTokens: number;
}

/** dono: tess, conceito: model-catalog */
export interface PlaygroundModels {
  items: PlaygroundModel[];
}

/** dono: tess, conceito: model-invocation */
export interface PlaygroundRequest {
  model: ResourceRef;
  policy: string;
  messages: {
    role: "system" | "user" | "assistant";
    content: string;
  }[];
  maxOutputTokens: number;
  parameters: PlaygroundParameters;
}

/** dono: tess, conceito: model-invocation */
export interface PlaygroundReply {
  state: "accepted" | "running" | "succeeded" | "failed" | "canceled" | "unknown";
  invocation: ModelInvocation;
  guardrail?: {
    code: "guardrail_blocked" | "guardrail_unavailable";
    reason?: "pii" | "safety";
  };
}

/** dono: dados, conceito: storage-credential */
export type StorageCredentialRequest = {
  name: string;
  purpose: "storage" | "service";
  type: "aws_iam_role" | "access_key";
  roleArn?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  endpoint?: string;
  region?: string;
  pathStyle?: boolean;
  comment?: string | null;
  readOnly?: boolean;
} & unknown & unknown & unknown & unknown;

/** dono: dados, conceito: storage-credential */
export interface StorageCredential {
  ref: ResourceRef;
  name: string;
  purpose: "storage" | "service";
  type: "aws_iam_role" | "access_key";
  roleArn: string | null;
  accessKeyId: string | null;
  secretAccessKey: SecretRef | null;
  endpoint: string | null;
  region: string | null;
  pathStyle: boolean;
  comment: string | null;
  readOnly: boolean;
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  usedBy: number;
}

/** dono: dados, conceito: storage-credential */
export interface StorageCredentialPage {
  items: StorageCredential[];
  nextCursor: string | null;
}

/** dono: dados, conceito: external-location */
export interface ExternalLocationRequest {
  name: string;
  url: string;
  credential: string;
  comment?: string | null;
  readOnly?: boolean;
}

/** dono: dados, conceito: external-volume-operation */
export type ExternalVolumeOperationRequest = {
  kind: "list";
  path?: string;
  continuationToken?: string;
} | {
  kind: "read" | "delete" | "create_directory" | "delete_directory";
  path: string;
} | {
  kind: "write";
  path: string;
  content: string;
  sha256: string;
};

/** dono: dados, conceito: external-volume-operation */
export interface ExternalVolumeOperation {
  ref: ResourceRef;
  volume: ResourceRef;
  kind: "list" | "read" | "write" | "delete" | "create_directory" | "delete_directory";
  path: string;
  state: "queued" | "running" | "succeeded" | "failed";
  outcome: ("ok" | "access_denied" | "bucket_not_found" | "endpoint_unreachable" | "tls_failed" | "bad_response" | "not_found" | "too_large" | "already_exists" | "not_empty") | null;
  listing: {
    path: string;
    folders: string[];
    files: {
      path: string;
      name: string;
      size: number;
      lastModified: string | null;
    }[];
    nextToken: string | null;
  } | null;
  file: {
    path: string;
    size: number;
    sha256: string;
  } | null;
  createdAt: string;
  revision: number;
}

/** dono: dados, conceito: external-location */
export interface ExternalLocation {
  ref: ResourceRef;
  name: string;
  url: string;
  credential: string;
  comment: string | null;
  readOnly: boolean;
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** dono: dados, conceito: external-location */
export interface ExternalLocationPage {
  items: ExternalLocation[];
  nextCursor: string | null;
}

/** dono: dados, conceito: catalog-secret */
export interface CatalogSecretRequest {
  catalog: string;
  schema: string;
  name: string;
  value: string;
  comment?: string | null;
}

/** dono: dados, conceito: catalog-secret */
export interface CatalogSecret {
  ref: ResourceRef;
  catalog: string;
  schema: string;
  name: string;
  fullName: string;
  value: SecretRef;
  comment: string | null;
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** dono: dados, conceito: catalog-secret */
export interface CatalogSecretPage {
  items: CatalogSecret[];
  nextCursor: string | null;
}

/** dono: dados, conceito: metastore */
export interface Metastore {
  ref: ResourceRef;
  metastoreId: string;
  name: string;
  region: "local";
  storageRoot: string | null;
  owner: {
    kind: "human" | "service" | "group";
    id: string;
  };
  admins: {
    kind: "human" | "service" | "group";
    id: string;
  }[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  externalSharingEnabled?: boolean;
  recipientTokenLifetimeSeconds?: number;
}

/** dono: dados, conceito: metastore */
export interface MetastoreUpdateRequest {
  name?: string;
  owner?: {
    kind: "human" | "service" | "group";
    id: string;
  };
  externalSharingEnabled?: boolean;
  recipientTokenLifetimeSeconds?: number;
}

/** dono: dados, conceito: external-metadata */
export interface ExternalMetadataRequest {
  name: string;
  systemType: "amazon_redshift" | "azure_synapse" | "confluent" | "databricks" | "google_bigquery" | "kafka" | "looker" | "microsoft_fabric" | "microsoft_sql_server" | "mongodb" | "mysql" | "oracle" | "other" | "postgresql" | "power_bi" | "salesforce" | "sap" | "servicenow" | "snowflake" | "tableau" | "teradata" | "workday";
  entityType: string;
  url?: string | null;
  description?: string | null;
  columns?: string[];
}

/** dono: dados, conceito: external-metadata */
export interface ExternalMetadata {
  ref: ResourceRef;
  name: string;
  systemType: "amazon_redshift" | "azure_synapse" | "confluent" | "databricks" | "google_bigquery" | "kafka" | "looker" | "microsoft_fabric" | "microsoft_sql_server" | "mongodb" | "mysql" | "oracle" | "other" | "postgresql" | "power_bi" | "salesforce" | "sap" | "servicenow" | "snowflake" | "tableau" | "teradata" | "workday";
  entityType: string;
  url: string | null;
  description: string | null;
  columns: string[];
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** dono: dados, conceito: external-metadata */
export interface ExternalMetadataPage {
  items: ExternalMetadata[];
  nextCursor: string | null;
}

/** dono: dados, conceito: external-lineage */
export interface ExternalLineageRequest {
  direction: "upstream" | "downstream";
  target: {
    kind: "table";
    name: string;
  } | {
    kind: "external_metadata";
    name: string;
  };
  columnMappings?: {
    source: string;
    target: string;
  }[];
  properties?: {
    [key: string]: string;
  };
}

/** dono: dados, conceito: external-lineage */
export interface ExternalLineage {
  id: string;
  externalMetadata: string;
  direction: "upstream" | "downstream";
  target: {
    kind: "table";
    name: string;
  } | {
    kind: "external_metadata";
    name: string;
  };
  columnMappings: {
    source: string;
    target: string;
  }[];
  properties: {
    [key: string]: string;
  };
  createdBy: string;
  createdAt: string;
}

/** dono: dados, conceito: external-lineage */
export interface ExternalLineagePage {
  items: ExternalLineage[];
}

/** dono: operacao, conceito: budget */
export interface UsageBudgetThreshold {
  amountUsd: string;
  emails: string[];
}

/** dono: operacao, conceito: budget */
export interface UsageBudgetRequest {
  name: string;
  thresholds: UsageBudgetThreshold[];
}

/** dono: operacao, conceito: budget */
export interface UsageBudgetSpendDay {
  date: string;
  spentUsd: number;
}

/** dono: operacao, conceito: budget */
export interface UsageBudget {
  id: string;
  name: string;
  thresholds: UsageBudgetThreshold[];
  month: string;
  spentUsd: number;
  measured: boolean;
  daily: UsageBudgetSpendDay[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  etag: string;
}

/** dono: operacao, conceito: budget */
export interface UsageBudgetPage {
  items: UsageBudget[];
  nextCursor: string | null;
}

/** dono: operacao, conceito: installation-update */
export interface InstallationUpdate {
  version: string;
  managed: boolean;
  latest: string | null;
  available: boolean;
  checkedAt: string | null;
  notesUrl: string | null;
  request: {
    id: string;
    action: "check" | "update";
    state: "pending" | "claimed" | "expired";
    createdAt: string;
  } | null;
  run: {
    from: string;
    to: string;
    state: "running" | "done" | "failed" | "interrupted";
    step: "backup" | "download" | "restart" | "rollback";
    rolledBack: boolean;
    updatedAt: string;
  } | null;
}

/** dono: operacao, conceito: installation-update */
export interface InstallationUpdateRequest {
  action: "check" | "update";
}

/** dono: operacao, conceito: installation-update */
export interface InstallationUpdateTicket {
  id: string;
  action: "check" | "update";
  openUrl: string;
  expiresAt: string;
}

/** dono: operacao, conceito: installation-update */
export interface InstallationUpdateClaimRequest {
  ticket: string;
}

/** dono: operacao, conceito: installation-update */
export interface InstallationUpdateClaim {
  id: string;
  action: "check" | "update";
}

/** dono: fundacao, conceito: installation-admin */
export interface AccountSummary {
  accountId: string;
  roles: ("account_admin" | "marketplace_admin" | "billing_admin")[];
}

/** dono: fundacao, conceito: installation-admin */
export interface AccountRoleDefinition {
  role: "account_admin" | "marketplace_admin" | "billing_admin";
  assignable: boolean;
  reason: string | null;
}

/** dono: fundacao, conceito: installation-admin */
export interface AccountRoleAssignment {
  subjectId: string;
  role: "account_admin" | "marketplace_admin" | "billing_admin";
  grantedBy: string;
  grantedAt: string;
}

/** dono: fundacao, conceito: installation-admin */
export interface AccountRoleList {
  roles: AccountRoleDefinition[];
  items: AccountRoleAssignment[];
}

/** dono: fundacao, conceito: account-feature */
export interface AccountFeature {
  key: "personal_compute" | "web_terminal" | "admin_protection" | "partner_ai" | "predictive_optimization" | "volume_download" | "tess";
  enabled: boolean;
  available: boolean;
  reason: string | null;
  phase: ("public_preview" | "beta") | null;
}

/** dono: fundacao, conceito: account-feature */
export interface AccountFeatures {
  revision: number;
  items: AccountFeature[];
  updatedBy: string | null;
  updatedAt: string | null;
}

/** dono: fundacao, conceito: account-feature */
export interface AccountFeatureRequest {
  key: "personal_compute" | "web_terminal" | "admin_protection" | "partner_ai" | "predictive_optimization" | "volume_download" | "tess";
  enabled: boolean;
}

/** dono: fundacao, conceito: account-feature-history */
export interface AccountFeatureChange {
  revision: number;
  key: "personal_compute" | "web_terminal" | "admin_protection" | "partner_ai" | "predictive_optimization" | "volume_download" | "tess";
  enabled: boolean;
  actor: string;
  at: string;
}

/** dono: fundacao, conceito: account-feature-history */
export interface AccountFeatureHistory {
  items: AccountFeatureChange[];
}

/** dono: fundacao, conceito: workspace-registry */
export interface AccountWorkspace {
  workspaceId: string;
  name: string;
  state: "provisioning" | "active" | "failed" | "deleting";
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  member: boolean;
}

/** dono: fundacao, conceito: workspace-registry */
export interface AccountWorkspaceList {
  items: AccountWorkspace[];
}

/** dono: fundacao, conceito: workspace-registry */
export interface AccountWorkspaceRequest {
  name: string;
}

/** dono: fundacao, conceito: workspace-registry */
export interface AccountWorkspaceAdmin {
  workspaceId: string;
  subjectId: string;
  groups: string[];
  revision: number;
}

/** dono: dados, conceito: quality-schema-monitor */
export interface QualityRecipient {
  kind: "user" | "destination";
  id: string;
}

/** dono: dados, conceito: quality-schema-monitor */
export interface QualitySchemaMonitorRequest {
  anomalyDetection: boolean;
  slices: string[];
  alertsEnabled: boolean;
  recipients: {
    kind: "user" | "destination";
    id: string;
  }[];
  excludedTables: string[];
}

/** dono: dados, conceito: quality-schema-monitor */
export interface QualitySchemaMonitor {
  catalog: string;
  schema: string;
  enabled: boolean;
  anomalyDetection: boolean;
  slices: string[];
  alertsEnabled: boolean;
  recipients: {
    kind: "user" | "destination";
    id: string;
  }[];
  excludedTables: string[];
  revision: number;
  createdBy: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** dono: dados, conceito: quality-schema-monitor */
export interface QualitySchemaSummary {
  catalog: string;
  schema: string;
  enabled: boolean;
  revision: number;
  monitoredTables: number;
  unhealthyTables: number;
}

/** dono: dados, conceito: quality-schema-monitor */
export interface QualitySchemaSummaryPage {
  items: QualitySchemaSummary[];
}

/** dono: dados, conceito: quality-schema-monitor */
export interface QualityBatchRequest {
  schemas: string[];
  config: QualitySchemaMonitorRequest;
}

/** dono: dados, conceito: quality-schema-monitor */
export interface QualityBatchResult {
  items: QualitySchemaMonitor[];
}

/** dono: dados, conceito: quality-table-scan */
export interface QualityTableHealth {
  table: string;
  tableId: string | null;
  status: "healthy" | "unhealthy" | "training" | "error" | "excluded" | "not_enabled";
  reasons: ("freshness" | "completeness" | "percent_null")[];
  lastScannedAt: string | null;
  firstDetectedAt: string | null;
}

/** dono: dados, conceito: quality-table-scan */
export interface QualityHealthRequest {
  tables: string[];
}

/** dono: dados, conceito: quality-table-scan */
export interface QualityHealthResponse {
  items: QualityTableHealth[];
}

/** dono: dados, conceito: quality-incident */
export interface QualityIncident {
  tableId: string;
  table: string;
  catalog: string;
  schema: string;
  name: string;
  status: "unhealthy" | "healthy" | "error";
  firstDetectedAt: string | null;
  lastScannedAt: string | null;
  reasons: ("freshness" | "completeness" | "percent_null")[];
  rootCause: {
    kind: "job" | "table";
    id: string;
    name: string;
    detail: string;
  } | null;
  impact: "high" | "medium" | "low";
  downstreamTables: number;
  downstreamQueries: number;
  scanFrequency: number;
  assignedTo: string | null;
  assignedUntil: string | null;
  resolution: ("auto_resolved" | "not_an_issue") | null;
  resolvedAt: string | null;
  errorState: string | null;
  errorDetails: string | null;
}

/** dono: dados, conceito: quality-incident */
export interface QualityIncidentPage {
  items: QualityIncident[];
}

/** dono: dados, conceito: quality-table-scan */
export interface QualityCatalogHealth {
  catalog: string;
  owner: string | null;
  monitoredTables: number;
  criticalUnhealthy: number;
  healthyPercent: number | null;
}

/** dono: dados, conceito: quality-table-scan */
export interface QualityOverview {
  healthyPercent: number | null;
  healthyTables: number;
  unhealthyTables: number;
  errorTables: number;
  trainingTables: number;
  monitoredTables: number;
  monitoredSchemas: number;
  totalSchemas: number;
  totalTables: number;
  catalogs: QualityCatalogHealth[];
  schemas: string[];
}

/** dono: dados, conceito: quality-table-scan */
export interface QualityTableDetail {
  table: string;
  tableId: string;
  status: "healthy" | "unhealthy" | "training" | "error" | "excluded" | "not_enabled";
  scannedAt: string | null;
  checks: {
    kind: "freshness" | "completeness" | "percent_null";
    status: "healthy" | "unhealthy" | "training" | "error";
    summary: string;
    lastValue: number | null;
    expectedLow: number | null;
    expectedHigh: number | null;
    unit: "minutes" | "rows" | "percent";
    column: string | null;
    slice: {
      column: string;
      value: string;
    } | null;
    series: {
      at: string;
      observed: number | null;
      expectedLow: number | null;
      expectedHigh: number | null;
    }[];
  }[];
  rootCause: {
    kind: "job" | "table";
    id: string;
    name: string;
    detail: string;
  } | null;
  monitoredBySchema: boolean;
  profile: QualityProfileMonitor | null;
  canEnable: boolean;
}

/** dono: dados, conceito: quality-profile-monitor */
export interface QualityProfileMonitorRequest {
  profileType: "time_series" | "snapshot" | "inference";
  granularities: ("5 minutes" | "30 minutes" | "1 hour" | "1 day" | "1 week" | "2 weeks" | "3 weeks" | "4 weeks" | "1 month" | "1 year")[];
  timestampColumn: string | null;
  inference: {
    problemType: "classification" | "regression";
    predictionColumn: string;
    labelColumn: string | null;
    modelIdColumn: string;
  } | null;
  schedule: {
    mode: "manual" | "scheduled";
    cron: string | null;
    timezone: string;
  };
  failureEmails: string[];
  metricsSchema: string;
  assetsDirectory: string | null;
  baselineTable: string | null;
  slicingExpressions: string[];
  customMetrics: {
    name: string;
    type: "aggregate" | "derived" | "drift";
    inputColumns: string[];
    outputType: string;
    definition: string;
  }[];
}

/** dono: dados, conceito: quality-profile-monitor */
export interface QualityProfileMonitor {
  table: string;
  tableId: string;
  profileType: "time_series" | "snapshot" | "inference";
  granularities: ("5 minutes" | "30 minutes" | "1 hour" | "1 day" | "1 week" | "2 weeks" | "3 weeks" | "4 weeks" | "1 month" | "1 year")[];
  timestampColumn: string | null;
  inference: {
    problemType: "classification" | "regression";
    predictionColumn: string;
    labelColumn: string | null;
    modelIdColumn: string;
  } | null;
  schedule: {
    mode: "manual" | "scheduled";
    cron: string | null;
    timezone: string;
  };
  failureEmails: string[];
  metricsSchema: string;
  assetsDirectory: string | null;
  baselineTable: string | null;
  slicingExpressions: string[];
  customMetrics: {
    name: string;
    type: "aggregate" | "derived" | "drift";
    inputColumns: string[];
    outputType: string;
    definition: string;
  }[];
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  profileMetricsTable: string | null;
  driftMetricsTable: string | null;
  lastRefresh: {
    id: string;
    state: "pending" | "running" | "succeeded" | "failed";
    trigger: "manual" | "scheduled" | "create";
    startedAt: string;
    finishedAt: string | null;
    error: string | null;
  } | null;
  nextRefreshAt: string | null;
  cdfWarning: boolean;
}

/** dono: dados, conceito: quality-profile-refresh */
export interface QualityProfileRefresh {
  id: string;
  state: "pending" | "running" | "succeeded" | "failed";
  trigger: "manual" | "scheduled" | "create";
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

/** dono: dados, conceito: quality-profile-refresh */
export interface QualityProfileRefreshPage {
  items: QualityProfileRefresh[];
}

/** dono: dados, conceito: quality-profile-monitor */
export interface QualityProfileMetric {
  window: string | null;
  granularity: ("5 minutes" | "30 minutes" | "1 hour" | "1 day" | "1 week" | "2 weeks" | "3 weeks" | "4 weeks" | "1 month" | "1 year") | null;
  column: string | null;
  slice: string | null;
  metric: string;
  value: number | null;
  text: string | null;
}

/** dono: dados, conceito: quality-profile-monitor */
export interface QualityProfileMetrics {
  kind: "profile" | "drift";
  refresh: string | null;
  items: QualityProfileMetric[];
  publishedTable: string | null;
}

/** dono: dados, conceito: quality-table-scan */
export interface JobOutputTable {
  table: string;
  tableId: string | null;
  catalog: string;
  schema: string;
  name: string;
  monitored: boolean;
}

/** dono: dados, conceito: quality-table-scan */
export interface JobOutputTables {
  items: JobOutputTable[];
}

/** dono: dados, conceito: data-classification */
export interface DataClassificationConfigRequest {
  enabled: boolean;
  scope?: "all" | "selected";
  schemas?: string[];
  excludedSchemas?: string[];
}

/** dono: dados, conceito: data-classification */
export interface DataClassificationConfig {
  catalog: string;
  enabled: boolean;
  scope: "all" | "selected";
  schemas: string[];
  excludedSchemas: string[];
  revision: number;
  updatedBy: string | null;
  updatedAt: string | null;
  lastScanAt: string | null;
  fullScanRequested: boolean;
  scanInProgress: boolean;
  scanStartedAt: string | null;
  estimatedMinutes: number | null;
}

/** dono: dados, conceito: data-classification */
export interface DataClassificationCatalog {
  catalog: string;
  enabled: boolean;
  scope: "all" | "selected";
  canConfigure: boolean;
  schemas: string[];
  selectedSchemas: string[];
  excludedSchemas: string[];
}

/** dono: dados, conceito: data-classification */
export interface DataClassificationCatalogPage {
  items: DataClassificationCatalog[];
}

/** dono: dados, conceito: data-classification */
export interface DataClassificationBatchRequest {
  catalogs: {
    catalog: string;
    enabled: boolean;
  }[];
}

/** dono: dados, conceito: data-classification */
export interface DataClassificationResultRow {
  classKey: string;
  name: string;
  kind: "builtin" | "custom";
  region: string;
  frameworks: string[];
  detectedColumns: number;
  autoTagging: "active" | "inactive" | "partially_active";
  unmaskedUsers: number | null;
}

/** dono: dados, conceito: data-classification */
export interface DataClassificationResultPage {
  items: DataClassificationResultRow[];
  suspended: {
    id: string;
    name: string;
    reason: string;
  }[];
  lastScanAt: string | null;
  enabledCatalogs: number;
  tablesScanned: number;
  scanState: "not_started" | "in_progress" | "complete";
  tablesScannedByDay: {
    day: string;
    count: number;
  }[];
}

/** dono: dados, conceito: data-classification-detection */
export interface DataClassificationDetection {
  id: string;
  catalog: string;
  schema: string;
  table: string;
  column: string;
  confidence: number;
  firstDetectedAt: string;
  lastDetectedAt: string;
  excluded: boolean;
  reviewStatus: ("tagged" | "excluded") | null;
  tagApplied: boolean;
  samples: string[] | null;
}

/** dono: dados, conceito: data-classification */
export interface DataClassificationClassDetail {
  classKey: string;
  name: string;
  kind: "builtin" | "custom";
  frameworks: string[];
  autoTagging: "active" | "inactive" | "partially_active";
  columns: DataClassificationDetection[];
  detectionsByDay: {
    day: string;
    count: number;
  }[];
  userAccess: {
    subjectId: string;
    subjectKind: "human" | "service" | "group";
    unmasked: boolean;
    lastReadAt: string | null;
    reads: number;
  }[] | null;
  policies: {
    id: string;
    name: string;
    securable: string;
  }[];
}

/** dono: dados, conceito: data-classification-detection */
export interface DataClassificationReviewRequest {
  status: ("tagged" | "excluded") | null;
}

/** dono: dados, conceito: data-classification-auto-tagging */
export interface DataClassificationAutoTaggingRequest {
  catalog?: string | null;
  state: "default" | "active" | "inactive";
}

/** dono: dados, conceito: data-classification-auto-tagging */
export interface DataClassificationAutoTagging {
  classKey: string;
  catalog: string | null;
  state: "default" | "active" | "inactive";
  effective: "active" | "inactive";
  applied: number;
  failed: number;
}

/** dono: dados, conceito: data-classification-scan */
export interface DataClassificationScanRequest {
  catalog?: string;
}

/** dono: dados, conceito: data-classification-scan */
export interface DataClassificationScan {
  id: string;
  catalog: string;
  kind: "incremental" | "full";
  state: "queued" | "running" | "succeeded" | "failed";
  startedAt: string | null;
  finishedAt: string | null;
  tablesScanned: number;
  errors: number;
  errorMessages: string[];
}

/** dono: dados, conceito: data-classification-scan */
export interface DataClassificationScanPage {
  items: DataClassificationScan[];
}

/** dono: dados, conceito: data-classifier */
export interface DataClassifierRequest {
  tagKey: string;
  tagValue?: string;
  description?: string;
  columns?: {
    catalog: string;
    schema: string;
    table: string;
    column: string;
  }[];
  createTag?: boolean;
  runFullScan?: boolean;
}

/** dono: dados, conceito: data-classifier */
export interface DataClassifier {
  id: string;
  tagKey: string;
  tagValue: string | null;
  description: string | null;
  columns: {
    catalog: string;
    schema: string;
    table: string;
    column: string;
  }[];
  summary: string;
  previewColumns: {
    name: string;
    values: string[];
  }[];
  state: "active" | "suspended";
  suspendedReason: string | null;
  detectedColumns: number;
  revision: number;
  createdBy: string;
  createdByName: string;
  createdByEmail: string | null;
  createdAt: string;
  updatedBy: string;
  updatedByName: string;
  updatedByEmail: string | null;
  updatedAt: string;
}

/** dono: dados, conceito: data-classifier */
export interface DataClassifierPage {
  items: DataClassifier[];
}

/** dono: dados, conceito: data-classifier */
export interface DataClassifierPreview {
  pending: boolean;
  summary: string;
  previewColumns: {
    name: string;
    values: string[];
  }[];
  ruleValid: boolean;
}

/** dono: dados, conceito: data-classification-settings */
export interface DataClassificationSettings {
  computePoolId: string | null;
  computePoolName: string | null;
  revision: number;
  updatedBy: string | null;
  updatedAt: string | null;
  canManage: boolean;
}

/** dono: dados, conceito: data-classification-settings */
export interface DataClassificationSettingsRequest {
  computePoolId: string | null;
}

/** dono: dados, conceito: marking-category */
export interface MarkingCategoryRequest {
  name: string;
  description?: string | null;
}

/** dono: dados, conceito: marking */
export interface MarkingRequest {
  categoryId: string;
  name: string;
  description?: string | null;
}

/** dono: dados, conceito: marking-member */
export interface MarkingMemberRequest {
  principalKind: "human" | "service" | "group";
  principalId: string;
  role: "member" | "applier" | "remover" | "manager";
}

/** dono: dados, conceito: resource-marking-removal */
export interface MarkingRemoveRequest {
  reason: string;
}

/** dono: dados, conceito: marking */
export interface Marking {
  id: string;
  name: string;
  description: string | null;
  categoryId: string;
  categoryName: string;
  roles: ("member" | "applier" | "remover" | "manager")[];
  canManage: boolean;
  members: {
    principalKind: "human" | "service" | "group";
    principalId: string;
    role: "member" | "applier" | "remover" | "manager";
  }[] | null;
  resources: number;
}

/** dono: dados, conceito: marking-category */
export interface MarkingCategory {
  id: string;
  name: string;
  description: string | null;
  markings: Marking[];
}

/** dono: dados, conceito: marking-category */
export interface MarkingCategoryPage {
  items: MarkingCategory[];
  canCreate: boolean;
}

/** dono: dados, conceito: resource-marking */
export interface ResourceMarking {
  markingId: string;
  name: string;
  categoryName: string;
  origin: "direct" | "inherited" | "object-type";
  inheritedFrom: string | null;
  canRemove: boolean;
}

/** dono: dados, conceito: resource-marking */
export interface ResourceMarkingPage {
  items: ResourceMarking[];
}

/** dono: dados, conceito: resource-marking */
export interface MarkingApplied {
  affected: number;
}

/** dono: dados, conceito: marking */
export interface MarkingOk {
  ok: true;
}

/** dono: dados, conceito: checkpoint-rule */
export interface CheckpointRuleRequest {
  scopeKind: "marking" | "dataset" | "object-type";
  scopeId: string;
  action: "view" | "export";
  promptType: "text" | "reasons";
  reasons?: string[];
  validityMinutes: number;
}

/** dono: dados, conceito: checkpoint-rule */
export interface CheckpointRule {
  id: string;
  scopeKind: "marking" | "dataset" | "object-type";
  scopeId: string;
  scopeLabel: string;
  action: "view" | "export";
  promptType: "text" | "reasons";
  reasons: string[];
  validityMinutes: number;
  createdBy: string;
  createdAt: string;
}

/** dono: dados, conceito: checkpoint-rule */
export interface CheckpointRulePage {
  items: CheckpointRule[];
}

/** dono: dados, conceito: checkpoint-justification */
export interface CheckpointRequirement {
  required: boolean;
  satisfied: boolean;
  action: "view" | "export";
  ruleId: string | null;
  promptType: ("text" | "reasons") | null;
  reasons: string[];
  validityMinutes: number | null;
  validUntil: string | null;
}

/** dono: dados, conceito: checkpoint-justification */
export interface CheckpointTargetRequest {
  kind: "dataset" | "object-type";
  id: string;
  action: "view" | "export";
}

/** dono: dados, conceito: checkpoint-justification */
export interface JustificationRequest {
  kind: "dataset" | "object-type";
  id: string;
  action: "view" | "export";
  text?: string | null;
  reason?: string | null;
}

/** dono: dados, conceito: checkpoint-justification */
export interface Justification {
  id: string;
  subjectKind: string;
  subjectId: string;
  resourceKind: "dataset" | "object-type";
  resourceId: string;
  resourceLabel: string;
  action: "view" | "export";
  ruleId: string;
  reason: string;
  grantedAt: string;
  expiresAt: string;
  active: boolean;
}

/** dono: dados, conceito: checkpoint-justification */
export interface JustificationPage {
  items: Justification[];
  nextCursor: string | null;
}

/** dono: dados, conceito: checkpoint-rule */
export interface CheckpointOk {
  ok: true;
}

/** dono: fundacao, conceito: object-metadata */
export interface CertificationRequest {
  certification: ("certified" | "deprecated") | null;
}

/** dono: fundacao, conceito: object-metadata */
export interface ObjectCertification {
  kind: "catalog" | "schema" | "dataset" | "notebook" | "dashboard" | "function";
  id: string;
  certification: ("certified" | "deprecated") | null;
  revision: number;
}

/** dono: dados, conceito: lineage */
export interface LineageGraphNode {
  id: string;
  kind: "source" | "dataset" | "type" | "action" | "function" | "app" | "automation" | "query" | "run" | "notebook" | "job" | "pipeline" | "dashboard" | "analysis" | "external";
  resourceId: string;
  workspaceId: string;
  name: string;
  version?: string;
  state?: string;
  lastActivityAt?: string;
  catalog?: string;
  schema?: string;
  table?: string;
  columns?: string[];
  quality?: "passed" | "quarantined" | "unknown";
  classification?: "public" | "internal" | "restricted";
  properties?: number;
  adapter?: string;
}

/** dono: dados, conceito: lineage */
export interface LineageGraphEdge {
  from: string;
  to: string;
  relation: "dependency" | "relation" | "activity";
  version?: string;
  name?: string;
  cardinality?: "one" | "many";
}

/** dono: dados, conceito: lineage */
export interface LineageGraph {
  nodes: LineageGraphNode[];
  edges: LineageGraphEdge[];
  truncated: boolean;
}

/** dono: dados, conceito: lineage */
export type LineageItem = {
  masked: true;
  direction?: "upstream" | "downstream";
} | {
  kind: "table" | "query" | "run" | "notebook" | "job" | "pipeline" | "dashboard";
  id: string;
  name: string;
  path?: string;
  direction: "upstream" | "downstream";
  lastActivityAt: string;
  resource?: ResourceRef;
  columns?: {
    input: string;
    output: string;
  }[];
};

/** dono: dados, conceito: lineage */
export interface LineagePage {
  items: LineageItem[];
  truncated?: boolean;
}

/** dono: fundacao, conceito: object-metadata */
export type AccessRequestDestination = {
  type: "email";
  value: string;
} | {
  type: "notification_destination";
  value: string;
} | {
  type: "redirect_url";
  value: string;
};

/** dono: fundacao, conceito: object-metadata */
export type AccessRequestDestinationsRequest = {
  destinations: AccessRequestDestination[];
  sendToOwners?: boolean;
} & unknown;

/** dono: fundacao, conceito: object-metadata */
export interface AccessRequestDestinations {
  destinations: AccessRequestDestination[];
  effective: AccessRequestDestination[];
  revision: number;
  source: "explicit" | "inherited" | "owner" | "default";
  inheritedFrom: {
    kind: "catalog" | "schema" | "metastore";
    id: string;
  } | null;
  sendToOwners?: boolean;
  canRequest: boolean;
}

/** dono: dados, conceito: data-policy */
export type DirectRowFilterRequest = {
  functionName?: string;
  functionVersion?: string;
  expression?: string;
  columns?: string[];
  using?: {
    param: string;
    alias: string;
  } | {
    param: string;
    constant: TypedValue;
  }[];
} & (unknown | unknown);

/** dono: dados, conceito: data-policy */
export type DirectColumnMaskRequest = {
  column: string;
  functionName?: string;
  functionVersion?: string;
  expression?: string;
  columns?: string[];
  using?: {
    param: string;
    alias: string;
  } | {
    param: string;
    constant: TypedValue;
  }[];
} & (unknown | unknown);

/** dono: dados, conceito: data-policy */
export interface DirectRowFilter {
  functionName?: string;
  expression?: string;
  columns: string[];
}

/** dono: dados, conceito: data-policy */
export interface DirectColumnMask {
  functionName?: string;
  expression?: string;
  using: {
    param: string;
    alias: string;
  } | {
    param: string;
    constant: TypedValue;
  }[];
}

/** dono: dados, conceito: data-policy */
export type DataPolicyRequest = {
  name: string;
  type: "row_filter" | "column_mask" | "grant" | "deny";
  securable: string;
  scopeLevel?: "metastore" | "catalog" | "schema" | "dataset";
  description?: string;
  comment?: string;
  toPrincipals?: {
    kind: "human" | "service" | "group";
    id: string;
  } | string[];
  exceptPrincipals?: {
    kind: "human" | "service" | "group";
    id: string;
  } | string[];
  tableCondition?: string;
  when?: string;
  matchColumns?: {
    alias: string;
    condition: string;
  }[];
  using?: {
    param: string;
    alias: string;
  } | {
    param: string;
    constant: TypedValue;
  }[];
  columns?: string[];
  functionName?: string;
  functionVersion?: string;
  expression?: string;
  direct?: boolean;
  forType?: "model" | "model_service" | "model_provider_service" | "agent_service" | "mcp_service" | "skill" | "table" | "volume" | "function" | "secret" | "schema" | "catalog";
  privileges?: ("EXECUTE" | "APPLY TAG" | "READ METADATA" | "MANAGE" | "MANAGE ACCESS CONTROL" | "READ VOLUME" | "WRITE VOLUME")[];
  forTables?: boolean;
} & unknown;

/** dono: dados, conceito: data-policy */
export type DataPolicy = {
  name: string;
  type: "row_filter" | "column_mask" | "grant" | "deny";
  securable: string;
  scopeLevel?: "metastore" | "catalog" | "schema" | "dataset";
  description?: string;
  comment?: string;
  toPrincipals?: {
    kind: "human" | "service" | "group";
    id: string;
  } | string[];
  exceptPrincipals?: {
    kind: "human" | "service" | "group";
    id: string;
  } | string[];
  tableCondition?: string;
  when?: string;
  matchColumns?: {
    alias: string;
    condition: string;
  }[];
  using?: {
    param: string;
    alias: string;
  } | {
    param: string;
    constant: TypedValue;
  }[];
  columns?: string[];
  functionName?: string;
  functionVersion?: string;
  expression?: string;
  direct?: boolean;
  forType?: "model" | "model_service" | "model_provider_service" | "agent_service" | "mcp_service" | "skill" | "table" | "volume" | "function" | "secret" | "schema" | "catalog";
  privileges?: ("EXECUTE" | "APPLY TAG" | "READ METADATA" | "MANAGE" | "MANAGE ACCESS CONTROL" | "READ VOLUME" | "WRITE VOLUME")[];
  forTables?: boolean;
  id: string;
  revision: number;
  inheritedFrom?: string | null;
  updatedAt?: string;
} & unknown;

/** dono: dados, conceito: data-policy */
export interface DataPolicyPage {
  items: DataPolicy[];
}

/** dono: dados, conceito: data-policy */
export interface PolicySqlPreview {
  sql: string;
}

/** dono: dados, conceito: governed-tag */
export interface GovernedTagRequest {
  key: string;
  description?: string;
  allowedValues?: string[] | null;
  propagation?: boolean;
  assignTo?: {
    kind: "human" | "service" | "group";
    id: string;
  }[];
}

/** dono: dados, conceito: governed-tag */
export interface GovernedTag {
  id: string;
  key: string;
  description: string | null;
  allowedValues: string[] | null;
  ownerSubjectId?: string | null;
  revision: number;
  system: boolean;
  propagation: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/** dono: dados, conceito: governed-tag */
export interface GovernedTagPage {
  items: GovernedTag[];
}

/** dono: dados, conceito: governed-tag */
export interface TaggedAsset {
  kind: "catalog" | "schema" | "dataset" | "column" | "volume" | "function" | "model" | "view";
  id: string;
  name: string;
  location: string;
  value: string | null;
}

/** dono: dados, conceito: governed-tag */
export interface GovernedTagDetail {
  id: string;
  key: string;
  description: string | null;
  allowedValues: string[] | null;
  ownerSubjectId?: string | null;
  revision: number;
  system: boolean;
  propagation: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
  taggedAssets: {
    items: TaggedAsset[];
    nextCursor: string | null;
  };
}

/** dono: dados, conceito: group-nesting */
export interface GroupNesting {
  parent: string;
  child: string;
  createdBy: string;
  createdAt: string;
}

/** dono: dados, conceito: group-nesting */
export interface GroupNestingPage {
  items: GroupNesting[];
}

/** dono: dados, conceito: tag-automation */
export interface TagAutomationDescribeRequest {
  text: string;
  catalog?: string;
}

/** dono: dados, conceito: tag-automation */
export interface TagAutomationDraft {
  scope: {
    catalog: string;
    schemas: string[] | null;
    assetType: "table" | "volume";
  };
  conditions: {
    type: "name" | "createdAt" | "updatedAt" | "description" | "owner" | "tag" | "tagValue" | "columnTag" | "lastQueriedAt" | "readQueryCount" | "writeQueryCount";
    op: "eq" | "neq" | "contains" | "startsWith" | "before" | "after" | "gt" | "lt" | "exists" | "missing";
    key?: string;
    value?: string;
  }[];
  actions: {
    op: "add" | "remove";
    key: string;
    value?: string;
  }[];
}

/** dono: dados, conceito: catalog-function */
export interface FunctionRequest {
  comment?: string;
  parameters: {
    name: string;
    type: "string" | "integer" | "decimal" | "double" | "boolean" | "date" | "timestamp";
    sqlType?: string;
  }[];
  returnType: "string" | "integer" | "decimal" | "double" | "boolean" | "date" | "timestamp";
  language: "sql" | "python";
  body: string;
  deterministic?: boolean;
  runtime?: string;
  parameterStyle?: "row" | "pandas";
  handler?: string;
  returnSqlType?: string;
  environment?: {
    dependencies: string[];
    environmentVersion?: string;
  };
}

/** dono: dados, conceito: catalog-function */
export interface Function {
  name: string;
  catalog: string;
  schema: string;
  comment?: string;
  parameters: {
    name: string;
    type: "string" | "integer" | "decimal" | "double" | "boolean" | "date" | "timestamp";
    sqlType?: string;
  }[];
  returnType: "string" | "integer" | "decimal" | "double" | "boolean" | "date" | "timestamp";
  language: "sql" | "python";
  body: string;
  deterministic?: boolean;
  runtime?: string;
  parameterStyle?: "row" | "pandas";
  handler?: string;
  returnSqlType?: string;
  environment?: {
    dependencies: string[];
    environmentVersion?: string;
  };
  owner: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: catalog-function */
export interface FunctionPage {
  items: Function[];
}

/** dono: dados, conceito: tag-automation */
export interface TagAutomationRequest {
  name: string;
  scope: {
    catalog: string;
    schemas: string[] | null;
    assetType: "table" | "volume";
  };
  conditions: {
    type: "name" | "createdAt" | "updatedAt" | "description" | "owner" | "tag" | "tagValue" | "columnTag" | "lastQueriedAt" | "readQueryCount" | "writeQueryCount";
    op: "eq" | "neq" | "contains" | "startsWith" | "before" | "after" | "gt" | "lt" | "exists" | "missing";
    key?: string;
    value?: string;
  }[];
  actions: {
    op: "add" | "remove";
    key: string;
    value?: string;
  }[];
  schedule: {
    cron: string;
    timezone?: string;
  };
  status?: "active" | "paused";
}

/** dono: dados, conceito: tag-automation */
export interface TagAutomation {
  id: string;
  name: string;
  scope: {
    catalog: string;
    schemas: string[] | null;
    assetType: "table" | "volume";
  };
  conditions: {
    type: "name" | "createdAt" | "updatedAt" | "description" | "owner" | "tag" | "tagValue" | "columnTag" | "lastQueriedAt" | "readQueryCount" | "writeQueryCount";
    op: "eq" | "neq" | "contains" | "startsWith" | "before" | "after" | "gt" | "lt" | "exists" | "missing";
    key?: string;
    value?: string;
  }[];
  actions: {
    op: "add" | "remove";
    key: string;
    value?: string;
  }[];
  schedule: {
    cron: string;
    timezone?: string;
  };
  status: "active" | "paused";
  ownerSubjectId: string;
  revision: number;
  lastRunAt: string | null;
  assetsTargeted: number | null;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: tag-automation */
export interface TagAutomationPage {
  items: TagAutomation[];
}

/** dono: dados, conceito: tag-automation-run */
export interface TagAutomationRun {
  id: string;
  automationId: string;
  startedAt: string;
  finishedAt: string;
  assetsTargeted: number;
  assetsChanged: number;
}

/** dono: dados, conceito: tag-automation */
export interface TagAutomationDryRun {
  assetsTargeted: number;
  assetsChanged: number;
  truncated: boolean;
  items: {
    kind: "dataset" | "volume";
    id: string;
    name: string;
    schema: string;
    add: {
      key: string;
      value?: string;
    }[];
    remove: {
      key: string;
      value?: string;
    }[];
  }[];
}

/** dono: dados, conceito: catalog-function */
export interface SqlCommandRequest {
  statement: string;
  catalog?: string;
  schema?: string;
}

/** dono: dados, conceito: catalog-function */
export interface SqlCommandResult {
  kind: string;
  columns: {
    name: string;
    type: "string";
  }[];
  rows: (string | null)[][];
  message: string | null;
}

/** dono: fundacao, conceito: object-metadata */
export interface ObjectTagsRequest {
  tags: {
    key: string;
    value?: string;
  }[];
}

/** dono: fundacao, conceito: object-metadata */
export interface ObjectTags {
  tags: {
    key: string;
    value?: string;
    governed: boolean;
    system: boolean;
    inheritedFrom?: {
      kind: string;
      id: string;
    };
  }[];
  revision: number;
}

/** dono: fundacao, conceito: object-metadata */
export interface ObjectTagKeys {
  items: {
    key: string;
    values: string[];
  }[];
}

/** dono: transformacao, conceito: pipeline */
export type DeclarativeSource = {
  name: string;
  language?: "sql" | "python";
  sql?: string;
  python?: string;
  dependsOn: string[];
  inputs: {
    alias: string;
    snapshot: SnapshotRef;
    followLatest?: boolean;
  }[];
  outputSchema: LogicalSchema;
} & unknown;

/** dono: transformacao, conceito: pipeline */
export interface DeclarativePipelineRequest {
  name: string;
  catalog: string;
  schema: string;
  mode: "triggered" | "continuous";
  dialect: "sqlite";
  runtime: ResourceRef;
  budget: Budget;
  sources: DeclarativeSource[];
  compute?: {
    kind: "serverless";
  } | {
    kind: "pool";
    poolId: string;
  };
}

/** dono: transformacao, conceito: pipeline */
export interface DeclarativePipeline {
  id: string;
  definition: DeclarativePipelineRequest;
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** dono: transformacao, conceito: pipeline */
export interface DeclarativeUpdateRequest {
  fullRefresh: boolean;
  refreshSelection?: string[];
  validateOnly?: boolean;
}

/** dono: transformacao, conceito: pipeline */
export interface DeclarativeUpdateNode {
  name: string;
  datasetId: string | null;
  runId: string | null;
  state: "pending" | "running" | "completed" | "skipped" | "failed" | "canceled";
  rowsWritten: number | null;
  durationMs: number | null;
  snapshot: SnapshotRef | null;
}

/** dono: transformacao, conceito: pipeline */
export interface DeclarativeUpdate {
  id: string;
  pipelineId: string;
  revision: number;
  fullRefresh: boolean;
  state: "running" | "stopping" | "completed" | "failed" | "canceled";
  nodes: DeclarativeUpdateNode[];
  createdAt: string;
  finishedAt: string | null;
  failureCode: string | null;
  failureMessage?: string | null;
  validateOnly?: boolean;
  refreshSelection?: string[];
  continuous?: boolean;
}

/** dono: transformacao, conceito: pipeline */
export interface DeclarativeEvent {
  sequence: number;
  updateId: string;
  node: string | null;
  state: string;
  strategy: "recompute_replace" | "unchanged_skip" | "lifecycle" | "not_selected" | "validate" | "new_data";
  timestamp: string;
}

/** dono: transformacao, conceito: pipeline */
export interface DeclarativeGraph {
  pipelineId: string;
  updateId: string | null;
  nodes: {
    name: string;
    dependsOn: string[];
    datasetId: string | null;
    state: string;
    rowsWritten: number | null;
    durationMs: number | null;
  }[];
}

/** dono: transformacao, conceito: pipeline */
export type DeclarativeCommand = Record<string, never>;

/** dono: transformacao, conceito: pipeline */
export interface DeclarativePipelinePage {
  items: DeclarativePipeline[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: pipeline */
export interface DeclarativeUpdatePage {
  items: DeclarativeUpdate[];
  nextCursor: string | null;
}

/** dono: transformacao, conceito: pipeline */
export interface DeclarativeEventPage {
  items: DeclarativeEvent[];
  nextCursor: string | null;
}

/** dono: dados, conceito: database-connection */
export type DatabaseConnectionRequest = {
  name: string;
  driver: "postgresql" | "mysql" | "sqlserver" | "oracle" | "redshift" | "synapse" | "snowflake" | "bigquery" | "teradata";
  host?: string;
  port?: number;
  database: string;
  username?: string;
  password: SecretRef | string;
  account?: string;
  warehouse?: string;
  role?: string;
  auth?: "password" | "key_pair" | "service_account_json";
} & unknown & unknown & unknown;

/** dono: dados, conceito: database-connection */
export interface DatabaseConnectionUpdateRequest {
  name: string;
  host: string;
  port: number;
  database: string;
  username: string;
  password?: string;
}

/** dono: dados, conceito: database-connection */
export interface DatabaseConnectionPasswordRequest {
  password: string;
}

/** dono: dados, conceito: database-connection */
export interface DatabaseConnection {
  ref: ResourceRef;
  name: string;
  driver: "postgresql" | "mysql" | "sqlserver" | "oracle" | "redshift" | "synapse" | "snowflake" | "bigquery" | "teradata";
  host: string;
  port: number;
  database: string;
  username?: string;
  password: SecretRef;
  ownerSubjectId: string;
  revision: number;
  createdAt: string;
  account?: string;
  warehouse?: string;
  role?: string;
  auth?: "password" | "key_pair" | "service_account_json";
}

/** dono: dados, conceito: database-connection */
export interface DatabaseConnectionPage {
  items: DatabaseConnection[];
  nextCursor: string | null;
}

/** dono: dados, conceito: database-connection */
export type DatabaseTestRequest = Record<string, never>;

/** dono: dados, conceito: database-connection */
export interface DatabaseSourceTable {
  schema: string;
  name: string;
  columns: LogicalColumn[];
  skippedColumns?: {
    name: string;
    reason: "type_unsupported" | "decimal_unsupported" | "name_unsupported";
  }[];
}

/** dono: dados, conceito: database-connection */
export interface DatabaseSchemaPage {
  items: string[];
  nextCursor: string | null;
}

/** dono: dados, conceito: database-connection */
export interface DatabaseTablePage {
  items: DatabaseSourceTable[];
  nextCursor: string | null;
}

/** dono: dados, conceito: database-ingestion */
export type DatabaseIngestionRequest = {
  sourceSchema: string;
  sourceTable: string;
  target: {
    catalog: string;
    schema: string;
    table: string;
  };
  mode: "full" | "incremental";
  watermarkColumn?: string;
} & unknown;

/** dono: dados, conceito: database-ingestion */
export interface DatabaseOperation {
  ref: ResourceRef;
  connection: ResourceRef;
  kind: "test" | "ingestion" | "federated-query";
  state: "queued" | "running" | "succeeded" | "failed";
  run: ResourceRef;
  revision: number;
  target: ResourceRef | null;
  snapshot: SnapshotRef | null;
  watermark: TypedValue | null;
  rows: number | null;
  failureCode: ("execution_failed" | "snapshot_unconfirmed" | "credential_missing" | "credential_rejected" | "account_not_found" | "egress_denied" | "provider_unreachable" | "driver_unavailable" | "database_not_found" | "tls_failed" | "tls_required" | "rows_limit") | null;
  createdAt: string;
}

/** dono: dados, conceito: database-connection */
export interface DatabaseDriver {
  driver: "teradata";
  state: "installed" | "not_installed" | "invalid";
  version: string | null;
  reason: ("not_configured" | "not_installed" | "unknown_version" | "files_modified") | null;
  accepted: {
    version: string;
    file: string;
    wheelSha256: string;
  }[];
}

/** dono: dados, conceito: database-connection */
export interface DatabaseDriverPage {
  items: DatabaseDriver[];
}

/** dono: dados, conceito: database-schedule */
export interface DatabaseScheduleRequest {
  connection: string;
  ingestion: DatabaseIngestionRequest;
  every: "15m" | "hourly" | "daily" | "weekly";
}

/** dono: dados, conceito: database-schedule */
export interface DatabaseSchedule {
  ref: ResourceRef;
  connection: ResourceRef;
  ingestion: DatabaseIngestionRequest;
  every: "15m" | "hourly" | "daily" | "weekly";
  state: "active" | "paused";
  nextRunAt: string;
  lastIngestion: ResourceRef | null;
  failures: number;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: database-schedule */
export interface DatabaseSchedulePage {
  items: DatabaseSchedule[];
  nextCursor: string | null;
}

/** dono: dados, conceito: odata-connection */
export interface ODataConnectionRequest {
  name: string;
  host: string;
  port: number;
  path: string;
  tls: boolean;
  username: string;
  password: SecretRef | string;
}

/** dono: dados, conceito: odata-connection */
export interface ODataConnectionPasswordRequest {
  password: string;
}

/** dono: dados, conceito: odata-connection */
export interface ODataConnection {
  ref: ResourceRef;
  name: string;
  host: string;
  port: number;
  path: string;
  tls: boolean;
  username: string;
  password: SecretRef;
  ownerSubjectId: string;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: odata-connection */
export interface ODataConnectionPage {
  items: ODataConnection[];
  nextCursor: string | null;
}

/** dono: dados, conceito: odata-connection */
export type ODataTestRequest = Record<string, never>;

/** dono: dados, conceito: odata-connection */
export interface ODataSourceTable {
  schema: string;
  name: string;
  columns: LogicalColumn[];
}

/** dono: dados, conceito: odata-connection */
export interface ODataSchemaPage {
  items: string[];
  nextCursor: string | null;
}

/** dono: dados, conceito: odata-connection */
export interface ODataTablePage {
  items: ODataSourceTable[];
  nextCursor: string | null;
}

/** dono: dados, conceito: odata-ingestion */
export type ODataIngestionRequest = {
  sourceSchema: string;
  sourceTable: string;
  target: {
    catalog: string;
    schema: string;
    table: string;
  };
  mode: "full" | "incremental";
  watermarkColumn?: string;
} & unknown;

/** dono: dados, conceito: odata-ingestion */
export interface ODataOperation {
  ref: ResourceRef;
  connection: ResourceRef;
  kind: "test" | "ingestion";
  state: "queued" | "running" | "succeeded" | "failed";
  run: ResourceRef;
  revision: number;
  target: ResourceRef | null;
  snapshot: SnapshotRef | null;
  watermark: TypedValue | null;
  rows: number | null;
  failureCode: ("execution_failed" | "snapshot_unconfirmed") | null;
  createdAt: string;
}

/** dono: dados, conceito: odata-schedule */
export interface ODataScheduleRequest {
  connection: string;
  ingestion: ODataIngestionRequest;
  every: "15m" | "hourly" | "daily" | "weekly";
}

/** dono: dados, conceito: odata-schedule */
export interface ODataSchedule {
  ref: ResourceRef;
  connection: ResourceRef;
  ingestion: ODataIngestionRequest;
  every: "15m" | "hourly" | "daily" | "weekly";
  state: "active" | "paused";
  nextRunAt: string;
  lastIngestion: ResourceRef | null;
  failures: number;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: odata-schedule */
export interface ODataSchedulePage {
  items: ODataSchedule[];
  nextCursor: string | null;
}

/** dono: dados, conceito: zerobus-batch */
export type ZerobusInsert = {
  [key: string]: string | number | boolean | null;
}[];

/** dono: dados, conceito: zerobus-batch */
export type ZerobusAccepted = Record<string, never>;

/** dono: dados, conceito: custom-connector */
export interface CustomConnectorParameter {
  name: string;
  type: "string" | "integer" | "boolean";
  required: boolean;
  secret: boolean;
  description?: string;
  defaultValue?: string;
}

/** dono: dados, conceito: custom-connector */
export interface CustomConnectorSpec {
  displayName: string | null;
  parameters: CustomConnectorParameter[];
  externalOptions: string[];
}

/** dono: dados, conceito: custom-connector */
export interface CustomConnectorLibraryRequest {
  volume: string;
  path: string;
}

/** dono: dados, conceito: custom-connector */
export interface CustomConnectorLibrary {
  volume: string;
  path: string;
  revision: number;
  sha256: string;
}

/** dono: dados, conceito: custom-connector */
export interface CustomConnectorRequest {
  sourceName: string;
  displayName?: string;
  connectionSpec: string;
  source: string;
  libraries?: CustomConnectorLibraryRequest[];
}

/** dono: dados, conceito: custom-connector */
export interface CustomConnector {
  ref: ResourceRef;
  sourceName: string;
  displayName: string;
  spec: CustomConnectorSpec;
  sourceDigest: string;
  libraries: CustomConnectorLibrary[];
  ownerSubjectId: string;
  createdAt: string;
}

/** dono: dados, conceito: custom-connector */
export interface CustomConnectorPage {
  items: CustomConnector[];
  nextCursor: string | null;
}

/** dono: dados, conceito: custom-connection */
export interface CustomConnectionRequest {
  connector: string;
  name: string;
  destination: {
    host: string;
    port: number;
    tls: boolean;
  } | null;
  options: {
    [key: string]: string;
  };
  secrets: {
    [key: string]: SecretRef | string;
  };
}

/** dono: dados, conceito: custom-connection */
export interface CustomConnection {
  ref: ResourceRef;
  connector: ResourceRef;
  name: string;
  destination: {
    host: string;
    port: number;
    tls: boolean;
  } | null;
  options: {
    [key: string]: string;
  };
  secretNames: string[];
  ownerSubjectId: string;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: custom-connection */
export interface CustomConnectionPage {
  items: CustomConnection[];
  nextCursor: string | null;
}

/** dono: dados, conceito: custom-ingestion */
export interface CustomSourceRequest {
  table: string;
  tableOptions: {
    [key: string]: string;
  };
}

/** dono: dados, conceito: custom-ingestion */
export interface CustomSourceDescription {
  name: string;
  columns: LogicalColumn[];
  ingestionType: "snapshot" | "append" | "cdc" | "cdc_with_deletes";
  primaryKeys: string[];
  cursorField: string | null;
}

/** dono: dados, conceito: custom-ingestion */
export interface CustomIngestionRequest {
  source: CustomSourceRequest;
  discovery: string;
  target: {
    catalog: string;
    schema: string;
    table: string;
  };
}

/** dono: dados, conceito: custom-ingestion */
export interface CustomOperation {
  ref: ResourceRef;
  connection: ResourceRef;
  kind: "list" | "describe" | "ingest";
  state: "queued" | "running" | "succeeded" | "failed";
  run: ResourceRef;
  tables: string[] | null;
  description: CustomSourceDescription | null;
  target: ResourceRef | null;
  snapshot: SnapshotRef | null;
  rows: number | null;
  failureCode: ("execution_failed" | "snapshot_unconfirmed" | "credential_rejected" | "egress_denied" | "provider_unreachable" | "object_unavailable" | "response_invalid" | "limit_exceeded" | "rate_limited" | "redirect_denied") | null;
  createdAt: string;
}

/** dono: dados, conceito: custom-schedule */
export interface CustomScheduleRequest {
  connection: string;
  name: string;
  ingestion: CustomIngestionRequest;
  every: "continuous" | "15m" | "hourly" | "daily" | "weekly";
}

/** dono: dados, conceito: custom-schedule */
export interface CustomSchedule {
  ref: ResourceRef;
  connection: ResourceRef;
  name: string;
  ingestion: CustomIngestionRequest;
  every: "continuous" | "15m" | "hourly" | "daily" | "weekly";
  state: "active" | "paused";
  nextRunAt: string;
  lastIngestion: ResourceRef | null;
  failures: number;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: custom-schedule */
export interface CustomSchedulePage {
  items: CustomSchedule[];
  nextCursor: string | null;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  pattern: string | null;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorAuth {
  kind: "none" | "basic" | "api_key" | "bearer" | "client_credentials" | "oauth_u2m" | "service_account_json" | "key_pair";
  fields: ManagedConnectorField[];
  apiKeyIn?: ("header" | "query") | null;
  apiKeyName?: string | null;
  apiKeyPrefix?: string | null;
  tokenPath?: string | null;
  oauth?: ManagedConnectorOAuth | null;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorOAuth {
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string | null;
  scopes: string[];
  scopeSeparator: "space" | "comma";
  authorizeParams: ManagedConnectorHeader[];
  tokenBody: "form" | "json";
  revoke: "none" | "form" | "json" | "basic_delete";
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorEgress {
  kind: "none" | "destination" | "domains";
  domains: string[];
  port?: number;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorHeader {
  name: string;
  value: string;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorPagination {
  kind: "none" | "cursor" | "page" | "offset" | "link" | "next_token";
  param: string | null;
  limitParam: string | null;
  nextPath?: string | null;
  pageSize?: number | null;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorColumn {
  name: string;
  type: "string" | "integer" | "boolean" | "date" | "timestamp";
  nullable: boolean;
  path: string | null;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorObject {
  name: string;
  path: string | null;
  method: "GET" | "POST";
  pagination: ManagedConnectorPagination;
  cursorField: string | null;
  ingestionType: "snapshot" | "append" | "cdc" | "cdc_with_deletes";
  primaryKeys: string[];
  itemsPath?: string | null;
  cursorParam?: string | null;
  cursorStart?: string | null;
  query?: ManagedConnectorHeader[];
  columns?: ManagedConnectorColumn[];
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorSpec {
  specVersion: number;
  id: string;
  version: string;
  connector: string;
  title: string;
  vendor: string;
  group: "databricks" | "community" | "partner";
  mode: "ingestion" | "federation" | "partner" | "usage";
  runtime: "custom" | "database-python" | "rest" | "oauth-rest" | "sharing";
  preset: string | null;
  auth: ManagedConnectorAuth;
  egress: ManagedConnectorEgress;
  outputDomains: ("health" | "tabular" | "streaming" | "files" | "logs" | "usage")[];
  objects: ManagedConnectorObject[];
  schedule: ("continuous" | "15m" | "hourly" | "daily" | "weekly")[];
  docs: string | null;
  baseUrl?: string | null;
  headers?: ManagedConnectorHeader[];
  unavailable?: string | null;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorEntry {
  spec: ManagedConnectorSpec;
  enabled: boolean;
  reason: ("module_disabled" | "runtime_unavailable") | null;
}

/** dono: dados, conceito: custom-connector */
export interface ManagedConnectorRegistry {
  enabled: boolean;
  items: ManagedConnectorEntry[];
}

/** dono: dados, conceito: managed-oauth-connection */
export interface ManagedOAuthAppRequest {
  clientId: string;
  clientSecret: string;
}

/** dono: dados, conceito: managed-oauth-connection */
export interface ManagedOAuthStatus {
  connection: ResourceRef;
  spec: string;
  state: "unconfigured" | "configured" | "connected" | "expired" | "revoked";
  clientId: string | null;
  redirectUri: string | null;
  scopes: string[];
  grantedScopes: string[];
  account: string | null;
  consentedBy: string | null;
  connectedAt: string | null;
  accessExpiresAt: string | null;
  missing: ("installation_origin" | "client_id" | "client_secret" | "consent")[];
  updatedAt: string | null;
  revocation: "none" | "revoked" | "failed" | "unsupported";
  lastError: ("remote_revoke_failed" | "refresh_refused" | "refresh_empty" | "no_refresh" | "app_changed") | null;
}

/** dono: dados, conceito: managed-oauth-connection */
export interface ManagedOAuthStart {
  authorizationUrl: string;
}

/** dono: dados, conceito: managed-oauth-connection */
export interface ManagedOAuthResult {
  connection: ResourceRef;
  connected: boolean;
}

/** dono: dados, conceito: foreign-catalog */
export interface ForeignCatalogRequest {
  name: string;
  connection: string;
}

/** dono: dados, conceito: foreign-catalog */
export interface ForeignCatalog {
  ref: ResourceRef;
  name: string;
  connection: ResourceRef;
  driver: "postgresql" | "mysql" | "sqlserver" | "oracle" | "redshift" | "synapse" | "snowflake" | "bigquery" | "teradata";
  database: string;
  ownerSubjectId: string;
  schemas: number;
  tables: number;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: foreign-catalog */
export interface ForeignCatalogPage {
  items: ForeignCatalog[];
  nextCursor: string | null;
}

/** dono: dados, conceito: foreign-table */
export interface ForeignTable {
  catalog: string;
  schema: string;
  name: string;
  dataset: ResourceRef;
  sourceSchema: string;
  sourceTable: string;
  columns: LogicalColumn[];
  ownerSubjectId: string;
  createdAt: string;
}

/** dono: dados, conceito: foreign-table */
export interface ForeignTablePage {
  items: ForeignTable[];
  nextCursor: string | null;
}

/** dono: dados, conceito: partner-connection */
export interface PartnerConnectPartner {
  id: string;
  name: string;
  vendor: string;
  category: "Data ingestion" | "Data preparation and transformation";
  ingestion: boolean;
  description: string;
  privileges: ("USE CATALOG" | "USE SCHEMA" | "SELECT" | "CREATE TABLE")[];
  site: string;
  docs: string;
  connected: boolean;
  connection: string | null;
}

/** dono: dados, conceito: partner-connection */
export interface PartnerConnectCatalog {
  enabled: boolean;
  items: PartnerConnectPartner[];
}

/** dono: dados, conceito: partner-connection */
export interface PartnerConnectionRequest {
  partner: string;
  catalog: string;
  schema: string;
  computePool: string | null;
  tokenLifetimeDays: number;
}

/** dono: dados, conceito: partner-connection */
export interface PartnerConnectionEndpoint {
  serverHostname: string;
  port: number;
  httpPath: string;
  jdbcUrl: string;
  zerobusPath: string;
}

/** dono: dados, conceito: partner-connection */
export interface PartnerConnection {
  id: string;
  partner: string;
  partnerName: string;
  servicePrincipal: {
    id: string;
    name: string;
  };
  tokenId: string;
  tokenExpiresAt: string;
  catalog: string;
  schema: string;
  computePool: string | null;
  computePoolCreated: boolean;
  privileges: ("USE CATALOG" | "USE SCHEMA" | "SELECT" | "CREATE TABLE")[];
  state: "connected" | "disconnected";
  endpoint: PartnerConnectionEndpoint | null;
  connectUrl: string;
  createdBy: string;
  createdAt: string;
  disconnectedAt: string | null;
  revision: number;
  etag: string;
}

/** dono: dados, conceito: partner-connection */
export type PartnerConnectionCreated = {
  connection: PartnerConnection;
  secret: string;
  replayed: false;
} | {
  connection: PartnerConnection;
  replayed: true;
};

/** dono: dados, conceito: partner-connection */
export interface PartnerConnectionPage {
  items: PartnerConnection[];
  nextCursor: string | null;
}

/** dono: tess, conceito: model-invocation */
export interface SystemTableColumn {
  name: string;
  type: "string" | "long" | "decimal" | "timestamp" | "boolean";
  comment: string;
}

/** dono: tess, conceito: model-invocation */
export interface SystemTable {
  catalog: string;
  schema: string;
  name: string;
  comment: string;
  columns: SystemTableColumn[];
  readable: boolean;
}

/** dono: tess, conceito: model-invocation */
export interface SystemTableList {
  items: SystemTable[];
}

/** dono: tess, conceito: model-invocation */
export interface AiGatewayUsageRow {
  workspaceId: string;
  endpointName: string;
  provider: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  requests: number;
  eventTime: string;
  status: "accepted" | "running" | "succeeded" | "failed" | "canceled";
  requesterId: string;
  costUsd: string | null;
}

/** dono: tess, conceito: model-invocation */
export interface AiGatewayUsagePage {
  items: AiGatewayUsageRow[];
  truncated: boolean;
}

/** dono: dados, conceito: ai-usage-connection */
export interface AiUsageConnectionRequest {
  provider: "anthropic" | "openai";
  name: string;
  adminApiKey: string;
}

/** dono: dados, conceito: ai-usage-connection */
export interface AiUsageConnection {
  id: string;
  provider: "anthropic" | "openai";
  name: string;
  secretNames: string[];
  createdAt: string;
}

/** dono: dados, conceito: ai-usage-connection */
export interface AiUsageConnectionPage {
  items: AiUsageConnection[];
}

/** dono: dados, conceito: ai-usage-connection */
export interface AiUsageConnectionTest {
  connectionId: string;
  state: "failed";
  code: "credential_missing" | "credential_unverified" | "credential_rejected";
  availableSource: string;
}

/** dono: fundacao, conceito: compute */
export interface ComputePoolCreateRequest {
  engineId: string;
  name: string;
  profile: {
    memoryBytes: number;
    cpuMillis: number;
    timeoutSeconds: number;
  };
  maxConcurrentRuns: number;
  maxQueuedRuns: number;
  autoStopMinutes: number;
  minProcesses?: number;
  tags?: {
    key: string;
    value: string;
  }[];
  channel?: "CHANNEL_NAME_CURRENT" | "CHANNEL_NAME_PREVIEW";
}

/** dono: fundacao, conceito: compute */
export interface ComputePoolUpdateRequest {
  name?: string;
  profile?: {
    memoryBytes: number;
    cpuMillis: number;
    timeoutSeconds: number;
  };
  maxConcurrentRuns?: number;
  maxQueuedRuns?: number;
  autoStopMinutes?: number;
  minProcesses?: number;
  tags?: {
    key: string;
    value: string;
  }[];
  channel?: "CHANNEL_NAME_CURRENT" | "CHANNEL_NAME_PREVIEW";
}

/** dono: fundacao, conceito: compute */
export interface ComputePoolOwnerRequest {
  owner: {
    kind: "human" | "service";
    id: string;
  };
}

/** dono: fundacao, conceito: compute */
export interface ComputeSize {
  name: "2X-Small" | "X-Small" | "Small" | "Medium" | "Large" | "X-Large" | "2X-Large" | "3X-Large" | "4X-Large" | "5X-Large";
  memoryBytes: number;
  available: boolean;
  limit: ("engine" | "installation") | null;
}

/** dono: fundacao, conceito: compute */
export interface ComputeSizePage {
  engineId: string;
  minMemoryBytes: number;
  maxMemoryBytes: number;
  items: ComputeSize[];
}

/** dono: fundacao, conceito: ai-search-endpoint */
export interface AiSearchEndpoint {
  ref: ResourceRef;
  name: string;
  endpointType: "STANDARD" | "STORAGE_OPTIMIZED";
  ownerSubjectId: string;
  indexes: SemanticIndex[];
  state: "empty" | "online" | "unavailable";
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: fundacao, conceito: ai-search-endpoint */
export interface AiSearchEndpointPage {
  items: AiSearchEndpoint[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: ai-search-endpoint */
export interface AiSearchEndpointCreateRequest {
  name: string;
  endpointType: "STANDARD" | "STORAGE_OPTIMIZED";
  targetQps?: number;
}

/** dono: fundacao, conceito: ai-search-endpoint */
export interface AiSearchEndpointUpdateRequest {
  name?: string;
  indexIds?: string[];
}

/** dono: fundacao, conceito: ai-search-endpoint */
export interface AiSearchEndpointQueryRequest {
  indexId: string;
  query: string;
  limit?: number;
}

/** dono: fundacao, conceito: identity */
export interface WorkspaceUser {
  id: string;
  email: string | null;
  displayName: string;
  active: boolean;
  workspaceAdmin: boolean;
  groups: string[];
  revision: number;
  etag: string;
  mfaEnabled?: boolean | null;
}

/** dono: fundacao, conceito: identity */
export interface WorkspaceUserChange {
  active?: boolean;
  workspaceAdmin?: boolean;
}

/** dono: fundacao, conceito: identity */
export interface WorkspaceUserPage {
  items: WorkspaceUser[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: workspace-group */
export interface WorkspaceGroup {
  id: string;
  name: string;
  reserved: boolean;
  createdBy: string;
  memberCount: number;
  revision: number;
  etag: string;
  deleted: boolean;
}

/** dono: fundacao, conceito: workspace-group */
export interface WorkspaceGroupCreate {
  name: string;
}

/** dono: fundacao, conceito: workspace-group */
export interface WorkspaceGroupPage {
  items: WorkspaceGroup[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: workspace-group */
export interface WorkspaceGroupDetail {
  group: WorkspaceGroup;
  members: WorkspaceUser[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: workspace-invitation */
export interface WorkspaceInvitationCreate {
  email: string;
  expiresInHours?: number;
  workspaceAdmin?: boolean;
}

/** dono: fundacao, conceito: workspace-invitation */
export interface WorkspaceInvitation {
  id: string;
  email: string;
  expiresAt: string;
  workspaceAdmin: boolean;
  createdBy: string;
  revision: number;
  etag: string;
  registrationUrl: string;
}

/** dono: fundacao, conceito: workspace-invitation */
export interface WorkspaceInvitationSummary {
  id: string;
  email: string;
  expiresAt: string;
  workspaceAdmin: boolean;
  createdBy: string;
  revision: number;
  etag: string;
}

/** dono: fundacao, conceito: workspace-invitation */
export interface WorkspaceInvitationPage {
  items: WorkspaceInvitationSummary[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: workspace-support-access */
export interface WorkspaceSupportAccessEnable {
  email: string;
  durationDays: number;
  workspaceAdmin?: boolean;
}

/** dono: fundacao, conceito: workspace-support-access */
export interface WorkspaceSupportAccess {
  enabled: boolean;
  email: string | null;
  workspaceAdmin: boolean;
  registered: boolean;
  grantedBy: string | null;
  grantedAt: string | null;
  expiresAt: string | null;
}

/** dono: fundacao, conceito: workspace-support-access */
export interface WorkspaceSupportAccessGrant {
  enabled: boolean;
  email: string | null;
  workspaceAdmin: boolean;
  registered: boolean;
  grantedBy: string | null;
  grantedAt: string | null;
  expiresAt: string | null;
  registrationUrl: string | null;
}

/** dono: aplicacoes, conceito: application */
export interface AnalysisObjectsQuery {
  type: ResourceRef;
  filters: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    value: TypedValue;
  }[];
  select: string[];
  orderBy: {
    property: string;
    direction: "asc" | "desc";
  }[];
  cursor: null;
  limit: number;
}

/** dono: aplicacoes, conceito: application */
export interface AnalysisAggregateQuery {
  type: ResourceRef;
  filters: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    value: TypedValue;
  }[];
  measures: {
    op: "count";
    property?: string;
  } | {
    op: "sum" | "avg" | "min" | "max";
    property: string;
  }[];
  groupBy?: string[];
  timeSeries?: {
    property: string;
    interval: "day" | "week" | "month" | "year";
  };
  limit?: number;
}

/** dono: aplicacoes, conceito: application */
export interface AnalysisGraphQuery {
  startObjectId: string;
  maxHops: number;
  maxNodes: number;
  relationTypes?: string[];
}

/** dono: aplicacoes, conceito: application */
export interface AnalysisPathQuery {
  fromObjectId: string;
  toObjectId: string;
  maxHops: number;
  maxNodes: number;
  relationTypes?: string[];
}

/** dono: aplicacoes, conceito: application */
export interface AnalysisGeoQuery {
  type: ResourceRef;
  filters: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    value: TypedValue;
  }[];
  latitudeProperty?: string;
  longitudeProperty?: string;
  geometryProperty?: string;
  bounds: {
    west: number;
    south: number;
    east: number;
    north: number;
  };
  grid?: {
    columns: number;
    rows: number;
  };
  limit?: number;
  cursor?: string | null;
  select?: string[];
  q?: string;
}

/** dono: aplicacoes, conceito: application */
export type AnalysisCard = {
  id: string;
  title: string;
  kind: "objects";
  query: AnalysisObjectsQuery;
} | {
  id: string;
  title: string;
  kind: "aggregate";
  query: AnalysisAggregateQuery;
} | {
  id: string;
  title: string;
  kind: "graph";
  query: AnalysisGraphQuery;
} | {
  id: string;
  title: string;
  kind: "path";
  query: AnalysisPathQuery;
} | {
  id: string;
  title: string;
  kind: "geo";
  query: AnalysisGeoQuery;
};

/** dono: aplicacoes, conceito: application */
export type WorkshopVariable = {
  name: string;
  kind: "selection";
  objectType: ResourceRef;
} | {
  name: string;
  kind: "filter";
  valueType: "string" | "integer" | "decimal" | "double" | "boolean" | "timestamp" | "date";
};

/** dono: aplicacoes, conceito: application */
export interface WorkshopSection {
  id: string;
  title: string;
  widgets: string[];
}

/** dono: aplicacoes, conceito: application */
export interface WorkshopPage {
  id: string;
  title: string;
  sections: WorkshopSection[];
}

/** dono: aplicacoes, conceito: application */
export type WorkshopWidget = {
  id: string;
  title: string;
  kind: "object_table";
  query: AnalysisObjectsQuery;
  filterBindings?: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    variable: string;
  }[];
  selectionVariable?: string;
} | {
  id: string;
  title: string;
  kind: "property";
  query: {
    type: ResourceRef;
  };
  property: string;
  selectionVariable: string;
} | {
  id: string;
  title: string;
  kind: "filter";
  query: {
    type: ResourceRef;
    filters: {
      property: string;
      operator: "eq" | "lt" | "gt" | "contains";
      value: TypedValue;
    }[];
  };
  property: string;
  variable: string;
  filterBindings?: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    variable: string;
  }[];
} | {
  id: string;
  title: string;
  kind: "chart";
  query: {
    type: ResourceRef;
    filters: {
      property: string;
      operator: "eq" | "lt" | "gt" | "contains";
      value: TypedValue;
    }[];
  };
  property: string;
  chartType: "bar" | "pie";
  filterBindings?: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    variable: string;
  }[];
} | {
  id: string;
  title: string;
  kind: "action_button";
  query: {
    type: ResourceRef;
  };
  definition: ResourceRef;
  selectionVariable: string;
  input: ParameterValues;
  inputBindings: {
    parameter: string;
    variable: string;
  }[];
} | {
  id: string;
  title: string;
  kind: "metric";
  query: {
    type: ResourceRef;
    filters: {
      property: string;
      operator: "eq" | "lt" | "gt" | "contains";
      value: TypedValue;
    }[];
  };
  op: "count" | "sum" | "avg" | "min" | "max";
  property?: string;
  filterBindings?: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    variable: string;
  }[];
  selectionBindings?: {
    property: string;
    variable: string;
    sourceProperty: string;
  }[];
} | {
  id: string;
  title: string;
  kind: "timeline";
  query: {
    type: ResourceRef;
    filters: {
      property: string;
      operator: "eq" | "lt" | "gt" | "contains";
      value: TypedValue;
    }[];
  };
  property: string;
  labelProperty: string;
  direction: "asc" | "desc";
  filterBindings?: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    variable: string;
  }[];
  selectionBindings?: {
    property: string;
    variable: string;
    sourceProperty: string;
  }[];
  selectionVariable?: string;
} | {
  id: string;
  title: string;
  kind: "map";
  query: {
    type: ResourceRef;
    filters: {
      property: string;
      operator: "eq" | "lt" | "gt" | "contains";
      value: TypedValue;
    }[];
  };
  latitudeProperty: string;
  longitudeProperty: string;
  labelProperty?: string;
  filterBindings?: {
    property: string;
    operator: "eq" | "lt" | "gt" | "contains";
    variable: string;
  }[];
  selectionBindings?: {
    property: string;
    variable: string;
    sourceProperty: string;
  }[];
  selectionVariable?: string;
} | {
  id: string;
  title: string;
  kind: "form";
  query: {
    type: ResourceRef;
  };
  definition: ResourceRef;
  fields?: string[];
  selectionVariable?: string;
  inputBindings?: {
    parameter: string;
    variable: string;
  }[];
} | {
  id: string;
  title: string;
  kind: "agent_chat";
  agentId: string;
} | {
  id: string;
  title: string;
  kind: "function";
  functionId: string;
  version: string;
  input?: {
    [key: string]: FunctionArgument;
  };
  inputBindings?: {
    parameter: string;
    variable: string;
  }[];
} | {
  id: string;
  title: string;
  kind: "quiver_dashboard";
  analysis: ResourceRef;
};

/** dono: aplicacoes, conceito: application */
export interface WorkshopProposalRequest {
  version: string;
  state: ParameterValues;
}

/** dono: aplicacoes, conceito: application */
export type WorkshopWidgetPage = {
  kind: "object_table";
  widgetId: string;
  items: ObjectRecord[];
  nextCursor: string | null;
  count: number;
  policyVersion: string;
} | {
  kind: "property";
  widgetId: string;
  object: ObjectRef | null;
  value: TypedValue | null;
} | {
  kind: "filter" | "chart";
  widgetId: string;
  values: {
    value: TypedValue;
    count: number;
  }[];
  partial: boolean;
} | {
  kind: "action_button";
  widgetId: string;
  definition: ResourceRef;
  proposalOnly: true;
} | {
  kind: "metric";
  widgetId: string;
  op: "count" | "sum" | "avg" | "min" | "max";
  property: string | null;
  value: string | null;
  exact: true;
} | {
  kind: "timeline";
  widgetId: string;
  items: ObjectRecord[];
  count: number;
  policyVersion: string;
} | {
  kind: "map";
  widgetId: string;
  features: {
    objectId: string;
    longitude: number;
    latitude: number;
    properties?: {
      [key: string]: TypedValue;
    };
  }[];
  matchedCount: number;
  partial: boolean;
} | {
  kind: "form";
  widgetId: string;
  definition: ResourceRef;
  proposalOnly: true;
} | {
  kind: "agent_chat";
  widgetId: string;
  agentId: string;
} | {
  kind: "function";
  widgetId: string;
  functionId: string;
  version: string;
  parameters: FunctionParameter[];
  output: FunctionOutput;
  deprecated: boolean;
  missing: string[];
  execution: OntologyFunctionExecution | null;
} | {
  kind: "quiver_dashboard";
  widgetId: string;
  analysis: ResourceRef;
  title: string;
  cards: AnalysisCard[];
};

/** dono: aplicacoes, conceito: application */
export interface WorkshopFunctionRunRequest {
  version: string;
  state: ParameterValues;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectAggregateResult {
  groups: {
    keys: (string | null)[];
    timeBucket: string | null;
    values: (string | null)[];
  }[];
  exact: true;
  policyVersion: string;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectGraphResult {
  nodes: {
    objectId: string;
    typeId: string;
    revision: number;
  }[];
  edges: {
    id: string;
    relationType: string;
    sourceObjectId: string;
    targetObjectId: string;
  }[];
  maxHops: number;
  exact: true;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectPathResult {
  found: boolean;
  nodes: {
    objectId: string;
    typeId: string;
    revision: number;
  }[];
  edges: {
    id: string;
    relationType: string;
    sourceObjectId: string;
    targetObjectId: string;
  }[];
  exact: true;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectGeoResult {
  features: {
    objectId: string;
    longitude: number;
    latitude: number;
    properties?: {
      [key: string]: TypedValue;
    };
  }[];
  cells: {
    column: number;
    row: number;
    count: number;
  }[];
  matchedCount: number;
  exact: true;
  policyVersion: string;
  nextCursor?: string | null;
}

/** dono: ontologia, conceito: ontology-object */
export type ObjectGraphRequest = GraphQuery | AnalysisGraphQuery;

/** dono: ontologia, conceito: ontology-object */
export type ObjectGeoRequest = GeoQuery | AnalysisGeoQuery;

/** dono: ontologia, conceito: ontology-object */
export type ObjectGraphResponse = GraphPage | ObjectGraphResult;

/** dono: ontologia, conceito: ontology-object */
export type ObjectGeoResponse = ObjectPage | ObjectGeoResult;

/** dono: aplicacoes, conceito: application */
export interface AnalysisDraftRequest {
  title: string;
  cards: AnalysisCard[];
}

/** dono: aplicacoes, conceito: api-credential */
export interface AccessTokenScope {
  family: "fundacao" | "dados" | "transformacao" | "ontologia" | "acoes" | "aplicacoes" | "tess" | "operacao";
  access: "read" | "write";
}

/** dono: aplicacoes, conceito: api-credential */
export interface AccessTokenCreate {
  name: string;
  expiresAt: string;
  scopes: AccessTokenScope[];
  autoscope?: boolean;
}

/** dono: aplicacoes, conceito: api-credential */
export interface AccessTokenAutoscope {
  observationEndsAt: string;
  appliedAt: string | null;
}

/** dono: aplicacoes, conceito: api-credential */
export interface AccessTokenMetadata {
  id: string;
  name: string;
  subjectId: string;
  subjectKind: "human" | "service";
  createdAt: string;
  expiresAt: string;
  scopes: AccessTokenScope[];
  autoscope: AccessTokenAutoscope | null;
  revoked: boolean;
  revision: number;
  etag: string;
  lastUsedAt?: string | null;
}

/** dono: aplicacoes, conceito: api-credential */
export type AccessTokenCreated = {
  token: AccessTokenMetadata;
  secret: string;
  replayed: false;
} | {
  token: AccessTokenMetadata;
  replayed: true;
};

/** dono: aplicacoes, conceito: api-credential */
export interface AccessTokenPage {
  items: AccessTokenMetadata[];
  nextCursor: string | null;
}

/** dono: fundacao, conceito: identity */
export interface ServicePrincipalCreate {
  name: string;
}

/** dono: fundacao, conceito: identity */
export interface ServicePrincipal {
  id: string;
  name: string;
  active: boolean;
  revision: number;
  etag: string;
}

/** dono: fundacao, conceito: identity */
export interface ServicePrincipalPage {
  items: ServicePrincipal[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-function-consumer */
export interface FunctionConsumer {
  kind: "action" | "workshop" | "logic" | "agent";
  id: string;
  name: string;
  version: string;
  notice: string | null;
}

/** dono: ontologia, conceito: ontology-function-version */
export interface FunctionConfiguration {
  timeoutSeconds: number;
  memoryMiB: number;
}

/** dono: ontologia, conceito: ontology-function */
export interface OntologyFunctionDraft {
  runtime: string;
  entrypoint: string;
  source: string;
  parameters: FunctionParameter[];
  output: FunctionOutput;
  configuration?: FunctionConfiguration;
}

/** dono: ontologia, conceito: ontology-function */
export interface OntologyFunctionDraftState {
  draft: OntologyFunctionDraft | null;
  revision: number;
}

/** dono: ontologia, conceito: ontology-function */
export interface OntologyFunctionLifecycleRequest {
  status: "deprecated" | "deleted";
}

/** dono: ontologia, conceito: ontology-function */
export interface OntologyFunctionInsights {
  days: 30;
  successfulRuns: number;
  failedRuns: number;
  running: number;
  p95DurationMillis: number | null;
  daily: {
    date: string;
    successfulRuns: number;
    failedRuns: number;
  }[];
  usedByCount: number;
  usedBy: FunctionConsumer[];
  limits: FunctionConfiguration;
}

/** dono: ontologia, conceito: ontology-function-version */
export type FunctionParameter = {
  name: string;
  type: "string" | "integer" | "double" | "decimal" | "boolean" | "date" | "timestamp" | "object" | "objectList";
  objectType?: string;
  links?: string[];
  description?: string;
} & unknown;

/** dono: ontologia, conceito: ontology-function-version */
export type FunctionOutput = {
  type: "string" | "integer" | "double" | "decimal" | "boolean" | "date" | "timestamp" | "list" | "object" | "objectList" | "ontologyEdits";
  itemType?: "string" | "integer" | "double" | "decimal" | "boolean" | "date" | "timestamp";
  objectType?: string;
} & unknown & unknown;

/** dono: ontologia, conceito: ontology-function-execution */
export interface FunctionResult {
  type: "string" | "integer" | "double" | "decimal" | "boolean" | "date" | "timestamp" | "list" | "object" | "objectList" | "ontologyEdits" | "null";
  value?: TypedValue;
  values?: TypedValue[];
  objects?: {
    typeId: string;
    objectId: string;
  }[];
  edits?: {
    op: "createObject" | "modifyObject" | "deleteObject" | "addLink" | "removeLink";
    typeId: string;
    objectId?: string;
    properties?: ParameterValues;
    relation?: string;
    targetObjectId?: string;
  }[];
}

/** dono: ontologia, conceito: ontology-function-execution */
export type FunctionArgument = TypedValue | {
  type: "object";
  objectId: string;
} | {
  type: "objectList";
  objectIds: string[];
};

/** dono: ontologia, conceito: ontology-function */
export interface OntologyFunctionCreate {
  apiName: string;
  displayName: string;
  description?: string;
  language: "typescript" | "python";
}

/** dono: ontologia, conceito: ontology-function */
export interface OntologyFunction {
  id: string;
  apiName: string;
  displayName: string;
  description: string | null;
  language: "typescript" | "python";
  ownerSubjectId: string;
  latestVersion: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  status?: "active" | "deprecated" | "deleted";
}

/** dono: ontologia, conceito: ontology-function */
export interface OntologyFunctionPage {
  items: OntologyFunction[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-function-version */
export interface OntologyFunctionVersionRequest {
  version: string;
  runtime: string;
  entrypoint: string;
  source: string;
  parameters: FunctionParameter[];
  output: FunctionOutput;
  configuration?: FunctionConfiguration;
}

/** dono: ontologia, conceito: ontology-function-version */
export interface OntologyFunctionVersion {
  functionId: string;
  version: string;
  runtime: string;
  language: "typescript" | "python";
  entrypoint: string;
  parameters: FunctionParameter[];
  output: FunctionOutput;
  sourceDigest: string;
  artifactDigest: string;
  publishedBy: string;
  publishedAt: string;
  configuration?: FunctionConfiguration;
}

/** dono: ontologia, conceito: ontology-function-version */
export interface OntologyFunctionVersionPage {
  items: OntologyFunctionVersion[];
}

/** dono: ontologia, conceito: ontology-function-execution */
export type OntologyFunctionExecutionRequest = {
  mode: "test" | "call";
  version?: string;
  draft?: {
    runtime: string;
    entrypoint: string;
    source: string;
    parameters: FunctionParameter[];
    output: FunctionOutput;
    configuration?: FunctionConfiguration;
  };
  arguments: {
    [key: string]: FunctionArgument;
  };
  budget?: Budget;
} & unknown & unknown;

/** dono: ontologia, conceito: ontology-function-execution */
export interface OntologyFunctionExecution {
  id: string;
  functionId: string;
  mode: "test" | "call";
  version: string | null;
  runtime: string;
  subjectId: string;
  state: "running" | "succeeded" | "failed";
  run: ResourceRef | null;
  result: FunctionResult | null;
  failure: {
    code: string;
    status: number;
  } | null;
  logs: string[];
  logsTruncated: boolean;
  usage: {
    cpuMillisLimit: number;
    memoryBytesLimit: number;
    timeoutSeconds: number;
    outputBytes: number | null;
    durationMillis: number | null;
    cpuMillisObserved?: number | null;
    maxProcessResidentBytes?: number | null;
    objectsRead?: number | null;
  };
  revision: number;
  createdAt: string;
  finishedAt: string | null;
}

/** dono: aplicacoes, conceito: map-drawing */
export interface MapDrawingRequest {
  name: string;
  kind: "point" | "line" | "polygon";
  points: unknown[][];
  sharedWith: string[];
}

/** dono: aplicacoes, conceito: map-drawing */
export interface MapDrawing {
  id: string;
  ownerSubjectId: string;
  revision: number;
  name: string;
  kind: "point" | "line" | "polygon";
  points: unknown[][];
  sharedWith: string[];
  createdAt: string;
  updatedAt: string;
}

/** dono: aplicacoes, conceito: map-drawing */
export interface MapDrawingPage {
  items: MapDrawing[];
  nextCursor: string | null;
}

/** dono: aplicacoes, conceito: map-drawing */
export interface MapDrawingDeleted {
  deleted: boolean;
}

/** dono: aplicacoes, conceito: map-region */
export type MapRegionRequest = {
  catalogId: "brazil" | "japan" | "france" | "germany" | "alps" | "andorra";
} | {
  name: string;
  bytes: number;
  sha256: string;
};

/** dono: aplicacoes, conceito: map-region */
export interface MapRegionChunk {
  offset: number;
  data: string;
}

/** dono: aplicacoes, conceito: map-region */
export interface MapRegion {
  id: string;
  revision: number;
  name: string;
  source: string | null;
  bytes: number;
  sha256: string | null;
  bounds: number[] | null;
  minZoom: number | null;
  maxZoom: number | null;
  state: "downloading" | "uploading" | "verifying" | "installed" | "failed" | "removed";
  receivedBytes: number;
  totalBytes: number;
  error: string | null;
  url: string | null;
}

/** dono: aplicacoes, conceito: map-region */
export interface MapRegionPage {
  items: MapRegion[];
  catalog: {
    id: string;
    name: string;
    source: string;
  }[];
  managing: boolean;
  freeBytes: number | null;
}

/** dono: dados, conceito: object-storage-connection */
export interface ObjectStorageConnectionRequest {
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: SecretRef | string;
  pathStyle?: boolean;
}

/** dono: dados, conceito: object-storage-connection */
export interface ObjectStorageConnection {
  ref: ResourceRef;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: SecretRef;
  pathStyle: boolean;
  ownerSubjectId: string;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: object-storage-connection */
export interface ObjectStorageConnectionPage {
  items: ObjectStorageConnection[];
  nextCursor: string | null;
}

/** dono: dados, conceito: object-storage-connection */
export type ObjectStorageTestRequest = Record<string, never>;

/** dono: dados, conceito: object-storage-operation */
export interface ObjectStorageListRequest {
  prefix?: string;
  continuationToken?: string;
}

/** dono: dados, conceito: object-storage-operation */
export interface ObjectStorageFetchRequest {
  key: string;
  head?: boolean;
}

/** dono: dados, conceito: object-storage-operation */
export interface ObjectStorageEntry {
  key: string;
  name: string;
  size: number;
  lastModified: string | null;
  etag?: string | null;
}

/** dono: dados, conceito: object-storage-operation */
export interface ObjectStorageListing {
  prefix: string;
  folders: string[];
  files: ObjectStorageEntry[];
  nextToken: string | null;
}

/** dono: dados, conceito: object-storage-operation */
export interface ObjectStorageFetched {
  key: string;
  size: number;
  sha256: string;
  format: "csv" | "parquet" | "json" | "xlsx" | "text" | "xml" | "avro";
  truncated?: boolean;
}

/** dono: dados, conceito: object-storage-operation */
export interface ObjectStorageOperation {
  ref: ResourceRef;
  connection: ResourceRef;
  kind: "test" | "list" | "fetch";
  state: "queued" | "running" | "succeeded" | "failed";
  run: ResourceRef;
  revision: number;
  outcome: ("ok" | "access_denied" | "bucket_not_found" | "endpoint_unreachable" | "tls_failed" | "bad_response" | "not_found" | "too_large" | "unsupported_format") | null;
  listing: ObjectStorageListing | null;
  fetched: ObjectStorageFetched | null;
  createdAt: string;
}

/** dono: dados, conceito: object-storage-ingestion */
export interface ObjectStorageIngestRequest {
  connector: string;
  keys?: string[];
  prefix?: string;
}

/** dono: dados, conceito: object-storage-ingestion */
export interface ObjectStorageIngestFile {
  key: string;
  size: number | null;
  state: "pending" | "reading" | "read" | "skipped" | "failed" | "refused";
  detail: string | null;
  ingestion: ResourceRef | null;
  ingestionState: ("validating" | "drift_pending" | "publishing" | "published" | "duplicate" | "discarded" | "rejected" | "failed") | null;
}

/** dono: dados, conceito: object-storage-ingestion */
export interface ObjectStorageIngestion {
  ref: ResourceRef;
  connection: ResourceRef;
  connector: ResourceRef;
  schedule: ResourceRef | null;
  state: "reading" | "checking" | "publishing" | "done" | "refused" | "failed";
  source: {
    kind: "keys" | "prefix";
    prefix: string | null;
  };
  progress: {
    filesTotal: number;
    filesRead: number;
    filesSkipped: number;
    filesFailed: number;
    bytesTotal: number;
    bytesRead: number;
    maxFileBytes: number;
  };
  files: ObjectStorageIngestFile[];
  refusal: {
    reason: "schema_mismatch" | "file_too_large" | "too_many_files" | "file_failed" | "format_mismatch";
    message: string;
    files: {
      key: string;
      detail: string;
    }[];
  } | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: object-storage-schedule */
export interface ObjectStorageScheduleRequest {
  connection: string;
  connector: string;
  prefix: string;
  every: "15m" | "hourly" | "daily" | "weekly";
}

/** dono: dados, conceito: object-storage-schedule */
export interface ObjectStorageSchedule {
  ref: ResourceRef;
  connection: ResourceRef;
  connector: ResourceRef;
  prefix: string;
  every: "15m" | "hourly" | "daily" | "weekly";
  state: "active" | "paused";
  nextRunAt: string;
  lastRunAt: string | null;
  lastIngestion: ResourceRef | null;
  revision: number;
  createdAt: string;
}

/** dono: dados, conceito: object-storage-schedule */
export interface ObjectStorageSchedulePage {
  items: ObjectStorageSchedule[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: object-exploration */
export interface ObjectExplorationState {
  q: string;
  mode: "explore" | "results";
  filters: {
    id: string;
    prop: string;
    op: "is" | "is not" | "contains" | "=" | ">" | "<" | "between" | "on" | "before" | "after" | "in month";
    value: string;
  }[];
  charts: {
    prop: string;
    metric: string;
  }[];
  base: {
    ids: string[];
    label: string;
    from: string | null;
  } | null;
}

/** dono: ontologia, conceito: object-exploration */
export interface ObjectExplorationRequest {
  kind: "exploration" | "list";
  name: string;
  typeId: string;
  folderId: string | null;
  state: ObjectExplorationState;
  objectIds: string[];
}

/** dono: ontologia, conceito: object-exploration */
export interface ObjectExploration {
  id: string;
  kind: "exploration" | "list";
  name: string;
  typeId: string;
  folderId: string | null;
  state: ObjectExplorationState;
  objectIds: string[];
  ownerSubjectId: string;
  owned: boolean;
  access: "view" | "edit" | "manage";
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: ontologia, conceito: object-exploration */
export interface ObjectExplorationPage {
  items: ObjectExploration[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: object-exploration-folder */
export interface ObjectExplorationFolderRequest {
  name: string;
}

/** dono: ontologia, conceito: object-exploration-folder */
export interface ObjectExplorationFolder {
  id: string;
  name: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** dono: ontologia, conceito: object-exploration-folder */
export interface ObjectExplorationFolderPage {
  items: ObjectExplorationFolder[];
  nextCursor: string | null;
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectAroundRequest {
  type: ResourceRef;
  objectIds: string[];
}

/** dono: ontologia, conceito: ontology-object */
export interface ObjectAroundResult {
  links: {
    relationType: string;
    direction: "outgoing" | "incoming";
    typeId: string;
    objectIds: string[];
    truncated: boolean;
  }[];
  policyVersion: string;
}

/** dono: acoes, conceito: action-invocation */
export interface ActionProcess {
  type: string;
  since: string | null;
  executions: number;
  events: number;
  cases: number;
  truncated: boolean;
  firstAt: string | null;
  lastAt: string | null;
  steps: {
    action: string;
    name: string;
    events: number;
    cases: number;
    starts: number;
    ends: number;
    avgSecondsFromPrevious: number | null;
  }[];
  transitions: {
    from: string;
    to: string;
    count: number;
    cases: number;
    avgSeconds: number;
  }[];
  variants: {
    path: string[];
    cases: number;
    avgSeconds: number;
  }[];
  variantCount: number;
}

/** dono: dados, conceito: discover-domain */
export interface RichTextStyle {
  color?: string;
  fontSize?: number;
  fontFamily?: string;
  textAlign?: "left" | "center" | "right" | "justify";
}

/** dono: dados, conceito: discover-domain */
export type RichTextNode = {
  text: string;
} | {
  tag: "p" | "div" | "strong" | "em" | "u" | "s" | "ul" | "ol" | "li" | "br" | "span" | "h1" | "h2" | "h3" | "h4" | "a" | "table" | "tbody" | "tr" | "th" | "td" | "blockquote" | "pre" | "code" | "img";
  children: RichTextNode[];
  style?: RichTextStyle;
  href?: string;
  newTab?: boolean;
  src?: string;
  alt?: string;
};

/** dono: dados, conceito: discover-domain */
export interface RichTextDocument {
  version: 1;
  children: RichTextNode[];
}

/** dono: dados, conceito: discover-domain */
export interface DiscoverPrincipal {
  kind: "human" | "group" | "service";
  id: string;
  displayName: string;
}

/** dono: dados, conceito: discover-domain */
export interface DiscoverDomainItem {
  id: string;
  name: string;
  tagKey: string;
  subtitle: string;
  description: string;
  descriptionDoc: RichTextDocument | null;
  icon: string;
  color: string;
  technicalContacts: DiscoverPrincipal[];
  businessContacts: DiscoverPrincipal[];
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  deletedAt: string | null;
  revision: number;
  canEdit: boolean;
}

/** dono: dados, conceito: discover-domain */
export interface DiscoverDomainRequest {
  name: string;
  source: "new" | "existing";
  subtitle?: string;
  description?: string;
  descriptionDoc?: RichTextDocument | null;
  icon?: string;
  color?: string;
  technicalContacts?: {
    kind: "human" | "group" | "service";
    id: string;
  }[];
  businessContacts?: {
    kind: "human" | "group" | "service";
    id: string;
  }[];
}

/** dono: dados, conceito: discover-domain */
export interface DiscoverDomainPage {
  items: DiscoverDomainItem[];
  canManage: boolean;
}

/** dono: dados, conceito: discover-settings */
export interface DiscoverSection {
  id: "localDomains" | "domains" | "certified" | "pages" | "popular" | "assets";
  hidden?: boolean;
}

/** dono: dados, conceito: discover-settings */
export interface DiscoverSettings {
  draftSections: DiscoverSection[];
  publishedSections: DiscoverSection[];
  revision: number;
  updatedAt: string | null;
  canManage: boolean;
}

/** dono: dados, conceito: discover-settings */
export interface DiscoverSettingsRequest {
  draftSections: DiscoverSection[];
  publish?: boolean;
}

/** dono: dados, conceito: discover-knowledge-page */
export interface DiscoverKnowledgePage {
  id: string;
  title: string;
  subtitle: string;
  content: string;
  contentDoc: RichTextDocument | null;
  domainId: string | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  deletedAt: string | null;
  revision: number;
  canEdit: boolean;
  state: "DRAFT" | "PUBLISHED";
  publishedAt: string | null;
}

/** dono: dados, conceito: discover-knowledge-page */
export interface DiscoverKnowledgePageRequest {
  title: string;
  subtitle?: string;
  content?: string;
  contentDoc?: RichTextDocument | null;
  domainId?: string | null;
  state?: "DRAFT" | "PUBLISHED";
}

/** dono: dados, conceito: discover-knowledge-page */
export interface DiscoverKnowledgePagePage {
  items: DiscoverKnowledgePage[];
  canManage: boolean;
}

/** dono: fundacao, conceito: git-credential */
export interface GitCredentialRequest {
  provider: "gitHub" | "gitHubEnterprise" | "bitbucketCloud" | "bitbucketServer" | "azureDevOpsServices" | "gitLab" | "gitLabEnterpriseEdition" | "awsCodeCommit";
  username: string;
  token: string;
  isDefault?: boolean;
}

/** dono: fundacao, conceito: git-credential */
export interface GitCredentialUpdateRequest {
  username?: string;
  token?: string;
  isDefault?: boolean;
}

/** dono: fundacao, conceito: git-credential */
export interface GitCredential {
  id: string;
  provider: "gitHub" | "gitHubEnterprise" | "bitbucketCloud" | "bitbucketServer" | "azureDevOpsServices" | "gitLab" | "gitLabEnterpriseEdition" | "awsCodeCommit";
  username: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** dono: fundacao, conceito: git-credential */
export interface GitCredentialPage {
  items: GitCredential[];
}

/** dono: fundacao, conceito: git-folder */
export interface GitFolderRequest {
  url: string;
  provider: "gitHub" | "gitHubEnterprise" | "bitbucketCloud" | "bitbucketServer" | "azureDevOpsServices" | "gitLab" | "gitLabEnterpriseEdition" | "awsCodeCommit";
  parentId: string;
  name: string;
  branch?: string;
}

/** dono: fundacao, conceito: git-folder */
export interface GitCommitInfo {
  sha: string;
  message: string;
  author: string;
  authoredAt: string | null;
}

/** dono: fundacao, conceito: git-folder */
export interface GitChange {
  path: string;
  change: "added" | "modified" | "deleted";
  kind: "notebook" | "file" | "query";
  assetId: string | null;
}

/** dono: fundacao, conceito: git-folder */
export interface GitConflict {
  path: string;
  kind: "notebook" | "file" | "query" | "repository_file";
}

/** dono: fundacao, conceito: git-folder */
export interface GitFolder {
  id: string;
  name: string;
  path: string;
  url: string;
  provider: "gitHub" | "gitHubEnterprise" | "bitbucketCloud" | "bitbucketServer" | "azureDevOpsServices" | "gitLab" | "gitLabEnterpriseEdition" | "awsCodeCommit";
  branch: string;
  branchPublished: boolean;
  head: GitCommitInfo | null;
  changes: GitChange[];
  repositoryOnly: string[];
  revision: number;
  canWrite: boolean;
  credential: {
    id: string;
    provider: "gitHub" | "gitHubEnterprise" | "bitbucketCloud" | "bitbucketServer" | "azureDevOpsServices" | "gitLab" | "gitLabEnterpriseEdition" | "awsCodeCommit";
    username: string;
  } | null;
}

/** dono: fundacao, conceito: git-folder */
export interface GitFolderPage {
  items: GitFolder[];
}

/** dono: fundacao, conceito: git-folder */
export interface GitBranchPage {
  branches: string[];
  current: string;
  defaultBranch: string | null;
}

/** dono: fundacao, conceito: git-folder */
export interface GitPullRequest {
  strategy?: "keep_current" | "take_incoming";
}

/** dono: fundacao, conceito: git-folder */
export interface GitCheckoutRequest {
  branch: string;
}

/** dono: fundacao, conceito: git-folder */
export interface GitBranchCreateRequest {
  name: string;
  base: string;
}

/** dono: fundacao, conceito: git-folder */
export interface GitCommitRequest {
  message: string;
  description?: string;
}

/** dono: fundacao, conceito: git-folder */
export interface GitResetRequest {
  branch: string;
}

/** dono: fundacao, conceito: git-folder */
export interface GitOperationResult {
  folder: GitFolder;
  conflicts: GitConflict[];
  commit: string | null;
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleTemplateOptions {
  notebook?: boolean;
  pipeline?: boolean;
  catalog?: string;
  personalSchema?: boolean;
  schema?: string;
  language?: "sql" | "python";
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleCreateRequest {
  parentId: string;
  name: string;
  template?: "empty" | "default-python" | "default-sql" | "lakeflow-pipelines";
  options?: BundleTemplateOptions;
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleCreated {
  folder: WorkspaceEntry;
  file: WorkspaceFile;
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleDeployRequest {
  target?: string;
  validateOnly?: boolean;
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleResource {
  key: string;
  kind: "job" | "pipeline" | "dashboard";
  name: string;
  action: "create" | "update" | "unchanged" | "delete";
  jobId: string | null;
  pipelineId?: string | null;
  dashboardId?: string | null;
  file?: string | null;
  fileId?: string | null;
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleDeployment {
  folderId: string;
  name: string;
  target: string;
  mode: "development" | "production";
  targets: string[];
  validateOnly: boolean;
  fileRevision: number;
  resources: BundleResource[];
  deployedAt: string | null;
  operation?: "validate" | "deploy" | "destroy";
  shared?: boolean;
  runAs?: {
    kind: "human" | "service";
    id: string;
    name: string;
  } | null;
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleDestroyRequest {
  target: string;
}

/** dono: fundacao, conceito: bundle-deployment */
export type BundleResourceRequest = {
  kind: "job";
  name: string;
} | {
  kind: "job";
  jobId: string;
  update: "production" | "development" | "none";
} | {
  kind: "pipeline";
  name: string;
  catalog: string;
  personalSchema: boolean;
  schema?: string;
  language: "sql" | "python";
} | {
  kind: "pipeline";
  pipelineId: string;
  update: "production" | "development" | "none";
};

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleResourceAdded {
  resource: BundleResource;
  file: WorkspaceFile;
  bundleFile: WorkspaceFile;
  bound: string[];
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleJobLink {
  jobId: string;
  bundle: {
    folderId: string;
    name: string | null;
    target: string;
    mode: "development" | "production";
    resourceKey: string;
    file: string | null;
    fileId: string | null;
    editMode: "UI_LOCKED" | "EDITABLE";
    writesYaml: boolean;
    deployedAt: string;
  } | null;
}

/** dono: fundacao, conceito: bundle-deployment */
export interface BundleJobYaml {
  link: BundleJobLink;
  file: WorkspaceFile;
  changed: boolean;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseProjectCreateRequest {
  name: string;
  pgVersion?: "16" | "17" | "18";
}

/** dono: dados, conceito: lakebase */
export interface LakebaseRole {
  name: string;
  kind: "oauth" | "no_login";
  identity: string | null;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseProject {
  id: string;
  name: string;
  resourceName: string;
  pgVersion: "16" | "17" | "18";
  state: "provisioning" | "ready" | "failed";
  message: string | null;
  dataApiEnabled: boolean;
  branchCount: number;
  compute: {
    name: "primary";
    state: "ACTIVE" | "SUSPENDED";
    changedAt: string;
  };
  connection: {
    host: string;
    port: number;
    database: string;
    sslmode: "require" | "prefer" | "disable";
  };
  roles: LakebaseRole[];
  owner: {
    subjectId: string;
    displayName: string;
  };
  access: {
    canUse: boolean;
    canManage: boolean;
  };
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** dono: dados, conceito: lakebase-branch */
export interface LakebaseBranchCreateRequest {
  name: string;
  parent?: string;
  at?: string;
}

/** dono: dados, conceito: lakebase-branch */
export interface LakebaseBranch {
  id: string;
  name: string;
  resourceName: string;
  isDefault: boolean;
  parent: string | null;
  database: string;
  compute: {
    name: "primary";
    state: "ACTIVE" | "SUSPENDED";
    changedAt: string;
  };
  state: "CREATING" | "ACTIVE" | "FAILED";
  message: string | null;
  origin: string | null;
  createdAt: string;
  revision: number;
}

/** dono: dados, conceito: lakebase-branch */
export interface LakebaseRestoreWindow {
  restorableFrom: string | null;
  restorableTo: string | null;
  retentionDays: number;
}

/** dono: dados, conceito: lakebase-branch */
export interface LakebaseBranchPage {
  items: LakebaseBranch[];
}

/** dono: dados, conceito: lakebase */
export interface LakebaseHost {
  configured: boolean;
  pgVersion: ("16" | "17" | "18") | null;
  message: string | null;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseProjectPage {
  items: LakebaseProject[];
  host: LakebaseHost;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseCredentialRequest {
  role: "oauth";
  branch?: string;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseCredential {
  role: "oauth";
  username: string;
  password: string;
  expiresAt: string | null;
  host: string;
  port: number;
  database: string;
  sslmode: "require" | "prefer" | "disable";
}

/** dono: dados, conceito: lakebase */
export interface LakebaseStatementRequest {
  sql: string;
  branch?: string;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseStatementResult {
  results: {
    command: string;
    rowCount: number | null;
    columns: {
      name: string;
      type: string;
    }[];
    rows: (string | null)[][];
    truncated: boolean;
  }[];
  durationMs: number;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseColumnMetadata {
  name: string;
  dataType: string;
  position: number;
  notNull: boolean;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseTableMetadata {
  schema: string;
  name: string;
  kind: "table" | "partitioned_table" | "view" | "materialized_view" | "foreign_table";
  columnCount: number;
  columns: LakebaseColumnMetadata[];
  columnsTruncated: boolean;
  primaryKey: string[];
}

/** dono: dados, conceito: lakebase */
export interface LakebaseRowWriteRequest {
  op: "insert" | "update" | "delete";
  key?: {
    [key: string]: string | null;
  };
  values?: {
    [key: string]: string | null;
  };
}

/** dono: dados, conceito: lakebase */
export interface LakebaseRowWriteResult {
  op: "insert" | "update" | "delete";
  rowCount: number;
}

/** dono: dados, conceito: lakebase */
export type LakebaseDataApiRows = {
  [key: string]: string | null;
}[];

/** dono: dados, conceito: lakebase */
export interface LakebaseTablePage {
  database: string;
  role: string;
  observedAt: string;
  items: LakebaseTableMetadata[];
  truncated: boolean;
}

/** dono: dados, conceito: lakebase */
export interface LakebaseMetrics {
  database: string;
  observedAt: string;
  statsResetAt: string | null;
  trackCounts: boolean;
  databaseSizeBytes: string;
  connections: number;
  transactionsCommitted: string;
  transactionsRolledBack: string;
  blocksRead: string;
  blocksHit: string;
  rowsReturned: string;
  rowsFetched: string;
  rowsInserted: string;
  rowsUpdated: string;
  rowsDeleted: string;
  tempFiles: string;
  tempBytes: string;
  deadlocks: string;
  connectionActivity?: {
    observedAt: string;
    total: number;
    active: number;
    idle: number;
    idleInTransaction: number;
    unclassified: number;
    databaseLimit: number | null;
  };
}

/** dono: dados, conceito: lakebase-activity-sample */
export interface LakebaseConnectionActivityHistory {
  window: "hour" | "day" | "week";
  items: {
    observedAt: string;
    total: number;
    active: number;
    idle: number;
    idleInTransaction: number;
    unclassified: number;
    databaseLimit: number | null;
  }[];
}

/** dono: dados, conceito: lakebase-synced-table */
export interface SyncedTableSource {
  catalog: string;
  schema: string;
  table: string;
}

/** dono: dados, conceito: lakebase-synced-table */
export interface SyncedTableCreateRequest {
  source: SyncedTableSource;
  projectId: string;
  branch?: string;
  primaryKey: string[];
  mode: "SNAPSHOT";
}

/** dono: dados, conceito: lakebase-synced-table */
export interface SyncedTable {
  id: string;
  resourceName: string;
  source: {
    catalog: string;
    schema: string;
    table: string;
    snapshotId: string | null;
  };
  target: {
    projectId: string;
    branch: string;
    schema: string;
    table: string;
  };
  primaryKey: string[];
  mode: "SNAPSHOT";
  state: "PROVISIONING" | "SYNCING" | "ONLINE" | "FAILED" | "source_access_denied" | "needs_recreate" | "source_deleted";
  message: string | null;
  lastSyncedAt: string | null;
  rowCount: string | null;
  sizeBytes: string | null;
  createdBy: {
    subjectId: string;
  };
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** dono: dados, conceito: lakebase-synced-table */
export interface SyncedTablePage {
  items: SyncedTable[];
}

/** dono: dados, conceito: lakebase-cdf-feed */
export interface LakebaseCdfFeedCreateRequest {
  projectId: string;
  branch?: string;
  sourceSchema: string;
  targetCatalog: string;
  targetSchema: string;
}

/** dono: dados, conceito: lakebase-cdf-feed */
export interface LakebaseCdfFeed {
  id: string;
  resourceName: string;
  source: {
    projectId: string;
    branch: string;
    database: string;
    schema: string;
  };
  target: {
    catalog: string;
    schema: string;
  };
  state: "STARTING" | "SNAPSHOTTING" | "STREAMING" | "FAILED" | "DISABLED";
  message: string | null;
  committedLsn: string | null;
  lastUpdate: string | null;
  createdBy: {
    subjectId: string;
  };
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** dono: dados, conceito: lakebase-cdf-feed */
export interface LakebaseCdfFeedPage {
  items: LakebaseCdfFeed[];
}

/** dono: dados, conceito: lakebase-cdf-table */
export interface LakebaseCdfTable {
  sourceTable: string;
  targetTable: string | null;
  targetName: string | null;
  state: "Snapshotting" | "Streaming" | "Failed" | "Skipped";
  message: string | null;
  rowCount: string;
  lsn: string | null;
  updatedAt: string;
}

/** dono: dados, conceito: lakebase-cdf-table */
export interface LakebaseCdfTablePage {
  items: LakebaseCdfTable[];
}

/** dono: fundacao, conceito: idea */
export interface IdeaRequest {
  title: string;
  description?: string;
}

/** dono: fundacao, conceito: idea */
export interface IdeaUpdate {
  state: "needs_review" | "future_consideration" | "planned" | "shipped" | "will_not_implement" | "already_exists";
}

/** dono: fundacao, conceito: idea-vote */
export type IdeaVoteCommand = Record<string, never>;

/** dono: fundacao, conceito: idea */
export interface Idea {
  id: string;
  title: string;
  description: string;
  state: "needs_review" | "future_consideration" | "planned" | "shipped" | "will_not_implement" | "already_exists";
  votes: number;
  voted: boolean;
  createdBy: string;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  stateChangedAt: string | null;
  revision: number;
  canChangeState: boolean;
}

/** dono: fundacao, conceito: idea */
export interface IdeaPage {
  items: Idea[];
  nextCursor: string | null;
}

/** dono: aplicacoes, conceito: hosted-app */
export type HostedAppEnvEntry = {
  name: string;
  value: string;
} | {
  name: string;
  valueFrom: string;
};

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppTemplate {
  id: "hello-world-flask" | "hello-world-dash" | "hello-world-streamlit" | "hello-world-gradio" | "hello-world-shiny" | "hello-world-nodejs";
  name: string;
  framework: "Flask" | "Dash" | "Streamlit" | "Gradio" | "Shiny" | "Node.js";
  category: "Hello world";
  runtime: "python" | "node";
  available: boolean;
  reason: string | null;
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppHost {
  configured: boolean;
  message: string | null;
  memoryBytes: number;
  nanoCpus: number;
  maxRunning: number;
  templates: HostedAppTemplate[];
  secretResources?: boolean;
  volumeResources?: boolean;
  volumeWriteResources?: boolean;
  volumeEntryResources?: boolean;
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppGitOrigin {
  url: string;
  provider: "gitHub" | "gitHubEnterprise" | "bitbucketCloud" | "bitbucketServer" | "azureDevOpsServices" | "gitLab" | "gitLabEnterpriseEdition" | "awsCodeCommit";
  ref: {
    kind: "branch" | "tag" | "commit";
    value: string;
  };
  commit: string;
  path: string | null;
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppUserAuthorization {
  enabled: boolean;
  scopes: ("sql" | "catalog.read" | "files.read")[];
  consent: {
    scopes: ("sql" | "catalog.read" | "files.read")[];
    acceptedAt: string;
    current: boolean;
  } | null;
  revision: number;
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppUserAuthorizationRequest {
  enabled: boolean;
  scopes: ("sql" | "catalog.read" | "files.read")[];
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppUserConsentRequest {
  scopes: ("sql" | "catalog.read" | "files.read")[];
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppSourceFile {
  path: string;
  size: number;
  sha256: string;
}

/** dono: aplicacoes, conceito: hosted-app-deployment */
export interface HostedAppDeployment {
  id: string;
  appName: string;
  source: {
    kind: "template" | "files" | "workspace" | "git";
    template: ("hello-world-flask" | "hello-world-dash" | "hello-world-streamlit" | "hello-world-gradio" | "hello-world-shiny" | "hello-world-nodejs") | null;
    files: HostedAppSourceFile[];
    folder: {
      id: string;
      path: string;
    } | null;
    git: HostedAppGitOrigin | null;
  };
  sourceDigest: string;
  runtime: "python" | "node";
  command: string[];
  env?: HostedAppEnvEntry[];
  state: "IN_PROGRESS" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  message: string | null;
  creator: {
    subjectId: string;
    displayName: string;
  };
  createdAt: string;
  updatedAt: string;
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedApp {
  id: string;
  name: string;
  description: string | null;
  computeState: "ACTIVE" | "STARTING" | "STOPPING" | "STOPPED" | "ERROR";
  computeMessage: string | null;
  appStatus: "RUNNING" | "DEPLOYING" | "CRASHED" | "UNAVAILABLE";
  activeDeployment: HostedAppDeployment | null;
  pendingDeployment: HostedAppDeployment | null;
  canStart?: boolean;
  servicePrincipal: {
    id: string;
    name: string;
  };
  compute: {
    memoryBytes: number;
    nanoCpus: number;
  };
  creator: {
    subjectId: string;
    displayName: string;
  };
  access: {
    canUse: boolean;
    canManage: boolean;
  };
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppPage {
  items: HostedApp[];
  host: HostedAppHost;
}

/** dono: aplicacoes, conceito: hosted-app-resource */
export type HostedAppResource = {
  alias: string;
  kind: "sql_warehouse";
  poolId: string;
  permission: "use" | "manage";
} | {
  alias: string;
  kind: "uc_table";
  datasetId: string;
  permission: "select" | "modify";
} | {
  alias: string;
  kind: "secret";
  scopeId: string;
  keyId: string;
  permission: "read";
} | {
  alias: string;
  kind: "uc_volume";
  volumeId: string;
  permission: "read" | "read_write";
} | {
  alias: string;
  kind: "vector_search_index";
  indexId: string;
  permission: "query";
} | {
  alias: string;
  kind: "job";
  jobId: string;
  permission: "view" | "run";
} | {
  alias: string;
  kind: "database";
  lakebaseProjectId: string;
  permission: "can_connect_and_create";
} | {
  alias: string;
  kind: "experiment";
  experimentId: string;
  permission: "can_read" | "can_edit";
};

/** dono: aplicacoes, conceito: hosted-app-resource */
export interface HostedAppResourcePage {
  items: HostedAppResource[];
  revision: number;
  tables?: {
    alias: string;
    catalog: string;
    schema: string;
    table: string;
  }[];
  volumes?: {
    alias: string;
    catalog: string;
    schema: string;
    volume: string;
  }[];
}

/** dono: aplicacoes, conceito: hosted-app-resource */
export interface HostedAppResourcesRequest {
  items: HostedAppResource[];
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppCreateRequest {
  name: string;
  description?: string;
  template?: "hello-world-flask" | "hello-world-dash" | "hello-world-streamlit" | "hello-world-gradio" | "hello-world-shiny" | "hello-world-nodejs";
  resources?: HostedAppResource[];
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppDeploymentRequest {
  template?: "hello-world-flask" | "hello-world-dash" | "hello-world-streamlit" | "hello-world-gradio" | "hello-world-shiny" | "hello-world-nodejs";
  files?: {
    path: string;
    content: string;
  }[];
  workspace?: {
    folderId: string;
  };
  git?: {
    url: string;
    provider: "gitHub" | "gitHubEnterprise" | "bitbucketCloud" | "bitbucketServer" | "azureDevOpsServices" | "gitLab" | "gitLabEnterpriseEdition" | "awsCodeCommit";
    ref: {
      kind: "branch" | "tag" | "commit";
      value: string;
    };
    path?: string;
  };
}

/** dono: aplicacoes, conceito: hosted-app-deployment */
export interface HostedAppDeploymentPage {
  items: HostedAppDeployment[];
}

/** dono: aplicacoes, conceito: hosted-app-log */
export interface HostedAppLogLine {
  at: string;
  stream: "stdout" | "stderr" | "system";
  line: string;
  deploymentId: string | null;
}

/** dono: aplicacoes, conceito: hosted-app-log */
export interface HostedAppLogPage {
  items: HostedAppLogLine[];
}

/** dono: aplicacoes, conceito: hosted-app */
export interface HostedAppTicket {
  url: string;
  expiresAt: string;
}

/** dono: dados, conceito: secret-scope */
export interface SecretScopeName {
  id: string;
  name: string;
}

/** dono: dados, conceito: secret-scope */
export interface SecretScope {
  id: string;
  name: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  access: {
    canRead: boolean;
    canWrite: boolean;
    canManage: boolean;
  };
}

/** dono: dados, conceito: secret-scope */
export interface SecretScopePage {
  items: SecretScopeName[];
}

/** dono: dados, conceito: secret-scope */
export interface SecretScopeCreateRequest {
  name: string;
}

/** dono: dados, conceito: secret-scope-key */
export interface SecretScopeKey {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
}

/** dono: dados, conceito: secret-scope-key */
export interface SecretScopeKeyPage {
  items: SecretScopeKey[];
  revision: number;
  nextCursor: string | null;
}

/** dono: dados, conceito: secret-scope-key */
export interface SecretScopeKeyRequest {
  value: string;
}

/** dono: dados, conceito: secret-scope-key */
export interface SecretScopeKeyResult {
  key: SecretScopeKey;
  revision: number;
}

/** dono: dados, conceito: clean-room-directory */
export interface CleanRoomInvitableWorkspace {
  workspaceId: string;
  name: string;
  sharingIdentifier: string;
}

/** dono: dados, conceito: clean-room-directory */
export interface CleanRoomContext {
  sharingIdentifier: string;
  workspaces: CleanRoomInvitableWorkspace[];
}

/** dono: dados, conceito: clean-room-asset */
export interface CleanRoomColumn {
  name: string;
  type: string;
}

/** dono: dados, conceito: clean-room-collaborator */
export interface CleanRoomCollaborator {
  alias: string;
  role: "creator" | "collaborator";
  state: "invited" | "active";
  sharingIdentifier: string;
  current: boolean;
  createdAt: string;
  acceptedAt: string | null;
}

/** dono: dados, conceito: clean-room-asset-source */
export interface CleanRoomAssetSource {
  catalog: string;
  schema: string;
  table: string;
  partition: {
    column: string;
    value: string;
  } | null;
}

/** dono: dados, conceito: clean-room-asset */
export interface CleanRoomAsset {
  id: string;
  alias: string;
  kind: "table" | "view";
  collaboratorAlias: string;
  partitioned: boolean;
  columns: CleanRoomColumn[];
  revision: number;
  source: CleanRoomAssetSource | null;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: clean-room-asset */
export interface CleanRoomAssetPage {
  items: CleanRoomAsset[];
}

/** dono: dados, conceito: clean-room */
export interface CleanRoom {
  id: string;
  name: string;
  state: "active" | "deleted";
  networkPolicy: "restricted";
  ownerAlias: string;
  ownerSubjectId: string | null;
  creatorAlias: string;
  collaborators: CleanRoomCollaborator[];
  revision: number;
  createdAt: string;
  updatedAt: string;
  access: {
    canBrowse: boolean;
    canModify: boolean;
    canExecute: boolean;
    canManage: boolean;
  };
}

/** dono: dados, conceito: clean-room */
export interface CleanRoomPage {
  items: CleanRoom[];
}

/** dono: dados, conceito: clean-room-collaborator */
export interface CleanRoomInviteRequest {
  sharingIdentifier: string;
  alias: string;
}

/** dono: dados, conceito: clean-room */
export interface CleanRoomCreateRequest {
  name: string;
  alias?: string;
  collaborators?: CleanRoomInviteRequest[];
}

/** dono: dados, conceito: clean-room */
export interface CleanRoomUpdateRequest {
  name: string;
}

/** dono: dados, conceito: clean-room */
export interface CleanRoomOwnerRequest {
  ownerAlias: string;
  ownerSubjectId?: string;
}

/** dono: dados, conceito: clean-room-asset */
export interface CleanRoomAssetRequest {
  kind: "table" | "view";
  catalog: string;
  schema: string;
  table: string;
  alias?: string;
  partition?: {
    column: string;
    value: string;
  };
}

/** dono: dados, conceito: clean-room-event */
export interface CleanRoomEvent {
  id: string;
  kind: "room_created" | "collaborator_invited" | "collaborator_accepted" | "collaborator_declined" | "collaborator_left" | "asset_added" | "asset_revised" | "asset_removed" | "owner_changed" | "room_deleted" | "room_expired" | "notebook_added" | "version_created" | "review_submitted" | "notebook_removed" | "auto_approval_changed" | "run_started" | "run_finished" | "run_canceled" | "run_output_expired";
  actorAlias: string | null;
  actorSubjectId: string | null;
  target: string | null;
  occurredAt: string;
}

/** dono: dados, conceito: clean-room-event */
export interface CleanRoomEventPage {
  items: CleanRoomEvent[];
}

/** dono: dados, conceito: clean-room-notebook */
export interface CleanRoomApproval {
  state: "pending" | "approved" | "rejected" | "blocked";
  required: string[];
  approved: string[];
  rejected: string[];
  pending: string[];
}

/** dono: dados, conceito: clean-room-notebook-review */
export interface CleanRoomNotebookReview {
  versionNo: number;
  collaboratorAlias: string;
  reviewNo: number;
  decision: "approve" | "reject";
  comment: string | null;
  auto: boolean;
  createdAt: string;
}

/** dono: dados, conceito: clean-room-notebook-review */
export interface CleanRoomNotebookReviewPage {
  items: CleanRoomNotebookReview[];
}

/** dono: dados, conceito: clean-room-notebook-version */
export interface CleanRoomNotebookVersion {
  versionNo: number;
  language: "python" | "sql";
  content: string;
  digest: string;
  executorAlias: string;
  createdByAlias: string;
  createdAt: string;
  current: boolean;
  approval: CleanRoomApproval;
  reviews: CleanRoomNotebookReview[];
}

/** dono: dados, conceito: clean-room-notebook-version */
export interface CleanRoomNotebookVersionPage {
  items: CleanRoomNotebookVersion[];
}

/** dono: dados, conceito: clean-room-notebook */
export interface CleanRoomNotebook {
  id: string;
  name: string;
  authorAlias: string;
  currentVersion: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  version: CleanRoomNotebookVersion;
}

/** dono: dados, conceito: clean-room-notebook */
export interface CleanRoomNotebookSummary {
  id: string;
  name: string;
  authorAlias: string;
  currentVersion: number;
  revision: number;
  executorAlias: string;
  language: "python" | "sql";
  digest: string;
  approval: CleanRoomApproval;
  createdAt: string;
  updatedAt: string;
}

/** dono: dados, conceito: clean-room-notebook */
export interface CleanRoomNotebookPage {
  items: CleanRoomNotebookSummary[];
}

/** dono: dados, conceito: clean-room-notebook */
export interface CleanRoomNotebookCreateRequest {
  name: string;
  language: "python" | "sql";
  content: string;
  executorAlias: string;
}

/** dono: dados, conceito: clean-room-notebook-version */
export interface CleanRoomNotebookVersionRequest {
  language?: "python" | "sql";
  content?: string;
  executorAlias?: string;
}

/** dono: dados, conceito: clean-room-notebook-review */
export interface CleanRoomReviewRequest {
  decision: "approve" | "reject";
  comment?: string;
}

/** dono: dados, conceito: clean-room-auto-approval */
export interface CleanRoomAutoApprovalRequest {
  authorAlias?: string | null;
  runnerAlias: string;
}

/** dono: dados, conceito: clean-room-auto-approval */
export interface CleanRoomAutoApproval {
  authorAlias: string | null;
  runnerAlias: string;
  createdAt: string;
}

/** dono: dados, conceito: clean-room-auto-approval */
export interface CleanRoomAutoApprovalPage {
  items: CleanRoomAutoApproval[];
}

/** dono: dados, conceito: clean-room-run-asset */
export interface CleanRoomRunAsset {
  alias: string;
  collaboratorAlias: string;
  snapshotId: string;
  columns: CleanRoomColumn[];
  partition: {
    column: string;
    value: string;
  } | null;
}

/** dono: dados, conceito: clean-room-run */
export interface CleanRoomRun {
  id: string;
  notebookId: string;
  notebookName: string;
  versionNo: number;
  digest: string;
  executorAlias: string;
  service: "system-clean-room";
  state: "queued" | "running" | "succeeded" | "failed" | "canceled" | "expired";
  outputReaders: "executor_and_owner";
  expiresAt: string;
  createdAt: string;
  finishedAt: string | null;
  message: string | null;
  resultDigest: string | null;
  assets: CleanRoomRunAsset[] | null;
}

/** dono: dados, conceito: clean-room-run-output */
export interface CleanRoomRunOutput {
  name: string;
  catalog: string;
  schema: string;
  table: string;
  fullName: string;
  rowCount: number;
  bytes: number;
  digest: string;
  createdAt: string;
  expiresAt: string;
}

/** dono: dados, conceito: clean-room-run-output */
export interface CleanRoomRunOutputPage {
  items: CleanRoomRunOutput[];
}

/** dono: dados, conceito: clean-room-run-output */
export interface CleanRoomRunOutputRows {
  runId: string;
  name: string;
  digest: string;
  previewTruncated: boolean;
  columns: CleanRoomColumn[];
  rows: TypedValue[][];
  page: {
    nextCursor: string | null;
    limit: number;
  };
}

/** dono: dados, conceito: clean-room-run */
export interface CleanRoomRunResult {
  runId: string;
  digest: string | null;
  columns: CleanRoomColumn[];
  rows: TypedValue[][];
  page: {
    nextCursor: string | null;
    limit: number;
  };
}

/** dono: dados, conceito: clean-room-run */
export interface CleanRoomRunPage {
  items: CleanRoomRun[];
}

/** dono: dados, conceito: clean-room-run */
export interface CleanRoomRunRequest {
  versionNo: number;
}

/** dono: dados, conceito: skill */
export interface SkillRequest {
  catalog: string;
  schema: string;
  name: string;
  comment?: string | null;
  files: {
    path: string;
    content: string;
  }[];
}

/** dono: dados, conceito: skill */
export interface SkillFilesRequest {
  files: {
    path: string;
    content: string;
  }[];
}

/** dono: dados, conceito: skill */
export interface SkillCommentRequest {
  comment: string | null;
}

/** dono: dados, conceito: skill */
export interface SkillFileInfo {
  path: string;
  bytes: number;
  sha256: string;
}

/** dono: dados, conceito: skill */
export interface Skill {
  ref: ResourceRef;
  catalog: string;
  schema: string;
  name: string;
  fullName: string;
  bundleName: string;
  description: string;
  comment: string | null;
  ownerSubjectId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  files: SkillFileInfo[];
  canWrite: boolean;
  canManage: boolean;
}

/** dono: dados, conceito: skill */
export interface SkillPage {
  items: Skill[];
  nextCursor: string | null;
}

/** dono: dados, conceito: skill-file */
export interface SkillFileContent {
  path: string;
  content: string;
  bytes: number;
  sha256: string;
}

/** dono: tess, conceito: model-invocation */
export interface GatewayActivityPoint {
  start: string;
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  latencyMillisAvg: number | null;
  latencyMillisP95: number | null;
}

/** dono: tess, conceito: model-invocation */
export interface GatewayCaller {
  agent: ResourceRef;
  calls: number;
  lastCalledAt: string;
}

/** dono: tess, conceito: model-invocation */
export interface GatewayActivity {
  period: "24h" | "7d" | "30d";
  since: string;
  through: string;
  bucketSeconds: number;
  points: GatewayActivityPoint[];
  calls: number;
  errors: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: string | null;
  unmeasuredCalls: number;
  callers: GatewayCaller[];
  partial: boolean;
}

/** dono: tess, conceito: model-invocation */
export interface GatewayInvocationSummary {
  id: string;
  createdAt: string;
  model: ResourceRef;
  agent: ResourceRef;
  requestedBy: string;
  mode: "ask" | "explain" | "act";
  state: "accepted" | "running" | "succeeded" | "failed" | "canceled";
  attempts: number;
  latencyMillis: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: string | null;
}

/** dono: tess, conceito: model-invocation */
export interface GatewayInvocationPage {
  items: GatewayInvocationSummary[];
  partial: boolean;
}

/** dono: tess, conceito: model-catalog */
export interface CodingAgentModel {
  id: string;
  name: string;
  contextTokens: number;
}

/** dono: tess, conceito: model-catalog */
export interface CodingAgent {
  id: "claude-code" | "codex";
  models: CodingAgentModel[];
}

/** dono: tess, conceito: model-catalog */
export interface CodingAgents {
  items: CodingAgent[];
}

