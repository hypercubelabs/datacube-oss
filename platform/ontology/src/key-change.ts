// DAT-248 (ONT-04, ONT-05): changes of the type that require rereading the source before publishing.
// - Primary key (ONT-05) exchange. As Foundry treats a change that breaks: the id of each object (`<tipo>:<chave>`) comes out of the key, so the switch is only
//   accepts when nothing saves current ids: user editing (operational value, source editing, object created or deleted by Action, pending writeback),
//   link to the object or type of link that houses by key, saved list from Object Explorer and, out of ontology, what the owner reports
//   (proposals, comments, automations). Depending on 409 telling you what depends and how many. Without dependency, the new key needs to have value across
//   the font line and be unique (422 if not); the version is published and the projection reconstructs the ids in the same transaction.
// - Source property base type (ONT-04): the source is handled with the conversion; value that does not convert refuses the version (422) before publishing.
import { Refusal } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { objectIdOf } from './ids.ts';
import { loadHeads, propertiesOf, relationsOf, sourceRefs } from './model.ts';
import type { PropertyInfo, TypeRow, TypeDefinition } from './model.ts';
import { KeySet } from './key-set.ts';
import type { Runtime } from './runtime.ts';
import { acceptsValue, keyOf } from './typed.ts';
import { convertSourceValue, convertibleSource, needsConversion } from './source-conversion.ts';

/** What depends on the ids of objects of a type and how many (`what` in singular; the message does plural). */
export interface KeyDependent { what: string; count: number }
/** Dependencies outside of ontology (proposals, comments, automations), informed by the owners through the API. */
export type ExternalKeyDependents = (typeId: string) => Promise<readonly KeyDependent[]>;

const plural = (what: string, count: number): string => `${count} ${count === 1 ? what : what.endsWith('y') ? `${what.slice(0, -1)}ies` : `${what}s`}`;
const writebackDataset = 'writeback dataset';
const prefixOf = (typeId: string): string => `${typeId}:`;

/** Dependencies of ids within ontology. The projected links of the type itself (by his foreign key) do not count: projection remakes them. */
export async function ontologyKeyDependents(session: TenantSession, workspaceId: string, current: TypeRow): Promise<KeyDependent[]> {
  const typeId = current.type_id, prefix = prefixOf(typeId);
  const operational = propertiesOf(current).filter(p => p.owner === 'operational').map(p => p.name);
  const edits = (await session.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ontologia.objects o WHERE o.tenant_id=$1 AND o.workspace_id=$2 AND o.type_id=$3
       AND (o.action_origin<>'projection' OR cardinality(o.edited_properties)>0 OR EXISTS (SELECT 1 FROM unnest($4::text[]) AS p(name) WHERE o.properties ? p.name AND o.properties->p.name->>'type'<>'null'))`,
    [session.tenantId, workspaceId, typeId, operational])).rows[0]!.n;
  // The back-write table holds a line per object, edited or not: counts as a table, not as edits.
  const writeback = (await session.query<{ n: number }>('SELECT count(*)::int AS n FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3', [session.tenantId, workspaceId, typeId])).rows[0]!.n;
  const ownByKey = relationsOf(current).filter(r => r.byKey && r.targetType.id !== typeId).map(r => r.name);
  const links = (await session.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ontologia.relations r WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND NOT r.tombstone
       AND (r.target_type_id=$3 OR (r.source_type_id=$3 AND NOT (r.relation_type = ANY($4::text[]))))`,
    [session.tenantId, workspaceId, typeId, ownByKey])).rows[0]!.n;
  // Type of link that marries by the key of this type: foreign key of another type (or of itself) pointing to it, or junction that uses his key.
  let linkTypes = relationsOf(current).filter(r => (r.byKey && r.targetType.id === typeId) || r.backing).length;
  for (const head of await loadHeads(session, workspaceId)) {
    if (head.type_id === typeId) continue;
    linkTypes += relationsOf(head).filter(r => r.targetType.id === typeId && (r.byKey || r.backing)).length;
  }
  const lists = (await session.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ontologia.object_explorations e WHERE e.tenant_id=$1 AND e.workspace_id=$2 AND e.kind='list'
       AND EXISTS (SELECT 1 FROM unnest(e.object_ids) AS i(id) WHERE left(i.id, length($3))=$3)`,
    [session.tenantId, workspaceId, prefix])).rows[0]!.n;
  return [{ what: 'user edit', count: edits }, { what: writebackDataset, count: writeback }, { what: 'link', count: links }, { what: 'link type', count: linkTypes }, { what: 'saved list', count: lists }];
}

/** Refusing (409) key exchange while something depends on the current ids, saying what and how many. */
export function assertNoKeyDependents(typeName: string, dependents: readonly KeyDependent[]): void {
  const found = dependents.filter(d => d.count > 0);
  if (!found.length) return;
  // There's no turning off the writing back: "remove before" there would be no way out.
  if (found.some(d => d.what === writebackDataset)) throw new Refusal(409, 'revision_conflict', [{ field: 'identifierProperty', reason: 'conflict' }],
    { message: `The primary key of ${typeName} can't change because this type writes its edits back to a table, and the rows of that table use the current object IDs.` });
  const list = found.map(d => plural(d.what, d.count)).join(', ');
  throw new Refusal(409, 'revision_conflict', [{ field: 'identifierProperty', reason: 'conflict' }],
    { message: `The primary key of ${typeName} can't change while ${list} use${found.length === 1 && found[0]!.count === 1 ? 's' : ''} the current object IDs. Remove them first, or keep the primary key.` });
}

