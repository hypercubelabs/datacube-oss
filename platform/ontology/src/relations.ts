// Relationships between objects. Reading a relationship requires the subject to read both objects (each under its own type of policy, with properties and line
// filter) and, when the relationship is born from a propriedade-chave, that this property is one of the permitted properties in the type of origin:
// The relationship does not inherit permission from either side, it requires both. Any fault answers 404, equal to "does not exist".
// Designed ratio (property of the same name at origin) is maintained by projection; the others are connected and disconnected by linkObjects and unlinkObjects.
import { assertWritebackSupports } from './writeback-queue.ts';
import { lockTypeShape } from './shape-lock.ts';
import { joinAccess } from './join-access.ts';
import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { ObjectRelationList, Relation } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { relationIdOf, revisionLabel, typeOfObjectId } from './ids.ts';
import { loadHeads, objectRefOf, relationsOf, resourceRef } from './model.ts';
import type { ObjectRow, Redactor } from './model.ts';
import type { RelationInfo } from './model.ts';
import { Binder, policySql, scopeSql, sourceRedactor, typeAccess } from './query.ts';
import type { TypeAccess } from './query.ts';
import type { OntologyContext, Runtime } from './runtime.ts';
import { assertCurrentKey } from './key-change.ts';
import { listOptions, listPage } from './pagination.ts';
import type { ListOptions } from './pagination.ts';

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const trail = (context: OntologyContext) => (context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId });

interface RelationRow {
  relation_id: string;
  relation_type: string;
  source_object_id: string;
  target_object_id: string;
  source_type_id: string;
  target_type_id: string;
  on_delete: 'restrict' | 'unlink' | 'tombstone';
  single: boolean;
  tombstone: boolean;
  revision: number;
  backing_dataset_id?: string | null;
  backing_properties?: Record<string, import('@datacube/contracts-ts').TypedValue> | null;
  backing_snapshot?: import('@datacube/contracts-ts').SnapshotRef | null;
}

const relationColumns = 'r.relation_id, r.relation_type, r.source_object_id, r.target_object_id, r.source_type_id, r.target_type_id, r.on_delete, r.single, r.tombstone, r.revision, r.backing_dataset_id, r.backing_properties, r.backing_snapshot';

/** The object, if the subject can see it under the access to his type (the historical relationship also sees the removed object). */
async function visibleObject(session: TenantSession, workspaceId: string, access: TypeAccess, objectId: string, options: { includeTombstone: boolean; lock?: boolean }): Promise<ObjectRow | null> {
  const binder = new Binder(session, workspaceId, access.row.type_id);
  const id = binder.bind(objectId);
  const { rows } = await session.query<ObjectRow>(
    `SELECT o.object_id, o.type_id, o.type_version_no, o.key_text, o.revision, o.properties, o.source_digest, o.source_dataset_id, o.source_version_no, o.source_snapshot_id, o.source_snapshot_digest, o.lifecycle, o.last_seen_run
       FROM ontologia.objects o WHERE ${scopeSql({ includeTombstone: options.includeTombstone, byId: true })} AND o.object_id = ${id} AND ${policySql(binder, access.rowFilter)}${options.lock ? ' FOR UPDATE OF o' : ''}`,
    binder.values,
  );
  return rows[0] ?? null;
}

function toRelation(session: TenantSession, workspaceId: string, row: RelationRow, source: ObjectRow, target: ObjectRow, policyVersion: string, redact: Redactor, allowed?: ReadonlySet<string>): Relation {
  return assertValid<Relation>('Relation', {
    ref: resourceRef(session, workspaceId, 'relation', row.relation_id, revisionLabel(row.revision)),
    source: objectRefOf(session, workspaceId, source, redact),
    target: objectRefOf(session, workspaceId, target, redact),
    relationType: row.relation_type,
    revision: row.revision,
    onDelete: row.on_delete,
    tombstone: row.tombstone,
    policyVersion,
    ...(row.backing_dataset_id && row.backing_snapshot ? { properties:Object.fromEntries(Object.entries(row.backing_properties ?? {}).filter(([key])=>allowed?.has(key))), backingSnapshot:row.backing_snapshot } : {}),
  });
}

// --- GET /v1/relations/{id} ---

