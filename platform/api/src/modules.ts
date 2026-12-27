import documentAgentsModule from './modules/document-agents.ts';
import featuresModule from './modules/features.ts';
// API module log: one line per module (only file shared among F1 tasks).
import type { ApiModule } from './module.ts';
import registeredModels from './modules/registered-models.ts';
import experiments from './modules/experiments.ts';
import objectMetadata from './modules/object-metadata.ts';
import certification from './modules/certification.ts';
import accessDestinations from './modules/access-request-destinations.ts';
import externalData from './modules/external-data.ts';
import skills from './modules/skills.ts';
import secretScopes from './modules/secret-scopes.ts';
import cleanRooms from './modules/clean-rooms.ts';
import dataPolicies from './modules/data-policies.ts';
import dataQuality from './modules/data-quality.ts';
import governance from './modules/governance.ts';
import auditRead from './modules/audit-read.ts';
import health from './modules/health.ts';
import session from './modules/session.ts';
import settings from './modules/settings.ts';
import platformConfig from './modules/platform-config.ts';
import usage from './modules/usage.ts';
import systemTables from './modules/system-tables.ts';
import budgets from './modules/budgets.ts';
import installationUpdate from './modules/installation-update.ts';
import account from './modules/account.ts';
import policy from './modules/policy.ts';
import permissions from './modules/permissions.ts';
import search from './modules/search.ts';
import catalog from './modules/catalog.ts';
import discover from './modules/discover.ts';
import catalogs from './modules/catalogs.ts';
import volumes from './modules/volumes.ts';
import activity from './modules/activity.ts';
import files from './modules/files.ts';
import feedback from './modules/feedback.ts';
import ideas from './modules/ideas.ts';
import ontology from './modules/ontology.ts';
import propertyRegistry from './modules/property-registry.ts';
import objectInterfaces from './modules/object-interfaces.ts';
import map from './modules/map.ts';
import mapRegions from './modules/map-regions.ts';
import objectExplorations from './modules/object-explorations.ts';
import ontologyBranches from './modules/ontology-branches.ts';
import ontologySuggestions from './modules/ontology-suggestions.ts';
import ontologyAnalysis from './modules/ontology-analysis.ts';
import ontologyFunctions from './modules/ontology-functions.ts';
import actions from './modules/actions.ts';
import alerts from './modules/alerts.ts';
import automate from './modules/automate.ts';
import approvalInbox from './modules/approval-inbox.ts';
import notifications from './modules/notifications.ts';
import installation from './modules/installation.ts';
import runs from './modules/runs.ts';
import runtimes from './modules/runtimes.ts';
import sqlGateway from './modules/sql-gateway.ts';
import computeLifecycle from './modules/compute-lifecycle.ts';
import queries from './modules/queries.ts';
import querySnippets from './modules/query-snippets.ts';
import marketplace from './modules/marketplace.ts';
import openSharing from './modules/open-sharing.ts';
import openSharingProtocol from './modules/open-sharing-protocol.ts';
import openSharingActivation from './modules/open-sharing-activation.ts';
import openSharingOidc from './modules/open-sharing-oidc.ts';
import openSharingProviders from './modules/open-sharing-providers.ts';
import openSharingCatalogs from './modules/open-sharing-catalogs.ts';
import openSharingNotebooks from './modules/open-sharing-notebooks.ts';
import openSharingVolumes from './modules/open-sharing-volumes.ts';
import openSharingModels from './modules/open-sharing-models.ts';
import migrationProjects from './modules/migration-projects.ts';
import hostedApps from './modules/hosted-apps.ts';
import visualPrep from './modules/visual-prep.ts';
import metricViews from './modules/metric-views.ts';
import queryhistory from './modules/queryhistory.ts';
import workspace from './modules/workspace.ts';
import notebooks from './modules/notebooks.ts';
import collaboration from './modules/collaboration.ts';
import pipelines from './modules/pipelines.ts';
import jobs from './modules/jobs.ts';
import models from './modules/models.ts';
import {tessAccount} from './modules/tess-account.ts';
import playground from './modules/playground.ts';
import aiGateway from './modules/ai-gateway.ts';
import codingAgents from './modules/coding-agents.ts';
import logic from './modules/logic.ts';
import evaluations from './modules/evaluations.ts';
import backups from './modules/backups.ts';
import ingestion from './modules/ingestion.ts';
import memories from './modules/memories.ts';
import tess from './modules/tess.ts';
import tessAssistant from './modules/tess-assistant.ts';
import tessAgents from './modules/tess-agents.ts';
import tessMcp from './modules/tess-mcp.ts';
import tessConnectors from './modules/tess-connectors.ts';
import agentStudio from './modules/agent-studio.ts';
import apps from './modules/apps.ts';
import dashboards from './modules/dashboards.ts';
import dashboardSchedules from './modules/dashboard-schedules.ts';
import developerConsole from './modules/developer-console.ts';
import partnerConnect from './modules/partner-connect.ts';
import dataClassification from './modules/data-classification.ts';
import mediaExtraction from './modules/media-extraction.ts';
import documentParsing from './modules/document-parsing.ts';
import semanticSearch from './modules/semantic-search.ts';
import aiSearchEndpoints from './modules/ai-search-endpoints.ts';
import markings from './modules/markings.ts';
import checkpoints from './modules/checkpoints.ts';
import gitFolders from './modules/git-folders.ts';
import lakebase from './modules/lakebase.ts';
import bundles from './modules/bundles.ts';

export const modules: ApiModule[] = [
  documentAgentsModule,
  featuresModule,
  registeredModels,
  experiments,
  semanticSearch,
  aiSearchEndpoints,
  mediaExtraction,
  documentParsing,
  markings,
  checkpoints,
  dataPolicies,
  dataQuality,
  governance,
  objectMetadata,
  certification,
  accessDestinations,
  externalData,
  skills,
  secretScopes,
  cleanRooms,
  auditRead,
  health,
  session,
  settings,
  platformConfig,
  usage,
  systemTables,
  budgets,
  installationUpdate,
  account,
  policy,
  permissions,
  search,
  catalog,
  discover,
  catalogs,
  volumes,
  activity,
  feedback,
  ideas,
  files,
  ontology,
  propertyRegistry,
  objectInterfaces,
  map,
  mapRegions,
  objectExplorations,
  ontologyAnalysis,
  ontologyBranches,
  ontologySuggestions,
  ontologyFunctions,
  actions,
  alerts,
  automate,
  approvalInbox,
  notifications,
  installation,
  runs,
  runtimes,
  sqlGateway,
  computeLifecycle,
  queries,
  querySnippets,
  marketplace,
  openSharing,
  openSharingProtocol,
  openSharingActivation,
  openSharingOidc,
  openSharingProviders,
  openSharingCatalogs,
  migrationProjects,
  hostedApps,
  visualPrep,
  metricViews,
  queryhistory,
  workspace,
  gitFolders,
  lakebase,
  bundles,
  notebooks,
  openSharingNotebooks,
  openSharingVolumes,
  openSharingModels,
  collaboration,
  pipelines,
  jobs,
  models,
  tessAccount,
  playground,
  aiGateway, codingAgents,
  logic,
  evaluations,
  backups,
  ingestion,
  memories,
  tess,
  tessAssistant,
  tessAgents,
  tessMcp,
  tessConnectors,
  agentStudio,
  apps,
  dashboards,
  dashboardSchedules,
  developerConsole,
  partnerConnect,
  dataClassification,
];
