import {checkSeries,assertSeriesEvolution,seriesDatasetAccess} from './time-series-definition.ts';
import { assertWritebackSchema } from './writeback-queue.ts';
// Object types and their versions (ObjectTypeVersion). Create type and create version require Idempotency-Key; create version requires If-Match =
// current version number. The version is IMputable: change the definition is to create the next one. Who defines the type needs to read the source dataset
// in full (no line filter), because the projection publishes its lines under the TIPO policy.
import { writebackVisible } from './writeback.ts';
import { admitImplementationActions,validateImplementations,visibleImplementations,assertIncomingImplementations } from './interface-implementations.ts';
import { joinAccess } from './join-access.ts';
import { record } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { ObjectTypeDetail, ObjectTypeList, ObjectTypeRequest, ObjectTypeSummary, ObjectTypeVersion } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { ensureOwnerTypeRead, ensureOwnerTypeWrite, extendObjectTypeRoles } from '@datacube/policy';
import { indexRemove, indexUpsert } from '@datacube/search';
import { assertEvolution, checkDefinition, definitionDigest, expressionDigestFor, validRequest, validatedTypeInput } from './definition.ts';
import { latestRun } from './freshness.ts';
import { parseTypeVersion, typeIdPattern, typeVersionLabel } from './ids.ts';
import { loadHeads, loadType, loadTypeHistory, propertiesOf, relationsOf, typeRef, sourceRefs } from './model.ts';
import type { PropertyInfo, Redactor, TypeRow, RelationInfo, TypeDefinition } from './model.ts';
import { canReadType, sourceRedactor, typeAccess, withoutSensitive } from './query.ts';
import type { TypeAccess } from './query.ts';
import { countObjects } from './objects.ts';
import { listOptions, listPage } from './pagination.ts';
import type { ListOptions } from './pagination.ts';
import { authorize, policyRef } from './runtime.ts';
import type { OntologyContext, Runtime } from './runtime.ts';

import { metadataOf, matchesType, typeFilters } from './type-metadata.ts';
import { typeIndexEntry } from './search.ts';
import { reindexTypeObjects } from './search-rebuild.ts';
import type { TypeListOptions } from './type-metadata.ts';
import { assertTypeGroups } from './type-groups.ts';
import { ProjectionError, backfillProjectedRelations, leftToWorker, lockJoinWorkspace, maxRewrittenObjects, projectType, projectionFailure } from './projection.ts';
import { assertNoKeyDependents, assertNoSourceEdits, checkSourceRows, convertedSources, ontologyKeyDependents } from './key-change.ts';
import {searchVolume} from '@datacube/volumes';
import {propertyConstraints,assertRules} from './rich-schema.ts';
import {lockTypeShape} from './shape-lock.ts';
import {resolvePropertyDefinition} from './property-definitions.ts';
import { phaseTimer } from './timing.ts';
import { typeRoleColumns } from './type-permissions.ts';

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

type PropertySpec = ObjectTypeRequest['properties'][number];
const settingNames = ['visibility', 'editable', 'searchable', 'required', 'sensitive'] as const;
/** The keys to the Properties tab that the guard (DAT-248) version, without those missing. */
const settingsOf = (spec: PropertySpec | undefined): Partial<Pick<PropertySpec, typeof settingNames[number]>> =>
  Object.fromEntries(settingNames.filter(name => spec?.[name] !== undefined).map(name => [name, spec![name]]));

/** Type entry in the search index: display name, technical name, plural and nicknames (definite metadata). */
async function indexType(session: TenantSession, workspaceId: string, row: Pick<TypeRow, 'type_id' | 'version_no' | 'definition' | 'created_by' | 'created_at'>): Promise<void> {
  await indexUpsert(session, typeIndexEntry(workspaceId, row));
}

/**
 * * ObjectTypeVersion of the contract. `visible` restricts properties to those that the policy lets the reader see (null = all, for whom he has
 * just defined the type); relation only appears if the reader sees the property that supports it and can read the tipo-alvo (`readable`).
 */
