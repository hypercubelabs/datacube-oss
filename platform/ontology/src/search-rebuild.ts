// Explicit reconstruction of the part of ontology in the search index (api/src/search-rebuild.ts calls once per workspace): types by name and living
// objects with the searchable text, by the same input as projection and writing use. Install update does not depend on this: a migration
// ontologia/0024 already reindexes the objects alone.
import type { ObjectTypeRequest, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { indexUpsert, indexUpsertMany } from '@datacube/search';
import { interfaceIndexEntry, objectIndexEntry, searchableNames, typeIndexEntry } from './search.ts';

const objectPage = 1000;

export async function rebuildSearchIndex(s: TenantSession, workspaceId: string): Promise<number> {
  const types = (await s.query<{ type_id: string; version_no: number; definition: ObjectTypeRequest; created_by: string; created_at: Date }>(
    'SELECT DISTINCT ON(type_id) type_id,version_no,definition,created_by,created_at FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY type_id,version_no DESC',
    [s.tenantId, workspaceId])).rows;
  for (const r of types) await indexUpsert(s, typeIndexEntry(workspaceId, r));
  // Live interfaces (the last version of each one; archived ones are out of search).
  const interfaces = (await s.query<{ interface_id: string; version_no: number; definition: { displayName?: string; description?: string }; created_by: string; created_at: Date }>(
    `SELECT DISTINCT ON(v.interface_id) v.interface_id,v.version_no,v.definition,v.created_by,v.created_at FROM ontologia.object_interface_versions v
      WHERE v.tenant_id=$1 AND v.workspace_id=$2 AND NOT EXISTS(SELECT 1 FROM ontologia.object_interface_lifecycle l WHERE l.tenant_id=v.tenant_id AND l.workspace_id=v.workspace_id AND l.interface_id=v.interface_id AND l.archived_at IS NOT NULL)
      ORDER BY v.interface_id,v.version_no DESC`,
    [s.tenantId, workspaceId])).rows;
  for (const r of interfaces) await indexUpsert(s, interfaceIndexEntry(workspaceId, r));
  const heads = new Map(types.map(r => [r.type_id, r.definition]));
  let objects = 0, after = '';
  for (;;) {
    const rows = (await s.query<{ object_id: string; type_id: string; key_text: string; revision: number; properties: Record<string, TypedValue> }>(
      `SELECT object_id,type_id,key_text,revision,properties FROM ontologia.objects
        WHERE tenant_id=$1 AND workspace_id=$2 AND lifecycle<>'tombstone' AND object_id COLLATE "C" > $3 ORDER BY object_id COLLATE "C" LIMIT $4`,
      [s.tenantId, workspaceId, after, objectPage])).rows;
    const entries = rows.flatMap(r => { const definition = heads.get(r.type_id); return definition ? [objectIndexEntry({ workspaceId, typeId: r.type_id, definition, objectId: r.object_id, key: r.key_text, revision: r.revision, properties: r.properties })] : []; });
    objects += await indexUpsertMany(s, entries);
    if (rows.length < objectPage) break;
    after = rows[rows.length - 1]!.object_id;
  }
  return types.length + interfaces.length + objects;
}

/**
 * * DAT-248 (ONT-08, ONT-10): the new version changed what is searchable (Searchable, Sensive or added or removed text property). The entry of each living object
 * of the type with the new definition in the transaction of the version was recorded: the text that left the search exits the index along with the publication.
 */
export async function reindexTypeObjects(s: TenantSession, workspaceId: string, typeId: string, before: Pick<ObjectTypeRequest, 'properties'>, definition: Pick<ObjectTypeRequest, 'identifierProperty' | 'properties'>): Promise<number> {
  if (searchableNames(before).join('\n') === searchableNames(definition).join('\n')) return 0;
  let objects = 0, after = '';
  for (;;) {
    const rows = (await s.query<{ object_id: string; key_text: string; revision: number; properties: Record<string, TypedValue> }>(
      `SELECT object_id,key_text,revision,properties FROM ontologia.objects
        WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND lifecycle<>'tombstone' AND object_id COLLATE "C" > $4 ORDER BY object_id COLLATE "C" LIMIT $5`,
      [s.tenantId, workspaceId, typeId, after, objectPage])).rows;
    objects += await indexUpsertMany(s, rows.map(r => objectIndexEntry({ workspaceId, typeId, definition, objectId: r.object_id, key: r.key_text, revision: r.revision, properties: r.properties })));
    if (rows.length < objectPage) break;
    after = rows[rows.length - 1]!.object_id;
  }
  return objects;
}
