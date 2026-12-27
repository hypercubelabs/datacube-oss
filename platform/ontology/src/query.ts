// Access to a type and SQL of the object query. The policy is valid in the consultation, before filter, order, count, facet and pagination:
//  - COLUNAS: Only the allowed property participates in selection, filter, order and facet; prohibited and nonexistent responds equal (400).
//  - LINHAS: the policy line filter (RowFilter registered in the catalogue) is applied before the order filter, in the same instruction;
//    prohibited object does not enter in filter, order, count, facet, page or the decision of "there are more pages".
//  - ESTADO: object in tombstone, or whose type, object or dataset of origin entered the exclusion ledger, comes out first.
import { loadRowFilter } from '@datacube/catalog';
import { Denied, hidden } from '@datacube/catalog';
import { decide } from '@datacube/policy';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { ObjectQuery, PolicyDecision, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadType, propertiesOf, redactSnapshot } from './model.ts';
import type { PropertyInfo, Redactor, TypeRow } from './model.ts';
import { authorize, policyRef } from './runtime.ts';
import type { OntologyContext, Runtime } from './runtime.ts';
import { acceptsValue, comparable, isFilterable, postgresType } from './typed.ts';
import type { FilterableType } from './typed.ts';

export const maxFilters = 8;
export const maxSelect = 200;

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

export interface PreparedRowFilter {
  property: string;
  type: FilterableType;
  negate: boolean;
  values: string[];
}

export interface TypeAccess {
  /** The version of the type against which the query runs (the request, or the current). */
  row: TypeRow;
  /** The current version of the type (the same as `row` when none was requested): it is with which freshness is measured. */
  head: TypeRow;
  properties: Map<string, PropertyInfo>;
  decision: PolicyDecision;
  /** Properties of the version that the policy lets the subject see, in the order of definition. */
  visible: PropertyInfo[];
  rowFilter: PreparedRowFilter | null;
}

/**
 * * Solves the subject's access to a type for the operation (`read` or `write`): the version, the audited decision, the properties allowed
 * and the line filter. Denied and nonexistent respond equal (404); permission without any property is 403; line filter without registered
 * definition, or that does not marry with a property of type, is 403 (closed failure). In LEITURA the rule must release the identifier property: the object id
 * is its key, so those who do not see it do not receive any object (403), neither by id, nor by relation, nor by definition of type.
 */
export async function typeAccess(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, typeId: string, versionNo: number | undefined, operation: 'read' | 'write', context: OntologyContext): Promise<TypeAccess | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = await loadType(session, workspaceId, typeId, versionNo);
  if (!row) return hidden();
  const head = versionNo === undefined ? row : (await loadType(session, workspaceId, typeId)) ?? row;
  const authorized = await authorize(rt, session, identity, policyRef(session, workspaceId, 'object-type', typeId), operation, context);
  if (authorized instanceof Denied) return authorized;
  const decision = operation === 'read' ? await withoutSensitive(rt, session, identity, head, authorized) : authorized;
  const properties = new Map(propertiesOf(row).map(property => [property.name, property]));
  const allowed = new Set(decision.allowedColumns);
  const visible = [...properties.values()].filter(property => allowed.has(property.name));
  if (visible.length === 0) return new Denied(403, 'forbidden');
  if (operation === 'read' && !allowed.has(row.definition.identifierProperty)) return new Denied(403, 'forbidden');
  let rowFilter: PreparedRowFilter | null = null;
  if (decision.rowFilterDigest !== null) {
    const definition = await loadRowFilter(session, workspaceId, decision.rowFilterDigest);
    const property = definition ? properties.get(definition.column) : undefined;
    if (!definition || !property || !isFilterable(property.column.type) || definition.values.some(value => value.type !== property.column.type)) return new Denied(403, 'forbidden');
    rowFilter = { property: property.name, type: property.column.type, negate: definition.operator === 'not_in', values: definition.values.map(value => comparable(value as TypedValue)) };
  }
  return { row, head, properties, decision, visible, rowFilter };
}

