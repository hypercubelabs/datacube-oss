# Contract dictionary v1

Generated from `contracts/concepts.yaml`. Edit the source to update this page. F0 defines the intended layout. The YAML `storage` field still records the original storage. Names such as `group.collection` describe proposed logical units in PostgreSQL, with references to blobs and snapshots. `local-document` serves only as input for imports. Indexes are derived. An alias shares its canonical concept’s contract and storage.

| Concept | Source | Owner | Contract | Proposed canonical storage | Alias |
|---|---|---|---|---|---|
| dataset | legacy | dados | [DatasetVersion](../../contracts/v1/datacube.schema.json#/$defs/DatasetVersion) | dados.datasets | — |
| dashboard | legacy | aplicacoes | [Application](../../contracts/v1/datacube.schema.json#/$defs/Application) | aplicacoes.applications | application |
| application | legacy | aplicacoes | [Application](../../contracts/v1/datacube.schema.json#/$defs/Application) | aplicacoes.applications | — |
| pipeline | legacy | transformacao | [PipelineVersion](../../contracts/v1/datacube.schema.json#/$defs/PipelineVersion) | transformacao.pipelines | — |
| schedule | legacy | fundacao | [Schedule](../../contracts/v1/datacube.schema.json#/$defs/Schedule) | fundacao.schedules | — |
| execution | legacy | fundacao | [Run](../../contracts/v1/datacube.schema.json#/$defs/Run) | fundacao.runs | — |
| automation | legacy | acoes | [Automation](../../contracts/v1/datacube.schema.json#/$defs/Automation) | acoes.automations | — |
| sql-query | legacy | transformacao | [SavedQuery](../../contracts/v1/datacube.schema.json#/$defs/SavedQuery) | transformacao.queries | — |
| execution-engine | legacy | fundacao | [EngineAdapter](../../contracts/v1/datacube.schema.json#/$defs/EngineAdapter) | fundacao.engines | — |
| query-history | legacy | fundacao | [Run](../../contracts/v1/datacube.schema.json#/$defs/Run) | fundacao.runs | execution |
| notebook | legacy | transformacao | [Notebook](../../contracts/v1/datacube.schema.json#/$defs/Notebook) | transformacao.notebooks | — |
| workspace-file | legacy | fundacao | [WorkspaceFile](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceFile) | fundacao.file_versions | — |
| notebook-version | legacy | transformacao | [NotebookDocument](../../contracts/v1/datacube.schema.json#/$defs/NotebookDocument) | transformacao.notebook_versions | — |
| notebook-execution | legacy | transformacao | [NotebookExecution](../../contracts/v1/datacube.schema.json#/$defs/NotebookExecution) | transformacao.notebook_executions | — |
| file-execution | legacy | transformacao | [FileExecution](../../contracts/v1/datacube.schema.json#/$defs/FileExecution) | transformacao.file_executions | — |
| notebook-output | legacy | transformacao | [NotebookOutput](../../contracts/v1/datacube.schema.json#/$defs/NotebookOutput) | transformacao.notebook_outputs | — |
| conversation | legacy | tess | [Conversation](../../contracts/v1/datacube.schema.json#/$defs/Conversation) | tess.conversations | — |
| agent | legacy | tess | [Agent](../../contracts/v1/datacube.schema.json#/$defs/Agent) | tess.agents | — |
| logic-function | legacy | tess | [LogicFunction](../../contracts/v1/datacube.schema.json#/$defs/LogicFunction) | tess.logic_functions | — |
| tool | legacy | tess | [ToolDefinition](../../contracts/v1/datacube.schema.json#/$defs/ToolDefinition) | tess.tools | — |
| model-catalog | legacy | tess | [Model](../../contracts/v1/datacube.schema.json#/$defs/Model) | tess.models | — |
| model-endpoint | legacy | tess | [ModelEndpoint](../../contracts/v1/datacube.schema.json#/$defs/ModelEndpoint) | tess.endpoints | — |
| registered-model | legacy | tess | [RegisteredModel](../../contracts/v1/datacube.schema.json#/$defs/RegisteredModel) | tess.registered_models | — |
| registered-model-version | legacy | tess | [RegisteredModelVersion](../../contracts/v1/datacube.schema.json#/$defs/RegisteredModelVersion) | tess.registered_model_versions | — |
| registered-model-event | legacy | tess | [RegisteredModelEvent](../../contracts/v1/datacube.schema.json#/$defs/RegisteredModelEvent) | tess.registered_model_events | — |
| registered-model-trace | legacy | tess | [RegisteredModelTrace](../../contracts/v1/datacube.schema.json#/$defs/RegisteredModelTrace) | tess.model_traces | — |
| registered-model-alias | legacy | tess | [RegisteredModel](../../contracts/v1/datacube.schema.json#/$defs/RegisteredModel) | tess.registered_model_aliases | — |
| forecast-run | legacy | tess | [ForecastRun](../../contracts/v1/datacube.schema.json#/$defs/ForecastRun) | tess.forecast_runs | — |
| ml-experiment | legacy | tess | [TrackingExperiment](../../contracts/v1/datacube.schema.json#/$defs/TrackingExperiment) | tess.experiments | — |
| document-agent | legacy | tess | [DocumentAgent](../../contracts/v1/datacube.schema.json#/$defs/DocumentAgent) | tess.document_agents | — |
| document-agent-version | legacy | tess | [DocumentAgentVersion](../../contracts/v1/datacube.schema.json#/$defs/DocumentAgentVersion) | tess.document_agent_versions | — |
| document-agent-trace | legacy | tess | [DocumentAgentTrace](../../contracts/v1/datacube.schema.json#/$defs/DocumentAgentTrace) | tess.document_agent_traces | — |
| feature-definition | legacy | tess | [FeatureDefinition](../../contracts/v1/datacube.schema.json#/$defs/FeatureDefinition) | tess.feature_definitions | — |
| tracking-run | legacy | tess | [TrackingRun](../../contracts/v1/datacube.schema.json#/$defs/TrackingRun) | tess.experiment_runs | — |
| tracking-metric | legacy | tess | [TrackingMetric](../../contracts/v1/datacube.schema.json#/$defs/TrackingMetric) | tess.experiment_metrics | — |
| tracking-artifact | legacy | tess | [TrackingArtifactDetail](../../contracts/v1/datacube.schema.json#/$defs/TrackingArtifactDetail) | tess.experiment_artifacts | — |
| tracking-model-link | legacy | tess | [TrackingModelLink](../../contracts/v1/datacube.schema.json#/$defs/TrackingModelLink) | tess.experiment_model_links | — |
| evaluation | legacy | tess | [UserEvaluationSuite](../../contracts/v1/datacube.schema.json#/$defs/UserEvaluationSuite) | tess.evaluations | — |
| lineage | legacy | dados | [Lineage](../../contracts/v1/datacube.schema.json#/$defs/Lineage) | dados.lineage | — |
| permission | legacy | fundacao | [PolicyDecision](../../contracts/v1/datacube.schema.json#/$defs/PolicyDecision) | fundacao.policies | — |
| workspace-group | legacy | fundacao | [WorkspaceGroup](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceGroup) | fundacao.workspace_groups | — |
| workspace-invitation | legacy | fundacao | [WorkspaceInvitation](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceInvitation) | fundacao.workspace_invitations | — |
| workspace-support-access | legacy | fundacao | [WorkspaceSupportAccess](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceSupportAccess) | fundacao.workspace_support_access | — |
| identity | legacy | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.memberships | — |
| search | legacy | fundacao | [SearchPage](../../contracts/v1/datacube.schema.json#/$defs/SearchPage) | fundacao.search_index | — |
| favorites-recents | legacy | fundacao | [FavoritesRecents](../../contracts/v1/datacube.schema.json#/$defs/FavoritesRecents) | fundacao.user_activity | — |
| discovery | legacy | dados | [Discovery](../../contracts/v1/datacube.schema.json#/$defs/Discovery) | dados.discovery | — |
| compute | legacy | fundacao | [ComputePool](../../contracts/v1/datacube.schema.json#/$defs/ComputePool) | fundacao.compute_pools | — |
| compute-process | legacy | fundacao | [ComputePool](../../contracts/v1/datacube.schema.json#/$defs/ComputePool) | fundacao.compute_processes | — |
| lakebase | legacy | dados | [LakebaseProject](../../contracts/v1/datacube.schema.json#/$defs/LakebaseProject) | dados.lakebase_projects | — |
| hosted-app | legacy | aplicacoes | [HostedApp](../../contracts/v1/datacube.schema.json#/$defs/HostedApp) | aplicacoes.hosted_apps | — |
| version | legacy | fundacao | [Version](../../contracts/v1/datacube.schema.json#/$defs/Version) | fundacao.versions | — |
| ontology-object | legacy | ontologia | [ObjectTypeVersion](../../contracts/v1/datacube.schema.json#/$defs/ObjectTypeVersion) | ontologia.objects | — |
| graph-view | legacy | aplicacoes | [GraphView](../../contracts/v1/datacube.schema.json#/$defs/GraphView) | aplicacoes.graph_views | — |
| preferences | legacy | fundacao | [Preferences](../../contracts/v1/datacube.schema.json#/$defs/Preferences) | fundacao.preferences | — |
| workspace-settings | legacy | fundacao | [WorkspaceSettings](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceSettings) | fundacao.workspace_settings | — |
| idea | legacy | fundacao | [Idea](../../contracts/v1/datacube.schema.json#/$defs/Idea) | fundacao.ideas | — |
| migration-project | legacy | dados | [SqlMigrationProject](../../contracts/v1/datacube.schema.json#/$defs/SqlMigrationProject) | dados.migrations | — |
| migration-source | legacy | dados | [SqlMigrationSource](../../contracts/v1/datacube.schema.json#/$defs/SqlMigrationSource) | dados.migration_sources | — |
| migration-analysis | legacy | dados | [SqlMigrationReport](../../contracts/v1/datacube.schema.json#/$defs/SqlMigrationReport) | dados.migration_analyses | — |
| workspace-asset | legacy | fundacao | [WorkspaceAsset](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceAsset) | fundacao.assets | — |
| local-document | legacy | fundacao | [LocalDocument](../../contracts/v1/datacube.schema.json#/$defs/LocalDocument) | localStorage:databricks.local.v1 | — |
| distribution | legacy | operacao | [Installation](../../contracts/v1/datacube.schema.json#/$defs/Installation) | operacao.installations | — |
| hosted-app-resource | atlas v1 | aplicacoes | [HostedAppResource](../../contracts/v1/datacube.schema.json#/$defs/HostedAppResource) | aplicacoes.hosted_app_resources | — |
| hosted-app-resource-run | atlas v1 | aplicacoes | [HostedAppResource](../../contracts/v1/datacube.schema.json#/$defs/HostedAppResource) | aplicacoes.hosted_app_resource_runs | — |
| hosted-app-volume-upload | atlas v1 | aplicacoes | [HostedAppResource](../../contracts/v1/datacube.schema.json#/$defs/HostedAppResource) | aplicacoes.hosted_app_volume_uploads | — |
| hosted-app-user-consent | atlas v1 | aplicacoes | [HostedAppUserAuthorization](../../contracts/v1/datacube.schema.json#/$defs/HostedAppUserAuthorization) | aplicacoes.hosted_app_user_consents | — |
| hosted-app-user-token | atlas v1 | aplicacoes | [HostedAppUserAuthorization](../../contracts/v1/datacube.schema.json#/$defs/HostedAppUserAuthorization) | aplicacoes.hosted_app_user_tokens | — |
| hosted-app-deployment | atlas v1 | aplicacoes | [HostedAppDeployment](../../contracts/v1/datacube.schema.json#/$defs/HostedAppDeployment) | aplicacoes.hosted_app_deployments | — |
| hosted-app-log | atlas v1 | aplicacoes | [HostedAppLogLine](../../contracts/v1/datacube.schema.json#/$defs/HostedAppLogLine) | aplicacoes.hosted_app_logs | — |
| query-snippet | atlas v1 | transformacao | [QuerySnippet](../../contracts/v1/datacube.schema.json#/$defs/QuerySnippet) | transformacao.query_snippets | — |
| vector-probe | atlas v1 | tess | [VectorProbe](../../contracts/v1/datacube.schema.json#/$defs/VectorProbe) | tess.vector_probes | — |
| conversation-message | atlas v1 | tess | [ConversationMessage](../../contracts/v1/datacube.schema.json#/$defs/ConversationMessage) | tess.conversation_messages | — |
| conversation-context-summary | atlas v1 | tess | [ConversationContextSummary](../../contracts/v1/datacube.schema.json#/$defs/ConversationContextSummary) | tess.conversation_summaries | — |
| message-feedback | atlas v1 | tess | [ConversationMessage](../../contracts/v1/datacube.schema.json#/$defs/ConversationMessage) | tess.message_feedback | — |
| agent-benchmark | atlas v1 | tess | [TessAgentBenchmarkCase](../../contracts/v1/datacube.schema.json#/$defs/TessAgentBenchmarkCase) | tess.agent_benchmark_cases | — |
| agent-benchmark-run | atlas v1 | tess | [TessAgentBenchmarkEvaluation](../../contracts/v1/datacube.schema.json#/$defs/TessAgentBenchmarkEvaluation) | tess.agent_benchmark_runs | — |
| platform-setting | atlas v1 | fundacao | [WorkspaceSettings](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceSettings) | fundacao.platform_settings | — |
| platform-setting-history | atlas v1 | fundacao | [WorkspaceSettings](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceSettings) | fundacao.platform_settings_history | — |
| installation-admin | atlas v1 | fundacao | [WorkspaceSettings](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceSettings) | fundacao.installation_admins | — |
| workspace-registry | atlas v1 | fundacao | [WorkspaceSettings](../../contracts/v1/datacube.schema.json#/$defs/WorkspaceSettings) | fundacao.workspaces | — |
| account-feature | atlas v1 | fundacao | [AccountFeatures](../../contracts/v1/datacube.schema.json#/$defs/AccountFeatures) | fundacao.account_features | — |
| account-feature-history | atlas v1 | fundacao | [AccountFeatureHistory](../../contracts/v1/datacube.schema.json#/$defs/AccountFeatureHistory) | fundacao.account_feature_history | — |
| marketplace-admin | atlas v1 | fundacao | [AccountRoleAssignment](../../contracts/v1/datacube.schema.json#/$defs/AccountRoleAssignment) | fundacao.marketplace_admins | — |
| open-sharing-share | atlas v1 | dados | [OpenSharingShare](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingShare) | dados.open_shares | — |
| open-sharing-recipient | atlas v1 | dados | [OpenSharingRecipient](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingRecipient) | dados.open_share_recipients | — |
| open-sharing-asset | atlas v1 | dados | [OpenSharingAssetRequest](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingAssetRequest) | dados.open_share_assets | — |
| open-sharing-activation | atlas v1 | dados | [OpenSharingActivation](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingActivation) | dados.open_share_recipient_activations | — |
| open-sharing-notebook-snapshot | atlas v1 | transformacao | [OpenSharingNotebookPreview](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingNotebookPreview) | transformacao.open_notebook_snapshots | — |
| open-sharing-notebook | atlas v1 | dados | [OpenSharingShare](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingShare) | dados.open_share_notebooks | — |
| open-sharing-volume | atlas v1 | dados | [OpenSharingVolumeMember](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingVolumeMember) | dados.open_share_volumes | — |
| open-sharing-model | atlas v1 | dados | [OpenSharingModelMember](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingModelMember) | dados.open_share_models | — |
| open-sharing-oidc-policy | atlas v1 | dados | [OpenSharingOidcPolicy](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingOidcPolicy) | dados.open_share_recipient_oidc | — |
| open-sharing-provider | atlas v1 | dados | [OpenSharingProvider](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingProvider) | dados.open_sharing_providers | — |
| open-sharing-catalog | atlas v1 | dados | [OpenSharingCatalog](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingCatalog) | dados.open_sharing_catalogs | — |
| open-sharing-table | atlas v1 | dados | [OpenSharingTable](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingTable) | dados.open_sharing_tables | — |
| open-sharing-assignment | atlas v1 | dados | [OpenSharingDelivery](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingDelivery) | dados.open_share_assignments | — |
| open-sharing-grant | atlas v1 | dados | [OpenSharingDelivery](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingDelivery) | dados.open_share_grants | — |
| open-sharing-binding | atlas v1 | dados | [OpenSharingDelivery](../../contracts/v1/datacube.schema.json#/$defs/OpenSharingDelivery) | dados.open_share_catalog_bindings | — |
| marketplace-provider | atlas v1 | dados | [MarketplaceProvider](../../contracts/v1/datacube.schema.json#/$defs/MarketplaceProvider) | dados.marketplace_providers | — |
| marketplace-listing | atlas v1 | dados | [MarketplaceListing](../../contracts/v1/datacube.schema.json#/$defs/MarketplaceListing) | dados.marketplace_listings | — |
| marketplace-access | atlas v1 | dados | [MarketplaceAccess](../../contracts/v1/datacube.schema.json#/$defs/MarketplaceAccess) | dados.marketplace_access | — |
| marketplace-grant | atlas v1 | dados | [MarketplaceGrant](../../contracts/v1/datacube.schema.json#/$defs/MarketplaceGrant) | dados.marketplace_grants | — |
| evaluation-run | atlas v1 | tess | [UserEvaluationRun](../../contracts/v1/datacube.schema.json#/$defs/UserEvaluationRun) | tess.evaluation_runs | — |
| evaluation-case-run | atlas v1 | tess | [UserEvaluationCaseResult](../../contracts/v1/datacube.schema.json#/$defs/UserEvaluationCaseResult) | tess.evaluation_case_runs | — |
| logic-version | atlas v1 | tess | [LogicVersion](../../contracts/v1/datacube.schema.json#/$defs/LogicVersion) | tess.logic_versions | — |
| logic-run | atlas v1 | tess | [LogicRun](../../contracts/v1/datacube.schema.json#/$defs/LogicRun) | tess.logic_runs | — |
| runtime-version | atlas v1 | fundacao | [RuntimeVersion](../../contracts/v1/datacube.schema.json#/$defs/RuntimeVersion) | fundacao.runtime_versions | — |
| runtime-binding | atlas v1 | fundacao | [RuntimeBinding](../../contracts/v1/datacube.schema.json#/$defs/RuntimeBinding) | fundacao.runtime_bindings | — |
| data-policy | atlas v1 | dados | [DataPolicy](../../contracts/v1/datacube.schema.json#/$defs/DataPolicy) | dados.data_policies | — |
| data-classification | atlas v1 | dados | [DataClassificationConfig](../../contracts/v1/datacube.schema.json#/$defs/DataClassificationConfig) | dados.data_classification_configs | — |
| data-classification-detection | atlas v1 | dados | [DataClassificationDetection](../../contracts/v1/datacube.schema.json#/$defs/DataClassificationDetection) | dados.data_classification_detections | — |
| data-classification-auto-tagging | atlas v1 | dados | [DataClassificationAutoTagging](../../contracts/v1/datacube.schema.json#/$defs/DataClassificationAutoTagging) | dados.data_classification_auto_tagging | — |
| data-classification-scan | atlas v1 | dados | [DataClassificationScan](../../contracts/v1/datacube.schema.json#/$defs/DataClassificationScan) | dados.data_classification_scans | — |
| data-classifier | atlas v1 | dados | [DataClassifier](../../contracts/v1/datacube.schema.json#/$defs/DataClassifier) | dados.data_classifiers | — |
| marking-category | atlas v1 | dados | [MarkingCategory](../../contracts/v1/datacube.schema.json#/$defs/MarkingCategory) | dados.marking_categories | — |
| marking | atlas v1 | dados | [Marking](../../contracts/v1/datacube.schema.json#/$defs/Marking) | dados.markings | — |
| marking-member | atlas v1 | dados | [MarkingMemberRequest](../../contracts/v1/datacube.schema.json#/$defs/MarkingMemberRequest) | dados.marking_members | — |
| resource-marking | atlas v1 | dados | [ResourceMarking](../../contracts/v1/datacube.schema.json#/$defs/ResourceMarking) | dados.resource_markings | — |
| resource-marking-removal | atlas v1 | dados | [MarkingRemoveRequest](../../contracts/v1/datacube.schema.json#/$defs/MarkingRemoveRequest) | dados.resource_marking_removals | — |
| checkpoint-rule | atlas v1 | dados | [CheckpointRule](../../contracts/v1/datacube.schema.json#/$defs/CheckpointRule) | dados.checkpoint_rules | — |
| checkpoint-justification | atlas v1 | dados | [Justification](../../contracts/v1/datacube.schema.json#/$defs/Justification) | dados.checkpoint_justifications | — |
| governed-tag | atlas v1 | dados | [GovernedTag](../../contracts/v1/datacube.schema.json#/$defs/GovernedTag) | dados.governed_tags | — |
| catalog-function | atlas v1 | dados | [Function](../../contracts/v1/datacube.schema.json#/$defs/Function) | dados.function_names | — |
| tag-automation | atlas v1 | dados | [TagAutomation](../../contracts/v1/datacube.schema.json#/$defs/TagAutomation) | dados.tag_automations | — |
| tag-automation-run | atlas v1 | dados | [TagAutomationRun](../../contracts/v1/datacube.schema.json#/$defs/TagAutomationRun) | dados.tag_automation_runs | — |
| group-nesting | atlas v1 | dados | [GroupNesting](../../contracts/v1/datacube.schema.json#/$defs/GroupNesting) | dados.group_nesting | — |
| policy-epoch | atlas v1 | fundacao | [PolicyDecision](../../contracts/v1/datacube.schema.json#/$defs/PolicyDecision) | fundacao.policy_epochs | — |
| object-metadata | atlas v1 | fundacao | [ObjectTags](../../contracts/v1/datacube.schema.json#/$defs/ObjectTags) | fundacao.object_metadata | — |
| feedback | atlas v1 | fundacao | [Feedback](../../contracts/v1/datacube.schema.json#/$defs/Feedback) | fundacao.feedback | — |
| idea-vote | atlas v1 | fundacao | [Idea](../../contracts/v1/datacube.schema.json#/$defs/Idea) | fundacao.idea_votes | — |
| scheduled-job | atlas v1 | transformacao | [Job](../../contracts/v1/datacube.schema.json#/$defs/Job) | jobs.jobs | — |
| scheduled-job-run | atlas v1 | transformacao | [JobRun](../../contracts/v1/datacube.schema.json#/$defs/JobRun) | jobs.job_runs | — |
| scheduled-job-task-attempt | atlas v1 | transformacao | [JobRunTask](../../contracts/v1/datacube.schema.json#/$defs/JobRunTask) | jobs.task_attempts | — |
| scheduled-job-repair | atlas v1 | transformacao | [JobRunRepairRequest](../../contracts/v1/datacube.schema.json#/$defs/JobRunRepairRequest) | jobs.run_repairs | — |
| declarative-pipeline | atlas v1 | transformacao | [DeclarativePipeline](../../contracts/v1/datacube.schema.json#/$defs/DeclarativePipeline) | transformacao.declarative_pipelines | — |
| declarative-update | atlas v1 | transformacao | [DeclarativeUpdate](../../contracts/v1/datacube.schema.json#/$defs/DeclarativeUpdate) | transformacao.declarative_updates | — |
| pipeline-execution | atlas v1 | transformacao | [PipelineExecution](../../contracts/v1/datacube.schema.json#/$defs/PipelineExecution) | transformacao.pipeline_executions | — |
| database-connection | atlas v1 | dados | [DatabaseConnection](../../contracts/v1/datacube.schema.json#/$defs/DatabaseConnection) | dados.database_connections | — |
| database-ingestion | atlas v1 | dados | [DatabaseOperation](../../contracts/v1/datacube.schema.json#/$defs/DatabaseOperation) | dados.database_operations | — |
| database-schedule | atlas v1 | dados | [DatabaseSchedule](../../contracts/v1/datacube.schema.json#/$defs/DatabaseSchedule) | dados.database_schedules | — |
| foreign-catalog | atlas v1 | dados | [ForeignCatalog](../../contracts/v1/datacube.schema.json#/$defs/ForeignCatalog) | dados.foreign_catalogs | — |
| foreign-table | atlas v1 | dados | [ForeignTable](../../contracts/v1/datacube.schema.json#/$defs/ForeignTable) | dados.foreign_tables | — |
| partner-connection | atlas v1 | dados | [PartnerConnection](../../contracts/v1/datacube.schema.json#/$defs/PartnerConnection) | dados.partner_connections | — |
| odata-connection | atlas v1 | dados | [ODataConnection](../../contracts/v1/datacube.schema.json#/$defs/ODataConnection) | dados.odata_connections | — |
| odata-ingestion | atlas v1 | dados | [ODataOperation](../../contracts/v1/datacube.schema.json#/$defs/ODataOperation) | dados.odata_operations | — |
| odata-schedule | atlas v1 | dados | [ODataSchedule](../../contracts/v1/datacube.schema.json#/$defs/ODataSchedule) | dados.odata_schedules | — |
| custom-connector | atlas v1 | dados | [CustomConnector](../../contracts/v1/datacube.schema.json#/$defs/CustomConnector) | dados.custom_connector_definitions | — |
| custom-connection | atlas v1 | dados | [CustomConnection](../../contracts/v1/datacube.schema.json#/$defs/CustomConnection) | dados.custom_connections | — |
| ai-usage-connection | atlas v1 | dados | [AiUsageConnection](../../contracts/v1/datacube.schema.json#/$defs/AiUsageConnection) | dados.ai_usage_connections | — |
| managed-oauth-connection | atlas v1 | dados | [ManagedOAuthStatus](../../contracts/v1/datacube.schema.json#/$defs/ManagedOAuthStatus) | dados.managed_oauth_connections | — |
| managed-oauth-flow | atlas v1 | dados | [ManagedOAuthStart](../../contracts/v1/datacube.schema.json#/$defs/ManagedOAuthStart) | dados.managed_oauth_flows | — |
| custom-ingestion | atlas v1 | dados | [CustomOperation](../../contracts/v1/datacube.schema.json#/$defs/CustomOperation) | dados.custom_operations | — |
| custom-schedule | atlas v1 | dados | [CustomSchedule](../../contracts/v1/datacube.schema.json#/$defs/CustomSchedule) | dados.custom_schedules | — |
| storage-credential | atlas v1 | dados | [StorageCredential](../../contracts/v1/datacube.schema.json#/$defs/StorageCredential) | dados.storage_credentials | — |
| external-location | atlas v1 | dados | [ExternalLocation](../../contracts/v1/datacube.schema.json#/$defs/ExternalLocation) | dados.external_locations | — |
| catalog-secret | atlas v1 | dados | [CatalogSecret](../../contracts/v1/datacube.schema.json#/$defs/CatalogSecret) | dados.catalog_secrets | — |
| skill | atlas v1 | dados | [Skill](../../contracts/v1/datacube.schema.json#/$defs/Skill) | dados.skills | — |
| skill-file | atlas v1 | dados | [SkillFileContent](../../contracts/v1/datacube.schema.json#/$defs/SkillFileContent) | dados.skill_files | — |
| secret-scope | atlas v1 | dados | [SecretScope](../../contracts/v1/datacube.schema.json#/$defs/SecretScope) | dados.secret_scopes | — |
| secret-scope-key | atlas v1 | dados | [SecretScopeKey](../../contracts/v1/datacube.schema.json#/$defs/SecretScopeKey) | dados.secret_scope_keys | — |
| clean-room | atlas v1 | dados | [CleanRoom](../../contracts/v1/datacube.schema.json#/$defs/CleanRoom) | dados.clean_rooms | — |
| clean-room-collaborator | atlas v1 | dados | [CleanRoomCollaborator](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomCollaborator) | dados.clean_room_collaborators | — |
| clean-room-asset | atlas v1 | dados | [CleanRoomAsset](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomAsset) | dados.clean_room_assets | — |
| clean-room-asset-source | atlas v1 | dados | [CleanRoomAssetSource](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomAssetSource) | dados.clean_room_asset_sources | — |
| clean-room-event | atlas v1 | dados | [CleanRoomEvent](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomEvent) | dados.clean_room_events | — |
| clean-room-directory | atlas v1 | dados | [CleanRoomContext](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomContext) | dados.clean_room_directory | — |
| clean-room-notebook | atlas v1 | dados | [CleanRoomNotebook](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomNotebook) | dados.clean_room_notebooks | — |
| clean-room-notebook-version | atlas v1 | dados | [CleanRoomNotebookVersion](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomNotebookVersion) | dados.clean_room_notebook_versions | — |
| clean-room-notebook-review | atlas v1 | dados | [CleanRoomNotebookReview](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomNotebookReview) | dados.clean_room_notebook_reviews | — |
| clean-room-auto-approval | atlas v1 | dados | [CleanRoomAutoApproval](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomAutoApproval) | dados.clean_room_auto_approvals | — |
| clean-room-run | atlas v1 | dados | [CleanRoomRun](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomRun) | dados.clean_room_runs | — |
| clean-room-run-asset | atlas v1 | dados | [CleanRoomRunAsset](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomRunAsset) | dados.clean_room_run_assets | — |
| clean-room-run-output | atlas v1 | dados | [CleanRoomRunOutput](../../contracts/v1/datacube.schema.json#/$defs/CleanRoomRunOutput) | dados.clean_room_run_outputs | — |
| git-folder | atlas v1 | fundacao | [GitFolder](../../contracts/v1/datacube.schema.json#/$defs/GitFolder) | fundacao.git_folders | — |
| git-credential | atlas v1 | fundacao | [GitCredential](../../contracts/v1/datacube.schema.json#/$defs/GitCredential) | fundacao.git_credentials | — |
| bundle-deployment | atlas v1 | fundacao | [BundleDeployment](../../contracts/v1/datacube.schema.json#/$defs/BundleDeployment) | fundacao.bundle_deployments | — |
| metastore | atlas v1 | dados | [Metastore](../../contracts/v1/datacube.schema.json#/$defs/Metastore) | dados.metastores | — |
| external-metadata | atlas v1 | dados | [ExternalMetadata](../../contracts/v1/datacube.schema.json#/$defs/ExternalMetadata) | dados.external_metadata | — |
| external-lineage | atlas v1 | dados | [ExternalLineage](../../contracts/v1/datacube.schema.json#/$defs/ExternalLineage) | dados.external_lineage | — |
| external-volume-operation | atlas v1 | dados | [ExternalVolumeOperation](../../contracts/v1/datacube.schema.json#/$defs/ExternalVolumeOperation) | dados.external_volume_operations | — |
| search-index-generation | atlas v1 | fundacao | [SearchPage](../../contracts/v1/datacube.schema.json#/$defs/SearchPage) | fundacao.search_index_generations | — |
| discover-domain | atlas v1 | dados | [DiscoverDomainItem](../../contracts/v1/datacube.schema.json#/$defs/DiscoverDomainItem) | dados.discover_domains | — |
| discover-settings | atlas v1 | dados | [DiscoverSettings](../../contracts/v1/datacube.schema.json#/$defs/DiscoverSettings) | dados.discover_settings | — |
| discover-knowledge-page | atlas v1 | dados | [DiscoverKnowledgePage](../../contracts/v1/datacube.schema.json#/$defs/DiscoverKnowledgePage) | dados.discover_pages | — |
| data-classification-settings | atlas v1 | dados | [DataClassificationSettings](../../contracts/v1/datacube.schema.json#/$defs/DataClassificationSettings) | dados.data_classification_settings | — |
| object-storage-connection | atlas v1 | dados | [ObjectStorageConnection](../../contracts/v1/datacube.schema.json#/$defs/ObjectStorageConnection) | dados.object_storage_connections | — |
| object-storage-operation | atlas v1 | dados | [ObjectStorageOperation](../../contracts/v1/datacube.schema.json#/$defs/ObjectStorageOperation) | dados.object_storage_operations | — |
| object-storage-ingestion | atlas v1 | dados | [ObjectStorageIngestion](../../contracts/v1/datacube.schema.json#/$defs/ObjectStorageIngestion) | dados.object_storage_ingestions | — |
| object-storage-schedule | atlas v1 | dados | [ObjectStorageSchedule](../../contracts/v1/datacube.schema.json#/$defs/ObjectStorageSchedule) | dados.object_storage_schedules | — |
| connector | atlas v1 | dados | [ConnectorSpec](../../contracts/v1/datacube.schema.json#/$defs/ConnectorSpec) | dados.connectors | — |
| catalog | atlas v1 | dados | [Catalog](../../contracts/v1/datacube.schema.json#/$defs/Catalog) | dados.catalogs | — |
| catalog-schema | atlas v1 | dados | [CatalogSchema](../../contracts/v1/datacube.schema.json#/$defs/CatalogSchema) | dados.schemas | — |
| catalog-alias | atlas v1 | dados | [Catalog](../../contracts/v1/datacube.schema.json#/$defs/Catalog) | dados.catalog_aliases | — |
| catalog-workspace-binding | atlas v1 | dados | [CatalogWorkspaces](../../contracts/v1/datacube.schema.json#/$defs/CatalogWorkspaces) | dados.catalog_workspace_bindings | — |
| volume | atlas v1 | dados | [Volume](../../contracts/v1/datacube.schema.json#/$defs/Volume) | dados.volumes | — |
| volume-entry | atlas v1 | dados | [VolumeEntry](../../contracts/v1/datacube.schema.json#/$defs/VolumeEntry) | dados.volume_entries | — |
| volume-upload | atlas v1 | dados | [VolumeUpload](../../contracts/v1/datacube.schema.json#/$defs/VolumeUpload) | dados.volume_uploads | — |
| ingestion-upload | atlas v1 | dados | [IngestionUpload](../../contracts/v1/datacube.schema.json#/$defs/IngestionUpload) | dados.ingestion_uploads | — |
| volume-upload-part | atlas v1 | dados | [UploadPart](../../contracts/v1/datacube.schema.json#/$defs/UploadPart) | dados.volume_upload_parts | — |
| volume-cleanup | atlas v1 | dados | [Volume](../../contracts/v1/datacube.schema.json#/$defs/Volume) | dados.volume_cleanup | — |
| table | atlas v1 | dados | [TableDetail](../../contracts/v1/datacube.schema.json#/$defs/TableDetail) | dados.table_names | — |
| dropped-table | atlas v1 | dados | [DroppedTable](../../contracts/v1/datacube.schema.json#/$defs/DroppedTable) | dados.dropped_tables | — |
| table-column-metadata | atlas v1 | dados | [TableColumnMetadata](../../contracts/v1/datacube.schema.json#/$defs/TableColumnMetadata) | dados.table_column_metadata | — |
| physical-catalog | atlas v1 | dados | [IcebergBinding](../../contracts/v1/datacube.schema.json#/$defs/IcebergBinding) | dados.physical_bindings | — |
| result | atlas v1 | dados | [ResultPage](../../contracts/v1/datacube.schema.json#/$defs/ResultPage) | dados.results | — |
| import | atlas v1 | dados | [ImportPlan](../../contracts/v1/datacube.schema.json#/$defs/ImportPlan) | dados.imports | — |
| zerobus-batch | atlas v1 | dados | [ZerobusInsert](../../contracts/v1/datacube.schema.json#/$defs/ZerobusInsert) | dados.zerobus_batches | — |
| index | atlas v1 | dados | [IndexDefinition](../../contracts/v1/datacube.schema.json#/$defs/IndexDefinition) | dados.indexes | — |
| row-filter | atlas v1 | dados | [RowFilter](../../contracts/v1/datacube.schema.json#/$defs/RowFilter) | dados.row_filters | — |
| map-region | atlas v1 | aplicacoes | [MapRegion](../../contracts/v1/datacube.schema.json#/$defs/MapRegion) | aplicacoes.map_regions | — |
| map-drawing | atlas v1 | aplicacoes | [MapDrawing](../../contracts/v1/datacube.schema.json#/$defs/MapDrawing) | aplicacoes.map_drawings | — |
| ontology-type-version | atlas v1 | ontologia | [ObjectTypeVersion](../../contracts/v1/datacube.schema.json#/$defs/ObjectTypeVersion) | ontologia.object_type_versions | — |
| action-interface-provenance | atlas v1 | acoes | [ActionProposal](../../contracts/v1/datacube.schema.json#/$defs/ActionProposal) | acoes.interface_proposals | — |
| ontology-interface | atlas v1 | ontologia | [ObjectInterface](../../contracts/v1/datacube.schema.json#/$defs/ObjectInterface) | ontologia.object_interface_versions | — |
| ontology-interface-lifecycle | atlas v1 | ontologia | [ObjectInterface](../../contracts/v1/datacube.schema.json#/$defs/ObjectInterface) | ontologia.object_interface_lifecycle | — |
| ontology-type-group | atlas v1 | ontologia | [ObjectTypeGroup](../../contracts/v1/datacube.schema.json#/$defs/ObjectTypeGroup) | ontologia.object_type_groups | — |
| ontology-relation | atlas v1 | ontologia | [Relation](../../contracts/v1/datacube.schema.json#/$defs/Relation) | ontologia.relations | — |
| ontology-writeback | atlas v1 | ontologia | [ObjectWritebackStatus](../../contracts/v1/datacube.schema.json#/$defs/ObjectWritebackStatus) | ontologia.writeback_targets | — |
| ontology-writeback-entry | atlas v1 | ontologia | [ObjectWritebackStatus](../../contracts/v1/datacube.schema.json#/$defs/ObjectWritebackStatus) | ontologia.writeback_entries | — |
| ontology-writeback-attempt | atlas v1 | ontologia | [ObjectWritebackStatus](../../contracts/v1/datacube.schema.json#/$defs/ObjectWritebackStatus) | ontologia.writeback_attempts | — |
| ontology-time-series-state | atlas v1 | ontologia | [TimeSeriesPage](../../contracts/v1/datacube.schema.json#/$defs/TimeSeriesPage) | ontologia.time_series_state | — |
| ontology-time-series-points | atlas v1 | ontologia | [TimeSeriesPage](../../contracts/v1/datacube.schema.json#/$defs/TimeSeriesPage) | ontologia.time_series_points | — |
| object-view-layout | atlas v1 | aplicacoes | [ObjectViewLayout](../../contracts/v1/datacube.schema.json#/$defs/ObjectViewLayout) | aplicacoes.object_view_layouts | — |
| object-view-layout-version | atlas v1 | aplicacoes | [ObjectViewLayout](../../contracts/v1/datacube.schema.json#/$defs/ObjectViewLayout) | aplicacoes.object_view_layout_versions | — |
| ontology-projection | atlas v1 | ontologia | [ObjectTypeVersion](../../contracts/v1/datacube.schema.json#/$defs/ObjectTypeVersion) | ontologia.projection_runs | — |
| ontology-projection-failure | atlas v1 | ontologia | [ObjectTypeVersion](../../contracts/v1/datacube.schema.json#/$defs/ObjectTypeVersion) | ontologia.projection_failures | — |
| action | atlas v1 | acoes | [ActionDefinition](../../contracts/v1/datacube.schema.json#/$defs/ActionDefinition) | acoes.actions | — |
| action-proposal | atlas v1 | acoes | [ActionProposal](../../contracts/v1/datacube.schema.json#/$defs/ActionProposal) | acoes.proposals | — |
| approval | atlas v1 | acoes | [Approval](../../contracts/v1/datacube.schema.json#/$defs/Approval) | acoes.approvals | — |
| action-invocation | atlas v1 | acoes | [ActionInvocation](../../contracts/v1/datacube.schema.json#/$defs/ActionInvocation) | acoes.invocations | — |
| action-effect-receipt | atlas v1 | acoes | [ActionEffectReceipt](../../contracts/v1/datacube.schema.json#/$defs/ActionEffectReceipt) | acoes.action_effects | — |
| writeback | atlas v1 | acoes | [Writeback](../../contracts/v1/datacube.schema.json#/$defs/Writeback) | acoes.writebacks | — |
| provider | atlas v1 | tess | [Provider](../../contracts/v1/datacube.schema.json#/$defs/Provider) | tess.providers | — |
| model-routing | atlas v1 | tess | [RoutingPolicy](../../contracts/v1/datacube.schema.json#/$defs/RoutingPolicy) | tess.routing_policies | — |
| hosted-data-policy | atlas v1 | tess | [HostedDataPolicy](../../contracts/v1/datacube.schema.json#/$defs/HostedDataPolicy) | tess.hosted_data_policies | — |
| model-invocation | atlas v1 | tess | [ModelInvocation](../../contracts/v1/datacube.schema.json#/$defs/ModelInvocation) | tess.invocations | — |
| gateway-rate-window | atlas v1 | tess | [RoutingPolicy](../../contracts/v1/datacube.schema.json#/$defs/RoutingPolicy) | tess.gateway_rate_windows | — |
| gateway-inference-payload | atlas v1 | tess | [AiGatewayUsagePage](../../contracts/v1/datacube.schema.json#/$defs/AiGatewayUsagePage) | tess.inference_payload | — |
| agent-invocation | atlas v1 | tess | [TessInvocation](../../contracts/v1/datacube.schema.json#/$defs/TessInvocation) | tess.agent_invocations | — |
| agent-invocation-event | atlas v1 | tess | [TessInvocationEvent](../../contracts/v1/datacube.schema.json#/$defs/TessInvocationEvent) | tess.invocation_events | — |
| tess-capability-activation | atlas v1 | tess | [TessCapabilityActivation](../../contracts/v1/datacube.schema.json#/$defs/TessCapabilityActivation) | tess.capability_activations | — |
| tess-capability-proposal | atlas v1 | tess | [TessCapabilityProposal](../../contracts/v1/datacube.schema.json#/$defs/TessCapabilityProposal) | tess.capability_proposals | — |
| tess-mcp-server | atlas v1 | tess | [TessMcpServer](../../contracts/v1/datacube.schema.json#/$defs/TessMcpServer) | tess.mcp_servers | — |
| tess-mcp-tool | atlas v1 | tess | [TessMcpTool](../../contracts/v1/datacube.schema.json#/$defs/TessMcpTool) | tess.mcp_tools | — |
| tess-mcp-connection | atlas v1 | tess | [TessMcpConnection](../../contracts/v1/datacube.schema.json#/$defs/TessMcpConnection) | tess.mcp_person_connections | — |
| tess-mcp-call | atlas v1 | tess | [TessMcpCall](../../contracts/v1/datacube.schema.json#/$defs/TessMcpCall) | tess.mcp_calls | — |
| tess-work-connection | atlas v1 | tess | [TessConnectorService](../../contracts/v1/datacube.schema.json#/$defs/TessConnectorService) | tess.work_connections | — |
| tess-work-connector-setting | atlas v1 | tess | [TessConnectorSetting](../../contracts/v1/datacube.schema.json#/$defs/TessConnectorSetting) | tess.work_connector_settings | — |
| tess-work-connection-flow | atlas v1 | tess | [TessConnectorStart](../../contracts/v1/datacube.schema.json#/$defs/TessConnectorStart) | tess.work_connection_flows | — |
| tess-work-connection-event | atlas v1 | tess | [TessConnection](../../contracts/v1/datacube.schema.json#/$defs/TessConnection) | tess.work_connection_events | — |
| tess-work-connector-read | atlas v1 | tess | [TessConnectorService](../../contracts/v1/datacube.schema.json#/$defs/TessConnectorService) | tess.work_connector_reads | — |
| tess-agent | atlas v1 | tess | [TessAgent](../../contracts/v1/datacube.schema.json#/$defs/TessAgent) | tess.genie_agents | — |
| tess-agent-conversation | atlas v1 | tess | [TessAgentConversation](../../contracts/v1/datacube.schema.json#/$defs/TessAgentConversation) | tess.genie_conversations | — |
| tess-assistant-response | atlas v1 | tess | [TessAssistantResponse](../../contracts/v1/datacube.schema.json#/$defs/TessAssistantResponse) | tess.assistant_responses | — |
| studio-agent | atlas v1 | tess | [StudioAgent](../../contracts/v1/datacube.schema.json#/$defs/StudioAgent) | tess.studio_agents | — |
| studio-agent-version | atlas v1 | tess | [StudioAgentVersion](../../contracts/v1/datacube.schema.json#/$defs/StudioAgentVersion) | tess.studio_agent_versions | — |
| studio-session | atlas v1 | tess | [StudioSession](../../contracts/v1/datacube.schema.json#/$defs/StudioSession) | tess.studio_sessions | — |
| lakebase-activity-sample | atlas v1 | dados | [LakebaseConnectionActivityHistory](../../contracts/v1/datacube.schema.json#/$defs/LakebaseConnectionActivityHistory) | dados.lakebase_activity_samples | — |
| lakebase-branch | atlas v1 | dados | [LakebaseBranch](../../contracts/v1/datacube.schema.json#/$defs/LakebaseBranch) | dados.lakebase_branches | — |
| lakebase-synced-table | atlas v1 | dados | [SyncedTable](../../contracts/v1/datacube.schema.json#/$defs/SyncedTable) | dados.lakebase_synced_tables | — |
| lakebase-cdf-feed | atlas v1 | dados | [LakebaseCdfFeed](../../contracts/v1/datacube.schema.json#/$defs/LakebaseCdfFeed) | dados.lakebase_cdf_feeds | — |
| lakebase-cdf-table | atlas v1 | dados | [LakebaseCdfTable](../../contracts/v1/datacube.schema.json#/$defs/LakebaseCdfTable) | dados.lakebase_cdf_tables | — |
| ai-search-endpoint | atlas v1 | fundacao | [AiSearchEndpoint](../../contracts/v1/datacube.schema.json#/$defs/AiSearchEndpoint) | fundacao.ai_search_endpoints | — |
| semantic-index | atlas v1 | tess | [SemanticIndex](../../contracts/v1/datacube.schema.json#/$defs/SemanticIndex) | tess.semantic_indexes | — |
| semantic-chunk | atlas v1 | tess | [SemanticResult](../../contracts/v1/datacube.schema.json#/$defs/SemanticResult) | tess.semantic_chunks | — |
| semantic-search | atlas v1 | tess | [SemanticSearch](../../contracts/v1/datacube.schema.json#/$defs/SemanticSearch) | tess.semantic_searches | — |
| media-extraction | atlas v1 | tess | [MediaExtraction](../../contracts/v1/datacube.schema.json#/$defs/MediaExtraction) | tess.media_extractions | — |
| document-parsing-job | atlas v1 | tess | [DocumentParsingJob](../../contracts/v1/datacube.schema.json#/$defs/DocumentParsingJob) | tess.document_parse_jobs | — |
| media-extraction-segment | atlas v1 | tess | [MediaExtractionSegment](../../contracts/v1/datacube.schema.json#/$defs/MediaExtractionSegment) | tess.media_extraction_segments | — |
| knowledge-chunk | atlas v1 | tess | [KnowledgeChunk](../../contracts/v1/datacube.schema.json#/$defs/KnowledgeChunk) | tess.knowledge_chunks | — |
| memory | atlas v1 | tess | [Memory](../../contracts/v1/datacube.schema.json#/$defs/Memory) | tess.memories | — |
| memory-approval | atlas v1 | tess | [MemoryHistory](../../contracts/v1/datacube.schema.json#/$defs/MemoryHistory) | tess.memory_approvals | — |
| improvement | atlas v1 | tess | [ImprovementProposal](../../contracts/v1/datacube.schema.json#/$defs/ImprovementProposal) | tess.improvements | — |
| artifact | atlas v1 | fundacao | [ArtifactManifest](../../contracts/v1/datacube.schema.json#/$defs/ArtifactManifest) | fundacao.artifacts | — |
| event | atlas v1 | fundacao | [DomainEvent](../../contracts/v1/datacube.schema.json#/$defs/DomainEvent) | fundacao.outbox | — |
| audit | atlas v1 | fundacao | [AuditEvent](../../contracts/v1/datacube.schema.json#/$defs/AuditEvent) | fundacao.audit | — |
| deletion | atlas v1 | fundacao | [DeletionRequest](../../contracts/v1/datacube.schema.json#/$defs/DeletionRequest) | fundacao.deletion_ledger | — |
| idempotency | atlas v1 | fundacao | [IdempotencyReceipt](../../contracts/v1/datacube.schema.json#/$defs/IdempotencyReceipt) | fundacao.idempotency | — |
| promotion | atlas v1 | fundacao | [PromotionPlan](../../contracts/v1/datacube.schema.json#/$defs/PromotionPlan) | fundacao.promotions | — |
| api-auth-rate-limit | atlas v1 | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.api_rate_limits | — |
| session-revocation | atlas v1 | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.revocations | — |
| bootstrap-token | atlas v1 | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.bootstrap_tokens | — |
| local-account-recovery | atlas v1 | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.local_accounts | — |
| local-browser-setup | atlas v1 | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.local_setup | — |
| local-browser-session | atlas v1 | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.browser_sessions | — |
| local-account-mfa | atlas v1 | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.local_mfa | — |
| local-mfa-verified-token | atlas v1 | fundacao | [Session](../../contracts/v1/datacube.schema.json#/$defs/Session) | fundacao.mfa_verified_tokens | — |
| run-attempt | atlas v1 | fundacao | [Attempt](../../contracts/v1/datacube.schema.json#/$defs/Attempt) | fundacao.run_attempts | — |
| secret | atlas v1 | fundacao | [SecretRef](../../contracts/v1/datacube.schema.json#/$defs/SecretRef) | fundacao.secrets | — |
| restore-plan | atlas v1 | operacao | [RestorePlan](../../contracts/v1/datacube.schema.json#/$defs/RestorePlan) | operacao.restore_plans | — |
| action-lifecycle | atlas v1 | acoes | [ActionDefinition](../../contracts/v1/datacube.schema.json#/$defs/ActionDefinition) | acoes.action_lifecycle | — |
| visual-prep-recipe | atlas v1 | transformacao | [VisualPrepRecipe](../../contracts/v1/datacube.schema.json#/$defs/VisualPrepRecipe) | transformacao.visual_preparations | — |
| visual-prep-run | atlas v1 | transformacao | [VisualPrepHistory](../../contracts/v1/datacube.schema.json#/$defs/VisualPrepHistory) | transformacao.visual_preparation_runs | — |
| query-result-cache | atlas v1 | transformacao | [QueryResultCache](../../contracts/v1/datacube.schema.json#/$defs/QueryResultCache) | transformacao.query_result_cache | — |
| semantic-metric | atlas v1 | transformacao | [SemanticMetric](../../contracts/v1/datacube.schema.json#/$defs/SemanticMetric) | transformacao.metric_views | — |
| semantic-metric-version | atlas v1 | transformacao | [MetricView](../../contracts/v1/datacube.schema.json#/$defs/MetricView) | transformacao.metric_view_versions | — |
| oauth-client | atlas v1 | aplicacoes | [OAuthClient](../../contracts/v1/datacube.schema.json#/$defs/OAuthClient) | aplicacoes.oauth_clients | — |
| api-credential | atlas v1 | aplicacoes | [ApiCredential](../../contracts/v1/datacube.schema.json#/$defs/ApiCredential) | aplicacoes.credentials | — |
| webhook | atlas v1 | aplicacoes | [Webhook](../../contracts/v1/datacube.schema.json#/$defs/Webhook) | aplicacoes.webhooks | — |
| backup | atlas v1 | operacao | [Backup](../../contracts/v1/datacube.schema.json#/$defs/Backup) | operacao.backups | — |
| notification-destination | atlas v1 | acoes | [NotificationDestination](../../contracts/v1/datacube.schema.json#/$defs/NotificationDestination) | acoes.notification_destinations | — |
| notification-delivery | atlas v1 | acoes | [NotificationDelivery](../../contracts/v1/datacube.schema.json#/$defs/NotificationDelivery) | acoes.notification_deliveries | — |
| notification-attempt | atlas v1 | acoes | [NotificationAttempt](../../contracts/v1/datacube.schema.json#/$defs/NotificationAttempt) | acoes.notification_attempts | — |
| release | atlas v1 | operacao | [SignedRelease](../../contracts/v1/datacube.schema.json#/$defs/SignedRelease) | operacao.releases | — |
| upgrade | atlas v1 | operacao | [UpgradePlan](../../contracts/v1/datacube.schema.json#/$defs/UpgradePlan) | operacao.upgrades | — |
| metering | atlas v1 | operacao | [Metering](../../contracts/v1/datacube.schema.json#/$defs/Metering) | operacao.metering | — |
| budget | atlas v1 | operacao | [UsageBudget](../../contracts/v1/datacube.schema.json#/$defs/UsageBudget) | operacao.budgets | — |
| installation-update | atlas v1 | operacao | [InstallationUpdate](../../contracts/v1/datacube.schema.json#/$defs/InstallationUpdate) | operacao.installation_update_requests | — |
| application-version | atlas v1 | aplicacoes | [ApplicationVersion](../../contracts/v1/datacube.schema.json#/$defs/ApplicationVersion) | aplicacoes.application_versions | — |
| application-widget-run | atlas v1 | aplicacoes | [AppWidgetRun](../../contracts/v1/datacube.schema.json#/$defs/AppWidgetRun) | aplicacoes.widget_runs | — |
| dashboard-layout | atlas v1 | aplicacoes | [DashboardDraftRequest](../../contracts/v1/datacube.schema.json#/$defs/DashboardDraftRequest) | aplicacoes_dashboards.dashboard_layouts | — |
| dashboard-layout-version | atlas v1 | aplicacoes | [DashboardVersion](../../contracts/v1/datacube.schema.json#/$defs/DashboardVersion) | aplicacoes_dashboards.dashboard_layout_versions | — |
| dashboard-schedule | atlas v1 | aplicacoes | [DashboardSchedule](../../contracts/v1/datacube.schema.json#/$defs/DashboardSchedule) | aplicacoes_dashboards.dashboard_schedules | — |
| automation-run | atlas v1 | acoes | [AutomationRun](../../contracts/v1/datacube.schema.json#/$defs/AutomationRun) | acoes.automate_runs | — |
| approval-inbox | atlas v1 | acoes | [ApprovalInboxItem](../../contracts/v1/datacube.schema.json#/$defs/ApprovalInboxItem) | acoes.approval_inbox_view | — |
| object-automation | atlas v1 | acoes | [ObjectAutomation](../../contracts/v1/datacube.schema.json#/$defs/ObjectAutomation) | acoes.automate_automations | — |
| automation-member | atlas v1 | acoes | [ObjectAutomation](../../contracts/v1/datacube.schema.json#/$defs/ObjectAutomation) | acoes.automate_members | — |
| ontology-branch | atlas v1 | ontologia | [OntologyBranch](../../contracts/v1/datacube.schema.json#/$defs/OntologyBranch) | ontologia.ontology_branches | — |
| ontology-branch-change | atlas v1 | ontologia | [OntologyBranchChange](../../contracts/v1/datacube.schema.json#/$defs/OntologyBranchChange) | ontologia.ontology_branch_changes | — |
| ontology-branch-activity | atlas v1 | ontologia | [OntologyBranchActivity](../../contracts/v1/datacube.schema.json#/$defs/OntologyBranchActivity) | ontologia.ontology_branch_activity | — |
| ontology-suggestion | atlas v1 | ontologia | [OntologySuggestion](../../contracts/v1/datacube.schema.json#/$defs/OntologySuggestion) | ontologia.ontology_suggestions | — |
| query-profile | atlas v1 | fundacao | [QueryProfile](../../contracts/v1/datacube.schema.json#/$defs/QueryProfile) | fundacao.run_profiles | — |
| sql-alert-history | atlas v1 | acoes | [AlertHistory](../../contracts/v1/datacube.schema.json#/$defs/AlertHistory) | acoes.alert_history | — |
| sql-alert-version | atlas v1 | acoes | [AlertVersion](../../contracts/v1/datacube.schema.json#/$defs/AlertVersion) | acoes.alert_versions | — |
| quality-schema-monitor | atlas v1 | dados | [QualitySchemaMonitor](../../contracts/v1/datacube.schema.json#/$defs/QualitySchemaMonitor) | dados.quality_schema_monitors | — |
| quality-table-scan | atlas v1 | dados | [QualityTableHealth](../../contracts/v1/datacube.schema.json#/$defs/QualityTableHealth) | dados.quality_table_scans | — |
| quality-incident | atlas v1 | dados | [QualityIncident](../../contracts/v1/datacube.schema.json#/$defs/QualityIncident) | dados.quality_incidents | — |
| quality-profile-monitor | atlas v1 | dados | [QualityProfileMonitor](../../contracts/v1/datacube.schema.json#/$defs/QualityProfileMonitor) | dados.quality_profile_monitors | — |
| quality-profile-refresh | atlas v1 | dados | [QualityProfileRefresh](../../contracts/v1/datacube.schema.json#/$defs/QualityProfileRefresh) | dados.quality_profile_refreshes | — |
| ontology-function | atlas v1 | ontologia | [OntologyFunction](../../contracts/v1/datacube.schema.json#/$defs/OntologyFunction) | ontologia.functions | — |
| ontology-property-definition | atlas v1 | ontologia | [ValueType](../../contracts/v1/datacube.schema.json#/$defs/ValueType) | ontologia.rich_property_versions | — |
| ontology-function-version | atlas v1 | ontologia | [OntologyFunctionVersion](../../contracts/v1/datacube.schema.json#/$defs/OntologyFunctionVersion) | ontologia.function_versions | — |
| ontology-function-consumer | atlas v1 | ontologia | [FunctionConsumer](../../contracts/v1/datacube.schema.json#/$defs/FunctionConsumer) | ontologia.function_consumers | — |
| ontology-function-execution | atlas v1 | ontologia | [OntologyFunctionExecution](../../contracts/v1/datacube.schema.json#/$defs/OntologyFunctionExecution) | ontologia.function_executions | — |
| comment-thread | atlas v1 | transformacao | [CommentThread](../../contracts/v1/datacube.schema.json#/$defs/CommentThread) | transformacao.comment_threads | — |
| comment | atlas v1 | transformacao | [Comment](../../contracts/v1/datacube.schema.json#/$defs/Comment) | transformacao.comments | — |
| resource-presence | atlas v1 | transformacao | [PresenceList](../../contracts/v1/datacube.schema.json#/$defs/PresenceList) | transformacao.resource_presence | — |
| object-exploration | atlas v1 | ontologia | [ObjectExploration](../../contracts/v1/datacube.schema.json#/$defs/ObjectExploration) | ontologia.object_explorations | — |
| object-exploration-folder | atlas v1 | ontologia | [ObjectExplorationFolder](../../contracts/v1/datacube.schema.json#/$defs/ObjectExplorationFolder) | ontologia.object_exploration_folders | — |

## Eleven convergence rules

- **U01** (dataset): One logical catalog. Ingestion, SQL and ontology use DatasetVersion and SnapshotRef from the Data group.
- **U02** (application, dashboard): One App with a dashboard, operational or analysis kind. Dashboard aliases App without additional storage.
- **U03** (pipeline, schedule, execution, query-history): Pipeline defines the steps. Foundation schedules and records each run. SQL history aliases the run.
- **U04** (automation): Alerts and Automate use Automation. An alert is a kind and does not need a separate registry.
- **U05** (conversation, agent, tool, model-catalog, provider, evaluation): Tess, Playground, Agents and AIP Logic share conversations, agents, tools, models, providers and evaluations.
- **U06** (lineage): Lineage derives from snapshots and run receipts. Catalog, Lineage and Workflow Lineage are access-controlled views.
- **U07** (identity, permission): All routes use the Foundation Principal and PolicyDecision. Deny access by default.
- **U08** (search, favorites-recents): Search and activity cover authorized resources. Indexes remain derived data.
- **U09** (discovery): Discover and Marketplace use the internal and marketplace filters on Discovery.
- **U10** (version): Draft, published and branch use Version. Published versions are immutable and alias changes are audited.
- **U11** (lakebase): Datacube Database has a single canonical registry. Legacy stores remain until migration.

## Datacube Database CDF history tables

- **Metadata columns** use `pg_change_type`, `pg_lsn`, `pg_xid`, `pg_timestamp` and `pg_sort_by`. Catalog column names cannot start with `_`. If a source column has the same name as a metadata column, the service skips the table and issues a warning.
- **Column types** map `smallint`, `integer` and `bigint` to integer, `boolean` to boolean, `date` to date, and `timestamp` or `timestamptz` to timestamp. All other types become strings, including `numeric`, `real`, `double precision`, `text`, `varchar`, `char`, `uuid`, `json`, `jsonb`, `bytea`, `time`, `interval`, enums and arrays. The writer supports decimal values but no source type maps to decimal here.
- **Snapshots and streaming**. The initial snapshot reads the table in pages by `ctid` over multiple cycles while the replication slot collects changes. History can include duplicates or intermediate row versions during the snapshot. The stream applies changes in `pg_sort_by` order to converge on the final state. History records changes without guaranteeing an exact point-in-time copy.

## Interface routes

Every route shares identity and policy enforcement. The group responsible for a screen does not take ownership of the concepts it uses. The guard checks the existing inventory and the contract check validates the links.

| Route | Screen group | Concepts used |
|---|---|---|
| governance/data-quality-monitoring | dados | permission, identity |
| home | fundacao | permission, identity, workspace-asset |
| workspace | fundacao | notebook, permission, identity, search, favorites-recents, version, workspace-asset |
| recents | fundacao | permission, identity, favorites-recents |
| catalog | dados | dataset, lineage, permission, identity, search |
| data-classification | dados | dataset, permission, identity |
| jobs-and-pipelines | transformacao | pipeline, schedule, execution, permission, identity |
| compute | fundacao | query-history, permission, identity, compute |
| discover | dados | dataset, permission, identity, search, discovery |
| marketplace | dados | application, permission, identity, search, discovery |
| sql-editor | transformacao | dataset, schedule, sql-query, execution-engine, query-history, notebook, conversation, permission, identity, preferences |
| queries | transformacao | sql-query, notebook, permission, identity |
| dashboards | aplicacoes | dashboard, sql-query, execution-engine, query-history, permission, identity |
| genie-agents | tess | dataset, sql-query, conversation, agent, permission, identity |
| alerts | acoes | dataset, schedule, automation, sql-query, execution-engine, permission, identity |
| query-history | transformacao | execution, sql-query, query-history, permission, identity |
| runs | fundacao | execution, permission, identity |
| data-ingestion | dados | dataset, pipeline, schedule, permission, identity |
| visual-data-prep | transformacao | pipeline, execution-engine, permission, identity |
| playground | tess | conversation, model-catalog, model-endpoint, permission, identity |
| agents | tess | document-agent, document-agent-version, document-agent-trace, agent, tool, permission, identity |
| aip-logic | tess | logic-function, execution, model-catalog, model-endpoint, evaluation, permission, identity, search, version |
| agent-studio | tess | execution, conversation, agent, tool, model-catalog, evaluation, permission, identity |
| ai-gateway | tess | ml-experiment, agent, tool, model-catalog, model-endpoint, evaluation, permission, identity |
| experiments | tess | forecast-run, tracking-run, tracking-metric, tracking-artifact, tracking-model-link, execution, agent, ml-experiment, document-agent-trace, evaluation, permission, identity |
| features | tess | feature-definition, dataset, ml-experiment, permission, identity |
| models | tess | registered-model, registered-model-version, registered-model-trace, registered-model-event, registered-model-alias, model-catalog, ml-experiment, lineage, permission, identity |
| settings | fundacao | permission, identity |
| ideas | fundacao | idea, permission, identity |
| search | fundacao | permission, identity, workspace-asset |
| tess | tess | schedule, conversation, agent, tool, permission, identity |
| lakebase | dados | permission, identity |
| apps | aplicacoes | permission, identity |
| migration-project | dados | permission, identity |
| query-snippets | transformacao | permission, identity |
| ontology | ontologia | dataset, permission, identity, version, ontology-object, graph-view |
| explorer | ontologia | execution-engine, lineage, permission, identity, search, ontology-object, graph-view |
| object | ontologia | dataset, dashboard, permission, identity, favorites-recents, ontology-object |
| actions | acoes | execution, permission, identity, ontology-object |
| approvals | acoes | execution, permission, identity |
| automate | acoes | pipeline, schedule, execution, automation, permission, identity, version |
| workshop | aplicacoes | dashboard, application, conversation, permission, identity, ontology-object |
| quiver | aplicacoes | dashboard, execution-engine, permission, identity, ontology-object, graph-view |
| vertex | ontologia | permission, identity, ontology-object, graph-view |
| map | ontologia | permission, identity, ontology-object |
| lineage | transformacao | dataset, lineage, permission, identity, ontology-object, graph-view, preferences |
| workflow-lineage | transformacao | dataset, lineage, permission, identity, graph-view |
