export {discoverOverview,domainsOfTags,domainIdsOfTags,liveDomains} from './discover.ts';
export {createOpenSharingDelivery} from './open-sharing-delivery.ts';
export {openSharingContext} from './open-sharing-context.ts';
export {openSharingReceived} from './open-sharing-received.ts';
export {createOpenSharingNotebooks,consumeOpenSharingNotebookClaim} from './open-sharing-notebooks.ts';
export type {OpenSharingNotebookSnapshotPort,OpenSharingNotebookClaim,OpenSharingNotebookContent,OpenSharingNotebookCapture,OpenSharingNotebookPreview,OpenSharingNotebookMember} from './open-sharing-notebooks.ts';
export {createOpenSharingVolumes,consumeOpenSharingVolumeClaim} from './open-sharing-volumes.ts';
export {createOpenSharingModels,consumeOpenSharingModelClaim} from './open-sharing-models.ts';
export type {OpenSharingModelPort,OpenSharingModelClaim,OpenSharingModelCapture,OpenSharingModelBinding,OpenSharingModelVersionBinding,OpenSharingModelArtifact,OpenSharingModelMember,OpenSharingModelRequest} from './open-sharing-models.ts';
export type {OpenSharingVolumePort,OpenSharingVolumeClaim,OpenSharingVolumeCapture,OpenSharingVolumeBinding,OpenSharingVolumeFile,OpenSharingVolumeMember,OpenSharingVolumeRequest,OpenSharingVolumeEntriesQuery,OpenSharingVolumeType} from './open-sharing-volumes.ts';
export {openSharingProtocolAssets,protocolIdentity} from './open-sharing-protocol.ts';
export type {ProtocolAsset} from './open-sharing-protocol.ts';
export {createOpenRecipientActivationService,verifyRecipientActivationTicket,consumeOpenRecipientCredentialClaim,consumeOpenRecipientRevocationClaim,openRecipientCredentialBinding} from './open-sharing-activation.ts';
export type {OpenRecipientCredentialClaim,OpenRecipientCredentialGrant,OpenRecipientCredentialsPort,OpenRecipientRevocationClaim} from './open-sharing-activation.ts';
export {createOpenRecipientLifecycle} from './open-sharing-recipients.ts';
export {createOpenSharingRemoval} from './open-sharing-removal.ts';
export type {OpenRecipientMailPort} from './open-sharing-recipients.ts';
export {createOpenRecipientOidc,openRecipientOidcBinding,recipientAudience,oidcEndpoints} from './open-sharing-oidc.ts';
export type {OpenRecipientOidcBinding,OpenRecipientOidcOptions} from './open-sharing-oidc.ts';
export {createOpenSharingProviders,sharingProviderEndpoint,sharingProviderRow} from './open-sharing-providers.ts';
export type {OpenSharingProviders,SharingProviderCredential,SharingProviderOptions,SharingProviderRow,SharingProviderVaultPort} from './open-sharing-providers.ts';
export {toSharingTable,sharingTableRows} from './open-sharing-tables.ts';
export type {SharingTableAccess,SharingTableRow} from './open-sharing-tables.ts';
export type {StoredDomain} from './discover.ts';
export {createDiscoverService,canManageDiscover,discoverPermissionTarget} from './discover-domains.ts';
// Logical Catalogue of the Data Group (DAT-32, A05): Workspace assets and their versions, datasets with evolutionary
// schema and snapshot commit by compare-and-swap, lineage from known receipts and results paged with the policy
// applied to SQL. Each operation runs in the transaction of the tenant (withTenant) already opened by the caller, with
// the Main resolved by identity; policy decision, effect, search index and track stay in the same transaction.
import { Refusal } from '@datacube/contracts-ts';
import { createFunctionsService } from './functions.ts';
import { expandNestedGroups } from './groups.ts';
import type { DecideOptions } from '@datacube/policy';
import type { TenantSession } from '@datacube/db';
import type { Catalog, CatalogPage, CatalogSchema, CatalogSchemaPage, CommitReceipt, DatasetHistoryPage, DatasetVersion, FolderPage, Lineage, ResultPage, SharedWithMePage, TableDetail, TablePage, TrashPage, Version, WorkspaceAsset, WorkspaceEntry, WorkspaceTree } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { certifyWorkspaceAsset } from './certification.ts';
import type { Certification } from './certification.ts';
export { certificationOf,certificationsOf,assertCertificationAssignment,certificationKey } from './certification.ts';
export { createExternalDataService, storageCredentialSecretId, externalVolumeStorage } from './external-data.ts';
export type { ExternalDataService, CredentialVault, ExternalLineageLink, ExternalVolumeStorage } from './external-data.ts';
export { resolveExternalPath, externalPath, externalLocationInUse } from './external-paths.ts';
export type { ExternalPath } from './external-paths.ts';
export { createCatalogSecretsService, catalogSecretId } from './catalog-secrets.ts';
export type { CatalogSecretsService } from './catalog-secrets.ts';
export { createSkillsService, skillPermissionTarget, parseSkillHeader, SKILL_LIMITS } from './skills.ts';
export type { SkillsService } from './skills.ts';
export { createMetastoreService, installationStorageRoot, DEFAULT_METASTORE_NAME } from './metastore.ts';
export type { MetastoreService } from './metastore.ts';
import { datasetAccess } from './access.ts';
import { datasetNamespaceUse } from './namespace-use.ts';
import type { DatasetAccess } from './access.ts';
import { isAssetLive,createAsset, getAsset, getVersion, createVersion, tombstoneAsset, updateAsset, rebuildSearchIndex } from './assets.ts';
import type { AssetChange } from './assets.ts';
import { commitSnapshot, datasetHead, datasetHeadDetail, getDatasetVersion, receiptOfRun } from './datasets.ts';
import { getDatasetHistory } from './history.ts';
import type { CommitInput, DatasetHeadDetail } from './datasets.ts';
import { getLineage, recordLineage } from './lineage.ts';
import { lineageActivityRetained, lineageColumnPairs, listDatasetLineage, describeLineageDataset } from './lineage-activity.ts';
import type { DatasetLineageFilter } from './lineage-activity.ts';
import { Denied } from './outcome.ts';
import type { SnapshotPublisher } from './publisher.ts';
import type { TableStorageDetails } from './table-details.ts';
export type { TableStorageDetails } from './table-details.ts';
import { cloneDerivedResult, purgeExpiredResults, readResult, readAssistantSample, storeDerivedResult, storeResult } from './results.ts';
import type { CloneDerivedResultInput, DerivedSourceAccess, ReadResultQuery, StoreDerivedResultInput, StoreResultInput } from './results.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { getCatalogWorkspaces,putCatalogWorkspaces } from './catalog-workspaces.ts';
import { inCatalog,droppedDatasetContext } from './catalog-context.ts';
export { catalogSearchScope } from './catalog-context.ts';
import type { CatalogWorkspaces } from '@datacube/contracts-ts';
import { listAssetMetadata, setAssetTags } from './list-metadata.ts';
import type { AssetListQuery, ListMetadata } from './list-metadata.ts';
import type { AssetTags } from '@datacube/contracts-ts';
export { assetNames, touchAsset, validateListQuery } from './list-metadata.ts';
export type { AssetListQuery, ListMetadata } from './list-metadata.ts';
import { describeNamespace, createCatalog, createSchema, ensureDefaultNamespaces, listCatalogs, listSchemas, loadSchema,schemaAccess } from './namespaces.ts';
import { getCatalogMetadata, getSchemaMetadata, hydrateTableMetadata, updateCatalogMetadata, updateColumnMetadata, updateSchemaMetadata, updateTableMetadata } from './metadata.ts';
import { backfillTableNames, dedupeKeysOfDataset, datasetOfTable, describeDataset, getTable, listTables, moveTable, registerTable, tableAccess, tableDataset, tableOfDataset } from './tables.ts';
import { foreignTableAccess, foreignTableRow, isForeignCatalog, visibleForeignTables } from './foreign-tables.ts';
import { isSharingCatalog, sharingTableAccess, sharingTableRow, visibleSharingTables } from './open-sharing-tables.ts';
import type { SharingTableAccess, SharingTableRow } from './open-sharing-tables.ts';
import type { ForeignTableAccess, ForeignTableRow } from './foreign-tables.ts';
import type { TableName } from './tables.ts';
import type { SqlPolicyFunctions } from './data-policies.ts';
import { defaultCatalog, defaultSchema } from './names.ts';
import { dropTable, listDroppedTables, restoreDroppedTable } from './dropped-tables.ts';
import { deleteNamespace } from './namespace-delete.ts';
import type { NamespaceVolumes } from './namespace-governance.ts';
import { descriptionContext } from './description-context.ts';
import type { DescriptionContext,DescriptionKind } from './description-context.ts';
export type { DescriptionContext,DescriptionKind } from './description-context.ts';
import { resolveWorkspaceFolder, registerWorkspaceContent, placeWorkspaceContent, workspaceContentLocation, workspaceContentUnder, readWorkspaceFolder, getWorkspaceEntry, resolveWorkspacePath, workspaceTree, listFolder, folderEntriesAfter, createFolder, changeWorkspaceEntry, deleteFolder, trashEntry, describeWorkspaceEntry, listSharedWithMe, listTrash, restoreFromTrash, purgeTrashItem, emptyTrash } from './workspace.ts';
export { ensureWorkspaceHome, ensureJobCheckoutFolder, registerQueryFile, retireQueryFiles, lockWorkspace, homeFolderOf, freeSiblingName, attachAppFile, purgeExpiredTrash, purgeWorkspaceTrash, tickTrashRetention, trashRetentionDays, assetTrashInfo } from './workspace.ts';
export { purgeExpiredDroppedTables, drainTableCleanup, droppedTableInfo, droppedTableRefusal, droppedTableRetentionDays } from './dropped-tables.ts';
export type { TableCleaner } from './dropped-tables.ts';
export { catalogPermissionTarget } from './permissions.ts';
export {createSecretScopesService,hasSecretScopeKey,secretScopePermissionTarget} from './secret-scopes.ts';
export {createCleanRoomsService,cleanRoomPermissionTarget,maxCleanRoomCollaborators} from './clean-rooms.ts';
export type {CleanRoomExecutor} from './clean-rooms.ts';
export {createCleanRoomOutputs,outputNamesOf,outputPolicyIds,serviceIdentity as cleanRoomServiceIdentity,revokeRule as revokeCleanRoomRule,maxOutputTables,cleanRoomOutputService} from './clean-room-outputs.ts';
export type {CleanRoomOutputs,OutputFileCleaner} from './clean-room-outputs.ts';
export type {CleanRoomsService} from './clean-rooms.ts';
export type {SecretScopesService} from './secret-scopes.ts';
export {hostedTableResourceTarget} from './hosted-table-resource.ts';
export type {HostedTableCapture} from './hosted-table-resource.ts';
import {hostedNamespaceAccess,hostedTableResourceAccess} from './hosted-table-resource.ts';
export { catalogMetadataTarget } from './metadata-target.ts';
export { checkTagAssignments, governedTagDefinitions, createGovernedTagsService, inheritedGovernedTags, isGovernedKey, propagateGovernedTags } from './governed-tags.ts';
export { isMetastoreAdmin } from './governed-tags.ts';
export { createOpenSharingRegistry } from './open-sharing.ts';
export type { OpenSharingContext, OpenSharingQuery } from './open-sharing.ts';
export { createDataPoliciesService, policyQuotas, governanceAccess } from './data-policies.ts';
export { createFunctionsService, functionPermissionTarget, catalogFunctionRow, functionPythonMessage, pythonUdfRuntimes, pythonUdfDependencies, assertEnvironment } from './functions.ts';
export type { FunctionRegistration, CallableFunction } from './functions.ts';
export { expandNestedGroups, listGroupNesting, setGroupNesting } from './groups.ts';
export { parsePolicyExpression, evaluatePolicyExpression, expressionNames } from './policy-expression.ts';
export type { Expression } from './policy-expression.ts';
export { createGovernedTagPermissions } from './governed-tag-permissions.ts';
export { validTagKey, systemTags, tagKeyMessage } from './governed-tag-rules.ts';
export { abacError } from './data-policy-guard.ts';
export { createTagAutomationsService } from './tag-automations.ts';
export type { TagAutomationsOptions } from './tag-automations.ts';
export { createGovernanceSql, parseGovernanceStatement, policySql } from './governance-sql.ts';
export type { SqlCommandResult } from './governance-sql.ts';
export type { SqlPolicyFunction,SqlPolicyFunctions,GovernanceOptions } from './data-policies.ts';
export type { HomeAccount } from './workspace.ts';

