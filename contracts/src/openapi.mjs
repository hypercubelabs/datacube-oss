import { tessPaths } from './tess.mjs';
import {snippetEndpoints,snippetPaths} from './query-snippets.mjs';
import {marketplaceEndpoints,marketplacePaths} from './marketplace.mjs';
import {openSharingEndpoints,openSharingPaths} from './open-sharing.mjs';
import {migrationProjectEndpoints,migrationProjectPaths} from './migration-projects.mjs';
import {semanticEndpoints,semanticPaths} from './semantic-search.mjs';
import {logicEndpoints,logicPaths} from './logic.mjs';
import {evaluationEndpoints,evaluationPaths} from './user-evaluations.mjs';
import { runtimeEndpoints } from './runtimes.mjs';
import { tessAgentsPaths } from './tess-agents.mjs';
import { agentStudioPaths } from './agent-studio.mjs';
import { tessGlobalPaths } from './tess-global.mjs';
import { tessMcpPaths } from './tess-mcp.mjs';
import { tessConnectorPaths } from './tess-connectors.mjs';
import { queryHistoryParameters } from './queryhistory.mjs';
import { notebookEndpoints, notebookPaths } from './notebooks.mjs';
import {visualPrepEndpoints,visualPrepPaths} from './visual-prep.mjs';
import {documentAgentEndpoints,documentAgentOperation} from './document-agents.mjs';
import {documentParsingEndpoints,documentParsingOperation} from './document-parsing.mjs';
import {featureEndpoints,featureOperation} from './features.mjs';
import {trackingEndpoints,trackingOperation} from './tracking.mjs';
import {registeredModelEndpoints,registeredModelOperation} from './registered-models.mjs';
import {gatewayEndpoints} from './ai-gateway.mjs';
import {playgroundEndpoints} from './playground.mjs';
import { collaborationEndpoints, collaborationPaths } from './collaboration.mjs';
import { computeParameters } from './compute.mjs';
import { tessAssistantPaths } from './tess-assistant.mjs';
import { extensionEndpoints, decorateExtensionOperation } from './backend-extensions.mjs';
const r = name => ({ $ref: `./datacube.schema.json#/$defs/${name}` });
// Method, route, owner, output and (when there is) input. Output DTOs are never public commands.
export const endpoints = [
  ...snippetEndpoints,
  ...marketplaceEndpoints,
  ...openSharingEndpoints,
  ...migrationProjectEndpoints,
  ['get','/v1/discover','dados','DiscoverOverview'],
  ...visualPrepEndpoints,
  ...playgroundEndpoints,
  ...gatewayEndpoints,
  ...registeredModelEndpoints,
  ...trackingEndpoints,
  ...featureEndpoints,
  ...documentAgentEndpoints,
  ...documentParsingEndpoints,
  ...semanticEndpoints,
  ...logicEndpoints,
  ...evaluationEndpoints,
  ['post', '/v1/objects/{id}/properties/{property}/extractions', 'tess', 'MediaExtraction', 'MediaExtractionRequest'],
  ['get', '/v1/objects/{id}/properties/{property}/extractions', 'tess', 'MediaExtractionPage'],
  ['get', '/v1/objects/{id}/properties/{property}/extractions/{extractionId}', 'tess', 'MediaExtraction'],
  ['get', '/v1/objects/{id}/properties/{property}/extractions/{extractionId}/segments', 'tess', 'MediaExtractionSegmentPage'],
  ...runtimeEndpoints,
  ['post', '/v1/metric-views', 'transformacao', 'MetricView', 'MetricViewRequest'],
  ['post', '/v1/metric-views:preview', 'transformacao', 'Run', 'MetricViewPreviewRequest'],
  ['get', '/v1/metric-views', 'transformacao', 'MetricViewPage'],
  ['get', '/v1/metric-views/{id}', 'transformacao', 'MetricView'],
  ['put', '/v1/metric-views/{id}', 'transformacao', 'MetricView', 'MetricViewRequest'],
  ['post', '/v1/metric-views/{id}/publish', 'transformacao', 'MetricView'],
  ['delete', '/v1/metric-views/{id}', 'transformacao', 'MetricView'],
  // DAT-248 (R6A): Metric view bin; the owner brings it back with the same name (409 if the name was taken).
  ['post', '/v1/metric-views/{id}/restore', 'transformacao', 'MetricView'],
  ...extensionEndpoints,
  ['post', '/v1/feedback', 'fundacao', 'Feedback', 'FeedbackRequest'],
  ['get', '/v1/feedback', 'fundacao', 'FeedbackPage'],
  ['get', '/v1/permissions/{kind}/{id}', 'fundacao', 'ItemPermissions'],
  ['put', '/v1/permissions/{kind}/{id}', 'fundacao', 'ItemPermissions', 'PermissionsRequest'],
  ['get', '/v1/principals', 'fundacao', 'PrincipalPage'],
  ['get', '/v1/session', 'fundacao', 'Session'],
  ['post', '/v1/internal/policy/check', 'fundacao', 'PolicyDecision', 'PolicyCheck'],
  ['get', '/v1/assets/{id}', 'fundacao', 'WorkspaceEntry'],
  ['post', '/v1/assets/{id}/clone', 'fundacao', 'WorkspaceEntry', 'AssetCloneRequest'],
  ['post', '/v1/files', 'fundacao', 'WorkspaceFile', 'FileCreateRequest'],
  ['get', '/v1/files/{id}', 'fundacao', 'WorkspaceFile'],
  ['get', '/v1/files/{id}/versions', 'fundacao', 'WorkspaceFileVersionPage'],
  ['get', '/v1/files/{id}/versions/{revision}', 'fundacao', 'WorkspaceFileVersion'],
  ['put', '/v1/files/{id}', 'fundacao', 'WorkspaceFile', 'FileSaveRequest'],
  ['post', '/v1/assets', 'fundacao', 'WorkspaceAsset', 'AssetRequest'],
  ['get', '/v1/workspace', 'fundacao', 'WorkspaceTree'],
  ['post', '/v1/folders/{id}/import', 'fundacao', 'WorkspaceImportResponse', 'WorkspaceImportRequest'],
  ['get', '/v1/folders/{id}/export', 'fundacao', 'WorkspaceEntry'],
  ['get', '/v1/folders/{id}/items', 'fundacao', 'FolderPage'],
  ['post', '/v1/folders', 'fundacao', 'WorkspaceEntry', 'FolderRequest'],
  ['patch', '/v1/assets/{id}', 'fundacao', 'WorkspaceEntry', 'WorkspaceChangeRequest'],
  ['delete', '/v1/folders/{id}', 'fundacao', 'WorkspaceEntry'],
  ['post', '/v1/assets/{id}/trash', 'fundacao', 'WorkspaceEntry'],
  ['get', '/v1/trash', 'fundacao', 'TrashPage'],
  ['post', '/v1/trash/{id}/restore', 'fundacao', 'WorkspaceEntry'],
  ['delete', '/v1/trash/{id}', 'fundacao', 'WorkspaceEntry'],
  ['delete', '/v1/trash', 'fundacao', 'WorkspaceEntry'],
  ['get', '/v1/shared-with-me', 'fundacao', 'SharedWithMePage'],
  ['get', '/v1/assets/{id}/versions/{version}', 'fundacao', 'Version'],
  ['post', '/v1/assets/{id}/versions', 'fundacao', 'Version', 'VersionRequest'],
  ['get', '/v1/schedules/{id}', 'fundacao', 'Schedule'],
  ['get', '/v1/runs', 'fundacao', 'RunListingPage'],
  ['get', '/v1/compute-pools', 'fundacao', 'ComputePoolPage'],
  ['get', '/v1/compute-pools/{id}/connection', 'fundacao', 'ComputeConnection'],
  ['get', '/v1/engines', 'fundacao', 'EnginePage'],
  ['get', '/v1/query-history', 'fundacao', 'QueryHistoryPage'],
  ['get', '/v1/query-history/{id}/profile', 'fundacao', 'QueryProfile'],
  ['get', '/v1/runs/{id}', 'fundacao', 'RunListingItem'],
  ['post', '/v1/runs', 'fundacao', 'Run', 'ExecutionRequest'],
  ['post', '/v1/runs/{id}/cancel', 'fundacao', 'RunListingItem', 'CancelRequest'],
  ['get', '/v1/runs/{id}/attempts/{attemptId}', 'fundacao', 'Attempt'],
  ['get', '/v1/engines/{id}/capabilities', 'fundacao', 'EngineAdapter'],
  ['post', '/v1/internal/engines/{id}/submit', 'fundacao', 'Run', 'ExecutionSpec'],
  ['post', '/v1/internal/runs/{id}/heartbeat', 'fundacao', 'Lease', 'Lease'],
  ['post', '/v1/internal/runs/{id}/commit', 'fundacao', 'CommitReceipt', 'SnapshotCommit'],
  ['get', '/v1/compute-pools/{id}', 'fundacao', 'ComputePool'],
  ['get', '/v1/search', 'fundacao', 'SearchPage'],
  ['get', '/v1/favorites-recents', 'fundacao', 'FavoritesRecents'],
  // User activity (DAT-55): recent and favourites. PUT/DELETE are idempotent by nature (without Idempotency-Key or If-Match).
  ['get', '/v1/recents', 'fundacao', 'ActivityPage'],
  ['post', '/v1/recents', 'fundacao', 'ActivityItem', 'ActivityRequest'],
  ['get', '/v1/favorites', 'fundacao', 'ActivityPage'],
  ['put', '/v1/favorites/{kind}/{id}', 'fundacao', 'ActivityItem'],
  ['delete', '/v1/favorites/{kind}/{id}', 'fundacao', 'ActivityItem'],
  ['get', '/v1/preferences', 'fundacao', 'Preferences'],
  ['put', '/v1/preferences', 'fundacao', 'Preferences', 'PreferencesRequest'],
  ['get', '/v1/workspace-settings', 'fundacao', 'WorkspaceSettings'],
  ['put', '/v1/workspace-settings', 'fundacao', 'WorkspaceSettings', 'WorkspaceSettingsRequest'],
  ['post', '/v1/workspace-settings/purge', 'fundacao', 'WorkspacePurgeResult', 'WorkspacePurgeRequest'],
  // Platform configuration (DAT-179 T7): Install administrator role (not workspace admin). Optimistic body version (expectedVersion); 409 has moved or .env locks the field.
  ['get', '/v1/platform-config', 'fundacao', 'PlatformConfigPage'],
  ['put', '/v1/platform-config/{key}', 'fundacao', 'PlatformConfigField', 'PlatformConfigSetRequest'],
  ['post', '/v1/platform-config/{key}/revoke', 'fundacao', 'PlatformConfigField', 'PlatformConfigRevokeRequest'],
  ['post', '/v1/platform-config/{key}/rollback', 'fundacao', 'PlatformConfigField', 'PlatformConfigRollbackRequest'],
  ['get', '/v1/platform-config/{key}/history', 'fundacao', 'PlatformConfigHistory'],
  ['get', '/v1/artifacts/{id}', 'fundacao', 'ArtifactManifest'],
  ['get', '/v1/audit/{id}', 'fundacao', 'AuditEvent'],
  ['get', '/v1/events/{id}', 'fundacao', 'DomainEvent'],
  ['post', '/v1/deletion-requests', 'fundacao', 'DeletionRequest', 'DeletionCommand'],
  ['get', '/v1/deletion-requests/{id}', 'fundacao', 'DeletionRequest'],
  ['get', '/v1/promotion-plans/{id}', 'fundacao', 'PromotionPlan'],
  ['get', '/v1/datasets/{id}/versions/{version}', 'dados', 'DatasetVersion'],
  ['get', '/v1/datasets/{id}/history', 'dados', 'DatasetHistoryPage'],
  ['get', '/v1/datasets/{id}/insights', 'dados', 'DatasetInsights'],
  ['post', '/v1/connectors', 'dados', 'ConnectorSpec', 'ConnectorRequest'],
  ['get', '/v1/connectors', 'dados', 'ConnectorPage'],
  ['post', '/v1/connectors/{id}/lifecycle', 'dados', 'ConnectorSpec', 'ConnectorLifecycleCommand'],
  ['get', '/v1/connectors/{id}', 'dados', 'ConnectorSpec'],
  ['post', '/v1/connectors/{id}/start', 'dados', 'Run', 'ConnectorStartRequest'],
  // File Ingestion (DAT-38). Upload takes the bytes of the file in the body (application/octet-stream), the connector and the name in the query; there is no JSON schema input.
  ['post', '/v1/ingestions', 'dados', 'IngestionReceipt', 'FileUpload'],
  ['get', '/v1/ingestions', 'dados', 'IngestionPage'],
  ['get', '/v1/ingestions/{id}', 'dados', 'IngestionReceipt'],
  ['post', '/v1/ingestions/{id}/drift-decision', 'dados', 'IngestionReceipt', 'DriftDecisionRequest'],
  // Parted submission (Add date › Create table): session, parts in order (body = bytes, up to 512 KiB), conclusion (turn the receipt of shipment) and withdrawal.
  ['post', '/v1/ingestion-uploads', 'dados', 'IngestionUpload', 'IngestionUploadRequest'],
  ['get', '/v1/ingestion-uploads/{id}', 'dados', 'IngestionUpload'],
  ['put', '/v1/ingestion-uploads/{id}/chunks/{offset}', 'dados', 'IngestionUpload'],
  ['post', '/v1/ingestion-uploads/{id}/complete', 'dados', 'IngestionReceipt'],
  ['delete', '/v1/ingestion-uploads/{id}', 'dados', 'IngestionUpload'],
  // Catalog, schematics and tables (DAT-55). The sample is a run of the duckdb (202) engine; the lines come out in GET /v1/results/{run}.
  ['get', '/v1/catalogs', 'dados', 'CatalogPage'],
  ['post', '/v1/catalogs', 'dados', 'Catalog', 'CatalogRequest'],
  ['get', '/v1/catalogs/{catalog}', 'dados', 'Catalog'],
  ['put', '/v1/catalogs/{catalog}', 'dados', 'Catalog', 'NamespaceMetadataRequest'],
  ['get', '/v1/catalogs/{catalog}/schemas', 'dados', 'CatalogSchemaPage'],
  ['post', '/v1/catalogs/{catalog}/schemas', 'dados', 'CatalogSchema', 'CatalogSchemaRequest'],
  ['get', '/v1/catalogs/{catalog}/schemas/{schema}', 'dados', 'CatalogSchema'],
  ['put', '/v1/catalogs/{catalog}/schemas/{schema}', 'dados', 'CatalogSchema', 'NamespaceMetadataRequest'],
  ['get', '/v1/catalogs/{catalog}/schemas/{schema}/volumes', 'dados', 'VolumePage'],
  ['post', '/v1/catalogs/{catalog}/schemas/{schema}/volumes', 'dados', 'Volume', 'VolumeRequest'],
  ['get', '/v1/volumes/{id}/uploads/{uploadId}', 'dados', 'VolumeUpload'],
  ['get', '/v1/volumes/{id}', 'dados', 'Volume'],
  ['patch', '/v1/volumes/{id}', 'dados', 'Volume', 'VolumeUpdateRequest'],
  ['delete', '/v1/volumes/{id}', 'dados', 'Volume'],
  ['get', '/v1/volumes/{id}/entries', 'dados', 'VolumeEntryPage'],
  ['post', '/v1/volumes/{id}/directories', 'dados', 'VolumeEntry', 'DirectoryRequest'],
  ['delete', '/v1/volumes/{id}/entries', 'dados', 'VolumeEntry'],
  ['get', '/v1/volumes/{id}/files', 'dados', 'VolumeEntry'],
  ['post', '/v1/volumes/{id}/uploads', 'dados', 'VolumeUpload', 'UploadRequest'],
  ['put', '/v1/volumes/{id}/uploads/{uploadId}/parts/{partNumber}', 'dados', 'VolumeUpload'],
  ['post', '/v1/volumes/{id}/uploads/{uploadId}/complete', 'dados', 'VolumeEntry', 'UploadCompleteRequest'],
  ['delete', '/v1/volumes/{id}/uploads/{uploadId}', 'dados', 'VolumeUpload'],
  ['get', '/v1/catalogs/{catalog}/schemas/{schema}/tables', 'dados', 'TablePage'],
  ['get', '/v1/tables/{catalog}/{schema}/{table}', 'dados', 'TableDetail'],
  ['delete', '/v1/tables/{catalog}/{schema}/{table}', 'dados', 'TableDetail'],
  ['get', '/v1/dropped-tables', 'dados', 'DroppedTablePage'],
  ['post', '/v1/dropped-tables/{id}/restore', 'dados', 'TableDetail'],
  ['put', '/v1/tables/{catalog}/{schema}/{table}', 'dados', 'TableDetail', 'TableMetadataRequest'],
  ['put', '/v1/tables/{catalog}/{schema}/{table}/columns/{column}', 'dados', 'TableColumnMetadata', 'TableColumnMetadataRequest'],
  ['get', '/v1/tables/{catalog}/{schema}/{table}/sample', 'dados', 'Run'],
  ['get', '/v1/results/{id}', 'dados', 'ResultPage'],
  ['get', '/v1/lineage/{id}', 'dados', 'Lineage'],
  ['get', '/v1/discovery/{id}', 'dados', 'Discovery'],
  ['get', '/v1/lakebase/{id}', 'dados', 'Lakebase'],
  ['get', '/v1/migrations/{id}', 'dados', 'MigrationProject'],
  ['post', '/v1/import-plans', 'dados', 'ImportPlan', 'ImportPlanRequest'],
  ['post', '/v1/import-runs', 'dados', 'ImportRun', 'ImportRequest'],
  ['get', '/v1/import-runs/{id}', 'dados', 'ImportRun'],
  ['get', '/v1/indexes/{id}', 'dados', 'IndexDefinition'],
  ['get', '/v1/pipelines/{id}/versions/{version}', 'transformacao', 'PipelineVersion'],
  // Jobs (DAT-62), owner Transformation. DTOs own and additives.
  ['get', '/v1/jobs', 'transformacao', 'JobPage'],
  ['post', '/v1/jobs', 'transformacao', 'Job', 'JobCreateRequest'],
  ['get', '/v1/jobs/{id}', 'transformacao', 'Job'],
  ['put', '/v1/jobs/{id}', 'transformacao', 'Job', 'JobCreateRequest'],
  ['delete', '/v1/jobs/{id}', 'transformacao', 'Job'],
  ['post', '/v1/jobs/{id}/runs', 'transformacao', 'JobRun', 'JobRunStartRequest'],
  ['post', '/v1/jobs/{id}/runs/{runId}/repair', 'transformacao', 'JobRun', 'JobRunRepairRequest'],
  ['post', '/v1/jobs/{id}/runs/{runId}/cancel', 'transformacao', 'JobRun', 'JobCommand'],
  ['get', '/v1/jobs/{id}/runs', 'transformacao', 'JobRunPage'],
  ['get', '/v1/jobs/{id}/runs/{runId}', 'transformacao', 'JobRun'],
  ['post', '/v1/jobs/{id}/pause', 'transformacao', 'Job', 'JobCommand'],
  ['post', '/v1/jobs/{id}/resume', 'transformacao', 'Job', 'JobCommand'],
  ['get', '/v1/queries', 'transformacao', 'SavedQueryPage'],
  ['put', '/v1/queries/{id}/tags', 'transformacao', 'AssetTags', 'AssetTagsRequest'],
  ['put', '/v1/dashboards/{id}/tags', 'aplicacoes', 'AssetTags', 'AssetTagsRequest'],
  ['get', '/v1/pipelines', 'transformacao', 'PipelinePage'],
  ['get', '/v1/pipelines/{id}/runs', 'transformacao', 'PipelineRunPage'],
  ['post', '/v1/pipelines', 'transformacao', 'PipelineVersion', 'PipelineDraftRequest'],
  ['post', '/v1/pipelines/{id}/versions', 'transformacao', 'PipelineVersion', 'PipelineDraftRequest'],
  ['post', '/v1/pipelines/{id}/versions/{version}', 'transformacao', 'PipelineVersion', 'PipelineDraftRequest'],
  ['post', '/v1/pipelines/{id}/versions/{version}/publish', 'transformacao', 'PipelineVersion'],
  ['post', '/v1/pipelines/{id}/executions', 'transformacao', 'PipelineExecution', 'PipelineStartRequest'],
  ['get', '/v1/pipelines/executions/{id}', 'transformacao', 'PipelineExecution'],
  ['post', '/v1/pipelines/executions/{id}/advance', 'transformacao', 'PipelineExecution', 'PipelineAdvanceRequest'],
  ['get', '/v1/queries/{id}', 'transformacao', 'SavedQuery'],
  ['post', '/v1/queries', 'transformacao', 'Run', 'QueryRequest'],
  ['post', '/v1/queries:save', 'transformacao', 'SavedQuery', 'SavedQueryRequest'],
  ['post', '/v1/queries/{id}/versions', 'transformacao', 'SavedQuery', 'SavedQueryRequest'],
  ...notebookEndpoints,
  ...collaborationEndpoints,
  ['get', '/v1/object-interfaces', 'ontologia', 'ObjectInterfacePage'],
  ['post', '/v1/object-interfaces', 'ontologia', 'ObjectInterface', 'ObjectInterfaceRequest'],
  ['get', '/v1/object-interfaces/{id}', 'ontologia', 'ObjectInterface'],
  ['post', '/v1/object-interfaces/{id}/lifecycle', 'ontologia', 'ObjectInterface', 'InterfaceLifecycleCommand'],
  ['post', '/v1/object-interfaces/{id}/versions', 'ontologia', 'ObjectInterface', 'ObjectInterfaceRequest'],
  ['post', '/v1/object-interfaces/{id}/query', 'ontologia', 'InterfaceObjectPage', 'InterfaceQueryRequest'],
  ['get', '/v1/object-interfaces/{id}/objects/{objectId}/links/{link}', 'ontologia', 'ObjectRelationList'],
  ['post', '/v1/interface-action-proposals', 'acoes', 'ActionProposal', 'InterfaceActionProposalRequest'],
  ['get', '/v1/value-types', 'ontologia', 'ValueTypePage'],
  ['post', '/v1/value-types', 'ontologia', 'ValueType', 'ValueTypeRequest'],
  ['get', '/v1/value-types/{id}', 'ontologia', 'ValueType'],
  ['post', '/v1/value-types/{id}/versions', 'ontologia', 'ValueType', 'ValueTypeRequest'],
  ['get', '/v1/shared-properties', 'ontologia', 'SharedPropertyPage'],
  ['post', '/v1/shared-properties', 'ontologia', 'SharedProperty', 'SharedPropertyRequest'],
  ['get', '/v1/shared-properties/{id}', 'ontologia', 'SharedProperty'],
  ['post', '/v1/shared-properties/{id}/versions', 'ontologia', 'SharedProperty', 'SharedPropertyRequest'],
  ['get', '/v1/object-types/{id}/view-layout', 'aplicacoes', 'ObjectViewLayout'],
  ['post', '/v1/object-types/{id}/view-layout/versions', 'aplicacoes', 'ObjectViewLayout', 'ObjectViewLayoutRequest'],
  ['post', '/v1/object-types/{id}/writeback', 'ontologia', 'ObjectTypeVersion', 'ObjectWritebackRequest'],
  ['get', '/v1/object-types/{id}/writeback', 'ontologia', 'ObjectWritebackStatus'],
  ['post', '/v1/object-types/{id}/sync', 'ontologia', 'ObjectTypeVersion'],
  ['get', '/v1/ontology-health', 'ontologia', 'OntologyHealthReport'],
  ['get', '/v1/ontology-cleanup', 'ontologia', 'OntologyCleanupList'],
  ['post', '/v1/object-types', 'ontologia', 'ObjectTypeVersion', 'ObjectTypeRequest'],
  ['get', '/v1/object-type-groups', 'ontologia', 'ObjectTypeGroupList'],
  ['post', '/v1/object-type-groups', 'ontologia', 'ObjectTypeGroup', 'ObjectTypeGroupRequest'],
  ['get', '/v1/object-type-groups/{id}', 'ontologia', 'ObjectTypeGroup'],
  ['get', '/v1/object-types', 'ontologia', 'ObjectTypeList'],
  ['get', '/v1/object-types/{id}', 'ontologia', 'ObjectTypeDetail'],
  ['delete', '/v1/object-types/{id}', 'ontologia', 'ObjectTypeVersion'],
  ['get', '/v1/objects', 'ontologia', 'ObjectList'],
  ['post', '/v1/objects/{id}/time-series/{property}/query', 'ontologia', 'TimeSeriesPage', 'TimeSeriesQuery'],
  ['get', '/v1/objects/{id}/relations', 'ontologia', 'ObjectRelationList'],
  ['post', '/v1/object-types/{id}/versions', 'ontologia', 'ObjectTypeVersion', 'ObjectTypeRequest'],
  ['get', '/v1/object-types/{id}/versions/{version}', 'ontologia', 'ObjectTypeVersion'],
  ['get', '/v1/objects/{id}', 'ontologia', 'ObjectRecord'],
  ['post', '/v1/objects:query', 'ontologia', 'ObjectPage', 'ObjectQuery'],
  ['post', '/v1/objects:graph', 'ontologia', 'GraphPage', 'GraphQuery'],
  ['post', '/v1/objects:geo', 'ontologia', 'ObjectPage', 'GeoQuery'],
  ['get', '/v1/relations/{id}', 'ontologia', 'Relation'],
  ['post', '/v1/action-definitions/{id}/lifecycle', 'acoes', 'ActionDefinition', 'ActionLifecycleCommand'],
  ['get', '/v1/action-definitions/{id}', 'acoes', 'ActionDefinition'],
  ['get', '/v1/action-definitions/{id}/location', 'acoes', 'ActionLocation'],
  ['put', '/v1/action-definitions/{id}/location', 'acoes', 'ActionLocation', 'ActionLocationRequest'],
  // Notification destinations: configuration and secrets never return in response.
  ['get', '/v1/notification-destinations', 'acoes', 'NotificationDestinationPage'],
  ['post', '/v1/notification-destinations', 'acoes', 'NotificationDestination', 'NotificationDestinationCreate'],
  ['get', '/v1/notification-destinations/{id}', 'acoes', 'NotificationDestination'],
  ['put', '/v1/notification-destinations/{id}', 'acoes', 'NotificationDestination', 'NotificationDestinationUpdate'],
  ['delete', '/v1/notification-destinations/{id}', 'acoes', 'NotificationDestination'],
  ['post', '/v1/notification-destinations/{id}/test', 'acoes', 'NotificationDelivery'],
  ['post', '/v1/notification-deliveries', 'acoes', 'NotificationDelivery', 'NotificationDeliveryRequest'],
  ['get', '/v1/notification-deliveries/{id}', 'acoes', 'NotificationDelivery'],
  ['get', '/v1/action-definitions', 'acoes', 'ActionDefinitionPage'],
  ['post', '/v1/action-definitions', 'acoes', 'ActionDefinition', 'ActionDefinitionRequest'],
  ['get', '/v1/action-proposals', 'acoes', 'ActionProposalPage'],
  ['get', '/v1/approvals', 'acoes', 'ApprovalPage'],
  ['post', '/v1/action-proposals', 'acoes', 'ActionProposal', 'ActionProposalRequest'],
  ['post', '/v1/action-proposals/{id}/approval', 'acoes', 'Approval', 'ApprovalRequest'],
  ['post', '/v1/action-invocations', 'acoes', 'ActionInvocation', 'ActionInvocationRequest'],
  ['get', '/v1/action-invocations', 'acoes', 'ActionExecutionPage'],
  ['get', '/v1/action-invocations/{id}', 'acoes', 'ActionInvocation'],
  ['post', '/v1/action-effects/{id}/resend', 'acoes', 'ActionEffectReceipt'],
  ['post', '/v1/action-proposals/{id}/lifecycle', 'acoes', 'ActionProposal', 'ProposalLifecycleCommand'],
  ['get', '/v1/action-proposals/{id}', 'acoes', 'ActionProposal'],
  ['get', '/v1/approvals/{id}', 'acoes', 'Approval'],
  ['get', '/v1/writebacks/{id}', 'acoes', 'Writeback'],
  ['get', '/v1/automations/{id}', 'acoes', 'Automation'],
  // SQL Alerts (DAT-64), Owner Actions. Evaluation and agenda belong to platform/alerts.
  ['get', '/v1/alerts', 'acoes', 'AlertPage'],
  ['post', '/v1/alerts', 'acoes', 'Alert', 'AlertRequest'],
  ['get', '/v1/alerts/{id}', 'acoes', 'Alert'],
  ['post', '/v1/alerts:preview', 'acoes', 'Run', 'AlertPreviewRequest'],
  ['get', '/v1/alerts/{id}/history', 'acoes', 'AlertHistoryPage'],
  // Run now: an immediate evaluation, registered in the history as scheduled ones (If-Match of the alert review).
  ['post', '/v1/alerts/{id}/evaluations', 'acoes', 'AlertHistory', 'AlertCommand'],
  ['post', '/v1/alerts/{id}/pause', 'acoes', 'Alert', 'AlertCommand'],
  ['post', '/v1/alerts/{id}/resume', 'acoes', 'Alert', 'AlertCommand'],
  // DAT-277: Edition (If-Match), editor and restore versions, Test condition. The legacy alert has been retired (DAT-248, E6-22).
  ['patch', '/v1/alerts/{id}', 'acoes', 'Alert', 'AlertUpdate'],
  ['get', '/v1/alerts/{id}/versions', 'acoes', 'AlertVersionPage'],
  ['post', '/v1/alerts/{id}/versions/{version}/restore', 'acoes', 'Alert', 'AlertCommand'],
  ['post', '/v1/alerts:test', 'acoes', 'AlertConditionResult', 'AlertConditionTest'],
  // Automate on objects (DAT-132), owner Actions. Evaluation and execution belong to platform/automate.
  ['get', '/v1/automate/automations', 'acoes', 'ObjectAutomationPage'],
  ['post', '/v1/automate/automations', 'acoes', 'ObjectAutomation', 'ObjectAutomationRequest'],
  ['get', '/v1/automate/automations/{id}', 'acoes', 'ObjectAutomation'],
  ['get', '/v1/automate/automations/{id}/runs', 'acoes', 'AutomationRunPage'],
  ['post', '/v1/automate/automations/{id}/pause', 'acoes', 'ObjectAutomation', 'AutomationCommand'],
  ['post', '/v1/automate/automations/{id}/resume', 'acoes', 'ObjectAutomation', 'AutomationCommand'],
  ['post', '/v1/automate/automations/{id}/archive', 'acoes', 'ObjectAutomation', 'AutomationCommand'],
  ['post', '/v1/automate/automations/{id}/restore', 'acoes', 'ObjectAutomation', 'AutomationCommand'],
  // Single Approval Box (DAT-136), owner Actions: Aggregate Reading; the decision goes to the owner of each origin.
  ['get', '/v1/approval-inbox', 'acoes', 'ApprovalInboxPage'],
  // Ontology Branches (DAT-131), owner Ontology.
  // Suggest ontology with Tess, owner Ontology: the request advances with each reading and ends in a normal branch.
  ['post', '/v1/ontology-suggestions', 'ontologia', 'OntologySuggestion', 'OntologySuggestionRequest'],
  ['get', '/v1/ontology-suggestions/{id}', 'ontologia', 'OntologySuggestion'],
  ['post', '/v1/ontology-suggestions/{id}/cancel', 'ontologia', 'OntologySuggestion'],
  ['get', '/v1/ontology-branches', 'ontologia', 'OntologyBranchPage'],
  ['post', '/v1/ontology-branches', 'ontologia', 'OntologyBranch', 'OntologyBranchRequest'],
  ['get', '/v1/ontology-branches/{id}', 'ontologia', 'OntologyBranch'],
  ['put', '/v1/ontology-branches/{id}/settings', 'ontologia', 'OntologyBranch', 'OntologyBranchSettingsRequest'],
  ['get', '/v1/ontology-branches/{id}/diff', 'ontologia', 'OntologyBranchDiff'],
  ['get', '/v1/ontology-branches/{id}/object-types', 'ontologia', 'ObjectTypeList'],
  ['get', '/v1/ontology-branches/{id}/object-types/{typeId}', 'ontologia', 'ObjectTypeDetail'],
  ['get', '/v1/ontology-branches/{id}/resources/{kind}/{resourceId}', 'ontologia', 'OntologyBranchResource'],
  ['put', '/v1/ontology-branches/{id}/resources/{kind}/{resourceId}', 'ontologia', 'OntologyBranchResource', 'OntologyBranchDraft'],
  ['delete', '/v1/ontology-branches/{id}/resources/{kind}/{resourceId}', 'ontologia', 'OntologyBranch'],
  ['post', '/v1/ontology-branches/{id}/preview', 'ontologia', 'OntologyBranchPreview', 'OntologyBranchPreviewRequest'],
  ['post', '/v1/ontology-branches/{id}/rebase', 'ontologia', 'OntologyBranch', 'OntologyBranchRebaseRequest'],
  ['post', '/v1/ontology-branches/{id}/proposal', 'ontologia', 'OntologyBranch', 'OntologyBranchProposalRequest'],
  ['post', '/v1/ontology-branches/{id}/reviews', 'ontologia', 'OntologyBranch', 'OntologyBranchReviewRequest'],
  ['get', '/v1/ontology-branches/{id}/activity', 'ontologia', 'OntologyBranchActivityPage'],
  ['post', '/v1/ontology-branches/{id}/activity', 'ontologia', 'OntologyBranchActivity', 'OntologyBranchCommentRequest'],
  ['post', '/v1/ontology-branches/{id}/merge', 'ontologia', 'OntologyBranchMergeReceipt'],
  ['post', '/v1/ontology-branches/{id}/discard', 'ontologia', 'OntologyBranch'],
  ['get', '/v1/apps/{id}', 'aplicacoes', 'Application'],
  ['get', '/v1/dashboards', 'aplicacoes', 'DashboardPage'],
  ['post', '/v1/dashboards', 'aplicacoes', 'DashboardVersion', 'DashboardDraftRequest'],
  ['get', '/v1/dashboards/{id}', 'aplicacoes', 'DashboardVersion'],
  ['patch', '/v1/dashboards/{id}', 'aplicacoes', 'DashboardVersion', 'DashboardRenameRequest'],
  ['delete', '/v1/dashboards/{id}', 'aplicacoes', 'DashboardVersion'],
  ['get', '/v1/dashboards/{id}/draft', 'aplicacoes', 'DashboardVersion'],
  ['post', '/v1/dashboards/{id}/draft', 'aplicacoes', 'DashboardVersion', 'DashboardDraftRequest'],
  ['post', '/v1/dashboards/{id}/publish', 'aplicacoes', 'DashboardVersion'],
  ['post', '/v1/dashboards/{id}/discard', 'aplicacoes', 'DashboardVersion'],
  ['post', '/v1/dashboards/{id}/unpublish', 'aplicacoes', 'DashboardVersion'],
  ['get', '/v1/dashboards/{id}/schedules', 'aplicacoes', 'DashboardSchedulePage'],
  ['post', '/v1/dashboards/{id}/schedules', 'aplicacoes', 'DashboardSchedule', 'DashboardScheduleRequest'],
  ['delete', '/v1/dashboards/{id}/schedules', 'aplicacoes', 'DashboardSchedule'],
  ['post', '/v1/dashboards/{id}/schedules/pause', 'aplicacoes', 'DashboardSchedule', 'DashboardScheduleCommand'],
  ['post', '/v1/dashboards/{id}/schedules/resume', 'aplicacoes', 'DashboardSchedule', 'DashboardScheduleCommand'],
  // R4A (DSH-18): Schedule edit (cron, spindle, subscribers and subject) and Subscribe/Unsubscribe from whom only reads the dashboard (Can view).
  ['put', '/v1/dashboards/{id}/schedules', 'aplicacoes', 'DashboardSchedule', 'DashboardScheduleRequest'],
  ['post', '/v1/dashboards/{id}/schedules/subscribe', 'aplicacoes', 'DashboardSchedule', 'DashboardScheduleCommand'],
  ['post', '/v1/dashboards/{id}/schedules/unsubscribe', 'aplicacoes', 'DashboardSchedule', 'DashboardScheduleCommand'],
  ['get', '/v1/dashboards/{id}/versions/{version}', 'aplicacoes', 'DashboardVersion'],
  ['post', '/v1/dashboards/{id}/widgets/{widgetId}/runs', 'aplicacoes', 'AppWidgetRun', 'AppWidgetRunRequest'],
  ['post', '/v1/dashboards/{id}/widgets/{widgetId}:read', 'aplicacoes', 'DashboardWidgetPage', 'AppWidgetReadRequest'],
  ['get', '/v1/apps', 'aplicacoes', 'ApplicationPage'],
  ['post', '/v1/apps', 'aplicacoes', 'ApplicationVersion', 'AppDraftRequest'],
  ['get', '/v1/apps/{id}/draft', 'aplicacoes', 'ApplicationVersion'],
  ['post', '/v1/apps/{id}/draft', 'aplicacoes', 'ApplicationVersion', 'AppDraftRequest'],
  ['post', '/v1/apps/{id}/publish', 'aplicacoes', 'ApplicationVersion'],
  ['get', '/v1/apps/{id}/versions/{version}', 'aplicacoes', 'ApplicationVersion'],
  ['post', '/v1/apps/{id}/widgets/{widgetId}:read', 'aplicacoes', 'AppWidgetPage', 'AppWidgetReadRequest'],
  ['post', '/v1/apps/{id}/widgets/{widgetId}/runs', 'aplicacoes', 'AppWidgetRun', 'AppWidgetRunRequest'],
  ['get', '/v1/graph-views/{id}', 'aplicacoes', 'GraphView'],
  ['get', '/v1/metrics/{id}', 'aplicacoes', 'SemanticMetric'],
  ['get', '/v1/oauth-clients/{id}', 'aplicacoes', 'OAuthClient'],
  ['get', '/v1/api-credentials/{id}', 'aplicacoes', 'ApiCredential'],
  ['get', '/v1/webhooks/{id}', 'aplicacoes', 'Webhook'],
  ['get', '/v1/webhook-deliveries/{id}', 'aplicacoes', 'WebhookDelivery'],
  ['post', '/v1/webhook-deliveries/{id}/replay', 'aplicacoes', 'WebhookDelivery', 'ReplayRequest'],
  ['get', '/v1/providers/{id}', 'tess', 'Provider'],
  ['post', '/v1/providers', 'tess', 'Provider', 'ProviderRequest'],
  ['post', '/v1/providers/{id}/revisions', 'tess', 'Provider', 'ProviderRequest'],
  ['post', '/v1/providers/{id}/test', 'tess', 'ProviderTestResult', 'ProviderTestRequest'],
  ['get', '/v1/models/{id}', 'tess', 'Model'],
  ['post', '/v1/models', 'tess', 'Model', 'ModelRequest'],
  ['post', '/v1/models/{id}/versions', 'tess', 'Model', 'ModelRequest'],
  ['get', '/v1/routing-policies/{id}', 'tess', 'RoutingPolicy'],
  ['post', '/v1/routing-policies', 'tess', 'RoutingPolicy', 'RoutingPolicyRequest'],
  ['post', '/v1/routing-policies/{id}/versions', 'tess', 'RoutingPolicy', 'RoutingPolicyRequest'],
  ['post', '/v1/routing-decisions', 'tess', 'RoutingDecision', 'RoutingRequest'],
  ['get', '/v1/conversations/{id}', 'tess', 'Conversation'],
  ['get', '/v1/agents/{id}', 'tess', 'Agent'],
  ['post', '/v1/agents/{id}/invocations', 'tess', 'ModelInvocation', 'AgentRequest'],
  ['get', '/v1/model-invocations/{id}', 'tess', 'ModelInvocation'],
  ['get', '/v1/tools/{id}', 'tess', 'ToolDefinition'],
  ['get', '/v1/tool-invocations/{id}', 'tess', 'ToolInvocation'],
  ['post', '/v1/evaluations', 'tess', 'Evaluation', 'EvaluationRequest'],
  ['get', '/v1/evaluations/{id}', 'tess', 'Evaluation'],
  ['get', '/v1/knowledge-chunks/{id}', 'tess', 'KnowledgeChunk'],
  ['post', '/v1/memories', 'tess', 'Memory', 'MemoryRequest'],
  ['post', '/v1/memories:recall', 'tess', 'MemoryPage', 'MemoryRecallRequest'],
  ['post', '/v1/memories/{id}/forget', 'tess', 'DeletionRequest', 'DeletionCommand'],
  ['get', '/v1/memories', 'tess', 'MemoryPage'],
  ['get', '/v1/memories/{id}', 'tess', 'Memory'],
  ['get', '/v1/memories/{id}/history', 'tess', 'MemoryHistory'],
  ['post', '/v1/memories/{id}/approve', 'tess', 'Memory', 'MemoryDecisionRequest'],
  ['post', '/v1/memories/{id}/reject', 'tess', 'Memory', 'MemoryDecisionRequest'],
  ['get', '/v1/improvements/{id}', 'tess', 'ImprovementProposal'],
  ['get', '/v1/experiments/{id}', 'tess', 'MlExperiment'],
  ['get', '/v1/installation', 'operacao', 'Installation'],
  ['get', '/v1/releases/{id}', 'operacao', 'SignedRelease'],
  ['get', '/v1/upgrades/{id}', 'operacao', 'UpgradePlan'],
  ['get', '/v1/backups/{id}', 'operacao', 'Backup'],
  ['get', '/v1/restore-plans/{id}', 'operacao', 'RestorePlan'],
  ['get', '/v1/metering/{id}', 'operacao', 'Metering'],
  ['get', '/v1/usage', 'operacao', 'UsageReport'],
];
const readPosts = new Set(['PolicyCheck', 'ObjectQuery', 'TimeSeriesQuery', 'GraphQuery', 'GeoQuery', 'MemoryRecallRequest', 'RoutingRequest', 'ProviderTestRequest', 'AppWidgetReadRequest', 'AlertConditionTest']);
export function openapi(schemas) {
  const paths = {};
  tessAssistantPaths(paths);
  for (const [method, path, group, output, input] of endpoints) {
    const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string', minLength: 1, maxLength: 128 } }));
    parameters.push({ $ref: '#/components/parameters/RequestId' });
    if (path.startsWith('/v1/metric-views') && ['put', 'delete'].includes(method)) parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if (output === 'MetricViewPage') parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }, { name: 'trashed', in: 'query', schema: { type: 'boolean', default: false }, description: 'DAT-248 (R6A): Only the metric views of the person who is in the trash (DELETE) for Restore.' });
    if (output === 'MetricView' && method === 'get') parameters.push({ $ref: '#/components/parameters/QueryVersion' });
    if (path.startsWith('/v1/notification-') && ['put','delete'].includes(method)) parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if (output === 'NotificationDestinationPage') parameters.push({name:'cursor',in:'query',schema:{type:'string',maxLength:36}},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:200,default:100}},{name:'usable',in:'query',schema:{type:'boolean',default:false},description:'R3B: Only the destinations that a person can use (Can use) for the alerts, jobs, schedules and signatures selector; any member of the workspace. Without it, the list is that of the notification administrator.'});
    if (['SavedQueryPage', 'DashboardPage'].includes(output)) parameters.push(
      { name: 'owner', in: 'query', schema: { type: 'string', enum: ['me'] } },
      { name: 'tag', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 64 }, description: 'Exact tag, sensitive to the box.' },
      { name: 'modifiedSince', in: 'query', schema: { type: 'string', format: 'date-time', pattern: 'Z$' }, description: 'Instante UTC inclusivo.' },
      { name: 'sort', in: 'query', schema: { type: 'string', enum: ['name', 'modified', 'created', 'relevance'], default: 'modified' }, description: 'increasing name; modified decreasing; created (created at) decreasing by creation; favorite relevance of the person, which it opened last (cent activity) and modification, with tie-off by ID.' },
      { name: 'q', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 128 }, description: 'Search: part of the name, without distinguishing capitals.' },
      { name: 'favorite', in: 'query', schema: { type: 'boolean', default: false }, description: 'Status › Favored: only the person\'s favorites.' },
      { name: 'shared', in: 'query', schema: { type: 'boolean', default: false }, description: 'Status › Shared with me: only what someone else shared with the person (policy rule with exact id, direct or per group).' },
      { name: 'popular', in: 'query', schema: { type: 'boolean', default: false }, description: 'Popular: only what someone from workspace has opened in the last 30 days, most seen first (the sort unmatched).' },
      { name: 'parentId', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 128 }, description: 'Location: Only what is in this Workspace folder or its subfolders; a folder that the person does not read gives an empty list.' });
    if (input === 'AssetTagsRequest') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if(method==='get'&&['/v1/action-definitions','/v1/action-definitions/{id}'].includes(path))parameters.push({name:'archived',in:'query',schema:{type:'boolean',default:false}});
    if(method==='get'&&path==='/v1/action-proposals')parameters.push({name:'archived',in:'query',schema:{type:'boolean',default:false}});
    // DAT-248 (ONT-17): Full view (default) or panel view (Map and Workshop) of the object type.
    if(['/v1/object-types/{id}/view-layout','/v1/object-types/{id}/view-layout/versions'].includes(path))parameters.push({name:'view',in:'query',schema:{type:'string',enum:['full','panel'],default:'full'},description:'full: object page; panel: Map and Workshop side panel. Each view has its own revisions.'});
    if(method==='get'&&path==='/v1/connectors')parameters.push({name:'archived',in:'query',schema:{type:'boolean',default:false}});
    if(method==='get'&&path==='/v1/object-interfaces')parameters.push({name:'archived',in:'query',schema:{type:'boolean',default:false}});
    if(method==='get'&&path==='/v1/automate/automations')parameters.push({name:'archived',in:'query',schema:{type:'boolean',default:false},description:'Only archived; visible to the current dono/admin with reading.'});
    if (['NamespaceMetadataRequest', 'TableMetadataRequest', 'TableColumnMetadataRequest'].includes(input)) parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if (output === 'PrincipalPage') parameters.push({ name: 'q', in: 'query', schema: { type: 'string', maxLength: 256 }, description: 'literal identifier substring or name, in the session workspace; up to 100 results, truncated informs cut.' });
    if (output === 'ItemPermissions') parameters[0].schema = { type: 'string', enum: ['file','notebook','query','app','alert','folder','dataset','schema','catalog','volume','compute_pool','tess_agent','notification_destination','job','pipeline','service_principal','object-type','discover'] };
    if (input === 'PermissionsRequest') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if (['JobPage', 'JobRunPage'].includes(output)) parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } });
    if (path.includes('/volumes')) {
      if (['VolumePage', 'VolumeEntryPage'].includes(output)) parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } });
      if (path.endsWith('/entries') || path.endsWith('/files')) parameters.push({ name: 'path', in: 'query', required: method === 'delete' || path.endsWith('/files'), schema: { type: 'string', maxLength: 1024 }, description: 'Path relative to volume; root listing is empty. No traversal, double percent-encoding or neighboring prefix.' });
      if (method === 'put' || method === 'delete') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
      // PATCH of the volume (name, owner): If-Match enters by the common rule of PATCH right below.
      if (method === 'patch') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    }
    parameters.push(...computeParameters(path));
    if(method==='get'&&path==='/v1/ai-gateway/registry')parameters.push({name:'q',in:'query',schema:{type:'string',maxLength:256}});
    if(method==='get'&&path==='/v1/playground/models')parameters.push(...['model','policy'].map(name=>({name,in:'query',schema:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}})));
    if (['put', 'delete'].includes(method) && path === '/v1/dashboards/{id}/schedules') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if (output === 'QueryHistoryPage') parameters.push(...queryHistoryParameters);
    if (output === 'UsageReport') parameters.push({ name: 'days', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 90, default: 30 }, description: 'How many days, ending today (UTC).' });
    if (output === 'DatasetHistoryPage') parameters.push(
      { name: 'cursor', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 512 }, description: 'Opaque position of the previous version; dataset reading is revalidated on each page.' },
      { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 }, description: 'Up to 200 versions, from the youngest to the oldest.' },
    );
    if (['ObjectTypeGroupList', 'ObjectTypeList', 'ObjectTypeDetail', 'ObjectList', 'ObjectRelationList'].includes(output)) parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } });
    if (output === 'ObjectTypeList') parameters.push({ name: 'q', in: 'query', schema: { type: 'string', maxLength: 256 }, description: 'Substring without box distinction in ID, display name, plural and description of authorized current version; empty lists all.' }, { name: 'group', in: 'query', schema: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' }, description: 'Group ID in current version; combined with q by E. Filters linked to cursor.' });
    if (output === 'ObjectList') parameters.push({ name: 'type', in: 'query', required: true, schema: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$' }, description: 'Type ID; uses current published version.' }, { name: 'q', in: 'query', schema: { type: 'string', maxLength: 256 }, description: 'Substring without box distinction or accent, only in the values of visible properties. Empty lists everything. The line policy and filter are valid before pagination.' });
    if (['ActionDefinitionPage', 'ActionProposalPage', 'ApprovalPage', 'AlertPage', 'AlertHistoryPage', 'ObjectAutomationPage', 'AutomationRunPage', 'ApprovalInboxPage', 'OntologyBranchPage', 'OntologyBranchActivityPage'].includes(output)) parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } });
    // DAT-277 (ALR-02/03/20): alert list filters and rating history.
    if (output === 'AlertPage') parameters.push(
      { name: 'type', in: 'query', schema: { type: 'string', enum: ['alert', 'legacy'] }, description: 'alert: SQL itself; legacy: legacy alert on query saves that the installation could not convert (E6-22). Without it, all.' },
      { name: 'owner', in: 'query', schema: { type: 'string', enum: ['me'] }, description: 'Owned by me.' },
      { name: 'modifiedSince', in: 'query', schema: { type: 'string', format: 'date-time', pattern: 'Z$' }, description: 'Inclusive UTC Instante of the latest edition (Modified this week, Last Modified).' },
      { name: 'status', in: 'query', schema: { type: 'string', pattern: '^(not_run|unknown|ok|triggered|error)(,(not_run|unknown|ok|triggered|error)){0,4}$' }, description: 'Comma-separated states: not_run (never evaluated), unknown (without result yet), ok, triggered, error.' },
      // R2A (ALR-03): Location filter, such as Queries.
      { name: 'parentId', in: 'query', schema: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' }, description: 'Location: Only alerts stored in this Workspace folder or in the subfolders. Folder that the person does not read gives an empty list.' });
    if (output === 'AlertHistoryPage') parameters.push(
      { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'ok', 'triggered', 'error'] } },
      { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time', pattern: 'Z$' }, description: 'Evaluations scheduled from this instant (including).' },
      { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time', pattern: 'Z$' }, description: 'Evaluations scheduled until this moment (including).' });
    // Warning Editing (DAT-277): PATCH with If-Match (common rule below) and Idempotency-Key, such as alert commands.
    if (method === 'patch' && path === '/v1/alerts/{id}') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    if (output === 'AlertVersionPage') parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } });
    if (output === 'ActionExecutionPage') parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
      { name: 'action', in: 'query', schema: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' }, description: 'Only executions of this type of action (Log). Requires reading the action.' },
      { name: 'object', in: 'query', schema: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' }, description: 'Only executions that have changed this object (historical editions). Requires reading the object.' },
      { name: 'type', in: 'query', schema: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$' }, description: 'Only executions that have changed objects of this type (Usage of the type).' },
      { name: 'proposal', in: 'query', schema: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' }, description: 'The implementation of this proposal has already been implemented.' },
      { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time', pattern: 'Z$' }, description: 'Inclusive UTC instante; only executions applied from it.' });
    if (output === 'ApprovalInboxPage') parameters.push(
      { name: 'origin', in: 'query', schema: { type: 'string', enum: ['action', 'memory'] }, description: 'No filter: all the origins this session can see.' },
      { name: 'state', in: 'query', schema: { type: 'string', enum: ['pending', 'approved', 'rejected'], default: 'pending' }, description: 'hanging: only what ESTA human session can decide now (permit of each owner). approved/rejected: visible history. Counters always talk about the pending.' });
    if (output === 'ActionProposalPage') parameters.push(
      { name: 'state', in: 'query', schema: { type: 'string', enum: ['pending', 'preview', 'approved', 'rejected', 'expired', 'invalidated'] }, description: 'No filter: visible history. hanging (alias preview) without mine=true: only current proposals that this human session can approve, with four eyes and preview/readSet reading. The other states use the effective state, including maturity.' },
      { name: 'mine', in: 'query', schema: { type: 'boolean', default: false }, description: 'Only proposals originated by the subject of the session, including via Tess. With state=pending/preview, includes the own pending even when four eyes prevents self-approval. Never expands reading.' });
    if (['ApplicationPage', 'DashboardPage'].includes(output)) parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } });
    if (['SearchPage', 'ResultPage', 'ConnectorPage', 'ActivityPage', 'FeedbackPage', 'CatalogPage', 'CatalogSchemaPage', 'TablePage', 'DroppedTablePage', 'IngestionPage', 'SavedQueryPage', 'RunPage', 'PipelinePage', 'PipelineRunPage'].includes(output)) parameters.push({ $ref: '#/components/parameters/Cursor' }, ...(['PipelinePage', 'PipelineRunPage'].includes(output) ? [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }] : [{ $ref: '#/components/parameters/Limit' }]));
    // Optional order and filters of reading result (DAT-32); without them is worth the natural order. Additive added.
    if (output === 'ResultPage') parameters.push({ $ref: '#/components/parameters/Order' }, { $ref: '#/components/parameters/Filter' });
    if (output === 'DatasetInsights') parameters.push({name:'catalog',in:'query',schema:{type:'string',minLength:1,maxLength:120},description:'Public name or canonical catalog ID for unambiguating homonymous datasets. SELECT and current bindings are required.'});
    // Optional version of the saved query (DAT-39); without it the route returns the current version. Additive added.
    if (output === 'SavedQuery' && method === 'get') parameters.push({ $ref: '#/components/parameters/QueryVersion' });
    // Optional search text (DAT-30); without it the route lists the authorized set. Additive added, without breaking customers.
    if (path === '/v1/folders/{id}/export') { parameters.push({name:'format',in:'query',required:true,schema:{type:'string',enum:['dbc','source-zip','html-zip']}}); }
    if (output === 'SearchPage') parameters.push(
      {$ref:'#/components/parameters/Query'},
      {name:'types',in:'query',schema:{type:'string',maxLength:4096},description:'Comma-separated types: table, schema, catalog, query, dashboard, alert, job, notebook, volume, folder, object-type, action-type.'},
      {name:'type',in:'query',schema:{type:'string'},description:'Single type, additive alias types.'},
      {name:'tag',in:'query',style:'form',explode:true,schema:{type:'array',maxItems:50,items:{type:'string',minLength:1,maxLength:513}},description:'Repeatable; key or chave:valor. All tags need to match the current metadata.'},
      {name:'certification',in:'query',schema:{type:'string',enum:['certified','deprecated']}},
      {name:'catalog',in:'query',schema:{type:'string',maxLength:120},description:'Table catalog.'},
      {name:'schema',in:'query',schema:{type:'string',maxLength:241},description:'Table schema, simple or catalog.schema.'},
      {name:'domain',in:'query',schema:{type:'string',minLength:1,maxLength:256},description:'Object domain by domain tag (domain with value, or domain:X key or domain=X), the same Discover rule.'},
      {name:'location',in:'query',schema:{type:'string',minLength:1,maxLength:241,pattern:'^[A-Za-z_][A-Za-z0-9_]{0,119}(\\.[A-Za-z_][A-Za-z0-9_]{0,119})?$'},description:'Catalog or catalog.schema: only objects of Catalog within it (the very, schemas, tables and volumes).'},
      {name:'queryableOnly',in:'query',schema:{type:'boolean',default:false},description:'Only tables with authorized snapshot and at least one legible column; do not depend on the current state of the warehouse.'},
      {name:'owner',in:'query',schema:{type:'string'},description:'Owner ID or me for the session guy.'},
      {name:'owners',in:'query',style:'form',explode:true,schema:{type:'array',minItems:1,maxItems:20,items:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}},description:'OR of current owners (ID or me), with AND in relation to owner and other groups. Values are deduplicados/ordenados after solver me; do not separate by comma.'},
      {name:'certifications',in:'query',style:'form',explode:true,schema:{type:'array',minItems:1,maxItems:20,items:{type:'string',enum:['certified','deprecated']}},description:'OR of current certifications, with AND in relation to certification and other groups. The two options together do not include uncertified objects.'},
      {name:'domains',in:'query',style:'form',explode:true,schema:{type:'array',minItems:1,maxItems:20,items:{type:'string',minLength:1,maxLength:256}},description:'OR of current domains, including Discover; AND governed tags with domain and other groups. Repeat parameter without comma separation.'},
      {name:'locations',in:'query',style:'form',explode:true,schema:{type:'array',minItems:1,maxItems:20,items:{type:'string',minLength:1,maxLength:241,pattern:'^[A-Za-z_][A-Za-z0-9_]{0,119}(\\.[A-Za-z_][A-Za-z0-9_]{0,119})?$'}},description:'OR of catalogs or catalog.schema; AND with location and other groups. Uses the current canonical location and does not extend authorization.'},
      {name:'tagAny',in:'query',style:'form',explode:true,schema:{type:'array',minItems:1,maxItems:50,items:{type:'string',minLength:1,maxLength:1025}},description:'OR of current tags: key covers any value; chave:valor requires the exact value. Exclusively in this parameter, an inverted bar escapes dois-pontos or the slider itself. The first unexhausted dois-pontos separations chave/valor; Unknown or incomplete escape is 400. Each decoded part has up to 256 characters and does not accept NUL. AND with legacy tag (which continues to require all tags) and other groups. Cursor linked to decoded, deduplicated and ordered groups.'},
      ...['updatedAfter','updatedBefore'].map(name=>({name,in:'query',schema:{type:'string',format:'date-time'}})),
      {name:'mode',in:'query',schema:{type:'string',enum:['prefix','fulltext'],default:'fulltext'},description:'prefix serves the title prefix suggestion. The bar also accepts type:, owner:, tag: and certificationStatus:.'},
      {name:'sort',in:'query',schema:{type:'string',enum:['relevance','title','popularity'],default:'title'},description:'relevance prioritizes the recent person; popularity uses authorized succeeded Queries of the last 30 days. Budget of 100 pages (up to 20 thousand queries); if exceeded responds429, without partial ranking.'},
      {name:'scope',in:'query',schema:{type:'string',enum:['current','all'],default:'all'},description:'current restricts to the session workspace; all (default) includes catalogs of other workspaces linked to it in which the subject is an active member, each item by catalog policy. The server never accepts client workspace.'},
    );
    // Ingestion (DAT-38): File sending chooses connector and name by query; the list of receipts filters by connector.
    if (input === 'FileUpload') parameters.push({ $ref: '#/components/parameters/Connector' }, { $ref: '#/components/parameters/FileName' }, { $ref: '#/components/parameters/ContentSha256' });
    // Optional activity list filters (DAT-55): type (repeatable) and "seen since" (ISO).
    if (output === 'ActivityPage') parameters.push({ name: 'kind', in: 'query', style: 'form', explode: true, schema: { type: 'array', maxItems: schemas.ActivityItem.properties.kind.enum.length, items: schemas.ActivityItem.properties.kind }, description: 'Only items of these types; repeatable.' }, { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Only items with an instant equal to or after this (ISO 8601).' });
    if (output === 'IngestionPage') parameters.push({ $ref: '#/components/parameters/ConnectorFilter' });
    // Front lists (DAT-55): executions filter by status; queries only page.
    if(output==='RunListingPage')parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:200,default:25}},...['name','runAs','type','pipelineType','errorCode','status','runId','from','to'].map(name=>({name,in:'query',schema:{type:'string'},description:name==='from'?'Inclusive start; last 60 days pattern, no erasing history.':name==='to'?'Inclusive end; frozen window on the cursor.':undefined})));
    if(output==='RunListingItem')parameters.push({name:'kind',in:'query',schema:{type:'string',enum:['run','job-run','pipeline-execution','declarative-update']},description:'Disambiguation Different ledgers IDs; Kindless collision returns 409.'});
    if (method === 'post' && !readPosts.has(input)) {
      parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
      if (path.includes('{id}')) parameters.push({ $ref: '#/components/parameters/IfMatch' });
    }
    if (input === 'MetricViewPreviewRequest') parameters.push({name:'If-Match', in:'header', required:false,
      schema:{type:'string',pattern:'^"[1-9][0-9]{0,8}"$'}, description:'Current quotation marks revision: mandatory for existing view, omitted for new draft. Previous does not save or publish the definition.'});
    if (['put', 'delete'].includes(method) && path === '/v1/jobs/{id}') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if (['FolderPage', 'TrashPage', 'SharedWithMePage'].includes(output)) parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } });
    if (path === '/v1/tables/{catalog}/{schema}/{table}' && method === 'delete') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if (method === 'patch' || ['/v1/folders/{id}', '/v1/dashboards/{id}'].includes(path) && method === 'delete') parameters.push({ $ref: '#/components/parameters/IfMatch' });
    const code = method === 'get' || method === 'put' || method === 'patch' || path.endsWith('/restore') || path.endsWith('/trash') || /^\/v1\/discover\/pages\/\{id\}\/(un)?publish$/.test(path) || (path === '/v1/jobs/{id}' || path === '/v1/metric-views/{id}') && method === 'delete' || /\/jobs\/\{id\}\/(pause|resume)$/.test(path) || path.endsWith('/runs/{runId}/cancel') || readPosts.has(input) ? '200' : method === 'delete' ? '204' : ['NotificationDelivery','JobRun', 'Run', 'RunListingItem', 'PipelineExecution', 'ModelInvocation', 'ImportRun', 'Evaluation', 'DeletionRequest', 'ActionInvocation', 'IngestionReceipt', 'OntologyFunctionExecution'].includes(output) ? '202' : '201';
    const responses = { [code]: { description: 'Authorized output; F0 publishes the specification without implemented endpoint.', headers: { ETag: { description: 'Opaque quotation mark revision for If-Match.', schema: { type: 'string' } } }, content: { 'application/json': { schema: r(output) } } } };
    if (input === 'MediaExtractionRequest') { responses['202'] = { ...responses['201'], description: 'Extraction accepted; see the monitor indicated in Location.', headers: { Location: { description: 'URI of the extraction status.', schema: { type: 'string', format: 'uri-reference' } } }, links: { status: { operationId:'get__v1_objects_id_properties_property_extractions_extractionId_', parameters:{id:'$request.path.id',property:'$request.path.property',extractionId:'$response.body#/id'} } } }; delete responses['201']; }
    if (['MediaExtractionPage','MediaExtractionSegmentPage'].includes(output)) parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100,default:50}});
    if (output === 'MediaExtractionSegmentPage') parameters.push({name:'q',in:'query',schema:{type:'string',maxLength:256},description:'Literally searching within the authorized segments of this extraction.'});
    if (code === '202') {
      const monitor = endpoints.find(([verb, route, , schema]) => verb === 'get' && (schema === output || output === 'Run' && schema === 'RunListingItem') && (route.endsWith('/{id}') || output === 'JobRun' && route.endsWith('/{runId}')));
      if (!monitor) throw new Error(`Response202 without monitor: ${output}`);
      responses[code].headers.Location = { description: `Required: URI authorized from the ${monitor[1]} monitor. Query returns the same schema in updated state.`, schema: { type: 'string', format: 'uri-reference' } };
      responses[code].links = { status: { operationId: `get_${monitor[1].replace(/[^a-zA-Z0-9]+/g, '_')}`, parameters: { id: '$response.body#/ref/id' } } };
      if (output === 'JobRun') responses[code].links.status.parameters = { id: '$response.body#/job/id', runId: '$response.body#/ref/id' };
      if (output === 'Run' && input === 'ConnectorStartRequest') responses[code].description = 'Execution of the SQL or OData connector admitted; refer to the run specified in Location.';
      if (output === 'NotificationDelivery') responses[code].links.status.parameters = { id: '$response.body#/id' };
    }
    // DAT-25: Additive synchronous response. The broad exclusion 202/DeletionRequest remains specified for F3.
    if (path === '/v1/memories/{id}/forget') responses['200'] = { description: 'Deleted text and history in transaction; tombstone in the ledger external to backup.', content: { 'application/json': { schema: r('MemoryForgetReceipt') } } };
    // Sample table (DAT-55): GET returning 202 with the driver's driver's run (monitor location); lines exit in GET /v1/results/{run id}?limit=N. `limit` from 1 to 100.
    if (path.endsWith('/sample')) {
      responses['202'] = { description: 'Sample run accepted; lines exit in GET /v1/results/{id run}.', headers: { ETag: { description: 'Opaque revision in run quotes.', schema: { type: 'string' } }, Location: { description: 'Required: URI of monitor /v1/runs/{id}.', schema: { type: 'string', format: 'uri-reference' } } }, content: { 'application/json': { schema: r(output) } }, links: { status: { operationId: 'get__v1_runs_id_', parameters: { id: '$response.body#/ref/id' } } } };
      delete responses['200'];
      parameters.push({ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 100 } });
    }
    if (path === '/v1/memories' && method === 'get') parameters.push(
      { name: 'scope', in: 'query', schema: { type: 'string', enum: ['personal', 'project', 'workspace', 'object'] } },
      { name: 'state', in: 'query', schema: { type: 'string', enum: ['active', 'pending', 'superseded'] } },
      { name: 'binding', in: 'query', schema: { type: 'string', maxLength: 128 } },
      { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } });
    if (method === 'delete' && path !== '/v1/jobs/{id}' && !path.startsWith('/v1/metric-views')) responses['204'] = { description: 'Removed (dempotent: removing what does not exist is also 204).' };
    if (path.startsWith('/v1/volumes/') && method === 'delete') responses['204'] = { description: 'Mutation authorized with Idempotency-Key and If-Match. Replay revalidated access; feature absent or without reading responds 404. Unempty directory answers 409; volume removes children and schedule post-commit physical cleaning.' };
    if (path === '/v1/dashboards/{id}' && method === 'delete') responses['204'] = { description: 'Application sent to the tombstone with ledger and audit; requires If-Match and exclusion permission. Absent, already deleted or without access answers 404.' };
    if (path === '/v1/assets/{id}/trash') responses['200'].description = 'Query or dashboard sent to the person\'s own Recycle Bin (back by POST /v1/trash/{id}/restore; exits for good by DELETE /v1/trash/{id}). Requires writing; optional If-Match. Folder is DELETE /v1/folders/{id}; without permission, protected or otherwise is 404.';
    if (path === '/v1/tables/{catalog}/{schema}/{table}' && method === 'delete') responses['204'] = { description: 'Deleted table (DROP TABLE): some of Catalog, Search and Sample Data; requires owner or MODIFY/manage, If-Match (Table GET Etag) and Idempotency-Key. Snapshots become inaccessible and return by POST /v1/dropped-tables/{id}/restore for 30 days; then they are cleaned in the background. Consultations, alerts, jobs and types that depended on it continue to exist and fail with table_not_found.' };
    if (path === '/v1/dropped-tables/{id}/restore') responses['200'].description = 'UNDROP: The table returns with the same name (409 if the name has already been taken by another table), versions and metadata. Only those who have deleted or owner within 30 days; out of this, 404.';
    if (path === '/v1/object-types/{id}' && method === 'delete') responses['204'] = { description: 'Deleted object type (DAT-111): Enters the ledger and goes away from the lists, search and Object Explorer; the source table continues in the Catalog. Requires If-Match (current version number, ETag of the version) and type deletion permission. Type used by action or by type of link (from him or other type pointing to him) responds 409 `revision_conflict` with `actions` e/ou `relations` in details. Absent, already excluded or without reading answers 404.' };
    // DAT-248 (ONT-04, ONT-05): source property base type and primary key exchange in a new version.
    if (path === '/v1/object-types/{id}/versions' && method === 'post') responses['201'].description = 'New version of the type (If-Match = current version, Idempotency-Key). DAT-248: the source property may have a different base type from the column when the conversion is secure (any simple value for text, integer for decimal or double, decimal for double or decimal, date for date and time, date and time for date or other spindle; the rest is 400); value that does not convert or edit user in the property is 422. Switching identifierProperty (Primary key) requires ownership of the text source or integer; with user edits, links, link types by key, saved lists, proposals, comments or automations saving the current ids is 409 with what depends and how many (message); empty or repeated key in source is 422. Accepts the exchange, the projection rebuilds objects with new ids in the same transaction.';
    // DAT-248 (ONT-11): "Sync now" of the type with manual synchronization. Saves the request in the outbox in the transaction; the projection worker reads the current snapshot of the sources.
    if (path === '/v1/object-types/{id}/sync') responses['201'].description = 'Requested sync (DAT-248): Projection worker rereads current snapshot of fonts of type. Requires type writing, If-Match (current version) and Idempotency-Key; returns current version. It is valid for manual and automatic synchronization.';
    if (path === '/v1/ontology-health') responses['200'].description = 'Health problems of the types that the person reads (DAT-248): synchronization failure, deleted source, column that has disappeared or changed, link without tipo-alvo, mandatory property without value, snapshot waiting manual synchronization, type without title, No description or no objects. Calculated at reading, no copy.';
    if (path === '/v1/ontology-cleanup') responses['200'].description = 'Cleaning candidates (DAT-248): type without objects, without links and without Action that uses it; valueless operational property in no object, outside of key, title, links, series, interfaces and Actions. Only types in which the person writes.';
    if (path === '/v1/trash/{id}' && method === 'delete') responses['204'] = { description: 'Root from the person\'s own trash (and what was inside) excluded for good: enters the ledger and never returns. Already excluded, from another person or non-existent is 404.' };
    if (path === '/v1/trash' && method === 'delete') responses['204'] = { description: 'Empty person\'s own trash (dempotent: empty trash is also 204). Items with more than 30 days leave alone in bootstrap.' };
    if (path === '/v1/folders/{id}' && method === 'delete') responses['204'] = { description: 'Own folder and descendants sent to the tombstone, with ledger and audit; content of preserved Queries. Requires If-Match and writing; protected folder is 403, content of other dono/conceito is 409, absent or without reading is 404.' };
    if (path === '/v1/action-definitions' && method === 'post') {
      // DAT-50: without If-Match creates v1; with If-Match "N" creates N+1. Only person in their own session.
      parameters.push({ name: 'If-Match', in: 'header', required: false, schema: { type: 'string', pattern: '^"[1-9][0-9]{0,8}"$' }, description: 'Optional. Absent: creates v1 (409 if action already exists). With the current version in quotes ("N"): creates N+1 (409 if current is not N).' });
      responses[code].description = 'Recorded definition (v1 or next version), per person only in own session; in v1 the creator receives the rules read, propose, approve and invoke the action. ETag = version number.';
      responses[code].headers.Location = { description: 'URI of definition: /v1/action-definitions/{id}.', schema: { type: 'string', format: 'uri-reference' } };
    }
    for (const status of [400, 401, 403, 404, 409, 422, 429, 503]) responses[status] = { $ref: '#/components/responses/Problem' };
    (paths[path] ??= {})[method] = { operationId: `${method}_${path.replace(/[^a-zA-Z0-9]+/g, '_')}`, tags: [group], summary: `${method.toUpperCase()} ${output}`, description: path.includes('/internal/') ? 'Internal interface: authorized service identity and verified run context. Never expose directly to browser.' : 'Tenant and workspace are derived from the session; all reference is revalidated. Status and receipts are produced by the server.', 'x-owner': group, 'x-implementation-status': 'specified', security: [{ [path.includes('/internal/') ? 'serviceBearer' : 'sessionBearer']: [] }], parameters, responses, ...(input ? { requestBody: { required: true, content: input === 'FileUpload' ? { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } : { 'application/json': { schema: r(input) } } } } : {}) };
    if(path==='/v1/action-definitions/{id}/lifecycle'){paths[path][method]['x-implementation-status']='implemented';paths[path][method].description='Arquiva/restaura immutable versions. If-Match/ETag of this operation use lifecycleRevision; expectedDefinitionVersion and GET ETag/ref.version use the published version. Live consumers and executable proposals block.';}
    if(path==='/v1/action-proposals/{id}/lifecycle'){
      const op=paths[path][method];op['x-implementation-status']='implemented';op.description='Arquiva/restaura proposed terminal without undoing changes. If-Match and ETag of this answer use archiveRevision; GET/ref.version continue the business review, checked by expectedProposalRevision.';
    }
    if (path === '/v1/notification-destinations/{id}' && method === 'delete') responses['204'] = { description: 'Destination logically excluded; empty body. Idempotent and historical receipt preserved.' };
    if (path === '/v1/folders/{id}/export') paths[path][method].responses['200'].content={'application/zip':{schema:{type:'string',format:'binary'}}};
    if (path.endsWith('/files') && path.startsWith('/v1/volumes/')) paths[path][method].responses['200'].content = { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } };
    if (path.includes('/volumes/') && path.includes('/parts/')) paths[path][method].requestBody = { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary', maxLength: 1048576 } } } };
    if (path === '/v1/ingestion-uploads/{id}/chunks/{offset}') paths[path][method].requestBody = { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary', maxLength: 524288 } } } };
    if(path==='/v1/folders/{id}/import') paths[path][method].requestBody.content['multipart/form-data']={schema:{type:'object',required:['file'],additionalProperties:false,properties:{file:{type:'string',format:'binary'}}}};
    if(path==='/v1/assets/{id}/clone'||path==='/v1/folders/{id}/import') paths[path][method].parameters=parameters.filter(p=>!p.$ref?.endsWith('/IfMatch'));
    if (output === 'WorkspaceFileVersionPage' || output === 'WorkspaceFileVersion') {
      paths[path][method]['x-implementation-status'] = 'implemented';
      delete responses['200'].headers.ETag;
    }
    if (output === 'WorkspaceFileVersionPage') {
      parameters.push(
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        { name: 'before', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 2147483647 }, description: 'Exclusive revision. Use nextBefore from the previous page.' },
      );
      responses['200'].description = 'Writing of file contents in descending order of revision without text. Rename or move can leave gaps in numbering. Reading requires current access to the file.';
    }
    if (output === 'WorkspaceFileVersion') {
      parameters.find(parameter => parameter.name === 'revision').schema = { type: 'integer', minimum: 1, maximum: 2147483647 };
      responses['200'].description = 'Unchangeable content of the requested revision. Missing revision, file in the trash bin or no current reading return 404.';
    }
    if(path==='/v1/files/{id}'&&method==='put'){responses['412']={$ref:'#/components/responses/Problem'};parameters.push({$ref:'#/components/parameters/IfMatch'});}
    if (['JobCommand','JobRunStartRequest'].includes(input)) paths[path][method].requestBody.required = false;
    if (path === '/v1/dashboards/{id}/schedules' && method === 'delete') responses['204'] = { description: 'Schedule removed with If-Match from the schedule and Idempotency-Key; authorized replay returns 204, missing or unread agenda returns 404.' };
    decorateExtensionOperation(method, path, paths[path][method]);
    registeredModelOperation(method,path,paths[path][method]);
    trackingOperation(method,path,paths[path][method]);
    featureOperation(method,path,paths[path][method]);
    documentAgentOperation(method,path,paths[path][method]);
    documentParsingOperation(method,path,paths[path][method]);
  }
  notebookPaths(paths);
  snippetPaths(paths);
  marketplacePaths(paths);
  openSharingPaths(paths);
  migrationProjectPaths(paths);
  visualPrepPaths(paths);
  collaborationPaths(paths);
  paths['/v1/compute-pools/{id}/sql']={post:{operationId:'post__v1_compute_pools_id_sql',tags:['transformacao'],'x-owner':'transformacao','x-protocol':'hive-server2-thrift-binary',summary:'HiveServer2 V6 HTTP',description:'Apache protocol TCLiservice. PAT revalidated to each RPC; scopes of canonical routes required by operation. SELECT governed on tables; without DDL or result without source. Ephemeral handles linked to identidade/credencial. SQL read only; there is no promise of idempotent replay of HS2 transport.',security:[{sessionBearer:[]},{jdbcPat:[]}],parameters:[{name:'id',in:'path',required:true,schema:{type:'string',maxLength:128}}],requestBody:{required:true,content:{'application/x-thrift':{schema:{type:'string',format:'binary',maxLength:1048576}}}},responses:{'200':{description:'TCLiservice response, including structured refusal SQLSTATE.',content:{'application/x-thrift':{schema:{type:'string',format:'binary',maxLength:1048576}}}},...Object.fromEntries([400,401,403,404,422,429,503].map(s=>[s,{$ref:'#/components/responses/Problem'}]))}}};
  tessPaths(paths);
  tessAgentsPaths(paths);
  agentStudioPaths(paths);
  tessGlobalPaths(paths);
  tessMcpPaths(paths);
  tessConnectorPaths(paths);
  semanticPaths(paths);
  logicPaths(paths);
  evaluationPaths(paths);
  return { openapi: '3.1.1', jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema', info: { title: 'Datacube — minimum contract v1', version: '1.0.0', description: 'F0 specification. Endpoint definitions alone do not indicate backend availability. See semantics.md for protocol requirements.' }, servers: [{ url: 'https://datacube.example.invalid', description: 'Synthetic address with no published service.' }], tags: [...new Set(endpoints.map(e => e[2]))].map(name => ({ name })), paths, components: { securitySchemes: { sharingRecipientActivation: { type: 'apiKey', in: 'query', name: 'ticket', description: 'Signed Open recipient activation ticket. POST consumes it once. GET neither consumes the ticket nor creates a session.' }, sharingFileTicket: { type: 'apiKey', in: 'query', name: 'ticket', description: 'Short-lived file access capability requiring no personal access token. Native credentials and permissions are revalidated on every use.' }, jdbcPat: { type: 'http', scheme: 'basic', description: 'For HS2 only, use token as the username and the personal access token as the password.' }, sessionBearer: { type: 'http', scheme: 'bearer', bearerFormat: 'OIDC access token' }, serviceBearer: { type: 'http', scheme: 'bearer', bearerFormat: 'Delegated short-lived service token' } }, schemas: Object.fromEntries(Object.keys(schemas).map(k => [k, r(k)])), parameters: { RequestId: { name: 'X-Request-Id', in: 'header', required: true, schema: { type: 'string', minLength: 1, maxLength: 128 } }, IdempotencyKey: { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 1, maxLength: 128 }, description: 'Scoped to tenant, subject, and operation. The receipt is retained for at least 24 hours. A different payload returns 409.' }, IfMatch: { name: 'If-Match', in: 'header', required: true, schema: { type: 'string', pattern: '^"[^" ]+"$' }, description: 'ETag of the revision read. A mismatch returns 409. Material changes require a new preview and approval.' }, Cursor: { name: 'cursor', in: 'query', schema: { type: 'string', maxLength: 2048 }, description: 'Opaque cursor bound to the tenant, policy, snapshot, filter, and sort order.' }, Limit: { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 100 } }, Order: { name: 'order', in: 'query', schema: { type: 'string', minLength: 3, maxLength: 160 }, description: 'Column and direction in `column:asc` or `column:desc` form, matching PageInfo.order. Only authorized columns are allowed. Forbidden and unknown columns receive the same response.' }, Filter: { name: 'filter', in: 'query', style: 'form', explode: true, schema: { type: 'array', maxItems: 4, items: { type: 'string', minLength: 5, maxLength: 512 } }, description: 'Predicate in `column~operator~value` form (eq, ne, lt, lte, gt, gte). Supply up to four predicates, combined with AND. Only authorized columns are allowed. The policy row filter applies first.' }, Connector: { name: 'connector', in: 'query', required: true, schema: { type: 'string', minLength: 1, maxLength: 128 }, description: 'File connector that receives the upload (DAT-38).' }, ConnectorFilter: { name: 'connector', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 128 }, description: 'Filter receipts by connector. By default, include all connectors the subject can read.' }, ContentSha256: { name: 'X-Content-SHA256', in: 'header', required: false, schema: { type: 'string', pattern: '^(sha256:)?[a-f0-9]{64}$' }, description: 'Optional SHA-256 digest computed by the sender. If it differs from the digest of the received body, the upload is rejected before any bytes are stored.' }, FileName: { name: 'name', in: 'query', required: true, schema: { type: 'string', minLength: 1, maxLength: 255 }, description: 'Display name of the file. The content signature determines the actual file type, regardless of extension.' }, QueryVersion: { name: 'version', in: 'query', schema: { type: 'string', pattern: '^[1-9][0-9]{0,9}$' }, description: 'Saved query version number. Defaults to the current version.' }, RunStatusFilter: { name: 'status', in: 'query', schema: { type: 'string', enum: ['accepted', 'queued', 'preparing', 'running', 'committing', 'succeeded', 'cancel_requested', 'failed', 'canceled', 'expired'] }, description: 'Filter runs by state. By default, include all runs the subject can read.' }, Query: { name: 'q', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 256 }, description: 'Optional search text. Only items the subject can read are eligible.' } }, responses: { Problem: { description: 'Redacted error response that excludes secrets and conceals inaccessible resources. A 429 response requires Retry-After.', headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 }, description: 'Seconds to wait before retrying after a quota or dependency error.' } }, content: { 'application/problem+json': { schema: r('Problem') } } } } } };
}