/** Permissions already decided on in this request. The list reads up to hundreds of links of the same few types: deciding again in each took seconds (DAT-364). */
interface Decided {
  type(typeId: string): Promise<TypeAccess | Denied>;
  join(typeId: string, relation: RelationInfo): ReturnType<typeof joinAccess>;
  redact(datasetIds: readonly string[]): Promise<Redactor>;
}
function decidedOnce(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, context: OntologyContext): Decided {
  const once = <T>(decide: (key: string) => Promise<T>) => { const known = new Map<string, T>(); return async (key: string): Promise<T> => { if (!known.has(key)) known.set(key, await decide(key)); return known.get(key)!; }; };
  const relations = new Map<string, RelationInfo>();
  const join = once(key => joinAccess(rt, session, identity, relations.get(key)!, context));
  const redact = once(key => sourceRedactor(rt, session, identity, JSON.parse(key) as string[]));
  return {
    type: once(typeId => typeAccess(rt, session, identity, typeId, undefined, 'read', context)),
    join: (typeId, relation) => { const key = JSON.stringify([typeId, relation.name]); relations.set(key, relation); return join(key); },
    redact: datasetIds => redact(JSON.stringify([...new Set(datasetIds)].sort())),
  };
}

export async function getRelation(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, relationId: string, context: OntologyContext): Promise<Relation | Denied> {
  const { workspaceId } = identity.principal;
  const { rows } = await session.query<RelationRow>(`SELECT ${relationColumns} FROM ontologia.relations r WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND r.relation_id = $3`, [session.tenantId, workspaceId, relationId]);
  return rows[0] ? readRelation(rt, session, identity, rows[0], context, decidedOnce(rt, session, identity, context)) : hidden();
}

async function readRelation(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: RelationRow, context: OntologyContext, decided: Decided): Promise<Relation | Denied> {
  const { principal } = identity;
  const { workspaceId } = principal;
  const sourceAccess = await decided.type(row.source_type_id);
  if (sourceAccess instanceof Denied) return hidden();
  // The property that sustains the relationship (the key of the target) needs to be visible: projected relationship reveals its value.
  const definition = relationsOf(sourceAccess.row).find(entry => entry.name === row.relation_type);
  if (!definition || (definition.backing?.dataset.id ?? null) !== (row.backing_dataset_id ?? null)) return hidden();
  const join = await decided.join(row.source_type_id, definition);
  if (!join) return hidden();
  if (definition?.byKey && !sourceAccess.visible.some(property => property.name === definition.sourceProperty)) return hidden();
  const targetAccess = await decided.type(row.target_type_id);
  if (targetAccess instanceof Denied) return hidden();
  const source = await visibleObject(session, workspaceId, sourceAccess, row.source_object_id, { includeTombstone: true });
  const target = await visibleObject(session, workspaceId, targetAccess, row.target_object_id, { includeTombstone: true });
  if (!source || !target) return hidden();
  const result = toRelation(session, workspaceId, row, source, target, sourceAccess.decision.policyVersion, await decided.redact([source.source_dataset_id, target.source_dataset_id]), join.columns);
  await record(session, { principal, operation: 'ontology.relation.read', resource: { kind: 'relation', id: row.relation_id, version: revisionLabel(row.revision) }, decision: 'allowed', policyVersion: sourceAccess.decision.policyVersion, ...trail(context), payload: { relationType: row.relation_type, tombstone: row.tombstone } });
  return result;
}

// --- to turn on and off relationships that are not born of a propriedade-chave ---