export { Denied, hidden, unwrap } from './outcome.ts';
export type { ForeignTableAccess, ForeignTableRow } from './foreign-tables.ts';
export { toForeignTable } from './foreign-tables.ts';
export { isNamespaceUseRefusal } from './namespace-use.ts';
export { ensureDefaultNamespaces, loadCatalog } from './namespaces.ts';
export { grantWorkspaceCatalogDefaults, workspaceCatalogDefaults } from './workspace-grants.ts';
export { backfillTableNames } from './tables.ts';
export { assertName, defaultCatalog, defaultSchema, isTableName, namePattern, normalizeTableName, schemaResourceId, uniqueTableName } from './names.ts';
export type { TableName } from './tables.ts';
export type { CatalogContext } from './runtime.ts';
export type { DatasetAccess } from './access.ts';
export { PublishConflict, PublisherUnavailable } from './publisher.ts';
export type { PublishRequest, PublishResult, SnapshotPublisher } from './publisher.ts';
export { assertCompatibleEvolution, assertLogicalSchema, evolveSchema } from './schema.ts';
export type { SchemaChange, SchemaChangeKind, SchemaEvolution } from './schema.ts';
export { resultAccess, snapshotPublish } from './protocols.ts';
export type { ResultAccessCode, ResultAccessInput, SnapshotPublishCode, Verdict } from './protocols.ts';
export { filterableTypes, loadRowFilter, registerRowFilter, rowFilterDigest } from './rowfilter.ts';
export { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
export { isCivilDate, isUtcTimestamp } from './util.ts';
export { defaultResultLimit, maxFilters, maxResultLimit, maxResultRows, naturalOrder, ownQueryRowCounts } from './results.ts';
export { maxLineageColumns, maxLineageInputs } from './lineage.ts';
export type { AssetChange } from './assets.ts';
export type { CommitInput, DatasetHeadDetail } from './datasets.ts';
export type { CloneDerivedResultInput, DerivedSourceAccess, ReadResultQuery, StoreDerivedResultInput, StoreResultInput } from './results.ts';

export interface CatalogServiceOptions {
  tableDetails?: TableStorageDetails;
  namespaceVolumes?: NamespaceVolumes;
  sqlFunctions?:SqlPolicyFunctions;
  /** Cursor HMAC key (minimum 32 bytes): same as the search, installation secret. */
  cursorKey: Uint8Array;
  /** Policy decision options (the same version key for the session and search). */
  policy: DecideOptions;
  /** Physical catalog publisher (DAT-33). Without it the snapshot commit answers 503; the rest works. */
  publisher?: SnapshotPublisher;
  /** Result cursor validity in seconds (30 to 3600). Standard 600. */
  cursorTtlSeconds?: number;
  /** Declared snapshot retention confirmed in days (1 to 3650). Standard 365. */
  snapshotRetentionDays?: number;
  now?: () => Date;
}

export interface CatalogService {
  hostedNamespaceAccess(s:TenantSession,i:ResolvedIdentity,name:{catalog:string;schema:string},ctx:CatalogContext):Promise<boolean>;
  hostedTableResourceAccess(s:TenantSession,i:ResolvedIdentity,capture:import('./hosted-table-resource.ts').HostedTableCapture,ctx:CatalogContext):Promise<string|null>;
  registerNamespaceDependent(name:string,port:import('./runtime.ts').NamespaceDependent):void;
  isAssetLive(s:TenantSession,workspaceId:string,kind:string,id:string):Promise<boolean>;
  registerAssetTrashDependent(name:string,port:import('./runtime.ts').AssetTrashDependent):void;
  schemaAccess(session:TenantSession,identity:ResolvedIdentity,catalog:string,schema:string,operation:string,context:CatalogContext):Promise<{ref:import('@datacube/contracts-ts').ResourceRef;generation:string;ownerSubjectId:string;policyVersion:string}|Denied>;

  certifyWorkspaceAsset(s:TenantSession,i:ResolvedIdentity,kind:'notebook'|'app',id:string,value:Certification,expected:number,key:string,ctx:CatalogContext):Promise<WorkspaceAsset>;
  lineageActivityRetained: typeof lineageActivityRetained;
  describeLineageDataset(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<{name:string;path:string|null;title:string}|Denied>;
  listDatasetLineage(s:TenantSession,i:ResolvedIdentity,id:string,q:DatasetLineageFilter,runtimeRecorded:(runId:string,workspaceId?:string)=>Promise<boolean>,ctx:CatalogContext):Promise<import('@datacube/contracts-ts').LineagePage|Denied>;
  lineageColumnPairs(s:TenantSession,i:ResolvedIdentity,runId:string,input:import('@datacube/contracts-ts').SnapshotRef,output:import('@datacube/contracts-ts').SnapshotRef,ctx:CatalogContext):Promise<Array<{input:string;output:string}>>;
  descriptionContext(s:TenantSession,i:ResolvedIdentity,kind:DescriptionKind,id:string,ctx:CatalogContext):Promise<DescriptionContext|Denied>;
  deleteNamespace(s:TenantSession,i:ResolvedIdentity,scope:{catalog:string;schema?:string},expected:number,key:string,force:boolean,ctx:CatalogContext):Promise<{deleted:true;volumeIds:string[];storageWorkspaceId?:string}|Denied>;
  rebuildSearchIndex(session: TenantSession, workspaceId: string): Promise<number>;
  listAssetMetadata(s: TenantSession, i: ResolvedIdentity, kind: 'query' | 'app', query: AssetListQuery, ctx: CatalogContext): Promise<{ items: Array<{ id: string; name: string } & ListMetadata>; nextCursor: string | null }>;
  setAssetTags(s: TenantSession, i: ResolvedIdentity, id: string, kind: 'query' | 'app', body: unknown, expected: number, key: string, ctx: CatalogContext): Promise<AssetTags | Denied>;
  resolveWorkspaceFolder(session: TenantSession, identity: ResolvedIdentity, parentId: string | undefined, context: CatalogContext): Promise<WorkspaceEntry | Denied>;
  registerWorkspaceContent(session: TenantSession, identity: ResolvedIdentity, input: {id:string;kind:'alert'|'tess_agent';name:string;parentId?:string}, context: CatalogContext): Promise<void>;
  /** Saves (or changes folder) content from another owner in Workspace; the owner has already decided that the person can change it. */
  placeWorkspaceContent(session: TenantSession, identity: ResolvedIdentity, input: {id:string;kind:'action';name:string;parentId:string}, context: CatalogContext): Promise<{folder:import('@datacube/contracts-ts').ResourceRef;path:string}>;
  workspaceContentLocation(session: TenantSession, identity: ResolvedIdentity, input: {id:string;kind:'action'}, context: CatalogContext): Promise<{folder:import('@datacube/contracts-ts').ResourceRef|null;path:string|null}>;
  /** Location filter: ids of the type content in the folder and subfolders; null when the person does not read the folder. */
  workspaceContentUnder(session: TenantSession, identity: ResolvedIdentity, parentId: string, kind: 'alert', context: CatalogContext): Promise<string[] | null>;
  getWorkspaceEntry(session: TenantSession, identity: ResolvedIdentity, id: string, context: CatalogContext): Promise<WorkspaceEntry | Denied>;
  resolveWorkspacePath(session: TenantSession, identity: ResolvedIdentity, path: string, context: CatalogContext): Promise<WorkspaceEntry | Denied>;
  workspaceTree(session: TenantSession, identity: ResolvedIdentity, context: CatalogContext): Promise<WorkspaceTree | Denied>;
  readWorkspaceFolder(session: TenantSession, identity: ResolvedIdentity, id: string, context: CatalogContext): Promise<WorkspaceEntry | Denied>;
  listFolder(session: TenantSession, identity: ResolvedIdentity, id: string, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<FolderPage | Denied>;
  folderEntriesAfter(session: TenantSession, identity: ResolvedIdentity, id: string, query: {limit: number; after?: import('@datacube/search').CursorKeyset}, context: CatalogContext): Promise<WorkspaceEntry[] | Denied>;
  createFolder(session: TenantSession, identity: ResolvedIdentity, request: unknown, key: string, context: CatalogContext): Promise<WorkspaceEntry | Denied>;
  changeWorkspaceEntry(session: TenantSession, identity: ResolvedIdentity, id: string, request: unknown, revision: number, context: CatalogContext): Promise<WorkspaceEntry | Denied>;
  /** GET /v1/trash: roots erased by the person himself and not purged. */
  listTrash(session: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<TrashPage>;
  /** POST /v1/trash/{id}/restore: returns to the original parent (if any and the person can record) or Home. */
  restoreFromTrash(session: TenantSession, identity: ResolvedIdentity, id: string, revision: number | undefined, context: CatalogContext): Promise<WorkspaceEntry | Denied>;
  /** GET /v1/shared-with-me: policy rules with exact id that grant reading to the person in the last 90 days. */
  listSharedWithMe(session: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<SharedWithMePage>;
  purgeTrashItem(session: TenantSession, identity: ResolvedIdentity, id: string, context: CatalogContext): Promise<{ purged: number } | Denied>;
  emptyTrash(session: TenantSession, identity: ResolvedIdentity, context: CatalogContext): Promise<{ purged: number }>;
  deleteFolder(session: TenantSession, identity: ResolvedIdentity, id: string, revision: number, context: CatalogContext): Promise<{ revision: number } | Denied>;
  /** Move to Trash from a query or dashboard (DAT-55); optional `revision`. */
  trashEntry(session: TenantSession, identity: ResolvedIdentity, id: string, revision: number | undefined, context: CatalogContext): Promise<WorkspaceEntry | Denied>;
  createAsset(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: CatalogContext): Promise<WorkspaceAsset | Denied>;
  getAsset(session: TenantSession, identity: ResolvedIdentity, assetId: string, context: CatalogContext): Promise<WorkspaceAsset | Denied>;
  updateAsset(session: TenantSession, identity: ResolvedIdentity, assetId: string, change: AssetChange, expectedRevision: number, context: CatalogContext): Promise<WorkspaceAsset | Denied>;
  tombstoneAsset(session: TenantSession, identity: ResolvedIdentity, assetId: string, reason: 'user_request' | 'retention' | 'administrative', context: CatalogContext): Promise<{ revision: number } | Denied>;
  createVersion(session: TenantSession, identity: ResolvedIdentity, assetId: string, request: unknown, expectedRevision: number, idempotencyKey: string, context: CatalogContext): Promise<Version | Denied>;
  getVersion(session: TenantSession, identity: ResolvedIdentity, assetId: string, version: string, context: CatalogContext): Promise<Version | Denied>;
  /** Internal use of the dispatcher: private schema; PageReader applies policy before the engine. No HTTP route. */
  getDatasetMaterializationVersion(session: TenantSession, identity: ResolvedIdentity, datasetId: string, version: string, context: CatalogContext): Promise<DatasetVersion | Denied>;
  getDatasetVersion(session: TenantSession, identity: ResolvedIdentity, datasetId: string, version: string, context: CatalogContext): Promise<DatasetVersion | Denied>;
  getDatasetHistory(session: TenantSession, identity: ResolvedIdentity, datasetId: string, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<DatasetHistoryPage | Denied>;
  commitSnapshot(session: TenantSession, identity: ResolvedIdentity, input: CommitInput, context: CatalogContext): Promise<CommitReceipt | Denied>;
  /** Current dataset snapshot (null = no commit) or null if the dataset does not exist. For execution service, without policy: the caller has already decided access. */
  datasetHead(session: TenantSession, workspaceId: string, datasetId: string): Promise<{ snapshotId: string | null } | null>;
  /** Current snapshot of the dataset with version, SnapshotRef, schema and commit instant (null = does not exist, excluded or without commit).For projection of ontology, without policy: who calls is platform code. */
  datasetHeadDetail(session: TenantSession, workspaceId: string, datasetId: string): Promise<DatasetHeadDetail | null>;
  /** I note that a run already has in the logical catalog for the dataset (any attempt), or null. For the reconciler, without politics. */
  receiptOfRun(session: TenantSession, workspaceId: string, datasetId: string, runId: string, runWorkspaceId?: string): Promise<CommitReceipt | null>;
  /** Dataset read access for the storage gateway (DAT-33), including policy, columns, row filter and current snapshot. */
  datasetAccess(session: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<DatasetAccess | Denied>;
  /** USE CATALOG and USE SCHEMA of those who use the dataset by the name of the catalog (saved query): null = you can use it; otherwise 403 that says the privilege that is missing. */
  datasetNamespaceUse(session: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<Denied | null>;
  recordLineage(session: TenantSession, identity: ResolvedIdentity, request: { receiptId: string; lineage: unknown }, context: CatalogContext): Promise<Lineage | Denied>;
  getLineage(session: TenantSession, identity: ResolvedIdentity, lineageId: string, context: CatalogContext): Promise<Lineage | Denied>;
  storeResult(session: TenantSession, identity: ResolvedIdentity, input: StoreResultInput, context: CatalogContext): Promise<{ resultId: string; expiresAt: string } | Denied>;
  /** Result of a query on one or more entries (DAT-39): guard the access of each entry and only serves it to those who requested the run, until the access does not decrease. For the run commit, with the ExecutionSpec Main. */
  storeDerivedResult(session: TenantSession, identity: ResolvedIdentity, input: StoreDerivedResultInput, context: CatalogContext): Promise<{ resultId: string; expiresAt: string } | Denied>;
  /** Trusted copy of the already authorized result; not exposed by HTTP. */
  cloneDerivedResult(session: TenantSession, identity: ResolvedIdentity, input: CloneDerivedResultInput, context: CatalogContext): Promise<{ resultId: string; expiresAt: string } | Denied>;
  readResult(session: TenantSession, identity: ResolvedIdentity, resultId: string, query: ReadResultQuery, context: CatalogContext): Promise<ResultPage | Denied>;
  /** Limited internal sample; authenticated token preserves envelope after grants unrelated to data. */
  readAssistantSample(session:TenantSession,identity:ResolvedIdentity,resultId:string,authorizationToken:string|null,context:CatalogContext):Promise<{page:ResultPage;authorizationToken:string}|Denied>;
  purgeExpiredResults(session: TenantSession): Promise<number>;
  /** GET /v1/catalogs: catalogs that policy lets read by name. */
  listCatalogs(session: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<CatalogPage>;
  createCatalog(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: CatalogContext): Promise<Catalog | Denied>;
  getCatalogMetadata(session: TenantSession, identity: ResolvedIdentity, name: string, context: CatalogContext): Promise<Catalog | Denied>;
  getCatalogWorkspaces(session:TenantSession,identity:ResolvedIdentity,name:string,context:CatalogContext):Promise<CatalogWorkspaces|Denied>;
  putCatalogWorkspaces(session:TenantSession,identity:ResolvedIdentity,name:string,request:unknown,expected:number,key:string,context:CatalogContext):Promise<CatalogWorkspaces|Denied>;
  updateCatalogMetadata(session: TenantSession, identity: ResolvedIdentity, name: string, request: unknown, expected: number, idempotencyKey: string, context: CatalogContext): Promise<Catalog | Denied>;
  listSchemas(session: TenantSession, identity: ResolvedIdentity, catalog: string, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<CatalogSchemaPage | Denied>;
  createSchema(session: TenantSession, identity: ResolvedIdentity, catalog: string, request: unknown, idempotencyKey: string, context: CatalogContext): Promise<CatalogSchema | Denied>;
  getSchemaMetadata(session: TenantSession, identity: ResolvedIdentity, catalog: string, name: string, context: CatalogContext): Promise<CatalogSchema | Denied>;
  updateSchemaMetadata(session: TenantSession, identity: ResolvedIdentity, catalog: string, name: string, request: unknown, expected: number, idempotencyKey: string, context: CatalogContext): Promise<CatalogSchema | Denied>;
  listTables(session: TenantSession, identity: ResolvedIdentity, catalog: string, schema: string, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<TablePage | Denied>;
  getTable(session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext): Promise<TableDetail | Denied>;
  /** Foreign table (DAT-248, CON-05): SELECT in her dataset plus USE CATALOG and USE SCHEMA; 404 equal to denied and nonexistent. The catalog may be from another workspace (link). */
  foreignTableAccess(session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext): Promise<ForeignTableAccess | Denied>;
  /** Foreign visible catalogue tables (each by policy itself); Denied when the catalog does not exist for the person. */
  foreignTables(session: TenantSession, identity: ResolvedIdentity, catalog: string, schema: string | undefined, context: CatalogContext): Promise<ForeignTableRow[] | Denied>;
  /** Trust code (the foreign catalog service), without policy: the line by canonical name in the original workspace. */
  foreignTableRow(session: TenantSession, workspaceId: string, name: TableName): Promise<ForeignTableRow | null>;
  isForeignCatalog(session: TenantSession, workspaceId: string, catalog: string): Promise<boolean>;
  /** Shared catalogue tables OpenSharing (DAT-248, CON-06): SELECT + USE by the same foreign rule; lines by the consumer reader in the API. */
  sharingTableAccess(session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext): Promise<SharingTableAccess | Denied>;
  sharingTables(session: TenantSession, identity: ResolvedIdentity, catalog: string, schema: string | undefined, context: CatalogContext): Promise<SharingTableRow[] | Denied>;
  sharingTableRow(session: TenantSession, workspaceId: string, name: TableName): Promise<SharingTableRow | null>;
  isSharingCatalog(session: TenantSession, workspaceId: string, catalog: string): Promise<boolean>;
  /** Catalog function called in a query (c.s.fn): null if there is no or missing EXECUTE (even error in both cases). */
  functionForCall(session: TenantSession, identity: ResolvedIdentity, fullName: string, context: CatalogContext): Promise<import('./functions.ts').CallableFunction | null>;
  /** Global search: function visible to the person (read inherited from schema and catalog, owner, administrator). */
  functionVisible(session: TenantSession, identity: ResolvedIdentity, fullName: string, context: CatalogContext): Promise<{ name: string; owner: string | null } | null>;
  /** Groups of the person with the parents groups (deeping). */
  nestedGroups(session: TenantSession, workspaceId: string, groups: readonly string[]): Promise<string[]>;
  hydrateTableMetadata(session: TenantSession, name: TableName, detail: TableDetail): Promise<TableDetail>;
  /** DELETE /v1/tables/{c}/{s}/{t} (DROP TABLE): dataset tombstone for 30 days; `expected` is the metadata revision (GET ETT). */
  dropTable(session: TenantSession, identity: ResolvedIdentity, name: TableName, expected: number, idempotencyKey: string, context: CatalogContext): Promise<import('@datacube/contracts-ts').DroppedTable | Denied>;
  /** GET /v1/dropped-tables: tables deleted by the person (or her) still restored. */
  listDroppedTables(session: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<import('@datacube/contracts-ts').DroppedTablePage>;
  /** POST /v1/dropped-tables/{id}/restore (UNDROP): returns the detail of the restored table. */
  restoreDroppedTable(session: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<TableDetail | Denied>;
  updateTableMetadata(session: TenantSession, identity: ResolvedIdentity, name: TableName, request: unknown, expected: number, idempotencyKey: string, context: CatalogContext): Promise<TableDetail | Denied>;
  updateColumnMetadata(session: TenantSession, identity: ResolvedIdentity, name: TableName, column: string, request: unknown, expected: number, idempotencyKey: string, context: CatalogContext): Promise<import('@datacube/contracts-ts').TableColumnMetadata | Denied>;
  /** Read access (policy, columns, line filter, snapshot) to the table dataset for the sample. */
  tableAccess(session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext): Promise<{ datasetId: string; access: DatasetAccess } | Denied>;
  /** Dataset of the table with the authorised operation (add existing table = `write`). */
  tableDataset(session: TenantSession, identity: ResolvedIdentity, name: TableName, operation: string, context: CatalogContext): Promise<{ datasetId: string; schemaVersion: string | null } | Denied>;
  /** Dataset title (full name of table) for those who can read it; Denied (404) otherwise. */
  describeDataset(session: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<{ title: string; name: string; path: string | null } | Denied>;
  /** Short name and catalog path (`catalog`) or schema (`schema`, id `catalog.schema`) for Recents; Denied (404) without reading. */
  describeNamespace(session: TenantSession, identity: ResolvedIdentity, kind: 'catalog' | 'schema', id: string, context: CatalogContext): Promise<{ name: string; path: string | null } | Denied>;
  /** Name and folder of a folder or query from Workspace for Recents; folder without read is Denied (404); query outside the tree is null. */
  describeWorkspaceEntry(session: TenantSession, identity: ResolvedIdentity, id: string, kind: 'folder' | 'query' | 'app' | 'notebook' | 'pipeline' | 'file' | 'alert' | 'tess_agent', context: CatalogContext): Promise<{ name: string; path: string | null } | Denied | null>;
  /** Dataset's latest connector deduplication keys (trust code: intake inherits in the replace). */
  dedupeKeysOfDataset(session: TenantSession, workspaceId: string, datasetId: string): Promise<string[]>;
  /** Code of trust (ingestion and bootstrap), without policy. */
  schemaExists(session: TenantSession, workspaceId: string, catalog: string, schema: string): Promise<boolean>;
  tableExists(session: TenantSession, workspaceId: string, name: TableName): Promise<boolean>;
  registerTable(session: TenantSession, workspaceId: string, input: TableName & { datasetId: string; createdBy: string; now: Date; ownershipActor?:ResolvedIdentity['principal'];requestId?:string }): Promise<void>;
  tableOfDataset(session: TenantSession, workspaceId: string, datasetId: string): Promise<TableName | null>;
  moveTable(session: TenantSession, workspaceId: string, fromDatasetId: string, toDatasetId: string, ownership:{actor:ResolvedIdentity['principal'];requestId:string}): Promise<boolean>;
  ensureDefaultNamespaces(session: TenantSession, workspaceId: string, actor: { principal: ResolvedIdentity['principal']; requestId: string }): Promise<{ catalogCreated: boolean; schemaCreated: boolean }>;
  backfillTableNames(session: TenantSession, workspaceId: string, actor: { principal: ResolvedIdentity['principal']; requestId: string }): Promise<string[]>;
}

export function createCatalogService(options: CatalogServiceOptions): CatalogService {
  if (options.cursorKey.length < 32) throw new RangeError('cursorKey needs to have at least 32 bytes');
  const cursorTtlSeconds = options.cursorTtlSeconds ?? 600;
  if (!Number.isInteger(cursorTtlSeconds) || cursorTtlSeconds < 30 || cursorTtlSeconds > 3600) throw new RangeError('cursorTtlSeconds out of 30..3600');
  const snapshotRetentionDays = options.snapshotRetentionDays ?? 365;
  if (!Number.isInteger(snapshotRetentionDays) || snapshotRetentionDays < 1 || snapshotRetentionDays > 3650) throw new RangeError('snapshotRetentionDays out of 1.3650');
  const rt: Runtime = { namespaceDependents:new Map(), ...(options.tableDetails?{tableDetails:options.tableDetails}:{}), ...(options.namespaceVolumes?{namespaceVolumes:options.namespaceVolumes}:{}),cursorKey: options.cursorKey, policy: options.policy, publisher: options.publisher ?? null, cursorTtlSeconds, snapshotRetentionDays, now: options.now ?? (() => new Date()),...(options.sqlFunctions?{sqlFunctions:options.sqlFunctions}:{}) };
  return {
    hostedNamespaceAccess:(s,i,name,ctx)=>hostedNamespaceAccess(rt,s,i,name,ctx),
    hostedTableResourceAccess:(s,i,capture,ctx)=>hostedTableResourceAccess(rt,s,i,capture,ctx),
    registerNamespaceDependent:(name,port)=>{rt.namespaceDependents!.set(name,port);},
    isAssetLive,
    registerAssetTrashDependent:(name,port)=>{(rt.assetTrashDependents??=new Map()).set(name,port);},
    schemaAccess:(s,i,catalog,schema,operation,ctx)=>inCatalog(s,i,catalog,ctx,(canonical,c)=>schemaAccess(rt,s,i,canonical,schema,operation,c)),
    certifyWorkspaceAsset:(s,i,kind,id,value,expected,key,ctx)=>certifyWorkspaceAsset(rt,s,i,kind,id,value,expected,key,ctx),
    descriptionContext:(s,i,kind,id,ctx)=>descriptionContext(rt,s,i,kind,id,ctx),
    deleteNamespace:(s,i,scope,expected,key,force,ctx)=>inCatalog(s,i,scope.catalog,ctx,(catalog,c)=>deleteNamespace(rt,s,i,{...scope,catalog},expected,key,force,c),{operation:'catalog.'+(scope.schema?'schema':'catalog')+'.delete',key}),
    rebuildSearchIndex: (session, workspaceId) => rebuildSearchIndex(session, workspaceId),
    listAssetMetadata: (s, i, kind, query, ctx) => listAssetMetadata(rt, s, i, kind, query, ctx),
    setAssetTags: (s, i, id, kind, body, expected, key, ctx) => setAssetTags(rt, s, i, id, kind, body, expected, key, ctx),
    resolveWorkspaceFolder: (s,i,parentId,ctx) => resolveWorkspaceFolder(rt,s,i,parentId,ctx),
    registerWorkspaceContent: (s,i,input,ctx) => registerWorkspaceContent(rt,s,i,input,ctx),
    placeWorkspaceContent: (s,i,input,ctx) => placeWorkspaceContent(rt,s,i,input,ctx),
    workspaceContentLocation: (s,i,input,ctx) => workspaceContentLocation(rt,s,i,input,ctx),
    workspaceContentUnder: (s,i,parentId,kind,ctx) => workspaceContentUnder(rt,s,i,parentId,kind,ctx),
    getWorkspaceEntry: (s,i,id,ctx) => getWorkspaceEntry(rt,s,i,id,ctx),
    resolveWorkspacePath: (s, i, path, c) => resolveWorkspacePath(rt, s, i, path, c),
    workspaceTree: (s, i, c) => workspaceTree(rt, s, i, c),
    readWorkspaceFolder: (s, i, id, c) => readWorkspaceFolder(rt, s, i, id, c),
    listFolder: (s, i, id, q, c) => listFolder(rt, s, i, id, q, c),
    folderEntriesAfter: (s, i, id, q, c) => folderEntriesAfter(rt, s, i, id, q, c),
    createFolder: (s, i, b, k, c) => createFolder(rt, s, i, b, k, c),
    changeWorkspaceEntry: (s, i, id, b, r, c) => changeWorkspaceEntry(rt, s, i, id, b, r, c),
    deleteFolder: (s, i, id, r, c) => deleteFolder(rt, s, i, id, r, c),
    trashEntry: (s, i, id, r, c) => trashEntry(rt, s, i, id, r, c),
    listTrash: (s, i, q, c) => listTrash(rt, s, i, q, c),
    restoreFromTrash: (s, i, id, r, c) => restoreFromTrash(rt, s, i, id, r, c),
    listSharedWithMe: (s, i, q, c) => listSharedWithMe(rt, s, i, q, c),
    purgeTrashItem: (s, i, id, c) => purgeTrashItem(rt, s, i, id, c),
    emptyTrash: (s, i, c) => emptyTrash(rt, s, i, c),
    createAsset: (session, identity, request, key, context) => createAsset(rt, session, identity, request, key, context),
    getAsset: (session, identity, id, context) => getAsset(rt, session, identity, id, context),
    updateAsset: (session, identity, id, change, revision, context) => updateAsset(rt, session, identity, id, change, revision, context),
    tombstoneAsset: (session, identity, id, reason, context) => tombstoneAsset(rt, session, identity, id, reason, context),
    createVersion: (session, identity, id, request, revision, key, context) => createVersion(rt, session, identity, id, request, revision, key, context),
    getVersion: (session, identity, id, version, context) => getVersion(rt, session, identity, id, version, context),
    getDatasetMaterializationVersion: (session, identity, id, version, context) => getDatasetVersion(rt, session, identity, id, version, context, true),
    getDatasetVersion: (session, identity, id, version, context) => getDatasetVersion(rt, session, identity, id, version, context),
    getDatasetHistory: (session, identity, id, query, context) => getDatasetHistory(rt, session, identity, id, query, context),
    commitSnapshot: (session, identity, input, context) => commitSnapshot(rt, session, identity, input, context),
    datasetHead: (session, workspaceId, datasetId) => datasetHead(session, workspaceId, datasetId),
    datasetHeadDetail: (session, workspaceId, datasetId) => datasetHeadDetail(session, workspaceId, datasetId),
    receiptOfRun: (session, workspaceId, datasetId, runId,runWorkspaceId) => receiptOfRun(session, workspaceId, datasetId, runId,runWorkspaceId),
    datasetAccess: (session, identity, id, context) => datasetAccess(rt, session, identity, id, context),
    datasetNamespaceUse: (session, identity, id, context) => datasetNamespaceUse(rt, session, identity, id, context),
    recordLineage: (session, identity, request, context) => recordLineage(rt, session, identity, request, context),
    getLineage: (session, identity, id, context) => getLineage(rt, session, identity, id, context),
    lineageActivityRetained,
    describeLineageDataset: (s,i,id,ctx) => describeLineageDataset(rt,s,i,id,ctx),
    listDatasetLineage: (s,i,id,q,runtimeRecorded,ctx) => listDatasetLineage(rt,s,i,id,q,runtimeRecorded,ctx),
    lineageColumnPairs: (s,i,runId,input,output,ctx) => lineageColumnPairs(rt,s,i,runId,input,output,ctx),
    storeResult: (session, identity, input, context) => storeResult(rt, session, identity, input, context),
    storeDerivedResult: (session, identity, input, context) => storeDerivedResult(rt, session, identity, input, context),
    cloneDerivedResult: (session, identity, input, context) => cloneDerivedResult(rt, session, identity, input, context),
    readResult: (session, identity, id, query, context) => readResult(rt, session, identity, id, query, context),
    readAssistantSample: (session,identity,id,token,context)=>readAssistantSample(rt,session,identity,id,token,context),
    purgeExpiredResults: session => purgeExpiredResults(rt, session),
    listCatalogs: (session, identity, query, context) => listCatalogs(rt, session, identity, query, context),
    createCatalog: (session, identity, request, key, context) => createCatalog(rt, session, identity, request, key, context),
    getCatalogMetadata: (session, identity, name, context) => inCatalog(session,identity,name,context,(canonical,ctx)=>getCatalogMetadata(rt,session,identity,canonical,ctx)),
    getCatalogWorkspaces: (session,identity,name,context)=>getCatalogWorkspaces(rt,session,identity,name,context),
    putCatalogWorkspaces: (session,identity,name,request,expected,key,context)=>putCatalogWorkspaces(rt,session,identity,name,request,expected,key,context),
    updateCatalogMetadata: (session, identity, name, request, expected, key, context) => inCatalog(session,identity,name,context,(canonical,ctx)=>updateCatalogMetadata(rt,session,identity,canonical,request,expected,key,ctx),{operation:'catalog.catalog.metadata.write',key}),
    listSchemas: (session, identity, catalog, query, context) => inCatalog(session,identity,catalog,context,(canonical,ctx)=>listSchemas(rt,session,identity,canonical,query,ctx)),
    createSchema: (session, identity, catalog, request, key, context) => inCatalog(session,identity,catalog,context,(canonical,ctx)=>createSchema(rt,session,identity,canonical,request,key,ctx)),
    getSchemaMetadata: (session, identity, catalog, name, context) => inCatalog(session,identity,catalog,context,(canonical,ctx)=>getSchemaMetadata(rt,session,identity,canonical,name,ctx)),
    updateSchemaMetadata: (session, identity, catalog, name, request, expected, key, context) => inCatalog(session,identity,catalog,context,(canonical,ctx)=>updateSchemaMetadata(rt,session,identity,canonical,name,request,expected,key,ctx)),
    listTables: (session, identity, catalog, schema, query, context) => inCatalog(session,identity,catalog,context,(canonical,ctx)=>listTables(rt,session,identity,canonical,schema,query,ctx)),
    foreignTableAccess: (session, identity, name, context) => inCatalog(session,identity,name.catalog,context,(canonical,ctx)=>foreignTableAccess(rt,session,identity,{...name,catalog:canonical},ctx)),
    foreignTables: (session, identity, catalog, schema, context) => inCatalog(session,identity,catalog,context,(canonical,ctx)=>visibleForeignTables(rt,session,identity,canonical,schema,ctx)),
    foreignTableRow: (session, workspaceId, name) => foreignTableRow(session, workspaceId, name),
    isForeignCatalog: (session, workspaceId, catalog) => isForeignCatalog(session, workspaceId, catalog),
    sharingTableAccess: (session, identity, name, context) => inCatalog(session,identity,name.catalog,context,(canonical,ctx)=>sharingTableAccess(rt,session,identity,{...name,catalog:canonical},ctx)),
    sharingTables: (session, identity, catalog, schema, context) => inCatalog(session,identity,catalog,context,(canonical,ctx)=>visibleSharingTables(rt,session,identity,canonical,schema,ctx)),
    sharingTableRow: (session, workspaceId, name) => sharingTableRow(session, workspaceId, name),
    isSharingCatalog: (session, workspaceId, catalog) => isSharingCatalog(session, workspaceId, catalog),
    getTable: (session, identity, name, context) => inCatalog(session,identity,name.catalog,context,async(canonical,ctx)=>{
      const resolved={...name,catalog:canonical};
      const detail=await getTable(rt,session,identity,resolved,ctx);
      return detail instanceof Denied?detail:hydrateTableMetadata(session,resolved,detail);
    }),
    hydrateTableMetadata: (session, name, detail) => hydrateTableMetadata(session, name, detail),
    dropTable: (s,i,name,expected,key,ctx) => inCatalog(s,i,name.catalog,ctx,(catalog,c)=>dropTable(rt,s,i,{...name,catalog},expected,key,c)),
    listDroppedTables: (session, identity, query) => listDroppedTables(rt, session, identity, query),
    restoreDroppedTable: async (session, identity, id, context) => {
      const ctx=await droppedDatasetContext(session,identity,id,context);if(ctx instanceof Denied)return ctx;
      return inCatalog(session,identity,ctx.catalogScope!.catalogId,ctx,async(_catalog,c)=>{
       const restored = await restoreDroppedTable(rt, session, identity, id, c);
       if (restored instanceof Denied) return restored;
       const detail = await getTable(rt, session, identity, restored.name, c);
       return detail instanceof Denied ? detail : hydrateTableMetadata(session, restored.name, detail);
      });
    },
    updateTableMetadata: (session, identity, name, request, expected, key, context) => inCatalog(session,identity,name.catalog,context,(canonical,ctx)=>updateTableMetadata(rt,session,identity,{...name,catalog:canonical},request,expected,key,ctx)),
    updateColumnMetadata: (session, identity, name, column, request, expected, key, context) => inCatalog(session,identity,name.catalog,context,(canonical,ctx)=>updateColumnMetadata(rt,session,identity,{...name,catalog:canonical},column,request,expected,key,ctx)),
    tableAccess: (session, identity, name, context) => inCatalog(session,identity,name.catalog,context,(canonical,ctx)=>tableAccess(rt,session,identity,{...name,catalog:canonical},ctx)),
    tableDataset: (session, identity, name, operation, context) => inCatalog(session,identity,name.catalog,context,(canonical,ctx)=>tableDataset(rt,session,identity,{...name,catalog:canonical},operation,ctx)),
    dedupeKeysOfDataset: (session, workspaceId, datasetId) => dedupeKeysOfDataset(session, workspaceId, datasetId),
    describeDataset: (session, identity, datasetId, context) => describeDataset(rt, session, identity, datasetId, context),
    describeNamespace: (session, identity, kind, id, context) => describeNamespace(rt, session, identity, kind, id, context),
    describeWorkspaceEntry: (session, identity, id, kind, context) => describeWorkspaceEntry(rt, session, identity, id, kind, context),
    schemaExists: async (session, workspaceId, catalog, schema) => (await loadSchema(session, workspaceId, catalog, schema)) !== null,
    tableExists: async (session, workspaceId, name) => (await datasetOfTable(session, workspaceId, name)) !== null,
    functionForCall: (session, identity, fullName, context) => createFunctionsService({ policy: rt.policy, register: async () => { throw new Refusal(503, 'dependency_unavailable'); } }).callable(session, identity, fullName, context),
    functionVisible: (session, identity, fullName, context) => createFunctionsService({ policy: rt.policy, register: async () => { throw new Refusal(503, 'dependency_unavailable'); } }).visible(session, identity, fullName, context),
    nestedGroups: (session, workspaceId, groups) => expandNestedGroups(session, workspaceId, groups),
    registerTable: (session, workspaceId, input) => registerTable(session, workspaceId, input),
    tableOfDataset: (session, workspaceId, datasetId) => tableOfDataset(session, workspaceId, datasetId),
    moveTable: (session, workspaceId, from, to, ownership) => moveTable(session, workspaceId, from, to, {...ownership,now:rt.now()}),
    ensureDefaultNamespaces: (session, workspaceId, actor) => ensureDefaultNamespaces(session, workspaceId, actor, rt.now()),
    backfillTableNames: (session, workspaceId, actor) => backfillTableNames(session, workspaceId, actor, { catalog: defaultCatalog, schema: defaultSchema }, rt.now()),
  };
}

export { createFilesService, fileLanguage } from './files.ts';
export * from "./data-classification/index.ts";

export { createCheckpointsService } from './checkpoints.ts';
export type { CheckpointsService, CheckpointRuleView, CheckpointRequirement, JustificationView } from './checkpoints.ts';
export { createMarkingsService } from './markings.ts';
export type { MarkingsService, CategoryView, MarkingView, ResourceMarking } from './markings.ts';
export { recomputeMarkings, inheritMarkings } from './markings-lineage.ts';

export {lockNamespace} from './namespace-lock.ts';
export type {NamespaceDependent} from './runtime.ts';