const typeLabel = (property: PropertyInfo): string => property.column.type === 'decimal' ? 'Decimal' : property.column.type.charAt(0).toUpperCase() + property.column.type.slice(1);

/**
 * * Reads the current snapshot of each source as the projection will read the new version and refuse (422) before publishing: new key empty or repeated, or
 * value of source property that does not convert to the new base type. `key` is the new key (only when changing); `converted`, the properties of the source whose
 * base type changed in this version.
 */
export async function checkSourceRows(rt: Runtime, session: TenantSession, workspaceId: string, definition: TypeDefinition, key: string | null, converted: readonly PropertyInfo[]): Promise<void> {
  if (key === null && converted.length === 0) return;
  if (!rt.reader) throw new Refusal(503, 'dependency_unavailable', [], { message: "This server can't read the source table now, so the change can't be checked. Try again later." });
  const properties = propertiesOf({ definition });
  const keyProperty = key === null ? null : properties.find(p => p.name === key) ?? null;
  const seen = new KeySet(), failed = new Map<string, number>();
  let empty = 0, repeated = 0;
  for (const ref of sourceRefs({ definition })) {
    const detail = await rt.catalog.datasetHeadDetail(session, workspaceId, ref.id);
    if (!detail) continue;
    const source = new Map(detail.schema.columns.map(column => [column.name, column]));
    const wanted = converted.filter(p => source.has(p.name));
    // Type that column does not convert is definition error (400), before reading any line.
    if (wanted.some(p => !convertibleSource(source.get(p.name)!, p.column))) throw new Refusal(400, 'invalid_schema', [{ field: 'properties', reason: 'invalid' }]);
    // Only columns that change: the whole table of a large type does not pass through the API (DAT-345).
    const columns = [...new Set([...(keyProperty && source.has(keyProperty.name) ? [keyProperty.name] : []), ...wanted.map(p => p.name)])];
    if (!columns.length) continue;
    const position = new Map(columns.map((name, index) => [name, index]));
    const keyAt = keyProperty ? position.get(keyProperty.name) : undefined;
    for await (const batch of rt.reader.read({ tenantId: session.tenantId, workspaceId, dataset: detail.snapshot.resource, snapshot: detail.snapshot, schema: detail.schema, columns })) {
      for (const cells of batch) {
        for (const property of wanted) {
          const at = position.get(property.name)!, cell = cells[at];
          if (!cell) continue;
          const value = convertSourceValue(source.get(property.name)!, property.column, cell);
          if (!value || !acceptsValue(property.column, value)) failed.set(property.name, (failed.get(property.name) ?? 0) + 1);
        }
        if (keyProperty && keyAt !== undefined) {
          const text = keyOf(cells[keyAt] as TypedValue | undefined);
          if (text === null) empty += 1;
          else {
            const id = objectIdOf(definition.typeId, text);
            if (!seen.add(id)) repeated += 1;
          }
        }
      }
    }
  }
  if (keyProperty && empty > 0) throw new Refusal(422, 'invalid_schema', [{ field: 'identifierProperty', reason: 'invalid' }], { message: `${plural('row', empty)} of the source ha${empty === 1 ? 's' : 've'} no value for ${keyProperty.name}. The primary key needs a value in every row.` });
  if (keyProperty && repeated > 0) throw new Refusal(422, 'invalid_schema', [{ field: 'identifierProperty', reason: 'invalid' }], { message: `${keyProperty.name} is not unique in the source: ${plural('row', repeated)} repeat${repeated === 1 ? 's' : ''} a value of another row. The primary key needs a different value in every row.` });
  for (const property of converted) {
    const count = failed.get(property.name) ?? 0;
    if (count > 0) throw new Refusal(422, 'invalid_schema', [{ field: 'properties', reason: 'invalid' }], { message: `${plural('value', count)} of ${property.name} in the source can't become ${typeLabel(property)}. Choose another base type.` });
  }
}

