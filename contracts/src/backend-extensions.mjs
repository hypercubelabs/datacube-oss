// Common integration points from fronts DAT-77 to DAT-80. Each front changes
// only its module; published contracts and consumers continue to add.
import * as pipelines from './pipeline-management.mjs';
import * as connections from './database-connections.mjs';
import * as odata from './odata-connections.mjs';
import * as custom from './custom-connectors.mjs';
import * as managed from './managed-connectors.mjs';
import * as foreignCatalogs from './foreign-catalogs.mjs';
import * as partnerConnect from './partner-connect.mjs';
import * as aiUsage from './ai-usage.mjs';
import * as compute from './compute-management.mjs';
import * as aiSearchEndpoints from './ai-search-endpoints.mjs';
import * as identity from './identity-management.mjs';
import * as workshop from './workshop.mjs';
import * as ontologyAnalysis from './ontology-analysis.mjs';
import * as developerConsole from './developer-console.mjs';

import * as objectMetadata from './object-metadata.mjs';
import * as dataPolicies from './data-policies.mjs';
import * as dataClassification from './data-classification.mjs';
import * as markings from './markings.mjs';
import * as checkpoints from './checkpoints.mjs';
import * as governanceAbac from './governance-abac.mjs';
import * as catalogGovernance from './catalog-governance.mjs';
import * as accessDestinations from './access-request-destinations.mjs';
import * as lineageList from './lineage-list.mjs';
import * as certification from './certification.mjs';
import * as dataQuality from './data-quality.mjs';
import * as ontologyFunctions from './ontology-functions.mjs';
import * as map from './map.mjs';
import * as objectStorage from './object-storage.mjs';
import * as externalData from './external-data.mjs';
import * as budgets from './budgets.mjs';
import * as installationUpdate from './installation-update.mjs';
import * as objectExplorations from './object-explorations.mjs';
import * as actionProcess from './action-process.mjs';
import * as discoverManagement from './discover-management.mjs';
import * as gitFolders from './git-folders.mjs';
import * as ideas from './ideas.mjs';
import * as lakebase from './lakebase.mjs';
import * as syncedTables from './synced-tables.mjs';
import * as lakebaseCdf from './lakebase-cdf.mjs';
import * as hostedApps from './hosted-apps.mjs';
import * as secretScopes from './secret-scopes.mjs';
import * as cleanRooms from './clean-rooms.mjs';
import * as skills from './skills.mjs';
import * as aiGatewayGovernance from './ai-gateway-governance.mjs';
import * as account from './account.mjs';
export const backendExtensions = [externalData,budgets,installationUpdate,account,dataQuality,dataClassification,markings,checkpoints,certification,lineageList,accessDestinations,catalogGovernance,dataPolicies,governanceAbac, objectMetadata, pipelines, connections, odata, custom, managed, foreignCatalogs, partnerConnect, aiUsage, compute, aiSearchEndpoints, identity, workshop, ontologyAnalysis, developerConsole, ontologyFunctions, map, objectStorage, objectExplorations, actionProcess, discoverManagement, gitFolders, lakebase, syncedTables, lakebaseCdf,ideas,hostedApps,secretScopes,cleanRooms,skills,aiGatewayGovernance];
export const extensionSchemas = Object.assign({}, ...backendExtensions.map(extension => extension.schemas));
export const extensionExamples = Object.assign({}, ...backendExtensions.map(extension => extension.examples));
export const extensionRejected = backendExtensions.flatMap(extension => extension.rejected);
/** Valid variants beyond the main example of each schema (alternative forms of the same contract, such as the types of SaaS connection). */
export const extensionVariants = backendExtensions.flatMap(extension => extension.variants ?? []);
export const extensionEndpoints = backendExtensions.flatMap(extension => extension.endpoints);
export function decorateExtensionOperation(method, path, operation) {
  for (const extension of backendExtensions) extension.decorateOperation?.(method, path, operation);
}