/** Input and output relationships: both ends and key are filtered in SQL before LIMIT/OFFSET. */
export async function listRelations(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, objectId: string, options: ListOptions, context: OntologyContext): Promise<ObjectRelationList | Denied> {
  listOptions(options);
  const workspaceId = identity.principal.workspaceId;
  const typeId = typeOfObjectId(objectId);
  if (typeId === null) return hidden();
  const decided = decidedOnce(rt, session, identity, context);
  const root = await decided.type(typeId);
  if (root instanceof Denied) return hidden();
  const object = await visibleObject(session, workspaceId, root, objectId, { includeTombstone: false });
  if (!object) return hidden();

  const accesses: TypeAccess[] = [];
  for (const head of await loadHeads(session, workspaceId)) {
    const access = await decided.type(head.type_id);
    if (!(access instanceof Denied)) accesses.push(access);
  }
  const permitted = new Map<string,string[]>();
  for (const access of accesses) { const names:string[]=[]; for (const relation of relationsOf(access.row)) if ((!relation.byKey || access.visible.some(p=>p.name===relation.sourceProperty)) && await decided.join(access.row.type_id,relation)) names.push(relation.name); permitted.set(access.row.type_id,names); }
  const page = listPage(rt, session, identity, options, { u: 'object-relations', f: objectId, p: root.decision.policyVersion, m: digest(accesses.map(a => [a.row.type_id, a.row.version_no, permitted.get(a.row.type_id)])) });
  const binder = new Binder(session, workspaceId, typeId);
  const rootId = binder.bind(objectId);
  // The root has already been checked above. The other end is a purposely scalar subconsultation: a EXISTS inside the OR let the database exchange the search
  // for the key for a scan of all objects of the type (DAT-364). $3 remains the type of root. Each other type receives its own parameter in the same Binder.
  const endpoints = (side: 'source' | 'target'): string => accesses.map(access => {
    const type = access.row.type_id === typeId ? '$3' : binder.bind(access.row.type_id);
    const liveScope = scopeSql({ byId: true }).replace("o.type_id || '' = $3", `o.type_id || '' = ${type}`);
    const key = side === 'source' ? `AND r.relation_type = ANY(${binder.bind(permitted.get(access.row.type_id) ?? [])}::text[])` : '';
    return `(r.${side}_type_id = ${type} ${key} AND (r.${side}_object_id = ${rootId} OR (SELECT true FROM ontologia.objects o WHERE ${liveScope} AND o.object_id = r.${side}_object_id AND ${policySql(binder, access.rowFilter)}) IS TRUE))`;
  }).join(' OR ') || 'FALSE';
  const source = endpoints('source');
  const target = endpoints('target');
  // The connections of the object come out of the two indexes already in order; the permission of the other end is only checked until the page is filled, not in the thousands of links.
  const { rows } = await session.query<RelationRow>(
    `WITH linked AS MATERIALIZED (SELECT * FROM (
        SELECT ${relationColumns} FROM ontologia.relations r WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND NOT r.tombstone AND r.source_object_id = ${rootId}
        UNION ALL
        SELECT ${relationColumns} FROM ontologia.relations r WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND NOT r.tombstone AND r.target_object_id = ${rootId} AND r.source_object_id <> ${rootId}
      ) either ORDER BY relation_id COLLATE "C")
      SELECT ${relationColumns} FROM linked r WHERE (${source}) AND (${target})
      ORDER BY r.relation_id COLLATE "C" LIMIT ${binder.bind(page.limit + 1)} OFFSET ${binder.bind(page.offset)}`, binder.values);
  const items: Relation[] = [];
  for (const row of rows.slice(0, page.limit)) {
    const relation = await readRelation(rt, session, identity, row, context, decided);
    if (!(relation instanceof Denied)) items.push(relation);
  }
  return assertValid<ObjectRelationList>('ObjectRelationList', { items, nextCursor: page.next(rows.length > page.limit) });
}

export interface LinkRequest {
  /** Name of the relationship as stated in the type of object of origin. */
  relation: string;
  source: string;
  target: string;
}

/**
 * * Connects two objects by a relationship declared without propriedade-chave. Requires `write` in the source type (and only in the object that the line
 * filter lets pass) and reading of the target. `one` Cardinality: if the origin already has another living connection, 409 `revision_conflict`; connecting
 * the same pair twice is harmless.
 */