async function view(session: TenantSession, workspaceId: string, row: TypeRow, visible: ReadonlySet<string> | null, readable: (typeId: string) => Promise<boolean>, redact: Redactor | null, implementations: NonNullable<ObjectTypeRequest['interfaceImplementations']>, joinReadable: (relation: RelationInfo) => Promise<{columns: ReadonlySet<string>} | null>, showWriteback:boolean,series:NonNullable<ObjectTypeRequest['timeSeries']>, showProjectionFailure = false): Promise<ObjectTypeVersion> {
  // Anyone who does not read the source dataset does not learn what is or in which snapshot the version was set (the creator, who read the dataset to set, sees the real).
  const snapshot = redact ? redact(row.source_dataset_id, row.source_snapshot) : row.source_snapshot;
  const shown = propertiesOf(row).filter(property => visible === null || visible.has(property.name));
  // DAT-111: display name and description of each property and of each relationship live in the definition (the technical name remains the key).
  const display = new Map(row.definition.properties.map(entry => [entry.column.name, entry]));
  // Shared metadata is owned by the pinned registry version, not copied and independently edited on each type.
  for(const property of shown)if(property.sharedProperty){
    const shared=await resolvePropertyDefinition(session,workspaceId,property.sharedProperty);
    const previous=display.get(property.name)!;
    if(shared)display.set(property.name,{...previous,displayName:String(shared.definition.displayName),description:String(shared.definition.description||'')});
  }
  const relationDisplay = new Map(row.definition.relations.map(entry => [entry.name, entry]));
  const meta = metadataOf(row.definition);
  // Title that the reader does not see does not appear (screens follow their rule).
  if (meta.titleProperty !== undefined && !shown.some(property => property.name === meta.titleProperty)) delete meta.titleProperty;
  const relations = [];
  for (const relation of relationsOf(row)) {
    if (relation.byKey && visible !== null && !visible.has(relation.sourceProperty!)) continue;
    if (!(await readable(relation.targetType.id))) continue;
    const join = await joinReadable(relation); if (!join) continue;
    const named = relationDisplay.get(relation.name);
    relations.push({ name: relation.name, targetType: relation.targetType, cardinality: relation.cardinality, onDelete: relation.onDelete, policyVersion: row.policy_version, ...(named?.sourceProperty ? {sourceProperty:named.sourceProperty} : {}), ...(relation.backing ? {backing:{...relation.backing,properties:relation.backing.properties.filter(p=>join.columns.has(p.name))}} : {}),
      ...(named?.displayName === undefined ? {} : { displayName: named.displayName }), ...(named?.inverseDisplayName === undefined ? {} : { inverseDisplayName: named.inverseDisplayName }) });
  }
  const run = await latestRun(session, workspaceId, row.type_id);
  // Failures are operational and only appear in the current version to whom you
  // see all properties and unwrote sources; historical versions do not inherit the
  // current state.
  const current = await loadType(session, workspaceId, row.type_id);
  const canSeeFailure = showProjectionFailure && current?.version_no === row.version_no;
  const failure = canSeeFailure ? await projectionFailure(session, workspaceId, row.type_id) : null;
  return assertValid<ObjectTypeVersion>('ObjectTypeVersion', {
    ref: typeRef(session, workspaceId, row),
    ...meta,
    identifierProperty: row.definition.identifierProperty,
    properties: shown.map((property: PropertyInfo) => ({
      column: property.column,
      owner: property.owner,
      source: property.owner === 'source' ? snapshot.resource : null,
      expressionDigest: expressionDigestFor(property),
      ...(property.valueType?{valueType:property.valueType}:{}),...(property.sharedProperty?{sharedProperty:property.sharedProperty}:{}),...(property.sourceEncoding?{sourceEncoding:property.sourceEncoding}:{}),
      ...(display.get(property.name)?.displayName === undefined ? {} : { displayName: display.get(property.name)!.displayName }),
      ...(display.get(property.name)?.description === undefined ? {} : { description: display.get(property.name)!.description }),
      ...(display.get(property.name)?.valueFormatting === undefined ? {} : { valueFormatting: display.get(property.name)!.valueFormatting }),
      // DAT-248: visibility, editing by Action, search, mandatory and property sensitivity (only when defined).
      ...settingsOf(display.get(property.name)),
    })),
    interfaces: row.definition.interfaces,
    ...(implementations.length ? {interfaceImplementations:implementations} : {}),
    relations,
    ...(row.definition.timeSeries ? {timeSeries:series} : {}),
    policyVersion: row.policy_version,
    projection: { source: snapshot, strategy: row.strategy, watermark: run ? run.watermark.toISOString() : null, ...(row.definition.projection.sources ? {sources:(row.source_snapshots ?? [row.source_snapshot]).map(item=>redact?redact(item.resource.id,item):item)} : {}), ...(showWriteback && row.definition.projection.writeback ? {writeback:row.definition.projection.writeback.dataset} : {}), ...(failure ? {failure:{code:failure.code,attempts:failure.attempts,failedAt:failure.failedAt.toISOString(),nextAttemptAt:failure.nextAttemptAt.toISOString()}} : {}) },
    // DAT-111: Who created the version and when (The History of Ontology Manager).
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  });
}

async function canShowProjectionFailure(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: TypeRow, visible: ReadonlySet<string> | null, typeRowFilter: boolean, context: OntologyContext): Promise<boolean> {
  const properties = propertiesOf(row);
  if (typeRowFilter || (visible !== null && properties.some(property => !visible.has(property.name)))) return false;
  if (!await projectionFailure(session, identity.principal.workspaceId, row.type_id)) return false;
  const base = await typeAccess(rt, session, identity, row.type_id, undefined, 'read', context);
  if (base instanceof Denied || base.rowFilter !== null || base.decision.rowFilterDigest !== null || propertiesOf(base.row).some(property => !base.visible.some(entry => entry.name === property.name))) return false;
  for (const source of sourceRefs(row)) {
    const access = await rt.catalog.datasetAccess(session, identity, source.id, context);
    if (access instanceof Denied || access.rowFilter !== null || access.decision.rowFilterDigest !== null || (access.governance && access.governance.sql(() => '$1').predicate !== 'TRUE')) return false;
    if (properties.some(property => property.owner === 'source' && (!access.decision.allowedColumns.includes(property.column.name) || access.governance?.maskedColumns.has(property.column.name)))) return false;
  }
  // Reconciliation can propagate inconsistent tips by rounds in
  // workspace. Since failure has no provenance, it is safe to expose it only
  // if all physical junctions potentially read are fully visible.
  for (const source of await loadHeads(session, identity.principal.workspaceId)) for (const relation of relationsOf(source)) {
    if (!relation.backing) continue;
    for (const typeId of [source.type_id, relation.targetType.id]) {
      const type = await typeAccess(rt, session, identity, typeId, undefined, 'read', context);
      if (type instanceof Denied || type.rowFilter !== null || propertiesOf(type.row).some(property => !type.visible.some(visibleProperty => visibleProperty.name === property.name))) return false;
    }
    const access = await rt.catalog.datasetAccess(session, identity, relation.backing.dataset.id, context);
    const columns = [relation.backing.sourceColumn, relation.backing.targetColumn, ...relation.backing.properties.map(property => property.name)];
    if (access instanceof Denied || access.rowFilter !== null || access.decision.rowFilterDigest !== null || (access.governance && access.governance.sql(() => '$1').predicate !== 'TRUE') || columns.some(column => !access.decision.allowedColumns.includes(column) || access.governance?.maskedColumns.has(column))) return false;
  }
  return true;
}

