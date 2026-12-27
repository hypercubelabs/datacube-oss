// The object in the search index. The search (Fundation) does not know the ontology: the object enters the index with what the generic authorization needs, recorded here
// by the owner, and the "live" conference is a port that the API composition registers in the search service (liveObjects). The policy is that of the object TIPO.
import type { ObjectTypeRequest, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { IndexEntry } from '@datacube/search';
import { typeVersionLabel } from './ids.ts';
import { metadataOf } from './type-metadata.ts';

/**
 * * Interface entry in the index (the "Item of the collection" that the search did not find). As the object type: title by display name, snippet with technical
 * id and description; the search read follows the policy of 'object-interface', the same one that reads the interface in the API.
 */
export function interfaceIndexEntry(workspaceId: string, row: { interface_id: string; version_no: number; definition: { displayName?: string; description?: string }; created_by: string; created_at: Date }): IndexEntry {
  const title = (row.definition.displayName ?? '').trim() || row.interface_id;
  const snippet = [row.interface_id, row.definition.description ?? ''].map(text => text.trim()).filter(text => text !== '' && text !== title).join(' ') || 'interface';
  return {
    workspaceId, kind: 'object-interface', id: row.interface_id, version: `v${row.version_no}`,
    title: title.slice(0, 256), snippet: snippet.slice(0, 300),
    ownerSubjectId: row.created_by, path: '/Ontology', updatedAt: row.created_at, sourceRevision: row.version_no,
  };
}

/** Name of the live conference of objects in the search service (`createSearchService({ live: { [objectLiveCheck]: ... } })`). */
export const objectLiveCheck = 'object';

/**
 * * Entry of the object type into the index. The title is the display name (it is for him that the person seeks and it is he that the search shows); the snippet takes
 * the technical name, plural and nicknames, for the search for text to find the type by any one of them. All metadata of the definition, never object value.
 */
export function typeIndexEntry(workspaceId: string, row: { type_id: string; version_no: number; definition: ObjectTypeRequest; created_by: string; created_at: Date }): IndexEntry {
  const meta = metadataOf(row.definition), title = meta.displayName.trim() || row.type_id;
  const names = [...new Set([row.type_id, meta.pluralName, ...meta.aliases].map(name => name.trim()).filter(name => name !== '' && name !== title))];
  return {
    workspaceId, kind: 'object-type', id: row.type_id, version: typeVersionLabel(row.version_no),
    title: title.slice(0, 256), snippet: (names.join(' ') || row.type_id).slice(0, 300),
    ownerSubjectId: row.created_by, path: '/Ontology', updatedAt: row.created_at, sourceRevision: row.version_no,
  };
}

/** Letters saved of each searchable value (the search finds at the beginning of the text; a long description does not need to enter whole). */
export const searchFieldLength = 1000;

/**
 * * Searchable text of the object: the text properties (`string`) of the current version of the type, such as the "searchable" properties of Palantir Foundry, with
 * the effective value (user editing is already in `properties`). One entry per property, because the search only houses the text of the property that the subject
 * rule releases. Migration ontologia/0024 applies the same rule to objects that were already in the index: changed here, changes there in a new migration.
 */
export function searchFields(definition: Pick<ObjectTypeRequest, 'properties'>, properties: Readonly<Record<string, TypedValue>>): Record<string, string> | undefined {
  const fields: Record<string, string> = {};
  // DAT-248 (ONT-08, ONT-10): the property with "Searchable" turned off and the sensitive (only those who edit the type reads) do not enter the searchable text.
  for (const { column, searchable, sensitive } of definition.properties) {
    const value = properties[column.name];
    if (searchable === false || sensitive === true) continue;
    if (column.type !== 'string' || value?.type !== 'string' || value.value === '') continue;
    const letters = [...value.value];
    fields[column.name] = letters.length > searchFieldLength ? letters.slice(0, searchFieldLength).join('') : value.value;
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

/** Names of properties whose text enters the index (text, Searchable connected and non-sensitive), in the order of the definition. */
export const searchableNames = (definition: Pick<ObjectTypeRequest, 'properties'>): string[] =>
  definition.properties.filter(spec => spec.column.type === 'string' && spec.searchable !== false && spec.sensitive !== true).map(spec => spec.column.name);

/**
 * * Entry of the object into the index. Title and snippet are metadata (type and key, which is the public identifier of the object), never property value; the text of the
 * properties goes in `fields` (`searchFields`), and the search only the house in the property that the subject rule releases. The rule that governs is the
 * type (`object-type`, type id), you need to release the identifier property (the key goes in the title) and you cannot have line filter (the index does not keep
 * the values that the filter evaluates, so the search cannot apply it and, in the doubt, does not show: use objects:query).
 */
export function objectIndexEntry(input: { workspaceId: string; typeId: string; definition: Pick<ObjectTypeRequest, 'identifierProperty' | 'properties'>; objectId: string; key: string; revision: number; properties: Readonly<Record<string, TypedValue>> }): IndexEntry {
  const fields = searchFields(input.definition, input.properties);
  return {
    workspaceId: input.workspaceId,
    kind: 'object',
    id: input.objectId,
    version: `r${input.revision}`,
    title: `${input.typeId} ${input.key}`.slice(0, 256),
    snippet: `object ${input.typeId}`,
    sourceRevision: input.revision,
    authorization: { policyKind: 'object-type', policyId: input.typeId, requiredColumn: input.definition.identifierProperty, unfiltered: true, liveCheck: objectLiveCheck },
    ...(fields ? { fields } : {}),
  };
}

/**
 * * Of the ids given, the objects that still stand for: are not in tombstone and neither the object, nor the type, nor the dataset of origin are in the exclusion ledger. It
 * is the conference that the search calls on the ids of the page; the index never decides that alone.
 */
export async function liveObjects(session: TenantSession, workspaceId: string, ids: string[]): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  // DAT-248 (ONT-12): type with "Search and indexing" turned off in the current version does not appear in the search, nor does it have an old entry in the index.
  const { rows } = await session.query<{ object_id: string }>(
    `SELECT o.object_id FROM ontologia.objects o
      WHERE o.tenant_id = $1 AND o.workspace_id = $2 AND o.object_id = ANY($3::text[]) AND o.lifecycle <> 'tombstone'
        AND coalesce((SELECT v.definition->>'searchEnabled' FROM ontologia.object_type_versions v WHERE v.tenant_id = o.tenant_id AND v.workspace_id = o.workspace_id AND v.type_id = o.type_id ORDER BY v.version_no DESC LIMIT 1), 'true') <> 'false'
        AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = o.tenant_id AND l.workspace_id = o.workspace_id
          AND ((l.resource_kind = 'object' AND l.resource_id = o.object_id) OR (l.resource_kind = 'dataset' AND l.resource_id = o.source_dataset_id) OR (l.resource_kind = 'object-type' AND l.resource_id = o.type_id)))`,
    [session.tenantId, workspaceId, ids],
  );
  return new Set(rows.map(row => row.object_id));
}