/**
 * * DAT-248 (ONT-10): property marked "Sensitive" in the current version of the type is only read by those who write in the type (Editor or Owner in the Security tab). For the
 * others, it leaves the decision as a column not allowed: it does not appear in the object, in the definition, in filter, order, facet, series or relationship that depends on
 * it. The writing conference is not audited (it is output filter; reading itself has already been decided and audited).
 */
export async function withoutSensitive(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, head: Pick<TypeRow, 'type_id' | 'definition'>, decision: PolicyDecision): Promise<PolicyDecision> {
  const sensitive = new Set(head.definition.properties.filter(spec => spec.sensitive === true).map(spec => spec.column.name));
  if (sensitive.size === 0 || !decision.allowedColumns.some(name => sensitive.has(name))) return decision;
  const write = await decide(session, identity, { resource: policyRef(session, identity.principal.workspaceId, 'object-type', head.type_id), operation: 'write', purpose: identity.principal.purpose }, { ...rt.policy, now: rt.now });
  return write.allow ? decision : { ...decision, allowedColumns: decision.allowedColumns.filter(name => !sensitive.has(name)) };
}

/**
 * * Can the subject LER type (reading rule that releases the identifier property)? Nonexistent type and prohibited type give the same "no". With `context` the decision is
 * audited; without it (filtering the definition of another type), no.
 */
export async function canReadType(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, typeId: string, context?: OntologyContext): Promise<boolean> {
  const workspaceId = identity.principal.workspaceId;
  const row = await loadType(session, workspaceId, typeId);
  if (!row) return false;
  const resource = policyRef(session, workspaceId, 'object-type', typeId);
  if (context) {
    const decision = await authorize(rt, session, identity, resource, 'read', context);
    return !(decision instanceof Denied) && decision.allowedColumns.includes(row.definition.identifierProperty);
  }
  const decision = await decide(session, identity, { resource, operation: 'read', purpose: identity.principal.purpose }, { ...rt.policy, now: rt.now });
  return decision.allow && decision.allowedColumns.includes(row.definition.identifierProperty);
}

/**
 * * For readings that return ObjectRef or the font of the type: Who DOES NOT read the source dataset (dataset read rule, with some column) receives
 * the opaque dataset and snapshot. A separate dataset decision in the request (without audit: it is output filter, not access).
 */
export async function sourceRedactor(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, datasetIds: Iterable<string>): Promise<Redactor> {
  const workspaceId = identity.principal.workspaceId;
  const hiddenFrom = new Set<string>();
  for (const id of new Set(datasetIds)) {
    const decision = await decide(session, identity, { resource: policyRef(session, workspaceId, 'dataset', id), operation: 'read', purpose: identity.principal.purpose }, { ...rt.policy, now: rt.now });
    if (!decision.allow || decision.allowedColumns.length === 0) hiddenFrom.add(id);
  }
  return (datasetId, snapshot) => (hiddenFrom.has(datasetId) ? redactSnapshot(rt.cursorKey, snapshot) : snapshot);
}

