import {beforeArchiveActionDefinition} from './interface-implementations.ts';
import {queryEvidence} from './query-evidence.ts';
import {lockJoinWorkspace} from './projection.ts';
import {resolveMediaSource} from './media-source.ts';
import type {MediaSource} from './media-source.ts';
import {authorize,policyRef} from './runtime.ts';
import {queryTimeSeries,projectTimeSeriesPending} from './time-series.ts';
import type {TimeSeriesPage} from '@datacube/contracts-ts';
import { lockTypeShape } from './shape-lock.ts';
import { typeOfObjectId } from './ids.ts';
import { configureWriteback, getWritebackStatus } from './writeback.ts';
import { ontologyCleanup, ontologyHealth, requestTypeSync } from './health.ts';
import type { ObjectWritebackStatus, OntologyCleanupList, OntologyHealthReport } from '@datacube/contracts-ts';
// Ontology of the Ontology Group (DAT-41, A09): object types with immutable version and owner per property (origin, operational or derivative),
// dataset objects designed by the catalog snapshot event (with watermark and freshness), relationships with cardinality and removal
// restrict/unlink/tombstone, authorized query with cursor connected to filter, count and facet on the same authorized set and operating
// writing with If-Match. Each operation runs in the tenant transaction (withTenant) already opened by caller, with Main resolved by
// identity; policy decision, effect, search index and track stay in the same transaction. See README.md.
import type { DecideOptions } from '@datacube/policy';
import type { CatalogService } from '@datacube/catalog';
import { Denied } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ObjectList, ObjectPage, ObjectRecord, ObjectRelationList, ObjectTypeDetail, ObjectTypeGroup, ObjectTypeGroupList, ObjectTypeList, ObjectTypeVersion, Relation } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { getInterface,listInterfaces,saveInterface,setInterfaceArchived } from './interfaces-registry.ts';
import { queryInterface,interfaceLinks,implementingTypes,interfaceImplementation } from './interface-query.ts';
import { resolveInterfaceAction } from './interface-action.ts';
import type { InterfaceActionPort,ActionBinding,ActionContract } from './interface-implementations.ts';
import type { InterfaceValue } from './interfaces-registry.ts';
import type { InterfaceObjectPage,InterfaceActionProposalRequest } from '@datacube/contracts-ts';
import { getRegistry, listRegistry, saveRegistry } from './property-definitions.ts';
import type { ValueType, SharedProperty } from '@datacube/contracts-ts';
import { actionObject, authorizeActionEdits, applyActionEdits } from './action-edits.ts';
import type { ActionEdit, ObjectRecord as ActionObjectRecord } from '@datacube/contracts-ts';
import type { ActionEditsReceipt } from './action-edits.ts';
import { freshnessOf } from './freshness.ts';
import type { Freshness } from './freshness.ts';
import { loadType,propertiesOf,relationsOf } from './model.ts';
import {digest} from '@datacube/contracts-ts';
import {parseTypeVersion} from './ids.ts';
import { aggregateObjects, geoObjects } from './analysis.ts';
import { searchAround } from './around.ts';
import { createExploration, createExplorationFolder, deleteExploration, deleteExplorationFolder, getExploration, listExplorationFolders, listExplorations, updateExploration, updateExplorationFolder } from './explorations.ts';
import type { ObjectAroundResult, ObjectExploration, ObjectExplorationFolder, ObjectExplorationFolderPage, ObjectExplorationPage } from '@datacube/contracts-ts';
import type { ObjectAggregateResult, ObjectGeoResult } from '@datacube/contracts-ts';
import { countObjects, facetObjects, getObject, listObjects, queryObjects, writeOperational } from './objects.ts';
import type { AggregateRequest, FacetRequest, WriteReceipt } from './objects.ts';
import { projectDataset, projectPending, projectType } from './projection.ts';
import type { PendingSummary, ProjectionOptions, ProjectionResult } from './projection.ts';
import { getRelation, linkObjects, listRelations, unlinkObjects } from './relations.ts';
import type { LinkRequest } from './relations.ts';
import type { OntologyContext, Runtime, SnapshotReader } from './runtime.ts';
import { liveObjects } from './search.ts';
import { createType, createTypeVersion, deleteType, getType, getTypeVersion, listTypes, listTypeVersions } from './types.ts';
import type { ListOptions, ObjectListOptions } from './pagination.ts';
import * as branches from './branches.ts';
import type { BranchActionPort } from './branches.ts';
import { createTypeGroup, getTypeGroup, listTypeGroups } from './type-groups.ts';
import type { TypeListOptions } from './type-metadata.ts';
export type { TypeListOptions } from './type-metadata.ts';
export { objectTypePermissionTarget, typeRoleColumns } from './type-permissions.ts';
export { explorationPermissionTarget } from './explorations.ts';
export { maxAroundObjects } from './around.ts';
export type { BranchActionPort, BranchKind, BranchState } from './branches.ts';
export type {MediaSource, MediaSourceValue} from './media-source.ts';
export type { ListOptions, ObjectListOptions } from './pagination.ts';

