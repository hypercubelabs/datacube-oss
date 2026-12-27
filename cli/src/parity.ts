import {cliText} from './strings.ts';
// Parity map with Databricks CLI (brief DAT-98, section "Command Map"). `datacube help --parity` prints this table.
// Status: ok = enter Datacube; gap = the server does not have the route yet; out = outside scope v1 (see note).
// Step: E1 core and catalog, E2 execution, E3 workspace and administration, E4 the rest of the API released for token (ontology, governance,
// collaboration, IA); all delivered, no line depends on future step.
export type ParityState = 'ok' | 'lacuna' | 'fora';
export type ParityStage = 'E1' | 'E2' | 'E3' | 'E4';

export interface ParityRow {
  databricks: string;
  datacube: string;
  state: ParityState;
  route: string;
  stage: ParityStage;
  /** Registered commands (space-separated path) that fulfill the line; empty in lacuna/fora. */
  commands: string[];
  note?: string;
}

const ok = (stage: ParityStage, databricks: string, datacube: string, route: string, commands: string[], note?: string): ParityRow => ({ databricks, datacube, state: 'ok', route, stage, commands, ...(note ? { note } : {}) });
const gap = (stage: ParityStage, databricks: string, route: string, note: string): ParityRow => ({ databricks, datacube: '-', state: 'lacuna', route, stage, commands: [], note });
const out = (stage: ParityStage, databricks: string, note: string): ParityRow => ({ databricks, datacube: '-', state: 'fora', route: '-', stage, commands: [], note });