async function insertVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: TypeDefinition, versionNo: number, policyVersion: string, context: OntologyContext): Promise<{ row: TypeRow } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const datasetId = request.projection.dataset.id;
  if(request.projection.writeback){
    assertWritebackSchema(request);
    const wb=request.projection.writeback.dataset;
    const found=(await session.query<{dataset_id:string}>('SELECT dataset_id FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3',[session.tenantId,workspaceId,request.typeId])).rows[0];
    if(wb.kind!=='dataset'||wb.tenantId!==session.tenantId||wb.workspaceId!==workspaceId||found?.dataset_id!==wb.id||(request.projection.sources??[request.projection.dataset]).some(source=>source.id===wb.id))throw invalid('projection');
  }
  const sources = request.projection.sources ?? [request.projection.dataset];
  if(request.projection.dataset.tenantId!==session.tenantId||request.projection.dataset.workspaceId!==workspaceId||sources.some(r=>r.tenantId!==session.tenantId||r.workspaceId!==workspaceId))throw new Refusal(403,'forbidden');
  if (!sources.length || sources.length>10 || digest(sources[0])!==digest(request.projection.dataset) || new Set(sources.map(r=>r.id)).size!==sources.length) throw invalid('projection');
  if(sources.some(r=>r.kind!=='dataset'))throw invalid('projection');
  const snapshots:import('@datacube/contracts-ts').SnapshotRef[]=[];
  for(const source of sources){
    const access = await rt.catalog.datasetAccess(session, identity, source.id, context);
    if (access instanceof Denied) return access;

    await checkDefinition({ session, workspaceId, request, access, readableColumns: new Set(access.decision.allowedColumns), canReadTarget: typeId => canReadType(rt, session, identity, typeId, context),
      joinAccess: id => rt.catalog.datasetAccess(session, identity, id, context),
      canReadDefinition:async ref=>ref.tenantId===session.tenantId&&ref.workspaceId===workspaceId&&!(await authorize(rt,session,identity,ref,'read',context) instanceof Denied),
      canReadVolume:async ref=>ref.tenantId===session.tenantId&&ref.workspaceId===workspaceId&&ref.kind==='volume'&&!!await searchVolume(session,identity,ref.id,context,{...rt.policy,now:rt.now}),
    });
    if(access.governance&&access.governance.sql(() => '$1').predicate!=='TRUE')throw new Refusal(403,'forbidden');
    if(request.properties.some(p=>p.owner==='source'&&access.governance?.maskedColumns.has(p.column.name)))throw invalid('properties');
    snapshots.push(access.snapshot);
  }
  await checkSeries(rt,session,identity,request,context);
  const impl=await validateImplementations(rt,session,identity,request,context);if(impl instanceof Denied)return impl;
  await assertIncomingImplementations(session,workspaceId,request);
  // New constraints may not invalidate values already stored in live objects.
  for(const property of request.properties)if(property.valueType||property.sharedProperty){
    const rules=await propertyConstraints(session,workspaceId,property);
    const values=await session.query<{value:import('@datacube/contracts-ts').TypedValue}>("SELECT properties -> $4 AS value FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND lifecycle='live' AND properties ? $4",[session.tenantId,workspaceId,request.typeId,property.column.name]);
    for(const row of values.rows)assertRules(row.value,property.column,rules);
  }
  // DAT-248 (ONT-09): Property of mandatory origin cannot already have live object valueless (the following synchronization would refuse the source line).
  for (const property of request.properties) if (property.required === true && property.owner === 'source') {
    const missing = (await session.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND lifecycle<>'tombstone' AND (NOT properties ? $4 OR properties->$4->>'type'='null')`,
      [session.tenantId, workspaceId, request.typeId, property.column.name])).rows[0]!.n;
    if (missing > 0) throw new Refusal(422, 'invalid_schema', [{ field: 'properties', reason: 'invalid' }], { message: `${missing} object${missing === 1 ? ' has' : 's have'} no value for ${property.displayName ?? property.column.name}. Fill the source column before making it required.` });
  }
  await assertTypeGroups(session, workspaceId, request.groups ?? []);
  const now = rt.now();
  const inserted = await session.query<TypeRow>(
    `INSERT INTO ontologia.object_type_versions (tenant_id, workspace_id, type_id, version_no, definition, definition_digest, source_dataset_id, source_snapshot, source_snapshots, strategy, policy_version, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING type_id, version_no, definition, definition_digest, source_dataset_id, source_snapshot, source_snapshots, strategy, policy_version, created_by, created_at`,
    [session.tenantId, workspaceId, request.typeId, versionNo, JSON.stringify({ ...metadataOf(request), ...request }), definitionDigest({ ...metadataOf(request), ...request }), datasetId, JSON.stringify(snapshots[0]), JSON.stringify(snapshots), request.projection.strategy, policyVersion, principal.subjectId, now],
  ).catch((error: unknown) => {
    // The primary key is the compare-and-swap version: two competing creations of the same number, the second loses.
    if ((error as { code?: string }).code === '23505') throw new Refusal(409, 'revision_conflict', [{ field: 'typeId', reason: 'conflict' }]);
    throw error;
  });
  await indexType(session, workspaceId, inserted.rows[0]!);
  // The administrative grant of object-type does not have properties: the creator of the type (author of v1) gains explicit reading of the properties of the version, such as the dataset owner (ADR-26).
  const owner = (await session.query<{ created_by: string; subject_kind: 'human' | 'service' | null }>(
    `SELECT v.created_by, (SELECT m.subject_kind FROM fundacao.memberships m WHERE m.tenant_id = v.tenant_id AND m.workspace_id = v.workspace_id AND m.subject_id = v.created_by LIMIT 1) AS subject_kind
       FROM ontologia.object_type_versions v WHERE v.tenant_id = $1 AND v.workspace_id = $2 AND v.type_id = $3 AND v.version_no = 1`, [session.tenantId, workspaceId, request.typeId])).rows[0];
  if (owner) {
    const subject = { kind: owner.subject_kind ?? 'human' as const, id: owner.created_by };
    const properties = typeRoleColumns(inserted.rows[0]!.definition);
    // Writing about the same properties of the Editor role: Action also edits column that comes from the table (user-edits.ts). What cannot change (key, FK of projected
    // link, media, derivative) is rejected by the editing itself, and writing outside Action remains only in the operational ones.
    if (subject.kind !== 'service') await ensureOwnerTypeWrite(session, { actor: principal, requestId: context.requestId }, { workspaceId, typeId: request.typeId, subject, properties });
    await ensureOwnerTypeRead(session, { actor: principal, requestId: context.requestId }, { workspaceId, typeId: request.typeId, subject, properties });
  }
  // Security tab roles (Viewer, Editor, Owner) cover the new properties of this version, as they covered those of the previous one.
  const previous = versionNo > 1 ? await loadType(session, workspaceId, request.typeId, versionNo - 1) : null;
  if (previous) await extendObjectTypeRoles(session, { actor: principal, requestId: context.requestId }, { workspaceId, typeId: request.typeId, previous: typeRoleColumns(previous.definition), current: typeRoleColumns(inserted.rows[0]!.definition) });
  return { row: inserted.rows[0]! };
}

/**
 * * Change that reads the entire table before publishing (key, base type) uses the API reader, smaller than the projection reader (`storage/src/snapshot-read-limits.ts`).
 * Table that it does not read turns into a refusal with the reason, and not a server error (DAT-339).
 */
async function wholeSource<R>(read: () => Promise<R>): Promise<R> {
  try { return await read(); }
  catch (error) {
    if (!(error instanceof Error) || error.message !== 'snapshot_read_unavailable') throw error;
    throw new Refusal(422, 'capability_unsupported', [], { message: 'This change checks every row of the source table before publishing, and the table could not be read. Changing the primary key or a base type works with tables of up to 500,000 rows, changing up to 4 properties at a time. Nothing was published.' });
  }
}

/** POST /v1/object-types: Creates the type with v1 version. */
export async function createType(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: OntologyContext): Promise<ObjectTypeVersion | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  await lockJoinWorkspace(session,workspaceId);
  const body = validRequest(request);
  if (!typeIdPattern.test(body.typeId)) throw invalid('typeId');
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, 'object-type', body.typeId), 'create', context, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  const payloadDigest = digest({ workspaceId, body });
  const started = await beginIdempotent<ObjectTypeVersion>(session, principal.subjectId, 'ontology.type.create', idempotencyKey, payloadDigest);
  if (started.replay) return getTypeVersion(rt, session, identity, started.replay.ref.id, started.replay.ref.version, context);
  await admitImplementationActions(rt,session,workspaceId,body);
  // Serializes creations of the same type until the end of the transaction.
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ontology-type\n${session.tenantId}\n${workspaceId}\n${body.typeId}`]);
  if (await loadType(session, workspaceId, body.typeId)) throw new Refusal(409, 'revision_conflict', [{ field: 'typeId', reason: 'conflict' }]);
  const created = await insertVersion(rt, session, identity, body, 1, decision.policyVersion, context);
  if (created instanceof Denied) return created;
  await record(session, { principal, operation: 'ontology.type.create', resource: { kind: 'object-type', id: body.typeId, version: 'v1' }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { definition: created.row.definition_digest, dataset: body.projection.dataset.id, properties: body.properties.length, relations: body.relations.length } });
  const result = await view(session, workspaceId, created.row, null, async () => true, null, await visibleImplementations(rt,session,identity,created.row.definition,null,context), async r => ({columns:new Set(r.backing?.properties.map(p=>p.name) ?? [])}), !created.row.definition.projection.writeback || await writebackVisible(rt,session,identity,created.row.type_id,created.row.definition.projection.writeback.dataset.id,context),created.row.definition.timeSeries??[],await canShowProjectionFailure(rt,session,identity,created.row,null,false,context));
  await finishIdempotent(session, principal.subjectId, 'ontology.type.create', idempotencyKey, payloadDigest, result);
  return result;
}