export { Denied, hidden, unwrap } from '@datacube/catalog';
export type { OntologyContext, SnapshotReader, SnapshotRowsRequest } from './runtime.ts';
export { objectIdOf, relationIdOf, typeOfObjectId, typeIdPattern, propertyPattern, parseTypeVersion, typeVersionLabel, revisionLabel } from './ids.ts';
export { objectLiveCheck } from './search.ts';
export { rebuildSearchIndex } from './search-rebuild.ts';
export { objectWrite, revisionWrite } from './protocols.ts';
export type { ObjectWriteCode, RevisionWriteCode, Verdict } from './protocols.ts';
export { derivationFunctions, expressionDigestOf } from './derive.ts';
export type { Derivation, DerivationFunction } from './derive.ts';
export { ProjectionError, maxProjectedRows } from './projection.ts';
export { createProjectionWorker } from './worker.ts';
export type { ProjectionWorker, ProjectionWorkerEvent, ProjectionWorkerOptions, SweepReport } from './worker.ts';
export type { PendingSummary, ProjectionErrorCode, ProjectionOptions, ProjectionResult } from './projection.ts';
export { defaultFacetLimit, maxFacetLimit } from './objects.ts';
export type { AggregateRequest, FacetRequest, WriteReceipt } from './objects.ts';
export type { LinkRequest } from './relations.ts';
export type { Freshness } from './freshness.ts';
export { maxFilters, maxSelect } from './query.ts';
export { acceptsValue } from './typed.ts';
export {assertOntologyColumn} from './rich-columns.ts';
export { actionWritable, userEditableSources, containsMedia, editOff, requiredMissing } from './user-edits.ts';
export { actionsAllowed, editsAllowed, capabilityOff, searchAllowed, objectViewsAllowed, timeSeriesAllowed, geoAllowed, manualSync, switchOff } from './type-metadata.ts';
export { readObjectForFunction, plainValue, maxLinkedObjects } from './function-reads.ts';
export type { FunctionObject, ObjectReadRequest, PlainValue } from './function-reads.ts';

export interface OntologyServiceOptions {
  /** Cursor HMAC key (minimum 32 bytes): same as the search and catalog, installation secret. */
  cursorKey: Uint8Array;
  /** Policy decision options (the same version key for the session and search). */
  policy: DecideOptions;
  /** Logical catalogue: Access to the source dataset (define type) and current snapshot (projection and freshness). */
  catalog: CatalogService;
  /** Screenshot reader. Without it the projection responds `no_reader` and events are pending; the rest works. */
  reader?: SnapshotReader;
  /** Validity of the query cursor in seconds (30 to 3600). Standard 600. */
  cursorTtlSeconds?: number;
  /** Above how many objects publish a version leaves links, search and ids for the worker. Standard 50,000; tests use less. */
  publishObjects?: number;
  now?: () => Date;
}

