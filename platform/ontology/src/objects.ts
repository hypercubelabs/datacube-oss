// Reading and writing of objects. All operation: audited policy decision (TIPO policy, with permitted properties and line filter), effect and
// track in the same transaction. Denied and nonexistent by id respond equal (404). The object of a type the subject reads never carries
// permission for another type: the read Order does not give Customer, and the relationship only appears when both ends and propriedade-chave are readable.
//
// Pages: signed offset (cursor "ontology-cursor") attached to tenant, workspace, subject (and delegate), policy version, filter, order,
// type in version and snapshot designed; changed the policy or snapshot, the cursor "wined" (start). Operating writing between two
// pages can repeat or skip line: the cursor does not freeze data, only query. There is no total: count and facet are own operations
// and use the same authorized set.
import { enqueueWriteback } from './writeback-queue.ts';
import { assertCurrentKey } from './key-change.ts';
import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { ObjectList, ObjectPage, ObjectQuery, ObjectRecord, ObjectRef, ParameterValues, ResourceRef, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { indexUpsert, signCursor, verifyCursor } from '@datacube/search';
import type { CursorBinding } from '@datacube/search';
import { derive, nullValue } from './derive.ts';
import { objectIndexEntry } from './search.ts';
import { freshnessOf } from './freshness.ts';
import type { Freshness } from './freshness.ts';
import { parseTypeVersion, revisionLabel, typeIdPattern, typeOfObjectId } from './ids.ts';
import { objectRefOf } from './model.ts';
import type { Redactor } from './model.ts';
import type { ObjectRow } from './model.ts';
import { objectWrite, revisionWrite } from './protocols.ts';
import { editOff, requiredMissing, userEditableSources } from './user-edits.ts';
import { actionsAllowed, capabilityOff, editsAllowed } from './type-metadata.ts';
import { Binder, filterDigestOf, orderSql, orderingOf, policySql, predicatesOf, requestSql, scopeSql, selectOf, sourceRedactor, typeAccess, maxFilters } from './query.ts';
import type { OntologyContext, Runtime } from './runtime.ts';
import { acceptsValue, isFilterable } from './typed.ts';
import {validatePropertyValue,visiblePropertyValue} from './property-values.ts';
import {lockTypeShape} from './shape-lock.ts';
import { listOptions } from './pagination.ts';
import type { ObjectListOptions } from './pagination.ts';

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

const auditTrail = (context: OntologyContext) => (context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId });

export const defaultFacetLimit = 50;
export const maxFacetLimit = 100;

type RecordState = ObjectRecord['state'];

function stateOf(lifecycle: ObjectRow['lifecycle'], freshness: Freshness): RecordState {
  if (lifecycle === 'tombstone') return 'tombstone';
  if (lifecycle === 'inconsistent') return 'inconsistent';
  return freshness.state;
}

