// Lines of the ontology tables, the catalogue of properties of a type version and mappings for the DTOs of the contract v1.
import { createHmac } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import type { LogicalColumn, OntologyColumn, ObjectRef, ObjectTypeRequest, ResourceRef, SnapshotRef, TypedValue } from '@datacube/contracts-ts';
import type { Derivation } from './derive.ts';
import { datasetVersionLabel, revisionLabel, typeVersionLabel } from './ids.ts';

/** The entry accepts null to clear the title; the canonical definition only holds a choice or absence. */
export type TypeDefinition = Omit<ObjectTypeRequest, 'titleProperty'> & {titleProperty?: string};

export interface TypeRow {
  type_id: string;
  version_no: number;
  /** The validated ObjectTypeRequest that defined the version (the derivations only live here; the contract exposes the digest). */
  definition: TypeDefinition;
  definition_digest: string;
  source_dataset_id: string;
  source_snapshot: SnapshotRef;
  source_snapshots?: SnapshotRef[] | null;
  strategy: 'virtual' | 'materialized';
  policy_version: string;
  created_by: string;
  created_at: Date;
}

export const sourceRefs = (row: Pick<TypeRow,'definition'>): ResourceRef[] => row.definition.projection.sources ?? [row.definition.projection.dataset];

export const typeColumns = 'type_id, version_no, definition, definition_digest, source_dataset_id, source_snapshot, source_snapshots, strategy, policy_version, created_by, created_at';

export type Owner = 'source' | 'operational' | 'derived';

export interface PropertyInfo {
  name: string;
  column: OntologyColumn;
  owner: Owner;
  derivation: Derivation | null;
  valueType?: ResourceRef | null;
  sharedProperty?: ResourceRef | null;
  sourceEncoding?: 'json' | null;
}

export type RelationBacking = { kind: 'dataset'; dataset: ResourceRef; sourceColumn: string; targetColumn: string; properties: LogicalColumn[] };
export interface RelationInfo {
  name: string;
  targetType: ResourceRef;
  cardinality: 'one' | 'many';
  onDelete: 'restrict' | 'unlink' | 'tombstone';
  /** Property of the origin with the same name of the relation: the relationship is created by projection from its value (the target key). Without property, the relationship is linked by `linkObjects`. */
  projected: boolean;
  byKey: boolean;
  /** Effective name of FK (explicit or homonymous legada). */
  sourceProperty?: string;
  backing?: RelationBacking;
}

export const propertiesOf = (row: Pick<TypeRow, 'definition'>): PropertyInfo[] =>
  row.definition.properties.map(entry => ({ name: entry.column.name, column: entry.column, owner: entry.owner, derivation: entry.derivation === null ? null : { function: entry.derivation.function, arguments: [entry.derivation.arguments[0]!, entry.derivation.arguments[1]!] }, valueType:entry.valueType,sharedProperty:entry.sharedProperty,sourceEncoding:entry.sourceEncoding }));

export function relationsOf(row: Pick<TypeRow, 'definition'>): RelationInfo[] {
  const names = new Set(row.definition.properties.map(entry => entry.column.name));
  return row.definition.relations.map(entry => { const backing = (entry as typeof entry & {backing?: RelationBacking}).backing; const sourceProperty = !backing ? entry.sourceProperty ?? (names.has(entry.name) ? entry.name : undefined) : undefined; const byKey = sourceProperty !== undefined; return { name: entry.name, targetType: entry.targetType, cardinality: entry.cardinality, onDelete: entry.onDelete, projected: byKey || !!backing, byKey, ...(sourceProperty ? {sourceProperty} : {}), ...(backing ? {backing} : {}) }; });
}

export interface ObjectRow {
  object_id: string;
  type_id: string;
  type_version_no: number;
  key_text: string;
  revision: number;
  properties: Record<string, TypedValue>;
  source_digest: string;
  source_dataset_id: string;
  source_version_no: number;
  source_snapshot_id: string;
  source_snapshot_digest: string;
  lifecycle: 'live' | 'inconsistent' | 'tombstone';
  last_seen_run: string;
}

export const objectColumns = 'o.object_id, o.type_id, o.type_version_no, o.key_text, o.revision, o.properties, o.source_digest, o.source_dataset_id, o.source_version_no, o.source_snapshot_id, o.source_snapshot_digest, o.lifecycle, o.last_seen_run';

export const resourceRef = (session: TenantSession, workspaceId: string, kind: string, id: string, version: string): ResourceRef => ({ tenantId: session.tenantId, workspaceId, kind, id, version });

export const typeRef = (session: TenantSession, workspaceId: string, row: Pick<TypeRow, 'type_id' | 'version_no'>): ResourceRef => resourceRef(session, workspaceId, 'object-type', row.type_id, typeVersionLabel(row.version_no));