/** POST /v1/object-types/{id}/versions: the next version. `expectedVersion` is the number of the current version that the client read (If-Match). */
export async function createTypeVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, typeId: string, request: unknown, expectedVersion: number, idempotencyKey: string, context: OntologyContext): Promise<ObjectTypeVersion | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const timing = phaseTimer(context.onTiming, 'version.workspace_lock');
  try {
  await lockJoinWorkspace(session,workspaceId);
  timing.next('version.request_validation');
  const {definition: body, clearTitle} = validatedTypeInput(request);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw invalid('if-match');
  if (body.typeId !== typeId) throw invalid('typeId');
  await admitImplementationActions(rt,session,workspaceId,body);
  timing.next('version.shape_lock');
  await lockTypeShape(session,workspaceId,typeId,true);
  timing.next('version.authorization');
  const head = await loadType(session, workspaceId, typeId);
  if (!head) return hidden();
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, 'object-type', typeId), 'write', context);
  if (decision instanceof Denied) return decision;
  timing.next('version.idempotency');
  // Repeating a already completed request returns the same result even if If-Match is old now.
  const payloadDigest = digest({ workspaceId, typeId, expectedVersion, body, ...(clearTitle ? {clearTitle: true} : {}) });
  const started = await beginIdempotent<ObjectTypeVersion>(session, principal.subjectId, 'ontology.type.version', idempotencyKey, payloadDigest);
  if (started.replay) {
    timing.next('version.response');
    return await getTypeVersion(rt, session, identity, started.replay.ref.id, started.replay.ref.version, context);
  }
  timing.next('version.type_lock');
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ontology-type\n${session.tenantId}\n${workspaceId}\n${typeId}`]);
  timing.next('version.current_visibility');
  const current = await loadType(session, workspaceId, typeId);
  if (!current) return hidden();
  if (current.version_no !== expectedVersion) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  // A representation that has hidden FK cannot publish a partial definition and remove the relationship implicitly.
  const keyed=relationsOf(current).filter(r=>r.byKey);
  if(keyed.length){
    const read=await typeAccess(rt,session,identity,typeId,undefined,'read',context);
    if(read instanceof Denied || keyed.some(r=>!read.visible.some(p=>p.name===r.sourceProperty)))return hidden();
  }
  // Type reading also writes target relations or inaccessible junction attributes.
  // Do not accept a version obtained from an incomplete representation as implicit removal.
  for(const relation of relationsOf(current)){
    if(!await canReadType(rt,session,identity,relation.targetType.id,context))return hidden();
    if(relation.backing && !body.relations.some(candidate=>candidate.name===relation.name)){
      const deleted=await session.query("SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3",[session.tenantId,workspaceId,relation.backing.dataset.id]);
      if(deleted.rowCount)continue;
    }
    const access=await joinAccess(rt,session,identity,relation,context);
    if(!access || (relation.backing && relation.backing.properties.some(p=>!access.columns.has(p.name))))return hidden();
  }
  if(current.definition.timeSeries?.length){
    const read=await typeAccess(rt,session,identity,typeId,undefined,'read',context);if(read instanceof Denied)return hidden();
    for(const item of current.definition.timeSeries){
      if(!body.timeSeries?.some(next=>next.name===item.name)){
        const deleted=await session.query("SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3",[session.tenantId,workspaceId,item.dataset.id]);if(deleted.rowCount)continue;
      }
      if(!read.decision.allowedColumns.includes(item.name)||!read.decision.allowedColumns.includes(item.seriesIdProperty)||!await seriesDatasetAccess(rt,session,identity,item,context))return hidden();
    }
  }
  if ((current.definition.interfaceImplementations ?? []).length) {
    const read = await typeAccess(rt, session, identity, typeId, undefined, 'read', context);
    if (read instanceof Denied) return hidden();
    const visible = await visibleImplementations(rt, session, identity, current.definition, new Set(read.visible.map(p=>p.name)), context);
    if (digest(visible) !== digest(current.definition.interfaceImplementations)) return hidden();
  }
  if(current.definition.projection.writeback){
    if(!await writebackVisible(rt,session,identity,typeId,current.definition.projection.writeback.dataset.id,context))return hidden();
    if(digest(body.projection.writeback??null)!==digest(current.definition.projection.writeback))throw invalid('projection');
  }
  // The version cannot replace fonts that the editor cannot check in the representation.
  for(const source of sourceRefs(current)){
    // A explicitly removed source may have been deleted; revocation of ACL is not deleted.
    if(body.projection.sources && !body.projection.sources.some(ref=>ref.id===source.id)){
      const deleted=await session.query("SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3",[session.tenantId,workspaceId,source.id]);
      if(deleted.rowCount)continue;
    }
    const access=await rt.catalog.datasetAccess(session,identity,source.id,context);
    if(access instanceof Denied || access.rowFilter!==null || access.decision.rowFilterDigest!==null || (access.governance&&access.governance.sql(()=>'$1').predicate!=='TRUE') || current.definition.properties.some(p=>p.owner==='source'&&(!access.decision.allowedColumns.includes(p.column.name)||access.governance?.maskedColumns.has(p.column.name))))return hidden();
  }
  timing.next('version.evolution');
  const history=await loadTypeHistory(session, workspaceId, typeId);
  // DAT-248 (ONT-04): The operating property changes the base type only while no object (live or deleted) has value in it; with value, the exchange would require converting data.
  // Only the one in the current version: name removed and recreated with another type remains refused (the history saves the old type).
  const retyped = body.properties.filter(p => p.owner === 'operational' && propertiesOf(current).some(old => old.name === p.column.name && old.owner === 'operational' && digest(old.column) !== digest(p.column))).map(p => p.column.name);
  for (const name of retyped) {
    const filled = (await session.query<{ n: number }>(`SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND properties ? $4 AND properties->$4->>'type'<>'null'`, [session.tenantId, workspaceId, typeId, name])).rows[0]!.n;
    if (filled > 0) throw new Refusal(422, 'invalid_schema', [{ field: 'properties', reason: 'invalid' }], { message: `${filled} object${filled === 1 ? ' has' : 's have'} a value for ${name}. Only an empty operational property can change its base type.` });
  }
  // DAT-248 (ONT-04): property of the source with new base type (safe conversion of column); projection converts and rewrites values in this transaction.
  const converted = convertedSources(current, body);
  // DAT-248 (ONT-05): Primary key exchange. Only with nothing holding the current ids (409 says what and how many); the new key needs to exist in every line and be unique.
  const keyChanged = body.identifierProperty !== current.definition.identifierProperty;
  if (keyChanged) {
    const next = body.properties.find(p => p.column.name === body.identifierProperty);
    if (!next || next.owner !== 'source' || (next.column.type !== 'string' && next.column.type !== 'integer')) throw invalid('identifierProperty');
    assertNoKeyDependents((current.definition as { displayName?: string }).displayName || typeId, [...await ontologyKeyDependents(session, workspaceId, current), ...(context.keyDependents ? await context.keyDependents(typeId) : [])]);
  }
  assertEvolution(current,history,body,new Set([...retyped, ...converted.map(p => p.name)]),keyChanged);assertSeriesEvolution(history,body);
  await assertNoSourceEdits(session, workspaceId, typeId, converted);
  await wholeSource(() => checkSourceRows(rt, session, workspaceId, body, keyChanged ? body.identifierProperty : null, converted));
  timing.next('version.insert');
  const inherited = metadataOf(current.definition);
  if (clearTitle) delete inherited.titleProperty;
  const created = await insertVersion(rt, session, identity, { ...inherited, ...body }, current.version_no + 1, decision.policyVersion, context);
  if (created instanceof Denied) return created;
  timing.next('version.outbox');
  await session.query(
    `INSERT INTO fundacao.outbox(tenant_id,workspace_id,aggregate_id,aggregate_version,event_type,causation_id,correlation_id,payload) VALUES($1,$2,$3,$4,'ontology.type_definition_changed',$5,$6,$7::jsonb)`,
    [session.tenantId,workspaceId,typeId,created.row.version_no,context.requestId,context.traceId??context.requestId,JSON.stringify({typeId,version:created.row.version_no})]);
  // insertVersion has already validated the reading of the origin and tipos-alvo; the readings of the relationships continue to filter both ends.
  // DAT-248 (ONT-08, ONT-10): changed what is searchable, the search index of objects follows in the same transaction.
  // Type with many objects: the projection of the new version, in the worker, rewrites the index.
  const rewritten = keyChanged || converted.length > 0;
  const large = await leftToWorker(rt, session, workspaceId, typeId, ...(rewritten ? [Math.min(rt.publishObjects ?? maxRewrittenObjects, maxRewrittenObjects)] : []));
  if (!large) await reindexTypeObjects(session, workspaceId, typeId, current.definition, created.row.definition);
  timing.next('version.backfill');
  const relations = await backfillProjectedRelations(rt, session, workspaceId, created.row, rt.now(), current, context.onTiming);
  if (rewritten && !large && relations === 'done') {
    // The new version changes the id or type of values: projection now rotates in the same transaction, and nobody sees objects with the old id or type.
    // In a large type, or with a large junction, it does not fit in the request: the source has already been checked above and the worker rewrites the objects. Until then the objects remain
    // readable as they were and, if the key has changed, do not accept editing or connection (assertCurrentKey).
    timing.next('version.reproject');
    try { await wholeSource(() => projectType(rt, session, workspaceId, typeId, { requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}) })); }
    catch (error) {
      if (error instanceof ProjectionError) throw new Refusal(422, 'invalid_schema', [{ field: 'properties', reason: 'invalid' }], { message: `The source can't be projected with this version (${error.code.replace('_', ' ')}). Nothing was published.` });
      throw error;
    }
  }
  timing.next('version.finalize');
  // One failure may have come from another junction during the cascade reconciliation.
  // Without persistent provenance, invalidate the diagnosis of entire
  // workspace when the definition changes. Unconsumed events try again.
  await session.query('DELETE FROM ontologia.projection_failures WHERE tenant_id=$1 AND workspace_id=$2', [session.tenantId, workspaceId]);
  await record(session, { principal, operation: 'ontology.type.version', resource: { kind: 'object-type', id: typeId, version: typeVersionLabel(created.row.version_no) }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { definition: created.row.definition_digest, from: current.version_no, dataset: body.projection.dataset.id } });
  timing.next('version.response');
  const result = await view(session, workspaceId, created.row, null, async () => true, null, await visibleImplementations(rt,session,identity,created.row.definition,null,context), async r => ({columns:new Set(r.backing?.properties.map(p=>p.name) ?? [])}), !created.row.definition.projection.writeback || await writebackVisible(rt,session,identity,created.row.type_id,created.row.definition.projection.writeback.dataset.id,context),created.row.definition.timeSeries??[],await canShowProjectionFailure(rt,session,identity,created.row,null,false,context));
  timing.next('version.idempotency_finish');
  await finishIdempotent(session, principal.subjectId, 'ontology.type.version', idempotencyKey, payloadDigest, result);
  return result;
  } finally { timing.finish(); }
}