/**
 * * In a large type, new ids leave the worker minutes after publishing the key (types.ts). Until then the object still has the old id, which will disappear:
 * an edition or connection made in it would be lost, then the writing waits (503), as in the projection (DAT-345).
 */
export async function assertCurrentKey(session: TenantSession, workspaceId: string, row: { type_id: string; type_version_no: number }, head: TypeRow): Promise<void> {
  if (row.type_version_no === head.version_no) return;
  const { rows } = await session.query<{ key: string }>("SELECT definition->>'identifierProperty' AS key FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND version_no=$4", [session.tenantId, workspaceId, row.type_id, row.type_version_no]);
  if (!rows[0] || rows[0].key === head.definition.identifierProperty) return;
  throw new Refusal(503, 'dependency_unavailable', [], { message: `The primary key of ${(head.definition as { displayName?: string }).displayName || row.type_id} has just changed and its objects are still getting their new IDs. Try again in a few minutes.` });
}

/** User editing on a source property saves the value in the old type: with it, the base type does not change (422 with how many objects). */
export async function assertNoSourceEdits(session: TenantSession, workspaceId: string, typeId: string, converted: readonly PropertyInfo[]): Promise<void> {
  for (const property of converted) {
    const n = (await session.query<{ n: number }>('SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND $4 = ANY(edited_properties)', [session.tenantId, workspaceId, typeId, property.name])).rows[0]!.n;
    if (n > 0) throw new Refusal(422, 'invalid_schema', [{ field: 'properties', reason: 'invalid' }], { message: `${plural('object', n)} ha${n === 1 ? 's' : 've'} a user edit on ${property.name}. Its base type can't change while an edit keeps a value of the current type.` });
  }
}

/** Source properties whose base type changes from current to new (DAT-248, ONT-04). */
export function convertedSources(current: TypeRow, next: TypeDefinition): PropertyInfo[] {
  const before = new Map(propertiesOf(current).map(p => [p.name, p]));
  return propertiesOf({ definition: next }).filter(p => {
    const old = before.get(p.name);
    return p.owner === 'source' && p.sourceEncoding !== 'json' && old?.owner === 'source' && needsConversion(old.column, p.column);
  });
}