/** SQL positional parameters: $1 tenant, $2 workspace and $3 type are already in place. */
export class Binder {
  readonly values: unknown[];
  constructor(session: TenantSession, workspaceId: string, typeId: string) {
    this.values = [session.tenantId, workspaceId, typeId];
  }
  bind(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

/** Property value as SQL compares: Collation C text, or column type. The property name goes as parameter. */
export function valueSql(binder: Binder, property: string, type: FilterableType): string {
  const path = `(o.properties -> ${binder.bind(property)}::text ->> 'value')`;
  return type === 'string' ? `(${path} COLLATE "C")` : `(${path}::${postgresType[type]})`;
}

/**
 * * Live Scope of type: tenant, workspace, type, outside the tombstone and outside the exclusion ledger (the object itself, type and dataset of
 * origin). `includeTombstone` serves only to read an object by id (the old ObjectRef needs to know that it has been removed).
 */
/**
 * * `byId`: the query already fixes object_id. The type turns to conference only (`|| ''` takes the column from the indexes): with the statistics delayed, soon after
 * a large load, the database chose the index by type and read all the objects of the type to find one (DAT-364).
 */
export function scopeSql(options: { includeTombstone?: boolean; byId?: boolean } = {}): string {
  return `o.tenant_id = $1 AND o.workspace_id = $2 AND ${options.byId ? "o.type_id || '' = $3" : 'o.type_id = $3'} ${options.includeTombstone ? '' : "AND o.lifecycle <> 'tombstone'"}
    AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = o.tenant_id AND l.workspace_id = o.workspace_id
      AND ((l.resource_kind = 'object' AND l.resource_id = o.object_id) OR (l.resource_kind = 'dataset' AND l.resource_id = o.source_dataset_id) OR (l.resource_kind = 'object-type' AND l.resource_id = o.type_id)))`;
}

/** The policy line filter as a clause (unvalued object on the filter property never passes, nor does `not_in`). */
export function policySql(binder: Binder, rowFilter: PreparedRowFilter | null): string {
  if (!rowFilter) return 'TRUE';
  const value = valueSql(binder, rowFilter.property, rowFilter.type);
  const list = `${binder.bind(rowFilter.values)}::${postgresType[rowFilter.type]}[]`;
  return rowFilter.negate ? `(${value} IS NOT NULL AND NOT (${value} = ANY(${list})))` : `${value} = ANY(${list})`;
}

type Operator = ObjectQuery['filters'][number]['operator'];
const operators: Record<Exclude<Operator, 'contains'>, string> = { eq: '=', lt: '<', gt: '>' };

export interface Predicate {
  property: string;
  type: FilterableType;
  operator: Operator;
  value: string;
}

/** Request filters: only visible and filterable property, property type value, `contains` text only, `lt` and `gt` out of boolean. */
export function predicatesOf(access: TypeAccess, filters: ObjectQuery['filters']): Predicate[] {
  if (filters.length > maxFilters) throw invalid('filters');
  return filters.map(filter => {
    const property = access.visible.find(candidate => candidate.name === filter.property);
    if (!property || !isFilterable(property.column.type)) throw invalid('filters');
    const type = property.column.type;
    if (!acceptsValue({ type, nullable: false }, filter.value)) throw invalid('filters');
    if (filter.operator === 'contains' && type !== 'string') throw invalid('filters');
    if ((filter.operator === 'lt' || filter.operator === 'gt') && type === 'boolean') throw invalid('filters');
    return { property: property.name, type, operator: filter.operator, value: comparable(filter.value) };
  });
}

export function requestSql(binder: Binder, predicates: Predicate[]): string {
  if (predicates.length === 0) return 'TRUE';
  return predicates.map(predicate => {
    const value = valueSql(binder, predicate.property, predicate.type);
    if (predicate.operator === 'contains') return `position(${binder.bind(predicate.value)}::text in ${value}) > 0`;
    return `${value} ${operators[predicate.operator]} ${binder.bind(predicate.value)}::${postgresType[predicate.type]}`;
  }).join(' AND ');
}

export interface Ordering {
  property: string;
  type: FilterableType;
  direction: 'asc' | 'desc';
}

export function orderingOf(access: TypeAccess, orderBy: ObjectQuery['orderBy']): Ordering[] {
  const seen = new Set<string>();
  return orderBy.map(entry => {
    const property = access.visible.find(candidate => candidate.name === entry.property);
    if (!property || !isFilterable(property.column.type) || seen.has(property.name)) throw invalid('orderBy');
    seen.add(property.name);
    return { property: property.name, type: property.column.type, direction: entry.direction };
  });
}

export function orderSql(binder: Binder, ordering: Ordering[]): string {
  const parts = ordering.map(entry => `${valueSql(binder, entry.property, entry.type)} ${entry.direction === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`);
  return [...parts, 'o.object_id ASC'].join(', ');
}

export function selectOf(access: TypeAccess, select: string[]): string[] {
  if (select.length > maxSelect || new Set(select).size !== select.length) throw invalid('select');
  for (const name of select) if (!access.visible.some(property => property.name === name)) throw invalid('select');
  return select;
}

/** Digest of what the cursor needs to remember from the request: the type in the version, filters (in canonical order) and properties requested. */
export function filterDigestOf(access: TypeAccess, predicates: Predicate[], select: string[]): string {
  const filters = predicates.map(({ property, operator, value }) => ({ property, operator, value })).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  return digest({ type: `${access.row.type_id}@v${access.row.version_no}`, filters, select });
}