/**
 * * GET /v1/object-types/{id}/versions/{version} (the version can be `current`). Requires type reading; the returned properties are those that the policy allows (not even in
 * definition prohibited property) and policy that grants the type without any property is 403. Relationship appears only if the property that sustains it
 * is visible and the tipo-alvo is also readable to the reader: reading the Order does not reveal the Customer.
 */
export async function getTypeVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, typeId: string, label: string, context: OntologyContext): Promise<ObjectTypeVersion | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  // `current` is the current version (the most numerous version): whoever consumes the type without knowing the number (the actions) reads it without guessing.
  const versionNo = label === 'current' ? undefined : parseTypeVersion(label);
  if (versionNo === null || !typeIdPattern.test(typeId)) return hidden();
  const row = await loadType(session, workspaceId, typeId, versionNo);
  if (!row) return hidden();
  const authorized = await authorize(rt, session, identity, policyRef(session, workspaceId, 'object-type', typeId), 'read', context);
  if (authorized instanceof Denied) return authorized;
  const decision = await withoutSensitive(rt, session, identity, (await loadType(session, workspaceId, typeId)) ?? row, authorized);
  const allowed = new Set(decision.allowedColumns);
  const visible = new Set(propertiesOf(row).map(property => property.name).filter(name => allowed.has(name)));
  if (visible.size === 0 || !allowed.has(row.definition.identifierProperty)) return new Denied(403, 'forbidden');
  const memo = new Map<string, boolean>();
  const readable = async (targetId: string): Promise<boolean> => {
    if (targetId === typeId) return true;
    if (!memo.has(targetId)) memo.set(targetId, await canReadType(rt, session, identity, targetId));
    return memo.get(targetId)!;
  };
  return view(session, workspaceId, row, visible, readable, await sourceRedactor(rt, session, identity, sourceRefs(row).map(ref=>ref.id)), await visibleImplementations(rt,session,identity,row.definition,visible,context), async relation => joinAccess(rt,session,identity,relation,context), !row.definition.projection.writeback || await writebackVisible(rt,session,identity,row.type_id,row.definition.projection.writeback.dataset.id,context),await visibleSeries(rt,session,identity,row,decision.allowedColumns,context),await canShowProjectionFailure(rt,session,identity,row,visible,decision.rowFilterDigest!==null,context));
}