/** You receive the reference of a request type: from the scope of the session, type `object-type`, version `vN` (or, without version, the current). */
function typeFrom(session: TenantSession, workspaceId: string, ref: ResourceRef, allowCurrent = false): { typeId: string; versionNo: number | undefined } {
  if (ref.tenantId !== session.tenantId || ref.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
  if (ref.kind !== 'object-type' || !typeIdPattern.test(ref.id)) throw invalid('type');
  if (allowCurrent && ref.version === 'current') return { typeId: ref.id, versionNo: undefined };
  const versionNo = parseTypeVersion(ref.version);
  if (versionNo === null) throw invalid('type');
  return { typeId: ref.id, versionNo };
}

const objectSelect = 'o.object_id, o.type_id, o.revision, o.source_dataset_id, o.source_version_no, o.source_snapshot_id, o.source_snapshot_digest, o.lifecycle';
type PageRow = Pick<ObjectRow, 'object_id' | 'type_id' | 'revision' | 'source_dataset_id' | 'source_version_no' | 'source_snapshot_id' | 'source_snapshot_digest' | 'lifecycle'> & { shown: Record<string, TypedValue> };

/** The properties requested designed in SQL: which has not been requested (or is not allowed) never exits the database. */
const shownSql = (binder: Binder, names: string[]): string => `(SELECT coalesce(jsonb_object_agg(k, o.properties -> k), '{}'::jsonb) FROM unnest(${binder.bind(names)}::text[]) AS k WHERE o.properties ? k)`;

function recordOf(session: TenantSession, workspaceId: string, row: PageRow, names: string[], freshness: Freshness, policyVersion: string, redact: Redactor): ObjectRecord {
  const tombstone = row.lifecycle === 'tombstone';
  const properties: ParameterValues = {};
  if (!tombstone) for (const name of names) properties[name] = row.shown[name] ?? nullValue;
  return { object: objectRefOf(session, workspaceId, row, redact), properties, state: stateOf(row.lifecycle, freshness), policyVersion };
}

// --- GET /v1/objects/{id} ---

export async function getObject(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, objectId: string, context: OntologyContext): Promise<ObjectRecord | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const typeId = typeOfObjectId(objectId);
  if (typeId === null) return hidden();
  const access = await typeAccess(rt, session, identity, typeId, undefined, 'read', context);
  if (access instanceof Denied) return access;
  const names = access.visible.map(property => property.name);
  const binder = new Binder(session, workspaceId, typeId);
  const shown = shownSql(binder, names);
  const id = binder.bind(objectId);
  const where = `${scopeSql({ includeTombstone: true, byId: true })} AND o.object_id = ${id} AND ${policySql(binder, access.rowFilter)}`;
  const { rows } = await session.query<PageRow>(`SELECT ${objectSelect}, ${shown} AS shown FROM ontologia.objects o WHERE ${where}`, binder.values);
  const row = rows[0];
  if (!row) return hidden();
  for(const [name,value] of Object.entries(row.shown))row.shown[name]=await visiblePropertyValue(rt,session,identity,value,context);
  const freshness = await freshnessOf(rt.catalog, session, workspaceId, access.head);
  const redact = await sourceRedactor(rt, session, identity, [row.source_dataset_id]);
  const result = assertValid<ObjectRecord>('ObjectRecord', recordOf(session, workspaceId, row, names, freshness, access.decision.policyVersion, redact));
  await record(session, { principal, operation: 'ontology.object.read', resource: { kind: 'object', id: objectId, version: revisionLabel(row.revision) }, decision: 'allowed', policyVersion: access.decision.policyVersion, ...auditTrail(context), payload: { type: typeId, state: result.state, properties: names.length } });
  return result;
}

// --- POST /v1/objects:query ---

export async function queryObjects(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, context: OntologyContext): Promise<ObjectPage | Denied> {
  if (!isValid('ObjectQuery', request)) throw invalid('body');
  return readObjects(rt, session, identity, request as ObjectQuery, context);
}

const accented = 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ', plain = 'aaaaaaceeeeiiiinooooouuuuyy';
/** Search text without box and no accent, as the screen compares. The accent costs about eight times more; text without letter that takes accent (a code) does not pay. */
const foldSql = (expression: string, wanted: string): string => {
  const lowered = `lower(${expression})`;
  return /[aceinouy]/i.test(wanted.normalize('NFD')) ? `translate(${lowered}, '${accented}', '${plain}')` : lowered;
};

