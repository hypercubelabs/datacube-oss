// GERADO por sdk/scripts/generate.mjs a partir de contracts/v1/openapi.json. Não edite à mão.
// 1169 operações. `headers` lista só o que o OpenAPI documenta como obrigatório (Idempotency-Key, If-Match);
// o servidor pode exigir mais ou menos que isso: confira o módulo dono em platform/api/src/modules.

import type { AccessRequestDestinations, AccessRequestDestinationsRequest, AccessTokenCreate, AccessTokenCreated, AccessTokenPage, AccountFeatureHistory, AccountFeatureRequest, AccountFeatures, AccountRoleAssignment, AccountRoleList, AccountSummary, AccountWorkspace, AccountWorkspaceAdmin, AccountWorkspaceList, AccountWorkspaceRequest, ActionDefinition, ActionDefinitionPage, ActionDefinitionRequest, ActionEffectReceipt, ActionExecutionPage, ActionInvocation, ActionInvocationRequest, ActionLifecycleCommand, ActionLocation, ActionLocationRequest, ActionProcess, ActionProposal, ActionProposalPage, ActionProposalRequest, ActivityItem, ActivityPage, ActivityRequest, AgentRequest, AiGatewayUsagePage, AiSearchEndpoint, AiSearchEndpointCreateRequest, AiSearchEndpointPage, AiSearchEndpointQueryRequest, AiSearchEndpointUpdateRequest, AiUsageConnection, AiUsageConnectionPage, AiUsageConnectionRequest, AiUsageConnectionTest, Alert, AlertCommand, AlertConditionResult, AlertConditionTest, AlertHistory, AlertHistoryPage, AlertPage, AlertPreviewRequest, AlertRequest, AlertUpdate, AlertVersionPage, AnalysisAggregateQuery, AnalysisDraftRequest, AnalysisPathQuery, ApiCredential, AppDraftRequest, AppWidgetPage, AppWidgetReadRequest, AppWidgetRun, AppWidgetRunRequest, Application, ApplicationPage, ApplicationVersion, Approval, ApprovalInboxPage, ApprovalPage, ApprovalRequest, ArtifactManifest, AssetCloneRequest, AssetRequest, AssetTags, AssetTagsRequest, Attempt, AuditEvent, Automation, AutomationCommand, AutomationRunPage, Backup, BundleCreateRequest, BundleCreated, BundleDeployRequest, BundleDeployment, BundleDestroyRequest, BundleJobLink, BundleJobYaml, BundleResourceAdded, BundleResourceRequest, CancelRequest, Catalog, CatalogPage, CatalogRequest, CatalogSchema, CatalogSchemaPage, CatalogSchemaRequest, CatalogSecret, CatalogSecretPage, CatalogSecretRequest, CatalogWorkspaces, CatalogWorkspacesRequest, CertificationRequest, CheckpointRequirement, CheckpointRule, CheckpointRulePage, CheckpointRuleRequest, CheckpointTargetRequest, CleanRoom, CleanRoomAsset, CleanRoomAssetPage, CleanRoomAssetRequest, CleanRoomAutoApproval, CleanRoomAutoApprovalPage, CleanRoomAutoApprovalRequest, CleanRoomCollaborator, CleanRoomContext, CleanRoomCreateRequest, CleanRoomEventPage, CleanRoomInviteRequest, CleanRoomNotebook, CleanRoomNotebookCreateRequest, CleanRoomNotebookPage, CleanRoomNotebookReviewPage, CleanRoomNotebookVersion, CleanRoomNotebookVersionPage, CleanRoomNotebookVersionRequest, CleanRoomOwnerRequest, CleanRoomPage, CleanRoomReviewRequest, CleanRoomRun, CleanRoomRunOutputPage, CleanRoomRunOutputRows, CleanRoomRunPage, CleanRoomRunRequest, CleanRoomRunResult, CleanRoomUpdateRequest, CodingAgents, CommentRequest, CommentThread, CommentThreadPage, CommentThreadRequest, CommitReceipt, ComputeConnection, ComputePool, ComputePoolCreateRequest, ComputePoolOwnerRequest, ComputePoolPage, ComputePoolUpdateRequest, ComputeSizePage, ConnectorLifecycleCommand, ConnectorPage, ConnectorRequest, ConnectorSpec, ConnectorStartRequest, Conversation, ConversationCancelReceipt, ConversationCancelRequest, ConversationForgetReceipt, ConversationForkRequest, ConversationMessagePage, ConversationPatch, ConversationStepRequest, ConversationSummaryPage, CustomConnection, CustomConnectionPage, CustomConnectionRequest, CustomConnector, CustomConnectorPage, CustomConnectorRequest, CustomIngestionRequest, CustomOperation, CustomSchedule, CustomSchedulePage, CustomScheduleRequest, CustomSourceRequest, DashboardDraftRequest, DashboardPage, DashboardRenameRequest, DashboardSchedule, DashboardScheduleCommand, DashboardSchedulePage, DashboardScheduleRequest, DashboardVersion, DashboardWidgetPage, DataClassificationAutoTagging, DataClassificationAutoTaggingRequest, DataClassificationBatchRequest, DataClassificationCatalogPage, DataClassificationClassDetail, DataClassificationConfig, DataClassificationConfigRequest, DataClassificationDetection, DataClassificationResultPage, DataClassificationReviewRequest, DataClassificationScan, DataClassificationScanPage, DataClassificationScanRequest, DataClassificationSettings, DataClassificationSettingsRequest, DataClassifier, DataClassifierPage, DataClassifierPreview, DataClassifierRequest, DataPolicy, DataPolicyPage, DataPolicyRequest, DatabaseConnection, DatabaseConnectionPage, DatabaseConnectionPasswordRequest, DatabaseConnectionRequest, DatabaseConnectionUpdateRequest, DatabaseDriverPage, DatabaseIngestionRequest, DatabaseOperation, DatabaseSchedule, DatabaseSchedulePage, DatabaseScheduleRequest, DatabaseSchemaPage, DatabaseTablePage, DatabaseTestRequest, DatasetHistoryPage, DatasetInsights, DatasetVersion, DeclarativeCommand, DeclarativeEventPage, DeclarativeGraph, DeclarativePipeline, DeclarativePipelinePage, DeclarativePipelineRequest, DeclarativeUpdate, DeclarativeUpdatePage, DeclarativeUpdateRequest, DeletionCommand, DeletionRequest, DirectoryRequest, DiscoverDomainItem, DiscoverDomainPage, DiscoverDomainRequest, DiscoverKnowledgePage, DiscoverKnowledgePagePage, DiscoverKnowledgePageRequest, DiscoverOverview, DiscoverSettings, DiscoverSettingsRequest, Discovery, DocumentAgent, DocumentAgentCommand, DocumentAgentInput, DocumentAgentPage, DocumentAgentReply, DocumentAgentRequest, DocumentAgentSource, DocumentAgentSourceRequest, DocumentAgentSpec, DocumentAgentTracePage, DocumentAgentTraceStorage, DocumentAgentVersion, DocumentAgentVersionPage, DocumentParsingJob, DocumentParsingJobPage, DocumentParsingRequest, DomainEvent, DriftDecisionRequest, DroppedTablePage, EngineAdapter, EnginePage, Evaluation, EvaluationRequest, ExecutionRequest, ExecutionSpec, ExternalLineage, ExternalLineagePage, ExternalLineageRequest, ExternalLocation, ExternalLocationPage, ExternalLocationRequest, ExternalMetadata, ExternalMetadataPage, ExternalMetadataRequest, ExternalVolumeOperation, ExternalVolumeOperationRequest, FavoritesRecents, FeatureCommand, FeatureDefinition, FeaturePage, FeatureRequest, FeatureSource, FeatureSourceRequest, Feedback, FeedbackPage, FeedbackRequest, FileCommentThreadRequest, FileCreateRequest, FileExecuteRequest, FileExecution, FileSaveRequest, FolderPage, FolderRequest, ForecastList, ForecastRequest, ForecastRun, ForeignCatalog, ForeignCatalogPage, ForeignCatalogRequest, ForeignTable, ForeignTablePage, Function, FunctionPage, FunctionRequest, GatewayActivity, GatewayInvocationPage, GatewayModelCreated, GatewayModelDetail, GatewayModelRequest, GatewayRegistry, GitBranchCreateRequest, GitBranchPage, GitCheckoutRequest, GitCommitRequest, GitCredential, GitCredentialPage, GitCredentialRequest, GitCredentialUpdateRequest, GitFolder, GitFolderPage, GitFolderRequest, GitOperationResult, GitPullRequest, GitResetRequest, GovernedTag, GovernedTagDetail, GovernedTagPage, GovernedTagRequest, GraphView, GroupNesting, GroupNestingPage, HostedApp, HostedAppCreateRequest, HostedAppDeployment, HostedAppDeploymentPage, HostedAppDeploymentRequest, HostedAppLogPage, HostedAppPage, HostedAppResourcePage, HostedAppResourcesRequest, HostedAppTicket, HostedAppUserAuthorization, HostedAppUserAuthorizationRequest, HostedAppUserConsentRequest, HostedDataPolicy, HostedDataPolicyRequest, Idea, IdeaPage, IdeaRequest, IdeaUpdate, IdeaVoteCommand, ImportPlan, ImportPlanRequest, ImportRequest, ImportRun, ImprovementProposal, IndexDefinition, IngestionPage, IngestionReceipt, IngestionUpload, IngestionUploadRequest, Installation, InstallationUpdate, InstallationUpdateClaim, InstallationUpdateClaimRequest, InstallationUpdateRequest, InstallationUpdateTicket, InterfaceActionProposalRequest, InterfaceLifecycleCommand, InterfaceObjectPage, InterfaceQueryRequest, ItemPermissions, Job, JobCommand, JobCreateRequest, JobOutputTables, JobPage, JobRun, JobRunPage, JobRunRepairRequest, JobRunStartRequest, Justification, JustificationPage, JustificationRequest, KnowledgeChunk, Lakebase, LakebaseBranch, LakebaseBranchCreateRequest, LakebaseBranchPage, LakebaseCdfFeed, LakebaseCdfFeedCreateRequest, LakebaseCdfFeedPage, LakebaseCdfTablePage, LakebaseConnectionActivityHistory, LakebaseCredential, LakebaseCredentialRequest, LakebaseDataApiRows, LakebaseMetrics, LakebaseProject, LakebaseProjectCreateRequest, LakebaseProjectPage, LakebaseRestoreWindow, LakebaseRowWriteRequest, LakebaseRowWriteResult, LakebaseStatementRequest, LakebaseStatementResult, LakebaseTablePage, Lease, LineageGraph, LogicFunction, LogicFunctionDefinition, LogicFunctionPage, LogicProposalRequest, LogicProposalResult, LogicPublishRequest, LogicRun, LogicRunPage, LogicRunRequest, LogicVersion, LogicVersionPage, ManagedConnectorRegistry, ManagedOAuthAppRequest, ManagedOAuthResult, ManagedOAuthStart, ManagedOAuthStatus, MapDrawing, MapDrawingPage, MapDrawingRequest, MapRegion, MapRegionChunk, MapRegionPage, MapRegionRequest, MarketplaceAccess, MarketplaceAccessPage, MarketplaceAccessRequest, MarketplaceListing, MarketplaceListingPage, MarketplaceListingRequest, MarketplaceProvider, MarketplaceProviderPage, MarketplaceProviderRequest, Marking, MarkingApplied, MarkingCategory, MarkingCategoryPage, MarkingCategoryRequest, MarkingMemberRequest, MarkingOk, MarkingRemoveRequest, MarkingRequest, MediaExtraction, MediaExtractionPage, MediaExtractionRequest, MediaExtractionSegmentPage, Memory, MemoryDecisionRequest, MemoryForgetReceipt, MemoryHistory, MemoryPage, MemoryRecallRequest, MemoryRequest, MessageFeedbackRequest, Metastore, MetastoreUpdateRequest, Metering, MetricView, MetricViewPage, MetricViewPreviewRequest, MetricViewRequest, MigrationProject, MlExperiment, Model, ModelEndpoint, ModelInvocation, ModelPredictionRequest, ModelPredictionResult, ModelRequest, NamespaceMetadataRequest, NotebookAdvanceRequest, NotebookCreateRequest, NotebookDocument, NotebookExecuteRequest, NotebookExecution, NotebookOutputPage, NotebookReadResponse, NotebookSaveRequest, NotebookVersionPage, NotificationDelivery, NotificationDeliveryRequest, NotificationDestination, NotificationDestinationCreate, NotificationDestinationPage, NotificationDestinationUpdate, OAuthClient, ODataConnection, ODataConnectionPage, ODataConnectionPasswordRequest, ODataConnectionRequest, ODataIngestionRequest, ODataOperation, ODataSchedule, ODataSchedulePage, ODataScheduleRequest, ODataSchemaPage, ODataTablePage, ODataTestRequest, ObjectAggregateResult, ObjectAroundRequest, ObjectAroundResult, ObjectAutomation, ObjectAutomationPage, ObjectAutomationRequest, ObjectCertification, ObjectExploration, ObjectExplorationFolder, ObjectExplorationFolderPage, ObjectExplorationFolderRequest, ObjectExplorationPage, ObjectExplorationRequest, ObjectGeoRequest, ObjectGeoResponse, ObjectGraphRequest, ObjectGraphResponse, ObjectInterface, ObjectInterfacePage, ObjectInterfaceRequest, ObjectList, ObjectPage, ObjectPathResult, ObjectQuery, ObjectRecord, ObjectRelationList, ObjectStorageConnection, ObjectStorageConnectionPage, ObjectStorageConnectionRequest, ObjectStorageFetchRequest, ObjectStorageIngestRequest, ObjectStorageIngestion, ObjectStorageListRequest, ObjectStorageOperation, ObjectStorageSchedule, ObjectStorageSchedulePage, ObjectStorageScheduleRequest, ObjectStorageTestRequest, ObjectTagKeys, ObjectTags, ObjectTagsRequest, ObjectTypeDetail, ObjectTypeGroup, ObjectTypeGroupList, ObjectTypeGroupRequest, ObjectTypeList, ObjectTypeRequest, ObjectTypeVersion, ObjectViewLayout, ObjectViewLayoutRequest, ObjectWritebackRequest, ObjectWritebackStatus, OntologyBranch, OntologyBranchActivity, OntologyBranchActivityPage, OntologyBranchCommentRequest, OntologyBranchDiff, OntologyBranchDraft, OntologyBranchMergeReceipt, OntologyBranchPage, OntologyBranchPreview, OntologyBranchPreviewRequest, OntologyBranchProposalRequest, OntologyBranchRebaseRequest, OntologyBranchRequest, OntologyBranchResource, OntologyBranchReviewRequest, OntologyBranchSettingsRequest, OntologyCleanupList, OntologyFunction, OntologyFunctionCreate, OntologyFunctionDraft, OntologyFunctionDraftState, OntologyFunctionExecution, OntologyFunctionExecutionRequest, OntologyFunctionInsights, OntologyFunctionLifecycleRequest, OntologyFunctionPage, OntologyFunctionVersion, OntologyFunctionVersionPage, OntologyFunctionVersionRequest, OntologyHealthReport, OntologySuggestion, OntologySuggestionRequest, OpenSharingActivation, OpenSharingCatalog, OpenSharingCatalogPage, OpenSharingCatalogRequest, OpenSharingContext, OpenSharingDelivery, OpenSharingDeliveryRequest, OpenSharingModelAddRequest, OpenSharingModelAddResponse, OpenSharingModelMember, OpenSharingModelPage, OpenSharingModelReceivedPage, OpenSharingNotebookAddRequest, OpenSharingNotebookAddResponse, OpenSharingNotebookChangeResponse, OpenSharingNotebookCloneRequest, OpenSharingNotebookPage, OpenSharingNotebookPreview, OpenSharingNotebookReceivedPage, OpenSharingOidcPolicy, OpenSharingOidcPolicyRequest, OpenSharingOidcRecipientRequest, OpenSharingOpenRecipientRequest, OpenSharingProtocolFile, OpenSharingProtocolModelPage, OpenSharingProtocolNotebookPage, OpenSharingProtocolQuery, OpenSharingProtocolSchemaPage, OpenSharingProtocolSharePage, OpenSharingProtocolShareResponse, OpenSharingProtocolTablePage, OpenSharingProtocolVolumeEntryPage, OpenSharingProtocolVolumePage, OpenSharingProvider, OpenSharingProviderImportRequest, OpenSharingProviderPage, OpenSharingProviderProfileRequest, OpenSharingProviderSchemaPage, OpenSharingProviderSharePage, OpenSharingProviderTablePage, OpenSharingReceivedPage, OpenSharingRecipient, OpenSharingRecipientPage, OpenSharingRecipientRequest, OpenSharingRecipientRotateRequest, OpenSharingShare, OpenSharingSharePage, OpenSharingShareRequest, OpenSharingTable, OpenSharingTablePage, OpenSharingTableRows, OpenSharingVolumeAddRequest, OpenSharingVolumeAddResponse, OpenSharingVolumePage, OpenSharingVolumeReceivedPage, PartnerConnectCatalog, PartnerConnection, PartnerConnectionCreated, PartnerConnectionPage, PartnerConnectionRequest, PermissionsRequest, PipelineAdvanceRequest, PipelineDraftRequest, PipelineExecution, PipelinePage, PipelineRunPage, PipelineStartRequest, PipelineVersion, PlatformConfigField, PlatformConfigHistory, PlatformConfigPage, PlatformConfigRevokeRequest, PlatformConfigRollbackRequest, PlatformConfigSetRequest, PlaygroundModels, PlaygroundReply, PlaygroundRequest, PolicyCheck, PolicyDecision, PolicySqlPreview, PortableModelArtifact, Preferences, PreferencesRequest, PresenceList, PresenceRequest, PrincipalPage, PromotionPlan, ProposalLifecycleCommand, Provider, ProviderRequest, ProviderTestRequest, ProviderTestResult, QualityBatchRequest, QualityBatchResult, QualityHealthRequest, QualityHealthResponse, QualityIncident, QualityIncidentPage, QualityOverview, QualityProfileMetrics, QualityProfileMonitor, QualityProfileMonitorRequest, QualityProfileRefresh, QualityProfileRefreshPage, QualitySchemaMonitor, QualitySchemaMonitorRequest, QualitySchemaSummaryPage, QualityTableDetail, QueryHistoryPage, QueryProfile, QueryRequest, QuerySnippet, QuerySnippetPage, QuerySnippetRequest, QueryVersionPage, RegisteredModel, RegisteredModelCommand, RegisteredModelDetail, RegisteredModelEventPage, RegisteredModelPage, RegisteredModelRequest, RegisteredModelTracePage, RegisteredModelVersion, RegisteredModelVersionPage, RegisteredModelVersionRequest, Relation, ReplayRequest, ResourceMarkingPage, RestorePlan, ResultPage, RoutingDecision, RoutingPolicy, RoutingPolicyRequest, RoutingRequest, Run, RunListingItem, RunListingPage, RuntimeVersion, RuntimeVersionPage, SavedQuery, SavedQueryPage, SavedQueryRequest, Schedule, SearchPage, SecretScope, SecretScopeCreateRequest, SecretScopeKeyPage, SecretScopeKeyRequest, SecretScopeKeyResult, SecretScopePage, SemanticIndex, SemanticIndexPage, SemanticIndexRequest, SemanticMetric, SemanticSearch, SemanticSearchRequest, ServicePage, ServicePrincipal, ServicePrincipalCreate, ServicePrincipalPage, Session, SharedProperty, SharedPropertyPage, SharedPropertyRequest, SharedWithMePage, SignedRelease, Skill, SkillCommentRequest, SkillFileContent, SkillFilesRequest, SkillPage, SkillRequest, SnapshotCommit, SqlCommandRequest, SqlCommandResult, SqlMigrationAnalyze, SqlMigrationProject, SqlMigrationProjectDetail, SqlMigrationProjectPage, SqlMigrationProjectRequest, SqlMigrationReport, SqlMigrationSource, SqlMigrationUpload, StorageCredential, StorageCredentialPage, StorageCredentialRequest, StudioAgent, StudioAgentDefinition, StudioAgentPage, StudioAgentVersion, StudioAgentVersionPage, StudioMessageRequest, StudioSession, StudioSessionPage, StudioSessionRequest, StudioTurn, SyncedTable, SyncedTableCreateRequest, SyncedTablePage, SystemTableList, TableColumnMetadata, TableColumnMetadataRequest, TableDetail, TableMetadataRequest, TablePage, TagAutomation, TagAutomationDescribeRequest, TagAutomationDraft, TagAutomationDryRun, TagAutomationPage, TagAutomationRequest, TagAutomationRun, TessAgent, TessAgentBenchmarkCase, TessAgentBenchmarkEvaluation, TessAgentBenchmarkRequest, TessAgentBenchmarkRunRequest, TessAgentBenchmarks, TessAgentConversation, TessAgentConversationForgetReceipt, TessAgentConversationPage, TessAgentConversationRequest, TessAgentConversationSummaryPage, TessAgentDefinition, TessAgentFeedbackRequest, TessAgentHealth, TessAgentHealthDetail, TessAgentMessage, TessAgentMessageRequest, TessAgentMessageStatus, TessAgentPage, TessAgentResult, TessAgentSpec, TessAgentVersion, TessAssistantAccepted, TessAssistantResponse, TessAssistantResponsePage, TessAutomationDescribeRequest, TessCapabilityActivation, TessCapabilityActivationRequest, TessCapabilityProposal, TessCatalogAskRequest, TessCatalogDescribeRequest, TessConnection, TessConnectorAppRequest, TessConnectorEnabledRequest, TessConnectorList, TessConnectorSetting, TessConnectorSettingList, TessConnectorStart, TessConversationRequest, TessDashboardWidgetRequest, TessDefaultAgent, TessDocument, TessDocumentRequest, TessInvocation, TessInvocationCancelRequest, TessInvocationFinishNowRequest, TessInvocationReceipt, TessInvocationSteps, TessMcpCall, TessMcpCallDecisionRequest, TessMcpCallList, TessMcpConnection, TessMcpCredentialRequest, TessMcpReconcileRequest, TessMcpServer, TessMcpServerDetail, TessMcpServerList, TessMcpServerRequest, TessMcpServerStateRequest, TessMcpTool, TessMcpToolEnabledRequest, TessMcpToolReviewRequest, TessNotebookGenerateRequest, TessSqlExplainRequest, TessSqlFixRequest, TessSqlGenerateRequest, TimeSeriesPage, TimeSeriesQuery, ToolDefinition, ToolInvocation, TrackingArtifactDetail, TrackingBatch, TrackingExperiment, TrackingExperimentCommand, TrackingExperimentModels, TrackingExperimentPage, TrackingExperimentRequest, TrackingMetricPage, TrackingRegisterRequest, TrackingRun, TrackingRunCommand, TrackingRunDetail, TrackingRunPage, TrackingRunRequest, TrashPage, UpgradePlan, UploadCompleteRequest, UploadRequest, UsageBudget, UsageBudgetPage, UsageBudgetRequest, UsageReport, UserEvaluationCommand, UserEvaluationRun, UserEvaluationRunPage, UserEvaluationRunRequest, UserEvaluationSuite, UserEvaluationSuiteDefinition, UserEvaluationSuitePage, ValueType, ValueTypePage, ValueTypeRequest, Version, VersionRequest, VisualPrepCommand, VisualPrepHistory, VisualPrepHistoryCommand, VisualPrepHistoryItem, VisualPrepImportRequest, VisualPrepNotebook, VisualPrepPage, VisualPrepPreviewRequest, VisualPrepRecipe, VisualPrepRequest, Volume, VolumeEntry, VolumeEntryPage, VolumePage, VolumeRequest, VolumeUpdateRequest, VolumeUpload, Webhook, WebhookDelivery, WorkshopFunctionRunRequest, WorkshopProposalRequest, WorkspaceAsset, WorkspaceChangeRequest, WorkspaceEntry, WorkspaceFile, WorkspaceFileVersion, WorkspaceFileVersionPage, WorkspaceGroup, WorkspaceGroupCreate, WorkspaceGroupDetail, WorkspaceGroupPage, WorkspaceImportRequest, WorkspaceImportResponse, WorkspaceInvitation, WorkspaceInvitationCreate, WorkspaceInvitationPage, WorkspacePurgeRequest, WorkspacePurgeResult, WorkspaceSettings, WorkspaceSettingsRequest, WorkspaceSupportAccess, WorkspaceSupportAccessEnable, WorkspaceSupportAccessGrant, WorkspaceTree, WorkspaceUser, WorkspaceUserChange, WorkspaceUserPage, Writeback, ZerobusAccepted, ZerobusInsert } from './types.ts';

export interface OperationInfo {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
  readonly path: string;
  readonly owner: string | null;
  readonly implementation: string | null;
  readonly request: string | null;
  readonly response: string | null;
  readonly successStatus: number;
  readonly headers: readonly string[];
  readonly query: readonly string[];
  readonly pathParams: readonly string[];
}

export const operations = {
  "delete__v1_access_tokens_id_": { method: "DELETE", path: "/v1/access-tokens/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_account_roles_role_members_subjectId_": { method: "DELETE", path: "/v1/account/roles/{role}/members/{subjectId}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key"], query: [], pathParams: ["role","subjectId"] },
  "delete__v1_account_workspaces_id_": { method: "DELETE", path: "/v1/account/workspaces/{id}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_ai_gateway_models_id_": { method: "DELETE", path: "/v1/ai-gateway/models/{id}", owner: "tess", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_ai_search_endpoints_id_": { method: "DELETE", path: "/v1/ai-search/endpoints/{id}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_alerts_id_comment_threads_threadId_comments_commentId_": { method: "DELETE", path: "/v1/alerts/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "delete__v1_apps_id_": { method: "DELETE", path: "/v1/apps/{id}", owner: "aplicacoes", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_budgets_id_": { method: "DELETE", path: "/v1/budgets/{id}", owner: "operacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_catalog_secrets_id_": { method: "DELETE", path: "/v1/catalog-secrets/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_catalogs_catalog_": { method: "DELETE", path: "/v1/catalogs/{catalog}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: ["force"], pathParams: ["catalog"] },
  "delete__v1_catalogs_catalog_schemas_schema_": { method: "DELETE", path: "/v1/catalogs/{catalog}/schemas/{schema}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: ["force"], pathParams: ["catalog","schema"] },
  "delete__v1_checkpoints_rules_id_": { method: "DELETE", path: "/v1/checkpoints/rules/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_clean_rooms_roomId_": { method: "DELETE", path: "/v1/clean-rooms/{roomId}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["roomId"] },
  "delete__v1_clean_rooms_roomId_assets_assetId_": { method: "DELETE", path: "/v1/clean-rooms/{roomId}/assets/{assetId}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["roomId","assetId"] },
  "delete__v1_clean_rooms_roomId_auto_approval": { method: "DELETE", path: "/v1/clean-rooms/{roomId}/auto-approval", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["roomId"] },
  "delete__v1_clean_rooms_roomId_notebooks_notebookId_": { method: "DELETE", path: "/v1/clean-rooms/{roomId}/notebooks/{notebookId}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["roomId","notebookId"] },
  "delete__v1_compute_pools_id_": { method: "DELETE", path: "/v1/compute-pools/{id}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_custom_connections_id_oauth": { method: "DELETE", path: "/v1/custom-connections/{id}/oauth", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_dashboards_id_": { method: "DELETE", path: "/v1/dashboards/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_dashboards_id_schedules": { method: "DELETE", path: "/v1/dashboards/{id}/schedules", owner: "aplicacoes", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_data_classification_classifiers_id_": { method: "DELETE", path: "/v1/data-classification/classifiers/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_data_quality_schemas_fullName_": { method: "DELETE", path: "/v1/data-quality/schemas/{fullName}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["fullName"] },
  "delete__v1_data_quality_tables_fullName_monitor": { method: "DELETE", path: "/v1/data-quality/tables/{fullName}/monitor", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["fullName"] },
  "delete__v1_declarative_pipelines_id_": { method: "DELETE", path: "/v1/declarative-pipelines/{id}", owner: "transformacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_external_locations_name_": { method: "DELETE", path: "/v1/external-locations/{name}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["name"] },
  "delete__v1_external_metadata_name_": { method: "DELETE", path: "/v1/external-metadata/{name}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["name"] },
  "delete__v1_external_metadata_name_lineage_id_": { method: "DELETE", path: "/v1/external-metadata/{name}/lineage/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key"], query: [], pathParams: ["name","id"] },
  "delete__v1_favorites_kind_id_": { method: "DELETE", path: "/v1/favorites/{kind}/{id}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["kind","id"] },
  "delete__v1_files_id_comment_threads_threadId_comments_commentId_": { method: "DELETE", path: "/v1/files/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "implemented", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "delete__v1_folders_id_": { method: "DELETE", path: "/v1/folders/{id}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_functions_catalog_schema_function_": { method: "DELETE", path: "/v1/functions/{catalog}/{schema}/{function}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["catalog","schema","function"] },
  "delete__v1_git_credentials_id_": { method: "DELETE", path: "/v1/git-credentials/{id}", owner: "fundacao", implementation: "specified", request: null, response: "GitCredential", successStatus: 200, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_governed_tags_id_": { method: "DELETE", path: "/v1/governed-tags/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_group_nesting_parent_child_": { method: "DELETE", path: "/v1/group-nesting/{parent}/{child}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["parent","child"] },
  "delete__v1_hosted_apps_name_": { method: "DELETE", path: "/v1/hosted-apps/{name}", owner: "aplicacoes", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["If-Match"], query: [], pathParams: ["name"] },
  "delete__v1_hosted_apps_name_user_authorization_consent": { method: "DELETE", path: "/v1/hosted-apps/{name}/user-authorization/consent", owner: "aplicacoes", implementation: "implemented", request: null, response: null, successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "delete__v1_ideas_id_vote": { method: "DELETE", path: "/v1/ideas/{id}/vote", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_ingestion_uploads_id_": { method: "DELETE", path: "/v1/ingestion-uploads/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_jobs_id_": { method: "DELETE", path: "/v1/jobs/{id}", owner: "transformacao", implementation: "specified", request: null, response: "Job", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_lakebase_projects_id_": { method: "DELETE", path: "/v1/lakebase/projects/{id}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_lakebase_projects_id_branches_branchId_": { method: "DELETE", path: "/v1/lakebase/projects/{id}/branches/{branchId}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["If-Match"], query: [], pathParams: ["id","branchId"] },
  "delete__v1_map_drawings_id_": { method: "DELETE", path: "/v1/map-drawings/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_map_regions_id_": { method: "DELETE", path: "/v1/map-regions/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "MapRegion", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_marketplace_listings_id_": { method: "DELETE", path: "/v1/marketplace/listings/{id}", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceListing", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_marking_categories_id_": { method: "DELETE", path: "/v1/marking-categories/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_markings_id_": { method: "DELETE", path: "/v1/markings/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_markings_id_members_kind_principalId_role_": { method: "DELETE", path: "/v1/markings/{id}/members/{kind}/{principalId}/{role}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id","kind","principalId","role"] },
  "delete__v1_metric_views_id_": { method: "DELETE", path: "/v1/metric-views/{id}", owner: "transformacao", implementation: "specified", request: null, response: "MetricView", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_notebooks_id_comment_threads_threadId_comments_commentId_": { method: "DELETE", path: "/v1/notebooks/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "delete__v1_notification_destinations_id_": { method: "DELETE", path: "/v1/notification-destinations/{id}", owner: "acoes", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_object_exploration_folders_id_": { method: "DELETE", path: "/v1/object-exploration-folders/{id}", owner: "ontologia", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_object_explorations_id_": { method: "DELETE", path: "/v1/object-explorations/{id}", owner: "ontologia", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_object_types_id_": { method: "DELETE", path: "/v1/object-types/{id}", owner: "ontologia", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_objects_id_comment_threads_threadId_comments_commentId_": { method: "DELETE", path: "/v1/objects/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "delete__v1_ontology_branches_id_resources_kind_resourceId_": { method: "DELETE", path: "/v1/ontology-branches/{id}/resources/{kind}/{resourceId}", owner: "ontologia", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id","kind","resourceId"] },
  "delete__v1_open_sharing_providers_id_": { method: "DELETE", path: "/v1/open-sharing/providers/{id}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProvider", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_open_sharing_recipients_id_": { method: "DELETE", path: "/v1/open-sharing/recipients/{id}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_open_sharing_shares_id_": { method: "DELETE", path: "/v1/open-sharing/shares/{id}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_open_sharing_shares_id_models_alias_": { method: "DELETE", path: "/v1/open-sharing/shares/{id}/models/{alias}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingNotebookChangeResponse", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","alias"] },
  "delete__v1_open_sharing_shares_id_notebooks_alias_": { method: "DELETE", path: "/v1/open-sharing/shares/{id}/notebooks/{alias}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingNotebookChangeResponse", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","alias"] },
  "delete__v1_open_sharing_shares_id_volumes_alias_": { method: "DELETE", path: "/v1/open-sharing/shares/{id}/volumes/{alias}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingNotebookChangeResponse", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id","alias"] },
  "delete__v1_partner_connections_id_": { method: "DELETE", path: "/v1/partner-connections/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_policies_id_": { method: "DELETE", path: "/v1/policies/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_queries_id_comment_threads_threadId_comments_commentId_": { method: "DELETE", path: "/v1/queries/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "delete__v1_query_snippets_id_": { method: "DELETE", path: "/v1/query-snippets/{id}", owner: "transformacao", implementation: "implemented", request: null, response: "QuerySnippet", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_secret_scopes_scopeId_": { method: "DELETE", path: "/v1/secret-scopes/{scopeId}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["scopeId"] },
  "delete__v1_secret_scopes_scopeId_keys_key_": { method: "DELETE", path: "/v1/secret-scopes/{scopeId}/keys/{key}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["scopeId","key"] },
  "delete__v1_semantic_indexes_id_": { method: "DELETE", path: "/v1/semantic-indexes/{id}", owner: "tess", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_service_principals_id_": { method: "DELETE", path: "/v1/service-principals/{id}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_service_principals_id_tokens_tokenId_": { method: "DELETE", path: "/v1/service-principals/{id}/tokens/{tokenId}", owner: "aplicacoes", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","tokenId"] },
  "delete__v1_skills_id_": { method: "DELETE", path: "/v1/skills/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_storage_credentials_name_": { method: "DELETE", path: "/v1/storage-credentials/{name}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["name"] },
  "delete__v1_synced_tables_id_": { method: "DELETE", path: "/v1/synced-tables/{id}", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_tables_catalog_schema_table_": { method: "DELETE", path: "/v1/tables/{catalog}/{schema}/{table}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["catalog","schema","table"] },
  "delete__v1_tag_automations_id_": { method: "DELETE", path: "/v1/tag-automations/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_trash": { method: "DELETE", path: "/v1/trash", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceEntry", successStatus: 200, headers: [], query: [], pathParams: [] },
  "delete__v1_trash_id_": { method: "DELETE", path: "/v1/trash/{id}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id"] },
  "delete__v1_visual_preparations_id_": { method: "DELETE", path: "/v1/visual-preparations/{id}", owner: "transformacao", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_volumes_id_": { method: "DELETE", path: "/v1/volumes/{id}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_volumes_id_entries": { method: "DELETE", path: "/v1/volumes/{id}/entries", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: ["path"], pathParams: ["id"] },
  "delete__v1_volumes_id_uploads_uploadId_": { method: "DELETE", path: "/v1/volumes/{id}/uploads/{uploadId}", owner: "dados", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","uploadId"] },
  "delete__v1_workspace_groups_id_": { method: "DELETE", path: "/v1/workspace-groups/{id}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_workspace_groups_id_members_subjectId_": { method: "DELETE", path: "/v1/workspace-groups/{id}/members/{subjectId}", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","subjectId"] },
  "delete__v1_workspace_support_access": { method: "DELETE", path: "/v1/workspace-support-access", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "delete__v1_workspace_tokens_id_": { method: "DELETE", path: "/v1/workspace-tokens/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete__v1_workspace_users_id_mfa": { method: "DELETE", path: "/v1/workspace-users/{id}/mfa", owner: "fundacao", implementation: "specified", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete_v1_studio_agents_id": { method: "DELETE", path: "/v1/studio-agents/{id}", owner: "tess", implementation: null, request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "delete_v1_studio_agents_id_sessions_sessionid": { method: "DELETE", path: "/v1/studio-agents/{id}/sessions/{sessionId}", owner: "tess", implementation: null, request: null, response: null, successStatus: 204, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","sessionId"] },
  "delete_v1_tess_mcp_servers_id": { method: "DELETE", path: "/v1/tess/mcp-servers/{id}", owner: "tess", implementation: "implemented", request: null, response: null, successStatus: 204, headers: [], query: [], pathParams: ["id"] },
  "delete_v1_tess_mcp_servers_id_connection": { method: "DELETE", path: "/v1/tess/mcp-servers/{id}/connection", owner: "tess", implementation: "implemented", request: null, response: "TessMcpConnection", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "delete_v1_work_connections_provider": { method: "DELETE", path: "/v1/work-connections/{provider}", owner: "tess", implementation: "implemented", request: null, response: "TessConnection", successStatus: 200, headers: [], query: [], pathParams: ["provider"] },
  "get__v1_access_request_destinations_kind_id_": { method: "GET", path: "/v1/access-request-destinations/{kind}/{id}", owner: "fundacao", implementation: "specified", request: null, response: "AccessRequestDestinations", successStatus: 200, headers: [], query: [], pathParams: ["kind","id"] },
  "get__v1_access_tokens": { method: "GET", path: "/v1/access-tokens", owner: "aplicacoes", implementation: "specified", request: null, response: "AccessTokenPage", successStatus: 200, headers: [], query: ["cursor"], pathParams: [] },
  "get__v1_account": { method: "GET", path: "/v1/account", owner: "fundacao", implementation: "specified", request: null, response: "AccountSummary", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_account_features": { method: "GET", path: "/v1/account/features", owner: "fundacao", implementation: "specified", request: null, response: "AccountFeatures", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_account_features_history": { method: "GET", path: "/v1/account/features/history", owner: "fundacao", implementation: "specified", request: null, response: "AccountFeatureHistory", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_account_roles": { method: "GET", path: "/v1/account/roles", owner: "fundacao", implementation: "specified", request: null, response: "AccountRoleList", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_account_workspaces": { method: "GET", path: "/v1/account/workspaces", owner: "fundacao", implementation: "specified", request: null, response: "AccountWorkspaceList", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_account_workspaces_id_": { method: "GET", path: "/v1/account/workspaces/{id}", owner: "fundacao", implementation: "specified", request: null, response: "AccountWorkspace", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_action_definitions": { method: "GET", path: "/v1/action-definitions", owner: "acoes", implementation: "specified", request: null, response: "ActionDefinitionPage", successStatus: 200, headers: [], query: ["archived","cursor","limit"], pathParams: [] },
  "get__v1_action_definitions_id_": { method: "GET", path: "/v1/action-definitions/{id}", owner: "acoes", implementation: "specified", request: null, response: "ActionDefinition", successStatus: 200, headers: [], query: ["archived"], pathParams: ["id"] },
  "get__v1_action_definitions_id_location": { method: "GET", path: "/v1/action-definitions/{id}/location", owner: "acoes", implementation: "specified", request: null, response: "ActionLocation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_action_invocations": { method: "GET", path: "/v1/action-invocations", owner: "acoes", implementation: "specified", request: null, response: "ActionExecutionPage", successStatus: 200, headers: [], query: ["action","cursor","limit","object","proposal","since","type"], pathParams: [] },
  "get__v1_action_invocations_id_": { method: "GET", path: "/v1/action-invocations/{id}", owner: "acoes", implementation: "specified", request: null, response: "ActionInvocation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_action_process": { method: "GET", path: "/v1/action-process", owner: "acoes", implementation: "implemented", request: null, response: "ActionProcess", successStatus: 200, headers: [], query: ["since","type"], pathParams: [] },
  "get__v1_action_proposals": { method: "GET", path: "/v1/action-proposals", owner: "acoes", implementation: "specified", request: null, response: "ActionProposalPage", successStatus: 200, headers: [], query: ["archived","cursor","limit","mine","state"], pathParams: [] },
  "get__v1_action_proposals_id_": { method: "GET", path: "/v1/action-proposals/{id}", owner: "acoes", implementation: "specified", request: null, response: "ActionProposal", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_agent_invocations__id_": { method: "GET", path: "/v1/agent-invocations/{id}", owner: "tess", implementation: "implemented", request: null, response: "TessInvocationReceipt", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_agents_id_": { method: "GET", path: "/v1/agents/{id}", owner: "tess", implementation: "specified", request: null, response: "unknown", successStatus: 200, headers: [], query: ["version"], pathParams: ["id"] },
  "get__v1_ai_gateway_coding_agents": { method: "GET", path: "/v1/ai-gateway/coding-agents", owner: "tess", implementation: "specified", request: null, response: "CodingAgents", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_ai_gateway_invocations": { method: "GET", path: "/v1/ai-gateway/invocations", owner: "tess", implementation: "specified", request: null, response: "GatewayInvocationPage", successStatus: 200, headers: [], query: ["agent","limit","model","state"], pathParams: [] },
  "get__v1_ai_gateway_models_id_": { method: "GET", path: "/v1/ai-gateway/models/{id}", owner: "tess", implementation: "specified", request: null, response: "GatewayModelDetail", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ai_gateway_models_id_activity": { method: "GET", path: "/v1/ai-gateway/models/{id}/activity", owner: "tess", implementation: "specified", request: null, response: "GatewayActivity", successStatus: 200, headers: [], query: ["period"], pathParams: ["id"] },
  "get__v1_ai_gateway_registry": { method: "GET", path: "/v1/ai-gateway/registry", owner: "tess", implementation: "specified", request: null, response: "GatewayRegistry", successStatus: 200, headers: [], query: ["q"], pathParams: [] },
  "get__v1_ai_search_endpoints": { method: "GET", path: "/v1/ai-search/endpoints", owner: "fundacao", implementation: "specified", request: null, response: "AiSearchEndpointPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_ai_search_endpoints_id_": { method: "GET", path: "/v1/ai-search/endpoints/{id}", owner: "fundacao", implementation: "specified", request: null, response: "AiSearchEndpoint", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ai_usage_connections": { method: "GET", path: "/v1/ai-usage-connections", owner: "dados", implementation: "specified", request: null, response: "AiUsageConnectionPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_alerts": { method: "GET", path: "/v1/alerts", owner: "acoes", implementation: "specified", request: null, response: "AlertPage", successStatus: 200, headers: [], query: ["cursor","limit","modifiedSince","owner","parentId","status","type"], pathParams: [] },
  "get__v1_alerts_id_": { method: "GET", path: "/v1/alerts/{id}", owner: "acoes", implementation: "specified", request: null, response: "Alert", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_alerts_id_comment_threads": { method: "GET", path: "/v1/alerts/{id}/comment-threads", owner: "transformacao", implementation: "specified", request: null, response: "CommentThreadPage", successStatus: 200, headers: [], query: ["cursor","limit","state"], pathParams: ["id"] },
  "get__v1_alerts_id_comment_threads_threadId_": { method: "GET", path: "/v1/alerts/{id}/comment-threads/{threadId}", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "get__v1_alerts_id_history": { method: "GET", path: "/v1/alerts/{id}/history", owner: "acoes", implementation: "specified", request: null, response: "AlertHistoryPage", successStatus: 200, headers: [], query: ["cursor","from","limit","status","to"], pathParams: ["id"] },
  "get__v1_alerts_id_versions": { method: "GET", path: "/v1/alerts/{id}/versions", owner: "acoes", implementation: "specified", request: null, response: "AlertVersionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_analyses": { method: "GET", path: "/v1/analyses", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_analyses_id_": { method: "GET", path: "/v1/analyses/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationVersion", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_analyses_id_versions_version_": { method: "GET", path: "/v1/analyses/{id}/versions/{version}", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_api_credentials_id_": { method: "GET", path: "/v1/api-credentials/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "ApiCredential", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_approval_inbox": { method: "GET", path: "/v1/approval-inbox", owner: "acoes", implementation: "specified", request: null, response: "ApprovalInboxPage", successStatus: 200, headers: [], query: ["cursor","limit","origin","state"], pathParams: [] },
  "get__v1_approvals": { method: "GET", path: "/v1/approvals", owner: "acoes", implementation: "specified", request: null, response: "ApprovalPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_approvals_id_": { method: "GET", path: "/v1/approvals/{id}", owner: "acoes", implementation: "specified", request: null, response: "Approval", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_apps": { method: "GET", path: "/v1/apps", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_apps_id_": { method: "GET", path: "/v1/apps/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "Application", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_apps_id_draft": { method: "GET", path: "/v1/apps/{id}/draft", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationVersion", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_apps_id_published": { method: "GET", path: "/v1/apps/{id}/published", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationVersion", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_apps_id_versions_version_": { method: "GET", path: "/v1/apps/{id}/versions/{version}", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_artifacts_id_": { method: "GET", path: "/v1/artifacts/{id}", owner: "fundacao", implementation: "specified", request: null, response: "ArtifactManifest", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_assets_id_": { method: "GET", path: "/v1/assets/{id}", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceEntry", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_assets_id_versions_version_": { method: "GET", path: "/v1/assets/{id}/versions/{version}", owner: "fundacao", implementation: "specified", request: null, response: "Version", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_audit_id_": { method: "GET", path: "/v1/audit/{id}", owner: "fundacao", implementation: "specified", request: null, response: "AuditEvent", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_automate_automations": { method: "GET", path: "/v1/automate/automations", owner: "acoes", implementation: "specified", request: null, response: "ObjectAutomationPage", successStatus: 200, headers: [], query: ["archived","cursor","limit"], pathParams: [] },
  "get__v1_automate_automations_id_": { method: "GET", path: "/v1/automate/automations/{id}", owner: "acoes", implementation: "specified", request: null, response: "ObjectAutomation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_automate_automations_id_runs": { method: "GET", path: "/v1/automate/automations/{id}/runs", owner: "acoes", implementation: "specified", request: null, response: "AutomationRunPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_automations_id_": { method: "GET", path: "/v1/automations/{id}", owner: "acoes", implementation: "specified", request: null, response: "Automation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_backups_id_": { method: "GET", path: "/v1/backups/{id}", owner: "operacao", implementation: "specified", request: null, response: "Backup", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_budgets": { method: "GET", path: "/v1/budgets", owner: "operacao", implementation: "specified", request: null, response: "UsageBudgetPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_budgets_id_": { method: "GET", path: "/v1/budgets/{id}", owner: "operacao", implementation: "specified", request: null, response: "UsageBudget", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_bundles_jobs_id_": { method: "GET", path: "/v1/bundles/jobs/{id}", owner: "fundacao", implementation: "specified", request: null, response: "BundleJobLink", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_catalog_secrets": { method: "GET", path: "/v1/catalog-secrets", owner: "dados", implementation: "specified", request: null, response: "CatalogSecretPage", successStatus: 200, headers: [], query: ["catalog","cursor","limit","schema"], pathParams: [] },
  "get__v1_catalog_secrets_id_": { method: "GET", path: "/v1/catalog-secrets/{id}", owner: "dados", implementation: "specified", request: null, response: "CatalogSecret", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_catalogs": { method: "GET", path: "/v1/catalogs", owner: "dados", implementation: "specified", request: null, response: "CatalogPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_catalogs_catalog_": { method: "GET", path: "/v1/catalogs/{catalog}", owner: "dados", implementation: "specified", request: null, response: "Catalog", successStatus: 200, headers: [], query: [], pathParams: ["catalog"] },
  "get__v1_catalogs_catalog_data_classification": { method: "GET", path: "/v1/catalogs/{catalog}/data-classification", owner: "dados", implementation: "specified", request: null, response: "DataClassificationConfig", successStatus: 200, headers: [], query: [], pathParams: ["catalog"] },
  "get__v1_catalogs_catalog_schemas": { method: "GET", path: "/v1/catalogs/{catalog}/schemas", owner: "dados", implementation: "specified", request: null, response: "CatalogSchemaPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["catalog"] },
  "get__v1_catalogs_catalog_schemas_schema_": { method: "GET", path: "/v1/catalogs/{catalog}/schemas/{schema}", owner: "dados", implementation: "specified", request: null, response: "CatalogSchema", successStatus: 200, headers: [], query: [], pathParams: ["catalog","schema"] },
  "get__v1_catalogs_catalog_schemas_schema_tables": { method: "GET", path: "/v1/catalogs/{catalog}/schemas/{schema}/tables", owner: "dados", implementation: "specified", request: null, response: "TablePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["catalog","schema"] },
  "get__v1_catalogs_catalog_schemas_schema_volumes": { method: "GET", path: "/v1/catalogs/{catalog}/schemas/{schema}/volumes", owner: "dados", implementation: "specified", request: null, response: "VolumePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["catalog","schema"] },
  "get__v1_catalogs_catalog_workspaces": { method: "GET", path: "/v1/catalogs/{catalog}/workspaces", owner: "dados", implementation: "specified", request: null, response: "CatalogWorkspaces", successStatus: 200, headers: [], query: [], pathParams: ["catalog"] },
  "get__v1_certification_kind_id_": { method: "GET", path: "/v1/certification/{kind}/{id}", owner: "fundacao", implementation: "specified", request: null, response: "ObjectCertification", successStatus: 200, headers: [], query: [], pathParams: ["kind","id"] },
  "get__v1_checkpoints_justifications": { method: "GET", path: "/v1/checkpoints/justifications", owner: "dados", implementation: "specified", request: null, response: "JustificationPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_checkpoints_requirements_kind_id_": { method: "GET", path: "/v1/checkpoints/requirements/{kind}/{id}", owner: "dados", implementation: "specified", request: null, response: "CheckpointRequirement", successStatus: 200, headers: [], query: [], pathParams: ["kind","id"] },
  "get__v1_checkpoints_rules": { method: "GET", path: "/v1/checkpoints/rules", owner: "dados", implementation: "specified", request: null, response: "CheckpointRulePage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_clean_rooms": { method: "GET", path: "/v1/clean-rooms", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_clean_rooms_context": { method: "GET", path: "/v1/clean-rooms/context", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomContext", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_clean_rooms_roomId_": { method: "GET", path: "/v1/clean-rooms/{roomId}", owner: "dados", implementation: "implemented", request: null, response: "CleanRoom", successStatus: 200, headers: [], query: [], pathParams: ["roomId"] },
  "get__v1_clean_rooms_roomId_assets": { method: "GET", path: "/v1/clean-rooms/{roomId}/assets", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomAssetPage", successStatus: 200, headers: [], query: [], pathParams: ["roomId"] },
  "get__v1_clean_rooms_roomId_auto_approval": { method: "GET", path: "/v1/clean-rooms/{roomId}/auto-approval", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomAutoApprovalPage", successStatus: 200, headers: [], query: [], pathParams: ["roomId"] },
  "get__v1_clean_rooms_roomId_events": { method: "GET", path: "/v1/clean-rooms/{roomId}/events", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomEventPage", successStatus: 200, headers: [], query: [], pathParams: ["roomId"] },
  "get__v1_clean_rooms_roomId_notebooks": { method: "GET", path: "/v1/clean-rooms/{roomId}/notebooks", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomNotebookPage", successStatus: 200, headers: [], query: [], pathParams: ["roomId"] },
  "get__v1_clean_rooms_roomId_notebooks_notebookId_": { method: "GET", path: "/v1/clean-rooms/{roomId}/notebooks/{notebookId}", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomNotebook", successStatus: 200, headers: [], query: [], pathParams: ["roomId","notebookId"] },
  "get__v1_clean_rooms_roomId_notebooks_notebookId_versions": { method: "GET", path: "/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomNotebookVersionPage", successStatus: 200, headers: [], query: [], pathParams: ["roomId","notebookId"] },
  "get__v1_clean_rooms_roomId_notebooks_notebookId_versions_versionNo_": { method: "GET", path: "/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions/{versionNo}", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomNotebookVersion", successStatus: 200, headers: [], query: [], pathParams: ["roomId","notebookId","versionNo"] },
  "get__v1_clean_rooms_roomId_notebooks_notebookId_versions_versionNo_reviews": { method: "GET", path: "/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions/{versionNo}/reviews", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomNotebookReviewPage", successStatus: 200, headers: [], query: [], pathParams: ["roomId","notebookId","versionNo"] },
  "get__v1_clean_rooms_roomId_runs": { method: "GET", path: "/v1/clean-rooms/{roomId}/runs", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomRunPage", successStatus: 200, headers: [], query: [], pathParams: ["roomId"] },
  "get__v1_clean_rooms_roomId_runs_runId_": { method: "GET", path: "/v1/clean-rooms/{roomId}/runs/{runId}", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomRun", successStatus: 200, headers: [], query: [], pathParams: ["roomId","runId"] },
  "get__v1_clean_rooms_roomId_runs_runId_outputs": { method: "GET", path: "/v1/clean-rooms/{roomId}/runs/{runId}/outputs", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomRunOutputPage", successStatus: 200, headers: [], query: [], pathParams: ["roomId","runId"] },
  "get__v1_clean_rooms_roomId_runs_runId_outputs_tableName_preview": { method: "GET", path: "/v1/clean-rooms/{roomId}/runs/{runId}/outputs/{tableName}/preview", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomRunOutputRows", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["roomId","runId","tableName"] },
  "get__v1_clean_rooms_roomId_runs_runId_result": { method: "GET", path: "/v1/clean-rooms/{roomId}/runs/{runId}/result", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomRunResult", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["roomId","runId"] },
  "get__v1_compute_pools": { method: "GET", path: "/v1/compute-pools", owner: "fundacao", implementation: "specified", request: null, response: "ComputePoolPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_compute_pools_id_": { method: "GET", path: "/v1/compute-pools/{id}", owner: "fundacao", implementation: "specified", request: null, response: "ComputePool", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_compute_pools_id_connection": { method: "GET", path: "/v1/compute-pools/{id}/connection", owner: "fundacao", implementation: "specified", request: null, response: "ComputeConnection", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_connectors": { method: "GET", path: "/v1/connectors", owner: "dados", implementation: "specified", request: null, response: "ConnectorPage", successStatus: 200, headers: [], query: ["archived","cursor","limit"], pathParams: [] },
  "get__v1_connectors_id_": { method: "GET", path: "/v1/connectors/{id}", owner: "dados", implementation: "specified", request: null, response: "ConnectorSpec", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_conversations_id_": { method: "GET", path: "/v1/conversations/{id}", owner: "tess", implementation: "specified", request: null, response: "Conversation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_custom_connections": { method: "GET", path: "/v1/custom-connections", owner: "dados", implementation: "specified", request: null, response: "CustomConnectionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_custom_connections_id_": { method: "GET", path: "/v1/custom-connections/{id}", owner: "dados", implementation: "specified", request: null, response: "CustomConnection", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_custom_connections_id_oauth": { method: "GET", path: "/v1/custom-connections/{id}/oauth", owner: "dados", implementation: "specified", request: null, response: "ManagedOAuthStatus", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_custom_connections_id_oauth_start": { method: "GET", path: "/v1/custom-connections/{id}/oauth/start", owner: "dados", implementation: "specified", request: null, response: "ManagedOAuthStart", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_custom_connectors": { method: "GET", path: "/v1/custom-connectors", owner: "dados", implementation: "specified", request: null, response: "CustomConnectorPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_custom_connectors_id_": { method: "GET", path: "/v1/custom-connectors/{id}", owner: "dados", implementation: "specified", request: null, response: "CustomConnector", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_custom_ingestions_id_": { method: "GET", path: "/v1/custom-ingestions/{id}", owner: "dados", implementation: "specified", request: null, response: "CustomOperation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_custom_schedules": { method: "GET", path: "/v1/custom-schedules", owner: "dados", implementation: "specified", request: null, response: "CustomSchedulePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_custom_schedules_id_": { method: "GET", path: "/v1/custom-schedules/{id}", owner: "dados", implementation: "specified", request: null, response: "CustomSchedule", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_dashboards": { method: "GET", path: "/v1/dashboards", owner: "aplicacoes", implementation: "specified", request: null, response: "DashboardPage", successStatus: 200, headers: [], query: ["cursor","favorite","limit","modifiedSince","owner","parentId","popular","q","shared","sort","tag"], pathParams: [] },
  "get__v1_dashboards_id_": { method: "GET", path: "/v1/dashboards/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "DashboardVersion", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_dashboards_id_draft": { method: "GET", path: "/v1/dashboards/{id}/draft", owner: "aplicacoes", implementation: "specified", request: null, response: "DashboardVersion", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_dashboards_id_schedules": { method: "GET", path: "/v1/dashboards/{id}/schedules", owner: "aplicacoes", implementation: "specified", request: null, response: "DashboardSchedulePage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_dashboards_id_versions_version_": { method: "GET", path: "/v1/dashboards/{id}/versions/{version}", owner: "aplicacoes", implementation: "specified", request: null, response: "DashboardVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_data_classification_catalogs": { method: "GET", path: "/v1/data-classification/catalogs", owner: "dados", implementation: "specified", request: null, response: "DataClassificationCatalogPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_data_classification_classifiers": { method: "GET", path: "/v1/data-classification/classifiers", owner: "dados", implementation: "specified", request: null, response: "DataClassifierPage", successStatus: 200, headers: [], query: ["tag"], pathParams: [] },
  "get__v1_data_classification_classifiers_id_": { method: "GET", path: "/v1/data-classification/classifiers/{id}", owner: "dados", implementation: "specified", request: null, response: "DataClassifier", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_data_classification_results": { method: "GET", path: "/v1/data-classification/results", owner: "dados", implementation: "specified", request: null, response: "DataClassificationResultPage", successStatus: 200, headers: [], query: ["catalog","framework"], pathParams: [] },
  "get__v1_data_classification_results_classKey_": { method: "GET", path: "/v1/data-classification/results/{classKey}", owner: "dados", implementation: "specified", request: null, response: "DataClassificationClassDetail", successStatus: 200, headers: [], query: ["catalog"], pathParams: ["classKey"] },
  "get__v1_data_classification_scans": { method: "GET", path: "/v1/data-classification/scans", owner: "dados", implementation: "specified", request: null, response: "DataClassificationScanPage", successStatus: 200, headers: [], query: ["catalog","status"], pathParams: [] },
  "get__v1_data_classification_settings": { method: "GET", path: "/v1/data-classification/settings", owner: "dados", implementation: "specified", request: null, response: "DataClassificationSettings", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_data_quality_catalogs_catalog_schemas": { method: "GET", path: "/v1/data-quality/catalogs/{catalog}/schemas", owner: "dados", implementation: "specified", request: null, response: "QualitySchemaSummaryPage", successStatus: 200, headers: [], query: [], pathParams: ["catalog"] },
  "get__v1_data_quality_incidents": { method: "GET", path: "/v1/data-quality/incidents", owner: "dados", implementation: "specified", request: null, response: "QualityIncidentPage", successStatus: 200, headers: [], query: ["catalog","schema","status"], pathParams: [] },
  "get__v1_data_quality_incidents_resolved": { method: "GET", path: "/v1/data-quality/incidents/resolved", owner: "dados", implementation: "specified", request: null, response: "QualityIncidentPage", successStatus: 200, headers: [], query: ["catalog","schema"], pathParams: [] },
  "get__v1_data_quality_overview": { method: "GET", path: "/v1/data-quality/overview", owner: "dados", implementation: "specified", request: null, response: "QualityOverview", successStatus: 200, headers: [], query: ["catalog","schema"], pathParams: [] },
  "get__v1_data_quality_schemas_fullName_": { method: "GET", path: "/v1/data-quality/schemas/{fullName}", owner: "dados", implementation: "specified", request: null, response: "QualitySchemaMonitor", successStatus: 200, headers: [], query: [], pathParams: ["fullName"] },
  "get__v1_data_quality_tables_fullName_": { method: "GET", path: "/v1/data-quality/tables/{fullName}", owner: "dados", implementation: "specified", request: null, response: "QualityTableDetail", successStatus: 200, headers: [], query: [], pathParams: ["fullName"] },
  "get__v1_data_quality_tables_fullName_monitor": { method: "GET", path: "/v1/data-quality/tables/{fullName}/monitor", owner: "dados", implementation: "specified", request: null, response: "QualityProfileMonitor", successStatus: 200, headers: [], query: [], pathParams: ["fullName"] },
  "get__v1_data_quality_tables_fullName_monitor_metrics": { method: "GET", path: "/v1/data-quality/tables/{fullName}/monitor/metrics", owner: "dados", implementation: "specified", request: null, response: "QualityProfileMetrics", successStatus: 200, headers: [], query: ["kind","refresh"], pathParams: ["fullName"] },
  "get__v1_data_quality_tables_fullName_monitor_refreshes": { method: "GET", path: "/v1/data-quality/tables/{fullName}/monitor/refreshes", owner: "dados", implementation: "specified", request: null, response: "QualityProfileRefreshPage", successStatus: 200, headers: [], query: [], pathParams: ["fullName"] },
  "get__v1_database_connections": { method: "GET", path: "/v1/database-connections", owner: "dados", implementation: "specified", request: null, response: "DatabaseConnectionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_database_connections_id_": { method: "GET", path: "/v1/database-connections/{id}", owner: "dados", implementation: "specified", request: null, response: "DatabaseConnection", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_database_connections_id_schemas": { method: "GET", path: "/v1/database-connections/{id}/schemas", owner: "dados", implementation: "specified", request: null, response: "DatabaseSchemaPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_database_connections_id_tables": { method: "GET", path: "/v1/database-connections/{id}/tables", owner: "dados", implementation: "specified", request: null, response: "DatabaseTablePage", successStatus: 200, headers: [], query: ["cursor","limit","schema"], pathParams: ["id"] },
  "get__v1_database_drivers": { method: "GET", path: "/v1/database-drivers", owner: "dados", implementation: "specified", request: null, response: "DatabaseDriverPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_database_ingestions_id_": { method: "GET", path: "/v1/database-ingestions/{id}", owner: "dados", implementation: "specified", request: null, response: "DatabaseOperation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_database_schedules": { method: "GET", path: "/v1/database-schedules", owner: "dados", implementation: "specified", request: null, response: "DatabaseSchedulePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_database_schedules_id_": { method: "GET", path: "/v1/database-schedules/{id}", owner: "dados", implementation: "specified", request: null, response: "DatabaseSchedule", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_datasets_id_history": { method: "GET", path: "/v1/datasets/{id}/history", owner: "dados", implementation: "specified", request: null, response: "DatasetHistoryPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_datasets_id_insights": { method: "GET", path: "/v1/datasets/{id}/insights", owner: "dados", implementation: "specified", request: null, response: "DatasetInsights", successStatus: 200, headers: [], query: ["catalog"], pathParams: ["id"] },
  "get__v1_datasets_id_versions_version_": { method: "GET", path: "/v1/datasets/{id}/versions/{version}", owner: "dados", implementation: "specified", request: null, response: "DatasetVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_declarative_pipelines": { method: "GET", path: "/v1/declarative-pipelines", owner: "transformacao", implementation: "specified", request: null, response: "DeclarativePipelinePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_declarative_pipelines_id_": { method: "GET", path: "/v1/declarative-pipelines/{id}", owner: "transformacao", implementation: "specified", request: null, response: "DeclarativePipeline", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_declarative_pipelines_id_events": { method: "GET", path: "/v1/declarative-pipelines/{id}/events", owner: "transformacao", implementation: "specified", request: null, response: "DeclarativeEventPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_declarative_pipelines_id_graph": { method: "GET", path: "/v1/declarative-pipelines/{id}/graph", owner: "transformacao", implementation: "specified", request: null, response: "DeclarativeGraph", successStatus: 200, headers: [], query: ["updateId"], pathParams: ["id"] },
  "get__v1_declarative_pipelines_id_updates": { method: "GET", path: "/v1/declarative-pipelines/{id}/updates", owner: "transformacao", implementation: "specified", request: null, response: "DeclarativeUpdatePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_declarative_pipelines_id_updates_updateId_": { method: "GET", path: "/v1/declarative-pipelines/{id}/updates/{updateId}", owner: "transformacao", implementation: "specified", request: null, response: "DeclarativeUpdate", successStatus: 200, headers: [], query: [], pathParams: ["id","updateId"] },
  "get__v1_deletion_requests_id_": { method: "GET", path: "/v1/deletion-requests/{id}", owner: "fundacao", implementation: "specified", request: null, response: "DeletionRequest", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_discover": { method: "GET", path: "/v1/discover", owner: "dados", implementation: "specified", request: null, response: "DiscoverOverview", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_discover_domains": { method: "GET", path: "/v1/discover/domains", owner: "dados", implementation: "specified", request: null, response: "DiscoverDomainPage", successStatus: 200, headers: [], query: ["includeDeleted"], pathParams: [] },
  "get__v1_discover_domains_id_": { method: "GET", path: "/v1/discover/domains/{id}", owner: "dados", implementation: "specified", request: null, response: "DiscoverDomainItem", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_discover_pages": { method: "GET", path: "/v1/discover/pages", owner: "dados", implementation: "specified", request: null, response: "DiscoverKnowledgePagePage", successStatus: 200, headers: [], query: ["domain","includeDeleted","q"], pathParams: [] },
  "get__v1_discover_pages_id_": { method: "GET", path: "/v1/discover/pages/{id}", owner: "dados", implementation: "specified", request: null, response: "DiscoverKnowledgePage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_discover_settings": { method: "GET", path: "/v1/discover/settings", owner: "dados", implementation: "specified", request: null, response: "DiscoverSettings", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_discovery_id_": { method: "GET", path: "/v1/discovery/{id}", owner: "dados", implementation: "specified", request: null, response: "Discovery", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_document_agents": { method: "GET", path: "/v1/document-agents", owner: "tess", implementation: "implemented", request: null, response: "DocumentAgentPage", successStatus: 200, headers: [], query: ["cursor","kind","limit","mine","q","sort","trash"], pathParams: [] },
  "get__v1_document_agents_id_": { method: "GET", path: "/v1/document-agents/{id}", owner: "tess", implementation: "implemented", request: null, response: "DocumentAgent", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_document_agents_id_versions": { method: "GET", path: "/v1/document-agents/{id}/versions", owner: "tess", implementation: "implemented", request: null, response: "DocumentAgentVersionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_document_agents_id_versions_version_": { method: "GET", path: "/v1/document-agents/{id}/versions/{version}", owner: "tess", implementation: "implemented", request: null, response: "DocumentAgentVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_document_agents_id_versions_version_requests_key_": { method: "GET", path: "/v1/document-agents/{id}/versions/{version}/requests/{key}", owner: "tess", implementation: "implemented", request: null, response: "DocumentAgentReply", successStatus: 200, headers: [], query: [], pathParams: ["id","version","key"] },
  "get__v1_document_agents_trace_storage": { method: "GET", path: "/v1/document-agents/trace-storage", owner: "tess", implementation: "implemented", request: null, response: "DocumentAgentTraceStorage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_document_agents_traces": { method: "GET", path: "/v1/document-agents/traces", owner: "tess", implementation: "implemented", request: null, response: "DocumentAgentTracePage", successStatus: 200, headers: [], query: ["agentId","traceId"], pathParams: [] },
  "get__v1_document_parsing_jobs": { method: "GET", path: "/v1/document-parsing-jobs", owner: "tess", implementation: "implemented", request: null, response: "DocumentParsingJobPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_document_parsing_jobs_id_": { method: "GET", path: "/v1/document-parsing-jobs/{id}", owner: "tess", implementation: "implemented", request: null, response: "DocumentParsingJob", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_dropped_tables": { method: "GET", path: "/v1/dropped-tables", owner: "dados", implementation: "specified", request: null, response: "DroppedTablePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_engines": { method: "GET", path: "/v1/engines", owner: "fundacao", implementation: "specified", request: null, response: "EnginePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_engines_id_capabilities": { method: "GET", path: "/v1/engines/{id}/capabilities", owner: "fundacao", implementation: "specified", request: null, response: "EngineAdapter", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_engines_id_sizes": { method: "GET", path: "/v1/engines/{id}/sizes", owner: "fundacao", implementation: "specified", request: null, response: "ComputeSizePage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_evaluations_id_": { method: "GET", path: "/v1/evaluations/{id}", owner: "tess", implementation: "specified", request: null, response: "Evaluation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_events_id_": { method: "GET", path: "/v1/events/{id}", owner: "fundacao", implementation: "specified", request: null, response: "DomainEvent", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_experiments_id_": { method: "GET", path: "/v1/experiments/{id}", owner: "tess", implementation: "specified", request: null, response: "MlExperiment", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_external_locations": { method: "GET", path: "/v1/external-locations", owner: "dados", implementation: "specified", request: null, response: "ExternalLocationPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_external_locations_name_": { method: "GET", path: "/v1/external-locations/{name}", owner: "dados", implementation: "specified", request: null, response: "ExternalLocation", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_external_metadata": { method: "GET", path: "/v1/external-metadata", owner: "dados", implementation: "specified", request: null, response: "ExternalMetadataPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_external_metadata_name_": { method: "GET", path: "/v1/external-metadata/{name}", owner: "dados", implementation: "specified", request: null, response: "ExternalMetadata", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_external_metadata_name_lineage": { method: "GET", path: "/v1/external-metadata/{name}/lineage", owner: "dados", implementation: "specified", request: null, response: "ExternalLineagePage", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_favorites": { method: "GET", path: "/v1/favorites", owner: "fundacao", implementation: "specified", request: null, response: "ActivityPage", successStatus: 200, headers: [], query: ["cursor","kind","limit","since"], pathParams: [] },
  "get__v1_favorites_recents": { method: "GET", path: "/v1/favorites-recents", owner: "fundacao", implementation: "specified", request: null, response: "FavoritesRecents", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_features": { method: "GET", path: "/v1/features", owner: "tess", implementation: "implemented", request: null, response: "FeaturePage", successStatus: 200, headers: [], query: ["catalog","cursor","kind","limit","mine","q","schema","sort","tag","trash"], pathParams: [] },
  "get__v1_features_id_": { method: "GET", path: "/v1/features/{id}", owner: "tess", implementation: "implemented", request: null, response: "FeatureDefinition", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_features_id_consumers": { method: "GET", path: "/v1/features/{id}/consumers", owner: "tess", implementation: "implemented", request: null, response: "FeaturePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_feedback": { method: "GET", path: "/v1/feedback", owner: "fundacao", implementation: "specified", request: null, response: "FeedbackPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_files_id_": { method: "GET", path: "/v1/files/{id}", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceFile", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_files_id_comment_threads": { method: "GET", path: "/v1/files/{id}/comment-threads", owner: "transformacao", implementation: "implemented", request: null, response: "CommentThreadPage", successStatus: 200, headers: [], query: ["cursor","limit","state"], pathParams: ["id"] },
  "get__v1_files_id_comment_threads_threadId_": { method: "GET", path: "/v1/files/{id}/comment-threads/{threadId}", owner: "transformacao", implementation: "implemented", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "get__v1_files_id_executions_executionId_": { method: "GET", path: "/v1/files/{id}/executions/{executionId}", owner: "transformacao", implementation: "specified", request: null, response: "FileExecution", successStatus: 200, headers: [], query: [], pathParams: ["id","executionId"] },
  "get__v1_files_id_versions": { method: "GET", path: "/v1/files/{id}/versions", owner: "fundacao", implementation: "implemented", request: null, response: "WorkspaceFileVersionPage", successStatus: 200, headers: [], query: ["before","limit"], pathParams: ["id"] },
  "get__v1_files_id_versions_revision_": { method: "GET", path: "/v1/files/{id}/versions/{revision}", owner: "fundacao", implementation: "implemented", request: null, response: "WorkspaceFileVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","revision"] },
  "get__v1_folders_id_export": { method: "GET", path: "/v1/folders/{id}/export", owner: "fundacao", implementation: "specified", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["format"], pathParams: ["id"] },
  "get__v1_folders_id_items": { method: "GET", path: "/v1/folders/{id}/items", owner: "fundacao", implementation: "specified", request: null, response: "FolderPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_foreign_catalogs": { method: "GET", path: "/v1/foreign-catalogs", owner: "dados", implementation: "specified", request: null, response: "ForeignCatalogPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_foreign_catalogs_name_": { method: "GET", path: "/v1/foreign-catalogs/{name}", owner: "dados", implementation: "specified", request: null, response: "ForeignCatalog", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_foreign_catalogs_name_tables": { method: "GET", path: "/v1/foreign-catalogs/{name}/tables", owner: "dados", implementation: "specified", request: null, response: "ForeignTablePage", successStatus: 200, headers: [], query: ["cursor","limit","schema"], pathParams: ["name"] },
  "get__v1_foreign_catalogs_name_tables_schema_table_": { method: "GET", path: "/v1/foreign-catalogs/{name}/tables/{schema}/{table}", owner: "dados", implementation: "specified", request: null, response: "ForeignTable", successStatus: 200, headers: [], query: [], pathParams: ["name","schema","table"] },
  "get__v1_functions": { method: "GET", path: "/v1/functions", owner: "dados", implementation: "specified", request: null, response: "FunctionPage", successStatus: 200, headers: [], query: ["catalog","schema"], pathParams: [] },
  "get__v1_functions_catalog_schema_function_": { method: "GET", path: "/v1/functions/{catalog}/{schema}/{function}", owner: "dados", implementation: "specified", request: null, response: "Function", successStatus: 200, headers: [], query: [], pathParams: ["catalog","schema","function"] },
  "get__v1_git_credentials": { method: "GET", path: "/v1/git-credentials", owner: "fundacao", implementation: "specified", request: null, response: "GitCredentialPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_git_folders": { method: "GET", path: "/v1/git-folders", owner: "fundacao", implementation: "specified", request: null, response: "GitFolderPage", successStatus: 200, headers: [], query: ["containing"], pathParams: [] },
  "get__v1_git_folders_id_": { method: "GET", path: "/v1/git-folders/{id}", owner: "fundacao", implementation: "specified", request: null, response: "GitFolder", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_git_folders_id_branches": { method: "GET", path: "/v1/git-folders/{id}/branches", owner: "fundacao", implementation: "specified", request: null, response: "GitBranchPage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_governed_tags": { method: "GET", path: "/v1/governed-tags", owner: "dados", implementation: "specified", request: null, response: "GovernedTagPage", successStatus: 200, headers: [], query: ["q","type"], pathParams: [] },
  "get__v1_governed_tags_id_": { method: "GET", path: "/v1/governed-tags/{id}", owner: "dados", implementation: "specified", request: null, response: "GovernedTagDetail", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_graph_views_id_": { method: "GET", path: "/v1/graph-views/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "GraphView", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_group_nesting": { method: "GET", path: "/v1/group-nesting", owner: "dados", implementation: "specified", request: null, response: "GroupNestingPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_hosted_apps": { method: "GET", path: "/v1/hosted-apps", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedAppPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_hosted_apps_name_": { method: "GET", path: "/v1/hosted-apps/{name}", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedApp", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_hosted_apps_name_deployments": { method: "GET", path: "/v1/hosted-apps/{name}/deployments", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedAppDeploymentPage", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_hosted_apps_name_logs": { method: "GET", path: "/v1/hosted-apps/{name}/logs", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedAppLogPage", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_hosted_apps_name_resources": { method: "GET", path: "/v1/hosted-apps/{name}/resources", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedAppResourcePage", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_hosted_apps_name_user_authorization": { method: "GET", path: "/v1/hosted-apps/{name}/user-authorization", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedAppUserAuthorization", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_ideas": { method: "GET", path: "/v1/ideas", owner: "fundacao", implementation: "specified", request: null, response: "IdeaPage", successStatus: 200, headers: [], query: ["cursor","limit","mine","q","sort","state"], pathParams: [] },
  "get__v1_ideas_id_": { method: "GET", path: "/v1/ideas/{id}", owner: "fundacao", implementation: "specified", request: null, response: "Idea", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_import_runs_id_": { method: "GET", path: "/v1/import-runs/{id}", owner: "dados", implementation: "specified", request: null, response: "ImportRun", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_improvements_id_": { method: "GET", path: "/v1/improvements/{id}", owner: "tess", implementation: "specified", request: null, response: "ImprovementProposal", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_indexes_id_": { method: "GET", path: "/v1/indexes/{id}", owner: "dados", implementation: "specified", request: null, response: "IndexDefinition", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ingestion_uploads_id_": { method: "GET", path: "/v1/ingestion-uploads/{id}", owner: "dados", implementation: "specified", request: null, response: "IngestionUpload", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ingestions": { method: "GET", path: "/v1/ingestions", owner: "dados", implementation: "specified", request: null, response: "IngestionPage", successStatus: 200, headers: [], query: ["connector","cursor","limit"], pathParams: [] },
  "get__v1_ingestions_id_": { method: "GET", path: "/v1/ingestions/{id}", owner: "dados", implementation: "specified", request: null, response: "IngestionReceipt", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_installation": { method: "GET", path: "/v1/installation", owner: "operacao", implementation: "specified", request: null, response: "Installation", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_installation_update": { method: "GET", path: "/v1/installation/update", owner: "operacao", implementation: "specified", request: null, response: "InstallationUpdate", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_jobs": { method: "GET", path: "/v1/jobs", owner: "transformacao", implementation: "specified", request: null, response: "JobPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_jobs_id_": { method: "GET", path: "/v1/jobs/{id}", owner: "transformacao", implementation: "specified", request: null, response: "Job", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_jobs_id_output_tables": { method: "GET", path: "/v1/jobs/{id}/output-tables", owner: "dados", implementation: "specified", request: null, response: "JobOutputTables", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_jobs_id_runs": { method: "GET", path: "/v1/jobs/{id}/runs", owner: "transformacao", implementation: "specified", request: null, response: "JobRunPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_jobs_id_runs_runId_": { method: "GET", path: "/v1/jobs/{id}/runs/{runId}", owner: "transformacao", implementation: "specified", request: null, response: "JobRun", successStatus: 200, headers: [], query: [], pathParams: ["id","runId"] },
  "get__v1_knowledge_chunks_id_": { method: "GET", path: "/v1/knowledge-chunks/{id}", owner: "tess", implementation: "specified", request: null, response: "KnowledgeChunk", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_lakebase_cdf_feeds": { method: "GET", path: "/v1/lakebase-cdf-feeds", owner: "dados", implementation: "implemented", request: null, response: "LakebaseCdfFeedPage", successStatus: 200, headers: [], query: ["branch","projectId"], pathParams: [] },
  "get__v1_lakebase_cdf_feeds_id_": { method: "GET", path: "/v1/lakebase-cdf-feeds/{id}", owner: "dados", implementation: "implemented", request: null, response: "LakebaseCdfFeed", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_lakebase_cdf_feeds_id_tables": { method: "GET", path: "/v1/lakebase-cdf-feeds/{id}/tables", owner: "dados", implementation: "implemented", request: null, response: "LakebaseCdfTablePage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_lakebase_id_": { method: "GET", path: "/v1/lakebase/{id}", owner: "dados", implementation: "specified", request: null, response: "Lakebase", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_lakebase_projects": { method: "GET", path: "/v1/lakebase/projects", owner: "dados", implementation: "implemented", request: null, response: "LakebaseProjectPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_lakebase_projects_id_": { method: "GET", path: "/v1/lakebase/projects/{id}", owner: "dados", implementation: "implemented", request: null, response: "LakebaseProject", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_lakebase_projects_id_branches": { method: "GET", path: "/v1/lakebase/projects/{id}/branches", owner: "dados", implementation: "implemented", request: null, response: "LakebaseBranchPage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_lakebase_projects_id_branches_branchId_": { method: "GET", path: "/v1/lakebase/projects/{id}/branches/{branchId}", owner: "dados", implementation: "implemented", request: null, response: "LakebaseBranch", successStatus: 200, headers: [], query: [], pathParams: ["id","branchId"] },
  "get__v1_lakebase_projects_id_data_api_schema_table_": { method: "GET", path: "/v1/lakebase/projects/{id}/data-api/{schema}/{table}", owner: "dados", implementation: "implemented", request: null, response: "LakebaseDataApiRows", successStatus: 200, headers: [], query: ["limit","offset","order","select"], pathParams: ["id","schema","table"] },
  "get__v1_lakebase_projects_id_metrics": { method: "GET", path: "/v1/lakebase/projects/{id}/metrics", owner: "dados", implementation: "implemented", request: null, response: "LakebaseMetrics", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_lakebase_projects_id_metrics_activity": { method: "GET", path: "/v1/lakebase/projects/{id}/metrics/activity", owner: "dados", implementation: "implemented", request: null, response: "LakebaseConnectionActivityHistory", successStatus: 200, headers: [], query: ["window"], pathParams: ["id"] },
  "get__v1_lakebase_projects_id_restore_window": { method: "GET", path: "/v1/lakebase/projects/{id}/restore-window", owner: "dados", implementation: "implemented", request: null, response: "LakebaseRestoreWindow", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_lakebase_projects_id_tables": { method: "GET", path: "/v1/lakebase/projects/{id}/tables", owner: "dados", implementation: "implemented", request: null, response: "LakebaseTablePage", successStatus: 200, headers: [], query: ["branch"], pathParams: ["id"] },
  "get__v1_lineage_graph": { method: "GET", path: "/v1/lineage-graph", owner: "dados", implementation: "specified", request: null, response: "LineageGraph", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_lineage_id_": { method: "GET", path: "/v1/lineage/{id}", owner: "dados", implementation: "specified", request: null, response: "unknown", successStatus: 200, headers: [], query: ["catalog","columns","direction","rootKind","since","type"], pathParams: ["id"] },
  "get__v1_managed_connectors": { method: "GET", path: "/v1/managed-connectors", owner: "dados", implementation: "specified", request: null, response: "ManagedConnectorRegistry", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_managed_connectors_oauth_callback": { method: "GET", path: "/v1/managed-connectors/oauth/callback", owner: "dados", implementation: "specified", request: null, response: "ManagedOAuthResult", successStatus: 200, headers: [], query: ["code","error","state"], pathParams: [] },
  "get__v1_map_drawings": { method: "GET", path: "/v1/map-drawings", owner: "aplicacoes", implementation: "specified", request: null, response: "MapDrawingPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_map_drawings_id_": { method: "GET", path: "/v1/map-drawings/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "MapDrawing", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_map_regions": { method: "GET", path: "/v1/map-regions", owner: "aplicacoes", implementation: "specified", request: null, response: "MapRegionPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_map_regions_id_tiles": { method: "GET", path: "/v1/map-regions/{id}/tiles", owner: "aplicacoes", implementation: "specified", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_marketplace_access": { method: "GET", path: "/v1/marketplace/access", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceAccessPage", successStatus: 200, headers: [], query: ["cursor","limit","listingId","manage","mode","q","status"], pathParams: [] },
  "get__v1_marketplace_listings": { method: "GET", path: "/v1/marketplace/listings", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceListingPage", successStatus: 200, headers: [], query: ["access","categories","category","cursor","limit","manage","providerId","providers","q","sort"], pathParams: [] },
  "get__v1_marketplace_listings_id_": { method: "GET", path: "/v1/marketplace/listings/{id}", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceListing", successStatus: 200, headers: [], query: ["manage"], pathParams: ["id"] },
  "get__v1_marketplace_providers": { method: "GET", path: "/v1/marketplace/providers", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceProviderPage", successStatus: 200, headers: [], query: ["cursor","limit","manage"], pathParams: [] },
  "get__v1_marketplace_providers_id_": { method: "GET", path: "/v1/marketplace/providers/{id}", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceProvider", successStatus: 200, headers: [], query: ["manage"], pathParams: ["id"] },
  "get__v1_markings": { method: "GET", path: "/v1/markings", owner: "dados", implementation: "specified", request: null, response: "MarkingCategoryPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_markings_resources_kind_id_": { method: "GET", path: "/v1/markings/resources/{kind}/{id}", owner: "dados", implementation: "specified", request: null, response: "ResourceMarkingPage", successStatus: 200, headers: [], query: [], pathParams: ["kind","id"] },
  "get__v1_memories": { method: "GET", path: "/v1/memories", owner: "tess", implementation: "specified", request: null, response: "MemoryPage", successStatus: 200, headers: [], query: ["binding","limit","scope","state"], pathParams: [] },
  "get__v1_memories_id_": { method: "GET", path: "/v1/memories/{id}", owner: "tess", implementation: "specified", request: null, response: "Memory", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_memories_id_history": { method: "GET", path: "/v1/memories/{id}/history", owner: "tess", implementation: "specified", request: null, response: "MemoryHistory", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_metastore": { method: "GET", path: "/v1/metastore", owner: "dados", implementation: "specified", request: null, response: "Metastore", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_metering_id_": { method: "GET", path: "/v1/metering/{id}", owner: "operacao", implementation: "specified", request: null, response: "Metering", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_metric_views": { method: "GET", path: "/v1/metric-views", owner: "transformacao", implementation: "specified", request: null, response: "MetricViewPage", successStatus: 200, headers: [], query: ["cursor","limit","trashed"], pathParams: [] },
  "get__v1_metric_views_id_": { method: "GET", path: "/v1/metric-views/{id}", owner: "transformacao", implementation: "specified", request: null, response: "MetricView", successStatus: 200, headers: [], query: ["version"], pathParams: ["id"] },
  "get__v1_metrics_id_": { method: "GET", path: "/v1/metrics/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "SemanticMetric", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_migration_projects": { method: "GET", path: "/v1/migration-projects", owner: "dados", implementation: "implemented", request: null, response: "SqlMigrationProjectPage", successStatus: 200, headers: [], query: ["after","parentId"], pathParams: [] },
  "get__v1_migration_projects_id_": { method: "GET", path: "/v1/migration-projects/{id}", owner: "dados", implementation: "implemented", request: null, response: "SqlMigrationProjectDetail", successStatus: 200, headers: [], query: ["trash"], pathParams: ["id"] },
  "get__v1_migration_projects_id_analyses_analysisId_": { method: "GET", path: "/v1/migration-projects/{id}/analyses/{analysisId}", owner: "dados", implementation: "implemented", request: null, response: "SqlMigrationReport", successStatus: 200, headers: [], query: [], pathParams: ["id","analysisId"] },
  "get__v1_migrations_id_": { method: "GET", path: "/v1/migrations/{id}", owner: "dados", implementation: "specified", request: null, response: "MigrationProject", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_model_endpoints_id_": { method: "GET", path: "/v1/model-endpoints/{id}", owner: "tess", implementation: "implemented", request: null, response: "ModelEndpoint", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_model_invocations_id_": { method: "GET", path: "/v1/model-invocations/{id}", owner: "tess", implementation: "specified", request: null, response: "ModelInvocation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_models_id_": { method: "GET", path: "/v1/models/{id}", owner: "tess", implementation: "specified", request: null, response: "Model", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_notebooks_id_": { method: "GET", path: "/v1/notebooks/{id}", owner: "transformacao", implementation: "specified", request: null, response: "NotebookReadResponse", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_notebooks_id_comment_threads": { method: "GET", path: "/v1/notebooks/{id}/comment-threads", owner: "transformacao", implementation: "specified", request: null, response: "CommentThreadPage", successStatus: 200, headers: [], query: ["cursor","limit","state"], pathParams: ["id"] },
  "get__v1_notebooks_id_comment_threads_threadId_": { method: "GET", path: "/v1/notebooks/{id}/comment-threads/{threadId}", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "get__v1_notebooks_id_executions_executionId_": { method: "GET", path: "/v1/notebooks/{id}/executions/{executionId}", owner: "transformacao", implementation: "specified", request: null, response: "NotebookExecution", successStatus: 200, headers: [], query: [], pathParams: ["id","executionId"] },
  "get__v1_notebooks_id_executions_executionId_outputs": { method: "GET", path: "/v1/notebooks/{id}/executions/{executionId}/outputs", owner: "transformacao", implementation: "specified", request: null, response: "NotebookOutputPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id","executionId"] },
  "get__v1_notebooks_id_presence": { method: "GET", path: "/v1/notebooks/{id}/presence", owner: "transformacao", implementation: "specified", request: null, response: "PresenceList", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_notebooks_id_versions": { method: "GET", path: "/v1/notebooks/{id}/versions", owner: "transformacao", implementation: "specified", request: null, response: "NotebookVersionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_notebooks_id_versions_version_": { method: "GET", path: "/v1/notebooks/{id}/versions/{version}", owner: "transformacao", implementation: "specified", request: null, response: "NotebookDocument", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_notification_deliveries_id_": { method: "GET", path: "/v1/notification-deliveries/{id}", owner: "acoes", implementation: "specified", request: null, response: "NotificationDelivery", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_notification_destinations": { method: "GET", path: "/v1/notification-destinations", owner: "acoes", implementation: "specified", request: null, response: "NotificationDestinationPage", successStatus: 200, headers: [], query: ["cursor","limit","usable"], pathParams: [] },
  "get__v1_notification_destinations_id_": { method: "GET", path: "/v1/notification-destinations/{id}", owner: "acoes", implementation: "specified", request: null, response: "NotificationDestination", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_oauth_clients_id_": { method: "GET", path: "/v1/oauth-clients/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "OAuthClient", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_object_exploration_folders": { method: "GET", path: "/v1/object-exploration-folders", owner: "ontologia", implementation: "implemented", request: null, response: "ObjectExplorationFolderPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_object_explorations": { method: "GET", path: "/v1/object-explorations", owner: "ontologia", implementation: "implemented", request: null, response: "ObjectExplorationPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_object_explorations_id_": { method: "GET", path: "/v1/object-explorations/{id}", owner: "ontologia", implementation: "implemented", request: null, response: "ObjectExploration", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_object_interfaces": { method: "GET", path: "/v1/object-interfaces", owner: "ontologia", implementation: "specified", request: null, response: "ObjectInterfacePage", successStatus: 200, headers: [], query: ["archived"], pathParams: [] },
  "get__v1_object_interfaces_id_": { method: "GET", path: "/v1/object-interfaces/{id}", owner: "ontologia", implementation: "specified", request: null, response: "ObjectInterface", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_object_interfaces_id_objects_objectId_links_link_": { method: "GET", path: "/v1/object-interfaces/{id}/objects/{objectId}/links/{link}", owner: "ontologia", implementation: "specified", request: null, response: "ObjectRelationList", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id","objectId","link"] },
  "get__v1_object_storage_connections": { method: "GET", path: "/v1/object-storage-connections", owner: "dados", implementation: "specified", request: null, response: "ObjectStorageConnectionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_object_storage_connections_id_": { method: "GET", path: "/v1/object-storage-connections/{id}", owner: "dados", implementation: "specified", request: null, response: "ObjectStorageConnection", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_object_storage_ingestions_id_": { method: "GET", path: "/v1/object-storage-ingestions/{id}", owner: "dados", implementation: "specified", request: null, response: "ObjectStorageIngestion", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_object_storage_operations_id_": { method: "GET", path: "/v1/object-storage-operations/{id}", owner: "dados", implementation: "specified", request: null, response: "ObjectStorageOperation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_object_storage_operations_id_content": { method: "GET", path: "/v1/object-storage-operations/{id}/content", owner: "dados", implementation: "specified", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_object_storage_schedules": { method: "GET", path: "/v1/object-storage-schedules", owner: "dados", implementation: "specified", request: null, response: "ObjectStorageSchedulePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_object_type_groups": { method: "GET", path: "/v1/object-type-groups", owner: "ontologia", implementation: "specified", request: null, response: "ObjectTypeGroupList", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_object_type_groups_id_": { method: "GET", path: "/v1/object-type-groups/{id}", owner: "ontologia", implementation: "specified", request: null, response: "ObjectTypeGroup", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_object_types": { method: "GET", path: "/v1/object-types", owner: "ontologia", implementation: "specified", request: null, response: "ObjectTypeList", successStatus: 200, headers: [], query: ["cursor","group","limit","q"], pathParams: [] },
  "get__v1_object_types_id_": { method: "GET", path: "/v1/object-types/{id}", owner: "ontologia", implementation: "specified", request: null, response: "ObjectTypeDetail", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_object_types_id_versions_version_": { method: "GET", path: "/v1/object-types/{id}/versions/{version}", owner: "ontologia", implementation: "specified", request: null, response: "ObjectTypeVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_object_types_id_view_layout": { method: "GET", path: "/v1/object-types/{id}/view-layout", owner: "aplicacoes", implementation: "specified", request: null, response: "ObjectViewLayout", successStatus: 200, headers: [], query: ["view"], pathParams: ["id"] },
  "get__v1_object_types_id_writeback": { method: "GET", path: "/v1/object-types/{id}/writeback", owner: "ontologia", implementation: "specified", request: null, response: "ObjectWritebackStatus", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_objects": { method: "GET", path: "/v1/objects", owner: "ontologia", implementation: "specified", request: null, response: "ObjectList", successStatus: 200, headers: [], query: ["cursor","limit","q","type"], pathParams: [] },
  "get__v1_objects_id_": { method: "GET", path: "/v1/objects/{id}", owner: "ontologia", implementation: "specified", request: null, response: "ObjectRecord", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_objects_id_comment_threads": { method: "GET", path: "/v1/objects/{id}/comment-threads", owner: "transformacao", implementation: "specified", request: null, response: "CommentThreadPage", successStatus: 200, headers: [], query: ["cursor","limit","state"], pathParams: ["id"] },
  "get__v1_objects_id_comment_threads_threadId_": { method: "GET", path: "/v1/objects/{id}/comment-threads/{threadId}", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "get__v1_objects_id_properties_property_extractions": { method: "GET", path: "/v1/objects/{id}/properties/{property}/extractions", owner: "tess", implementation: "specified", request: null, response: "MediaExtractionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id","property"] },
  "get__v1_objects_id_properties_property_extractions_extractionId_": { method: "GET", path: "/v1/objects/{id}/properties/{property}/extractions/{extractionId}", owner: "tess", implementation: "specified", request: null, response: "MediaExtraction", successStatus: 200, headers: [], query: [], pathParams: ["id","property","extractionId"] },
  "get__v1_objects_id_properties_property_extractions_extractionId_segments": { method: "GET", path: "/v1/objects/{id}/properties/{property}/extractions/{extractionId}/segments", owner: "tess", implementation: "specified", request: null, response: "MediaExtractionSegmentPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: ["id","property","extractionId"] },
  "get__v1_objects_id_relations": { method: "GET", path: "/v1/objects/{id}/relations", owner: "ontologia", implementation: "specified", request: null, response: "ObjectRelationList", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_odata_connections": { method: "GET", path: "/v1/odata-connections", owner: "dados", implementation: "specified", request: null, response: "ODataConnectionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_odata_connections_id_": { method: "GET", path: "/v1/odata-connections/{id}", owner: "dados", implementation: "specified", request: null, response: "ODataConnection", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_odata_connections_id_schemas": { method: "GET", path: "/v1/odata-connections/{id}/schemas", owner: "dados", implementation: "specified", request: null, response: "ODataSchemaPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_odata_connections_id_tables": { method: "GET", path: "/v1/odata-connections/{id}/tables", owner: "dados", implementation: "specified", request: null, response: "ODataTablePage", successStatus: 200, headers: [], query: ["cursor","limit","schema"], pathParams: ["id"] },
  "get__v1_odata_ingestions_id_": { method: "GET", path: "/v1/odata-ingestions/{id}", owner: "dados", implementation: "specified", request: null, response: "ODataOperation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_odata_schedules": { method: "GET", path: "/v1/odata-schedules", owner: "dados", implementation: "specified", request: null, response: "ODataSchedulePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_odata_schedules_id_": { method: "GET", path: "/v1/odata-schedules/{id}", owner: "dados", implementation: "specified", request: null, response: "ODataSchedule", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ontology_branches": { method: "GET", path: "/v1/ontology-branches", owner: "ontologia", implementation: "specified", request: null, response: "OntologyBranchPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_ontology_branches_id_": { method: "GET", path: "/v1/ontology-branches/{id}", owner: "ontologia", implementation: "specified", request: null, response: "OntologyBranch", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ontology_branches_id_activity": { method: "GET", path: "/v1/ontology-branches/{id}/activity", owner: "ontologia", implementation: "specified", request: null, response: "OntologyBranchActivityPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_ontology_branches_id_diff": { method: "GET", path: "/v1/ontology-branches/{id}/diff", owner: "ontologia", implementation: "specified", request: null, response: "OntologyBranchDiff", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ontology_branches_id_object_types": { method: "GET", path: "/v1/ontology-branches/{id}/object-types", owner: "ontologia", implementation: "specified", request: null, response: "ObjectTypeList", successStatus: 200, headers: [], query: ["cursor","group","limit","q"], pathParams: ["id"] },
  "get__v1_ontology_branches_id_object_types_typeId_": { method: "GET", path: "/v1/ontology-branches/{id}/object-types/{typeId}", owner: "ontologia", implementation: "specified", request: null, response: "ObjectTypeDetail", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id","typeId"] },
  "get__v1_ontology_branches_id_resources_kind_resourceId_": { method: "GET", path: "/v1/ontology-branches/{id}/resources/{kind}/{resourceId}", owner: "ontologia", implementation: "specified", request: null, response: "OntologyBranchResource", successStatus: 200, headers: [], query: [], pathParams: ["id","kind","resourceId"] },
  "get__v1_ontology_cleanup": { method: "GET", path: "/v1/ontology-cleanup", owner: "ontologia", implementation: "specified", request: null, response: "OntologyCleanupList", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_ontology_function_executions_id_": { method: "GET", path: "/v1/ontology-function-executions/{id}", owner: "ontologia", implementation: "specified", request: null, response: "OntologyFunctionExecution", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ontology_functions": { method: "GET", path: "/v1/ontology-functions", owner: "ontologia", implementation: "specified", request: null, response: "OntologyFunctionPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_ontology_functions_id_": { method: "GET", path: "/v1/ontology-functions/{id}", owner: "ontologia", implementation: "specified", request: null, response: "OntologyFunction", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ontology_functions_id_draft": { method: "GET", path: "/v1/ontology-functions/{id}/draft", owner: "ontologia", implementation: "specified", request: null, response: "OntologyFunctionDraftState", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ontology_functions_id_insights": { method: "GET", path: "/v1/ontology-functions/{id}/insights", owner: "ontologia", implementation: "specified", request: null, response: "OntologyFunctionInsights", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ontology_functions_id_versions": { method: "GET", path: "/v1/ontology-functions/{id}/versions", owner: "ontologia", implementation: "specified", request: null, response: "OntologyFunctionVersionPage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_ontology_functions_id_versions_version_": { method: "GET", path: "/v1/ontology-functions/{id}/versions/{version}", owner: "ontologia", implementation: "specified", request: null, response: "OntologyFunctionVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_ontology_health": { method: "GET", path: "/v1/ontology-health", owner: "ontologia", implementation: "specified", request: null, response: "OntologyHealthReport", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_ontology_suggestions_id_": { method: "GET", path: "/v1/ontology-suggestions/{id}", owner: "ontologia", implementation: "specified", request: null, response: "OntologySuggestion", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_catalogs": { method: "GET", path: "/v1/open-sharing/catalogs", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingCatalogPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_open_sharing_catalogs_name_": { method: "GET", path: "/v1/open-sharing/catalogs/{name}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingCatalog", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_open_sharing_catalogs_name_tables": { method: "GET", path: "/v1/open-sharing/catalogs/{name}/tables", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingTablePage", successStatus: 200, headers: [], query: ["cursor","limit","schema"], pathParams: ["name"] },
  "get__v1_open_sharing_catalogs_name_tables_schema_table_": { method: "GET", path: "/v1/open-sharing/catalogs/{name}/tables/{schema}/{table}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingTable", successStatus: 200, headers: [], query: [], pathParams: ["name","schema","table"] },
  "get__v1_open_sharing_catalogs_name_tables_schema_table_rows": { method: "GET", path: "/v1/open-sharing/catalogs/{name}/tables/{schema}/{table}/rows", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingTableRows", successStatus: 200, headers: [], query: ["limit"], pathParams: ["name","schema","table"] },
  "get__v1_open_sharing_context": { method: "GET", path: "/v1/open-sharing/context", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingContext", successStatus: 200, headers: [], query: ["q"], pathParams: [] },
  "get__v1_open_sharing_models_received": { method: "GET", path: "/v1/open-sharing/models/received", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingModelReceivedPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_open_sharing_notebooks_received": { method: "GET", path: "/v1/open-sharing/notebooks/received", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingNotebookReceivedPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_open_sharing_protocol_publisher_shares": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolSharePage", successStatus: 200, headers: [], query: ["maxResults","pageToken"], pathParams: ["publisher"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolShareResponse", successStatus: 200, headers: [], query: [], pathParams: ["publisher","share"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_all_tables": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/all-tables", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolTablePage", successStatus: 200, headers: [], query: ["maxResults","pageToken"], pathParams: ["publisher","share"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_models": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/models", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolModelPage", successStatus: 200, headers: [], query: ["maxResults","pageToken"], pathParams: ["publisher","share"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_models_alias_versions_version_artifact": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/models/{alias}/versions/{version}/artifact", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolFile", successStatus: 200, headers: [], query: [], pathParams: ["publisher","share","alias","version"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_notebooks": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/notebooks", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolNotebookPage", successStatus: 200, headers: [], query: ["maxResults","pageToken"], pathParams: ["publisher","share"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_notebooks_alias_": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/notebooks/{alias}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingNotebookPreview", successStatus: 200, headers: [], query: [], pathParams: ["publisher","share","alias"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_schemas": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/schemas", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolSchemaPage", successStatus: 200, headers: [], query: ["maxResults","pageToken"], pathParams: ["publisher","share"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_schemas_schema_tables": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolTablePage", successStatus: 200, headers: [], query: ["maxResults","pageToken"], pathParams: ["publisher","share","schema"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_volumes": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/volumes", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolVolumePage", successStatus: 200, headers: [], query: ["maxResults","pageToken"], pathParams: ["publisher","share"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_volumes_alias_entries": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/volumes/{alias}/entries", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolVolumeEntryPage", successStatus: 200, headers: [], query: ["maxResults","pageToken","path"], pathParams: ["publisher","share","alias"] },
  "get__v1_open_sharing_protocol_publisher_shares_share_volumes_alias_files": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/volumes/{alias}/files", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProtocolFile", successStatus: 200, headers: [], query: ["path"], pathParams: ["publisher","share","alias"] },
  "get__v1_open_sharing_providers": { method: "GET", path: "/v1/open-sharing/providers", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProviderPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_open_sharing_providers_id_": { method: "GET", path: "/v1/open-sharing/providers/{id}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProvider", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_providers_id_shares": { method: "GET", path: "/v1/open-sharing/providers/{id}/shares", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProviderSharePage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_providers_id_shares_share_schemas": { method: "GET", path: "/v1/open-sharing/providers/{id}/shares/{share}/schemas", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProviderSchemaPage", successStatus: 200, headers: [], query: [], pathParams: ["id","share"] },
  "get__v1_open_sharing_providers_id_shares_share_schemas_schema_tables": { method: "GET", path: "/v1/open-sharing/providers/{id}/shares/{share}/schemas/{schema}/tables", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingProviderTablePage", successStatus: 200, headers: [], query: [], pathParams: ["id","share","schema"] },
  "get__v1_open_sharing_received": { method: "GET", path: "/v1/open-sharing/received", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingReceivedPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_open_sharing_received_publisher_id_models_alias_": { method: "GET", path: "/v1/open-sharing/received/{publisher}/{id}/models/{alias}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingModelMember", successStatus: 200, headers: [], query: [], pathParams: ["publisher","id","alias"] },
  "get__v1_open_sharing_received_publisher_id_models_alias_versions_version_artifact": { method: "GET", path: "/v1/open-sharing/received/{publisher}/{id}/models/{alias}/versions/{version}/artifact", owner: "tess", implementation: "implemented", request: null, response: "PortableModelArtifact", successStatus: 200, headers: [], query: [], pathParams: ["publisher","id","alias","version"] },
  "get__v1_open_sharing_received_publisher_id_notebooks_alias_": { method: "GET", path: "/v1/open-sharing/received/{publisher}/{id}/notebooks/{alias}", owner: "transformacao", implementation: "implemented", request: null, response: "OpenSharingNotebookPreview", successStatus: 200, headers: [], query: [], pathParams: ["publisher","id","alias"] },
  "get__v1_open_sharing_received_publisher_id_volumes_alias_entries": { method: "GET", path: "/v1/open-sharing/received/{publisher}/{id}/volumes/{alias}/entries", owner: "dados", implementation: "implemented", request: null, response: "VolumeEntryPage", successStatus: 200, headers: [], query: ["cursor","limit","path"], pathParams: ["publisher","id","alias"] },
  "get__v1_open_sharing_received_publisher_id_volumes_alias_files": { method: "GET", path: "/v1/open-sharing/received/{publisher}/{id}/volumes/{alias}/files", owner: "dados", implementation: "implemented", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["path"], pathParams: ["publisher","id","alias"] },
  "get__v1_open_sharing_recipients": { method: "GET", path: "/v1/open-sharing/recipients", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingRecipientPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_open_sharing_recipients_id_": { method: "GET", path: "/v1/open-sharing/recipients/{id}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingRecipient", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_recipients_id_activation": { method: "GET", path: "/v1/open-sharing/recipients/{id}/activation", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingActivation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_recipients_id_oidc_policy": { method: "GET", path: "/v1/open-sharing/recipients/{id}/oidc-policy", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingOidcPolicy", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_shares": { method: "GET", path: "/v1/open-sharing/shares", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingSharePage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_open_sharing_shares_id_": { method: "GET", path: "/v1/open-sharing/shares/{id}", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingShare", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_shares_id_delivery": { method: "GET", path: "/v1/open-sharing/shares/{id}/delivery", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingDelivery", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_shares_id_models": { method: "GET", path: "/v1/open-sharing/shares/{id}/models", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingModelPage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_shares_id_notebooks": { method: "GET", path: "/v1/open-sharing/shares/{id}/notebooks", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingNotebookPage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_shares_id_volumes": { method: "GET", path: "/v1/open-sharing/shares/{id}/volumes", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingVolumePage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_open_sharing_volumes_received": { method: "GET", path: "/v1/open-sharing/volumes/received", owner: "dados", implementation: "implemented", request: null, response: "OpenSharingVolumeReceivedPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_partner_connect_partners": { method: "GET", path: "/v1/partner-connect/partners", owner: "dados", implementation: "specified", request: null, response: "PartnerConnectCatalog", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_partner_connections": { method: "GET", path: "/v1/partner-connections", owner: "dados", implementation: "specified", request: null, response: "PartnerConnectionPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_partner_connections_id_": { method: "GET", path: "/v1/partner-connections/{id}", owner: "dados", implementation: "specified", request: null, response: "PartnerConnection", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_permissions_kind_id_": { method: "GET", path: "/v1/permissions/{kind}/{id}", owner: "fundacao", implementation: "specified", request: null, response: "ItemPermissions", successStatus: 200, headers: [], query: [], pathParams: ["kind","id"] },
  "get__v1_pipelines": { method: "GET", path: "/v1/pipelines", owner: "transformacao", implementation: "specified", request: null, response: "PipelinePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_pipelines_executions_id_": { method: "GET", path: "/v1/pipelines/executions/{id}", owner: "transformacao", implementation: "specified", request: null, response: "PipelineExecution", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_pipelines_id_runs": { method: "GET", path: "/v1/pipelines/{id}/runs", owner: "transformacao", implementation: "specified", request: null, response: "PipelineRunPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_pipelines_id_versions_version_": { method: "GET", path: "/v1/pipelines/{id}/versions/{version}", owner: "transformacao", implementation: "specified", request: null, response: "PipelineVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_platform_config": { method: "GET", path: "/v1/platform-config", owner: "fundacao", implementation: "specified", request: null, response: "PlatformConfigPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_platform_config_key_history": { method: "GET", path: "/v1/platform-config/{key}/history", owner: "fundacao", implementation: "specified", request: null, response: "PlatformConfigHistory", successStatus: 200, headers: [], query: [], pathParams: ["key"] },
  "get__v1_playground_models": { method: "GET", path: "/v1/playground/models", owner: "tess", implementation: "specified", request: null, response: "PlaygroundModels", successStatus: 200, headers: [], query: ["model","policy"], pathParams: [] },
  "get__v1_playground_requests_key_": { method: "GET", path: "/v1/playground/requests/{key}", owner: "tess", implementation: "specified", request: null, response: "PlaygroundReply", successStatus: 200, headers: [], query: [], pathParams: ["key"] },
  "get__v1_policies": { method: "GET", path: "/v1/policies", owner: "dados", implementation: "specified", request: null, response: "DataPolicyPage", successStatus: 200, headers: [], query: ["includeInherited","securable","type"], pathParams: [] },
  "get__v1_preferences": { method: "GET", path: "/v1/preferences", owner: "fundacao", implementation: "specified", request: null, response: "Preferences", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_principals": { method: "GET", path: "/v1/principals", owner: "fundacao", implementation: "specified", request: null, response: "PrincipalPage", successStatus: 200, headers: [], query: ["q"], pathParams: [] },
  "get__v1_promotion_plans_id_": { method: "GET", path: "/v1/promotion-plans/{id}", owner: "fundacao", implementation: "specified", request: null, response: "PromotionPlan", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_providers_id_": { method: "GET", path: "/v1/providers/{id}", owner: "tess", implementation: "specified", request: null, response: "Provider", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_queries": { method: "GET", path: "/v1/queries", owner: "transformacao", implementation: "specified", request: null, response: "SavedQueryPage", successStatus: 200, headers: [], query: ["cursor","favorite","limit","modifiedSince","owner","parentId","popular","q","shared","sort","tag"], pathParams: [] },
  "get__v1_queries_id_": { method: "GET", path: "/v1/queries/{id}", owner: "transformacao", implementation: "specified", request: null, response: "SavedQuery", successStatus: 200, headers: [], query: ["version"], pathParams: ["id"] },
  "get__v1_queries_id_comment_threads": { method: "GET", path: "/v1/queries/{id}/comment-threads", owner: "transformacao", implementation: "specified", request: null, response: "CommentThreadPage", successStatus: 200, headers: [], query: ["cursor","limit","state"], pathParams: ["id"] },
  "get__v1_queries_id_comment_threads_threadId_": { method: "GET", path: "/v1/queries/{id}/comment-threads/{threadId}", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "get__v1_queries_id_presence": { method: "GET", path: "/v1/queries/{id}/presence", owner: "transformacao", implementation: "specified", request: null, response: "PresenceList", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_queries_id_versions": { method: "GET", path: "/v1/queries/{id}/versions", owner: "transformacao", implementation: "specified", request: null, response: "QueryVersionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_queries_id_versions_version_": { method: "GET", path: "/v1/queries/{id}/versions/{version}", owner: "transformacao", implementation: "specified", request: null, response: "SavedQuery", successStatus: 200, headers: [], query: ["version"], pathParams: ["id","version"] },
  "get__v1_query_history": { method: "GET", path: "/v1/query-history", owner: "fundacao", implementation: "specified", request: null, response: "QueryHistoryPage", successStatus: 200, headers: [], query: ["compute","cursor","direction","durationMin","from","limit","sort","sources","statementId","statementTypes","status","statuses","to","user"], pathParams: [] },
  "get__v1_query_history_id_profile": { method: "GET", path: "/v1/query-history/{id}/profile", owner: "fundacao", implementation: "specified", request: null, response: "QueryProfile", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_query_snippets": { method: "GET", path: "/v1/query-snippets", owner: "transformacao", implementation: "implemented", request: null, response: "QuerySnippetPage", successStatus: 200, headers: [], query: ["cursor","includeDeleted","limit","prefix"], pathParams: [] },
  "get__v1_query_snippets_id_": { method: "GET", path: "/v1/query-snippets/{id}", owner: "transformacao", implementation: "implemented", request: null, response: "QuerySnippet", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_recents": { method: "GET", path: "/v1/recents", owner: "fundacao", implementation: "specified", request: null, response: "ActivityPage", successStatus: 200, headers: [], query: ["cursor","kind","limit","since"], pathParams: [] },
  "get__v1_registered_models": { method: "GET", path: "/v1/registered-models", owner: "tess", implementation: "implemented", request: null, response: "RegisteredModelPage", successStatus: 200, headers: [], query: ["certification","cursor","domain","limit","location","mine","owner","q","registry","schema","sort","tag","trash"], pathParams: [] },
  "get__v1_registered_models_id_": { method: "GET", path: "/v1/registered-models/{id}", owner: "tess", implementation: "implemented", request: null, response: "RegisteredModelDetail", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_registered_models_id_activity": { method: "GET", path: "/v1/registered-models/{id}/activity", owner: "tess", implementation: "implemented", request: null, response: "RegisteredModelEventPage", successStatus: 200, headers: [], query: ["version"], pathParams: ["id"] },
  "get__v1_registered_models_id_versions": { method: "GET", path: "/v1/registered-models/{id}/versions", owner: "tess", implementation: "implemented", request: null, response: "RegisteredModelVersionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_registered_models_id_versions_version_": { method: "GET", path: "/v1/registered-models/{id}/versions/{version}", owner: "tess", implementation: "implemented", request: null, response: "RegisteredModelVersion", successStatus: 200, headers: [], query: [], pathParams: ["id","version"] },
  "get__v1_registered_models_id_versions_version_traces": { method: "GET", path: "/v1/registered-models/{id}/versions/{version}/traces", owner: "tess", implementation: "implemented", request: null, response: "RegisteredModelTracePage", successStatus: 200, headers: [], query: ["traceId"], pathParams: ["id","version"] },
  "get__v1_relations_id_": { method: "GET", path: "/v1/relations/{id}", owner: "ontologia", implementation: "specified", request: null, response: "Relation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_releases_id_": { method: "GET", path: "/v1/releases/{id}", owner: "operacao", implementation: "specified", request: null, response: "SignedRelease", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_restore_plans_id_": { method: "GET", path: "/v1/restore-plans/{id}", owner: "operacao", implementation: "specified", request: null, response: "RestorePlan", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_results_id_": { method: "GET", path: "/v1/results/{id}", owner: "dados", implementation: "specified", request: null, response: "ResultPage", successStatus: 200, headers: [], query: ["cursor","filter","limit","order"], pathParams: ["id"] },
  "get__v1_routing_policies_id_": { method: "GET", path: "/v1/routing-policies/{id}", owner: "tess", implementation: "specified", request: null, response: "RoutingPolicy", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_runs": { method: "GET", path: "/v1/runs", owner: "fundacao", implementation: "specified", request: null, response: "RunListingPage", successStatus: 200, headers: [], query: ["cursor","errorCode","from","limit","name","pipelineType","runAs","runId","status","to","type"], pathParams: [] },
  "get__v1_runs_id_": { method: "GET", path: "/v1/runs/{id}", owner: "fundacao", implementation: "specified", request: null, response: "RunListingItem", successStatus: 200, headers: [], query: ["kind"], pathParams: ["id"] },
  "get__v1_runs_id_attempts_attemptId_": { method: "GET", path: "/v1/runs/{id}/attempts/{attemptId}", owner: "fundacao", implementation: "specified", request: null, response: "Attempt", successStatus: 200, headers: [], query: [], pathParams: ["id","attemptId"] },
  "get__v1_runtimes": { method: "GET", path: "/v1/runtimes", owner: "fundacao", implementation: "specified", request: null, response: "RuntimeVersionPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_runtimes_name_versions_version_": { method: "GET", path: "/v1/runtimes/{name}/versions/{version}", owner: "fundacao", implementation: "specified", request: null, response: "RuntimeVersion", successStatus: 200, headers: [], query: [], pathParams: ["name","version"] },
  "get__v1_schedules_id_": { method: "GET", path: "/v1/schedules/{id}", owner: "fundacao", implementation: "specified", request: null, response: "Schedule", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_search": { method: "GET", path: "/v1/search", owner: "fundacao", implementation: "specified", request: null, response: "SearchPage", successStatus: 200, headers: [], query: ["catalog","certification","certifications","cursor","domain","domains","limit","location","locations","mode","owner","owners","q","queryableOnly","schema","scope","sort","tag","tagAny","type","types","updatedAfter","updatedBefore"], pathParams: [] },
  "get__v1_secret_scopes": { method: "GET", path: "/v1/secret-scopes", owner: "dados", implementation: "implemented", request: null, response: "SecretScopePage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_secret_scopes_scopeId_": { method: "GET", path: "/v1/secret-scopes/{scopeId}", owner: "dados", implementation: "implemented", request: null, response: "SecretScope", successStatus: 200, headers: [], query: [], pathParams: ["scopeId"] },
  "get__v1_secret_scopes_scopeId_keys": { method: "GET", path: "/v1/secret-scopes/{scopeId}/keys", owner: "dados", implementation: "implemented", request: null, response: "SecretScopeKeyPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["scopeId"] },
  "get__v1_semantic_indexes": { method: "GET", path: "/v1/semantic-indexes", owner: "tess", implementation: "specified", request: null, response: "SemanticIndexPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_semantic_indexes_id_": { method: "GET", path: "/v1/semantic-indexes/{id}", owner: "tess", implementation: "specified", request: null, response: "SemanticIndex", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_semantic_searches_id_": { method: "GET", path: "/v1/semantic-searches/{id}", owner: "tess", implementation: "specified", request: null, response: "SemanticSearch", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_service_principals": { method: "GET", path: "/v1/service-principals", owner: "fundacao", implementation: "specified", request: null, response: "ServicePrincipalPage", successStatus: 200, headers: [], query: ["cursor"], pathParams: [] },
  "get__v1_service_principals_id_": { method: "GET", path: "/v1/service-principals/{id}", owner: "fundacao", implementation: "specified", request: null, response: "ServicePrincipal", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_service_principals_id_tokens": { method: "GET", path: "/v1/service-principals/{id}/tokens", owner: "aplicacoes", implementation: "specified", request: null, response: "AccessTokenPage", successStatus: 200, headers: [], query: ["cursor"], pathParams: ["id"] },
  "get__v1_session": { method: "GET", path: "/v1/session", owner: "fundacao", implementation: "specified", request: null, response: "Session", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_shared_properties": { method: "GET", path: "/v1/shared-properties", owner: "ontologia", implementation: "specified", request: null, response: "SharedPropertyPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_shared_properties_id_": { method: "GET", path: "/v1/shared-properties/{id}", owner: "ontologia", implementation: "specified", request: null, response: "SharedProperty", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_shared_with_me": { method: "GET", path: "/v1/shared-with-me", owner: "fundacao", implementation: "specified", request: null, response: "SharedWithMePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_skills": { method: "GET", path: "/v1/skills", owner: "dados", implementation: "specified", request: null, response: "SkillPage", successStatus: 200, headers: [], query: ["catalog","cursor","limit","owner","q","schema"], pathParams: [] },
  "get__v1_skills_id_": { method: "GET", path: "/v1/skills/{id}", owner: "dados", implementation: "specified", request: null, response: "Skill", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_skills_id_files": { method: "GET", path: "/v1/skills/{id}/files", owner: "dados", implementation: "specified", request: null, response: "SkillFileContent", successStatus: 200, headers: [], query: ["path"], pathParams: ["id"] },
  "get__v1_storage_credentials": { method: "GET", path: "/v1/storage-credentials", owner: "dados", implementation: "specified", request: null, response: "StorageCredentialPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_storage_credentials_name_": { method: "GET", path: "/v1/storage-credentials/{name}", owner: "dados", implementation: "specified", request: null, response: "StorageCredential", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "get__v1_synced_tables": { method: "GET", path: "/v1/synced-tables", owner: "dados", implementation: "implemented", request: null, response: "SyncedTablePage", successStatus: 200, headers: [], query: ["catalog","projectId","schema","table"], pathParams: [] },
  "get__v1_synced_tables_id_": { method: "GET", path: "/v1/synced-tables/{id}", owner: "dados", implementation: "implemented", request: null, response: "SyncedTable", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_system_tables": { method: "GET", path: "/v1/system-tables", owner: "dados", implementation: "specified", request: null, response: "SystemTableList", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_system_tables_ai_gateway_usage": { method: "GET", path: "/v1/system-tables/ai/gateway_usage", owner: "dados", implementation: "specified", request: null, response: "AiGatewayUsagePage", successStatus: 200, headers: [], query: ["limit"], pathParams: [] },
  "get__v1_tables_catalog_schema_table_": { method: "GET", path: "/v1/tables/{catalog}/{schema}/{table}", owner: "dados", implementation: "specified", request: null, response: "TableDetail", successStatus: 200, headers: [], query: [], pathParams: ["catalog","schema","table"] },
  "get__v1_tables_catalog_schema_table_sample": { method: "GET", path: "/v1/tables/{catalog}/{schema}/{table}/sample", owner: "dados", implementation: "specified", request: null, response: "Run", successStatus: 202, headers: [], query: ["limit"], pathParams: ["catalog","schema","table"] },
  "get__v1_tag_automations": { method: "GET", path: "/v1/tag-automations", owner: "dados", implementation: "specified", request: null, response: "TagAutomationPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_tags_keys": { method: "GET", path: "/v1/tags/keys", owner: "fundacao", implementation: "specified", request: null, response: "ObjectTagKeys", successStatus: 200, headers: [], query: ["prefix","valuePrefix"], pathParams: [] },
  "get__v1_tags_kind_id_": { method: "GET", path: "/v1/tags/{kind}/{id}", owner: "fundacao", implementation: "specified", request: null, response: "ObjectTags", successStatus: 200, headers: [], query: ["includeInherited"], pathParams: ["kind","id"] },
  "get__v1_tess_documents__id_": { method: "GET", path: "/v1/tess-documents/{id}", owner: "tess", implementation: "implemented", request: null, response: "TessDocument", successStatus: 200, headers: [], query: ["version"], pathParams: ["id"] },
  "get__v1_tool_invocations_id_": { method: "GET", path: "/v1/tool-invocations/{id}", owner: "tess", implementation: "specified", request: null, response: "ToolInvocation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_tools_id_": { method: "GET", path: "/v1/tools/{id}", owner: "tess", implementation: "specified", request: null, response: "ToolDefinition", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_tracking_experiments": { method: "GET", path: "/v1/tracking/experiments", owner: "tess", implementation: "implemented", request: null, response: "TrackingExperimentPage", successStatus: 200, headers: [], query: ["cursor","limit","mine","q","sort","trash"], pathParams: [] },
  "get__v1_tracking_experiments_id_": { method: "GET", path: "/v1/tracking/experiments/{id}", owner: "tess", implementation: "implemented", request: null, response: "TrackingExperiment", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_tracking_experiments_id_models": { method: "GET", path: "/v1/tracking/experiments/{id}/models", owner: "tess", implementation: "implemented", request: null, response: "TrackingExperimentModels", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get__v1_tracking_experiments_id_runs": { method: "GET", path: "/v1/tracking/experiments/{id}/runs", owner: "tess", implementation: "implemented", request: null, response: "TrackingRunPage", successStatus: 200, headers: [], query: ["cursor","limit","q","sort","trash"], pathParams: ["id"] },
  "get__v1_tracking_forecasts": { method: "GET", path: "/v1/tracking/forecasts", owner: "tess", implementation: "implemented", request: null, response: "ForecastList", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_tracking_forecasts_id_": { method: "GET", path: "/v1/tracking/forecasts/{id}", owner: "tess", implementation: "implemented", request: null, response: "ForecastRun", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_tracking_runs_id_": { method: "GET", path: "/v1/tracking/runs/{id}", owner: "tess", implementation: "implemented", request: null, response: "TrackingRunDetail", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_tracking_runs_id_artifacts_artifactId_": { method: "GET", path: "/v1/tracking/runs/{id}/artifacts/{artifactId}", owner: "tess", implementation: "implemented", request: null, response: "TrackingArtifactDetail", successStatus: 200, headers: [], query: [], pathParams: ["id","artifactId"] },
  "get__v1_tracking_runs_id_metrics": { method: "GET", path: "/v1/tracking/runs/{id}/metrics", owner: "tess", implementation: "implemented", request: null, response: "TrackingMetricPage", successStatus: 200, headers: [], query: ["cursor","key","limit"], pathParams: ["id"] },
  "get__v1_trash": { method: "GET", path: "/v1/trash", owner: "fundacao", implementation: "specified", request: null, response: "TrashPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get__v1_upgrades_id_": { method: "GET", path: "/v1/upgrades/{id}", owner: "operacao", implementation: "specified", request: null, response: "UpgradePlan", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_usage": { method: "GET", path: "/v1/usage", owner: "operacao", implementation: "specified", request: null, response: "UsageReport", successStatus: 200, headers: [], query: ["days"], pathParams: [] },
  "get__v1_value_types": { method: "GET", path: "/v1/value-types", owner: "ontologia", implementation: "specified", request: null, response: "ValueTypePage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_value_types_id_": { method: "GET", path: "/v1/value-types/{id}", owner: "ontologia", implementation: "specified", request: null, response: "ValueType", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_visual_preparations": { method: "GET", path: "/v1/visual-preparations", owner: "transformacao", implementation: "implemented", request: null, response: "VisualPrepPage", successStatus: 200, headers: [], query: ["cursor"], pathParams: [] },
  "get__v1_visual_preparations_id_": { method: "GET", path: "/v1/visual-preparations/{id}", owner: "transformacao", implementation: "implemented", request: null, response: "VisualPrepRecipe", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_visual_preparations_id_export": { method: "GET", path: "/v1/visual-preparations/{id}/export", owner: "transformacao", implementation: "implemented", request: null, response: "VisualPrepNotebook", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_visual_preparations_id_runs": { method: "GET", path: "/v1/visual-preparations/{id}/runs", owner: "transformacao", implementation: "implemented", request: null, response: "VisualPrepHistory", successStatus: 200, headers: [], query: ["archived","cursor"], pathParams: ["id"] },
  "get__v1_volumes_id_": { method: "GET", path: "/v1/volumes/{id}", owner: "dados", implementation: "specified", request: null, response: "Volume", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_volumes_id_entries": { method: "GET", path: "/v1/volumes/{id}/entries", owner: "dados", implementation: "specified", request: null, response: "VolumeEntryPage", successStatus: 200, headers: [], query: ["cursor","limit","path"], pathParams: ["id"] },
  "get__v1_volumes_id_external_operations_operationId_": { method: "GET", path: "/v1/volumes/{id}/external-operations/{operationId}", owner: "dados", implementation: "specified", request: null, response: "ExternalVolumeOperation", successStatus: 200, headers: [], query: [], pathParams: ["id","operationId"] },
  "get__v1_volumes_id_external_operations_operationId_content": { method: "GET", path: "/v1/volumes/{id}/external-operations/{operationId}/content", owner: "dados", implementation: "specified", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: [], pathParams: ["id","operationId"] },
  "get__v1_volumes_id_files": { method: "GET", path: "/v1/volumes/{id}/files", owner: "dados", implementation: "specified", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["path"], pathParams: ["id"] },
  "get__v1_volumes_id_uploads_uploadId_": { method: "GET", path: "/v1/volumes/{id}/uploads/{uploadId}", owner: "dados", implementation: "specified", request: null, response: "VolumeUpload", successStatus: 200, headers: [], query: [], pathParams: ["id","uploadId"] },
  "get__v1_webhook_deliveries_id_": { method: "GET", path: "/v1/webhook-deliveries/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "WebhookDelivery", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_webhooks_id_": { method: "GET", path: "/v1/webhooks/{id}", owner: "aplicacoes", implementation: "specified", request: null, response: "Webhook", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get__v1_workspace": { method: "GET", path: "/v1/workspace", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceTree", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_workspace_groups": { method: "GET", path: "/v1/workspace-groups", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceGroupPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_workspace_groups_id_": { method: "GET", path: "/v1/workspace-groups/{id}", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceGroupDetail", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: ["id"] },
  "get__v1_workspace_invitations": { method: "GET", path: "/v1/workspace-invitations", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceInvitationPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_workspace_settings": { method: "GET", path: "/v1/workspace-settings", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceSettings", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_workspace_support_access": { method: "GET", path: "/v1/workspace-support-access", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceSupportAccess", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get__v1_workspace_tokens": { method: "GET", path: "/v1/workspace-tokens", owner: "aplicacoes", implementation: "specified", request: null, response: "AccessTokenPage", successStatus: 200, headers: [], query: ["cursor"], pathParams: [] },
  "get__v1_workspace_users": { method: "GET", path: "/v1/workspace-users", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceUserPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get__v1_writebacks_id_": { method: "GET", path: "/v1/writebacks/{id}", owner: "acoes", implementation: "specified", request: null, response: "Writeback", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_notebook_export": { method: "GET", path: "/v1/notebooks/{id}/export", owner: "transformacao", implementation: null, request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["format"], pathParams: ["id"] },
  "get_v1_agent_invocations_id_events": { method: "GET", path: "/v1/agent-invocations/{id}/events", owner: "tess", implementation: "implemented", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["after"], pathParams: ["id"] },
  "get_v1_agent_invocations_id_steps": { method: "GET", path: "/v1/agent-invocations/{id}/steps", owner: "tess", implementation: "implemented", request: null, response: "TessInvocationSteps", successStatus: 200, headers: [], query: ["after"], pathParams: ["id"] },
  "get_v1_conversations": { method: "GET", path: "/v1/conversations", owner: "tess", implementation: "implemented", request: null, response: "ConversationSummaryPage", successStatus: 200, headers: [], query: ["cursor","limit","q"], pathParams: [] },
  "get_v1_conversations_id_messages": { method: "GET", path: "/v1/conversations/{id}/messages", owner: "tess", implementation: "implemented", request: null, response: "ConversationMessagePage", successStatus: 200, headers: [], query: ["before","limit"], pathParams: ["id"] },
  "get_v1_evaluation_runs_id": { method: "GET", path: "/v1/evaluation-runs/{id}", owner: "tess", implementation: null, request: null, response: "UserEvaluationRun", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_evaluation_suites": { method: "GET", path: "/v1/evaluation-suites", owner: "tess", implementation: null, request: null, response: "UserEvaluationSuitePage", successStatus: 200, headers: [], query: ["cursor","limit","targetId","targetKind"], pathParams: [] },
  "get_v1_evaluation_suites_id": { method: "GET", path: "/v1/evaluation-suites/{id}", owner: "tess", implementation: null, request: null, response: "UserEvaluationSuite", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_evaluation_suites_id_runs": { method: "GET", path: "/v1/evaluation-suites/{id}/runs", owner: "tess", implementation: null, request: null, response: "UserEvaluationRunPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get_v1_logic_functions": { method: "GET", path: "/v1/logic-functions", owner: "tess", implementation: null, request: null, response: "LogicFunctionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get_v1_logic_functions_id": { method: "GET", path: "/v1/logic-functions/{id}", owner: "tess", implementation: null, request: null, response: "LogicFunction", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_logic_functions_id_runs": { method: "GET", path: "/v1/logic-functions/{id}/runs", owner: "tess", implementation: null, request: null, response: "LogicRunPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get_v1_logic_functions_id_versions": { method: "GET", path: "/v1/logic-functions/{id}/versions", owner: "tess", implementation: null, request: null, response: "LogicVersionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get_v1_logic_runs_id": { method: "GET", path: "/v1/logic-runs/{id}", owner: "tess", implementation: null, request: null, response: "LogicRun", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_services": { method: "GET", path: "/v1/services", owner: "tess", implementation: "implemented", request: null, response: "ServicePage", successStatus: 200, headers: [], query: ["catalog","q","schema","type"], pathParams: [] },
  "get_v1_studio_agents": { method: "GET", path: "/v1/studio-agents", owner: "tess", implementation: null, request: null, response: "StudioAgentPage", successStatus: 200, headers: [], query: ["cursor","limit","published"], pathParams: [] },
  "get_v1_studio_agents_id": { method: "GET", path: "/v1/studio-agents/{id}", owner: "tess", implementation: null, request: null, response: "StudioAgent", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_studio_agents_id_sessions": { method: "GET", path: "/v1/studio-agents/{id}/sessions", owner: "tess", implementation: null, request: null, response: "StudioSessionPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get_v1_studio_agents_id_sessions_sessionid": { method: "GET", path: "/v1/studio-agents/{id}/sessions/{sessionId}", owner: "tess", implementation: null, request: null, response: "StudioSession", successStatus: 200, headers: [], query: [], pathParams: ["id","sessionId"] },
  "get_v1_studio_agents_id_versions": { method: "GET", path: "/v1/studio-agents/{id}/versions", owner: "tess", implementation: null, request: null, response: "StudioAgentVersionPage", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_tess_agent": { method: "GET", path: "/v1/tess/agent", owner: "tess", implementation: "implemented", request: null, response: "TessDefaultAgent", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get_v1_tess_agents": { method: "GET", path: "/v1/tess-agents", owner: "tess", implementation: null, request: null, response: "TessAgentPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get_v1_tess_agents_id": { method: "GET", path: "/v1/tess-agents/{id}", owner: "tess", implementation: null, request: null, response: "TessAgent", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_tess_agents_id_benchmarks": { method: "GET", path: "/v1/tess-agents/{id}/benchmarks", owner: "tess", implementation: null, request: null, response: "TessAgentBenchmarks", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_tess_agents_id_conversations": { method: "GET", path: "/v1/tess-agents/{id}/conversations", owner: "tess", implementation: null, request: null, response: "TessAgentConversationPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get_v1_tess_agents_id_conversations_conversationid": { method: "GET", path: "/v1/tess-agents/{id}/conversations/{conversationId}", owner: "tess", implementation: null, request: null, response: "TessAgentConversation", successStatus: 200, headers: [], query: [], pathParams: ["id","conversationId"] },
  "get_v1_tess_agents_id_conversations_conversationid_messages_messageid": { method: "GET", path: "/v1/tess-agents/{id}/conversations/{conversationId}/messages/{messageId}", owner: "tess", implementation: null, request: null, response: "TessAgentMessageStatus", successStatus: 200, headers: [], query: [], pathParams: ["id","conversationId","messageId"] },
  "get_v1_tess_agents_id_conversations_conversationid_messages_messageid_result": { method: "GET", path: "/v1/tess-agents/{id}/conversations/{conversationId}/messages/{messageId}/result", owner: "tess", implementation: null, request: null, response: "TessAgentResult", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id","conversationId","messageId"] },
  "get_v1_tess_agents_id_health": { method: "GET", path: "/v1/tess-agents/{id}/health", owner: "tess", implementation: null, request: null, response: "TessAgentHealth", successStatus: 200, headers: [], query: ["range","rating","status"], pathParams: ["id"] },
  "get_v1_tess_agents_id_health_questions_responseid": { method: "GET", path: "/v1/tess-agents/{id}/health/questions/{responseId}", owner: "tess", implementation: null, request: null, response: "TessAgentHealthDetail", successStatus: 200, headers: [], query: [], pathParams: ["id","responseId"] },
  "get_v1_tess_assistant_responses_id": { method: "GET", path: "/v1/tess/assistant-responses/{id}", owner: "tess", implementation: "implemented", request: null, response: "TessAssistantResponsePage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: ["id"] },
  "get_v1_tess_assistant_responses_id_status": { method: "GET", path: "/v1/tess/assistant-responses/{id}/status", owner: "tess", implementation: "implemented", request: null, response: "TessAssistantAccepted", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_tess_capabilities": { method: "GET", path: "/v1/tess/capabilities", owner: "tess", implementation: "implemented", request: null, response: "TessCapabilityActivation", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get_v1_tess_capability_proposals_id": { method: "GET", path: "/v1/tess/capability-proposals/{id}", owner: "tess", implementation: "implemented", request: null, response: "TessCapabilityProposal", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_tess_connector_settings": { method: "GET", path: "/v1/tess/connector-settings", owner: "tess", implementation: "implemented", request: null, response: "TessConnectorSettingList", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get_v1_tess_connectors": { method: "GET", path: "/v1/tess/connectors", owner: "tess", implementation: "implemented", request: null, response: "TessConnectorList", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get_v1_tess_conversations": { method: "GET", path: "/v1/tess-conversations", owner: "tess", implementation: null, request: null, response: "TessAgentConversationSummaryPage", successStatus: 200, headers: [], query: ["cursor","limit"], pathParams: [] },
  "get_v1_tess_hosted_data_policy": { method: "GET", path: "/v1/tess/hosted-data-policy", owner: "tess", implementation: "implemented", request: null, response: "HostedDataPolicy", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get_v1_tess_mcp_calls": { method: "GET", path: "/v1/tess/mcp-calls", owner: "tess", implementation: "implemented", request: null, response: "TessMcpCallList", successStatus: 200, headers: [], query: ["state"], pathParams: [] },
  "get_v1_tess_mcp_calls_id": { method: "GET", path: "/v1/tess/mcp-calls/{id}", owner: "tess", implementation: "implemented", request: null, response: "TessMcpCall", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_tess_mcp_servers": { method: "GET", path: "/v1/tess/mcp-servers", owner: "tess", implementation: "implemented", request: null, response: "TessMcpServerList", successStatus: 200, headers: [], query: [], pathParams: [] },
  "get_v1_tess_mcp_servers_id": { method: "GET", path: "/v1/tess/mcp-servers/{id}", owner: "tess", implementation: "implemented", request: null, response: "TessMcpServerDetail", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "get_v1_work_connections_provider_callback": { method: "GET", path: "/v1/work-connections/{provider}/callback", owner: "tess", implementation: "implemented", request: null, response: "TessConnection", successStatus: 200, headers: [], query: ["code","error","state"], pathParams: ["provider"] },
  "get_v1_work_connections_provider_start": { method: "GET", path: "/v1/work-connections/{provider}/start", owner: "tess", implementation: "implemented", request: null, response: "TessConnectorStart", successStatus: 200, headers: [], query: [], pathParams: ["provider"] },
  "open_sharing_activation_download": { method: "POST", path: "/v1/open-sharing/activations/{id}", owner: "dados", implementation: "implemented", request: "unknown", response: "Uint8Array", successStatus: 200, headers: [], query: ["ticket"], pathParams: ["id"] },
  "open_sharing_activation_preview": { method: "GET", path: "/v1/open-sharing/activations/{id}", owner: "dados", implementation: "implemented", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["ticket"], pathParams: ["id"] },
  "open_sharing_protocol_file": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/files", owner: "dados", implementation: "implemented", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["ticket"], pathParams: ["publisher"] },
  "open_sharing_protocol_metadata": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables/{table}/metadata", owner: "dados", implementation: "implemented", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["version"], pathParams: ["publisher","share","schema","table"] },
  "open_sharing_protocol_model_file": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/model-files", owner: "dados", implementation: "implemented", request: null, response: "PortableModelArtifact", successStatus: 200, headers: [], query: ["ticket"], pathParams: ["publisher"] },
  "open_sharing_protocol_query": { method: "POST", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables/{table}/query", owner: "dados", implementation: "implemented", request: "OpenSharingProtocolQuery", response: "Uint8Array", successStatus: 200, headers: [], query: [], pathParams: ["publisher","share","schema","table"] },
  "open_sharing_protocol_version": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables/{table}/version", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 200, headers: [], query: [], pathParams: ["publisher","share","schema","table"] },
  "open_sharing_protocol_volume_file": { method: "GET", path: "/v1/open-sharing/protocol/{publisher}/volume-files", owner: "dados", implementation: "implemented", request: null, response: "Uint8Array", successStatus: 200, headers: [], query: ["ticket"], pathParams: ["publisher"] },
  "patch__v1_account_workspaces_id_": { method: "PATCH", path: "/v1/account/workspaces/{id}", owner: "fundacao", implementation: "specified", request: "AccountWorkspaceRequest", response: "AccountWorkspace", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_ai_search_endpoints_id_": { method: "PATCH", path: "/v1/ai-search/endpoints/{id}", owner: "fundacao", implementation: "specified", request: "AiSearchEndpointUpdateRequest", response: "AiSearchEndpoint", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_alerts_id_": { method: "PATCH", path: "/v1/alerts/{id}", owner: "acoes", implementation: "specified", request: "AlertUpdate", response: "Alert", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_alerts_id_comment_threads_threadId_comments_commentId_": { method: "PATCH", path: "/v1/alerts/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "specified", request: "CommentRequest", response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "patch__v1_assets_id_": { method: "PATCH", path: "/v1/assets/{id}", owner: "fundacao", implementation: "specified", request: "WorkspaceChangeRequest", response: "WorkspaceEntry", successStatus: 200, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_clean_rooms_roomId_": { method: "PATCH", path: "/v1/clean-rooms/{roomId}", owner: "dados", implementation: "implemented", request: "CleanRoomUpdateRequest", response: "CleanRoom", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["roomId"] },
  "patch__v1_compute_pools_id_": { method: "PATCH", path: "/v1/compute-pools/{id}", owner: "fundacao", implementation: "specified", request: "ComputePoolUpdateRequest", response: "ComputePool", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_dashboards_id_": { method: "PATCH", path: "/v1/dashboards/{id}", owner: "aplicacoes", implementation: "specified", request: "DashboardRenameRequest", response: "DashboardVersion", successStatus: 200, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_database_connections_id_": { method: "PATCH", path: "/v1/database-connections/{id}", owner: "dados", implementation: "specified", request: "DatabaseConnectionUpdateRequest", response: "DatabaseConnection", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_declarative_pipelines_id_": { method: "PATCH", path: "/v1/declarative-pipelines/{id}", owner: "transformacao", implementation: "specified", request: "DeclarativePipelineRequest", response: "DeclarativePipeline", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_files_id_comment_threads_threadId_comments_commentId_": { method: "PATCH", path: "/v1/files/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "implemented", request: "CommentRequest", response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "patch__v1_git_credentials_id_": { method: "PATCH", path: "/v1/git-credentials/{id}", owner: "fundacao", implementation: "specified", request: "GitCredentialUpdateRequest", response: "GitCredential", successStatus: 200, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_ideas_id_": { method: "PATCH", path: "/v1/ideas/{id}", owner: "fundacao", implementation: "specified", request: "IdeaUpdate", response: "Idea", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_metastore": { method: "PATCH", path: "/v1/metastore", owner: "dados", implementation: "specified", request: "MetastoreUpdateRequest", response: "Metastore", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: [] },
  "patch__v1_notebooks_id_comment_threads_threadId_comments_commentId_": { method: "PATCH", path: "/v1/notebooks/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "specified", request: "CommentRequest", response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "patch__v1_objects_id_comment_threads_threadId_comments_commentId_": { method: "PATCH", path: "/v1/objects/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "specified", request: "CommentRequest", response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "patch__v1_ontology_functions_id_": { method: "PATCH", path: "/v1/ontology-functions/{id}", owner: "ontologia", implementation: "specified", request: "OntologyFunctionLifecycleRequest", response: "OntologyFunction", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_queries_id_comment_threads_threadId_comments_commentId_": { method: "PATCH", path: "/v1/queries/{id}/comment-threads/{threadId}/comments/{commentId}", owner: "transformacao", implementation: "specified", request: "CommentRequest", response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId","commentId"] },
  "patch__v1_skills_id_": { method: "PATCH", path: "/v1/skills/{id}", owner: "dados", implementation: "specified", request: "SkillCommentRequest", response: "Skill", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_volumes_id_": { method: "PATCH", path: "/v1/volumes/{id}", owner: "dados", implementation: "specified", request: "VolumeUpdateRequest", response: "Volume", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch__v1_workspace_users_id_": { method: "PATCH", path: "/v1/workspace-users/{id}", owner: "fundacao", implementation: "specified", request: "WorkspaceUserChange", response: "WorkspaceUser", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "patch_v1_conversations_id": { method: "PATCH", path: "/v1/conversations/{id}", owner: "tess", implementation: "implemented", request: "ConversationPatch", response: "Conversation", successStatus: 200, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "post__v1_access_tokens": { method: "POST", path: "/v1/access-tokens", owner: "aplicacoes", implementation: "specified", request: "AccessTokenCreate", response: "AccessTokenCreated", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_account_workspaces": { method: "POST", path: "/v1/account/workspaces", owner: "fundacao", implementation: "specified", request: "AccountWorkspaceRequest", response: "AccountWorkspace", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_action_definitions": { method: "POST", path: "/v1/action-definitions", owner: "acoes", implementation: "specified", request: "ActionDefinitionRequest", response: "ActionDefinition", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_action_definitions_id_lifecycle": { method: "POST", path: "/v1/action-definitions/{id}/lifecycle", owner: "acoes", implementation: "implemented", request: "ActionLifecycleCommand", response: "ActionDefinition", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_action_effects_id_resend": { method: "POST", path: "/v1/action-effects/{id}/resend", owner: "acoes", implementation: "specified", request: null, response: "ActionEffectReceipt", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_action_invocations": { method: "POST", path: "/v1/action-invocations", owner: "acoes", implementation: "specified", request: "ActionInvocationRequest", response: "ActionInvocation", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_action_proposals": { method: "POST", path: "/v1/action-proposals", owner: "acoes", implementation: "specified", request: "ActionProposalRequest", response: "ActionProposal", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_action_proposals_id_approval": { method: "POST", path: "/v1/action-proposals/{id}/approval", owner: "acoes", implementation: "specified", request: "ApprovalRequest", response: "Approval", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_action_proposals_id_lifecycle": { method: "POST", path: "/v1/action-proposals/{id}/lifecycle", owner: "acoes", implementation: "implemented", request: "ProposalLifecycleCommand", response: "ActionProposal", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_agents": { method: "POST", path: "/v1/agents", owner: "tess", implementation: "implemented", request: "TessAgentSpec", response: "TessAgentVersion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_agents__id__versions": { method: "POST", path: "/v1/agents/{id}/versions", owner: "tess", implementation: "implemented", request: "TessAgentSpec", response: "TessAgentVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_agents_id_invocations": { method: "POST", path: "/v1/agents/{id}/invocations", owner: "tess", implementation: "specified", request: "AgentRequest", response: "TessInvocation", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ai_gateway_anthropic_v1_messages": { method: "POST", path: "/v1/ai-gateway/anthropic/v1/messages", owner: "tess", implementation: "specified", request: "unknown", response: "unknown", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_ai_gateway_codex_v1_responses": { method: "POST", path: "/v1/ai-gateway/codex/v1/responses", owner: "tess", implementation: "specified", request: "unknown", response: "unknown", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_ai_gateway_external_models": { method: "POST", path: "/v1/ai-gateway/external-models", owner: "tess", implementation: "specified", request: "ModelRequest", response: "GatewayModelCreated", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ai_gateway_models": { method: "POST", path: "/v1/ai-gateway/models", owner: "tess", implementation: "specified", request: "GatewayModelRequest", response: "GatewayModelCreated", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ai_search_endpoints": { method: "POST", path: "/v1/ai-search/endpoints", owner: "fundacao", implementation: "specified", request: "AiSearchEndpointCreateRequest", response: "AiSearchEndpoint", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ai_search_endpoints_id_query": { method: "POST", path: "/v1/ai-search/endpoints/{id}/query", owner: "tess", implementation: "specified", request: "AiSearchEndpointQueryRequest", response: "SemanticSearch", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ai_usage_connections": { method: "POST", path: "/v1/ai-usage-connections", owner: "dados", implementation: "specified", request: "AiUsageConnectionRequest", response: "AiUsageConnection", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ai_usage_connections_id_test": { method: "POST", path: "/v1/ai-usage-connections/{id}/test", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "AiUsageConnectionTest", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_alerts": { method: "POST", path: "/v1/alerts", owner: "acoes", implementation: "specified", request: "AlertRequest", response: "Alert", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_alerts_id_comment_threads": { method: "POST", path: "/v1/alerts/{id}/comment-threads", owner: "transformacao", implementation: "specified", request: "CommentThreadRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post__v1_alerts_id_comment_threads_threadId_comments": { method: "POST", path: "/v1/alerts/{id}/comment-threads/{threadId}/comments", owner: "transformacao", implementation: "specified", request: "CommentRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id","threadId"] },
  "post__v1_alerts_id_comment_threads_threadId_reopen": { method: "POST", path: "/v1/alerts/{id}/comment-threads/{threadId}:reopen", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_alerts_id_comment_threads_threadId_resolve": { method: "POST", path: "/v1/alerts/{id}/comment-threads/{threadId}:resolve", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_alerts_id_evaluations": { method: "POST", path: "/v1/alerts/{id}/evaluations", owner: "acoes", implementation: "specified", request: "AlertCommand", response: "AlertHistory", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_alerts_id_pause": { method: "POST", path: "/v1/alerts/{id}/pause", owner: "acoes", implementation: "specified", request: "AlertCommand", response: "Alert", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_alerts_id_resume": { method: "POST", path: "/v1/alerts/{id}/resume", owner: "acoes", implementation: "specified", request: "AlertCommand", response: "Alert", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_alerts_id_versions_version_restore": { method: "POST", path: "/v1/alerts/{id}/versions/{version}/restore", owner: "acoes", implementation: "specified", request: "AlertCommand", response: "Alert", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","version"] },
  "post__v1_alerts_preview": { method: "POST", path: "/v1/alerts:preview", owner: "acoes", implementation: "specified", request: "AlertPreviewRequest", response: "Run", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_alerts_test": { method: "POST", path: "/v1/alerts:test", owner: "acoes", implementation: "specified", request: "AlertConditionTest", response: "AlertConditionResult", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_analyses": { method: "POST", path: "/v1/analyses", owner: "aplicacoes", implementation: "specified", request: "AnalysisDraftRequest", response: "ApplicationVersion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_analyses_id_publish": { method: "POST", path: "/v1/analyses/{id}/publish", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_apps": { method: "POST", path: "/v1/apps", owner: "aplicacoes", implementation: "specified", request: "AppDraftRequest", response: "ApplicationVersion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_apps_id_draft": { method: "POST", path: "/v1/apps/{id}/draft", owner: "aplicacoes", implementation: "specified", request: "AppDraftRequest", response: "ApplicationVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_apps_id_publish": { method: "POST", path: "/v1/apps/{id}/publish", owner: "aplicacoes", implementation: "specified", request: null, response: "ApplicationVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_apps_id_widgets_widgetId_executions": { method: "POST", path: "/v1/apps/{id}/widgets/{widgetId}/executions", owner: "aplicacoes", implementation: "implemented", request: "WorkshopFunctionRunRequest", response: "OntologyFunctionExecution", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","widgetId"] },
  "post__v1_apps_id_widgets_widgetId_proposals": { method: "POST", path: "/v1/apps/{id}/widgets/{widgetId}/proposals", owner: "aplicacoes", implementation: "specified", request: "WorkshopProposalRequest", response: "ActionProposal", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","widgetId"] },
  "post__v1_apps_id_widgets_widgetId_read": { method: "POST", path: "/v1/apps/{id}/widgets/{widgetId}:read", owner: "aplicacoes", implementation: "specified", request: "AppWidgetReadRequest", response: "AppWidgetPage", successStatus: 200, headers: [], query: [], pathParams: ["id","widgetId"] },
  "post__v1_apps_id_widgets_widgetId_runs": { method: "POST", path: "/v1/apps/{id}/widgets/{widgetId}/runs", owner: "aplicacoes", implementation: "specified", request: "AppWidgetRunRequest", response: "AppWidgetRun", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","widgetId"] },
  "post__v1_assets": { method: "POST", path: "/v1/assets", owner: "fundacao", implementation: "specified", request: "AssetRequest", response: "WorkspaceAsset", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_assets_id_clone": { method: "POST", path: "/v1/assets/{id}/clone", owner: "fundacao", implementation: "specified", request: "AssetCloneRequest", response: "WorkspaceEntry", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post__v1_assets_id_trash": { method: "POST", path: "/v1/assets/{id}/trash", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceEntry", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_assets_id_versions": { method: "POST", path: "/v1/assets/{id}/versions", owner: "fundacao", implementation: "specified", request: "VersionRequest", response: "Version", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_automate_automations": { method: "POST", path: "/v1/automate/automations", owner: "acoes", implementation: "specified", request: "ObjectAutomationRequest", response: "ObjectAutomation", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_automate_automations_id_archive": { method: "POST", path: "/v1/automate/automations/{id}/archive", owner: "acoes", implementation: "specified", request: "AutomationCommand", response: "ObjectAutomation", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_automate_automations_id_pause": { method: "POST", path: "/v1/automate/automations/{id}/pause", owner: "acoes", implementation: "specified", request: "AutomationCommand", response: "ObjectAutomation", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_automate_automations_id_restore": { method: "POST", path: "/v1/automate/automations/{id}/restore", owner: "acoes", implementation: "specified", request: "AutomationCommand", response: "ObjectAutomation", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_automate_automations_id_resume": { method: "POST", path: "/v1/automate/automations/{id}/resume", owner: "acoes", implementation: "specified", request: "AutomationCommand", response: "ObjectAutomation", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_budgets": { method: "POST", path: "/v1/budgets", owner: "operacao", implementation: "specified", request: "UsageBudgetRequest", response: "UsageBudget", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_bundles": { method: "POST", path: "/v1/bundles", owner: "fundacao", implementation: "specified", request: "BundleCreateRequest", response: "BundleCreated", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_bundles_id_deploy": { method: "POST", path: "/v1/bundles/{id}/deploy", owner: "fundacao", implementation: "specified", request: "BundleDeployRequest", response: "BundleDeployment", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_bundles_id_destroy": { method: "POST", path: "/v1/bundles/{id}/destroy", owner: "fundacao", implementation: "specified", request: "BundleDestroyRequest", response: "BundleDeployment", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_bundles_id_resources": { method: "POST", path: "/v1/bundles/{id}/resources", owner: "fundacao", implementation: "specified", request: "BundleResourceRequest", response: "BundleResourceAdded", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_bundles_jobs_id_disconnect": { method: "POST", path: "/v1/bundles/jobs/{id}/disconnect", owner: "fundacao", implementation: "specified", request: null, response: "BundleJobLink", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_bundles_jobs_id_yaml": { method: "POST", path: "/v1/bundles/jobs/{id}/yaml", owner: "fundacao", implementation: "specified", request: null, response: "BundleJobYaml", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_catalog_secrets": { method: "POST", path: "/v1/catalog-secrets", owner: "dados", implementation: "specified", request: "CatalogSecretRequest", response: "CatalogSecret", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_catalogs": { method: "POST", path: "/v1/catalogs", owner: "dados", implementation: "specified", request: "CatalogRequest", response: "Catalog", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_catalogs_catalog_schemas": { method: "POST", path: "/v1/catalogs/{catalog}/schemas", owner: "dados", implementation: "specified", request: "CatalogSchemaRequest", response: "CatalogSchema", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["catalog"] },
  "post__v1_catalogs_catalog_schemas_schema_volumes": { method: "POST", path: "/v1/catalogs/{catalog}/schemas/{schema}/volumes", owner: "dados", implementation: "specified", request: "VolumeRequest", response: "Volume", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["catalog","schema"] },
  "post__v1_checkpoints_access": { method: "POST", path: "/v1/checkpoints/access", owner: "dados", implementation: "specified", request: "CheckpointTargetRequest", response: "CheckpointRequirement", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_checkpoints_justifications": { method: "POST", path: "/v1/checkpoints/justifications", owner: "dados", implementation: "specified", request: "JustificationRequest", response: "Justification", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_checkpoints_rules": { method: "POST", path: "/v1/checkpoints/rules", owner: "dados", implementation: "specified", request: "CheckpointRuleRequest", response: "CheckpointRule", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_clean_rooms": { method: "POST", path: "/v1/clean-rooms", owner: "dados", implementation: "implemented", request: "CleanRoomCreateRequest", response: "CleanRoom", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_clean_rooms_roomId_accept": { method: "POST", path: "/v1/clean-rooms/{roomId}/accept", owner: "dados", implementation: "implemented", request: null, response: "CleanRoom", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId"] },
  "post__v1_clean_rooms_roomId_assets": { method: "POST", path: "/v1/clean-rooms/{roomId}/assets", owner: "dados", implementation: "implemented", request: "CleanRoomAssetRequest", response: "CleanRoomAsset", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId"] },
  "post__v1_clean_rooms_roomId_collaborators": { method: "POST", path: "/v1/clean-rooms/{roomId}/collaborators", owner: "dados", implementation: "implemented", request: "CleanRoomInviteRequest", response: "CleanRoomCollaborator", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId"] },
  "post__v1_clean_rooms_roomId_leave": { method: "POST", path: "/v1/clean-rooms/{roomId}/leave", owner: "dados", implementation: "implemented", request: null, response: null, successStatus: 204, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId"] },
  "post__v1_clean_rooms_roomId_notebooks": { method: "POST", path: "/v1/clean-rooms/{roomId}/notebooks", owner: "dados", implementation: "implemented", request: "CleanRoomNotebookCreateRequest", response: "CleanRoomNotebook", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId"] },
  "post__v1_clean_rooms_roomId_notebooks_notebookId_runs": { method: "POST", path: "/v1/clean-rooms/{roomId}/notebooks/{notebookId}/runs", owner: "dados", implementation: "implemented", request: "CleanRoomRunRequest", response: "CleanRoomRun", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId","notebookId"] },
  "post__v1_clean_rooms_roomId_notebooks_notebookId_versions": { method: "POST", path: "/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions", owner: "dados", implementation: "implemented", request: "CleanRoomNotebookVersionRequest", response: "CleanRoomNotebook", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["roomId","notebookId"] },
  "post__v1_clean_rooms_roomId_notebooks_notebookId_versions_versionNo_reviews": { method: "POST", path: "/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions/{versionNo}/reviews", owner: "dados", implementation: "implemented", request: "CleanRoomReviewRequest", response: "CleanRoomNotebookVersion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId","notebookId","versionNo"] },
  "post__v1_clean_rooms_roomId_runs_runId_cancel": { method: "POST", path: "/v1/clean-rooms/{roomId}/runs/{runId}/cancel", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomRun", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId","runId"] },
  "post__v1_compute_pools": { method: "POST", path: "/v1/compute-pools", owner: "fundacao", implementation: "specified", request: "ComputePoolCreateRequest", response: "ComputePool", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_compute_pools_id_sql": { method: "POST", path: "/v1/compute-pools/{id}/sql", owner: "transformacao", implementation: null, request: "Uint8Array", response: "Uint8Array", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "post__v1_compute_pools_id_start": { method: "POST", path: "/v1/compute-pools/{id}/start", owner: "fundacao", implementation: "specified", request: null, response: "ComputePool", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_compute_pools_id_stop": { method: "POST", path: "/v1/compute-pools/{id}/stop", owner: "fundacao", implementation: "specified", request: null, response: "ComputePool", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_connectors": { method: "POST", path: "/v1/connectors", owner: "dados", implementation: "specified", request: "ConnectorRequest", response: "ConnectorSpec", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_connectors_id_lifecycle": { method: "POST", path: "/v1/connectors/{id}/lifecycle", owner: "dados", implementation: "specified", request: "ConnectorLifecycleCommand", response: "ConnectorSpec", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_connectors_id_start": { method: "POST", path: "/v1/connectors/{id}/start", owner: "dados", implementation: "specified", request: "ConnectorStartRequest", response: "Run", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_connectors_id_start_objects": { method: "POST", path: "/v1/connectors/{id}/start-objects", owner: "dados", implementation: "specified", request: "ConnectorStartRequest", response: "ObjectStorageIngestion", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_conversations": { method: "POST", path: "/v1/conversations", owner: "tess", implementation: "implemented", request: "TessConversationRequest", response: "Conversation", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_custom_connections": { method: "POST", path: "/v1/custom-connections", owner: "dados", implementation: "specified", request: "CustomConnectionRequest", response: "CustomConnection", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_custom_connections_id_describe": { method: "POST", path: "/v1/custom-connections/{id}/describe", owner: "dados", implementation: "specified", request: "CustomSourceRequest", response: "CustomOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_custom_connections_id_ingestions": { method: "POST", path: "/v1/custom-connections/{id}/ingestions", owner: "dados", implementation: "specified", request: "CustomIngestionRequest", response: "CustomOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_custom_connections_id_test": { method: "POST", path: "/v1/custom-connections/{id}/test", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "CustomOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_custom_connectors": { method: "POST", path: "/v1/custom-connectors", owner: "dados", implementation: "specified", request: "CustomConnectorRequest", response: "CustomConnector", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_custom_connectors_presets_dicomweb": { method: "POST", path: "/v1/custom-connectors/presets/dicomweb", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "CustomConnector", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_custom_connectors_presets_fhir_r4": { method: "POST", path: "/v1/custom-connectors/presets/fhir-r4", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "CustomConnector", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_custom_connectors_presets_hl7_v2": { method: "POST", path: "/v1/custom-connectors/presets/hl7-v2", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "CustomConnector", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_custom_connectors_presets_kafka": { method: "POST", path: "/v1/custom-connectors/presets/kafka", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "CustomConnector", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_custom_schedules": { method: "POST", path: "/v1/custom-schedules", owner: "dados", implementation: "specified", request: "CustomScheduleRequest", response: "CustomSchedule", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_custom_schedules_id_pause": { method: "POST", path: "/v1/custom-schedules/{id}/pause", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "CustomSchedule", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_custom_schedules_id_resume": { method: "POST", path: "/v1/custom-schedules/{id}/resume", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "CustomSchedule", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards": { method: "POST", path: "/v1/dashboards", owner: "aplicacoes", implementation: "specified", request: "DashboardDraftRequest", response: "DashboardVersion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_dashboards_id_discard": { method: "POST", path: "/v1/dashboards/{id}/discard", owner: "aplicacoes", implementation: "specified", request: null, response: "DashboardVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_draft": { method: "POST", path: "/v1/dashboards/{id}/draft", owner: "aplicacoes", implementation: "specified", request: "DashboardDraftRequest", response: "DashboardVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_publish": { method: "POST", path: "/v1/dashboards/{id}/publish", owner: "aplicacoes", implementation: "specified", request: null, response: "DashboardVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_schedules": { method: "POST", path: "/v1/dashboards/{id}/schedules", owner: "aplicacoes", implementation: "specified", request: "DashboardScheduleRequest", response: "DashboardSchedule", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_schedules_pause": { method: "POST", path: "/v1/dashboards/{id}/schedules/pause", owner: "aplicacoes", implementation: "specified", request: "DashboardScheduleCommand", response: "DashboardSchedule", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_schedules_resume": { method: "POST", path: "/v1/dashboards/{id}/schedules/resume", owner: "aplicacoes", implementation: "specified", request: "DashboardScheduleCommand", response: "DashboardSchedule", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_schedules_subscribe": { method: "POST", path: "/v1/dashboards/{id}/schedules/subscribe", owner: "aplicacoes", implementation: "specified", request: "DashboardScheduleCommand", response: "DashboardSchedule", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_schedules_unsubscribe": { method: "POST", path: "/v1/dashboards/{id}/schedules/unsubscribe", owner: "aplicacoes", implementation: "specified", request: "DashboardScheduleCommand", response: "DashboardSchedule", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_unpublish": { method: "POST", path: "/v1/dashboards/{id}/unpublish", owner: "aplicacoes", implementation: "specified", request: null, response: "DashboardVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_dashboards_id_widgets_widgetId_read": { method: "POST", path: "/v1/dashboards/{id}/widgets/{widgetId}:read", owner: "aplicacoes", implementation: "specified", request: "AppWidgetReadRequest", response: "DashboardWidgetPage", successStatus: 200, headers: [], query: [], pathParams: ["id","widgetId"] },
  "post__v1_dashboards_id_widgets_widgetId_runs": { method: "POST", path: "/v1/dashboards/{id}/widgets/{widgetId}/runs", owner: "aplicacoes", implementation: "specified", request: "AppWidgetRunRequest", response: "AppWidgetRun", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","widgetId"] },
  "post__v1_data_classification_catalogs": { method: "POST", path: "/v1/data-classification/catalogs", owner: "dados", implementation: "specified", request: "DataClassificationBatchRequest", response: "DataClassificationCatalogPage", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_data_classification_classifiers": { method: "POST", path: "/v1/data-classification/classifiers", owner: "dados", implementation: "specified", request: "DataClassifierRequest", response: "DataClassifier", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_data_classification_classifiers_preview": { method: "POST", path: "/v1/data-classification/classifiers/preview", owner: "dados", implementation: "specified", request: "DataClassifierRequest", response: "DataClassifierPreview", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_data_classification_detections_id_exclude": { method: "POST", path: "/v1/data-classification/detections/{id}/exclude", owner: "dados", implementation: "specified", request: null, response: "DataClassificationDetection", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_data_classification_scans": { method: "POST", path: "/v1/data-classification/scans", owner: "dados", implementation: "specified", request: "DataClassificationScanRequest", response: "DataClassificationScan", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_data_quality_health": { method: "POST", path: "/v1/data-quality/health", owner: "dados", implementation: "specified", request: "QualityHealthRequest", response: "QualityHealthResponse", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_data_quality_incidents_tableId_assign": { method: "POST", path: "/v1/data-quality/incidents/{tableId}:assign", owner: "dados", implementation: "specified", request: null, response: "QualityIncident", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["tableId"] },
  "post__v1_data_quality_incidents_tableId_dismiss": { method: "POST", path: "/v1/data-quality/incidents/{tableId}:dismiss", owner: "dados", implementation: "specified", request: null, response: "QualityIncident", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["tableId"] },
  "post__v1_data_quality_tables_fullName_monitor": { method: "POST", path: "/v1/data-quality/tables/{fullName}/monitor", owner: "dados", implementation: "specified", request: "QualityProfileMonitorRequest", response: "QualityProfileMonitor", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["fullName"] },
  "post__v1_data_quality_tables_fullName_monitor_refreshes": { method: "POST", path: "/v1/data-quality/tables/{fullName}/monitor/refreshes", owner: "dados", implementation: "specified", request: null, response: "QualityProfileRefresh", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["fullName"] },
  "post__v1_database_connections": { method: "POST", path: "/v1/database-connections", owner: "dados", implementation: "specified", request: "DatabaseConnectionRequest", response: "DatabaseConnection", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_database_connections_id_ingestions": { method: "POST", path: "/v1/database-connections/{id}/ingestions", owner: "dados", implementation: "specified", request: "DatabaseIngestionRequest", response: "DatabaseOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_database_connections_id_test": { method: "POST", path: "/v1/database-connections/{id}/test", owner: "dados", implementation: "specified", request: "DatabaseTestRequest", response: "DatabaseOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_database_schedules": { method: "POST", path: "/v1/database-schedules", owner: "dados", implementation: "specified", request: "DatabaseScheduleRequest", response: "DatabaseSchedule", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_database_schedules_id_pause": { method: "POST", path: "/v1/database-schedules/{id}/pause", owner: "dados", implementation: "specified", request: "DatabaseTestRequest", response: "DatabaseSchedule", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_database_schedules_id_resume": { method: "POST", path: "/v1/database-schedules/{id}/resume", owner: "dados", implementation: "specified", request: "DatabaseTestRequest", response: "DatabaseSchedule", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_declarative_pipelines": { method: "POST", path: "/v1/declarative-pipelines", owner: "transformacao", implementation: "specified", request: "DeclarativePipelineRequest", response: "DeclarativePipeline", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_declarative_pipelines_id_updates": { method: "POST", path: "/v1/declarative-pipelines/{id}/updates", owner: "transformacao", implementation: "specified", request: "DeclarativeUpdateRequest", response: "DeclarativeUpdate", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_declarative_pipelines_id_updates_updateId_stop": { method: "POST", path: "/v1/declarative-pipelines/{id}/updates/{updateId}/stop", owner: "transformacao", implementation: "specified", request: "DeclarativeCommand", response: "DeclarativeUpdate", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","updateId"] },
  "post__v1_deletion_requests": { method: "POST", path: "/v1/deletion-requests", owner: "fundacao", implementation: "specified", request: "DeletionCommand", response: "DeletionRequest", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_discover_domains": { method: "POST", path: "/v1/discover/domains", owner: "dados", implementation: "specified", request: "DiscoverDomainRequest", response: "DiscoverDomainItem", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_discover_domains_id_restore": { method: "POST", path: "/v1/discover/domains/{id}/restore", owner: "dados", implementation: "specified", request: null, response: "DiscoverDomainItem", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_discover_domains_id_trash": { method: "POST", path: "/v1/discover/domains/{id}/trash", owner: "dados", implementation: "specified", request: null, response: "DiscoverDomainItem", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_discover_pages": { method: "POST", path: "/v1/discover/pages", owner: "dados", implementation: "specified", request: "DiscoverKnowledgePageRequest", response: "DiscoverKnowledgePage", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_discover_pages_id_publish": { method: "POST", path: "/v1/discover/pages/{id}/publish", owner: "dados", implementation: "specified", request: null, response: "DiscoverKnowledgePage", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_discover_pages_id_trash": { method: "POST", path: "/v1/discover/pages/{id}/trash", owner: "dados", implementation: "specified", request: null, response: "DiscoverKnowledgePage", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_discover_pages_id_unpublish": { method: "POST", path: "/v1/discover/pages/{id}/unpublish", owner: "dados", implementation: "specified", request: null, response: "DiscoverKnowledgePage", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_document_agents": { method: "POST", path: "/v1/document-agents", owner: "tess", implementation: "implemented", request: "DocumentAgentRequest", response: "DocumentAgent", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_document_agents_id_commands": { method: "POST", path: "/v1/document-agents/{id}/commands", owner: "tess", implementation: "implemented", request: "DocumentAgentCommand", response: "DocumentAgent", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_document_agents_id_versions": { method: "POST", path: "/v1/document-agents/{id}/versions", owner: "tess", implementation: "implemented", request: "DocumentAgentSpec", response: "DocumentAgentVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_document_agents_id_versions_version_requests": { method: "POST", path: "/v1/document-agents/{id}/versions/{version}/requests", owner: "tess", implementation: "implemented", request: "DocumentAgentInput", response: "DocumentAgentReply", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","version"] },
  "post__v1_document_agents_sources_resolve": { method: "POST", path: "/v1/document-agents/sources/resolve", owner: "tess", implementation: "implemented", request: "DocumentAgentSourceRequest", response: "DocumentAgentSource", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_document_parsing_jobs": { method: "POST", path: "/v1/document-parsing-jobs", owner: "tess", implementation: "implemented", request: "DocumentParsingRequest", response: "DocumentParsingJob", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_dropped_tables_id_restore": { method: "POST", path: "/v1/dropped-tables/{id}/restore", owner: "dados", implementation: "specified", request: null, response: "TableDetail", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_evaluations": { method: "POST", path: "/v1/evaluations", owner: "tess", implementation: "specified", request: "EvaluationRequest", response: "Evaluation", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_external_locations": { method: "POST", path: "/v1/external-locations", owner: "dados", implementation: "specified", request: "ExternalLocationRequest", response: "ExternalLocation", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_external_metadata": { method: "POST", path: "/v1/external-metadata", owner: "dados", implementation: "specified", request: "ExternalMetadataRequest", response: "ExternalMetadata", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_external_metadata_name_lineage": { method: "POST", path: "/v1/external-metadata/{name}/lineage", owner: "dados", implementation: "specified", request: "ExternalLineageRequest", response: "ExternalLineage", successStatus: 201, headers: ["Idempotency-Key","Idempotency-Key"], query: [], pathParams: ["name"] },
  "post__v1_features": { method: "POST", path: "/v1/features", owner: "tess", implementation: "implemented", request: "FeatureRequest", response: "FeatureDefinition", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_features_id_commands": { method: "POST", path: "/v1/features/{id}/commands", owner: "tess", implementation: "implemented", request: "FeatureCommand", response: "FeatureDefinition", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_features_sources_resolve": { method: "POST", path: "/v1/features/sources/resolve", owner: "tess", implementation: "implemented", request: "FeatureSourceRequest", response: "FeatureSource", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_feedback": { method: "POST", path: "/v1/feedback", owner: "fundacao", implementation: "specified", request: "FeedbackRequest", response: "Feedback", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_files": { method: "POST", path: "/v1/files", owner: "fundacao", implementation: "specified", request: "FileCreateRequest", response: "WorkspaceFile", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_files_id_comment_threads": { method: "POST", path: "/v1/files/{id}/comment-threads", owner: "transformacao", implementation: "implemented", request: "FileCommentThreadRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post__v1_files_id_comment_threads_threadId_comments": { method: "POST", path: "/v1/files/{id}/comment-threads/{threadId}/comments", owner: "transformacao", implementation: "implemented", request: "CommentRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id","threadId"] },
  "post__v1_files_id_comment_threads_threadId_reopen": { method: "POST", path: "/v1/files/{id}/comment-threads/{threadId}:reopen", owner: "transformacao", implementation: "implemented", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_files_id_comment_threads_threadId_resolve": { method: "POST", path: "/v1/files/{id}/comment-threads/{threadId}:resolve", owner: "transformacao", implementation: "implemented", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_files_id_executions": { method: "POST", path: "/v1/files/{id}/executions", owner: "transformacao", implementation: "specified", request: "FileExecuteRequest", response: "FileExecution", successStatus: 202, headers: ["Idempotency-Key","Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_files_id_executions_executionId_cancel": { method: "POST", path: "/v1/files/{id}/executions/{executionId}/cancel", owner: "transformacao", implementation: "specified", request: "NotebookAdvanceRequest", response: "FileExecution", successStatus: 201, headers: ["Idempotency-Key","Idempotency-Key","If-Match"], query: [], pathParams: ["id","executionId"] },
  "post__v1_folders": { method: "POST", path: "/v1/folders", owner: "fundacao", implementation: "specified", request: "FolderRequest", response: "WorkspaceEntry", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_folders_id_import": { method: "POST", path: "/v1/folders/{id}/import", owner: "fundacao", implementation: "specified", request: "WorkspaceImportRequest", response: "WorkspaceImportResponse", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post__v1_foreign_catalogs": { method: "POST", path: "/v1/foreign-catalogs", owner: "dados", implementation: "specified", request: "ForeignCatalogRequest", response: "ForeignCatalog", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_git_credentials": { method: "POST", path: "/v1/git-credentials", owner: "fundacao", implementation: "specified", request: "GitCredentialRequest", response: "GitCredential", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_git_folders": { method: "POST", path: "/v1/git-folders", owner: "fundacao", implementation: "specified", request: "GitFolderRequest", response: "GitFolder", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_git_folders_id_branches": { method: "POST", path: "/v1/git-folders/{id}/branches", owner: "fundacao", implementation: "specified", request: "GitBranchCreateRequest", response: "GitOperationResult", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_git_folders_id_checkout": { method: "POST", path: "/v1/git-folders/{id}/checkout", owner: "fundacao", implementation: "specified", request: "GitCheckoutRequest", response: "GitOperationResult", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_git_folders_id_commit": { method: "POST", path: "/v1/git-folders/{id}/commit", owner: "fundacao", implementation: "specified", request: "GitCommitRequest", response: "GitOperationResult", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_git_folders_id_pull": { method: "POST", path: "/v1/git-folders/{id}/pull", owner: "fundacao", implementation: "specified", request: "GitPullRequest", response: "GitOperationResult", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_git_folders_id_reset": { method: "POST", path: "/v1/git-folders/{id}/reset", owner: "fundacao", implementation: "specified", request: "GitResetRequest", response: "GitOperationResult", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_governed_tags": { method: "POST", path: "/v1/governed-tags", owner: "dados", implementation: "specified", request: "GovernedTagRequest", response: "GovernedTag", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_hosted_apps": { method: "POST", path: "/v1/hosted-apps", owner: "aplicacoes", implementation: "implemented", request: "HostedAppCreateRequest", response: "HostedApp", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_hosted_apps_name_deployments": { method: "POST", path: "/v1/hosted-apps/{name}/deployments", owner: "aplicacoes", implementation: "implemented", request: "HostedAppDeploymentRequest", response: "HostedAppDeployment", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["name"] },
  "post__v1_hosted_apps_name_start": { method: "POST", path: "/v1/hosted-apps/{name}/start", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedApp", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["name"] },
  "post__v1_hosted_apps_name_stop": { method: "POST", path: "/v1/hosted-apps/{name}/stop", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedApp", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["name"] },
  "post__v1_hosted_apps_name_tickets": { method: "POST", path: "/v1/hosted-apps/{name}/tickets", owner: "aplicacoes", implementation: "implemented", request: null, response: "HostedAppTicket", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["name"] },
  "post__v1_ideas": { method: "POST", path: "/v1/ideas", owner: "fundacao", implementation: "specified", request: "IdeaRequest", response: "Idea", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_import_plans": { method: "POST", path: "/v1/import-plans", owner: "dados", implementation: "specified", request: "ImportPlanRequest", response: "ImportPlan", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_import_runs": { method: "POST", path: "/v1/import-runs", owner: "dados", implementation: "specified", request: "ImportRequest", response: "ImportRun", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ingestion_uploads": { method: "POST", path: "/v1/ingestion-uploads", owner: "dados", implementation: "specified", request: "IngestionUploadRequest", response: "IngestionUpload", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ingestion_uploads_id_complete": { method: "POST", path: "/v1/ingestion-uploads/{id}/complete", owner: "dados", implementation: "specified", request: null, response: "IngestionReceipt", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ingestions": { method: "POST", path: "/v1/ingestions", owner: "dados", implementation: "specified", request: "Uint8Array", response: "IngestionReceipt", successStatus: 202, headers: ["Idempotency-Key","X-Content-SHA256"], query: ["connector","name"], pathParams: [] },
  "post__v1_ingestions_id_drift_decision": { method: "POST", path: "/v1/ingestions/{id}/drift-decision", owner: "dados", implementation: "specified", request: "DriftDecisionRequest", response: "IngestionReceipt", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_installation_update_requests": { method: "POST", path: "/v1/installation/update-requests", owner: "operacao", implementation: "specified", request: "InstallationUpdateRequest", response: "InstallationUpdateTicket", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_installation_update_requests_claim": { method: "POST", path: "/v1/installation/update-requests/claim", owner: "operacao", implementation: "specified", request: "InstallationUpdateClaimRequest", response: "InstallationUpdateClaim", successStatus: 201, headers: [], query: [], pathParams: [] },
  "post__v1_interface_action_proposals": { method: "POST", path: "/v1/interface-action-proposals", owner: "acoes", implementation: "specified", request: "InterfaceActionProposalRequest", response: "ActionProposal", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_internal_engines_id_submit": { method: "POST", path: "/v1/internal/engines/{id}/submit", owner: "fundacao", implementation: "specified", request: "ExecutionSpec", response: "Run", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_internal_policy_check": { method: "POST", path: "/v1/internal/policy/check", owner: "fundacao", implementation: "specified", request: "PolicyCheck", response: "PolicyDecision", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_internal_runs_id_commit": { method: "POST", path: "/v1/internal/runs/{id}/commit", owner: "fundacao", implementation: "specified", request: "SnapshotCommit", response: "CommitReceipt", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_internal_runs_id_heartbeat": { method: "POST", path: "/v1/internal/runs/{id}/heartbeat", owner: "fundacao", implementation: "specified", request: "Lease", response: "Lease", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_jobs": { method: "POST", path: "/v1/jobs", owner: "transformacao", implementation: "specified", request: "JobCreateRequest", response: "Job", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_jobs_id_pause": { method: "POST", path: "/v1/jobs/{id}/pause", owner: "transformacao", implementation: "specified", request: "JobCommand", response: "Job", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_jobs_id_resume": { method: "POST", path: "/v1/jobs/{id}/resume", owner: "transformacao", implementation: "specified", request: "JobCommand", response: "Job", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_jobs_id_runs": { method: "POST", path: "/v1/jobs/{id}/runs", owner: "transformacao", implementation: "specified", request: "JobRunStartRequest", response: "JobRun", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_jobs_id_runs_runId_cancel": { method: "POST", path: "/v1/jobs/{id}/runs/{runId}/cancel", owner: "transformacao", implementation: "specified", request: "JobCommand", response: "JobRun", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","runId"] },
  "post__v1_jobs_id_runs_runId_repair": { method: "POST", path: "/v1/jobs/{id}/runs/{runId}/repair", owner: "transformacao", implementation: "specified", request: "JobRunRepairRequest", response: "JobRun", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","runId"] },
  "post__v1_lakebase_cdf_feeds": { method: "POST", path: "/v1/lakebase-cdf-feeds", owner: "dados", implementation: "implemented", request: "LakebaseCdfFeedCreateRequest", response: "LakebaseCdfFeed", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_lakebase_cdf_feeds_id_disable": { method: "POST", path: "/v1/lakebase-cdf-feeds/{id}/disable", owner: "dados", implementation: "implemented", request: null, response: "LakebaseCdfFeed", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_lakebase_projects": { method: "POST", path: "/v1/lakebase/projects", owner: "dados", implementation: "implemented", request: "LakebaseProjectCreateRequest", response: "LakebaseProject", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_lakebase_projects_id_branches": { method: "POST", path: "/v1/lakebase/projects/{id}/branches", owner: "dados", implementation: "implemented", request: "LakebaseBranchCreateRequest", response: "LakebaseBranch", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_lakebase_projects_id_branches_branchId_reset": { method: "POST", path: "/v1/lakebase/projects/{id}/branches/{branchId}/reset", owner: "dados", implementation: "implemented", request: null, response: "LakebaseBranch", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","branchId"] },
  "post__v1_lakebase_projects_id_branches_branchId_start": { method: "POST", path: "/v1/lakebase/projects/{id}/branches/{branchId}/start", owner: "dados", implementation: "implemented", request: null, response: "LakebaseBranch", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","branchId"] },
  "post__v1_lakebase_projects_id_branches_branchId_suspend": { method: "POST", path: "/v1/lakebase/projects/{id}/branches/{branchId}/suspend", owner: "dados", implementation: "implemented", request: null, response: "LakebaseBranch", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","branchId"] },
  "post__v1_lakebase_projects_id_credentials": { method: "POST", path: "/v1/lakebase/projects/{id}/credentials", owner: "dados", implementation: "implemented", request: "LakebaseCredentialRequest", response: "LakebaseCredential", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_lakebase_projects_id_data_api_disable": { method: "POST", path: "/v1/lakebase/projects/{id}/data-api/disable", owner: "dados", implementation: "implemented", request: null, response: "LakebaseProject", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_lakebase_projects_id_data_api_enable": { method: "POST", path: "/v1/lakebase/projects/{id}/data-api/enable", owner: "dados", implementation: "implemented", request: null, response: "LakebaseProject", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_lakebase_projects_id_start": { method: "POST", path: "/v1/lakebase/projects/{id}/start", owner: "dados", implementation: "implemented", request: null, response: "LakebaseProject", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_lakebase_projects_id_statements": { method: "POST", path: "/v1/lakebase/projects/{id}/statements", owner: "dados", implementation: "implemented", request: "LakebaseStatementRequest", response: "LakebaseStatementResult", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_lakebase_projects_id_suspend": { method: "POST", path: "/v1/lakebase/projects/{id}/suspend", owner: "dados", implementation: "implemented", request: null, response: "LakebaseProject", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_lakebase_projects_id_tables_schema_name_rows": { method: "POST", path: "/v1/lakebase/projects/{id}/tables/{schema}/{name}/rows", owner: "dados", implementation: "implemented", request: "LakebaseRowWriteRequest", response: "LakebaseRowWriteResult", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["id","schema","name"] },
  "post__v1_managed_connectors_id_prepare": { method: "POST", path: "/v1/managed-connectors/{id}/prepare", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "CustomConnector", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_map_drawings": { method: "POST", path: "/v1/map-drawings", owner: "aplicacoes", implementation: "specified", request: "MapDrawingRequest", response: "MapDrawing", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_map_regions": { method: "POST", path: "/v1/map-regions", owner: "aplicacoes", implementation: "specified", request: "MapRegionRequest", response: "MapRegion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_map_regions_id_chunks": { method: "POST", path: "/v1/map-regions/{id}/chunks", owner: "aplicacoes", implementation: "specified", request: "MapRegionChunk", response: "MapRegion", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_map_regions_id_complete": { method: "POST", path: "/v1/map-regions/{id}/complete", owner: "aplicacoes", implementation: "specified", request: null, response: "MapRegion", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_access_id_approve": { method: "POST", path: "/v1/marketplace/access/{id}/approve", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceAccess", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_access_id_cancel": { method: "POST", path: "/v1/marketplace/access/{id}/cancel", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceAccess", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_access_id_reject": { method: "POST", path: "/v1/marketplace/access/{id}/reject", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceAccess", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_access_id_restore": { method: "POST", path: "/v1/marketplace/access/{id}/restore", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceAccess", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_access_id_revoke": { method: "POST", path: "/v1/marketplace/access/{id}/revoke", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceAccess", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_access_id_uninstall": { method: "POST", path: "/v1/marketplace/access/{id}/uninstall", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceAccess", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_listings": { method: "POST", path: "/v1/marketplace/listings", owner: "dados", implementation: "implemented", request: "MarketplaceListingRequest", response: "MarketplaceListing", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_marketplace_listings_id_access": { method: "POST", path: "/v1/marketplace/listings/{id}/access", owner: "dados", implementation: "implemented", request: "MarketplaceAccessRequest", response: "MarketplaceAccess", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_listings_id_publish": { method: "POST", path: "/v1/marketplace/listings/{id}/publish", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceListing", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_listings_id_unpublish": { method: "POST", path: "/v1/marketplace/listings/{id}/unpublish", owner: "dados", implementation: "implemented", request: null, response: "MarketplaceListing", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_marketplace_providers": { method: "POST", path: "/v1/marketplace/providers", owner: "dados", implementation: "implemented", request: "MarketplaceProviderRequest", response: "MarketplaceProvider", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_marking_categories": { method: "POST", path: "/v1/marking-categories", owner: "dados", implementation: "specified", request: "MarkingCategoryRequest", response: "MarkingCategory", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_markings": { method: "POST", path: "/v1/markings", owner: "dados", implementation: "specified", request: "MarkingRequest", response: "Marking", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_markings_resources_dataset_id_markingId_remove": { method: "POST", path: "/v1/markings/resources/dataset/{id}/{markingId}/remove", owner: "dados", implementation: "specified", request: "MarkingRemoveRequest", response: "MarkingApplied", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","markingId"] },
  "post__v1_memories": { method: "POST", path: "/v1/memories", owner: "tess", implementation: "specified", request: "MemoryRequest", response: "Memory", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_memories_id_approve": { method: "POST", path: "/v1/memories/{id}/approve", owner: "tess", implementation: "specified", request: "MemoryDecisionRequest", response: "Memory", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_memories_id_forget": { method: "POST", path: "/v1/memories/{id}/forget", owner: "tess", implementation: "specified", request: "DeletionCommand", response: "MemoryForgetReceipt", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_memories_id_reject": { method: "POST", path: "/v1/memories/{id}/reject", owner: "tess", implementation: "specified", request: "MemoryDecisionRequest", response: "Memory", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_memories_recall": { method: "POST", path: "/v1/memories:recall", owner: "tess", implementation: "specified", request: "MemoryRecallRequest", response: "MemoryPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_metric_views": { method: "POST", path: "/v1/metric-views", owner: "transformacao", implementation: "specified", request: "MetricViewRequest", response: "MetricView", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_metric_views_id_publish": { method: "POST", path: "/v1/metric-views/{id}/publish", owner: "transformacao", implementation: "specified", request: null, response: "MetricView", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_metric_views_id_restore": { method: "POST", path: "/v1/metric-views/{id}/restore", owner: "transformacao", implementation: "specified", request: null, response: "MetricView", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_metric_views_preview": { method: "POST", path: "/v1/metric-views:preview", owner: "transformacao", implementation: "specified", request: "MetricViewPreviewRequest", response: "Run", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_migration_projects": { method: "POST", path: "/v1/migration-projects", owner: "dados", implementation: "implemented", request: "SqlMigrationProjectRequest", response: "SqlMigrationProject", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_migration_projects_id_analyses": { method: "POST", path: "/v1/migration-projects/{id}/analyses", owner: "dados", implementation: "implemented", request: "SqlMigrationAnalyze", response: "SqlMigrationReport", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_migration_projects_id_restore": { method: "POST", path: "/v1/migration-projects/{id}/restore", owner: "dados", implementation: "implemented", request: null, response: "SqlMigrationProject", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_migration_projects_id_sources": { method: "POST", path: "/v1/migration-projects/{id}/sources", owner: "dados", implementation: "implemented", request: "SqlMigrationUpload", response: "SqlMigrationSource", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_migration_projects_id_trash": { method: "POST", path: "/v1/migration-projects/{id}/trash", owner: "dados", implementation: "implemented", request: null, response: "SqlMigrationProject", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_model_endpoints_id_invocations": { method: "POST", path: "/v1/model-endpoints/{id}/invocations", owner: "tess", implementation: "implemented", request: "ModelPredictionRequest", response: "ModelPredictionResult", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_models": { method: "POST", path: "/v1/models", owner: "tess", implementation: "specified", request: "ModelRequest", response: "Model", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_models_id_versions": { method: "POST", path: "/v1/models/{id}/versions", owner: "tess", implementation: "specified", request: "ModelRequest", response: "Model", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_notebooks": { method: "POST", path: "/v1/notebooks", owner: "transformacao", implementation: "specified", request: "NotebookCreateRequest", response: "NotebookDocument", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_notebooks_id_comment_threads": { method: "POST", path: "/v1/notebooks/{id}/comment-threads", owner: "transformacao", implementation: "specified", request: "CommentThreadRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post__v1_notebooks_id_comment_threads_threadId_comments": { method: "POST", path: "/v1/notebooks/{id}/comment-threads/{threadId}/comments", owner: "transformacao", implementation: "specified", request: "CommentRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id","threadId"] },
  "post__v1_notebooks_id_comment_threads_threadId_reopen": { method: "POST", path: "/v1/notebooks/{id}/comment-threads/{threadId}:reopen", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_notebooks_id_comment_threads_threadId_resolve": { method: "POST", path: "/v1/notebooks/{id}/comment-threads/{threadId}:resolve", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_notebooks_id_executions": { method: "POST", path: "/v1/notebooks/{id}/executions", owner: "transformacao", implementation: "specified", request: "NotebookExecuteRequest", response: "NotebookExecution", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_notebooks_id_executions_executionId_advance": { method: "POST", path: "/v1/notebooks/{id}/executions/{executionId}/advance", owner: "transformacao", implementation: "specified", request: "NotebookAdvanceRequest", response: "NotebookExecution", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","executionId"] },
  "post__v1_notebooks_id_presence": { method: "POST", path: "/v1/notebooks/{id}/presence", owner: "transformacao", implementation: "specified", request: "PresenceRequest", response: "PresenceList", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "post__v1_notification_deliveries": { method: "POST", path: "/v1/notification-deliveries", owner: "acoes", implementation: "specified", request: "NotificationDeliveryRequest", response: "NotificationDelivery", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_notification_destinations": { method: "POST", path: "/v1/notification-destinations", owner: "acoes", implementation: "specified", request: "NotificationDestinationCreate", response: "NotificationDestination", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_notification_destinations_id_test": { method: "POST", path: "/v1/notification-destinations/{id}/test", owner: "acoes", implementation: "specified", request: null, response: "NotificationDelivery", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_exploration_folders": { method: "POST", path: "/v1/object-exploration-folders", owner: "ontologia", implementation: "implemented", request: "ObjectExplorationFolderRequest", response: "ObjectExplorationFolder", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_object_explorations": { method: "POST", path: "/v1/object-explorations", owner: "ontologia", implementation: "implemented", request: "ObjectExplorationRequest", response: "ObjectExploration", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_object_interfaces": { method: "POST", path: "/v1/object-interfaces", owner: "ontologia", implementation: "specified", request: "ObjectInterfaceRequest", response: "ObjectInterface", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_object_interfaces_id_lifecycle": { method: "POST", path: "/v1/object-interfaces/{id}/lifecycle", owner: "ontologia", implementation: "specified", request: "InterfaceLifecycleCommand", response: "ObjectInterface", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_interfaces_id_query": { method: "POST", path: "/v1/object-interfaces/{id}/query", owner: "ontologia", implementation: "specified", request: "InterfaceQueryRequest", response: "InterfaceObjectPage", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_interfaces_id_versions": { method: "POST", path: "/v1/object-interfaces/{id}/versions", owner: "ontologia", implementation: "specified", request: "ObjectInterfaceRequest", response: "ObjectInterface", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_storage_connections": { method: "POST", path: "/v1/object-storage-connections", owner: "dados", implementation: "specified", request: "ObjectStorageConnectionRequest", response: "ObjectStorageConnection", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_object_storage_connections_id_fetch": { method: "POST", path: "/v1/object-storage-connections/{id}/fetch", owner: "dados", implementation: "specified", request: "ObjectStorageFetchRequest", response: "ObjectStorageOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_storage_connections_id_ingest": { method: "POST", path: "/v1/object-storage-connections/{id}/ingest", owner: "dados", implementation: "specified", request: "ObjectStorageIngestRequest", response: "ObjectStorageIngestion", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_storage_connections_id_list": { method: "POST", path: "/v1/object-storage-connections/{id}/list", owner: "dados", implementation: "specified", request: "ObjectStorageListRequest", response: "ObjectStorageOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_storage_connections_id_test": { method: "POST", path: "/v1/object-storage-connections/{id}/test", owner: "dados", implementation: "specified", request: "ObjectStorageTestRequest", response: "ObjectStorageOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_storage_schedules": { method: "POST", path: "/v1/object-storage-schedules", owner: "dados", implementation: "specified", request: "ObjectStorageScheduleRequest", response: "ObjectStorageSchedule", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_object_storage_schedules_id_pause": { method: "POST", path: "/v1/object-storage-schedules/{id}/pause", owner: "dados", implementation: "specified", request: "ObjectStorageTestRequest", response: "ObjectStorageSchedule", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_storage_schedules_id_resume": { method: "POST", path: "/v1/object-storage-schedules/{id}/resume", owner: "dados", implementation: "specified", request: "ObjectStorageTestRequest", response: "ObjectStorageSchedule", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_type_groups": { method: "POST", path: "/v1/object-type-groups", owner: "ontologia", implementation: "specified", request: "ObjectTypeGroupRequest", response: "ObjectTypeGroup", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_object_types": { method: "POST", path: "/v1/object-types", owner: "ontologia", implementation: "specified", request: "ObjectTypeRequest", response: "ObjectTypeVersion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_object_types_id_sync": { method: "POST", path: "/v1/object-types/{id}/sync", owner: "ontologia", implementation: "specified", request: null, response: "ObjectTypeVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_types_id_versions": { method: "POST", path: "/v1/object-types/{id}/versions", owner: "ontologia", implementation: "specified", request: "ObjectTypeRequest", response: "ObjectTypeVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_object_types_id_view_layout_versions": { method: "POST", path: "/v1/object-types/{id}/view-layout/versions", owner: "aplicacoes", implementation: "specified", request: "ObjectViewLayoutRequest", response: "ObjectViewLayout", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: ["view"], pathParams: ["id"] },
  "post__v1_object_types_id_writeback": { method: "POST", path: "/v1/object-types/{id}/writeback", owner: "ontologia", implementation: "specified", request: "ObjectWritebackRequest", response: "ObjectTypeVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_objects_aggregate": { method: "POST", path: "/v1/objects:aggregate", owner: "ontologia", implementation: "specified", request: "AnalysisAggregateQuery", response: "ObjectAggregateResult", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_objects_around": { method: "POST", path: "/v1/objects:around", owner: "ontologia", implementation: "implemented", request: "ObjectAroundRequest", response: "ObjectAroundResult", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_objects_geo": { method: "POST", path: "/v1/objects:geo", owner: "ontologia", implementation: "specified", request: "ObjectGeoRequest", response: "ObjectGeoResponse", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_objects_graph": { method: "POST", path: "/v1/objects:graph", owner: "ontologia", implementation: "specified", request: "ObjectGraphRequest", response: "ObjectGraphResponse", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_objects_id_comment_threads": { method: "POST", path: "/v1/objects/{id}/comment-threads", owner: "transformacao", implementation: "specified", request: "CommentThreadRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post__v1_objects_id_comment_threads_threadId_comments": { method: "POST", path: "/v1/objects/{id}/comment-threads/{threadId}/comments", owner: "transformacao", implementation: "specified", request: "CommentRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id","threadId"] },
  "post__v1_objects_id_comment_threads_threadId_reopen": { method: "POST", path: "/v1/objects/{id}/comment-threads/{threadId}:reopen", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_objects_id_comment_threads_threadId_resolve": { method: "POST", path: "/v1/objects/{id}/comment-threads/{threadId}:resolve", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_objects_id_properties_property_extractions": { method: "POST", path: "/v1/objects/{id}/properties/{property}/extractions", owner: "tess", implementation: "specified", request: "MediaExtractionRequest", response: "MediaExtraction", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","property"] },
  "post__v1_objects_id_time_series_property_query": { method: "POST", path: "/v1/objects/{id}/time-series/{property}/query", owner: "ontologia", implementation: "specified", request: "TimeSeriesQuery", response: "TimeSeriesPage", successStatus: 200, headers: [], query: [], pathParams: ["id","property"] },
  "post__v1_objects_path": { method: "POST", path: "/v1/objects:path", owner: "ontologia", implementation: "specified", request: "AnalysisPathQuery", response: "ObjectPathResult", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_objects_query": { method: "POST", path: "/v1/objects:query", owner: "ontologia", implementation: "specified", request: "ObjectQuery", response: "ObjectPage", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_odata_connections": { method: "POST", path: "/v1/odata-connections", owner: "dados", implementation: "specified", request: "ODataConnectionRequest", response: "ODataConnection", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_odata_connections_id_ingestions": { method: "POST", path: "/v1/odata-connections/{id}/ingestions", owner: "dados", implementation: "specified", request: "ODataIngestionRequest", response: "ODataOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_odata_connections_id_test": { method: "POST", path: "/v1/odata-connections/{id}/test", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "ODataOperation", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_odata_schedules": { method: "POST", path: "/v1/odata-schedules", owner: "dados", implementation: "specified", request: "ODataScheduleRequest", response: "ODataSchedule", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_odata_schedules_id_pause": { method: "POST", path: "/v1/odata-schedules/{id}/pause", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "ODataSchedule", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_odata_schedules_id_resume": { method: "POST", path: "/v1/odata-schedules/{id}/resume", owner: "dados", implementation: "specified", request: "ODataTestRequest", response: "ODataSchedule", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_branches": { method: "POST", path: "/v1/ontology-branches", owner: "ontologia", implementation: "specified", request: "OntologyBranchRequest", response: "OntologyBranch", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ontology_branches_id_activity": { method: "POST", path: "/v1/ontology-branches/{id}/activity", owner: "ontologia", implementation: "specified", request: "OntologyBranchCommentRequest", response: "OntologyBranchActivity", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_branches_id_discard": { method: "POST", path: "/v1/ontology-branches/{id}/discard", owner: "ontologia", implementation: "specified", request: null, response: "OntologyBranch", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_branches_id_merge": { method: "POST", path: "/v1/ontology-branches/{id}/merge", owner: "ontologia", implementation: "specified", request: null, response: "OntologyBranchMergeReceipt", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_branches_id_preview": { method: "POST", path: "/v1/ontology-branches/{id}/preview", owner: "ontologia", implementation: "specified", request: "OntologyBranchPreviewRequest", response: "OntologyBranchPreview", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_branches_id_proposal": { method: "POST", path: "/v1/ontology-branches/{id}/proposal", owner: "ontologia", implementation: "specified", request: "OntologyBranchProposalRequest", response: "OntologyBranch", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_branches_id_rebase": { method: "POST", path: "/v1/ontology-branches/{id}/rebase", owner: "ontologia", implementation: "specified", request: "OntologyBranchRebaseRequest", response: "OntologyBranch", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_branches_id_reviews": { method: "POST", path: "/v1/ontology-branches/{id}/reviews", owner: "ontologia", implementation: "specified", request: "OntologyBranchReviewRequest", response: "OntologyBranch", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_functions": { method: "POST", path: "/v1/ontology-functions", owner: "ontologia", implementation: "specified", request: "OntologyFunctionCreate", response: "OntologyFunction", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ontology_functions_id_executions": { method: "POST", path: "/v1/ontology-functions/{id}/executions", owner: "ontologia", implementation: "specified", request: "OntologyFunctionExecutionRequest", response: "OntologyFunctionExecution", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_functions_id_versions": { method: "POST", path: "/v1/ontology-functions/{id}/versions", owner: "ontologia", implementation: "specified", request: "OntologyFunctionVersionRequest", response: "OntologyFunctionVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_ontology_suggestions": { method: "POST", path: "/v1/ontology-suggestions", owner: "ontologia", implementation: "specified", request: "OntologySuggestionRequest", response: "OntologySuggestion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_ontology_suggestions_id_cancel": { method: "POST", path: "/v1/ontology-suggestions/{id}/cancel", owner: "ontologia", implementation: "specified", request: null, response: "OntologySuggestion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_open_sharing_providers": { method: "POST", path: "/v1/open-sharing/providers", owner: "dados", implementation: "implemented", request: "OpenSharingProviderImportRequest", response: "OpenSharingProvider", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_open_sharing_providers_id_catalogs": { method: "POST", path: "/v1/open-sharing/providers/{id}/catalogs", owner: "dados", implementation: "implemented", request: "OpenSharingCatalogRequest", response: "OpenSharingCatalog", successStatus: 201, headers: ["Idempotency-Key","Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_open_sharing_received_publisher_id_notebooks_alias_clones": { method: "POST", path: "/v1/open-sharing/received/{publisher}/{id}/notebooks/{alias}/clones", owner: "transformacao", implementation: "implemented", request: "OpenSharingNotebookCloneRequest", response: "NotebookDocument", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["publisher","id","alias"] },
  "post__v1_open_sharing_recipients": { method: "POST", path: "/v1/open-sharing/recipients", owner: "dados", implementation: "implemented", request: "OpenSharingRecipientRequest", response: "OpenSharingRecipient", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_open_sharing_recipients_id_revoke": { method: "POST", path: "/v1/open-sharing/recipients/{id}/revoke", owner: "dados", implementation: "implemented", request: "OpenSharingRecipientRotateRequest", response: "OpenSharingRecipient", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_open_sharing_recipients_id_rotate": { method: "POST", path: "/v1/open-sharing/recipients/{id}/rotate", owner: "dados", implementation: "implemented", request: "OpenSharingRecipientRotateRequest", response: "OpenSharingRecipient", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_open_sharing_recipients_oidc": { method: "POST", path: "/v1/open-sharing/recipients/oidc", owner: "dados", implementation: "implemented", request: "OpenSharingOidcRecipientRequest", response: "OpenSharingRecipient", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_open_sharing_recipients_open": { method: "POST", path: "/v1/open-sharing/recipients/open", owner: "dados", implementation: "implemented", request: "OpenSharingOpenRecipientRequest", response: "OpenSharingRecipient", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_open_sharing_shares": { method: "POST", path: "/v1/open-sharing/shares", owner: "dados", implementation: "implemented", request: "OpenSharingShareRequest", response: "OpenSharingShare", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_open_sharing_shares_id_models": { method: "POST", path: "/v1/open-sharing/shares/{id}/models", owner: "dados", implementation: "implemented", request: "OpenSharingModelAddRequest", response: "OpenSharingModelAddResponse", successStatus: 201, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_open_sharing_shares_id_notebooks": { method: "POST", path: "/v1/open-sharing/shares/{id}/notebooks", owner: "dados", implementation: "implemented", request: "OpenSharingNotebookAddRequest", response: "OpenSharingNotebookAddResponse", successStatus: 201, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_open_sharing_shares_id_volumes": { method: "POST", path: "/v1/open-sharing/shares/{id}/volumes", owner: "dados", implementation: "implemented", request: "OpenSharingVolumeAddRequest", response: "OpenSharingVolumeAddResponse", successStatus: 201, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_partner_connections": { method: "POST", path: "/v1/partner-connections", owner: "dados", implementation: "specified", request: "PartnerConnectionRequest", response: "PartnerConnectionCreated", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_pipelines": { method: "POST", path: "/v1/pipelines", owner: "transformacao", implementation: "specified", request: "PipelineDraftRequest", response: "PipelineVersion", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_pipelines_executions_id_advance": { method: "POST", path: "/v1/pipelines/executions/{id}/advance", owner: "transformacao", implementation: "specified", request: "PipelineAdvanceRequest", response: "PipelineExecution", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_pipelines_id_executions": { method: "POST", path: "/v1/pipelines/{id}/executions", owner: "transformacao", implementation: "specified", request: "PipelineStartRequest", response: "PipelineExecution", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_pipelines_id_versions": { method: "POST", path: "/v1/pipelines/{id}/versions", owner: "transformacao", implementation: "specified", request: "PipelineDraftRequest", response: "PipelineVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_pipelines_id_versions_version_": { method: "POST", path: "/v1/pipelines/{id}/versions/{version}", owner: "transformacao", implementation: "specified", request: "PipelineDraftRequest", response: "PipelineVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","version"] },
  "post__v1_pipelines_id_versions_version_publish": { method: "POST", path: "/v1/pipelines/{id}/versions/{version}/publish", owner: "transformacao", implementation: "specified", request: null, response: "PipelineVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","version"] },
  "post__v1_platform_config_key_revoke": { method: "POST", path: "/v1/platform-config/{key}/revoke", owner: "fundacao", implementation: "specified", request: "PlatformConfigRevokeRequest", response: "PlatformConfigField", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["key"] },
  "post__v1_platform_config_key_rollback": { method: "POST", path: "/v1/platform-config/{key}/rollback", owner: "fundacao", implementation: "specified", request: "PlatformConfigRollbackRequest", response: "PlatformConfigField", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["key"] },
  "post__v1_playground_requests": { method: "POST", path: "/v1/playground/requests", owner: "tess", implementation: "specified", request: "PlaygroundRequest", response: "PlaygroundReply", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_policies": { method: "POST", path: "/v1/policies", owner: "dados", implementation: "specified", request: "DataPolicyRequest", response: "DataPolicy", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_policies_preview_sql": { method: "POST", path: "/v1/policies:preview-sql", owner: "dados", implementation: "specified", request: "DataPolicyRequest", response: "PolicySqlPreview", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_providers": { method: "POST", path: "/v1/providers", owner: "tess", implementation: "specified", request: "ProviderRequest", response: "Provider", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_providers_id_revisions": { method: "POST", path: "/v1/providers/{id}/revisions", owner: "tess", implementation: "specified", request: "ProviderRequest", response: "Provider", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_providers_id_test": { method: "POST", path: "/v1/providers/{id}/test", owner: "tess", implementation: "specified", request: "ProviderTestRequest", response: "ProviderTestResult", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "post__v1_queries": { method: "POST", path: "/v1/queries", owner: "transformacao", implementation: "specified", request: "QueryRequest", response: "Run", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_queries_id_comment_threads": { method: "POST", path: "/v1/queries/{id}/comment-threads", owner: "transformacao", implementation: "specified", request: "CommentThreadRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post__v1_queries_id_comment_threads_threadId_comments": { method: "POST", path: "/v1/queries/{id}/comment-threads/{threadId}/comments", owner: "transformacao", implementation: "specified", request: "CommentRequest", response: "CommentThread", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id","threadId"] },
  "post__v1_queries_id_comment_threads_threadId_reopen": { method: "POST", path: "/v1/queries/{id}/comment-threads/{threadId}:reopen", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_queries_id_comment_threads_threadId_resolve": { method: "POST", path: "/v1/queries/{id}/comment-threads/{threadId}:resolve", owner: "transformacao", implementation: "specified", request: null, response: "CommentThread", successStatus: 200, headers: [], query: [], pathParams: ["id","threadId"] },
  "post__v1_queries_id_presence": { method: "POST", path: "/v1/queries/{id}/presence", owner: "transformacao", implementation: "specified", request: "PresenceRequest", response: "PresenceList", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "post__v1_queries_id_versions": { method: "POST", path: "/v1/queries/{id}/versions", owner: "transformacao", implementation: "specified", request: "SavedQueryRequest", response: "SavedQuery", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_queries_id_versions_version_restore": { method: "POST", path: "/v1/queries/{id}/versions/{version}/restore", owner: "transformacao", implementation: "specified", request: null, response: "SavedQuery", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","version"] },
  "post__v1_queries_save": { method: "POST", path: "/v1/queries:save", owner: "transformacao", implementation: "specified", request: "SavedQueryRequest", response: "SavedQuery", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_query_snippets": { method: "POST", path: "/v1/query-snippets", owner: "transformacao", implementation: "implemented", request: "QuerySnippetRequest", response: "QuerySnippet", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_query_snippets_id_restore": { method: "POST", path: "/v1/query-snippets/{id}/restore", owner: "transformacao", implementation: "implemented", request: null, response: "QuerySnippet", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_recents": { method: "POST", path: "/v1/recents", owner: "fundacao", implementation: "specified", request: "ActivityRequest", response: "ActivityItem", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_registered_models": { method: "POST", path: "/v1/registered-models", owner: "tess", implementation: "implemented", request: "RegisteredModelRequest", response: "RegisteredModel", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_registered_models_id_commands": { method: "POST", path: "/v1/registered-models/{id}/commands", owner: "tess", implementation: "implemented", request: "RegisteredModelCommand", response: "RegisteredModel", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_registered_models_id_versions": { method: "POST", path: "/v1/registered-models/{id}/versions", owner: "tess", implementation: "implemented", request: "RegisteredModelVersionRequest", response: "RegisteredModelVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_routing_decisions": { method: "POST", path: "/v1/routing-decisions", owner: "tess", implementation: "specified", request: "RoutingRequest", response: "RoutingDecision", successStatus: 200, headers: [], query: [], pathParams: [] },
  "post__v1_routing_policies": { method: "POST", path: "/v1/routing-policies", owner: "tess", implementation: "specified", request: "RoutingPolicyRequest", response: "RoutingPolicy", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_routing_policies_id_versions": { method: "POST", path: "/v1/routing-policies/{id}/versions", owner: "tess", implementation: "specified", request: "RoutingPolicyRequest", response: "RoutingPolicy", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_runs": { method: "POST", path: "/v1/runs", owner: "fundacao", implementation: "specified", request: "ExecutionRequest", response: "Run", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_runs_id_cancel": { method: "POST", path: "/v1/runs/{id}/cancel", owner: "fundacao", implementation: "specified", request: "CancelRequest", response: "RunListingItem", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: ["kind"], pathParams: ["id"] },
  "post__v1_secret_scopes": { method: "POST", path: "/v1/secret-scopes", owner: "dados", implementation: "implemented", request: "SecretScopeCreateRequest", response: "SecretScope", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_semantic_indexes": { method: "POST", path: "/v1/semantic-indexes", owner: "tess", implementation: "specified", request: "SemanticIndexRequest", response: "SemanticIndex", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_semantic_indexes_id_rebuild": { method: "POST", path: "/v1/semantic-indexes/{id}/rebuild", owner: "tess", implementation: "specified", request: null, response: "SemanticIndex", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_semantic_searches": { method: "POST", path: "/v1/semantic-searches", owner: "tess", implementation: "specified", request: "SemanticSearchRequest", response: "SemanticSearch", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_semantic_searches_id_cancel": { method: "POST", path: "/v1/semantic-searches/{id}/cancel", owner: "tess", implementation: "specified", request: null, response: "SemanticSearch", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_service_principals": { method: "POST", path: "/v1/service-principals", owner: "fundacao", implementation: "specified", request: "ServicePrincipalCreate", response: "ServicePrincipal", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_service_principals_id_tokens": { method: "POST", path: "/v1/service-principals/{id}/tokens", owner: "aplicacoes", implementation: "specified", request: "AccessTokenCreate", response: "AccessTokenCreated", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_shared_properties": { method: "POST", path: "/v1/shared-properties", owner: "ontologia", implementation: "specified", request: "SharedPropertyRequest", response: "SharedProperty", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_shared_properties_id_versions": { method: "POST", path: "/v1/shared-properties/{id}/versions", owner: "ontologia", implementation: "specified", request: "SharedPropertyRequest", response: "SharedProperty", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_skills": { method: "POST", path: "/v1/skills", owner: "dados", implementation: "specified", request: "SkillRequest", response: "Skill", successStatus: 201, headers: ["Idempotency-Key","Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_sql_commands": { method: "POST", path: "/v1/sql-commands", owner: "dados", implementation: "specified", request: "SqlCommandRequest", response: "SqlCommandResult", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_storage_credentials": { method: "POST", path: "/v1/storage-credentials", owner: "dados", implementation: "specified", request: "StorageCredentialRequest", response: "StorageCredential", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_synced_tables": { method: "POST", path: "/v1/synced-tables", owner: "dados", implementation: "implemented", request: "SyncedTableCreateRequest", response: "SyncedTable", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_synced_tables_id_sync": { method: "POST", path: "/v1/synced-tables/{id}/sync", owner: "dados", implementation: "implemented", request: null, response: "SyncedTable", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_tag_automations": { method: "POST", path: "/v1/tag-automations", owner: "dados", implementation: "specified", request: "TagAutomationRequest", response: "TagAutomation", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_tag_automations_describe": { method: "POST", path: "/v1/tag-automations:describe", owner: "dados", implementation: "specified", request: "TagAutomationDescribeRequest", response: "TagAutomationDraft", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_tag_automations_dry_run": { method: "POST", path: "/v1/tag-automations:dry-run", owner: "dados", implementation: "specified", request: "TagAutomationRequest", response: "TagAutomationDryRun", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_tag_automations_id_run": { method: "POST", path: "/v1/tag-automations/{id}/run", owner: "dados", implementation: "specified", request: null, response: "TagAutomationRun", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_tess_documents": { method: "POST", path: "/v1/tess-documents", owner: "tess", implementation: "implemented", request: "TessDocumentRequest", response: "TessDocument", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_tess_documents_id_versions": { method: "POST", path: "/v1/tess-documents/{id}/versions", owner: "tess", implementation: "implemented", request: "TessDocumentRequest", response: "TessDocument", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_tracking_experiments": { method: "POST", path: "/v1/tracking/experiments", owner: "tess", implementation: "implemented", request: "TrackingExperimentRequest", response: "TrackingExperiment", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_tracking_experiments_id_commands": { method: "POST", path: "/v1/tracking/experiments/{id}/commands", owner: "tess", implementation: "implemented", request: "TrackingExperimentCommand", response: "TrackingExperiment", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_tracking_experiments_id_runs": { method: "POST", path: "/v1/tracking/experiments/{id}/runs", owner: "tess", implementation: "implemented", request: "TrackingRunRequest", response: "TrackingRun", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_tracking_forecasts": { method: "POST", path: "/v1/tracking/forecasts", owner: "tess", implementation: "implemented", request: "ForecastRequest", response: "ForecastRun", successStatus: 202, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_tracking_runs_id_artifacts_artifactId_register": { method: "POST", path: "/v1/tracking/runs/{id}/artifacts/{artifactId}/register", owner: "tess", implementation: "implemented", request: "TrackingRegisterRequest", response: "RegisteredModelVersion", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id","artifactId"] },
  "post__v1_tracking_runs_id_commands": { method: "POST", path: "/v1/tracking/runs/{id}/commands", owner: "tess", implementation: "implemented", request: "TrackingRunCommand", response: "TrackingRun", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_tracking_runs_id_log": { method: "POST", path: "/v1/tracking/runs/{id}/log", owner: "tess", implementation: "implemented", request: "TrackingBatch", response: "TrackingRun", successStatus: 200, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_trash_id_restore": { method: "POST", path: "/v1/trash/{id}/restore", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceEntry", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_value_types": { method: "POST", path: "/v1/value-types", owner: "ontologia", implementation: "specified", request: "ValueTypeRequest", response: "ValueType", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_value_types_id_versions": { method: "POST", path: "/v1/value-types/{id}/versions", owner: "ontologia", implementation: "specified", request: "ValueTypeRequest", response: "ValueType", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_visual_preparations": { method: "POST", path: "/v1/visual-preparations", owner: "transformacao", implementation: "implemented", request: "VisualPrepRequest", response: "VisualPrepRecipe", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_visual_preparations_id_preview": { method: "POST", path: "/v1/visual-preparations/{id}/preview", owner: "transformacao", implementation: "implemented", request: "VisualPrepPreviewRequest", response: "Run", successStatus: 202, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_visual_preparations_id_runs": { method: "POST", path: "/v1/visual-preparations/{id}/runs", owner: "transformacao", implementation: "implemented", request: "VisualPrepCommand", response: "Run", successStatus: 202, headers: ["Idempotency-Key","If-Match","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_visual_preparations_id_runs_runId_lifecycle": { method: "POST", path: "/v1/visual-preparations/{id}/runs/{runId}/lifecycle", owner: "transformacao", implementation: "implemented", request: "VisualPrepHistoryCommand", response: "VisualPrepHistoryItem", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","runId"] },
  "post__v1_visual_preparations_import": { method: "POST", path: "/v1/visual-preparations:import", owner: "transformacao", implementation: "implemented", request: "VisualPrepImportRequest", response: "VisualPrepRecipe", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_volumes_id_directories": { method: "POST", path: "/v1/volumes/{id}/directories", owner: "dados", implementation: "specified", request: "DirectoryRequest", response: "VolumeEntry", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_volumes_id_external_operations": { method: "POST", path: "/v1/volumes/{id}/external-operations", owner: "dados", implementation: "specified", request: "ExternalVolumeOperationRequest", response: "ExternalVolumeOperation", successStatus: 202, headers: ["Idempotency-Key","Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_volumes_id_uploads": { method: "POST", path: "/v1/volumes/{id}/uploads", owner: "dados", implementation: "specified", request: "UploadRequest", response: "VolumeUpload", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_volumes_id_uploads_uploadId_complete": { method: "POST", path: "/v1/volumes/{id}/uploads/{uploadId}/complete", owner: "dados", implementation: "specified", request: "UploadCompleteRequest", response: "VolumeEntry", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","uploadId"] },
  "post__v1_webhook_deliveries_id_replay": { method: "POST", path: "/v1/webhook-deliveries/{id}/replay", owner: "aplicacoes", implementation: "specified", request: "ReplayRequest", response: "WebhookDelivery", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post__v1_workspace_groups": { method: "POST", path: "/v1/workspace-groups", owner: "fundacao", implementation: "specified", request: "WorkspaceGroupCreate", response: "WorkspaceGroup", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_workspace_invitations": { method: "POST", path: "/v1/workspace-invitations", owner: "fundacao", implementation: "specified", request: "WorkspaceInvitationCreate", response: "WorkspaceInvitation", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_workspace_settings_purge": { method: "POST", path: "/v1/workspace-settings/purge", owner: "fundacao", implementation: "specified", request: "WorkspacePurgeRequest", response: "WorkspacePurgeResult", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__v1_workspace_support_access": { method: "POST", path: "/v1/workspace-support-access", owner: "fundacao", implementation: "specified", request: "WorkspaceSupportAccessEnable", response: "WorkspaceSupportAccessGrant", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post__zerobus_v1_tables_table_insert": { method: "POST", path: "/zerobus/v1/tables/{table}/insert", owner: "dados", implementation: "specified", request: "ZerobusInsert", response: "ZerobusAccepted", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["table"] },
  "post_v1_agent_invocations_id_cancel": { method: "POST", path: "/v1/agent-invocations/{id}/cancel", owner: "tess", implementation: "implemented", request: "TessInvocationCancelRequest", response: "TessInvocationReceipt", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_agent_invocations_id_finish_now": { method: "POST", path: "/v1/agent-invocations/{id}/finish-now", owner: "tess", implementation: "implemented", request: "TessInvocationFinishNowRequest", response: "TessInvocationReceipt", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_conversations_id_cancel": { method: "POST", path: "/v1/conversations/{id}/cancel", owner: "tess", implementation: "implemented", request: "ConversationCancelRequest", response: "ConversationCancelReceipt", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_conversations_id_forget": { method: "POST", path: "/v1/conversations/{id}/forget", owner: "tess", implementation: "implemented", request: "DeletionCommand", response: "ConversationForgetReceipt", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_conversations_id_fork": { method: "POST", path: "/v1/conversations/{id}/fork", owner: "tess", implementation: "implemented", request: "ConversationForkRequest", response: "Conversation", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_conversations_id_steps_stepid_approve": { method: "POST", path: "/v1/conversations/{id}/steps/{stepId}/approve", owner: "tess", implementation: "implemented", request: "ConversationStepRequest", response: "Conversation", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","stepId"] },
  "post_v1_conversations_id_steps_stepid_reject": { method: "POST", path: "/v1/conversations/{id}/steps/{stepId}/reject", owner: "tess", implementation: "implemented", request: "ConversationStepRequest", response: "Conversation", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","stepId"] },
  "post_v1_evaluation_runs_id_cancel": { method: "POST", path: "/v1/evaluation-runs/{id}/cancel", owner: "tess", implementation: null, request: "UserEvaluationCommand", response: "UserEvaluationRun", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_evaluation_runs_id_cases_caseId_execute": { method: "POST", path: "/v1/evaluation-runs/{id}/cases/{caseId}/execute", owner: "tess", implementation: null, request: "UserEvaluationCommand", response: "UserEvaluationRun", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","caseId"] },
  "post_v1_evaluation_suites": { method: "POST", path: "/v1/evaluation-suites", owner: "tess", implementation: null, request: "UserEvaluationSuiteDefinition", response: "UserEvaluationSuite", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_evaluation_suites_id_runs": { method: "POST", path: "/v1/evaluation-suites/{id}/runs", owner: "tess", implementation: null, request: "UserEvaluationRunRequest", response: "UserEvaluationRun", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_logic_functions": { method: "POST", path: "/v1/logic-functions", owner: "tess", implementation: null, request: "LogicFunctionDefinition", response: "LogicFunction", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_logic_functions_id_runs": { method: "POST", path: "/v1/logic-functions/{id}/runs", owner: "tess", implementation: null, request: "LogicRunRequest", response: "LogicRun", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_logic_functions_id_versions": { method: "POST", path: "/v1/logic-functions/{id}/versions", owner: "tess", implementation: null, request: "LogicPublishRequest", response: "LogicVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_logic_runs_id_proposals": { method: "POST", path: "/v1/logic-runs/{id}/proposals", owner: "tess", implementation: null, request: "LogicProposalRequest", response: "LogicProposalResult", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_studio_agents": { method: "POST", path: "/v1/studio-agents", owner: "tess", implementation: null, request: "StudioAgentDefinition", response: "StudioAgent", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_studio_agents_id_publish": { method: "POST", path: "/v1/studio-agents/{id}/publish", owner: "tess", implementation: null, request: null, response: "StudioAgentVersion", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_studio_agents_id_sessions": { method: "POST", path: "/v1/studio-agents/{id}/sessions", owner: "tess", implementation: null, request: "StudioSessionRequest", response: "StudioSession", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_studio_agents_id_sessions_sessionid_messages": { method: "POST", path: "/v1/studio-agents/{id}/sessions/{sessionId}/messages", owner: "tess", implementation: null, request: "StudioMessageRequest", response: "StudioTurn", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","sessionId"] },
  "post_v1_tess_agents": { method: "POST", path: "/v1/tess-agents", owner: "tess", implementation: null, request: "TessAgentDefinition", response: "TessAgent", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_agents_id_benchmark_runs": { method: "POST", path: "/v1/tess-agents/{id}/benchmark-runs", owner: "tess", implementation: null, request: "TessAgentBenchmarkRunRequest", response: "TessAgentBenchmarkEvaluation", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post_v1_tess_agents_id_benchmarks": { method: "POST", path: "/v1/tess-agents/{id}/benchmarks", owner: "tess", implementation: null, request: "TessAgentBenchmarkRequest", response: "TessAgentBenchmarkCase", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post_v1_tess_agents_id_conversations": { method: "POST", path: "/v1/tess-agents/{id}/conversations", owner: "tess", implementation: null, request: "TessAgentConversationRequest", response: "TessAgentConversation", successStatus: 201, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "post_v1_tess_agents_id_conversations_conversationId_messages": { method: "POST", path: "/v1/tess-agents/{id}/conversations/{conversationId}/messages", owner: "tess", implementation: null, request: "TessAgentMessageRequest", response: "TessAgentMessage", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","conversationId"] },
  "post_v1_tess_agents_id_conversations_conversationid_forget": { method: "POST", path: "/v1/tess-agents/{id}/conversations/{conversationId}/forget", owner: "tess", implementation: null, request: null, response: "TessAgentConversationForgetReceipt", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","conversationId"] },
  "post_v1_tess_automation_describe": { method: "POST", path: "/v1/tess/automation/describe", owner: "tess", implementation: "implemented", request: "TessAutomationDescribeRequest", response: "TessAssistantResponse", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_catalog_ask": { method: "POST", path: "/v1/tess/catalog/ask", owner: "tess", implementation: "implemented", request: "TessCatalogAskRequest", response: "TessAssistantResponse", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_catalog_describe": { method: "POST", path: "/v1/tess/catalog/describe", owner: "tess", implementation: "implemented", request: "TessCatalogDescribeRequest", response: "TessAssistantResponse", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_dashboard_widget": { method: "POST", path: "/v1/tess/dashboard/widget", owner: "tess", implementation: "implemented", request: "TessDashboardWidgetRequest", response: "TessAssistantResponse", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_mcp_calls_id_approve": { method: "POST", path: "/v1/tess/mcp-calls/{id}/approve", owner: "tess", implementation: "implemented", request: "TessMcpCallDecisionRequest", response: "TessMcpCall", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post_v1_tess_mcp_calls_id_cancel": { method: "POST", path: "/v1/tess/mcp-calls/{id}/cancel", owner: "tess", implementation: "implemented", request: "TessMcpCallDecisionRequest", response: "TessMcpCall", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post_v1_tess_mcp_calls_id_reconcile": { method: "POST", path: "/v1/tess/mcp-calls/{id}/reconcile", owner: "tess", implementation: "implemented", request: "TessMcpReconcileRequest", response: "TessMcpCall", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post_v1_tess_mcp_calls_id_reject": { method: "POST", path: "/v1/tess/mcp-calls/{id}/reject", owner: "tess", implementation: "implemented", request: "TessMcpCallDecisionRequest", response: "TessMcpCall", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post_v1_tess_mcp_servers": { method: "POST", path: "/v1/tess/mcp-servers", owner: "tess", implementation: "implemented", request: "TessMcpServerRequest", response: "TessMcpServer", successStatus: 201, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_mcp_servers_id_sync": { method: "POST", path: "/v1/tess/mcp-servers/{id}/sync", owner: "tess", implementation: "implemented", request: "TessMcpCallDecisionRequest", response: "TessMcpServerDetail", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["id"] },
  "post_v1_tess_notebook_generate": { method: "POST", path: "/v1/tess/notebook/generate", owner: "tess", implementation: "implemented", request: "TessNotebookGenerateRequest", response: "TessAssistantResponse", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_sql_explain": { method: "POST", path: "/v1/tess/sql/explain", owner: "tess", implementation: "implemented", request: "TessSqlExplainRequest", response: "TessAssistantResponse", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_sql_fix": { method: "POST", path: "/v1/tess/sql/fix", owner: "tess", implementation: "implemented", request: "TessSqlFixRequest", response: "TessAssistantResponse", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "post_v1_tess_sql_generate": { method: "POST", path: "/v1/tess/sql/generate", owner: "tess", implementation: "implemented", request: "TessSqlGenerateRequest", response: "TessAssistantResponse", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: [] },
  "put__v1_access_request_destinations_kind_id_": { method: "PUT", path: "/v1/access-request-destinations/{kind}/{id}", owner: "fundacao", implementation: "specified", request: "AccessRequestDestinationsRequest", response: "AccessRequestDestinations", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["kind","id"] },
  "put__v1_account_features": { method: "PUT", path: "/v1/account/features", owner: "fundacao", implementation: "specified", request: "AccountFeatureRequest", response: "AccountFeatures", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: [] },
  "put__v1_account_roles_role_members_subjectId_": { method: "PUT", path: "/v1/account/roles/{role}/members/{subjectId}", owner: "fundacao", implementation: "specified", request: null, response: "AccountRoleAssignment", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["role","subjectId"] },
  "put__v1_account_workspaces_id_admins_subjectId_": { method: "PUT", path: "/v1/account/workspaces/{id}/admins/{subjectId}", owner: "fundacao", implementation: "specified", request: null, response: "AccountWorkspaceAdmin", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["id","subjectId"] },
  "put__v1_action_definitions_id_location": { method: "PUT", path: "/v1/action-definitions/{id}/location", owner: "acoes", implementation: "specified", request: "ActionLocationRequest", response: "ActionLocation", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "put__v1_analyses_id_draft": { method: "PUT", path: "/v1/analyses/{id}/draft", owner: "aplicacoes", implementation: "specified", request: "AnalysisDraftRequest", response: "ApplicationVersion", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_budgets_id_": { method: "PUT", path: "/v1/budgets/{id}", owner: "operacao", implementation: "specified", request: "UsageBudgetRequest", response: "UsageBudget", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_catalogs_catalog_": { method: "PUT", path: "/v1/catalogs/{catalog}", owner: "dados", implementation: "specified", request: "NamespaceMetadataRequest", response: "Catalog", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["catalog"] },
  "put__v1_catalogs_catalog_data_classification": { method: "PUT", path: "/v1/catalogs/{catalog}/data-classification", owner: "dados", implementation: "specified", request: "DataClassificationConfigRequest", response: "DataClassificationConfig", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["catalog"] },
  "put__v1_catalogs_catalog_schemas_schema_": { method: "PUT", path: "/v1/catalogs/{catalog}/schemas/{schema}", owner: "dados", implementation: "specified", request: "NamespaceMetadataRequest", response: "CatalogSchema", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["catalog","schema"] },
  "put__v1_catalogs_catalog_workspaces": { method: "PUT", path: "/v1/catalogs/{catalog}/workspaces", owner: "dados", implementation: "specified", request: "CatalogWorkspacesRequest", response: "CatalogWorkspaces", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["catalog"] },
  "put__v1_certification_kind_id_": { method: "PUT", path: "/v1/certification/{kind}/{id}", owner: "fundacao", implementation: "specified", request: "CertificationRequest", response: "ObjectCertification", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["kind","id"] },
  "put__v1_clean_rooms_roomId_assets_assetId_": { method: "PUT", path: "/v1/clean-rooms/{roomId}/assets/{assetId}", owner: "dados", implementation: "implemented", request: null, response: "CleanRoomAsset", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["roomId","assetId"] },
  "put__v1_clean_rooms_roomId_auto_approval": { method: "PUT", path: "/v1/clean-rooms/{roomId}/auto-approval", owner: "dados", implementation: "implemented", request: "CleanRoomAutoApprovalRequest", response: "CleanRoomAutoApproval", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["roomId"] },
  "put__v1_clean_rooms_roomId_owner": { method: "PUT", path: "/v1/clean-rooms/{roomId}/owner", owner: "dados", implementation: "implemented", request: "CleanRoomOwnerRequest", response: "CleanRoom", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["roomId"] },
  "put__v1_compute_pools_id_owner": { method: "PUT", path: "/v1/compute-pools/{id}/owner", owner: "fundacao", implementation: "specified", request: "ComputePoolOwnerRequest", response: "ComputePool", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_custom_connections_id_oauth_app": { method: "PUT", path: "/v1/custom-connections/{id}/oauth/app", owner: "dados", implementation: "specified", request: "ManagedOAuthAppRequest", response: "ManagedOAuthStatus", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "put__v1_dashboards_id_schedules": { method: "PUT", path: "/v1/dashboards/{id}/schedules", owner: "aplicacoes", implementation: "specified", request: "DashboardScheduleRequest", response: "DashboardSchedule", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_dashboards_id_tags": { method: "PUT", path: "/v1/dashboards/{id}/tags", owner: "aplicacoes", implementation: "specified", request: "AssetTagsRequest", response: "AssetTags", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_data_classification_auto_tagging_classKey_": { method: "PUT", path: "/v1/data-classification/auto-tagging/{classKey}", owner: "dados", implementation: "specified", request: "DataClassificationAutoTaggingRequest", response: "DataClassificationAutoTagging", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["classKey"] },
  "put__v1_data_classification_classifiers_id_": { method: "PUT", path: "/v1/data-classification/classifiers/{id}", owner: "dados", implementation: "specified", request: "DataClassifierRequest", response: "DataClassifier", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_data_classification_detections_id_review": { method: "PUT", path: "/v1/data-classification/detections/{id}/review", owner: "dados", implementation: "specified", request: "DataClassificationReviewRequest", response: "DataClassificationDetection", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_data_classification_settings": { method: "PUT", path: "/v1/data-classification/settings", owner: "dados", implementation: "specified", request: "DataClassificationSettingsRequest", response: "DataClassificationSettings", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: [] },
  "put__v1_data_quality_catalogs_catalog_schemas": { method: "PUT", path: "/v1/data-quality/catalogs/{catalog}/schemas", owner: "dados", implementation: "specified", request: "QualityBatchRequest", response: "QualityBatchResult", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["catalog"] },
  "put__v1_data_quality_schemas_fullName_": { method: "PUT", path: "/v1/data-quality/schemas/{fullName}", owner: "dados", implementation: "specified", request: "QualitySchemaMonitorRequest", response: "QualitySchemaMonitor", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["fullName"] },
  "put__v1_data_quality_tables_fullName_monitor": { method: "PUT", path: "/v1/data-quality/tables/{fullName}/monitor", owner: "dados", implementation: "specified", request: "QualityProfileMonitorRequest", response: "QualityProfileMonitor", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["fullName"] },
  "put__v1_database_connections_id_password": { method: "PUT", path: "/v1/database-connections/{id}/password", owner: "dados", implementation: "specified", request: "DatabaseConnectionPasswordRequest", response: "DatabaseConnection", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_discover_domains_id_": { method: "PUT", path: "/v1/discover/domains/{id}", owner: "dados", implementation: "specified", request: "DiscoverDomainRequest", response: "DiscoverDomainItem", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_discover_pages_id_": { method: "PUT", path: "/v1/discover/pages/{id}", owner: "dados", implementation: "specified", request: "DiscoverKnowledgePageRequest", response: "DiscoverKnowledgePage", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_discover_settings": { method: "PUT", path: "/v1/discover/settings", owner: "dados", implementation: "specified", request: "DiscoverSettingsRequest", response: "DiscoverSettings", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: [] },
  "put__v1_favorites_kind_id_": { method: "PUT", path: "/v1/favorites/{kind}/{id}", owner: "fundacao", implementation: "specified", request: null, response: "ActivityItem", successStatus: 200, headers: [], query: [], pathParams: ["kind","id"] },
  "put__v1_files_id_": { method: "PUT", path: "/v1/files/{id}", owner: "fundacao", implementation: "specified", request: "FileSaveRequest", response: "WorkspaceFile", successStatus: 200, headers: ["If-Match"], query: [], pathParams: ["id"] },
  "put__v1_functions_catalog_schema_function_": { method: "PUT", path: "/v1/functions/{catalog}/{schema}/{function}", owner: "dados", implementation: "specified", request: "FunctionRequest", response: "Function", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["catalog","schema","function"] },
  "put__v1_governed_tags_id_": { method: "PUT", path: "/v1/governed-tags/{id}", owner: "dados", implementation: "specified", request: "GovernedTagRequest", response: "GovernedTag", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_group_nesting_parent_child_": { method: "PUT", path: "/v1/group-nesting/{parent}/{child}", owner: "dados", implementation: "specified", request: null, response: "GroupNesting", successStatus: 200, headers: ["Idempotency-Key"], query: [], pathParams: ["parent","child"] },
  "put__v1_hosted_apps_name_resources": { method: "PUT", path: "/v1/hosted-apps/{name}/resources", owner: "aplicacoes", implementation: "implemented", request: "HostedAppResourcesRequest", response: "HostedAppResourcePage", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["name"] },
  "put__v1_hosted_apps_name_user_authorization": { method: "PUT", path: "/v1/hosted-apps/{name}/user-authorization", owner: "aplicacoes", implementation: "implemented", request: "HostedAppUserAuthorizationRequest", response: "HostedAppUserAuthorization", successStatus: 200, headers: ["If-Match"], query: [], pathParams: ["name"] },
  "put__v1_hosted_apps_name_user_authorization_consent": { method: "PUT", path: "/v1/hosted-apps/{name}/user-authorization/consent", owner: "aplicacoes", implementation: "implemented", request: "HostedAppUserConsentRequest", response: "HostedAppUserAuthorization", successStatus: 200, headers: [], query: [], pathParams: ["name"] },
  "put__v1_ideas_id_vote": { method: "PUT", path: "/v1/ideas/{id}/vote", owner: "fundacao", implementation: "specified", request: "IdeaVoteCommand", response: "Idea", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "put__v1_ingestion_uploads_id_chunks_offset_": { method: "PUT", path: "/v1/ingestion-uploads/{id}/chunks/{offset}", owner: "dados", implementation: "specified", request: "Uint8Array", response: "IngestionUpload", successStatus: 200, headers: [], query: [], pathParams: ["id","offset"] },
  "put__v1_jobs_id_": { method: "PUT", path: "/v1/jobs/{id}", owner: "transformacao", implementation: "specified", request: "JobCreateRequest", response: "Job", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_map_drawings_id_": { method: "PUT", path: "/v1/map-drawings/{id}", owner: "aplicacoes", implementation: "specified", request: "MapDrawingRequest", response: "MapDrawing", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_marketplace_listings_id_": { method: "PUT", path: "/v1/marketplace/listings/{id}", owner: "dados", implementation: "implemented", request: "MarketplaceListingRequest", response: "MarketplaceListing", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_marketplace_providers_id_": { method: "PUT", path: "/v1/marketplace/providers/{id}", owner: "dados", implementation: "implemented", request: "MarketplaceProviderRequest", response: "MarketplaceProvider", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_markings_id_members": { method: "PUT", path: "/v1/markings/{id}/members", owner: "dados", implementation: "specified", request: "MarkingMemberRequest", response: "MarkingOk", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "put__v1_markings_resources_dataset_id_markingId_": { method: "PUT", path: "/v1/markings/resources/dataset/{id}/{markingId}", owner: "dados", implementation: "specified", request: null, response: "MarkingApplied", successStatus: 200, headers: [], query: [], pathParams: ["id","markingId"] },
  "put__v1_metric_views_id_": { method: "PUT", path: "/v1/metric-views/{id}", owner: "transformacao", implementation: "specified", request: "MetricViewRequest", response: "MetricView", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_migration_projects_id_": { method: "PUT", path: "/v1/migration-projects/{id}", owner: "dados", implementation: "implemented", request: "SqlMigrationProjectRequest", response: "SqlMigrationProject", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_notebooks_id_": { method: "PUT", path: "/v1/notebooks/{id}", owner: "transformacao", implementation: "specified", request: "NotebookSaveRequest", response: "NotebookDocument", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_notification_destinations_id_": { method: "PUT", path: "/v1/notification-destinations/{id}", owner: "acoes", implementation: "specified", request: "NotificationDestinationUpdate", response: "NotificationDestination", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_object_exploration_folders_id_": { method: "PUT", path: "/v1/object-exploration-folders/{id}", owner: "ontologia", implementation: "implemented", request: "ObjectExplorationFolderRequest", response: "ObjectExplorationFolder", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_object_explorations_id_": { method: "PUT", path: "/v1/object-explorations/{id}", owner: "ontologia", implementation: "implemented", request: "ObjectExplorationRequest", response: "ObjectExploration", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_odata_connections_id_password": { method: "PUT", path: "/v1/odata-connections/{id}/password", owner: "dados", implementation: "specified", request: "ODataConnectionPasswordRequest", response: "ODataConnection", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_ontology_branches_id_resources_kind_resourceId_": { method: "PUT", path: "/v1/ontology-branches/{id}/resources/{kind}/{resourceId}", owner: "ontologia", implementation: "specified", request: "OntologyBranchDraft", response: "OntologyBranchResource", successStatus: 200, headers: [], query: [], pathParams: ["id","kind","resourceId"] },
  "put__v1_ontology_branches_id_settings": { method: "PUT", path: "/v1/ontology-branches/{id}/settings", owner: "ontologia", implementation: "specified", request: "OntologyBranchSettingsRequest", response: "OntologyBranch", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "put__v1_ontology_functions_id_draft": { method: "PUT", path: "/v1/ontology-functions/{id}/draft", owner: "ontologia", implementation: "specified", request: "OntologyFunctionDraft", response: "OntologyFunctionDraftState", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_open_sharing_providers_id_profile": { method: "PUT", path: "/v1/open-sharing/providers/{id}/profile", owner: "dados", implementation: "implemented", request: "OpenSharingProviderProfileRequest", response: "OpenSharingProvider", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_open_sharing_recipients_id_": { method: "PUT", path: "/v1/open-sharing/recipients/{id}", owner: "dados", implementation: "implemented", request: "OpenSharingRecipientRequest", response: "OpenSharingRecipient", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_open_sharing_recipients_id_oidc_policy": { method: "PUT", path: "/v1/open-sharing/recipients/{id}/oidc-policy", owner: "dados", implementation: "implemented", request: "OpenSharingOidcPolicyRequest", response: "OpenSharingOidcPolicy", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_open_sharing_shares_id_": { method: "PUT", path: "/v1/open-sharing/shares/{id}", owner: "dados", implementation: "implemented", request: "OpenSharingShareRequest", response: "OpenSharingShare", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_open_sharing_shares_id_delivery": { method: "PUT", path: "/v1/open-sharing/shares/{id}/delivery", owner: "dados", implementation: "implemented", request: "OpenSharingDeliveryRequest", response: "OpenSharingDelivery", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_permissions_kind_id_": { method: "PUT", path: "/v1/permissions/{kind}/{id}", owner: "fundacao", implementation: "specified", request: "PermissionsRequest", response: "ItemPermissions", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["kind","id"] },
  "put__v1_platform_config_key_": { method: "PUT", path: "/v1/platform-config/{key}", owner: "fundacao", implementation: "specified", request: "PlatformConfigSetRequest", response: "PlatformConfigField", successStatus: 200, headers: [], query: [], pathParams: ["key"] },
  "put__v1_policies_id_": { method: "PUT", path: "/v1/policies/{id}", owner: "dados", implementation: "specified", request: "DataPolicyRequest", response: "DataPolicy", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_preferences": { method: "PUT", path: "/v1/preferences", owner: "fundacao", implementation: "specified", request: "PreferencesRequest", response: "Preferences", successStatus: 200, headers: [], query: [], pathParams: [] },
  "put__v1_queries_id_tags": { method: "PUT", path: "/v1/queries/{id}/tags", owner: "transformacao", implementation: "specified", request: "AssetTagsRequest", response: "AssetTags", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_query_snippets_id_": { method: "PUT", path: "/v1/query-snippets/{id}", owner: "transformacao", implementation: "implemented", request: "QuerySnippetRequest", response: "QuerySnippet", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_secret_scopes_scopeId_keys_key_": { method: "PUT", path: "/v1/secret-scopes/{scopeId}/keys/{key}", owner: "dados", implementation: "implemented", request: "SecretScopeKeyRequest", response: "SecretScopeKeyResult", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["scopeId","key"] },
  "put__v1_skills_id_files": { method: "PUT", path: "/v1/skills/{id}/files", owner: "dados", implementation: "specified", request: "SkillFilesRequest", response: "Skill", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_tables_catalog_schema_table_": { method: "PUT", path: "/v1/tables/{catalog}/{schema}/{table}", owner: "dados", implementation: "specified", request: "TableMetadataRequest", response: "TableDetail", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["catalog","schema","table"] },
  "put__v1_tables_catalog_schema_table_columns_column_": { method: "PUT", path: "/v1/tables/{catalog}/{schema}/{table}/columns/{column}", owner: "dados", implementation: "specified", request: "TableColumnMetadataRequest", response: "TableColumnMetadata", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["catalog","schema","table","column"] },
  "put__v1_tag_automations_id_": { method: "PUT", path: "/v1/tag-automations/{id}", owner: "dados", implementation: "specified", request: "TagAutomationRequest", response: "TagAutomation", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_tags_kind_id_": { method: "PUT", path: "/v1/tags/{kind}/{id}", owner: "fundacao", implementation: "specified", request: "ObjectTagsRequest", response: "ObjectTags", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["kind","id"] },
  "put__v1_visual_preparations_id_": { method: "PUT", path: "/v1/visual-preparations/{id}", owner: "transformacao", implementation: "implemented", request: "VisualPrepRequest", response: "VisualPrepRecipe", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put__v1_volumes_id_uploads_uploadId_parts_partNumber_": { method: "PUT", path: "/v1/volumes/{id}/uploads/{uploadId}/parts/{partNumber}", owner: "dados", implementation: "specified", request: "Uint8Array", response: "VolumeUpload", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","uploadId","partNumber"] },
  "put__v1_workspace_groups_id_members_subjectId_": { method: "PUT", path: "/v1/workspace-groups/{id}/members/{subjectId}", owner: "fundacao", implementation: "specified", request: null, response: "WorkspaceGroup", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","subjectId"] },
  "put__v1_workspace_settings": { method: "PUT", path: "/v1/workspace-settings", owner: "fundacao", implementation: "specified", request: "WorkspaceSettingsRequest", response: "WorkspaceSettings", successStatus: 200, headers: [], query: [], pathParams: [] },
  "put_v1_conversations_id_messages_messageid_feedback": { method: "PUT", path: "/v1/conversations/{id}/messages/{messageId}/feedback", owner: "tess", implementation: "implemented", request: "MessageFeedbackRequest", response: "Conversation", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","messageId"] },
  "put_v1_evaluation_suites_id": { method: "PUT", path: "/v1/evaluation-suites/{id}", owner: "tess", implementation: null, request: "UserEvaluationSuiteDefinition", response: "UserEvaluationSuite", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put_v1_logic_functions_id": { method: "PUT", path: "/v1/logic-functions/{id}", owner: "tess", implementation: null, request: "LogicFunctionDefinition", response: "LogicFunction", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put_v1_studio_agents_id": { method: "PUT", path: "/v1/studio-agents/{id}", owner: "tess", implementation: null, request: "StudioAgentDefinition", response: "StudioAgent", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put_v1_tess_agents_id": { method: "PUT", path: "/v1/tess-agents/{id}", owner: "tess", implementation: null, request: "TessAgentDefinition", response: "TessAgent", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id"] },
  "put_v1_tess_agents_id_conversations_conversationId_messages_messageId_feedback": { method: "PUT", path: "/v1/tess-agents/{id}/conversations/{conversationId}/messages/{messageId}/feedback", owner: "tess", implementation: null, request: "TessAgentFeedbackRequest", response: "TessAgentMessage", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: ["id","conversationId","messageId"] },
  "put_v1_tess_capabilities": { method: "PUT", path: "/v1/tess/capabilities", owner: "tess", implementation: "implemented", request: "TessCapabilityActivationRequest", response: "TessCapabilityActivation", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: [] },
  "put_v1_tess_connector_settings_provider_app": { method: "PUT", path: "/v1/tess/connector-settings/{provider}/app", owner: "tess", implementation: "implemented", request: "TessConnectorAppRequest", response: "TessConnectorSetting", successStatus: 200, headers: [], query: [], pathParams: ["provider"] },
  "put_v1_tess_connector_settings_provider_enabled": { method: "PUT", path: "/v1/tess/connector-settings/{provider}/enabled", owner: "tess", implementation: "implemented", request: "TessConnectorEnabledRequest", response: "TessConnectorSetting", successStatus: 200, headers: [], query: [], pathParams: ["provider"] },
  "put_v1_tess_hosted_data_policy": { method: "PUT", path: "/v1/tess/hosted-data-policy", owner: "tess", implementation: "implemented", request: "HostedDataPolicyRequest", response: "HostedDataPolicy", successStatus: 200, headers: ["Idempotency-Key","If-Match"], query: [], pathParams: [] },
  "put_v1_tess_mcp_servers_id_connection": { method: "PUT", path: "/v1/tess/mcp-servers/{id}/connection", owner: "tess", implementation: "implemented", request: "TessMcpCredentialRequest", response: "TessMcpConnection", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "put_v1_tess_mcp_servers_id_credential": { method: "PUT", path: "/v1/tess/mcp-servers/{id}/credential", owner: "tess", implementation: "implemented", request: "TessMcpCredentialRequest", response: "TessMcpServerDetail", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "put_v1_tess_mcp_servers_id_state": { method: "PUT", path: "/v1/tess/mcp-servers/{id}/state", owner: "tess", implementation: "implemented", request: "TessMcpServerStateRequest", response: "TessMcpServerDetail", successStatus: 200, headers: [], query: [], pathParams: ["id"] },
  "put_v1_tess_mcp_servers_id_tools_tool_enabled": { method: "PUT", path: "/v1/tess/mcp-servers/{id}/tools/{tool}/enabled", owner: "tess", implementation: "implemented", request: "TessMcpToolEnabledRequest", response: "TessMcpTool", successStatus: 200, headers: [], query: [], pathParams: ["id","tool"] },
  "put_v1_tess_mcp_servers_id_tools_tool_review": { method: "PUT", path: "/v1/tess/mcp-servers/{id}/tools/{tool}/review", owner: "tess", implementation: "implemented", request: "TessMcpToolReviewRequest", response: "TessMcpTool", successStatus: 200, headers: [], query: [], pathParams: ["id","tool"] },
} as const satisfies Record<string, OperationInfo>;

export type OperationId = keyof typeof operations;

/** Tipos de corpo e de resposta de cada operação. */
export interface OperationTypes {
  "delete__v1_access_tokens_id_": { request: undefined; response: undefined };
  "delete__v1_account_roles_role_members_subjectId_": { request: undefined; response: undefined };
  "delete__v1_account_workspaces_id_": { request: undefined; response: undefined };
  "delete__v1_ai_gateway_models_id_": { request: undefined; response: undefined };
  "delete__v1_ai_search_endpoints_id_": { request: undefined; response: undefined };
  "delete__v1_alerts_id_comment_threads_threadId_comments_commentId_": { request: undefined; response: CommentThread };
  "delete__v1_apps_id_": { request: undefined; response: undefined };
  "delete__v1_budgets_id_": { request: undefined; response: undefined };
  "delete__v1_catalog_secrets_id_": { request: undefined; response: undefined };
  "delete__v1_catalogs_catalog_": { request: undefined; response: undefined };
  "delete__v1_catalogs_catalog_schemas_schema_": { request: undefined; response: undefined };
  "delete__v1_checkpoints_rules_id_": { request: undefined; response: undefined };
  "delete__v1_clean_rooms_roomId_": { request: undefined; response: undefined };
  "delete__v1_clean_rooms_roomId_assets_assetId_": { request: undefined; response: undefined };
  "delete__v1_clean_rooms_roomId_auto_approval": { request: undefined; response: undefined };
  "delete__v1_clean_rooms_roomId_notebooks_notebookId_": { request: undefined; response: undefined };
  "delete__v1_compute_pools_id_": { request: undefined; response: undefined };
  "delete__v1_custom_connections_id_oauth": { request: undefined; response: undefined };
  "delete__v1_dashboards_id_": { request: undefined; response: undefined };
  "delete__v1_dashboards_id_schedules": { request: undefined; response: undefined };
  "delete__v1_data_classification_classifiers_id_": { request: undefined; response: undefined };
  "delete__v1_data_quality_schemas_fullName_": { request: undefined; response: undefined };
  "delete__v1_data_quality_tables_fullName_monitor": { request: undefined; response: undefined };
  "delete__v1_declarative_pipelines_id_": { request: undefined; response: undefined };
  "delete__v1_external_locations_name_": { request: undefined; response: undefined };
  "delete__v1_external_metadata_name_": { request: undefined; response: undefined };
  "delete__v1_external_metadata_name_lineage_id_": { request: undefined; response: undefined };
  "delete__v1_favorites_kind_id_": { request: undefined; response: undefined };
  "delete__v1_files_id_comment_threads_threadId_comments_commentId_": { request: undefined; response: CommentThread };
  "delete__v1_folders_id_": { request: undefined; response: undefined };
  "delete__v1_functions_catalog_schema_function_": { request: undefined; response: undefined };
  "delete__v1_git_credentials_id_": { request: undefined; response: GitCredential };
  "delete__v1_governed_tags_id_": { request: undefined; response: undefined };
  "delete__v1_group_nesting_parent_child_": { request: undefined; response: undefined };
  "delete__v1_hosted_apps_name_": { request: undefined; response: undefined };
  "delete__v1_hosted_apps_name_user_authorization_consent": { request: undefined; response: undefined };
  "delete__v1_ideas_id_vote": { request: undefined; response: undefined };
  "delete__v1_ingestion_uploads_id_": { request: undefined; response: undefined };
  "delete__v1_jobs_id_": { request: undefined; response: Job };
  "delete__v1_lakebase_projects_id_": { request: undefined; response: undefined };
  "delete__v1_lakebase_projects_id_branches_branchId_": { request: undefined; response: undefined };
  "delete__v1_map_drawings_id_": { request: undefined; response: undefined };
  "delete__v1_map_regions_id_": { request: undefined; response: MapRegion };
  "delete__v1_marketplace_listings_id_": { request: undefined; response: MarketplaceListing };
  "delete__v1_marking_categories_id_": { request: undefined; response: undefined };
  "delete__v1_markings_id_": { request: undefined; response: undefined };
  "delete__v1_markings_id_members_kind_principalId_role_": { request: undefined; response: undefined };
  "delete__v1_metric_views_id_": { request: undefined; response: MetricView };
  "delete__v1_notebooks_id_comment_threads_threadId_comments_commentId_": { request: undefined; response: CommentThread };
  "delete__v1_notification_destinations_id_": { request: undefined; response: undefined };
  "delete__v1_object_exploration_folders_id_": { request: undefined; response: undefined };
  "delete__v1_object_explorations_id_": { request: undefined; response: undefined };
  "delete__v1_object_types_id_": { request: undefined; response: undefined };
  "delete__v1_objects_id_comment_threads_threadId_comments_commentId_": { request: undefined; response: CommentThread };
  "delete__v1_ontology_branches_id_resources_kind_resourceId_": { request: undefined; response: undefined };
  "delete__v1_open_sharing_providers_id_": { request: undefined; response: OpenSharingProvider };
  "delete__v1_open_sharing_recipients_id_": { request: undefined; response: undefined };
  "delete__v1_open_sharing_shares_id_": { request: undefined; response: undefined };
  "delete__v1_open_sharing_shares_id_models_alias_": { request: undefined; response: OpenSharingNotebookChangeResponse };
  "delete__v1_open_sharing_shares_id_notebooks_alias_": { request: undefined; response: OpenSharingNotebookChangeResponse };
  "delete__v1_open_sharing_shares_id_volumes_alias_": { request: undefined; response: OpenSharingNotebookChangeResponse };
  "delete__v1_partner_connections_id_": { request: undefined; response: undefined };
  "delete__v1_policies_id_": { request: undefined; response: undefined };
  "delete__v1_queries_id_comment_threads_threadId_comments_commentId_": { request: undefined; response: CommentThread };
  "delete__v1_query_snippets_id_": { request: undefined; response: QuerySnippet };
  "delete__v1_secret_scopes_scopeId_": { request: undefined; response: undefined };
  "delete__v1_secret_scopes_scopeId_keys_key_": { request: undefined; response: undefined };
  "delete__v1_semantic_indexes_id_": { request: undefined; response: undefined };
  "delete__v1_service_principals_id_": { request: undefined; response: undefined };
  "delete__v1_service_principals_id_tokens_tokenId_": { request: undefined; response: undefined };
  "delete__v1_skills_id_": { request: undefined; response: undefined };
  "delete__v1_storage_credentials_name_": { request: undefined; response: undefined };
  "delete__v1_synced_tables_id_": { request: undefined; response: undefined };
  "delete__v1_tables_catalog_schema_table_": { request: undefined; response: undefined };
  "delete__v1_tag_automations_id_": { request: undefined; response: undefined };
  "delete__v1_trash": { request: undefined; response: WorkspaceEntry };
  "delete__v1_trash_id_": { request: undefined; response: undefined };
  "delete__v1_visual_preparations_id_": { request: undefined; response: undefined };
  "delete__v1_volumes_id_": { request: undefined; response: undefined };
  "delete__v1_volumes_id_entries": { request: undefined; response: undefined };
  "delete__v1_volumes_id_uploads_uploadId_": { request: undefined; response: undefined };
  "delete__v1_workspace_groups_id_": { request: undefined; response: undefined };
  "delete__v1_workspace_groups_id_members_subjectId_": { request: undefined; response: undefined };
  "delete__v1_workspace_support_access": { request: undefined; response: undefined };
  "delete__v1_workspace_tokens_id_": { request: undefined; response: undefined };
  "delete__v1_workspace_users_id_mfa": { request: undefined; response: undefined };
  "delete_v1_studio_agents_id": { request: undefined; response: undefined };
  "delete_v1_studio_agents_id_sessions_sessionid": { request: undefined; response: undefined };
  "delete_v1_tess_mcp_servers_id": { request: undefined; response: undefined };
  "delete_v1_tess_mcp_servers_id_connection": { request: undefined; response: TessMcpConnection };
  "delete_v1_work_connections_provider": { request: undefined; response: TessConnection };
  "get__v1_access_request_destinations_kind_id_": { request: undefined; response: AccessRequestDestinations };
  "get__v1_access_tokens": { request: undefined; response: AccessTokenPage };
  "get__v1_account": { request: undefined; response: AccountSummary };
  "get__v1_account_features": { request: undefined; response: AccountFeatures };
  "get__v1_account_features_history": { request: undefined; response: AccountFeatureHistory };
  "get__v1_account_roles": { request: undefined; response: AccountRoleList };
  "get__v1_account_workspaces": { request: undefined; response: AccountWorkspaceList };
  "get__v1_account_workspaces_id_": { request: undefined; response: AccountWorkspace };
  "get__v1_action_definitions": { request: undefined; response: ActionDefinitionPage };
  "get__v1_action_definitions_id_": { request: undefined; response: ActionDefinition };
  "get__v1_action_definitions_id_location": { request: undefined; response: ActionLocation };
  "get__v1_action_invocations": { request: undefined; response: ActionExecutionPage };
  "get__v1_action_invocations_id_": { request: undefined; response: ActionInvocation };
  "get__v1_action_process": { request: undefined; response: ActionProcess };
  "get__v1_action_proposals": { request: undefined; response: ActionProposalPage };
  "get__v1_action_proposals_id_": { request: undefined; response: ActionProposal };
  "get__v1_agent_invocations__id_": { request: undefined; response: TessInvocationReceipt };
  "get__v1_agents_id_": { request: undefined; response: unknown };
  "get__v1_ai_gateway_coding_agents": { request: undefined; response: CodingAgents };
  "get__v1_ai_gateway_invocations": { request: undefined; response: GatewayInvocationPage };
  "get__v1_ai_gateway_models_id_": { request: undefined; response: GatewayModelDetail };
  "get__v1_ai_gateway_models_id_activity": { request: undefined; response: GatewayActivity };
  "get__v1_ai_gateway_registry": { request: undefined; response: GatewayRegistry };
  "get__v1_ai_search_endpoints": { request: undefined; response: AiSearchEndpointPage };
  "get__v1_ai_search_endpoints_id_": { request: undefined; response: AiSearchEndpoint };
  "get__v1_ai_usage_connections": { request: undefined; response: AiUsageConnectionPage };
  "get__v1_alerts": { request: undefined; response: AlertPage };
  "get__v1_alerts_id_": { request: undefined; response: Alert };
  "get__v1_alerts_id_comment_threads": { request: undefined; response: CommentThreadPage };
  "get__v1_alerts_id_comment_threads_threadId_": { request: undefined; response: CommentThread };
  "get__v1_alerts_id_history": { request: undefined; response: AlertHistoryPage };
  "get__v1_alerts_id_versions": { request: undefined; response: AlertVersionPage };
  "get__v1_analyses": { request: undefined; response: ApplicationPage };
  "get__v1_analyses_id_": { request: undefined; response: ApplicationVersion };
  "get__v1_analyses_id_versions_version_": { request: undefined; response: ApplicationVersion };
  "get__v1_api_credentials_id_": { request: undefined; response: ApiCredential };
  "get__v1_approval_inbox": { request: undefined; response: ApprovalInboxPage };
  "get__v1_approvals": { request: undefined; response: ApprovalPage };
  "get__v1_approvals_id_": { request: undefined; response: Approval };
  "get__v1_apps": { request: undefined; response: ApplicationPage };
  "get__v1_apps_id_": { request: undefined; response: Application };
  "get__v1_apps_id_draft": { request: undefined; response: ApplicationVersion };
  "get__v1_apps_id_published": { request: undefined; response: ApplicationVersion };
  "get__v1_apps_id_versions_version_": { request: undefined; response: ApplicationVersion };
  "get__v1_artifacts_id_": { request: undefined; response: ArtifactManifest };
  "get__v1_assets_id_": { request: undefined; response: WorkspaceEntry };
  "get__v1_assets_id_versions_version_": { request: undefined; response: Version };
  "get__v1_audit_id_": { request: undefined; response: AuditEvent };
  "get__v1_automate_automations": { request: undefined; response: ObjectAutomationPage };
  "get__v1_automate_automations_id_": { request: undefined; response: ObjectAutomation };
  "get__v1_automate_automations_id_runs": { request: undefined; response: AutomationRunPage };
  "get__v1_automations_id_": { request: undefined; response: Automation };
  "get__v1_backups_id_": { request: undefined; response: Backup };
  "get__v1_budgets": { request: undefined; response: UsageBudgetPage };
  "get__v1_budgets_id_": { request: undefined; response: UsageBudget };
  "get__v1_bundles_jobs_id_": { request: undefined; response: BundleJobLink };
  "get__v1_catalog_secrets": { request: undefined; response: CatalogSecretPage };
  "get__v1_catalog_secrets_id_": { request: undefined; response: CatalogSecret };
  "get__v1_catalogs": { request: undefined; response: CatalogPage };
  "get__v1_catalogs_catalog_": { request: undefined; response: Catalog };
  "get__v1_catalogs_catalog_data_classification": { request: undefined; response: DataClassificationConfig };
  "get__v1_catalogs_catalog_schemas": { request: undefined; response: CatalogSchemaPage };
  "get__v1_catalogs_catalog_schemas_schema_": { request: undefined; response: CatalogSchema };
  "get__v1_catalogs_catalog_schemas_schema_tables": { request: undefined; response: TablePage };
  "get__v1_catalogs_catalog_schemas_schema_volumes": { request: undefined; response: VolumePage };
  "get__v1_catalogs_catalog_workspaces": { request: undefined; response: CatalogWorkspaces };
  "get__v1_certification_kind_id_": { request: undefined; response: ObjectCertification };
  "get__v1_checkpoints_justifications": { request: undefined; response: JustificationPage };
  "get__v1_checkpoints_requirements_kind_id_": { request: undefined; response: CheckpointRequirement };
  "get__v1_checkpoints_rules": { request: undefined; response: CheckpointRulePage };
  "get__v1_clean_rooms": { request: undefined; response: CleanRoomPage };
  "get__v1_clean_rooms_context": { request: undefined; response: CleanRoomContext };
  "get__v1_clean_rooms_roomId_": { request: undefined; response: CleanRoom };
  "get__v1_clean_rooms_roomId_assets": { request: undefined; response: CleanRoomAssetPage };
  "get__v1_clean_rooms_roomId_auto_approval": { request: undefined; response: CleanRoomAutoApprovalPage };
  "get__v1_clean_rooms_roomId_events": { request: undefined; response: CleanRoomEventPage };
  "get__v1_clean_rooms_roomId_notebooks": { request: undefined; response: CleanRoomNotebookPage };
  "get__v1_clean_rooms_roomId_notebooks_notebookId_": { request: undefined; response: CleanRoomNotebook };
  "get__v1_clean_rooms_roomId_notebooks_notebookId_versions": { request: undefined; response: CleanRoomNotebookVersionPage };
  "get__v1_clean_rooms_roomId_notebooks_notebookId_versions_versionNo_": { request: undefined; response: CleanRoomNotebookVersion };
  "get__v1_clean_rooms_roomId_notebooks_notebookId_versions_versionNo_reviews": { request: undefined; response: CleanRoomNotebookReviewPage };
  "get__v1_clean_rooms_roomId_runs": { request: undefined; response: CleanRoomRunPage };
  "get__v1_clean_rooms_roomId_runs_runId_": { request: undefined; response: CleanRoomRun };
  "get__v1_clean_rooms_roomId_runs_runId_outputs": { request: undefined; response: CleanRoomRunOutputPage };
  "get__v1_clean_rooms_roomId_runs_runId_outputs_tableName_preview": { request: undefined; response: CleanRoomRunOutputRows };
  "get__v1_clean_rooms_roomId_runs_runId_result": { request: undefined; response: CleanRoomRunResult };
  "get__v1_compute_pools": { request: undefined; response: ComputePoolPage };
  "get__v1_compute_pools_id_": { request: undefined; response: ComputePool };
  "get__v1_compute_pools_id_connection": { request: undefined; response: ComputeConnection };
  "get__v1_connectors": { request: undefined; response: ConnectorPage };
  "get__v1_connectors_id_": { request: undefined; response: ConnectorSpec };
  "get__v1_conversations_id_": { request: undefined; response: Conversation };
  "get__v1_custom_connections": { request: undefined; response: CustomConnectionPage };
  "get__v1_custom_connections_id_": { request: undefined; response: CustomConnection };
  "get__v1_custom_connections_id_oauth": { request: undefined; response: ManagedOAuthStatus };
  "get__v1_custom_connections_id_oauth_start": { request: undefined; response: ManagedOAuthStart };
  "get__v1_custom_connectors": { request: undefined; response: CustomConnectorPage };
  "get__v1_custom_connectors_id_": { request: undefined; response: CustomConnector };
  "get__v1_custom_ingestions_id_": { request: undefined; response: CustomOperation };
  "get__v1_custom_schedules": { request: undefined; response: CustomSchedulePage };
  "get__v1_custom_schedules_id_": { request: undefined; response: CustomSchedule };
  "get__v1_dashboards": { request: undefined; response: DashboardPage };
  "get__v1_dashboards_id_": { request: undefined; response: DashboardVersion };
  "get__v1_dashboards_id_draft": { request: undefined; response: DashboardVersion };
  "get__v1_dashboards_id_schedules": { request: undefined; response: DashboardSchedulePage };
  "get__v1_dashboards_id_versions_version_": { request: undefined; response: DashboardVersion };
  "get__v1_data_classification_catalogs": { request: undefined; response: DataClassificationCatalogPage };
  "get__v1_data_classification_classifiers": { request: undefined; response: DataClassifierPage };
  "get__v1_data_classification_classifiers_id_": { request: undefined; response: DataClassifier };
  "get__v1_data_classification_results": { request: undefined; response: DataClassificationResultPage };
  "get__v1_data_classification_results_classKey_": { request: undefined; response: DataClassificationClassDetail };
  "get__v1_data_classification_scans": { request: undefined; response: DataClassificationScanPage };
  "get__v1_data_classification_settings": { request: undefined; response: DataClassificationSettings };
  "get__v1_data_quality_catalogs_catalog_schemas": { request: undefined; response: QualitySchemaSummaryPage };
  "get__v1_data_quality_incidents": { request: undefined; response: QualityIncidentPage };
  "get__v1_data_quality_incidents_resolved": { request: undefined; response: QualityIncidentPage };
  "get__v1_data_quality_overview": { request: undefined; response: QualityOverview };
  "get__v1_data_quality_schemas_fullName_": { request: undefined; response: QualitySchemaMonitor };
  "get__v1_data_quality_tables_fullName_": { request: undefined; response: QualityTableDetail };
  "get__v1_data_quality_tables_fullName_monitor": { request: undefined; response: QualityProfileMonitor };
  "get__v1_data_quality_tables_fullName_monitor_metrics": { request: undefined; response: QualityProfileMetrics };
  "get__v1_data_quality_tables_fullName_monitor_refreshes": { request: undefined; response: QualityProfileRefreshPage };
  "get__v1_database_connections": { request: undefined; response: DatabaseConnectionPage };
  "get__v1_database_connections_id_": { request: undefined; response: DatabaseConnection };
  "get__v1_database_connections_id_schemas": { request: undefined; response: DatabaseSchemaPage };
  "get__v1_database_connections_id_tables": { request: undefined; response: DatabaseTablePage };
  "get__v1_database_drivers": { request: undefined; response: DatabaseDriverPage };
  "get__v1_database_ingestions_id_": { request: undefined; response: DatabaseOperation };
  "get__v1_database_schedules": { request: undefined; response: DatabaseSchedulePage };
  "get__v1_database_schedules_id_": { request: undefined; response: DatabaseSchedule };
  "get__v1_datasets_id_history": { request: undefined; response: DatasetHistoryPage };
  "get__v1_datasets_id_insights": { request: undefined; response: DatasetInsights };
  "get__v1_datasets_id_versions_version_": { request: undefined; response: DatasetVersion };
  "get__v1_declarative_pipelines": { request: undefined; response: DeclarativePipelinePage };
  "get__v1_declarative_pipelines_id_": { request: undefined; response: DeclarativePipeline };
  "get__v1_declarative_pipelines_id_events": { request: undefined; response: DeclarativeEventPage };
  "get__v1_declarative_pipelines_id_graph": { request: undefined; response: DeclarativeGraph };
  "get__v1_declarative_pipelines_id_updates": { request: undefined; response: DeclarativeUpdatePage };
  "get__v1_declarative_pipelines_id_updates_updateId_": { request: undefined; response: DeclarativeUpdate };
  "get__v1_deletion_requests_id_": { request: undefined; response: DeletionRequest };
  "get__v1_discover": { request: undefined; response: DiscoverOverview };
  "get__v1_discover_domains": { request: undefined; response: DiscoverDomainPage };
  "get__v1_discover_domains_id_": { request: undefined; response: DiscoverDomainItem };
  "get__v1_discover_pages": { request: undefined; response: DiscoverKnowledgePagePage };
  "get__v1_discover_pages_id_": { request: undefined; response: DiscoverKnowledgePage };
  "get__v1_discover_settings": { request: undefined; response: DiscoverSettings };
  "get__v1_discovery_id_": { request: undefined; response: Discovery };
  "get__v1_document_agents": { request: undefined; response: DocumentAgentPage };
  "get__v1_document_agents_id_": { request: undefined; response: DocumentAgent };
  "get__v1_document_agents_id_versions": { request: undefined; response: DocumentAgentVersionPage };
  "get__v1_document_agents_id_versions_version_": { request: undefined; response: DocumentAgentVersion };
  "get__v1_document_agents_id_versions_version_requests_key_": { request: undefined; response: DocumentAgentReply };
  "get__v1_document_agents_trace_storage": { request: undefined; response: DocumentAgentTraceStorage };
  "get__v1_document_agents_traces": { request: undefined; response: DocumentAgentTracePage };
  "get__v1_document_parsing_jobs": { request: undefined; response: DocumentParsingJobPage };
  "get__v1_document_parsing_jobs_id_": { request: undefined; response: DocumentParsingJob };
  "get__v1_dropped_tables": { request: undefined; response: DroppedTablePage };
  "get__v1_engines": { request: undefined; response: EnginePage };
  "get__v1_engines_id_capabilities": { request: undefined; response: EngineAdapter };
  "get__v1_engines_id_sizes": { request: undefined; response: ComputeSizePage };
  "get__v1_evaluations_id_": { request: undefined; response: Evaluation };
  "get__v1_events_id_": { request: undefined; response: DomainEvent };
  "get__v1_experiments_id_": { request: undefined; response: MlExperiment };
  "get__v1_external_locations": { request: undefined; response: ExternalLocationPage };
  "get__v1_external_locations_name_": { request: undefined; response: ExternalLocation };
  "get__v1_external_metadata": { request: undefined; response: ExternalMetadataPage };
  "get__v1_external_metadata_name_": { request: undefined; response: ExternalMetadata };
  "get__v1_external_metadata_name_lineage": { request: undefined; response: ExternalLineagePage };
  "get__v1_favorites": { request: undefined; response: ActivityPage };
  "get__v1_favorites_recents": { request: undefined; response: FavoritesRecents };
  "get__v1_features": { request: undefined; response: FeaturePage };
  "get__v1_features_id_": { request: undefined; response: FeatureDefinition };
  "get__v1_features_id_consumers": { request: undefined; response: FeaturePage };
  "get__v1_feedback": { request: undefined; response: FeedbackPage };
  "get__v1_files_id_": { request: undefined; response: WorkspaceFile };
  "get__v1_files_id_comment_threads": { request: undefined; response: CommentThreadPage };
  "get__v1_files_id_comment_threads_threadId_": { request: undefined; response: CommentThread };
  "get__v1_files_id_executions_executionId_": { request: undefined; response: FileExecution };
  "get__v1_files_id_versions": { request: undefined; response: WorkspaceFileVersionPage };
  "get__v1_files_id_versions_revision_": { request: undefined; response: WorkspaceFileVersion };
  "get__v1_folders_id_export": { request: undefined; response: Uint8Array };
  "get__v1_folders_id_items": { request: undefined; response: FolderPage };
  "get__v1_foreign_catalogs": { request: undefined; response: ForeignCatalogPage };
  "get__v1_foreign_catalogs_name_": { request: undefined; response: ForeignCatalog };
  "get__v1_foreign_catalogs_name_tables": { request: undefined; response: ForeignTablePage };
  "get__v1_foreign_catalogs_name_tables_schema_table_": { request: undefined; response: ForeignTable };
  "get__v1_functions": { request: undefined; response: FunctionPage };
  "get__v1_functions_catalog_schema_function_": { request: undefined; response: Function };
  "get__v1_git_credentials": { request: undefined; response: GitCredentialPage };
  "get__v1_git_folders": { request: undefined; response: GitFolderPage };
  "get__v1_git_folders_id_": { request: undefined; response: GitFolder };
  "get__v1_git_folders_id_branches": { request: undefined; response: GitBranchPage };
  "get__v1_governed_tags": { request: undefined; response: GovernedTagPage };
  "get__v1_governed_tags_id_": { request: undefined; response: GovernedTagDetail };
  "get__v1_graph_views_id_": { request: undefined; response: GraphView };
  "get__v1_group_nesting": { request: undefined; response: GroupNestingPage };
  "get__v1_hosted_apps": { request: undefined; response: HostedAppPage };
  "get__v1_hosted_apps_name_": { request: undefined; response: HostedApp };
  "get__v1_hosted_apps_name_deployments": { request: undefined; response: HostedAppDeploymentPage };
  "get__v1_hosted_apps_name_logs": { request: undefined; response: HostedAppLogPage };
  "get__v1_hosted_apps_name_resources": { request: undefined; response: HostedAppResourcePage };
  "get__v1_hosted_apps_name_user_authorization": { request: undefined; response: HostedAppUserAuthorization };
  "get__v1_ideas": { request: undefined; response: IdeaPage };
  "get__v1_ideas_id_": { request: undefined; response: Idea };
  "get__v1_import_runs_id_": { request: undefined; response: ImportRun };
  "get__v1_improvements_id_": { request: undefined; response: ImprovementProposal };
  "get__v1_indexes_id_": { request: undefined; response: IndexDefinition };
  "get__v1_ingestion_uploads_id_": { request: undefined; response: IngestionUpload };
  "get__v1_ingestions": { request: undefined; response: IngestionPage };
  "get__v1_ingestions_id_": { request: undefined; response: IngestionReceipt };
  "get__v1_installation": { request: undefined; response: Installation };
  "get__v1_installation_update": { request: undefined; response: InstallationUpdate };
  "get__v1_jobs": { request: undefined; response: JobPage };
  "get__v1_jobs_id_": { request: undefined; response: Job };
  "get__v1_jobs_id_output_tables": { request: undefined; response: JobOutputTables };
  "get__v1_jobs_id_runs": { request: undefined; response: JobRunPage };
  "get__v1_jobs_id_runs_runId_": { request: undefined; response: JobRun };
  "get__v1_knowledge_chunks_id_": { request: undefined; response: KnowledgeChunk };
  "get__v1_lakebase_cdf_feeds": { request: undefined; response: LakebaseCdfFeedPage };
  "get__v1_lakebase_cdf_feeds_id_": { request: undefined; response: LakebaseCdfFeed };
  "get__v1_lakebase_cdf_feeds_id_tables": { request: undefined; response: LakebaseCdfTablePage };
  "get__v1_lakebase_id_": { request: undefined; response: Lakebase };
  "get__v1_lakebase_projects": { request: undefined; response: LakebaseProjectPage };
  "get__v1_lakebase_projects_id_": { request: undefined; response: LakebaseProject };
  "get__v1_lakebase_projects_id_branches": { request: undefined; response: LakebaseBranchPage };
  "get__v1_lakebase_projects_id_branches_branchId_": { request: undefined; response: LakebaseBranch };
  "get__v1_lakebase_projects_id_data_api_schema_table_": { request: undefined; response: LakebaseDataApiRows };
  "get__v1_lakebase_projects_id_metrics": { request: undefined; response: LakebaseMetrics };
  "get__v1_lakebase_projects_id_metrics_activity": { request: undefined; response: LakebaseConnectionActivityHistory };
  "get__v1_lakebase_projects_id_restore_window": { request: undefined; response: LakebaseRestoreWindow };
  "get__v1_lakebase_projects_id_tables": { request: undefined; response: LakebaseTablePage };
  "get__v1_lineage_graph": { request: undefined; response: LineageGraph };
  "get__v1_lineage_id_": { request: undefined; response: unknown };
  "get__v1_managed_connectors": { request: undefined; response: ManagedConnectorRegistry };
  "get__v1_managed_connectors_oauth_callback": { request: undefined; response: ManagedOAuthResult };
  "get__v1_map_drawings": { request: undefined; response: MapDrawingPage };
  "get__v1_map_drawings_id_": { request: undefined; response: MapDrawing };
  "get__v1_map_regions": { request: undefined; response: MapRegionPage };
  "get__v1_map_regions_id_tiles": { request: undefined; response: Uint8Array };
  "get__v1_marketplace_access": { request: undefined; response: MarketplaceAccessPage };
  "get__v1_marketplace_listings": { request: undefined; response: MarketplaceListingPage };
  "get__v1_marketplace_listings_id_": { request: undefined; response: MarketplaceListing };
  "get__v1_marketplace_providers": { request: undefined; response: MarketplaceProviderPage };
  "get__v1_marketplace_providers_id_": { request: undefined; response: MarketplaceProvider };
  "get__v1_markings": { request: undefined; response: MarkingCategoryPage };
  "get__v1_markings_resources_kind_id_": { request: undefined; response: ResourceMarkingPage };
  "get__v1_memories": { request: undefined; response: MemoryPage };
  "get__v1_memories_id_": { request: undefined; response: Memory };
  "get__v1_memories_id_history": { request: undefined; response: MemoryHistory };
  "get__v1_metastore": { request: undefined; response: Metastore };
  "get__v1_metering_id_": { request: undefined; response: Metering };
  "get__v1_metric_views": { request: undefined; response: MetricViewPage };
  "get__v1_metric_views_id_": { request: undefined; response: MetricView };
  "get__v1_metrics_id_": { request: undefined; response: SemanticMetric };
  "get__v1_migration_projects": { request: undefined; response: SqlMigrationProjectPage };
  "get__v1_migration_projects_id_": { request: undefined; response: SqlMigrationProjectDetail };
  "get__v1_migration_projects_id_analyses_analysisId_": { request: undefined; response: SqlMigrationReport };
  "get__v1_migrations_id_": { request: undefined; response: MigrationProject };
  "get__v1_model_endpoints_id_": { request: undefined; response: ModelEndpoint };
  "get__v1_model_invocations_id_": { request: undefined; response: ModelInvocation };
  "get__v1_models_id_": { request: undefined; response: Model };
  "get__v1_notebooks_id_": { request: undefined; response: NotebookReadResponse };
  "get__v1_notebooks_id_comment_threads": { request: undefined; response: CommentThreadPage };
  "get__v1_notebooks_id_comment_threads_threadId_": { request: undefined; response: CommentThread };
  "get__v1_notebooks_id_executions_executionId_": { request: undefined; response: NotebookExecution };
  "get__v1_notebooks_id_executions_executionId_outputs": { request: undefined; response: NotebookOutputPage };
  "get__v1_notebooks_id_presence": { request: undefined; response: PresenceList };
  "get__v1_notebooks_id_versions": { request: undefined; response: NotebookVersionPage };
  "get__v1_notebooks_id_versions_version_": { request: undefined; response: NotebookDocument };
  "get__v1_notification_deliveries_id_": { request: undefined; response: NotificationDelivery };
  "get__v1_notification_destinations": { request: undefined; response: NotificationDestinationPage };
  "get__v1_notification_destinations_id_": { request: undefined; response: NotificationDestination };
  "get__v1_oauth_clients_id_": { request: undefined; response: OAuthClient };
  "get__v1_object_exploration_folders": { request: undefined; response: ObjectExplorationFolderPage };
  "get__v1_object_explorations": { request: undefined; response: ObjectExplorationPage };
  "get__v1_object_explorations_id_": { request: undefined; response: ObjectExploration };
  "get__v1_object_interfaces": { request: undefined; response: ObjectInterfacePage };
  "get__v1_object_interfaces_id_": { request: undefined; response: ObjectInterface };
  "get__v1_object_interfaces_id_objects_objectId_links_link_": { request: undefined; response: ObjectRelationList };
  "get__v1_object_storage_connections": { request: undefined; response: ObjectStorageConnectionPage };
  "get__v1_object_storage_connections_id_": { request: undefined; response: ObjectStorageConnection };
  "get__v1_object_storage_ingestions_id_": { request: undefined; response: ObjectStorageIngestion };
  "get__v1_object_storage_operations_id_": { request: undefined; response: ObjectStorageOperation };
  "get__v1_object_storage_operations_id_content": { request: undefined; response: Uint8Array };
  "get__v1_object_storage_schedules": { request: undefined; response: ObjectStorageSchedulePage };
  "get__v1_object_type_groups": { request: undefined; response: ObjectTypeGroupList };
  "get__v1_object_type_groups_id_": { request: undefined; response: ObjectTypeGroup };
  "get__v1_object_types": { request: undefined; response: ObjectTypeList };
  "get__v1_object_types_id_": { request: undefined; response: ObjectTypeDetail };
  "get__v1_object_types_id_versions_version_": { request: undefined; response: ObjectTypeVersion };
  "get__v1_object_types_id_view_layout": { request: undefined; response: ObjectViewLayout };
  "get__v1_object_types_id_writeback": { request: undefined; response: ObjectWritebackStatus };
  "get__v1_objects": { request: undefined; response: ObjectList };
  "get__v1_objects_id_": { request: undefined; response: ObjectRecord };
  "get__v1_objects_id_comment_threads": { request: undefined; response: CommentThreadPage };
  "get__v1_objects_id_comment_threads_threadId_": { request: undefined; response: CommentThread };
  "get__v1_objects_id_properties_property_extractions": { request: undefined; response: MediaExtractionPage };
  "get__v1_objects_id_properties_property_extractions_extractionId_": { request: undefined; response: MediaExtraction };
  "get__v1_objects_id_properties_property_extractions_extractionId_segments": { request: undefined; response: MediaExtractionSegmentPage };
  "get__v1_objects_id_relations": { request: undefined; response: ObjectRelationList };
  "get__v1_odata_connections": { request: undefined; response: ODataConnectionPage };
  "get__v1_odata_connections_id_": { request: undefined; response: ODataConnection };
  "get__v1_odata_connections_id_schemas": { request: undefined; response: ODataSchemaPage };
  "get__v1_odata_connections_id_tables": { request: undefined; response: ODataTablePage };
  "get__v1_odata_ingestions_id_": { request: undefined; response: ODataOperation };
  "get__v1_odata_schedules": { request: undefined; response: ODataSchedulePage };
  "get__v1_odata_schedules_id_": { request: undefined; response: ODataSchedule };
  "get__v1_ontology_branches": { request: undefined; response: OntologyBranchPage };
  "get__v1_ontology_branches_id_": { request: undefined; response: OntologyBranch };
  "get__v1_ontology_branches_id_activity": { request: undefined; response: OntologyBranchActivityPage };
  "get__v1_ontology_branches_id_diff": { request: undefined; response: OntologyBranchDiff };
  "get__v1_ontology_branches_id_object_types": { request: undefined; response: ObjectTypeList };
  "get__v1_ontology_branches_id_object_types_typeId_": { request: undefined; response: ObjectTypeDetail };
  "get__v1_ontology_branches_id_resources_kind_resourceId_": { request: undefined; response: OntologyBranchResource };
  "get__v1_ontology_cleanup": { request: undefined; response: OntologyCleanupList };
  "get__v1_ontology_function_executions_id_": { request: undefined; response: OntologyFunctionExecution };
  "get__v1_ontology_functions": { request: undefined; response: OntologyFunctionPage };
  "get__v1_ontology_functions_id_": { request: undefined; response: OntologyFunction };
  "get__v1_ontology_functions_id_draft": { request: undefined; response: OntologyFunctionDraftState };
  "get__v1_ontology_functions_id_insights": { request: undefined; response: OntologyFunctionInsights };
  "get__v1_ontology_functions_id_versions": { request: undefined; response: OntologyFunctionVersionPage };
  "get__v1_ontology_functions_id_versions_version_": { request: undefined; response: OntologyFunctionVersion };
  "get__v1_ontology_health": { request: undefined; response: OntologyHealthReport };
  "get__v1_ontology_suggestions_id_": { request: undefined; response: OntologySuggestion };
  "get__v1_open_sharing_catalogs": { request: undefined; response: OpenSharingCatalogPage };
  "get__v1_open_sharing_catalogs_name_": { request: undefined; response: OpenSharingCatalog };
  "get__v1_open_sharing_catalogs_name_tables": { request: undefined; response: OpenSharingTablePage };
  "get__v1_open_sharing_catalogs_name_tables_schema_table_": { request: undefined; response: OpenSharingTable };
  "get__v1_open_sharing_catalogs_name_tables_schema_table_rows": { request: undefined; response: OpenSharingTableRows };
  "get__v1_open_sharing_context": { request: undefined; response: OpenSharingContext };
  "get__v1_open_sharing_models_received": { request: undefined; response: OpenSharingModelReceivedPage };
  "get__v1_open_sharing_notebooks_received": { request: undefined; response: OpenSharingNotebookReceivedPage };
  "get__v1_open_sharing_protocol_publisher_shares": { request: undefined; response: OpenSharingProtocolSharePage };
  "get__v1_open_sharing_protocol_publisher_shares_share_": { request: undefined; response: OpenSharingProtocolShareResponse };
  "get__v1_open_sharing_protocol_publisher_shares_share_all_tables": { request: undefined; response: OpenSharingProtocolTablePage };
  "get__v1_open_sharing_protocol_publisher_shares_share_models": { request: undefined; response: OpenSharingProtocolModelPage };
  "get__v1_open_sharing_protocol_publisher_shares_share_models_alias_versions_version_artifact": { request: undefined; response: OpenSharingProtocolFile };
  "get__v1_open_sharing_protocol_publisher_shares_share_notebooks": { request: undefined; response: OpenSharingProtocolNotebookPage };
  "get__v1_open_sharing_protocol_publisher_shares_share_notebooks_alias_": { request: undefined; response: OpenSharingNotebookPreview };
  "get__v1_open_sharing_protocol_publisher_shares_share_schemas": { request: undefined; response: OpenSharingProtocolSchemaPage };
  "get__v1_open_sharing_protocol_publisher_shares_share_schemas_schema_tables": { request: undefined; response: OpenSharingProtocolTablePage };
  "get__v1_open_sharing_protocol_publisher_shares_share_volumes": { request: undefined; response: OpenSharingProtocolVolumePage };
  "get__v1_open_sharing_protocol_publisher_shares_share_volumes_alias_entries": { request: undefined; response: OpenSharingProtocolVolumeEntryPage };
  "get__v1_open_sharing_protocol_publisher_shares_share_volumes_alias_files": { request: undefined; response: OpenSharingProtocolFile };
  "get__v1_open_sharing_providers": { request: undefined; response: OpenSharingProviderPage };
  "get__v1_open_sharing_providers_id_": { request: undefined; response: OpenSharingProvider };
  "get__v1_open_sharing_providers_id_shares": { request: undefined; response: OpenSharingProviderSharePage };
  "get__v1_open_sharing_providers_id_shares_share_schemas": { request: undefined; response: OpenSharingProviderSchemaPage };
  "get__v1_open_sharing_providers_id_shares_share_schemas_schema_tables": { request: undefined; response: OpenSharingProviderTablePage };
  "get__v1_open_sharing_received": { request: undefined; response: OpenSharingReceivedPage };
  "get__v1_open_sharing_received_publisher_id_models_alias_": { request: undefined; response: OpenSharingModelMember };
  "get__v1_open_sharing_received_publisher_id_models_alias_versions_version_artifact": { request: undefined; response: PortableModelArtifact };
  "get__v1_open_sharing_received_publisher_id_notebooks_alias_": { request: undefined; response: OpenSharingNotebookPreview };
  "get__v1_open_sharing_received_publisher_id_volumes_alias_entries": { request: undefined; response: VolumeEntryPage };
  "get__v1_open_sharing_received_publisher_id_volumes_alias_files": { request: undefined; response: Uint8Array };
  "get__v1_open_sharing_recipients": { request: undefined; response: OpenSharingRecipientPage };
  "get__v1_open_sharing_recipients_id_": { request: undefined; response: OpenSharingRecipient };
  "get__v1_open_sharing_recipients_id_activation": { request: undefined; response: OpenSharingActivation };
  "get__v1_open_sharing_recipients_id_oidc_policy": { request: undefined; response: OpenSharingOidcPolicy };
  "get__v1_open_sharing_shares": { request: undefined; response: OpenSharingSharePage };
  "get__v1_open_sharing_shares_id_": { request: undefined; response: OpenSharingShare };
  "get__v1_open_sharing_shares_id_delivery": { request: undefined; response: OpenSharingDelivery };
  "get__v1_open_sharing_shares_id_models": { request: undefined; response: OpenSharingModelPage };
  "get__v1_open_sharing_shares_id_notebooks": { request: undefined; response: OpenSharingNotebookPage };
  "get__v1_open_sharing_shares_id_volumes": { request: undefined; response: OpenSharingVolumePage };
  "get__v1_open_sharing_volumes_received": { request: undefined; response: OpenSharingVolumeReceivedPage };
  "get__v1_partner_connect_partners": { request: undefined; response: PartnerConnectCatalog };
  "get__v1_partner_connections": { request: undefined; response: PartnerConnectionPage };
  "get__v1_partner_connections_id_": { request: undefined; response: PartnerConnection };
  "get__v1_permissions_kind_id_": { request: undefined; response: ItemPermissions };
  "get__v1_pipelines": { request: undefined; response: PipelinePage };
  "get__v1_pipelines_executions_id_": { request: undefined; response: PipelineExecution };
  "get__v1_pipelines_id_runs": { request: undefined; response: PipelineRunPage };
  "get__v1_pipelines_id_versions_version_": { request: undefined; response: PipelineVersion };
  "get__v1_platform_config": { request: undefined; response: PlatformConfigPage };
  "get__v1_platform_config_key_history": { request: undefined; response: PlatformConfigHistory };
  "get__v1_playground_models": { request: undefined; response: PlaygroundModels };
  "get__v1_playground_requests_key_": { request: undefined; response: PlaygroundReply };
  "get__v1_policies": { request: undefined; response: DataPolicyPage };
  "get__v1_preferences": { request: undefined; response: Preferences };
  "get__v1_principals": { request: undefined; response: PrincipalPage };
  "get__v1_promotion_plans_id_": { request: undefined; response: PromotionPlan };
  "get__v1_providers_id_": { request: undefined; response: Provider };
  "get__v1_queries": { request: undefined; response: SavedQueryPage };
  "get__v1_queries_id_": { request: undefined; response: SavedQuery };
  "get__v1_queries_id_comment_threads": { request: undefined; response: CommentThreadPage };
  "get__v1_queries_id_comment_threads_threadId_": { request: undefined; response: CommentThread };
  "get__v1_queries_id_presence": { request: undefined; response: PresenceList };
  "get__v1_queries_id_versions": { request: undefined; response: QueryVersionPage };
  "get__v1_queries_id_versions_version_": { request: undefined; response: SavedQuery };
  "get__v1_query_history": { request: undefined; response: QueryHistoryPage };
  "get__v1_query_history_id_profile": { request: undefined; response: QueryProfile };
  "get__v1_query_snippets": { request: undefined; response: QuerySnippetPage };
  "get__v1_query_snippets_id_": { request: undefined; response: QuerySnippet };
  "get__v1_recents": { request: undefined; response: ActivityPage };
  "get__v1_registered_models": { request: undefined; response: RegisteredModelPage };
  "get__v1_registered_models_id_": { request: undefined; response: RegisteredModelDetail };
  "get__v1_registered_models_id_activity": { request: undefined; response: RegisteredModelEventPage };
  "get__v1_registered_models_id_versions": { request: undefined; response: RegisteredModelVersionPage };
  "get__v1_registered_models_id_versions_version_": { request: undefined; response: RegisteredModelVersion };
  "get__v1_registered_models_id_versions_version_traces": { request: undefined; response: RegisteredModelTracePage };
  "get__v1_relations_id_": { request: undefined; response: Relation };
  "get__v1_releases_id_": { request: undefined; response: SignedRelease };
  "get__v1_restore_plans_id_": { request: undefined; response: RestorePlan };
  "get__v1_results_id_": { request: undefined; response: ResultPage };
  "get__v1_routing_policies_id_": { request: undefined; response: RoutingPolicy };
  "get__v1_runs": { request: undefined; response: RunListingPage };
  "get__v1_runs_id_": { request: undefined; response: RunListingItem };
  "get__v1_runs_id_attempts_attemptId_": { request: undefined; response: Attempt };
  "get__v1_runtimes": { request: undefined; response: RuntimeVersionPage };
  "get__v1_runtimes_name_versions_version_": { request: undefined; response: RuntimeVersion };
  "get__v1_schedules_id_": { request: undefined; response: Schedule };
  "get__v1_search": { request: undefined; response: SearchPage };
  "get__v1_secret_scopes": { request: undefined; response: SecretScopePage };
  "get__v1_secret_scopes_scopeId_": { request: undefined; response: SecretScope };
  "get__v1_secret_scopes_scopeId_keys": { request: undefined; response: SecretScopeKeyPage };
  "get__v1_semantic_indexes": { request: undefined; response: SemanticIndexPage };
  "get__v1_semantic_indexes_id_": { request: undefined; response: SemanticIndex };
  "get__v1_semantic_searches_id_": { request: undefined; response: SemanticSearch };
  "get__v1_service_principals": { request: undefined; response: ServicePrincipalPage };
  "get__v1_service_principals_id_": { request: undefined; response: ServicePrincipal };
  "get__v1_service_principals_id_tokens": { request: undefined; response: AccessTokenPage };
  "get__v1_session": { request: undefined; response: Session };
  "get__v1_shared_properties": { request: undefined; response: SharedPropertyPage };
  "get__v1_shared_properties_id_": { request: undefined; response: SharedProperty };
  "get__v1_shared_with_me": { request: undefined; response: SharedWithMePage };
  "get__v1_skills": { request: undefined; response: SkillPage };
  "get__v1_skills_id_": { request: undefined; response: Skill };
  "get__v1_skills_id_files": { request: undefined; response: SkillFileContent };
  "get__v1_storage_credentials": { request: undefined; response: StorageCredentialPage };
  "get__v1_storage_credentials_name_": { request: undefined; response: StorageCredential };
  "get__v1_synced_tables": { request: undefined; response: SyncedTablePage };
  "get__v1_synced_tables_id_": { request: undefined; response: SyncedTable };
  "get__v1_system_tables": { request: undefined; response: SystemTableList };
  "get__v1_system_tables_ai_gateway_usage": { request: undefined; response: AiGatewayUsagePage };
  "get__v1_tables_catalog_schema_table_": { request: undefined; response: TableDetail };
  "get__v1_tables_catalog_schema_table_sample": { request: undefined; response: Run };
  "get__v1_tag_automations": { request: undefined; response: TagAutomationPage };
  "get__v1_tags_keys": { request: undefined; response: ObjectTagKeys };
  "get__v1_tags_kind_id_": { request: undefined; response: ObjectTags };
  "get__v1_tess_documents__id_": { request: undefined; response: TessDocument };
  "get__v1_tool_invocations_id_": { request: undefined; response: ToolInvocation };
  "get__v1_tools_id_": { request: undefined; response: ToolDefinition };
  "get__v1_tracking_experiments": { request: undefined; response: TrackingExperimentPage };
  "get__v1_tracking_experiments_id_": { request: undefined; response: TrackingExperiment };
  "get__v1_tracking_experiments_id_models": { request: undefined; response: TrackingExperimentModels };
  "get__v1_tracking_experiments_id_runs": { request: undefined; response: TrackingRunPage };
  "get__v1_tracking_forecasts": { request: undefined; response: ForecastList };
  "get__v1_tracking_forecasts_id_": { request: undefined; response: ForecastRun };
  "get__v1_tracking_runs_id_": { request: undefined; response: TrackingRunDetail };
  "get__v1_tracking_runs_id_artifacts_artifactId_": { request: undefined; response: TrackingArtifactDetail };
  "get__v1_tracking_runs_id_metrics": { request: undefined; response: TrackingMetricPage };
  "get__v1_trash": { request: undefined; response: TrashPage };
  "get__v1_upgrades_id_": { request: undefined; response: UpgradePlan };
  "get__v1_usage": { request: undefined; response: UsageReport };
  "get__v1_value_types": { request: undefined; response: ValueTypePage };
  "get__v1_value_types_id_": { request: undefined; response: ValueType };
  "get__v1_visual_preparations": { request: undefined; response: VisualPrepPage };
  "get__v1_visual_preparations_id_": { request: undefined; response: VisualPrepRecipe };
  "get__v1_visual_preparations_id_export": { request: undefined; response: VisualPrepNotebook };
  "get__v1_visual_preparations_id_runs": { request: undefined; response: VisualPrepHistory };
  "get__v1_volumes_id_": { request: undefined; response: Volume };
  "get__v1_volumes_id_entries": { request: undefined; response: VolumeEntryPage };
  "get__v1_volumes_id_external_operations_operationId_": { request: undefined; response: ExternalVolumeOperation };
  "get__v1_volumes_id_external_operations_operationId_content": { request: undefined; response: Uint8Array };
  "get__v1_volumes_id_files": { request: undefined; response: Uint8Array };
  "get__v1_volumes_id_uploads_uploadId_": { request: undefined; response: VolumeUpload };
  "get__v1_webhook_deliveries_id_": { request: undefined; response: WebhookDelivery };
  "get__v1_webhooks_id_": { request: undefined; response: Webhook };
  "get__v1_workspace": { request: undefined; response: WorkspaceTree };
  "get__v1_workspace_groups": { request: undefined; response: WorkspaceGroupPage };
  "get__v1_workspace_groups_id_": { request: undefined; response: WorkspaceGroupDetail };
  "get__v1_workspace_invitations": { request: undefined; response: WorkspaceInvitationPage };
  "get__v1_workspace_settings": { request: undefined; response: WorkspaceSettings };
  "get__v1_workspace_support_access": { request: undefined; response: WorkspaceSupportAccess };
  "get__v1_workspace_tokens": { request: undefined; response: AccessTokenPage };
  "get__v1_workspace_users": { request: undefined; response: WorkspaceUserPage };
  "get__v1_writebacks_id_": { request: undefined; response: Writeback };
  "get_notebook_export": { request: undefined; response: Uint8Array };
  "get_v1_agent_invocations_id_events": { request: undefined; response: Uint8Array };
  "get_v1_agent_invocations_id_steps": { request: undefined; response: TessInvocationSteps };
  "get_v1_conversations": { request: undefined; response: ConversationSummaryPage };
  "get_v1_conversations_id_messages": { request: undefined; response: ConversationMessagePage };
  "get_v1_evaluation_runs_id": { request: undefined; response: UserEvaluationRun };
  "get_v1_evaluation_suites": { request: undefined; response: UserEvaluationSuitePage };
  "get_v1_evaluation_suites_id": { request: undefined; response: UserEvaluationSuite };
  "get_v1_evaluation_suites_id_runs": { request: undefined; response: UserEvaluationRunPage };
  "get_v1_logic_functions": { request: undefined; response: LogicFunctionPage };
  "get_v1_logic_functions_id": { request: undefined; response: LogicFunction };
  "get_v1_logic_functions_id_runs": { request: undefined; response: LogicRunPage };
  "get_v1_logic_functions_id_versions": { request: undefined; response: LogicVersionPage };
  "get_v1_logic_runs_id": { request: undefined; response: LogicRun };
  "get_v1_services": { request: undefined; response: ServicePage };
  "get_v1_studio_agents": { request: undefined; response: StudioAgentPage };
  "get_v1_studio_agents_id": { request: undefined; response: StudioAgent };
  "get_v1_studio_agents_id_sessions": { request: undefined; response: StudioSessionPage };
  "get_v1_studio_agents_id_sessions_sessionid": { request: undefined; response: StudioSession };
  "get_v1_studio_agents_id_versions": { request: undefined; response: StudioAgentVersionPage };
  "get_v1_tess_agent": { request: undefined; response: TessDefaultAgent };
  "get_v1_tess_agents": { request: undefined; response: TessAgentPage };
  "get_v1_tess_agents_id": { request: undefined; response: TessAgent };
  "get_v1_tess_agents_id_benchmarks": { request: undefined; response: TessAgentBenchmarks };
  "get_v1_tess_agents_id_conversations": { request: undefined; response: TessAgentConversationPage };
  "get_v1_tess_agents_id_conversations_conversationid": { request: undefined; response: TessAgentConversation };
  "get_v1_tess_agents_id_conversations_conversationid_messages_messageid": { request: undefined; response: TessAgentMessageStatus };
  "get_v1_tess_agents_id_conversations_conversationid_messages_messageid_result": { request: undefined; response: TessAgentResult };
  "get_v1_tess_agents_id_health": { request: undefined; response: TessAgentHealth };
  "get_v1_tess_agents_id_health_questions_responseid": { request: undefined; response: TessAgentHealthDetail };
  "get_v1_tess_assistant_responses_id": { request: undefined; response: TessAssistantResponsePage };
  "get_v1_tess_assistant_responses_id_status": { request: undefined; response: TessAssistantAccepted };
  "get_v1_tess_capabilities": { request: undefined; response: TessCapabilityActivation };
  "get_v1_tess_capability_proposals_id": { request: undefined; response: TessCapabilityProposal };
  "get_v1_tess_connector_settings": { request: undefined; response: TessConnectorSettingList };
  "get_v1_tess_connectors": { request: undefined; response: TessConnectorList };
  "get_v1_tess_conversations": { request: undefined; response: TessAgentConversationSummaryPage };
  "get_v1_tess_hosted_data_policy": { request: undefined; response: HostedDataPolicy };
  "get_v1_tess_mcp_calls": { request: undefined; response: TessMcpCallList };
  "get_v1_tess_mcp_calls_id": { request: undefined; response: TessMcpCall };
  "get_v1_tess_mcp_servers": { request: undefined; response: TessMcpServerList };
  "get_v1_tess_mcp_servers_id": { request: undefined; response: TessMcpServerDetail };
  "get_v1_work_connections_provider_callback": { request: undefined; response: TessConnection };
  "get_v1_work_connections_provider_start": { request: undefined; response: TessConnectorStart };
  "open_sharing_activation_download": { request: unknown; response: Uint8Array };
  "open_sharing_activation_preview": { request: undefined; response: Uint8Array };
  "open_sharing_protocol_file": { request: undefined; response: Uint8Array };
  "open_sharing_protocol_metadata": { request: undefined; response: Uint8Array };
  "open_sharing_protocol_model_file": { request: undefined; response: PortableModelArtifact };
  "open_sharing_protocol_query": { request: OpenSharingProtocolQuery; response: Uint8Array };
  "open_sharing_protocol_version": { request: undefined; response: undefined };
  "open_sharing_protocol_volume_file": { request: undefined; response: Uint8Array };
  "patch__v1_account_workspaces_id_": { request: AccountWorkspaceRequest; response: AccountWorkspace };
  "patch__v1_ai_search_endpoints_id_": { request: AiSearchEndpointUpdateRequest; response: AiSearchEndpoint };
  "patch__v1_alerts_id_": { request: AlertUpdate; response: Alert };
  "patch__v1_alerts_id_comment_threads_threadId_comments_commentId_": { request: CommentRequest; response: CommentThread };
  "patch__v1_assets_id_": { request: WorkspaceChangeRequest; response: WorkspaceEntry };
  "patch__v1_clean_rooms_roomId_": { request: CleanRoomUpdateRequest; response: CleanRoom };
  "patch__v1_compute_pools_id_": { request: ComputePoolUpdateRequest; response: ComputePool };
  "patch__v1_dashboards_id_": { request: DashboardRenameRequest; response: DashboardVersion };
  "patch__v1_database_connections_id_": { request: DatabaseConnectionUpdateRequest; response: DatabaseConnection };
  "patch__v1_declarative_pipelines_id_": { request: DeclarativePipelineRequest; response: DeclarativePipeline };
  "patch__v1_files_id_comment_threads_threadId_comments_commentId_": { request: CommentRequest; response: CommentThread };
  "patch__v1_git_credentials_id_": { request: GitCredentialUpdateRequest; response: GitCredential };
  "patch__v1_ideas_id_": { request: IdeaUpdate; response: Idea };
  "patch__v1_metastore": { request: MetastoreUpdateRequest; response: Metastore };
  "patch__v1_notebooks_id_comment_threads_threadId_comments_commentId_": { request: CommentRequest; response: CommentThread };
  "patch__v1_objects_id_comment_threads_threadId_comments_commentId_": { request: CommentRequest; response: CommentThread };
  "patch__v1_ontology_functions_id_": { request: OntologyFunctionLifecycleRequest; response: OntologyFunction };
  "patch__v1_queries_id_comment_threads_threadId_comments_commentId_": { request: CommentRequest; response: CommentThread };
  "patch__v1_skills_id_": { request: SkillCommentRequest; response: Skill };
  "patch__v1_volumes_id_": { request: VolumeUpdateRequest; response: Volume };
  "patch__v1_workspace_users_id_": { request: WorkspaceUserChange; response: WorkspaceUser };
  "patch_v1_conversations_id": { request: ConversationPatch; response: Conversation };
  "post__v1_access_tokens": { request: AccessTokenCreate; response: AccessTokenCreated };
  "post__v1_account_workspaces": { request: AccountWorkspaceRequest; response: AccountWorkspace };
  "post__v1_action_definitions": { request: ActionDefinitionRequest; response: ActionDefinition };
  "post__v1_action_definitions_id_lifecycle": { request: ActionLifecycleCommand; response: ActionDefinition };
  "post__v1_action_effects_id_resend": { request: undefined; response: ActionEffectReceipt };
  "post__v1_action_invocations": { request: ActionInvocationRequest; response: ActionInvocation };
  "post__v1_action_proposals": { request: ActionProposalRequest; response: ActionProposal };
  "post__v1_action_proposals_id_approval": { request: ApprovalRequest; response: Approval };
  "post__v1_action_proposals_id_lifecycle": { request: ProposalLifecycleCommand; response: ActionProposal };
  "post__v1_agents": { request: TessAgentSpec; response: TessAgentVersion };
  "post__v1_agents__id__versions": { request: TessAgentSpec; response: TessAgentVersion };
  "post__v1_agents_id_invocations": { request: AgentRequest; response: TessInvocation };
  "post__v1_ai_gateway_anthropic_v1_messages": { request: unknown; response: unknown };
  "post__v1_ai_gateway_codex_v1_responses": { request: unknown; response: unknown };
  "post__v1_ai_gateway_external_models": { request: ModelRequest; response: GatewayModelCreated };
  "post__v1_ai_gateway_models": { request: GatewayModelRequest; response: GatewayModelCreated };
  "post__v1_ai_search_endpoints": { request: AiSearchEndpointCreateRequest; response: AiSearchEndpoint };
  "post__v1_ai_search_endpoints_id_query": { request: AiSearchEndpointQueryRequest; response: SemanticSearch };
  "post__v1_ai_usage_connections": { request: AiUsageConnectionRequest; response: AiUsageConnection };
  "post__v1_ai_usage_connections_id_test": { request: ODataTestRequest; response: AiUsageConnectionTest };
  "post__v1_alerts": { request: AlertRequest; response: Alert };
  "post__v1_alerts_id_comment_threads": { request: CommentThreadRequest; response: CommentThread };
  "post__v1_alerts_id_comment_threads_threadId_comments": { request: CommentRequest; response: CommentThread };
  "post__v1_alerts_id_comment_threads_threadId_reopen": { request: undefined; response: CommentThread };
  "post__v1_alerts_id_comment_threads_threadId_resolve": { request: undefined; response: CommentThread };
  "post__v1_alerts_id_evaluations": { request: AlertCommand; response: AlertHistory };
  "post__v1_alerts_id_pause": { request: AlertCommand; response: Alert };
  "post__v1_alerts_id_resume": { request: AlertCommand; response: Alert };
  "post__v1_alerts_id_versions_version_restore": { request: AlertCommand; response: Alert };
  "post__v1_alerts_preview": { request: AlertPreviewRequest; response: Run };
  "post__v1_alerts_test": { request: AlertConditionTest; response: AlertConditionResult };
  "post__v1_analyses": { request: AnalysisDraftRequest; response: ApplicationVersion };
  "post__v1_analyses_id_publish": { request: undefined; response: ApplicationVersion };
  "post__v1_apps": { request: AppDraftRequest; response: ApplicationVersion };
  "post__v1_apps_id_draft": { request: AppDraftRequest; response: ApplicationVersion };
  "post__v1_apps_id_publish": { request: undefined; response: ApplicationVersion };
  "post__v1_apps_id_widgets_widgetId_executions": { request: WorkshopFunctionRunRequest; response: OntologyFunctionExecution };
  "post__v1_apps_id_widgets_widgetId_proposals": { request: WorkshopProposalRequest; response: ActionProposal };
  "post__v1_apps_id_widgets_widgetId_read": { request: AppWidgetReadRequest; response: AppWidgetPage };
  "post__v1_apps_id_widgets_widgetId_runs": { request: AppWidgetRunRequest; response: AppWidgetRun };
  "post__v1_assets": { request: AssetRequest; response: WorkspaceAsset };
  "post__v1_assets_id_clone": { request: AssetCloneRequest; response: WorkspaceEntry };
  "post__v1_assets_id_trash": { request: undefined; response: WorkspaceEntry };
  "post__v1_assets_id_versions": { request: VersionRequest; response: Version };
  "post__v1_automate_automations": { request: ObjectAutomationRequest; response: ObjectAutomation };
  "post__v1_automate_automations_id_archive": { request: AutomationCommand; response: ObjectAutomation };
  "post__v1_automate_automations_id_pause": { request: AutomationCommand; response: ObjectAutomation };
  "post__v1_automate_automations_id_restore": { request: AutomationCommand; response: ObjectAutomation };
  "post__v1_automate_automations_id_resume": { request: AutomationCommand; response: ObjectAutomation };
  "post__v1_budgets": { request: UsageBudgetRequest; response: UsageBudget };
  "post__v1_bundles": { request: BundleCreateRequest; response: BundleCreated };
  "post__v1_bundles_id_deploy": { request: BundleDeployRequest; response: BundleDeployment };
  "post__v1_bundles_id_destroy": { request: BundleDestroyRequest; response: BundleDeployment };
  "post__v1_bundles_id_resources": { request: BundleResourceRequest; response: BundleResourceAdded };
  "post__v1_bundles_jobs_id_disconnect": { request: undefined; response: BundleJobLink };
  "post__v1_bundles_jobs_id_yaml": { request: undefined; response: BundleJobYaml };
  "post__v1_catalog_secrets": { request: CatalogSecretRequest; response: CatalogSecret };
  "post__v1_catalogs": { request: CatalogRequest; response: Catalog };
  "post__v1_catalogs_catalog_schemas": { request: CatalogSchemaRequest; response: CatalogSchema };
  "post__v1_catalogs_catalog_schemas_schema_volumes": { request: VolumeRequest; response: Volume };
  "post__v1_checkpoints_access": { request: CheckpointTargetRequest; response: CheckpointRequirement };
  "post__v1_checkpoints_justifications": { request: JustificationRequest; response: Justification };
  "post__v1_checkpoints_rules": { request: CheckpointRuleRequest; response: CheckpointRule };
  "post__v1_clean_rooms": { request: CleanRoomCreateRequest; response: CleanRoom };
  "post__v1_clean_rooms_roomId_accept": { request: undefined; response: CleanRoom };
  "post__v1_clean_rooms_roomId_assets": { request: CleanRoomAssetRequest; response: CleanRoomAsset };
  "post__v1_clean_rooms_roomId_collaborators": { request: CleanRoomInviteRequest; response: CleanRoomCollaborator };
  "post__v1_clean_rooms_roomId_leave": { request: undefined; response: undefined };
  "post__v1_clean_rooms_roomId_notebooks": { request: CleanRoomNotebookCreateRequest; response: CleanRoomNotebook };
  "post__v1_clean_rooms_roomId_notebooks_notebookId_runs": { request: CleanRoomRunRequest; response: CleanRoomRun };
  "post__v1_clean_rooms_roomId_notebooks_notebookId_versions": { request: CleanRoomNotebookVersionRequest; response: CleanRoomNotebook };
  "post__v1_clean_rooms_roomId_notebooks_notebookId_versions_versionNo_reviews": { request: CleanRoomReviewRequest; response: CleanRoomNotebookVersion };
  "post__v1_clean_rooms_roomId_runs_runId_cancel": { request: undefined; response: CleanRoomRun };
  "post__v1_compute_pools": { request: ComputePoolCreateRequest; response: ComputePool };
  "post__v1_compute_pools_id_sql": { request: Uint8Array; response: Uint8Array };
  "post__v1_compute_pools_id_start": { request: undefined; response: ComputePool };
  "post__v1_compute_pools_id_stop": { request: undefined; response: ComputePool };
  "post__v1_connectors": { request: ConnectorRequest; response: ConnectorSpec };
  "post__v1_connectors_id_lifecycle": { request: ConnectorLifecycleCommand; response: ConnectorSpec };
  "post__v1_connectors_id_start": { request: ConnectorStartRequest; response: Run };
  "post__v1_connectors_id_start_objects": { request: ConnectorStartRequest; response: ObjectStorageIngestion };
  "post__v1_conversations": { request: TessConversationRequest; response: Conversation };
  "post__v1_custom_connections": { request: CustomConnectionRequest; response: CustomConnection };
  "post__v1_custom_connections_id_describe": { request: CustomSourceRequest; response: CustomOperation };
  "post__v1_custom_connections_id_ingestions": { request: CustomIngestionRequest; response: CustomOperation };
  "post__v1_custom_connections_id_test": { request: ODataTestRequest; response: CustomOperation };
  "post__v1_custom_connectors": { request: CustomConnectorRequest; response: CustomConnector };
  "post__v1_custom_connectors_presets_dicomweb": { request: ODataTestRequest; response: CustomConnector };
  "post__v1_custom_connectors_presets_fhir_r4": { request: ODataTestRequest; response: CustomConnector };
  "post__v1_custom_connectors_presets_hl7_v2": { request: ODataTestRequest; response: CustomConnector };
  "post__v1_custom_connectors_presets_kafka": { request: ODataTestRequest; response: CustomConnector };
  "post__v1_custom_schedules": { request: CustomScheduleRequest; response: CustomSchedule };
  "post__v1_custom_schedules_id_pause": { request: ODataTestRequest; response: CustomSchedule };
  "post__v1_custom_schedules_id_resume": { request: ODataTestRequest; response: CustomSchedule };
  "post__v1_dashboards": { request: DashboardDraftRequest; response: DashboardVersion };
  "post__v1_dashboards_id_discard": { request: undefined; response: DashboardVersion };
  "post__v1_dashboards_id_draft": { request: DashboardDraftRequest; response: DashboardVersion };
  "post__v1_dashboards_id_publish": { request: undefined; response: DashboardVersion };
  "post__v1_dashboards_id_schedules": { request: DashboardScheduleRequest; response: DashboardSchedule };
  "post__v1_dashboards_id_schedules_pause": { request: DashboardScheduleCommand; response: DashboardSchedule };
  "post__v1_dashboards_id_schedules_resume": { request: DashboardScheduleCommand; response: DashboardSchedule };
  "post__v1_dashboards_id_schedules_subscribe": { request: DashboardScheduleCommand; response: DashboardSchedule };
  "post__v1_dashboards_id_schedules_unsubscribe": { request: DashboardScheduleCommand; response: DashboardSchedule };
  "post__v1_dashboards_id_unpublish": { request: undefined; response: DashboardVersion };
  "post__v1_dashboards_id_widgets_widgetId_read": { request: AppWidgetReadRequest; response: DashboardWidgetPage };
  "post__v1_dashboards_id_widgets_widgetId_runs": { request: AppWidgetRunRequest; response: AppWidgetRun };
  "post__v1_data_classification_catalogs": { request: DataClassificationBatchRequest; response: DataClassificationCatalogPage };
  "post__v1_data_classification_classifiers": { request: DataClassifierRequest; response: DataClassifier };
  "post__v1_data_classification_classifiers_preview": { request: DataClassifierRequest; response: DataClassifierPreview };
  "post__v1_data_classification_detections_id_exclude": { request: undefined; response: DataClassificationDetection };
  "post__v1_data_classification_scans": { request: DataClassificationScanRequest; response: DataClassificationScan };
  "post__v1_data_quality_health": { request: QualityHealthRequest; response: QualityHealthResponse };
  "post__v1_data_quality_incidents_tableId_assign": { request: undefined; response: QualityIncident };
  "post__v1_data_quality_incidents_tableId_dismiss": { request: undefined; response: QualityIncident };
  "post__v1_data_quality_tables_fullName_monitor": { request: QualityProfileMonitorRequest; response: QualityProfileMonitor };
  "post__v1_data_quality_tables_fullName_monitor_refreshes": { request: undefined; response: QualityProfileRefresh };
  "post__v1_database_connections": { request: DatabaseConnectionRequest; response: DatabaseConnection };
  "post__v1_database_connections_id_ingestions": { request: DatabaseIngestionRequest; response: DatabaseOperation };
  "post__v1_database_connections_id_test": { request: DatabaseTestRequest; response: DatabaseOperation };
  "post__v1_database_schedules": { request: DatabaseScheduleRequest; response: DatabaseSchedule };
  "post__v1_database_schedules_id_pause": { request: DatabaseTestRequest; response: DatabaseSchedule };
  "post__v1_database_schedules_id_resume": { request: DatabaseTestRequest; response: DatabaseSchedule };
  "post__v1_declarative_pipelines": { request: DeclarativePipelineRequest; response: DeclarativePipeline };
  "post__v1_declarative_pipelines_id_updates": { request: DeclarativeUpdateRequest; response: DeclarativeUpdate };
  "post__v1_declarative_pipelines_id_updates_updateId_stop": { request: DeclarativeCommand; response: DeclarativeUpdate };
  "post__v1_deletion_requests": { request: DeletionCommand; response: DeletionRequest };
  "post__v1_discover_domains": { request: DiscoverDomainRequest; response: DiscoverDomainItem };
  "post__v1_discover_domains_id_restore": { request: undefined; response: DiscoverDomainItem };
  "post__v1_discover_domains_id_trash": { request: undefined; response: DiscoverDomainItem };
  "post__v1_discover_pages": { request: DiscoverKnowledgePageRequest; response: DiscoverKnowledgePage };
  "post__v1_discover_pages_id_publish": { request: undefined; response: DiscoverKnowledgePage };
  "post__v1_discover_pages_id_trash": { request: undefined; response: DiscoverKnowledgePage };
  "post__v1_discover_pages_id_unpublish": { request: undefined; response: DiscoverKnowledgePage };
  "post__v1_document_agents": { request: DocumentAgentRequest; response: DocumentAgent };
  "post__v1_document_agents_id_commands": { request: DocumentAgentCommand; response: DocumentAgent };
  "post__v1_document_agents_id_versions": { request: DocumentAgentSpec; response: DocumentAgentVersion };
  "post__v1_document_agents_id_versions_version_requests": { request: DocumentAgentInput; response: DocumentAgentReply };
  "post__v1_document_agents_sources_resolve": { request: DocumentAgentSourceRequest; response: DocumentAgentSource };
  "post__v1_document_parsing_jobs": { request: DocumentParsingRequest; response: DocumentParsingJob };
  "post__v1_dropped_tables_id_restore": { request: undefined; response: TableDetail };
  "post__v1_evaluations": { request: EvaluationRequest; response: Evaluation };
  "post__v1_external_locations": { request: ExternalLocationRequest; response: ExternalLocation };
  "post__v1_external_metadata": { request: ExternalMetadataRequest; response: ExternalMetadata };
  "post__v1_external_metadata_name_lineage": { request: ExternalLineageRequest; response: ExternalLineage };
  "post__v1_features": { request: FeatureRequest; response: FeatureDefinition };
  "post__v1_features_id_commands": { request: FeatureCommand; response: FeatureDefinition };
  "post__v1_features_sources_resolve": { request: FeatureSourceRequest; response: FeatureSource };
  "post__v1_feedback": { request: FeedbackRequest; response: Feedback };
  "post__v1_files": { request: FileCreateRequest; response: WorkspaceFile };
  "post__v1_files_id_comment_threads": { request: FileCommentThreadRequest; response: CommentThread };
  "post__v1_files_id_comment_threads_threadId_comments": { request: CommentRequest; response: CommentThread };
  "post__v1_files_id_comment_threads_threadId_reopen": { request: undefined; response: CommentThread };
  "post__v1_files_id_comment_threads_threadId_resolve": { request: undefined; response: CommentThread };
  "post__v1_files_id_executions": { request: FileExecuteRequest; response: FileExecution };
  "post__v1_files_id_executions_executionId_cancel": { request: NotebookAdvanceRequest; response: FileExecution };
  "post__v1_folders": { request: FolderRequest; response: WorkspaceEntry };
  "post__v1_folders_id_import": { request: WorkspaceImportRequest; response: WorkspaceImportResponse };
  "post__v1_foreign_catalogs": { request: ForeignCatalogRequest; response: ForeignCatalog };
  "post__v1_git_credentials": { request: GitCredentialRequest; response: GitCredential };
  "post__v1_git_folders": { request: GitFolderRequest; response: GitFolder };
  "post__v1_git_folders_id_branches": { request: GitBranchCreateRequest; response: GitOperationResult };
  "post__v1_git_folders_id_checkout": { request: GitCheckoutRequest; response: GitOperationResult };
  "post__v1_git_folders_id_commit": { request: GitCommitRequest; response: GitOperationResult };
  "post__v1_git_folders_id_pull": { request: GitPullRequest; response: GitOperationResult };
  "post__v1_git_folders_id_reset": { request: GitResetRequest; response: GitOperationResult };
  "post__v1_governed_tags": { request: GovernedTagRequest; response: GovernedTag };
  "post__v1_hosted_apps": { request: HostedAppCreateRequest; response: HostedApp };
  "post__v1_hosted_apps_name_deployments": { request: HostedAppDeploymentRequest; response: HostedAppDeployment };
  "post__v1_hosted_apps_name_start": { request: undefined; response: HostedApp };
  "post__v1_hosted_apps_name_stop": { request: undefined; response: HostedApp };
  "post__v1_hosted_apps_name_tickets": { request: undefined; response: HostedAppTicket };
  "post__v1_ideas": { request: IdeaRequest; response: Idea };
  "post__v1_import_plans": { request: ImportPlanRequest; response: ImportPlan };
  "post__v1_import_runs": { request: ImportRequest; response: ImportRun };
  "post__v1_ingestion_uploads": { request: IngestionUploadRequest; response: IngestionUpload };
  "post__v1_ingestion_uploads_id_complete": { request: undefined; response: IngestionReceipt };
  "post__v1_ingestions": { request: Uint8Array; response: IngestionReceipt };
  "post__v1_ingestions_id_drift_decision": { request: DriftDecisionRequest; response: IngestionReceipt };
  "post__v1_installation_update_requests": { request: InstallationUpdateRequest; response: InstallationUpdateTicket };
  "post__v1_installation_update_requests_claim": { request: InstallationUpdateClaimRequest; response: InstallationUpdateClaim };
  "post__v1_interface_action_proposals": { request: InterfaceActionProposalRequest; response: ActionProposal };
  "post__v1_internal_engines_id_submit": { request: ExecutionSpec; response: Run };
  "post__v1_internal_policy_check": { request: PolicyCheck; response: PolicyDecision };
  "post__v1_internal_runs_id_commit": { request: SnapshotCommit; response: CommitReceipt };
  "post__v1_internal_runs_id_heartbeat": { request: Lease; response: Lease };
  "post__v1_jobs": { request: JobCreateRequest; response: Job };
  "post__v1_jobs_id_pause": { request: JobCommand; response: Job };
  "post__v1_jobs_id_resume": { request: JobCommand; response: Job };
  "post__v1_jobs_id_runs": { request: JobRunStartRequest; response: JobRun };
  "post__v1_jobs_id_runs_runId_cancel": { request: JobCommand; response: JobRun };
  "post__v1_jobs_id_runs_runId_repair": { request: JobRunRepairRequest; response: JobRun };
  "post__v1_lakebase_cdf_feeds": { request: LakebaseCdfFeedCreateRequest; response: LakebaseCdfFeed };
  "post__v1_lakebase_cdf_feeds_id_disable": { request: undefined; response: LakebaseCdfFeed };
  "post__v1_lakebase_projects": { request: LakebaseProjectCreateRequest; response: LakebaseProject };
  "post__v1_lakebase_projects_id_branches": { request: LakebaseBranchCreateRequest; response: LakebaseBranch };
  "post__v1_lakebase_projects_id_branches_branchId_reset": { request: undefined; response: LakebaseBranch };
  "post__v1_lakebase_projects_id_branches_branchId_start": { request: undefined; response: LakebaseBranch };
  "post__v1_lakebase_projects_id_branches_branchId_suspend": { request: undefined; response: LakebaseBranch };
  "post__v1_lakebase_projects_id_credentials": { request: LakebaseCredentialRequest; response: LakebaseCredential };
  "post__v1_lakebase_projects_id_data_api_disable": { request: undefined; response: LakebaseProject };
  "post__v1_lakebase_projects_id_data_api_enable": { request: undefined; response: LakebaseProject };
  "post__v1_lakebase_projects_id_start": { request: undefined; response: LakebaseProject };
  "post__v1_lakebase_projects_id_statements": { request: LakebaseStatementRequest; response: LakebaseStatementResult };
  "post__v1_lakebase_projects_id_suspend": { request: undefined; response: LakebaseProject };
  "post__v1_lakebase_projects_id_tables_schema_name_rows": { request: LakebaseRowWriteRequest; response: LakebaseRowWriteResult };
  "post__v1_managed_connectors_id_prepare": { request: ODataTestRequest; response: CustomConnector };
  "post__v1_map_drawings": { request: MapDrawingRequest; response: MapDrawing };
  "post__v1_map_regions": { request: MapRegionRequest; response: MapRegion };
  "post__v1_map_regions_id_chunks": { request: MapRegionChunk; response: MapRegion };
  "post__v1_map_regions_id_complete": { request: undefined; response: MapRegion };
  "post__v1_marketplace_access_id_approve": { request: undefined; response: MarketplaceAccess };
  "post__v1_marketplace_access_id_cancel": { request: undefined; response: MarketplaceAccess };
  "post__v1_marketplace_access_id_reject": { request: undefined; response: MarketplaceAccess };
  "post__v1_marketplace_access_id_restore": { request: undefined; response: MarketplaceAccess };
  "post__v1_marketplace_access_id_revoke": { request: undefined; response: MarketplaceAccess };
  "post__v1_marketplace_access_id_uninstall": { request: undefined; response: MarketplaceAccess };
  "post__v1_marketplace_listings": { request: MarketplaceListingRequest; response: MarketplaceListing };
  "post__v1_marketplace_listings_id_access": { request: MarketplaceAccessRequest; response: MarketplaceAccess };
  "post__v1_marketplace_listings_id_publish": { request: undefined; response: MarketplaceListing };
  "post__v1_marketplace_listings_id_unpublish": { request: undefined; response: MarketplaceListing };
  "post__v1_marketplace_providers": { request: MarketplaceProviderRequest; response: MarketplaceProvider };
  "post__v1_marking_categories": { request: MarkingCategoryRequest; response: MarkingCategory };
  "post__v1_markings": { request: MarkingRequest; response: Marking };
  "post__v1_markings_resources_dataset_id_markingId_remove": { request: MarkingRemoveRequest; response: MarkingApplied };
  "post__v1_memories": { request: MemoryRequest; response: Memory };
  "post__v1_memories_id_approve": { request: MemoryDecisionRequest; response: Memory };
  "post__v1_memories_id_forget": { request: DeletionCommand; response: MemoryForgetReceipt };
  "post__v1_memories_id_reject": { request: MemoryDecisionRequest; response: Memory };
  "post__v1_memories_recall": { request: MemoryRecallRequest; response: MemoryPage };
  "post__v1_metric_views": { request: MetricViewRequest; response: MetricView };
  "post__v1_metric_views_id_publish": { request: undefined; response: MetricView };
  "post__v1_metric_views_id_restore": { request: undefined; response: MetricView };
  "post__v1_metric_views_preview": { request: MetricViewPreviewRequest; response: Run };
  "post__v1_migration_projects": { request: SqlMigrationProjectRequest; response: SqlMigrationProject };
  "post__v1_migration_projects_id_analyses": { request: SqlMigrationAnalyze; response: SqlMigrationReport };
  "post__v1_migration_projects_id_restore": { request: undefined; response: SqlMigrationProject };
  "post__v1_migration_projects_id_sources": { request: SqlMigrationUpload; response: SqlMigrationSource };
  "post__v1_migration_projects_id_trash": { request: undefined; response: SqlMigrationProject };
  "post__v1_model_endpoints_id_invocations": { request: ModelPredictionRequest; response: ModelPredictionResult };
  "post__v1_models": { request: ModelRequest; response: Model };
  "post__v1_models_id_versions": { request: ModelRequest; response: Model };
  "post__v1_notebooks": { request: NotebookCreateRequest; response: NotebookDocument };
  "post__v1_notebooks_id_comment_threads": { request: CommentThreadRequest; response: CommentThread };
  "post__v1_notebooks_id_comment_threads_threadId_comments": { request: CommentRequest; response: CommentThread };
  "post__v1_notebooks_id_comment_threads_threadId_reopen": { request: undefined; response: CommentThread };
  "post__v1_notebooks_id_comment_threads_threadId_resolve": { request: undefined; response: CommentThread };
  "post__v1_notebooks_id_executions": { request: NotebookExecuteRequest; response: NotebookExecution };
  "post__v1_notebooks_id_executions_executionId_advance": { request: NotebookAdvanceRequest; response: NotebookExecution };
  "post__v1_notebooks_id_presence": { request: PresenceRequest; response: PresenceList };
  "post__v1_notification_deliveries": { request: NotificationDeliveryRequest; response: NotificationDelivery };
  "post__v1_notification_destinations": { request: NotificationDestinationCreate; response: NotificationDestination };
  "post__v1_notification_destinations_id_test": { request: undefined; response: NotificationDelivery };
  "post__v1_object_exploration_folders": { request: ObjectExplorationFolderRequest; response: ObjectExplorationFolder };
  "post__v1_object_explorations": { request: ObjectExplorationRequest; response: ObjectExploration };
  "post__v1_object_interfaces": { request: ObjectInterfaceRequest; response: ObjectInterface };
  "post__v1_object_interfaces_id_lifecycle": { request: InterfaceLifecycleCommand; response: ObjectInterface };
  "post__v1_object_interfaces_id_query": { request: InterfaceQueryRequest; response: InterfaceObjectPage };
  "post__v1_object_interfaces_id_versions": { request: ObjectInterfaceRequest; response: ObjectInterface };
  "post__v1_object_storage_connections": { request: ObjectStorageConnectionRequest; response: ObjectStorageConnection };
  "post__v1_object_storage_connections_id_fetch": { request: ObjectStorageFetchRequest; response: ObjectStorageOperation };
  "post__v1_object_storage_connections_id_ingest": { request: ObjectStorageIngestRequest; response: ObjectStorageIngestion };
  "post__v1_object_storage_connections_id_list": { request: ObjectStorageListRequest; response: ObjectStorageOperation };
  "post__v1_object_storage_connections_id_test": { request: ObjectStorageTestRequest; response: ObjectStorageOperation };
  "post__v1_object_storage_schedules": { request: ObjectStorageScheduleRequest; response: ObjectStorageSchedule };
  "post__v1_object_storage_schedules_id_pause": { request: ObjectStorageTestRequest; response: ObjectStorageSchedule };
  "post__v1_object_storage_schedules_id_resume": { request: ObjectStorageTestRequest; response: ObjectStorageSchedule };
  "post__v1_object_type_groups": { request: ObjectTypeGroupRequest; response: ObjectTypeGroup };
  "post__v1_object_types": { request: ObjectTypeRequest; response: ObjectTypeVersion };
  "post__v1_object_types_id_sync": { request: undefined; response: ObjectTypeVersion };
  "post__v1_object_types_id_versions": { request: ObjectTypeRequest; response: ObjectTypeVersion };
  "post__v1_object_types_id_view_layout_versions": { request: ObjectViewLayoutRequest; response: ObjectViewLayout };
  "post__v1_object_types_id_writeback": { request: ObjectWritebackRequest; response: ObjectTypeVersion };
  "post__v1_objects_aggregate": { request: AnalysisAggregateQuery; response: ObjectAggregateResult };
  "post__v1_objects_around": { request: ObjectAroundRequest; response: ObjectAroundResult };
  "post__v1_objects_geo": { request: ObjectGeoRequest; response: ObjectGeoResponse };
  "post__v1_objects_graph": { request: ObjectGraphRequest; response: ObjectGraphResponse };
  "post__v1_objects_id_comment_threads": { request: CommentThreadRequest; response: CommentThread };
  "post__v1_objects_id_comment_threads_threadId_comments": { request: CommentRequest; response: CommentThread };
  "post__v1_objects_id_comment_threads_threadId_reopen": { request: undefined; response: CommentThread };
  "post__v1_objects_id_comment_threads_threadId_resolve": { request: undefined; response: CommentThread };
  "post__v1_objects_id_properties_property_extractions": { request: MediaExtractionRequest; response: MediaExtraction };
  "post__v1_objects_id_time_series_property_query": { request: TimeSeriesQuery; response: TimeSeriesPage };
  "post__v1_objects_path": { request: AnalysisPathQuery; response: ObjectPathResult };
  "post__v1_objects_query": { request: ObjectQuery; response: ObjectPage };
  "post__v1_odata_connections": { request: ODataConnectionRequest; response: ODataConnection };
  "post__v1_odata_connections_id_ingestions": { request: ODataIngestionRequest; response: ODataOperation };
  "post__v1_odata_connections_id_test": { request: ODataTestRequest; response: ODataOperation };
  "post__v1_odata_schedules": { request: ODataScheduleRequest; response: ODataSchedule };
  "post__v1_odata_schedules_id_pause": { request: ODataTestRequest; response: ODataSchedule };
  "post__v1_odata_schedules_id_resume": { request: ODataTestRequest; response: ODataSchedule };
  "post__v1_ontology_branches": { request: OntologyBranchRequest; response: OntologyBranch };
  "post__v1_ontology_branches_id_activity": { request: OntologyBranchCommentRequest; response: OntologyBranchActivity };
  "post__v1_ontology_branches_id_discard": { request: undefined; response: OntologyBranch };
  "post__v1_ontology_branches_id_merge": { request: undefined; response: OntologyBranchMergeReceipt };
  "post__v1_ontology_branches_id_preview": { request: OntologyBranchPreviewRequest; response: OntologyBranchPreview };
  "post__v1_ontology_branches_id_proposal": { request: OntologyBranchProposalRequest; response: OntologyBranch };
  "post__v1_ontology_branches_id_rebase": { request: OntologyBranchRebaseRequest; response: OntologyBranch };
  "post__v1_ontology_branches_id_reviews": { request: OntologyBranchReviewRequest; response: OntologyBranch };
  "post__v1_ontology_functions": { request: OntologyFunctionCreate; response: OntologyFunction };
  "post__v1_ontology_functions_id_executions": { request: OntologyFunctionExecutionRequest; response: OntologyFunctionExecution };
  "post__v1_ontology_functions_id_versions": { request: OntologyFunctionVersionRequest; response: OntologyFunctionVersion };
  "post__v1_ontology_suggestions": { request: OntologySuggestionRequest; response: OntologySuggestion };
  "post__v1_ontology_suggestions_id_cancel": { request: undefined; response: OntologySuggestion };
  "post__v1_open_sharing_providers": { request: OpenSharingProviderImportRequest; response: OpenSharingProvider };
  "post__v1_open_sharing_providers_id_catalogs": { request: OpenSharingCatalogRequest; response: OpenSharingCatalog };
  "post__v1_open_sharing_received_publisher_id_notebooks_alias_clones": { request: OpenSharingNotebookCloneRequest; response: NotebookDocument };
  "post__v1_open_sharing_recipients": { request: OpenSharingRecipientRequest; response: OpenSharingRecipient };
  "post__v1_open_sharing_recipients_id_revoke": { request: OpenSharingRecipientRotateRequest; response: OpenSharingRecipient };
  "post__v1_open_sharing_recipients_id_rotate": { request: OpenSharingRecipientRotateRequest; response: OpenSharingRecipient };
  "post__v1_open_sharing_recipients_oidc": { request: OpenSharingOidcRecipientRequest; response: OpenSharingRecipient };
  "post__v1_open_sharing_recipients_open": { request: OpenSharingOpenRecipientRequest; response: OpenSharingRecipient };
  "post__v1_open_sharing_shares": { request: OpenSharingShareRequest; response: OpenSharingShare };
  "post__v1_open_sharing_shares_id_models": { request: OpenSharingModelAddRequest; response: OpenSharingModelAddResponse };
  "post__v1_open_sharing_shares_id_notebooks": { request: OpenSharingNotebookAddRequest; response: OpenSharingNotebookAddResponse };
  "post__v1_open_sharing_shares_id_volumes": { request: OpenSharingVolumeAddRequest; response: OpenSharingVolumeAddResponse };
  "post__v1_partner_connections": { request: PartnerConnectionRequest; response: PartnerConnectionCreated };
  "post__v1_pipelines": { request: PipelineDraftRequest; response: PipelineVersion };
  "post__v1_pipelines_executions_id_advance": { request: PipelineAdvanceRequest; response: PipelineExecution };
  "post__v1_pipelines_id_executions": { request: PipelineStartRequest; response: PipelineExecution };
  "post__v1_pipelines_id_versions": { request: PipelineDraftRequest; response: PipelineVersion };
  "post__v1_pipelines_id_versions_version_": { request: PipelineDraftRequest; response: PipelineVersion };
  "post__v1_pipelines_id_versions_version_publish": { request: undefined; response: PipelineVersion };
  "post__v1_platform_config_key_revoke": { request: PlatformConfigRevokeRequest; response: PlatformConfigField };
  "post__v1_platform_config_key_rollback": { request: PlatformConfigRollbackRequest; response: PlatformConfigField };
  "post__v1_playground_requests": { request: PlaygroundRequest; response: PlaygroundReply };
  "post__v1_policies": { request: DataPolicyRequest; response: DataPolicy };
  "post__v1_policies_preview_sql": { request: DataPolicyRequest; response: PolicySqlPreview };
  "post__v1_providers": { request: ProviderRequest; response: Provider };
  "post__v1_providers_id_revisions": { request: ProviderRequest; response: Provider };
  "post__v1_providers_id_test": { request: ProviderTestRequest; response: ProviderTestResult };
  "post__v1_queries": { request: QueryRequest; response: Run };
  "post__v1_queries_id_comment_threads": { request: CommentThreadRequest; response: CommentThread };
  "post__v1_queries_id_comment_threads_threadId_comments": { request: CommentRequest; response: CommentThread };
  "post__v1_queries_id_comment_threads_threadId_reopen": { request: undefined; response: CommentThread };
  "post__v1_queries_id_comment_threads_threadId_resolve": { request: undefined; response: CommentThread };
  "post__v1_queries_id_presence": { request: PresenceRequest; response: PresenceList };
  "post__v1_queries_id_versions": { request: SavedQueryRequest; response: SavedQuery };
  "post__v1_queries_id_versions_version_restore": { request: undefined; response: SavedQuery };
  "post__v1_queries_save": { request: SavedQueryRequest; response: SavedQuery };
  "post__v1_query_snippets": { request: QuerySnippetRequest; response: QuerySnippet };
  "post__v1_query_snippets_id_restore": { request: undefined; response: QuerySnippet };
  "post__v1_recents": { request: ActivityRequest; response: ActivityItem };
  "post__v1_registered_models": { request: RegisteredModelRequest; response: RegisteredModel };
  "post__v1_registered_models_id_commands": { request: RegisteredModelCommand; response: RegisteredModel };
  "post__v1_registered_models_id_versions": { request: RegisteredModelVersionRequest; response: RegisteredModelVersion };
  "post__v1_routing_decisions": { request: RoutingRequest; response: RoutingDecision };
  "post__v1_routing_policies": { request: RoutingPolicyRequest; response: RoutingPolicy };
  "post__v1_routing_policies_id_versions": { request: RoutingPolicyRequest; response: RoutingPolicy };
  "post__v1_runs": { request: ExecutionRequest; response: Run };
  "post__v1_runs_id_cancel": { request: CancelRequest; response: RunListingItem };
  "post__v1_secret_scopes": { request: SecretScopeCreateRequest; response: SecretScope };
  "post__v1_semantic_indexes": { request: SemanticIndexRequest; response: SemanticIndex };
  "post__v1_semantic_indexes_id_rebuild": { request: undefined; response: SemanticIndex };
  "post__v1_semantic_searches": { request: SemanticSearchRequest; response: SemanticSearch };
  "post__v1_semantic_searches_id_cancel": { request: undefined; response: SemanticSearch };
  "post__v1_service_principals": { request: ServicePrincipalCreate; response: ServicePrincipal };
  "post__v1_service_principals_id_tokens": { request: AccessTokenCreate; response: AccessTokenCreated };
  "post__v1_shared_properties": { request: SharedPropertyRequest; response: SharedProperty };
  "post__v1_shared_properties_id_versions": { request: SharedPropertyRequest; response: SharedProperty };
  "post__v1_skills": { request: SkillRequest; response: Skill };
  "post__v1_sql_commands": { request: SqlCommandRequest; response: SqlCommandResult };
  "post__v1_storage_credentials": { request: StorageCredentialRequest; response: StorageCredential };
  "post__v1_synced_tables": { request: SyncedTableCreateRequest; response: SyncedTable };
  "post__v1_synced_tables_id_sync": { request: undefined; response: SyncedTable };
  "post__v1_tag_automations": { request: TagAutomationRequest; response: TagAutomation };
  "post__v1_tag_automations_describe": { request: TagAutomationDescribeRequest; response: TagAutomationDraft };
  "post__v1_tag_automations_dry_run": { request: TagAutomationRequest; response: TagAutomationDryRun };
  "post__v1_tag_automations_id_run": { request: undefined; response: TagAutomationRun };
  "post__v1_tess_documents": { request: TessDocumentRequest; response: TessDocument };
  "post__v1_tess_documents_id_versions": { request: TessDocumentRequest; response: TessDocument };
  "post__v1_tracking_experiments": { request: TrackingExperimentRequest; response: TrackingExperiment };
  "post__v1_tracking_experiments_id_commands": { request: TrackingExperimentCommand; response: TrackingExperiment };
  "post__v1_tracking_experiments_id_runs": { request: TrackingRunRequest; response: TrackingRun };
  "post__v1_tracking_forecasts": { request: ForecastRequest; response: ForecastRun };
  "post__v1_tracking_runs_id_artifacts_artifactId_register": { request: TrackingRegisterRequest; response: RegisteredModelVersion };
  "post__v1_tracking_runs_id_commands": { request: TrackingRunCommand; response: TrackingRun };
  "post__v1_tracking_runs_id_log": { request: TrackingBatch; response: TrackingRun };
  "post__v1_trash_id_restore": { request: undefined; response: WorkspaceEntry };
  "post__v1_value_types": { request: ValueTypeRequest; response: ValueType };
  "post__v1_value_types_id_versions": { request: ValueTypeRequest; response: ValueType };
  "post__v1_visual_preparations": { request: VisualPrepRequest; response: VisualPrepRecipe };
  "post__v1_visual_preparations_id_preview": { request: VisualPrepPreviewRequest; response: Run };
  "post__v1_visual_preparations_id_runs": { request: VisualPrepCommand; response: Run };
  "post__v1_visual_preparations_id_runs_runId_lifecycle": { request: VisualPrepHistoryCommand; response: VisualPrepHistoryItem };
  "post__v1_visual_preparations_import": { request: VisualPrepImportRequest; response: VisualPrepRecipe };
  "post__v1_volumes_id_directories": { request: DirectoryRequest; response: VolumeEntry };
  "post__v1_volumes_id_external_operations": { request: ExternalVolumeOperationRequest; response: ExternalVolumeOperation };
  "post__v1_volumes_id_uploads": { request: UploadRequest; response: VolumeUpload };
  "post__v1_volumes_id_uploads_uploadId_complete": { request: UploadCompleteRequest; response: VolumeEntry };
  "post__v1_webhook_deliveries_id_replay": { request: ReplayRequest; response: WebhookDelivery };
  "post__v1_workspace_groups": { request: WorkspaceGroupCreate; response: WorkspaceGroup };
  "post__v1_workspace_invitations": { request: WorkspaceInvitationCreate; response: WorkspaceInvitation };
  "post__v1_workspace_settings_purge": { request: WorkspacePurgeRequest; response: WorkspacePurgeResult };
  "post__v1_workspace_support_access": { request: WorkspaceSupportAccessEnable; response: WorkspaceSupportAccessGrant };
  "post__zerobus_v1_tables_table_insert": { request: ZerobusInsert; response: ZerobusAccepted };
  "post_v1_agent_invocations_id_cancel": { request: TessInvocationCancelRequest; response: TessInvocationReceipt };
  "post_v1_agent_invocations_id_finish_now": { request: TessInvocationFinishNowRequest; response: TessInvocationReceipt };
  "post_v1_conversations_id_cancel": { request: ConversationCancelRequest; response: ConversationCancelReceipt };
  "post_v1_conversations_id_forget": { request: DeletionCommand; response: ConversationForgetReceipt };
  "post_v1_conversations_id_fork": { request: ConversationForkRequest; response: Conversation };
  "post_v1_conversations_id_steps_stepid_approve": { request: ConversationStepRequest; response: Conversation };
  "post_v1_conversations_id_steps_stepid_reject": { request: ConversationStepRequest; response: Conversation };
  "post_v1_evaluation_runs_id_cancel": { request: UserEvaluationCommand; response: UserEvaluationRun };
  "post_v1_evaluation_runs_id_cases_caseId_execute": { request: UserEvaluationCommand; response: UserEvaluationRun };
  "post_v1_evaluation_suites": { request: UserEvaluationSuiteDefinition; response: UserEvaluationSuite };
  "post_v1_evaluation_suites_id_runs": { request: UserEvaluationRunRequest; response: UserEvaluationRun };
  "post_v1_logic_functions": { request: LogicFunctionDefinition; response: LogicFunction };
  "post_v1_logic_functions_id_runs": { request: LogicRunRequest; response: LogicRun };
  "post_v1_logic_functions_id_versions": { request: LogicPublishRequest; response: LogicVersion };
  "post_v1_logic_runs_id_proposals": { request: LogicProposalRequest; response: LogicProposalResult };
  "post_v1_studio_agents": { request: StudioAgentDefinition; response: StudioAgent };
  "post_v1_studio_agents_id_publish": { request: undefined; response: StudioAgentVersion };
  "post_v1_studio_agents_id_sessions": { request: StudioSessionRequest; response: StudioSession };
  "post_v1_studio_agents_id_sessions_sessionid_messages": { request: StudioMessageRequest; response: StudioTurn };
  "post_v1_tess_agents": { request: TessAgentDefinition; response: TessAgent };
  "post_v1_tess_agents_id_benchmark_runs": { request: TessAgentBenchmarkRunRequest; response: TessAgentBenchmarkEvaluation };
  "post_v1_tess_agents_id_benchmarks": { request: TessAgentBenchmarkRequest; response: TessAgentBenchmarkCase };
  "post_v1_tess_agents_id_conversations": { request: TessAgentConversationRequest; response: TessAgentConversation };
  "post_v1_tess_agents_id_conversations_conversationId_messages": { request: TessAgentMessageRequest; response: TessAgentMessage };
  "post_v1_tess_agents_id_conversations_conversationid_forget": { request: undefined; response: TessAgentConversationForgetReceipt };
  "post_v1_tess_automation_describe": { request: TessAutomationDescribeRequest; response: TessAssistantResponse };
  "post_v1_tess_catalog_ask": { request: TessCatalogAskRequest; response: TessAssistantResponse };
  "post_v1_tess_catalog_describe": { request: TessCatalogDescribeRequest; response: TessAssistantResponse };
  "post_v1_tess_dashboard_widget": { request: TessDashboardWidgetRequest; response: TessAssistantResponse };
  "post_v1_tess_mcp_calls_id_approve": { request: TessMcpCallDecisionRequest; response: TessMcpCall };
  "post_v1_tess_mcp_calls_id_cancel": { request: TessMcpCallDecisionRequest; response: TessMcpCall };
  "post_v1_tess_mcp_calls_id_reconcile": { request: TessMcpReconcileRequest; response: TessMcpCall };
  "post_v1_tess_mcp_calls_id_reject": { request: TessMcpCallDecisionRequest; response: TessMcpCall };
  "post_v1_tess_mcp_servers": { request: TessMcpServerRequest; response: TessMcpServer };
  "post_v1_tess_mcp_servers_id_sync": { request: TessMcpCallDecisionRequest; response: TessMcpServerDetail };
  "post_v1_tess_notebook_generate": { request: TessNotebookGenerateRequest; response: TessAssistantResponse };
  "post_v1_tess_sql_explain": { request: TessSqlExplainRequest; response: TessAssistantResponse };
  "post_v1_tess_sql_fix": { request: TessSqlFixRequest; response: TessAssistantResponse };
  "post_v1_tess_sql_generate": { request: TessSqlGenerateRequest; response: TessAssistantResponse };
  "put__v1_access_request_destinations_kind_id_": { request: AccessRequestDestinationsRequest; response: AccessRequestDestinations };
  "put__v1_account_features": { request: AccountFeatureRequest; response: AccountFeatures };
  "put__v1_account_roles_role_members_subjectId_": { request: undefined; response: AccountRoleAssignment };
  "put__v1_account_workspaces_id_admins_subjectId_": { request: undefined; response: AccountWorkspaceAdmin };
  "put__v1_action_definitions_id_location": { request: ActionLocationRequest; response: ActionLocation };
  "put__v1_analyses_id_draft": { request: AnalysisDraftRequest; response: ApplicationVersion };
  "put__v1_budgets_id_": { request: UsageBudgetRequest; response: UsageBudget };
  "put__v1_catalogs_catalog_": { request: NamespaceMetadataRequest; response: Catalog };
  "put__v1_catalogs_catalog_data_classification": { request: DataClassificationConfigRequest; response: DataClassificationConfig };
  "put__v1_catalogs_catalog_schemas_schema_": { request: NamespaceMetadataRequest; response: CatalogSchema };
  "put__v1_catalogs_catalog_workspaces": { request: CatalogWorkspacesRequest; response: CatalogWorkspaces };
  "put__v1_certification_kind_id_": { request: CertificationRequest; response: ObjectCertification };
  "put__v1_clean_rooms_roomId_assets_assetId_": { request: undefined; response: CleanRoomAsset };
  "put__v1_clean_rooms_roomId_auto_approval": { request: CleanRoomAutoApprovalRequest; response: CleanRoomAutoApproval };
  "put__v1_clean_rooms_roomId_owner": { request: CleanRoomOwnerRequest; response: CleanRoom };
  "put__v1_compute_pools_id_owner": { request: ComputePoolOwnerRequest; response: ComputePool };
  "put__v1_custom_connections_id_oauth_app": { request: ManagedOAuthAppRequest; response: ManagedOAuthStatus };
  "put__v1_dashboards_id_schedules": { request: DashboardScheduleRequest; response: DashboardSchedule };
  "put__v1_dashboards_id_tags": { request: AssetTagsRequest; response: AssetTags };
  "put__v1_data_classification_auto_tagging_classKey_": { request: DataClassificationAutoTaggingRequest; response: DataClassificationAutoTagging };
  "put__v1_data_classification_classifiers_id_": { request: DataClassifierRequest; response: DataClassifier };
  "put__v1_data_classification_detections_id_review": { request: DataClassificationReviewRequest; response: DataClassificationDetection };
  "put__v1_data_classification_settings": { request: DataClassificationSettingsRequest; response: DataClassificationSettings };
  "put__v1_data_quality_catalogs_catalog_schemas": { request: QualityBatchRequest; response: QualityBatchResult };
  "put__v1_data_quality_schemas_fullName_": { request: QualitySchemaMonitorRequest; response: QualitySchemaMonitor };
  "put__v1_data_quality_tables_fullName_monitor": { request: QualityProfileMonitorRequest; response: QualityProfileMonitor };
  "put__v1_database_connections_id_password": { request: DatabaseConnectionPasswordRequest; response: DatabaseConnection };
  "put__v1_discover_domains_id_": { request: DiscoverDomainRequest; response: DiscoverDomainItem };
  "put__v1_discover_pages_id_": { request: DiscoverKnowledgePageRequest; response: DiscoverKnowledgePage };
  "put__v1_discover_settings": { request: DiscoverSettingsRequest; response: DiscoverSettings };
  "put__v1_favorites_kind_id_": { request: undefined; response: ActivityItem };
  "put__v1_files_id_": { request: FileSaveRequest; response: WorkspaceFile };
  "put__v1_functions_catalog_schema_function_": { request: FunctionRequest; response: Function };
  "put__v1_governed_tags_id_": { request: GovernedTagRequest; response: GovernedTag };
  "put__v1_group_nesting_parent_child_": { request: undefined; response: GroupNesting };
  "put__v1_hosted_apps_name_resources": { request: HostedAppResourcesRequest; response: HostedAppResourcePage };
  "put__v1_hosted_apps_name_user_authorization": { request: HostedAppUserAuthorizationRequest; response: HostedAppUserAuthorization };
  "put__v1_hosted_apps_name_user_authorization_consent": { request: HostedAppUserConsentRequest; response: HostedAppUserAuthorization };
  "put__v1_ideas_id_vote": { request: IdeaVoteCommand; response: Idea };
  "put__v1_ingestion_uploads_id_chunks_offset_": { request: Uint8Array; response: IngestionUpload };
  "put__v1_jobs_id_": { request: JobCreateRequest; response: Job };
  "put__v1_map_drawings_id_": { request: MapDrawingRequest; response: MapDrawing };
  "put__v1_marketplace_listings_id_": { request: MarketplaceListingRequest; response: MarketplaceListing };
  "put__v1_marketplace_providers_id_": { request: MarketplaceProviderRequest; response: MarketplaceProvider };
  "put__v1_markings_id_members": { request: MarkingMemberRequest; response: MarkingOk };
  "put__v1_markings_resources_dataset_id_markingId_": { request: undefined; response: MarkingApplied };
  "put__v1_metric_views_id_": { request: MetricViewRequest; response: MetricView };
  "put__v1_migration_projects_id_": { request: SqlMigrationProjectRequest; response: SqlMigrationProject };
  "put__v1_notebooks_id_": { request: NotebookSaveRequest; response: NotebookDocument };
  "put__v1_notification_destinations_id_": { request: NotificationDestinationUpdate; response: NotificationDestination };
  "put__v1_object_exploration_folders_id_": { request: ObjectExplorationFolderRequest; response: ObjectExplorationFolder };
  "put__v1_object_explorations_id_": { request: ObjectExplorationRequest; response: ObjectExploration };
  "put__v1_odata_connections_id_password": { request: ODataConnectionPasswordRequest; response: ODataConnection };
  "put__v1_ontology_branches_id_resources_kind_resourceId_": { request: OntologyBranchDraft; response: OntologyBranchResource };
  "put__v1_ontology_branches_id_settings": { request: OntologyBranchSettingsRequest; response: OntologyBranch };
  "put__v1_ontology_functions_id_draft": { request: OntologyFunctionDraft; response: OntologyFunctionDraftState };
  "put__v1_open_sharing_providers_id_profile": { request: OpenSharingProviderProfileRequest; response: OpenSharingProvider };
  "put__v1_open_sharing_recipients_id_": { request: OpenSharingRecipientRequest; response: OpenSharingRecipient };
  "put__v1_open_sharing_recipients_id_oidc_policy": { request: OpenSharingOidcPolicyRequest; response: OpenSharingOidcPolicy };
  "put__v1_open_sharing_shares_id_": { request: OpenSharingShareRequest; response: OpenSharingShare };
  "put__v1_open_sharing_shares_id_delivery": { request: OpenSharingDeliveryRequest; response: OpenSharingDelivery };
  "put__v1_permissions_kind_id_": { request: PermissionsRequest; response: ItemPermissions };
  "put__v1_platform_config_key_": { request: PlatformConfigSetRequest; response: PlatformConfigField };
  "put__v1_policies_id_": { request: DataPolicyRequest; response: DataPolicy };
  "put__v1_preferences": { request: PreferencesRequest; response: Preferences };
  "put__v1_queries_id_tags": { request: AssetTagsRequest; response: AssetTags };
  "put__v1_query_snippets_id_": { request: QuerySnippetRequest; response: QuerySnippet };
  "put__v1_secret_scopes_scopeId_keys_key_": { request: SecretScopeKeyRequest; response: SecretScopeKeyResult };
  "put__v1_skills_id_files": { request: SkillFilesRequest; response: Skill };
  "put__v1_tables_catalog_schema_table_": { request: TableMetadataRequest; response: TableDetail };
  "put__v1_tables_catalog_schema_table_columns_column_": { request: TableColumnMetadataRequest; response: TableColumnMetadata };
  "put__v1_tag_automations_id_": { request: TagAutomationRequest; response: TagAutomation };
  "put__v1_tags_kind_id_": { request: ObjectTagsRequest; response: ObjectTags };
  "put__v1_visual_preparations_id_": { request: VisualPrepRequest; response: VisualPrepRecipe };
  "put__v1_volumes_id_uploads_uploadId_parts_partNumber_": { request: Uint8Array; response: VolumeUpload };
  "put__v1_workspace_groups_id_members_subjectId_": { request: undefined; response: WorkspaceGroup };
  "put__v1_workspace_settings": { request: WorkspaceSettingsRequest; response: WorkspaceSettings };
  "put_v1_conversations_id_messages_messageid_feedback": { request: MessageFeedbackRequest; response: Conversation };
  "put_v1_evaluation_suites_id": { request: UserEvaluationSuiteDefinition; response: UserEvaluationSuite };
  "put_v1_logic_functions_id": { request: LogicFunctionDefinition; response: LogicFunction };
  "put_v1_studio_agents_id": { request: StudioAgentDefinition; response: StudioAgent };
  "put_v1_tess_agents_id": { request: TessAgentDefinition; response: TessAgent };
  "put_v1_tess_agents_id_conversations_conversationId_messages_messageId_feedback": { request: TessAgentFeedbackRequest; response: TessAgentMessage };
  "put_v1_tess_capabilities": { request: TessCapabilityActivationRequest; response: TessCapabilityActivation };
  "put_v1_tess_connector_settings_provider_app": { request: TessConnectorAppRequest; response: TessConnectorSetting };
  "put_v1_tess_connector_settings_provider_enabled": { request: TessConnectorEnabledRequest; response: TessConnectorSetting };
  "put_v1_tess_hosted_data_policy": { request: HostedDataPolicyRequest; response: HostedDataPolicy };
  "put_v1_tess_mcp_servers_id_connection": { request: TessMcpCredentialRequest; response: TessMcpConnection };
  "put_v1_tess_mcp_servers_id_credential": { request: TessMcpCredentialRequest; response: TessMcpServerDetail };
  "put_v1_tess_mcp_servers_id_state": { request: TessMcpServerStateRequest; response: TessMcpServerDetail };
  "put_v1_tess_mcp_servers_id_tools_tool_enabled": { request: TessMcpToolEnabledRequest; response: TessMcpTool };
  "put_v1_tess_mcp_servers_id_tools_tool_review": { request: TessMcpToolReviewRequest; response: TessMcpTool };
}