async function visibleSeries(rt:Runtime,s:TenantSession,i:ResolvedIdentity,row:TypeRow,allowed:string[],ctx:OntologyContext){
 const result:NonNullable<ObjectTypeRequest['timeSeries']>=[];for(const item of row.definition.timeSeries??[])if(allowed.includes(item.name)&&allowed.includes(item.seriesIdProperty)&&await seriesDatasetAccess(rt,s,i,item,ctx))result.push(item);return result;
}

async function versionView(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, access: TypeAccess, context: OntologyContext): Promise<ObjectTypeVersion> {
  const visible = new Set(access.visible.map(property => property.name));
  return view(session, identity.principal.workspaceId, access.row, visible,
    async id => !((await typeAccess(rt, session, identity, id, undefined, 'read', context)) instanceof Denied), await sourceRedactor(rt, session, identity, sourceRefs(access.row).map(ref=>ref.id)), await visibleImplementations(rt,session,identity,access.row.definition,visible,context), async relation => joinAccess(rt,session,identity,relation,context), !access.row.definition.projection.writeback || await writebackVisible(rt,session,identity,access.row.type_id,access.row.definition.projection.writeback.dataset.id,context),await visibleSeries(rt,session,identity,access.row,access.decision.allowedColumns,context),await canShowProjectionFailure(rt,session,identity,access.row,visible,access.rowFilter!==null,context));
}