/** Common Authorized Path: POST validates ObjectQuery; GET determines selection and order on the server. */
async function readObjects(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: ObjectQuery, context: OntologyContext, list?: { text: string }): Promise<ObjectPage | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const { typeId, versionNo } = typeFrom(session, workspaceId, query.type, true);
  const access = await typeAccess(rt, session, identity, typeId, versionNo, 'read', context);
  if (access instanceof Denied) return access;
  const predicates = predicatesOf(access, query.filters);
  const ordering = list ? [] : orderingOf(access, query.orderBy);
  const select = list ? access.visible.map(property => property.name) : selectOf(access, query.select);
  const orderText = list ? 'objectId:asc' : ordering.map(entry => `${entry.property}:${entry.direction}`).join(',');
  const filterDigest = list ? digest({ query: filterDigestOf(access, predicates, select), q: list.text }) : filterDigestOf(access, predicates, select);
  const freshness = await freshnessOf(rt.catalog, session, workspaceId, access.head);
  const now = rt.now();
  const binding: CursorBinding = {
    u: list ? 'object-list' : 'object-query',
    t: session.tenantId,
    w: workspaceId,
    s: principal.subjectId,
    d: identity.delegate?.subjectId ?? null,
    p: access.decision.policyVersion,
    f: filterDigest,
    o: orderText,
    k: `${access.row.type_id}@v${access.row.version_no}`,
    m: freshness.vectorDigest,
  };
  let offset = 0;
  if (query.cursor !== null) offset = verifyCursor(rt.cursorKey, 'ontology-cursor', query.cursor, binding, now.getTime(), { staleKeys: ['p', 'm'] });

  // A single instruction: living objects -> policy line filter -> order filter -> order -> projection of the properties requested.
  const binder = new Binder(session, workspaceId, access.row.type_id);
  const shown = shownSql(binder, select);
  // Search only for values of visible properties; never examines whole JSON or hidden property.
  // DAT-248 (ONT-08): The list text search only looks at the text properties with "Searchable" on.
  const searchable = new Set(access.row.definition.properties.filter(spec => spec.searchable !== false).map(spec => spec.column.name));
  const text = list?.text ? `EXISTS (SELECT 1 FROM unnest(${binder.bind(select.filter(name=>access.properties.get(name)?.column.type==='string'&&searchable.has(name)))}::text[]) k WHERE position(${foldSql(`${binder.bind(list.text)}::text`, list.text)} in ${foldSql("o.properties -> k ->> 'value'", list.text)}) > 0)` : 'TRUE';
  const where = `${scopeSql()} AND ${policySql(binder, access.rowFilter)} AND ${requestSql(binder, predicates)} AND ${text}`;
  const order = orderSql(binder, ordering);
  const { rows } = await session.query<PageRow>(
    `SELECT ${objectSelect}, ${shown} AS shown FROM ontologia.objects o WHERE ${where} ORDER BY ${order} LIMIT ${binder.bind(query.limit + 1)} OFFSET ${binder.bind(offset)}`,
    binder.values,
  );
  const page = rows.slice(0, query.limit);
  for(const row of page)for(const [name,value]of Object.entries(row.shown))row.shown[name]=await visiblePropertyValue(rt,session,identity,value,context);
  const redact = await sourceRedactor(rt, session, identity, page.map(row => row.source_dataset_id));
  const expiresAt = new Date(now.getTime() + rt.cursorTtlSeconds * 1000);
  const nextCursor = rows.length > query.limit ? signCursor(rt.cursorKey, 'ontology-cursor', binding, offset + query.limit, expiresAt.getTime()) : null;
  const result = assertValid<ObjectPage>('ObjectPage', {
    items: page.map(row => recordOf(session, workspaceId, row, select, freshness, access.decision.policyVersion, redact)),
    page: { nextCursor, filterDigest, order: orderText, expiresAt: expiresAt.toISOString(), limit: query.limit, partial: false },
    policyVersion: access.decision.policyVersion,
  });
  // Track: only the filter digest and how many objects have left (never values).
  await record(session, { principal, operation: 'ontology.object.query', resource: { kind: 'object-type', id: typeId, version: `v${access.row.version_no}` }, decision: 'allowed', policyVersion: access.decision.policyVersion, ...auditTrail(context), payload: { filterDigest, order: orderText, returned: page.length, offset, limit: query.limit, properties: select.length } });
  return result;
}

/** GET /v1/objects: Compact contract; maintains the authorization, writing and freshness of the existing query. */
export async function listObjects(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, options: ObjectListOptions, context: OntologyContext): Promise<ObjectList | Denied> {
  const { limit, cursor } = listOptions(options);
  if (typeof options.type !== 'string' || !typeIdPattern.test(options.type)) throw invalid('type');
  if (options.q !== undefined && (typeof options.q !== 'string' || options.q.length > 256)) throw invalid('q');
  const result = await readObjects(rt, session, identity, {
    type: { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, kind: 'object-type', id: options.type, version: 'current' },
    filters: [], select: [], orderBy: [], limit, cursor,
  }, context, { text: options.q ?? '' });
  if (result instanceof Denied) return hidden();
  return assertValid<ObjectList>('ObjectList', { items: result.items, nextCursor: result.page.nextCursor });
}

// --- count and facet: the same authorized set of consultations ---

export interface AggregateRequest {
  type: ResourceRef;
  filters?: ObjectQuery['filters'];
}

export interface FacetRequest extends AggregateRequest {
  property: string;
  limit?: number;
}