export async function linkObjects(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: LinkRequest, context: OntologyContext): Promise<Relation | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (typeof request !== 'object' || request === null || typeof request.relation !== 'string' || typeof request.source !== 'string' || typeof request.target !== 'string') throw invalid('body');
  const sourceType = typeOfObjectId(request.source);
  const targetType = typeOfObjectId(request.target);
  if (sourceType === null || targetType === null) return hidden();
  for(const type of [...new Set([sourceType,targetType])].sort())await lockTypeShape(session,workspaceId,type);
  const sourceAccess = await typeAccess(rt, session, identity, sourceType, undefined, 'write', context);
  if (sourceAccess instanceof Denied) return sourceAccess;
  const definition = relationsOf(sourceAccess.row).find(entry => entry.name === request.relation);
  // Nonexistent relationship and property-sustained relationship (of projection) respond equal.
  if (!definition || definition.projected || definition.targetType.id !== targetType) throw invalid('relation');
  const targetAccess = await typeAccess(rt, session, identity, targetType, undefined, 'read', context);
  if (targetAccess instanceof Denied) return targetAccess;
  const source = await visibleObject(session, workspaceId, sourceAccess, request.source, { includeTombstone: false, lock: true });
  const target = await visibleObject(session, workspaceId, targetAccess, request.target, { includeTombstone: false, lock: true });
  if (source) await assertCurrentKey(session, workspaceId, source, sourceAccess.head);
  if (target) await assertCurrentKey(session, workspaceId, target, targetAccess.head);
  if (!source || !target) return hidden();
  await assertWritebackSupports(session,workspaceId,[sourceType,targetType]);
  const relationId = relationIdOf(definition.name, source.object_id, target.object_id);
  const single = definition.cardinality === 'one';
  const others = await session.query(
    'SELECT 1 FROM ontologia.relations WHERE tenant_id = $1 AND workspace_id = $2 AND source_object_id = $3 AND relation_type = $4 AND NOT tombstone AND relation_id <> $5',
    [session.tenantId, workspaceId, source.object_id, definition.name, relationId],
  );
  if (single && others.rowCount) throw new Refusal(409, 'revision_conflict', [{ field: 'relation', reason: 'conflict' }]);
  const now = rt.now();
  const { rows } = await session.query<RelationRow>(
    `INSERT INTO ontologia.relations (tenant_id, workspace_id, relation_id, relation_type, source_object_id, target_object_id, source_type_id, target_type_id, on_delete, single, created_at, updated_at, last_seen_run)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11, NULL)
     ON CONFLICT (tenant_id, workspace_id, relation_id) DO UPDATE
       SET tombstone = false, on_delete = EXCLUDED.on_delete, single = EXCLUDED.single, revision = ontologia.relations.revision + (CASE WHEN ontologia.relations.tombstone THEN 1 ELSE 0 END), updated_at = EXCLUDED.updated_at
     RETURNING relation_id, relation_type, source_object_id, target_object_id, source_type_id, target_type_id, on_delete, single, tombstone, revision`,
    [session.tenantId, workspaceId, relationId, definition.name, source.object_id, target.object_id, sourceType, targetType, definition.onDelete, single, now],
  ).catch((error: unknown) => {
    // The partial index of cardinality "one" decides the race: same answer from the previous check, which does not tell what the other link is.
    if ((error as { code?: string }).code === '23505') throw new Refusal(409, 'revision_conflict', [{ field: 'relation', reason: 'conflict' }]);
    throw error;
  });
  const relation = toRelation(session, workspaceId, rows[0]!, source, target, sourceAccess.decision.policyVersion, await sourceRedactor(rt, session, identity, [source.source_dataset_id, target.source_dataset_id]));
  await record(session, { principal, operation: 'ontology.relation.link', resource: { kind: 'relation', id: relationId, version: revisionLabel(relation.revision) }, decision: 'allowed', policyVersion: sourceAccess.decision.policyVersion, ...trail(context), payload: { relationType: definition.name, source: source.object_id, target: target.object_id } });
  return relation;
}

/** Unplug the connection (remove the line: is `unlink`). Returns if there was something to unplug. Same linkObjects authorization. */
export async function unlinkObjects(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: LinkRequest, context: OntologyContext): Promise<{ removed: boolean } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (typeof request !== 'object' || request === null || typeof request.relation !== 'string' || typeof request.source !== 'string' || typeof request.target !== 'string') throw invalid('body');
  const sourceType = typeOfObjectId(request.source);
  const targetType = typeOfObjectId(request.target);
  if (sourceType === null || targetType === null) return hidden();
  for(const type of [...new Set([sourceType,targetType])].sort())await lockTypeShape(session,workspaceId,type);
  const sourceAccess = await typeAccess(rt, session, identity, sourceType, undefined, 'write', context);
  if (sourceAccess instanceof Denied) return sourceAccess;
  const definition = relationsOf(sourceAccess.row).find(entry => entry.name === request.relation);
  if (!definition || definition.projected || definition.targetType.id !== targetType) throw invalid('relation');
  // Offing requires reading the target, like connecting: without this "removed: true or false" would say if there is connection to an object that the subject cannot see.
  const targetAccess = await typeAccess(rt, session, identity, targetType, undefined, 'read', context);
  if (targetAccess instanceof Denied) return targetAccess;
  const source = await visibleObject(session, workspaceId, sourceAccess, request.source, { includeTombstone: false, lock: true });
  const target = await visibleObject(session, workspaceId, targetAccess, request.target, { includeTombstone: false });
  if (!source || !target) return hidden();
  await assertWritebackSupports(session,workspaceId,[sourceType,targetType]);
  const relationId = relationIdOf(definition.name, request.source, request.target);
  const removed = await session.query('DELETE FROM ontologia.relations WHERE tenant_id = $1 AND workspace_id = $2 AND relation_id = $3 AND source_object_id = $4', [session.tenantId, workspaceId, relationId, source.object_id]);
  await record(session, { principal, operation: 'ontology.relation.unlink', resource: { kind: 'relation', id: relationId, version: 'current' }, decision: 'allowed', policyVersion: sourceAccess.decision.policyVersion, ...trail(context), payload: { relationType: definition.name, removed: (removed.rowCount ?? 0) > 0 } });
  return { removed: (removed.rowCount ?? 0) > 0 };
}