async function summary(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, access: TypeAccess, context: OntologyContext): Promise<ObjectTypeSummary | Denied> {
  const count = await countObjects(rt, session, identity, { type: typeRef(session, identity.principal.workspaceId, access.row) }, context);
  if (count instanceof Denied) return count;
  return { publishedVersion: await versionView(rt, session, identity, access, context), objectCount: count.count };
}

/** Published types: Filters the authorization before pagination and only counts the authorized set. */
export async function listTypes(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, options: TypeListOptions, context: OntologyContext): Promise<ObjectTypeList> {
  listOptions(options);
  const filters = typeFilters(options);
  const visible: TypeAccess[] = [];
  for (const head of await loadHeads(session, identity.principal.workspaceId)) {
    const access = await typeAccess(rt, session, identity, head.type_id, undefined, 'read', context);
    if (!(access instanceof Denied) && matchesType(access.row.definition, filters)) visible.push(access);
  }
  const page = listPage(rt, session, identity, options, { u: 'type-list', f: digest(filters), p: digest(visible.map(a => a.decision.policyVersion)), m: digest(visible.map(a => [a.row.type_id, a.row.version_no])) });
  const items: ObjectTypeSummary[] = [];
  for (const access of visible.slice(page.offset, page.offset + page.limit)) {
    const item = await summary(rt, session, identity, access, context);
    if (!(item instanceof Denied)) items.push(item);
  }
  return assertValid<ObjectTypeList>('ObjectTypeList', { items, nextCursor: page.next(visible.length > page.offset + page.limit) });
}

/**
 * * DAT-241: published versions that the reader sees, in the order of listTypes and without counting objects (the lineage graph does not show
 * it, and counting each type is the expensive part of the list). `truncated` says there are more visible types than `limit`.
 */