export const parity: ParityRow[] = [
  // --- Configuration, authentication and utilities (E1)
  ok('E1', 'configure --token', 'configure [--profile X]', 'GET /v1/session', ['configure']),
  ok('E1', 'auth profiles', 'auth profiles', 'GET /v1/session', ['auth profiles']),
  ok('E1', 'auth describe', 'auth describe', 'GET /v1/session', ['auth describe']),
  ok('E1', 'auth env', 'auth env', 'local', ['auth env']),
  out('E1', 'auth token, auth login (OAuth)', cliText.phase2RequiresCliOauthSignIn),
  ok('E1', 'current-user me', 'current-user me', 'GET /v1/session', ['current-user me']),
  ok('E1', 'api get/post/put/patch/delete', cliText.apiMethodPathJson, cliText.anyRouteAllowedForApiTokens, ['api get', 'api post', 'api put', 'api patch', 'api delete']),
  ok('E1', 'version', 'version', 'local', ['version']),
  ok('E1', 'completion', 'completion bash|zsh|powershell', 'local', ['completion']),
  // Installation on this computer (F4 Installer): extension of Datacube, with no equivalent in Databricks CLI.
  ok('E1', '-', 'install, update, start, stop, status, doctor, address, uninstall', 'local (Docker)', ['install', 'update', 'start', 'stop', 'status', 'doctor', 'address', 'uninstall'], 'Datacube extension: installs and runs Datacube on this computer.'),
  ok('E1', '-', 'open, open-link, setup check, setup install, setup window', 'local (Docker)', ['open', 'open-link', 'setup check', 'setup install', 'setup window'], 'Datacube extension: used by the Datacube Setup window for Windows and by the Datacube app for Mac (setup window). open-link answers the Update button in Settings.'),
  // --- Catalogue (E1)
  ok('E1', 'catalogs list/get/create/update', 'catalogs list/get/create/update', 'GET/POST /v1/catalogs, GET/PUT /v1/catalogs/{catalog}', ['catalogs list', 'catalogs get', 'catalogs create', 'catalogs update']),
  ok('E1', 'schemas list/get/create/update', cliText.schemasListGetCreateUpdateCatalogSchema, '/v1/catalogs/{catalog}/schemas[/{schema}]', ['schemas list', 'schemas get', 'schemas create', 'schemas update']),
  ok('E1', 'tables list/get/delete', cliText.tablesListGetDeleteCatalogSchemaTable, 'GET .../schemas/{schema}/tables, GET/DELETE /v1/tables/{c}/{s}/{t}', ['tables list', 'tables get', 'tables delete']),
  ok('E1', 'tables update', 'tables update, tables update-column', 'PUT /v1/tables/{c}/{s}/{t}, PUT .../columns/{column}', ['tables update', 'tables update-column']),
  gap('E1', 'tables list-summaries', '-', cliText.useTablesList),
  ok('E1', cliText.undropInSql, 'tables list-dropped, tables undrop', 'GET /v1/dropped-tables, POST /v1/dropped-tables/{id}/restore', ['tables list-dropped', 'tables undrop']),
  ok('E1', cliText.sampleInTheApp, cliText.tablesSampleDatacubeExtension, 'GET /v1/tables/{c}/{s}/{t}/sample', ['tables sample']),
  ok('E1', 'volumes list/create/read/delete', 'volumes list/create/read/delete', '/v1/catalogs/{c}/schemas/{s}/volumes, GET/DELETE /v1/volumes/{id}', ['volumes list', 'volumes create', 'volumes read', 'volumes delete']),
  out('E1', 'grants, functions, connections (UC), external-locations, storage-credentials, metastores', cliText.noConceptOrRouteDatabaseConnectionsUse),
  // --- Jobs and executions (E2)
  ok('E2', 'jobs list/get/create/delete', 'jobs list/get/create/delete', 'GET/POST /v1/jobs, GET/DELETE /v1/jobs/{id}', ['jobs list', 'jobs get', 'jobs create', 'jobs delete']),
  ok('E2', 'jobs reset', cliText.jobsResetReplaceTheDefinition, 'PUT /v1/jobs/{id}', ['jobs reset']),
  ok('E2', cliText.jobsUpdatePartialNewSettings, 'jobs update', 'GET + PUT /v1/jobs/{id}', ['jobs update'], cliText.clientSideReadMergeNewSettingsAt),
  ok('E2', 'jobs run-now [--no-wait --timeout]', cliText.jobsRunNowWaitByDefault, 'POST /v1/jobs/{id}/runs + waiter', ['jobs run-now']),
  ok('E2', 'jobs list-runs/get-run/cancel-run', cliText.jobsListRunsGetRunCancelRun, 'GET /v1/jobs/{id}/runs[/{runId}], POST .../cancel', ['jobs list-runs', 'jobs get-run', 'jobs cancel-run']),
  ok('E2', 'jobs get-run-output', 'jobs get-run-output', 'GET /v1/results/{id}', ['jobs get-run-output'], cliText.queryTaskResultsPipelineTasksDoNot),
  gap('E2', 'jobs cancel-all-runs', '-', cliText.theServerHasNoRouteSubmitRuns),
  gap('E2', cliText.jobsGetRunRunIdWithoutThe, cliText.missingGetByRunIdWithoutThe, cliText.serverGapOnlyGetV1JobsId),
  ok('E2', '(schedule pause_status)', 'jobs pause, jobs resume', 'POST /v1/jobs/{id}/pause|resume', ['jobs pause', 'jobs resume']),
  ok('E2', '-', 'runs list/get/cancel/get-attempt', '/v1/runs*', ['runs list', 'runs get', 'runs cancel', 'runs get-attempt']),
  // --- SQL (E2)
  ok('E2', 'statement-execution execute-statement --statement --warehouse-id', 'sql execute "<sql>" | --statement [--warehouse id] [--wait]', 'POST /v1/queries + GET /v1/results/{id}', ['sql execute', 'statement-execution execute-statement'], cliText.saveAQueryAndExecuteVersion1),
  ok('E2', 'queries list/get/create', 'queries list/get/create', 'GET /v1/queries, GET /v1/queries/{id}, POST /v1/queries:save', ['queries list', 'queries get', 'queries create']),
  ok('E2', 'queries update', cliText.queriesUpdateNewVersionQueriesSetTags, 'POST /v1/queries/{id}/versions, PUT /v1/queries/{id}/tags', ['queries update', 'queries set-tags']),
  ok('E3', 'queries delete', cliText.workspaceDeleteAssetTrash, 'POST /v1/assets/{id}/trash', ['workspace delete']),
  ok('E2', 'query-history list', 'query-history list', 'GET /v1/query-history', ['query-history list']),
  ok('E2', 'warehouses list/get/create/edit/delete/start/stop', cliText.warehousesListGetCreateEditDeleteStart, '/v1/compute-pools[/{id}], .../start, .../stop', ['warehouses list', 'warehouses get', 'warehouses create', 'warehouses edit', 'warehouses delete', 'warehouses start', 'warehouses stop']),
  ok('E2', 'alerts list/get/create', 'alerts list/get/create, alerts history/pause/resume', '/v1/alerts*', ['alerts list', 'alerts get', 'alerts create', 'alerts history', 'alerts pause', 'alerts resume']),
  gap('E2', 'alerts update/delete', '-', cliText.theServerHasNoRoutes),
  // --- Workspace and files (E3)
  ok('E3', 'workspace list', cliText.workspaceListPath, 'GET /v1/workspace, GET /v1/folders/{id}/items', ['workspace list'], cliText.resolveThePathClientSideThroughFolders),
  ok('E3', 'workspace get-status', 'workspace get-status', 'GET /v1/assets/{id}', ['workspace get-status']),
  ok('E3', 'workspace mkdirs/delete', cliText.workspaceMkdirsDeleteDeleteMovesToTrash, 'POST /v1/folders, DELETE /v1/folders/{id}, POST /v1/assets/{id}/trash', ['workspace mkdirs', 'workspace delete']),
  ok('E3', 'workspace import/export', cliText.workspaceImportExportNotebookAndQuery, 'POST /v1/notebooks, GET/PUT /v1/notebooks/{id}', ['workspace import', 'workspace export']),
  out('E3', 'workspace import-dir/export-dir, sync, repos', cliText.outsideV1),
  ok('E3', '-', cliText.trashListRestoreDeleteDatacubeExtra, '/v1/trash*', ['trash list', 'trash restore', 'trash delete']),
  ok('E3', 'fs ls/cat/cp/rm/mkdir (dbfs:/Volumes/...)', cliText.fsLsCatCpRmMkdirDc, '/v1/volumes/{id}/files, /directories, /entries, /uploads*', ['fs ls', 'fs cat', 'fs cp', 'fs rm', 'fs mkdir'], cliText.localToVolumeCpUsesMultipartUpload),
  // --- Pipelines, dashboards, apps e demais (E3)
  ok('E3', 'pipelines list/get/create/update/delete', 'pipelines list/get/create/update/delete', '/v1/declarative-pipelines[/{id}]', ['pipelines list', 'pipelines get', 'pipelines create', 'pipelines update', 'pipelines delete']),
  ok('E3', 'pipelines start-update/stop/list-updates/get-update/list-pipeline-events', cliText.same, '.../updates[/{updateId}], .../stop, .../events', ['pipelines start-update', 'pipelines stop', 'pipelines list-updates', 'pipelines get-update', 'pipelines list-pipeline-events']),
  ok('E3', 'lakeview list/get/create/update/trash/publish/get-published', 'dashboards ... (alias lakeview)', '/v1/dashboards[/{id}], /draft, /publish, /versions/{version}', ['dashboards list', 'dashboards get', 'dashboards create', 'dashboards update', 'dashboards trash', 'dashboards publish', 'dashboards get-published', 'lakeview list', 'lakeview get', 'lakeview create', 'lakeview update', 'lakeview trash', 'lakeview publish', 'lakeview get-published']),
  ok('E3', 'lakeview create-schedule/list-schedules/delete-schedule', 'dashboards create-schedule/list-schedules/delete-schedule', '/v1/dashboards/{id}/schedules*', ['dashboards create-schedule', 'dashboards list-schedules', 'dashboards delete-schedule', 'lakeview create-schedule', 'lakeview list-schedules', 'lakeview delete-schedule']),
  ok('E3', '(metric views SQL CREATE/ALTER/DROP VIEW)', 'metric-views list/get/create/update/publish/delete', '/v1/metric-views*', ['metric-views list', 'metric-views get', 'metric-views create', 'metric-views update', 'metric-views publish', 'metric-views delete'], cliText.datacubeExtensionDatabricksCliHasNoMetric),
  ok('E3', 'apps list/get/create/deploy', cliText.appsListGetCreateDeployDeployPublish, '/v1/apps*, POST /v1/apps/{id}/publish', ['apps list', 'apps get', 'apps create', 'apps deploy']),
  out('E3', 'apps start/stop/logs', cliText.datacubeAppsAreNotProcesses),
  ok('E3', 'permissions get/set', 'permissions get/set', 'GET/PUT /v1/permissions/{kind}/{id}', ['permissions get', 'permissions set']),
  ok('E3', 'tokens list', 'tokens list', 'GET /v1/access-tokens', ['tokens list']),
  ok('E3', 'tokens create/delete', cliText.tokensCreateTokensDeleteShowTheRefusal, 'POST /v1/access-tokens, DELETE /v1/access-tokens/{id}', ['tokens create', 'tokens delete'], cliText.theServerRefusesCredentialIssuanceThroughApi),
  ok('E3', 'service-principals list/get', cliText.servicePrincipalsListGetWriteAccessRefused, 'GET /v1/service-principals*', ['service-principals list', 'service-principals get']),
  out('E3', 'users, groups', cliText.identityAdministrationDoesNotAcceptApiTokens),
  ok('E3', 'notification-destinations', 'notification-destinations', '/v1/notification-destinations*', ['notification-destinations list', 'notification-destinations get', 'notification-destinations create', 'notification-destinations update', 'notification-destinations delete', 'notification-destinations test']),
  ok('E3', 'connections', 'connections list/get/create/test/list-schemas/list-tables', '/v1/database-connections*', ['connections list', 'connections get', 'connections create', 'connections test', 'connections list-schemas', 'connections list-tables']),
  ok('E3', 'genie', cliText.tessAgentsListGetAndConversation, '/v1/tess-agents*', ['tess-agents list', 'tess-agents get', 'tess-agents chat']),
  // --- E4: the rest of the API released for token (ontology, governance, collaboration, IA and missing verbs)
  ok('E4', '-', 'object-types list/get/create/create-version/get-version', cliText.seeSdkSrcServices, ['object-types list', 'object-types get', 'object-types create', 'object-types create-version', 'object-types get-version'], cliText.datacubeExtension),
  ok('E4', '-', 'object-type-groups list/get/create', cliText.seeSdkSrcServices, ['object-type-groups list', 'object-type-groups get', 'object-type-groups create'], cliText.datacubeExtension),
  ok('E4', '-', 'objects list/get/list-relations/get-relation/query/aggregate/graph/path/geo', cliText.seeSdkSrcServices, ['objects list', 'objects get', 'objects list-relations', 'objects get-relation', 'objects query', 'objects aggregate', 'objects graph', 'objects path', 'objects geo'], cliText.datacubeExtension),
  ok('E4', '-', 'analyses list/get/get-version/create/update/publish', cliText.seeSdkSrcServices, ['analyses list', 'analyses get', 'analyses get-version', 'analyses create', 'analyses update', 'analyses publish'], cliText.datacubeExtension),
  ok('E4', '-', 'ontology-functions list/get/create/publish/list-versions/get-version/execute/get-execution', cliText.seeSdkSrcServices, ['ontology-functions list', 'ontology-functions get', 'ontology-functions create', 'ontology-functions publish', 'ontology-functions list-versions', 'ontology-functions get-version', 'ontology-functions execute', 'ontology-functions get-execution'], cliText.datacubeExtension),
  ok('E4', '-', 'runtimes list/get', cliText.seeSdkSrcServices, ['runtimes list', 'runtimes get'], cliText.datacubeExtension),
  ok('E4', '-', 'action-definitions list/get/create', cliText.seeSdkSrcServices, ['action-definitions list', 'action-definitions get', 'action-definitions create'], cliText.datacubeExtension),
  ok('E4', '-', 'action-proposals list/get/create', cliText.seeSdkSrcServices, ['action-proposals list', 'action-proposals get', 'action-proposals create'], cliText.datacubeExtension),
  ok('E4', '-', 'approvals list/get', cliText.seeSdkSrcServices, ['approvals list', 'approvals get'], cliText.datacubeExtension),
  ok('E4', '-', 'action-invocations get', cliText.seeSdkSrcServices, ['action-invocations get'], cliText.datacubeExtension),
  ok('E4', cliText.dataQualitySchemaMonitoring, 'data-quality get-schema/enable-schema/disable-schema/list-schemas/enable-schemas/overview/incidents/resolved-incidents/assign-incident/dismiss-incident/get-table/health/job-output-tables', cliText.seeSdkSrcServices, ['data-quality get-schema', 'data-quality enable-schema', 'data-quality disable-schema', 'data-quality list-schemas', 'data-quality enable-schemas', 'data-quality overview', 'data-quality incidents', 'data-quality resolved-incidents', 'data-quality assign-incident', 'data-quality dismiss-incident', 'data-quality get-table', 'data-quality health', 'data-quality job-output-tables']),
  ok('E4', 'quality-monitors create/get/update/delete/run-refresh/list-refreshes/get-metrics', 'quality-monitors get/create/update/delete/run-refresh/list-refreshes/get-metrics', cliText.seeSdkSrcServices, ['quality-monitors get', 'quality-monitors create', 'quality-monitors update', 'quality-monitors delete', 'quality-monitors run-refresh', 'quality-monitors list-refreshes', 'quality-monitors get-metrics']),
  ok('E4', '-', 'data-classification get-config/update-config/list-catalogs/set-catalogs/results/get-class/set-auto-tagging/exclude/review/scan/list-scans', cliText.seeSdkSrcServices, ['data-classification get-config', 'data-classification update-config', 'data-classification list-catalogs', 'data-classification set-catalogs', 'data-classification results', 'data-classification get-class', 'data-classification set-auto-tagging', 'data-classification exclude', 'data-classification review', 'data-classification scan', 'data-classification list-scans'], cliText.datacubeExtension),
  ok('E4', '-', 'data-classifiers list/get/preview/create/update/delete', cliText.seeSdkSrcServices, ['data-classifiers list', 'data-classifiers get', 'data-classifiers preview', 'data-classifiers create', 'data-classifiers update', 'data-classifiers delete'], cliText.datacubeExtension),
  ok('E4', cliText.policiesUnityCatalogAbac, 'policies list/create/update/delete/preview-sql', cliText.seeSdkSrcServices, ['policies list', 'policies create', 'policies update', 'policies delete', 'policies preview-sql']),
  ok('E4', 'tag-policies', 'governed-tags list/get/create/update/delete', cliText.seeSdkSrcServices, ['governed-tags list', 'governed-tags get', 'governed-tags create', 'governed-tags update', 'governed-tags delete']),
  ok('E4', 'functions list/get/create/update/delete', 'functions list/get/create/update/delete', cliText.seeSdkSrcServices, ['functions list', 'functions get', 'functions create', 'functions update', 'functions delete']),
  ok('E4', cliText.governanceSqlGrantRevokeSetTag, 'governance run', cliText.seeSdkSrcServices, ['governance run'], cliText.datacubeExtension),
  ok('E4', cliText.groupsGroupMember, 'group-nesting list/add/remove', cliText.seeSdkSrcServices, ['group-nesting list', 'group-nesting add', 'group-nesting remove']),
  ok('E4', '-', 'tag-automations list/create/update/delete/run/describe', cliText.seeSdkSrcServices, ['tag-automations list', 'tag-automations create', 'tag-automations update', 'tag-automations delete', 'tag-automations run', 'tag-automations describe'], cliText.datacubeExtension),
  ok('E4', 'entity-tag-assignments', 'tags list-keys/get/set', cliText.seeSdkSrcServices, ['tags list-keys', 'tags get', 'tags set']),
  ok('E4', '-', 'certification get/set', cliText.seeSdkSrcServices, ['certification get', 'certification set'], cliText.datacubeExtension),
  ok('E4', '-', 'access-request-destinations get/update', cliText.seeSdkSrcServices, ['access-request-destinations get', 'access-request-destinations update'], cliText.datacubeExtension),
  ok('E4', cliText.auditLog, 'audit get', cliText.seeSdkSrcServices, ['audit get'], cliText.datacubeExtension),
  ok('E4', cliText.settingsUserPreferences, 'preferences get/update', cliText.seeSdkSrcServices, ['preferences get', 'preferences update']),
  ok('E4', 'workspace-conf', 'workspace-settings get/update', cliText.seeSdkSrcServices, ['workspace-settings get', 'workspace-settings update']),
  ok('E4', cliText.commentsOnQueriesAndNotebooks, 'comments list/get/create/reply/edit/delete/resolve/reopen', cliText.seeSdkSrcServices, ['comments list', 'comments get', 'comments create', 'comments reply', 'comments edit', 'comments delete', 'comments resolve', 'comments reopen'], cliText.datacubeExtension),
  ok('E4', '-', 'presence list/heartbeat', cliText.seeSdkSrcServices, ['presence list', 'presence heartbeat'], cliText.datacubeExtension),
  ok('E4', 'catalogs delete, catalogs workspace-bindings', 'catalogs delete/get-workspaces/update-workspaces', cliText.seeSdkSrcServices, ['catalogs delete', 'catalogs get-workspaces', 'catalogs update-workspaces']),
  ok('E4', 'schemas delete', 'schemas delete', cliText.seeSdkSrcServices, ['schemas delete']),
  ok('E4', cliText.pipelinesGraph, 'pipelines get-graph', cliText.seeSdkSrcServices, ['pipelines get-graph']),
  ok('E4', '-', 'volumes get-upload', cliText.seeSdkSrcServices, ['volumes get-upload'], cliText.datacubeExtension),
  ok('E4', 'jobs repair-run', 'jobs repair-run', cliText.seeSdkSrcServices, ['jobs repair-run']),
  ok('E4', 'jobs submit', 'runs submit', cliText.seeSdkSrcServices, ['runs submit']),
  ok('E4', cliText.sqlWarehouseConnectionDetails, 'warehouses get-connection', cliText.seeSdkSrcServices, ['warehouses get-connection'], cliText.datacubeExtension),
  ok('E4', cliText.queryVersionHistory, 'queries list-versions/get-version/restore-version', cliText.seeSdkSrcServices, ['queries list-versions', 'queries get-version', 'queries restore-version'], cliText.datacubeExtension),
  ok('E4', cliText.lakeviewGetPublishedTrashRemainingVerbs, 'dashboards get-version/delete/set-tags/pause-schedule/resume-schedule/read-widget/run-widget', cliText.seeSdkSrcServices, ['dashboards get-version', 'dashboards delete', 'dashboards set-tags', 'dashboards pause-schedule', 'dashboards resume-schedule', 'dashboards read-widget', 'dashboards run-widget']),
  ok('E4', 'lakeview (alias)', 'lakeview get-version/delete/set-tags/pause-schedule/resume-schedule/read-widget/run-widget', cliText.seeSdkSrcServices, ['lakeview get-version', 'lakeview delete', 'lakeview set-tags', 'lakeview pause-schedule', 'lakeview resume-schedule', 'lakeview read-widget', 'lakeview run-widget']),
  ok('E4', cliText.appsDraftsVersionsWidgets, 'apps get-draft/get-published/get-version/save-draft/read-widget/run-widget/propose', cliText.seeSdkSrcServices, ['apps get-draft', 'apps get-published', 'apps get-version', 'apps save-draft', 'apps read-widget', 'apps run-widget', 'apps propose']),
  ok('E4', 'service-principal-secrets list', 'service-principals list-tokens', cliText.seeSdkSrcServices, ['service-principals list-tokens']),
  ok('E4', cliText.connectionsUpdatePasswordDatabaseIngestion, 'connections set-password/start-ingestion/get-ingestion', cliText.seeSdkSrcServices, ['connections set-password', 'connections start-ingestion', 'connections get-ingestion']),
  ok('E4', 'genie create-space/update-space/list-conversations/get-message/get-message-query-result/send-message-feedback', 'tess-agents create/update/list-conversations/get-message/get-message-result/feedback', cliText.seeSdkSrcServices, ['tess-agents create', 'tess-agents update', 'tess-agents list-conversations', 'tess-agents get-message', 'tess-agents get-message-result', 'tess-agents feedback']),
  ok('E4', cliText.workspaceImportExportByIdCloneMove, 'workspace import-url/export-folder/clone/move/delete-folder/shared-with-me', cliText.seeSdkSrcServices, ['workspace import-url', 'workspace export-folder', 'workspace clone', 'workspace move', 'workspace delete-folder', 'workspace shared-with-me']),
  ok('E4', '-', 'assets create/get/create-version/get-version', cliText.seeSdkSrcServices, ['assets create', 'assets get', 'assets create-version', 'assets get-version'], cliText.datacubeExtension),
  ok('E4', '-', 'datasets get-version/history/insights/lineage', cliText.seeSdkSrcServices, ['datasets get-version', 'datasets history', 'datasets insights', 'datasets lineage'], cliText.datacubeExtension),
  ok('E4', '-', 'activity recents/favorites/summary/record-visit/add-favorite/remove-favorite', cliText.seeSdkSrcServices, ['activity recents', 'activity favorites', 'activity summary', 'activity record-visit', 'activity add-favorite', 'activity remove-favorite'], cliText.datacubeExtension),
  ok('E4', '-', 'feedback send/list', cliText.seeSdkSrcServices, ['feedback send', 'feedback list'], cliText.datacubeExtension),
  ok('E4', '-', 'workspace-files create/get/save', cliText.seeSdkSrcServices, ['workspace-files create', 'workspace-files get', 'workspace-files save'], cliText.datacubeExtension),
  ok('E4', cliText.workspaceSearch, 'search query', cliText.seeSdkSrcServices, ['search query'], cliText.datacubeExtension),
  ok('E4', '-', 'principals list', cliText.seeSdkSrcServices, ['principals list'], cliText.datacubeExtension),
  ok('E4', '-', 'installation get', cliText.seeSdkSrcServices, ['installation get'], cliText.datacubeExtension),
  ok('E4', '-', 'backups get/get-restore-plan', cliText.seeSdkSrcServices, ['backups get', 'backups get-restore-plan'], cliText.datacubeExtension),
  ok('E4', '-', 'engines list/capabilities', cliText.seeSdkSrcServices, ['engines list', 'engines capabilities'], cliText.datacubeExtension),
  ok('E4', '-', 'notification-deliveries create/get', cliText.seeSdkSrcServices, ['notification-deliveries create', 'notification-deliveries get'], cliText.datacubeExtension),
  ok('E4', cliText.notebooksById, 'notebooks create/get/save/export/list-versions/get-version/execute/get-execution/advance/list-outputs', cliText.seeSdkSrcServices, ['notebooks create', 'notebooks get', 'notebooks save', 'notebooks export', 'notebooks list-versions', 'notebooks get-version', 'notebooks execute', 'notebooks get-execution', 'notebooks advance', 'notebooks list-outputs'], cliText.datacubeExtension),
  ok('E4', '-', 'orchestration list/list-runs/create/create-version/get-version/edit-version/publish/start/get-execution/advance', cliText.seeSdkSrcServices, ['orchestration list', 'orchestration list-runs', 'orchestration create', 'orchestration create-version', 'orchestration get-version', 'orchestration edit-version', 'orchestration publish', 'orchestration start', 'orchestration get-execution', 'orchestration advance'], cliText.datacubeExtension),
  ok('E4', cliText.servingEndpointsExternalProviders, 'model-providers create/get/update/test', cliText.seeSdkSrcServices, ['model-providers create', 'model-providers get', 'model-providers update', 'model-providers test']),
  ok('E4', 'model-registry', 'models create/get/create-version/get-invocation', cliText.seeSdkSrcServices, ['models create', 'models get', 'models create-version', 'models get-invocation']),
  ok('E4', '-', 'routing-policies create/get/create-version/decide', cliText.seeSdkSrcServices, ['routing-policies create', 'routing-policies get', 'routing-policies create-version', 'routing-policies decide'], cliText.datacubeExtension),
  ok('E4', '-', 'memories list/get/history/create/recall/forget', cliText.seeSdkSrcServices, ['memories list', 'memories get', 'memories history', 'memories create', 'memories recall', 'memories forget'], cliText.datacubeExtension),
  ok('E4', '-', 'tess default-agent/register-agent/update-agent/get-agent/invoke/get-invocation/create-document/update-document/get-document', cliText.seeSdkSrcServices, ['tess default-agent', 'tess register-agent', 'tess update-agent', 'tess get-agent', 'tess invoke', 'tess get-invocation', 'tess create-document', 'tess update-document', 'tess get-document'], cliText.datacubeExtension),
  ok('E4', '-', 'conversations list/create/get/update/forget/fork/cancel/approve-step/reject-step/feedback', cliText.seeSdkSrcServices, ['conversations list', 'conversations create', 'conversations get', 'conversations update', 'conversations forget', 'conversations fork', 'conversations cancel', 'conversations approve-step', 'conversations reject-step', 'conversations feedback'], cliText.datacubeExtension),
  ok('E4', '-', 'tess-assistant generate-sql/explain-sql/fix-sql/generate-notebook/describe-catalog/ask-catalog/dashboard-widget/describe-automation/get-response', cliText.seeSdkSrcServices, ['tess-assistant generate-sql', 'tess-assistant explain-sql', 'tess-assistant fix-sql', 'tess-assistant generate-notebook', 'tess-assistant describe-catalog', 'tess-assistant ask-catalog', 'tess-assistant dashboard-widget', 'tess-assistant describe-automation', 'tess-assistant get-response'], cliText.datacubeExtension),
  ok('E4', '-', 'connectors create/list/get', cliText.seeSdkSrcServices, ['connectors create', 'connectors list', 'connectors get'], cliText.datacubeExtension),
  ok('E4', '-', 'ingestions upload/list/get/decide-drift', cliText.seeSdkSrcServices, ['ingestions upload', 'ingestions list', 'ingestions get', 'ingestions decide-drift'], cliText.datacubeExtension),
  ok('E4', '-', 'tess exec', 'POST /v1/tess-agents/{id}/conversations/{conversationId}/messages', ['tess exec'], cliText.datacubeExtensionNoninteractiveQuestion),
  ok('E4','-','resume','GET /v1/tess-conversations',['resume'],cliText.datacubeExtensionResumeAConversation),
  ok('E4','-','mcp',cliText.sdkCatalogOntologySqlAndActionPreview,['mcp'],cliText.datacubeExtensionStdioProtocol),
  gap('E3', 'clean-rooms', '/v1/clean-rooms', 'em construção: o servidor já registra clean rooms, colaboradores, ativos e auditoria (CAT-08, fatia 1); o comando da CLI e a execução de notebooks vêm nas próximas fatias'),
  out('E3', 'secrets, clusters, instance-pools, libraries, experiments, serving-endpoints, bundle, vector-search-*, account, marketplace', cliText.outsideV1NoConceptOrRouteIn),
];