function filtersOf(value: unknown): ObjectQuery['filters'] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxFilters) throw invalid('filters');
  for (const filter of value as unknown[]) {
    const entry = filter as Partial<ObjectQuery['filters'][number]> | null;
    if (typeof entry !== 'object' || entry === null || typeof entry.property !== 'string' || !['eq', 'lt', 'gt', 'contains'].includes(entry.operator as string) || !isValid('TypedValue', entry.value)) throw invalid('filters');
    if (Object.keys(entry).length !== 3) throw invalid('filters');
  }
  return value as ObjectQuery['filters'];
}

/**
 * * The whole type, without filter: the same set of scopeSql, counted only by the objects_live_sources index, per source table. The list of types counts
 * all, and check the exclusions log line by line took seconds with 1 million objects (DAT-359).
 */
const wholeTypeCount = `WITH gone AS (SELECT resource_kind, resource_id FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND workspace_id = $2 AND resource_kind IN ('object', 'dataset', 'object-type')),
  live AS (SELECT o.source_dataset_id, count(*) AS n FROM ontologia.objects o WHERE o.tenant_id = $1 AND o.workspace_id = $2 AND o.type_id = $3 AND o.lifecycle <> 'tombstone' GROUP BY o.source_dataset_id),
  removed AS (SELECT count(*) AS n FROM gone g JOIN ontologia.objects o ON o.tenant_id = $1 AND o.workspace_id = $2 AND o.object_id = g.resource_id
    WHERE g.resource_kind = 'object' AND o.type_id = $3 AND o.lifecycle <> 'tombstone' AND NOT EXISTS (SELECT 1 FROM gone d WHERE d.resource_kind = 'dataset' AND d.resource_id = o.source_dataset_id))
  SELECT CASE WHEN EXISTS (SELECT 1 FROM gone WHERE resource_kind = 'object-type' AND resource_id = $3) THEN 0
    ELSE coalesce((SELECT sum(live.n) FROM live WHERE NOT EXISTS (SELECT 1 FROM gone d WHERE d.resource_kind = 'dataset' AND d.resource_id = live.source_dataset_id)), 0) - (SELECT n FROM removed) END::int AS n`;

/** How many objects can the subject see in this type, with the filters, never tell what the policy hides. */
export async function countObjects(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: AggregateRequest, context: OntologyContext): Promise<{ count: number } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (typeof request !== 'object' || request === null || !isValid('ResourceRef', request.type)) throw invalid('type');
  const { typeId, versionNo } = typeFrom(session, workspaceId, request.type, true);
  const filters = filtersOf(request.filters);
  const access = await typeAccess(rt, session, identity, typeId, versionNo, 'read', context);
  if (access instanceof Denied) return access;
  const predicates = predicatesOf(access, filters);
  const binder = new Binder(session, workspaceId, typeId);
  const where = `${scopeSql()} AND ${policySql(binder, access.rowFilter)} AND ${requestSql(binder, predicates)}`;
  const { rows } = await session.query<{ n: number }>(!access.rowFilter && predicates.length === 0 ? wholeTypeCount : `SELECT count(*)::int AS n FROM ontologia.objects o WHERE ${where}`, binder.values);
  const count = rows[0]!.n;
  await record(session, { principal, operation: 'ontology.object.count', resource: { kind: 'object-type', id: typeId, version: `v${access.row.version_no}` }, decision: 'allowed', policyVersion: access.decision.policyVersion, ...auditTrail(context), payload: { filterDigest: filterDigestOf(access, predicates, []), count } });
  return { count };
}