export async function listTypeVersions(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, limit: number, context: OntologyContext): Promise<{ items: ObjectTypeVersion[]; truncated: boolean }> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('limit outside 1.100');
  const items: ObjectTypeVersion[] = [];
  for (const head of await loadHeads(session, identity.principal.workspaceId)) {
    const access = await typeAccess(rt, session, identity, head.type_id, undefined, 'read', context);
    if (access instanceof Denied) continue;
    if (items.length === limit) return { items, truncated: true };
    items.push(await versionView(rt, session, identity, access, context));
  }
  return { items, truncated: false };
}

/** Detail with authorized versions in descending order; limit/cursor only page the history. */
export async function getType(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, typeId: string, options: ListOptions, context: OntologyContext): Promise<ObjectTypeDetail | Denied> {
  listOptions(options);
  if (!typeIdPattern.test(typeId)) return hidden();
  const access = await typeAccess(rt, session, identity, typeId, undefined, 'read', context);
  if (access instanceof Denied) return hidden();
  const current = await summary(rt, session, identity, access, context);
  if (current instanceof Denied) return hidden();
  const versions: TypeAccess[] = [];
  for (const row of (await loadTypeHistory(session, identity.principal.workspaceId, typeId)).reverse()) {
    const allowed = await typeAccess(rt, session, identity, typeId, row.version_no, 'read', context);
    if (!(allowed instanceof Denied)) versions.push(allowed);
  }
  const page = listPage(rt, session, identity, options, { u: 'type-versions', f: typeId, p: access.decision.policyVersion, m: digest(versions.map(a => a.row.version_no)) });
  const items: ObjectTypeVersion[] = [];
  for (const version of versions.slice(page.offset, page.offset + page.limit)) items.push(await versionView(rt, session, identity, version, context));
  return assertValid<ObjectTypeDetail>('ObjectTypeDetail', { ...current, versions: { items, nextCursor: page.next(versions.length > page.offset + page.limit) } });
}

/**
 * * DELETE /v1/object-types/{id} (DAT-111): the type enters the exclusion ledger and disappears from the lists, search and queries (every reader already filteres
 * by the ledger); versions, objects and the source table stay as they are (purging is of the exclusion task). `expectedVersion` is If-Match. Block (409) while
 * some action (`actionsUsing`, which API asks the owner of actions) or some type of link use the type: links of its own type and those of other types that point to it.
 */
export async function deleteType(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, typeId: string, expectedVersion: number, actionsUsing: readonly string[], context: OntologyContext): Promise<{ deleted: true } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (!typeIdPattern.test(typeId)) return hidden();
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw invalid('if-match');
  if (!(await loadType(session, workspaceId, typeId))) return hidden();
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, 'object-type', typeId), 'delete', context);
  if (decision instanceof Denied) return decision;
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ontology-type\n${session.tenantId}\n${workspaceId}\n${typeId}`]);
  const current = await loadType(session, workspaceId, typeId);
  if (!current) return hidden();
  if (current.version_no !== expectedVersion) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  const linked = relationsOf(current).length > 0 || (await loadHeads(session, workspaceId)).some(head => head.type_id !== typeId && relationsOf(head).some(relation => relation.targetType.id === typeId));
  const blockers = [...(actionsUsing.length > 0 ? [{ field: 'actions', reason: 'conflict' as const }] : []), ...(linked ? [{ field: 'relations', reason: 'conflict' as const }] : [])];
  if (blockers.length > 0) throw new Refusal(409, 'revision_conflict', blockers);
  await session.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'object-type', $3, 'user_request') ON CONFLICT DO NOTHING", [session.tenantId, workspaceId, typeId]);
  await indexRemove(session, { workspaceId, kind: 'object-type', id: typeId });
  await record(session, { principal, operation: 'ontology.type.delete', resource: { kind: 'object-type', id: typeId, version: typeVersionLabel(current.version_no) }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { dataset: current.source_dataset_id } });
  return { deleted: true };
}

/**
 * * DAT-131: ObjectTypeVersion that a branch draft would have if it were published (read only, nothing is recorded). `head` is the current version of the main when it
 * exists. It shows everything the draft states: who wrote the draft has already passed the type writing check.
 */
export async function draftTypeView(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, draft: ObjectTypeRequest, head: TypeRow | null, createdAt: Date, createdBy: string, context: OntologyContext): Promise<ObjectTypeVersion> {
  const workspaceId = identity.principal.workspaceId;
  const full = validRequest({ ...metadataOf(draft), ...draft,
    ...(draft.titleProperty === undefined && head?.definition.titleProperty ? {titleProperty: head.definition.titleProperty} : {}) });
  const snapshot = head?.source_snapshot ?? { resource: draft.projection.dataset, snapshotId: 'branch-draft', digest: `sha256:${'0'.repeat(64)}` };
  const row: TypeRow = {
    type_id: draft.typeId, version_no: (head?.version_no ?? 0) + 1, definition: full, definition_digest: definitionDigest(full),
    source_dataset_id: draft.projection.dataset.id, source_snapshot: snapshot, source_snapshots: head?.source_snapshots ?? null,
    strategy: draft.projection.strategy, policy_version: head?.policy_version ?? 'branch-draft', created_by: createdBy, created_at: createdAt,
  };
  return view(session, workspaceId, row, null, async id => id === draft.typeId || await canReadType(rt, session, identity, id, context), null,
    draft.interfaceImplementations ?? [], async r => ({ columns: new Set(r.backing?.properties.map(p => p.name) ?? []) }), true, draft.timeSeries ?? []);
}