export interface OntologyService {
  queryEvidence(session:TenantSession,identity:ResolvedIdentity,type:import('@datacube/contracts-ts').ResourceRef,context:OntologyContext):Promise<{digest:string}|Denied>;
  setBranchActionPort(port: BranchActionPort): void;
  createBranch(s: TenantSession, i: ResolvedIdentity, body: unknown, c: OntologyContext): ReturnType<typeof branches.createBranch>;
  listBranches(s: TenantSession, i: ResolvedIdentity, o: ListOptions & { state?: string }, c: OntologyContext): ReturnType<typeof branches.listBranches>;
  getBranch(s: TenantSession, i: ResolvedIdentity, id: string, c: OntologyContext): ReturnType<typeof branches.getBranch>;
  setBranchSettings(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, c: OntologyContext): ReturnType<typeof branches.setBranchSettings>;
  branchTypes(s: TenantSession, i: ResolvedIdentity, id: string, c: OntologyContext): ReturnType<typeof branches.branchTypes>;
  branchType(s: TenantSession, i: ResolvedIdentity, id: string, typeId: string, o: ListOptions, c: OntologyContext): ReturnType<typeof branches.branchType>;
  branchResource(s: TenantSession, i: ResolvedIdentity, id: string, kind: string, resourceId: string, c: OntologyContext): ReturnType<typeof branches.resourceView>;
  putBranchResource(s: TenantSession, i: ResolvedIdentity, id: string, kind: string, resourceId: string, body: unknown, c: OntologyContext): ReturnType<typeof branches.putResource>;
  deleteBranchResource(s: TenantSession, i: ResolvedIdentity, id: string, kind: string, resourceId: string, c: OntologyContext): ReturnType<typeof branches.deleteResource>;
  branchDiff(s: TenantSession, i: ResolvedIdentity, id: string, c: OntologyContext): ReturnType<typeof branches.branchDiff>;
  previewBranch(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, c: OntologyContext): ReturnType<typeof branches.previewBranch>;
  rebaseBranch(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, c: OntologyContext): ReturnType<typeof branches.rebaseBranch>;
  openBranchProposal(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, c: OntologyContext): ReturnType<typeof branches.openProposal>;
  reviewBranch(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, c: OntologyContext): ReturnType<typeof branches.reviewBranch>;
  commentBranch(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, c: OntologyContext): ReturnType<typeof branches.commentBranch>;
  listBranchActivity(s: TenantSession, i: ResolvedIdentity, id: string, o: ListOptions, c: OntologyContext): ReturnType<typeof branches.listActivity>;
  mergeBranch(s: TenantSession, i: ResolvedIdentity, id: string, c: OntologyContext): ReturnType<typeof branches.mergeBranch>;
  discardBranch(s: TenantSession, i: ResolvedIdentity, id: string, c: OntologyContext): ReturnType<typeof branches.discardBranch>;
  resolveMediaSource(s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,c:OntologyContext & {lock?:boolean}):Promise<MediaSource|Denied>;
  objectViewBindingState(s:TenantSession,i:ResolvedIdentity,sourceType:string,kind:'property'|'image'|'relation',name:string,targetType:string|null,pinnedVersion:string|null,c:OntologyContext):Promise<'visible'|'hidden'|'missing'>;
  objectViewType(s:TenantSession,i:ResolvedIdentity,id:string,write:boolean,c:OntologyContext):Promise<ObjectTypeVersion|Denied>;
  /** If the person can publish the view of this type: only the decision, without the locks of the record. */
  objectViewWritable(s:TenantSession,i:ResolvedIdentity,id:string,c:OntologyContext):Promise<boolean>;
  objectCommentManage(s:TenantSession,i:ResolvedIdentity,id:string,c:OntologyContext):Promise<boolean>;