/** Facet: the values of a visible property and the amount of objects allowed in each (largest first). */
export async function facetObjects(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: FacetRequest, context: OntologyContext): Promise<{ values: Array<{ value: TypedValue; count: number }>; partial: boolean } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (typeof request !== 'object' || request === null || !isValid('ResourceRef', request.type) || typeof request.property !== 'string') throw invalid('type');
  const limit = request.limit ?? defaultFacetLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxFacetLimit) throw invalid('limit');
  const { typeId, versionNo } = typeFrom(session, workspaceId, request.type, true);
  const filters = filtersOf(request.filters);
  const access = await typeAccess(rt, session, identity, typeId, versionNo, 'read', context);
  if (access instanceof Denied) return access;
  // The facet property goes through the same rule of selection, filter and order: prohibited and nonexistent respond equal.
  const property = access.visible.find(candidate => candidate.name === request.property);
  if (!property || !isFilterable(property.column.type)) throw invalid('property');
  const predicates = predicatesOf(access, filters);
  const binder = new Binder(session, workspaceId, typeId);
  const key = binder.bind(property.name);
  const where = `${scopeSql()} AND ${policySql(binder, access.rowFilter)} AND ${requestSql(binder, predicates)}`;
  const { rows } = await session.query<{ value: TypedValue | null; n: number }>(
    `SELECT o.properties -> ${key}::text AS value, count(*)::int AS n FROM ontologia.objects o WHERE ${where}
      GROUP BY o.properties -> ${key}::text ORDER BY n DESC, (o.properties -> ${key}::text ->> 'value') COLLATE "C" ASC NULLS LAST LIMIT ${binder.bind(limit + 1)}`,
    binder.values,
  );
  const values = rows.slice(0, limit).map(row => ({ value: row.value ?? nullValue, count: row.n }));
  await record(session, { principal, operation: 'ontology.object.facet', resource: { kind: 'object-type', id: typeId, version: `v${access.row.version_no}` }, decision: 'allowed', policyVersion: access.decision.policyVersion, ...auditTrail(context), payload: { property: property.name, filterDigest: filterDigestOf(access, predicates, [property.name]), groups: values.length } });
  return { values, partial: rows.length > limit };
}

// --- Operational writing (used by actions; there is no public route that writes object) ---

export interface WriteReceipt {
  object: ObjectRef;
  /** Properties that have actually changed (value equal to the current does not count or go up the revision). */
  changed: string[];
  /** `ontology.object_updated` Event recorded in the outbox in the same transaction (null if nothing has changed). */
  eventId: string | null;
}

/** `userEdits`: Writing comes from a rule-based Action and can edit ORIGEM property (user edit, ObjectWrite writeback mode). */
export interface WriteOptions { userEdits?: boolean }

/**
 * * Writes OPERACIONAIS properties of an object, with compare-and-swap by revision (If-Match). The policy is `write`'s in type: only
 * the properties allowed and only the objects that the line filter lets pass. Derived never accepts writing (it is reputable right here,
 * after the change). From source only changes as user edition of an Action (`userEdits`): the value stays in the object, the name enters
 * `edited_properties` and the projection keeps it above the table (patantir default rule). Invalid value is 400; old revision is 409.
 */