/** Switch, for those who do not read the source dataset, the snapshot for opaque values (see redactSnapshot). Receives the dataset id and the actual snapshot. */
export type Redactor = (datasetId: string, snapshot: SnapshotRef) => SnapshotRef;

/**
 * * The snapshot without which the dataset identifies: dataset id, snapshot id and digest saw opaque values (HMAC with the installation's secret, so they don't guess
 * from short ids as "s2"). The contract requires fields; What changes is that those who do not read the dataset do not learn what is or what snapshot it is. Opaque
 * values change when the snapshot changes and are stable for the same snapshot, so they still serve to compare two readings.
 */
export function redactSnapshot(key: Uint8Array, snapshot: SnapshotRef): SnapshotRef {
  // Purpose subkey, derived from root key like cursor: the root key does not sign directly, and an opaque value does not serve as signature of another purpose.
  const purposeKey = createHmac('sha256', key).update('datacube/redacted-source').digest();
  const opaque = (label: string, value: string): string => createHmac('sha256', purposeKey).update(`${label}\n${value}`).digest('hex');
  return {
    resource: { ...snapshot.resource, id: `ds-${opaque('dataset', snapshot.resource.id).slice(0, 24)}`, version: 'v0' },
    snapshotId: `sn-${opaque('snapshot', snapshot.snapshotId).slice(0, 24)}`,
    digest: `sha256:${opaque('digest', snapshot.digest)}`,
  };
}

/** The ObjectRef of the contract: the resource in the current revision, the type, id and snapshot of the dataset from which the source properties came (opaque for those who do not read the dataset). */
export function objectRefOf(session: TenantSession, workspaceId: string, row: Pick<ObjectRow, 'object_id' | 'type_id' | 'revision' | 'source_dataset_id' | 'source_version_no' | 'source_snapshot_id' | 'source_snapshot_digest'>, redact?: Redactor): ObjectRef {
  const sourceSnapshot: SnapshotRef = {
    resource: resourceRef(session, workspaceId, 'dataset', row.source_dataset_id, datasetVersionLabel(row.source_version_no)),
    snapshotId: row.source_snapshot_id,
    digest: row.source_snapshot_digest,
  };
  return {
    resource: resourceRef(session, workspaceId, 'object', row.object_id, revisionLabel(row.revision)),
    typeId: row.type_id,
    objectId: row.object_id,
    revision: row.revision,
    sourceSnapshot: redact ? redact(row.source_dataset_id, sourceSnapshot) : sourceSnapshot,
  };
}

/** The type line in the requested version (or current without `version`) outside the exclusion ledger. */
export async function loadType(session: TenantSession, workspaceId: string, typeId: string, versionNo?: number): Promise<TypeRow | null> {
  const { rows } = await session.query<TypeRow>(
    `SELECT ${typeColumns} FROM ontologia.object_type_versions v
      WHERE v.tenant_id = $1 AND v.workspace_id = $2 AND v.type_id = $3 ${versionNo === undefined ? '' : 'AND v.version_no = $4'}
        AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = v.tenant_id AND l.workspace_id = v.workspace_id AND l.resource_kind = 'object-type' AND l.resource_id = v.type_id)
      ORDER BY v.version_no DESC LIMIT 1`,
    versionNo === undefined ? [session.tenantId, workspaceId, typeId] : [session.tenantId, workspaceId, typeId, versionNo],
  );
  return rows[0] ?? null;
}

/** All versions of the type (from first to current), to check evolution against the entire history and not only against the previous one. */
export async function loadTypeHistory(session: TenantSession, workspaceId: string, typeId: string): Promise<TypeRow[]> {
  const { rows } = await session.query<TypeRow>(
    `SELECT ${typeColumns} FROM ontologia.object_type_versions v
      WHERE v.tenant_id = $1 AND v.workspace_id = $2 AND v.type_id = $3
      ORDER BY v.version_no`,
    [session.tenantId, workspaceId, typeId],
  );
  return rows;
}

/** Current versions of all types of workspace (one per type). */
export async function loadHeads(session: TenantSession, workspaceId: string): Promise<TypeRow[]> {
  const { rows } = await session.query<TypeRow>(
    `SELECT DISTINCT ON (v.type_id) ${typeColumns} FROM ontologia.object_type_versions v
      WHERE v.tenant_id = $1 AND v.workspace_id = $2
        AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = v.tenant_id AND l.workspace_id = v.workspace_id AND l.resource_kind = 'object-type' AND l.resource_id = v.type_id)
      ORDER BY v.type_id, v.version_no DESC`,
    [session.tenantId, workspaceId],
  );
  return rows;
}