  queryTimeSeries(s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,input:unknown,c:OntologyContext):Promise<TimeSeriesPage|Denied>;
  projectTimeSeriesPending(s:TenantSession):Promise<{processed:number;failed:number}>;
  lockActionReadSet(s:TenantSession,workspaceId:string,objectIds:readonly string[],edits:ActionEdit[]):Promise<void>;
  configureWriteback(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,c:OntologyContext):Promise<ObjectTypeVersion|Denied>;
  getWritebackStatus(s:TenantSession,i:ResolvedIdentity,id:string,c:OntologyContext):Promise<ObjectWritebackStatus|Denied>;
  /** DAT-248 (ONT-01): Health issues of the types that the subject reads, calculated in reading. */
  ontologyHealth(s:TenantSession,i:ResolvedIdentity,c:OntologyContext):Promise<OntologyHealthReport>;
  /** DAT-248 (ONT-02): Cleanup candidates (unused type, valueless property); `actionsUsing` comes from the stock owner. */
  ontologyCleanup(s:TenantSession,i:ResolvedIdentity,actionsUsing:(typeId:string)=>Promise<readonly string[]>,c:OntologyContext):Promise<OntologyCleanupList>;
  /** DAT-248 (ONT-11): "Sync now" tab from Data sources (If-Match = current version). */
  requestTypeSync(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,c:OntologyContext):Promise<ObjectTypeVersion|Denied>;
  beforeArchiveActionDefinition(s:TenantSession,workspaceId:string,id:string):Promise<void>;
  setInterfaceActionPort(port:InterfaceActionPort):void;
  listInterfaces(s:TenantSession,i:ResolvedIdentity,options:ListOptions&{archived?:boolean},c:OntologyContext):Promise<{items:InterfaceValue[];nextCursor:string|null}>;
  getInterface(s:TenantSession,i:ResolvedIdentity,id:string,c:OntologyContext,version?:string):Promise<InterfaceValue|Denied>;
  setInterfaceArchived(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,key:string,c:OntologyContext):Promise<InterfaceValue|Denied>;
  saveInterface(s:TenantSession,i:ResolvedIdentity,body:unknown,expected:number|null,id:string|null,key:string,c:OntologyContext):Promise<InterfaceValue|Denied>;
  queryInterface(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,c:OntologyContext):Promise<InterfaceObjectPage|Denied>;
  interfaceLinks(s:TenantSession,i:ResolvedIdentity,id:string,version:string,objectId:string,link:string,options:ListOptions,c:OntologyContext):Promise<ObjectRelationList|Denied>;
  /** Types (current version, as the person reads them) that implement the interface in the given version: Actions target on interfaces. Internal service. */
  implementingTypes(s:TenantSession,i:ResolvedIdentity,id:string,version:string,c:OntologyContext):Promise<ObjectTypeVersion[]>;
  /** Link of interface properties (fixed version) to those of type, only those that the person reads in type; null if the type does not implement. Internal service. */
  interfaceImplementation(s:TenantSession,i:ResolvedIdentity,typeId:string,id:string,version:string,c:OntologyContext):Promise<{displayName:string;properties:Record<string,string>}|null|Denied>;
  resolveInterfaceAction(s:TenantSession,i:ResolvedIdentity,body:unknown,c:OntologyContext,replay?:boolean):Promise<{binding:ActionBinding;contract:ActionContract;body:InterfaceActionProposalRequest}|Denied>;
  listRegistry(session: TenantSession, identity: ResolvedIdentity, kind: 'value-type' | 'shared-property', options: ListOptions, context: OntologyContext): Promise<{items: Array<ValueType | SharedProperty>; nextCursor: string | null}>;
  getRegistry(session: TenantSession, identity: ResolvedIdentity, kind: 'value-type' | 'shared-property', id: string, context: OntologyContext, version?: string): Promise<ValueType | SharedProperty | Denied>;
  saveRegistry(session: TenantSession, identity: ResolvedIdentity, kind: 'value-type' | 'shared-property', request: unknown, expected: number | null, id: string | null, key: string, context: OntologyContext): Promise<ValueType | SharedProperty | Denied>;
  actionObject(session: TenantSession, identity: ResolvedIdentity, id: string, columns: string[] | null, lock: boolean, context: OntologyContext): Promise<ActionObjectRecord | Denied>;
  authorizeActionEdits(session: TenantSession, identity: ResolvedIdentity, edits: ActionEdit[], context: OntologyContext, reads?: Record<string, string[]>): Promise<void | Denied>;
  applyActionEdits(session: TenantSession, identity: ResolvedIdentity, edits: ActionEdit[], simulate: boolean, context: OntologyContext): Promise<ActionEditsReceipt | Denied>;
  listTypeGroups(session: TenantSession, identity: ResolvedIdentity, options: ListOptions): Promise<ObjectTypeGroupList>;
  getTypeGroup(session: TenantSession, identity: ResolvedIdentity, id: string): Promise<ObjectTypeGroup | Denied>;
  createTypeGroup(session: TenantSession, identity: ResolvedIdentity, request: unknown, key: string, context: OntologyContext): Promise<ObjectTypeGroup | Denied>;
  listTypes(session: TenantSession, identity: ResolvedIdentity, options: TypeListOptions, context: OntologyContext): Promise<ObjectTypeList>;
  /** Versions published visible, without counting objects (lineage graph, DAT-241). Internal service. */
  listTypeVersions(session: TenantSession, identity: ResolvedIdentity, limit: number, context: OntologyContext): Promise<{ items: ObjectTypeVersion[]; truncated: boolean }>;
  getType(session: TenantSession, identity: ResolvedIdentity, typeId: string, options: ListOptions, context: OntologyContext): Promise<ObjectTypeDetail | Denied>;
  listObjects(session: TenantSession, identity: ResolvedIdentity, options: ObjectListOptions, context: OntologyContext): Promise<ObjectList | Denied>;
  listRelations(session: TenantSession, identity: ResolvedIdentity, objectId: string, options: ListOptions, context: OntologyContext): Promise<ObjectRelationList | Denied>;
  /** POST /v1/object-types. */
  createType(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: OntologyContext): Promise<ObjectTypeVersion | Denied>;
  /** POST /v1/object-types/{id}/versions; `expectedVersion` is the current version number that the client read (If-Match). */
  createTypeVersion(session: TenantSession, identity: ResolvedIdentity, typeId: string, request: unknown, expectedVersion: number, idempotencyKey: string, context: OntologyContext): Promise<ObjectTypeVersion | Denied>;
  /** DELETE /v1/object-types/{id} (DAT-111); `actionsUsing` are the actions that use the type, coming from the stock owner. */
  deleteType(session: TenantSession, identity: ResolvedIdentity, typeId: string, expectedVersion: number, actionsUsing: readonly string[], context: OntologyContext): Promise<{ deleted: true } | Denied>;
  /** GET /v1/object-types/{id}/versions/{version}. */
  getTypeVersion(session: TenantSession, identity: ResolvedIdentity, typeId: string, version: string, context: OntologyContext): Promise<ObjectTypeVersion | Denied>;
  /** GET /v1/objects/{id}: ETag is `object.revision`. */
  getObject(session: TenantSession, identity: ResolvedIdentity, objectId: string, context: OntologyContext): Promise<ObjectRecord | Denied>;
  /** POST /v1/objects:query. */
  queryObjects(session: TenantSession, identity: ResolvedIdentity, request: unknown, context: OntologyContext): Promise<ObjectPage | Denied>;
  /** How many objects the subject can see (even authorized set of queries).Internal service: the contract v1 has no route. */
  countObjects(session: TenantSession, identity: ResolvedIdentity, request: AggregateRequest, context: OntologyContext): Promise<{ count: number } | Denied>;
  /** Values of a visible property with the count of authorized objects. Internal service. */
  facetObjects(session: TenantSession, identity: ResolvedIdentity, request: FacetRequest, context: OntologyContext): Promise<{ values: Array<{ value: ObjectRecord['properties'][string]; count: number }>; partial: boolean } | Denied>;
  /** Aggregated and map on the authorized set (same POST /v1/objects:aggregate and :geo ports); used by Workshop widgets (DAT-128). */
  aggregateObjects(session: TenantSession, identity: ResolvedIdentity, body: unknown, context: OntologyContext): Promise<ObjectAggregateResult | Denied>;
  geoObjects(session: TenantSession, identity: ResolvedIdentity, body: unknown, context: OntologyContext): Promise<ObjectGeoResult | Denied>;
  /** POST /v1/objects:around (DAT-248, EXP-09): Object Explorer search around a set of objects of a type. */
  searchAround(session: TenantSession, identity: ResolvedIdentity, body: unknown, context: OntologyContext): Promise<ObjectAroundResult | Denied>;
  /** /v1/object-explorations and /v1/object-exploration-folders (DAT-248, EXP): saved holdings and lists and personal folders. */
  listExplorations(session: TenantSession, identity: ResolvedIdentity, options: ListOptions, context: OntologyContext): Promise<ObjectExplorationPage>;
  getExploration(session: TenantSession, identity: ResolvedIdentity, id: string, context: OntologyContext): Promise<ObjectExploration | Denied>;
  createExploration(session: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, context: OntologyContext): Promise<ObjectExploration | Denied>;
  updateExploration(session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, context: OntologyContext): Promise<ObjectExploration | Denied>;
  deleteExploration(session: TenantSession, identity: ResolvedIdentity, id: string, expected: number, key: string, context: OntologyContext): Promise<{ deleted: true } | Denied>;
  listExplorationFolders(session: TenantSession, identity: ResolvedIdentity, options: ListOptions): Promise<ObjectExplorationFolderPage>;
  createExplorationFolder(session: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, context: OntologyContext): Promise<ObjectExplorationFolder>;
  updateExplorationFolder(session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, context: OntologyContext): Promise<ObjectExplorationFolder | Denied>;
  deleteExplorationFolder(session: TenantSession, identity: ResolvedIdentity, id: string, expected: number, key: string, context: OntologyContext): Promise<{ deleted: true } | Denied>;
  /** OPERACIONAIS properties writing with If-Match (review). Used by actions; there is no public route that writes object. */
  writeOperational(session: TenantSession, identity: ResolvedIdentity, objectId: string, changes: Record<string, unknown>, expectedRevision: number, context: OntologyContext): Promise<WriteReceipt | Denied>;
  /** GET /v1/relations/{id}. */
  getRelation(session: TenantSession, identity: ResolvedIdentity, relationId: string, context: OntologyContext): Promise<Relation | Denied>;
  linkObjects(session: TenantSession, identity: ResolvedIdentity, request: LinkRequest, context: OntologyContext): Promise<Relation | Denied>;
  unlinkObjects(session: TenantSession, identity: ResolvedIdentity, request: LinkRequest, context: OntologyContext): Promise<{ removed: boolean } | Denied>;
  /** Designs the current dataset of origin of the type (platform code, without policy). */
  projectType(session: TenantSession, workspaceId: string, typeId: string, options: ProjectionOptions): Promise<ProjectionResult>;
  /** Design all types whose source dataset is this. */
  projectDataset(session: TenantSession, workspaceId: string, datasetId: string, options: ProjectionOptions): Promise<ProjectionResult[]>;
  /** It consumes the outstanding `dataset.snapshot_committed` events of the tenant. Called by a worker, once per tenant. */
  projectPending(session: TenantSession, options: { requestId: string; traceId?: string; limit?: number }): Promise<PendingSummary>;
  /**
   * * Conference of "living" objects for the search service (`createSearchService({ live: { [objectLiveCheck]: ontology.liveObjects } })`): of the ids data, those not in
   * tombstone or in ledger (object, type or dataset of origin). The search is from the Foundation and does not read the schema of ontology: calls this door.
   */
  liveObjects(session: TenantSession, workspaceId: string, ids: string[]): Promise<ReadonlySet<string>>;
  /** Freshness and watermark of type (null if type does not exist). For the operator; the reader sees freshness in each ObjectRecord. */
  typeStatus(session: TenantSession, workspaceId: string, typeId: string): Promise<Freshness | null>;
}