export async function writeOperational(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, objectId: string, changes: Record<string, unknown>, expectedRevision: number, context: OntologyContext, options: WriteOptions = {}): Promise<WriteReceipt | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw invalid('if-match');
  const typeId = typeOfObjectId(objectId);
  if (typeId === null) return hidden();
  await lockTypeShape(session,workspaceId,typeId);
  const access = await typeAccess(rt, session, identity, typeId, undefined, 'write', context);
  if (access instanceof Denied) return access;
  // All writing here comes from an Action: with "User edits" (or "Actions") turned off in the Capabilities tab of the type, nothing changes.
  if (!editsAllowed(access.row.definition)) throw capabilityOff(access.row.definition.displayName ?? typeId, actionsAllowed(access.row.definition) ? 'edits' : 'actions', 'properties');
  if (typeof changes !== 'object' || changes === null || Array.isArray(changes)) throw invalid('properties');
  const names = Object.keys(changes);
  if (names.length < 1 || names.length > 50) throw invalid('properties');
  // DAT-248 (ONT-07, ONT-09): All writing here comes from an Action; the key to the property and the obligation also apply to the single step action.
  for (const name of names) { const off = access.visible.some(p => p.name === name) ? editOff(access.row.definition, name, 'properties') : null; if (off) throw off; }
  const empty = requiredMissing(access.row.definition, changes as Record<string, TypedValue>, names); if (empty) throw empty;
  const editable = options.userEdits ? userEditableSources(access.row.definition) : new Set<string>();
  for (const name of names) {
    const property = access.visible.find(candidate => candidate.name === name);
    // Nonexistent property outside the `write` of politics, or value that is not of the type: the same 400.
    if (!property || !acceptsValue(property.column, changes[name])) throw invalid(name);
    await validatePropertyValue(rt,session,identity,access.row.definition.properties.find(spec=>spec.column.name===name)!,changes[name] as TypedValue,context);
    const mode = property.owner === 'source' && editable.has(name) ? 'writeback' : 'local';
    if (!objectWrite({ owner: property.owner, mode }).accepted) throw new Refusal(400, 'invalid_schema', [{ field: name, reason: 'denied' }]);
  }
  // Serializes overlay writers before locking objects in the same order as the worker.
  await session.query('SELECT 1 FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 FOR UPDATE',[session.tenantId,workspaceId,typeId]);
  const binder = new Binder(session, workspaceId, typeId);
  const id = binder.bind(objectId);
  const { rows } = await session.query<ObjectRow & { edited_properties: string[] }>(
    `SELECT o.object_id, o.type_id, o.type_version_no, o.key_text, o.revision, o.properties, o.source_digest, o.source_dataset_id, o.source_version_no, o.source_snapshot_id, o.source_snapshot_digest, o.lifecycle, o.last_seen_run, o.edited_properties
       FROM ontologia.objects o WHERE ${scopeSql({ byId: true })} AND o.object_id = ${id} AND ${policySql(binder, access.rowFilter)} FOR UPDATE OF o`,
    binder.values,
  );
  const current = rows[0];
  if (!current) return hidden();
  await assertCurrentKey(session, workspaceId, current, access.head);
  if (!revisionWrite({ ifMatch: revisionLabel(expectedRevision), currentRevision: revisionLabel(current.revision) }).accepted) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  const merged: Record<string, TypedValue> = { ...current.properties };
  for (const name of names) merged[name] = changes[name] as TypedValue;
  for (const property of access.properties.values()) if (property.owner === 'derived' && property.derivation) merged[property.name] = derive(property.derivation, merged);
  const changed = [...access.properties.keys()].filter(name => digest(merged[name] ?? nullValue) !== digest(current.properties[name] ?? nullValue));
  const redact = await sourceRedactor(rt, session, identity, [current.source_dataset_id]);
  // The receipt and the event only tell the properties that writing policy lets the subject know: derivative reputable outside of it is not named (the internal trail, which is just digest, guard all).
  const named = changed.filter(name => access.visible.some(property => property.name === name));
  if (changed.length === 0) return { object: objectRefOf(session, workspaceId, current, redact), changed: [], eventId: null };
  const now = rt.now();
  const revision = current.revision + 1;
  // Only what changed becomes user editing: edit form sends all properties, and fixing the equals would prevent the table from updating them later.
  const editedSources = names.filter(name => editable.has(name) && changed.includes(name));
  const edited = [...new Set([...current.edited_properties, ...editedSources])].sort();
  await session.query('UPDATE ontologia.objects SET properties = $4, revision = $5, updated_at = $6, edited_properties = $7::text[] WHERE tenant_id = $1 AND workspace_id = $2 AND object_id = $3', [session.tenantId, workspaceId, objectId, JSON.stringify(merged), revision, now, edited]);
  await enqueueWriteback(session,workspaceId,access.row.definition,objectId,revision,merged,now,context.requestId,'upsert',edited);
  const next = { ...current, revision };
  await indexUpsert(session, objectIndexEntry({ workspaceId, typeId, definition: access.head.definition, objectId, key: current.key_text, revision, properties: merged }));
  const ref = objectRefOf(session, workspaceId, next, redact);
  const event = await session.query<{ event_id: string }>(
    `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
     VALUES ($1, $2, $3, $4, 'ontology.object_updated', $5, $6, $7::jsonb) RETURNING event_id`,
    [session.tenantId, workspaceId, objectId, revision, context.requestId, context.traceId ?? context.requestId, JSON.stringify({ resource: ref.resource, change: 'state_changed', revision, properties: named })],
  );
  await record(session, { principal, operation: 'ontology.object.write', resource: { kind: 'object', id: objectId, version: revisionLabel(revision) }, decision: 'allowed', policyVersion: access.decision.policyVersion, ...auditTrail(context), payload: { properties: changed, from: current.revision, to: revision, ...(editedSources.length ? { userEdits: editedSources } : {}) } });
  return { object: ref, changed: named, eventId: event.rows[0]!.event_id };
}