export function createOntologyService(options: OntologyServiceOptions): OntologyService {
  if (options.cursorKey.length < 32) throw new RangeError('cursorKey needs to have at least 32 bytes');
  const cursorTtlSeconds = options.cursorTtlSeconds ?? 600;
  if (!Number.isInteger(cursorTtlSeconds) || cursorTtlSeconds < 30 || cursorTtlSeconds > 3600) throw new RangeError('cursorTtlSeconds out of 30..3600');
  const rt: Runtime = { cursorKey: options.cursorKey, policy: options.policy, catalog: options.catalog, reader: options.reader ?? null, cursorTtlSeconds, ...(options.publishObjects === undefined ? {} : { publishObjects: options.publishObjects }), now: options.now ?? (() => new Date()) };
  const viewWritable=async(s:TenantSession,i:ResolvedIdentity,id:string,c:OntologyContext):Promise<boolean>=>{
    const result=await authorize(rt,s,i,policyRef(s,i.principal.workspaceId,'object-type',id),'write',c);
    return !(result instanceof Denied)&&result.rowFilterDigest===null;
  };
  return {
    setBranchActionPort: port => { rt.branchActions = port; },
    createBranch: (s,i,b,c)=>branches.createBranch(rt,s,i,b,c),
    listBranches: (s,i,o,c)=>branches.listBranches(rt,s,i,o,c),
    getBranch: (s,i,id,c)=>branches.getBranch(rt,s,i,id,c),
    setBranchSettings: (s,i,id,b,c)=>branches.setBranchSettings(rt,s,i,id,b,c),
    branchTypes: (s,i,id,c)=>branches.branchTypes(rt,s,i,id,c),
    branchType: (s,i,id,t,o,c)=>branches.branchType(rt,s,i,id,t,o,c),
    branchResource: (s,i,id,k,r,c)=>branches.resourceView(rt,s,i,id,k,r,c),
    putBranchResource: (s,i,id,k,r,b,c)=>branches.putResource(rt,s,i,id,k,r,b,c),
    deleteBranchResource: (s,i,id,k,r,c)=>branches.deleteResource(rt,s,i,id,k,r,c),
    branchDiff: (s,i,id,c)=>branches.branchDiff(rt,s,i,id,c),
    previewBranch: (s,i,id,b,c)=>branches.previewBranch(rt,s,i,id,b,c),
    rebaseBranch: (s,i,id,b,c)=>branches.rebaseBranch(rt,s,i,id,b,c),
    openBranchProposal: (s,i,id,b,c)=>branches.openProposal(rt,s,i,id,b,c),
    reviewBranch: (s,i,id,b,c)=>branches.reviewBranch(rt,s,i,id,b,c),
    commentBranch: (s,i,id,b,c)=>branches.commentBranch(rt,s,i,id,b,c),
    listBranchActivity: (s,i,id,o,c)=>branches.listActivity(rt,s,i,id,o,c),
    mergeBranch: (s,i,id,c)=>branches.mergeBranch(rt,s,i,id,c),
    discardBranch: (s,i,id,c)=>branches.discardBranch(rt,s,i,id,c),
    resolveMediaSource:(s,i,id,property,c)=>resolveMediaSource(rt,s,i,id,property,c),
    async lockActionReadSet(s,ws,ids,edits){
      const types=[...new Set([...ids.map(typeOfObjectId),...edits.flatMap(e=>[e.typeId,e.targetId?typeOfObjectId(e.targetId):null])].filter((v):v is string=>v!==null))].sort();
      for(const type of types)await lockTypeShape(s,ws,type);
      await s.query('SELECT type_id FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=ANY($3::text[]) ORDER BY type_id FOR UPDATE',[s.tenantId,ws,types]);
    },
    configureWriteback: (s,i,id,b,e,k,c)=>configureWriteback(rt,s,i,id,b,e,k,c),
    getWritebackStatus: (s,i,id,c)=>getWritebackStatus(rt,s,i,id,c),
    ontologyHealth: (s,i,c)=>ontologyHealth(rt,s,i,c),
    ontologyCleanup: (s,i,a,c)=>ontologyCleanup(rt,s,i,a,c),
    requestTypeSync: (s,i,id,e,k,c)=>requestTypeSync(rt,s,i,id,e,k,c),
    queryTimeSeries:(s,i,id,p,b,c)=>queryTimeSeries(rt,s,i,id,p,b,c),
    projectTimeSeriesPending:s=>projectTimeSeriesPending(rt,s),
    async objectViewBindingState(s,i,sourceType,kind,name,targetType,pinnedVersion,c){
      const visible=await getTypeVersion(rt,s,i,sourceType,'current',c);if(visible instanceof Denied){
        const deleted=await s.query("SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='object-type' AND resource_id=$3",[s.tenantId,i.principal.workspaceId,sourceType]);
        return deleted.rowCount?'missing':'hidden';
      }
      const row=await loadType(s,i.principal.workspaceId,sourceType);if(!row)return 'hidden';
      if(kind==='property'||kind==='image'){
        const full=propertiesOf(row).find(p=>p.name===name);if(!full)return 'missing';
        const shown=visible.properties.find(p=>p.column.name===name);if(!shown)return 'hidden';
        return kind==='image'&&shown.column.type!=='media'&&shown.column.type!=='attachment'?'missing':'visible';
      }
      const full=relationsOf(row).find(r=>r.name===name);if(!full)return 'missing';
      if(!visible.relations.some(r=>r.name===name))return 'hidden';
      if(targetType&&full.targetType.id!==targetType)return 'missing';
      if(pinnedVersion){const n=parseTypeVersion(pinnedVersion);if(n===null)return 'missing';const previous=await loadType(s,i.principal.workspaceId,sourceType,n);const old=previous&&relationsOf(previous).find(r=>r.name===name);
        if(!old||digest({target:old.targetType.id,key:old.sourceProperty??null,backing:old.backing??null})!==digest({target:full.targetType.id,key:full.sourceProperty??null,backing:full.backing??null}))return 'missing';}
      return 'visible';
    },
    async objectViewType(s,i,id,write,c){
      if(write){await lockJoinWorkspace(s,i.principal.workspaceId);await lockTypeShape(s,i.principal.workspaceId,id,true);}
      const type=await getTypeVersion(rt,s,i,id,'current',c);if(type instanceof Denied)return type;
      if(write&&!await viewWritable(s,i,id,c))return new Denied(404,'not_found');
      return type;
    },
    objectViewWritable:(s,i,id,c)=>viewWritable(s,i,id,c),
    async objectCommentManage(s,i,id,c){
      const object=await getObject(rt,s,i,id,c);if(object instanceof Denied||object.state==='tombstone')return false;
      const type=typeOfObjectId(id);if(!type)return false;
      const result=await authorize(rt,s,i,policyRef(s,i.principal.workspaceId,'object-type',type),'grant',c);
      return !(result instanceof Denied)&&result.rowFilterDigest===null;
    },
    beforeArchiveActionDefinition:(s,ws,id)=>beforeArchiveActionDefinition(s,ws,id),
    setInterfaceActionPort: port => {rt.interfaceActions=port;},
    listInterfaces: (s,i,o,c)=>listInterfaces(rt,s,i,o,c),
    getInterface: (s,i,id,c,v)=>getInterface(rt,s,i,id,c,v),
    setInterfaceArchived: (s,i,id,b,k,c)=>setInterfaceArchived(rt,s,i,id,b,k,c),
    saveInterface: (s,i,b,e,id,k,c)=>saveInterface(rt,s,i,b,e,id,k,c),
    queryInterface: (s,i,id,b,c)=>queryInterface(rt,s,i,id,b,c),
    interfaceLinks: (s,i,id,v,object,link,o,c)=>interfaceLinks(rt,s,i,id,v,object,link,o,c),
    implementingTypes: (s,i,id,v,c)=>implementingTypes(rt,s,i,id,v,c),
    interfaceImplementation: (s,i,t,id,v,c)=>interfaceImplementation(rt,s,i,t,id,v,c),
    resolveInterfaceAction: (s,i,b,c,replay)=>resolveInterfaceAction(rt,s,i,b,c,replay),
    listRegistry: (s,i,k,o,c) => listRegistry(rt,s,i,k,o,c),
    getRegistry: (s,i,k,id,c,v) => getRegistry(rt,s,i,k,id,c,v),
    saveRegistry: (s,i,k,b,e,id,key,c) => saveRegistry(rt,s,i,k,b,e,id,key,c),
    actionObject: (s, i, id, c, l, ctx) => actionObject(rt,s,i,id,c,l,ctx),
    authorizeActionEdits: (s,i,e,ctx,reads) => authorizeActionEdits(rt,s,i,e,ctx,reads),
    applyActionEdits: (s,i,e,simulate,ctx) => applyActionEdits(rt,s,i,e,simulate,ctx),
    listTypeGroups: (session, identity, opts) => listTypeGroups(rt, session, identity, opts),
    getTypeGroup: (session, identity, id) => getTypeGroup(session, identity, id),
    createTypeGroup: (session, identity, request, key, context) => createTypeGroup(rt, session, identity, request, key, context),
    listTypes: (session, identity, opts, context) => listTypes(rt, session, identity, opts, context),
    listTypeVersions: (session, identity, limit, context) => listTypeVersions(rt, session, identity, limit, context),
    getType: (session, identity, typeId, opts, context) => getType(rt, session, identity, typeId, opts, context),
    listObjects: (session, identity, opts, context) => listObjects(rt, session, identity, opts, context),
    listRelations: (session, identity, objectId, opts, context) => listRelations(rt, session, identity, objectId, opts, context),
    createType: (session, identity, request, key, context) => createType(rt, session, identity, request, key, context),
    createTypeVersion: (session, identity, typeId, request, expected, key, context) => createTypeVersion(rt, session, identity, typeId, request, expected, key, context),
    deleteType: (session, identity, typeId, expected, actionsUsing, context) => deleteType(rt, session, identity, typeId, expected, actionsUsing, context),
    getTypeVersion: (session, identity, typeId, version, context) => getTypeVersion(rt, session, identity, typeId, version, context),
    getObject: (session, identity, objectId, context) => getObject(rt, session, identity, objectId, context),
    queryObjects: (session, identity, request, context) => queryObjects(rt, session, identity, request, context),
    queryEvidence: (session,identity,type,context) => queryEvidence(rt,session,identity,type,context),
    countObjects: (session, identity, request, context) => countObjects(rt, session, identity, request, context),
    facetObjects: (session, identity, request, context) => facetObjects(rt, session, identity, request, context),
    aggregateObjects: (session, identity, body, context) => aggregateObjects(rt, session, identity, body, context),
    geoObjects: (session, identity, body, context) => geoObjects(rt, session, identity, body, context),
    searchAround: (session, identity, body, context) => searchAround(rt, session, identity, body, context),
    listExplorations: (s, i, o, c) => listExplorations(rt, s, i, o, c),
    getExploration: (s, i, id, c) => getExploration(rt, s, i, id, c),
    createExploration: (s, i, b, k, c) => createExploration(rt, s, i, b, k, c),
    updateExploration: (s, i, id, b, e, k, c) => updateExploration(rt, s, i, id, b, e, k, c),
    deleteExploration: (s, i, id, e, k, c) => deleteExploration(rt, s, i, id, e, k, c),
    listExplorationFolders: (s, i, o) => listExplorationFolders(rt, s, i, o),
    createExplorationFolder: (s, i, b, k, c) => createExplorationFolder(s, i, b, k, c),
    updateExplorationFolder: (s, i, id, b, e, k, c) => updateExplorationFolder(s, i, id, b, e, k, c),
    deleteExplorationFolder: (s, i, id, e, k, c) => deleteExplorationFolder(s, i, id, e, k, c),
    writeOperational: (session, identity, objectId, changes, expected, context) => writeOperational(rt, session, identity, objectId, changes, expected, context),
    getRelation: (session, identity, relationId, context) => getRelation(rt, session, identity, relationId, context),
    linkObjects: (session, identity, request, context) => linkObjects(rt, session, identity, request, context),
    unlinkObjects: (session, identity, request, context) => unlinkObjects(rt, session, identity, request, context),
    projectType: (session, workspaceId, typeId, opts) => projectType(rt, session, workspaceId, typeId, opts),
    projectDataset: (session, workspaceId, datasetId, opts) => projectDataset(rt, session, workspaceId, datasetId, opts),
    projectPending: (session, opts) => projectPending(rt, session, opts),
    liveObjects: (session, workspaceId, ids) => liveObjects(session, workspaceId, ids),
    async typeStatus(session, workspaceId, typeId) {
      const head = await loadType(session, workspaceId, typeId);
      return head ? freshnessOf(rt.catalog, session, workspaceId, head) : null;
    },
  };
}
