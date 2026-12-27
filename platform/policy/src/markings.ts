// Mandatory markings (DAT-117). Require every resource marking even when a permission grant exists.
// Data owns definitions and materialized direct and inherited markings in dados.*. Evaluate them here
// to keep decide and search independent of Catalog. Projected objects inherit their type's markings.
// Read the current version's source datasets live so changes take effect immediately.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { expandNestedGroups } from './nested-groups.ts';
import {findMemberships} from '@datacube/identity';

export const markedKinds: readonly string[] = ['dataset', 'object-type'];
export type MarkingRole = 'member' | 'applier' | 'remover' | 'manager';
export const markingKey = (kind: string, id: string): string => `${kind}\u0000${id}`;

interface Subject { id: string; kind: string; groups: string[] }
async function subjectsOf(s: TenantSession, i: ResolvedIdentity, ws:string): Promise<Subject[]> {
  if(ws!==i.principal.workspaceId){
    if(i.delegate||i.principal.delegatedSubjectId||i.principal.tenantId!==s.tenantId)return [];
    const members=await findMemberships(s,i.principal.subjectId);
    const source=members.find(m=>m.workspaceId===ws&&m.state==='active'&&m.subjectKind===i.principal.subjectKind);
    const consumer=members.find(m=>m.workspaceId===i.principal.workspaceId&&m.state==='active'&&m.subjectKind===i.principal.subjectKind);
    if(!source||!consumer)return [];
    return [{id:i.principal.subjectId,kind:i.principal.subjectKind,groups:await expandNestedGroups(s,ws,source.groups)}];
  }
  const out: Subject[] = [{ id: i.principal.subjectId, kind: i.principal.subjectKind, groups: await expandNestedGroups(s, i.principal.workspaceId, i.principal.groups) }];
  if (i.delegate) out.push({ id: i.delegate.subjectId, kind: 'service', groups: await expandNestedGroups(s, i.principal.workspaceId, i.delegate.groups) });
  return out;
}

/** Marks the subject has on role given, with delegation, only those that the person and the service have. */
export async function heldMarkings(s: TenantSession, i: ResolvedIdentity, ws: string, role: MarkingRole = 'member'): Promise<Set<string>> {
  let held = null as Set<string> | null;
  for (const subject of await subjectsOf(s, i,ws)) {
    const rows = (await s.query<{ marking_id: string }>(
      `SELECT DISTINCT m.marking_id FROM dados.marking_members m JOIN dados.markings k ON k.tenant_id=m.tenant_id AND k.workspace_id=m.workspace_id AND k.marking_id=m.marking_id AND k.deleted_at IS NULL
        WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.role=$3 AND ((m.principal_kind=$4 AND m.principal_id=$5) OR (m.principal_kind='group' AND m.principal_id=ANY($6::text[])))`,
      [s.tenantId, ws, role, subject.kind, subject.id, subject.groups])).rows.map(r => r.marking_id);
    const previous = held;
    held = previous === null ? new Set(rows) : new Set(rows.filter(id => previous.has(id)));
  }
  return held ?? new Set();
}

function sourcesOf(row: { source_dataset_id: string; source_snapshots: unknown }): string[] {
  const ids = new Set([row.source_dataset_id]);
  if (Array.isArray(row.source_snapshots)) for (const ref of row.source_snapshots) { const id = (ref as { resource?: { id?: unknown } } | null)?.resource?.id; if (typeof id === 'string') ids.add(id); }
  return [...ids];
}

/**
 * * Different sources of live objects (not tombstone) of each type. Sweep by jumps over ontologia.objects_live_sources: for each type takes the smallest
 * font and then the next larger one than the previous one, touching an index entry by distinct source (DISTINCT read all living objects of the type).
 */
export const liveSourcesSql = `WITH RECURSIVE walk(type_id, source_dataset_id) AS (
  SELECT t.type_id, (SELECT o.source_dataset_id FROM ontologia.objects o WHERE o.tenant_id=$1 AND o.workspace_id=$2 AND o.type_id=t.type_id AND o.lifecycle<>'tombstone' ORDER BY o.source_dataset_id LIMIT 1)
    FROM unnest($3::text[]) AS t(type_id)
  UNION ALL
  SELECT w.type_id, (SELECT o.source_dataset_id FROM ontologia.objects o WHERE o.tenant_id=$1 AND o.workspace_id=$2 AND o.type_id=w.type_id AND o.lifecycle<>'tombstone' AND o.source_dataset_id>w.source_dataset_id ORDER BY o.source_dataset_id LIMIT 1)
    FROM walk w WHERE w.source_dataset_id IS NOT NULL
) SELECT type_id, source_dataset_id FROM walk WHERE source_dataset_id IS NOT NULL`;
export async function liveSourcesByType(s: TenantSession, ws: string, types: readonly string[]): Promise<Array<{ type_id: string; source_dataset_id: string }>> {
  if (!types.length) return [];
  return (await s.query<{ type_id: string; source_dataset_id: string }>(liveSourcesSql, [s.tenantId, ws, [...types]])).rows;
}

/** Markings required by resource (kind\0id key). Resource without marking does not appear on the map. */
export async function requiredMarkings(s: TenantSession, ws: string, items: ReadonlyArray<{ kind: string; id: string }>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const wanted = items.filter(x => x.kind === 'dataset').map(x => x.id);
  const datasets = new Set(wanted);
  const types = [...new Set(items.filter(x => x.kind === 'object-type').map(x => x.id))];
  const typeSources = new Map<string, string[]>();
  if (types.length) {
    const rows = (await s.query<{ type_id: string; source_dataset_id: string; source_snapshots: unknown }>(
      'SELECT DISTINCT ON (type_id) type_id,source_dataset_id,source_snapshots FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=ANY($3::text[]) ORDER BY type_id,version_no DESC', [s.tenantId, ws, types])).rows;
    for (const r of rows) { const src = sourcesOf(r); typeSources.set(r.type_id, src); src.forEach(d => datasets.add(d)); }
    // DAT-297: Marking follows the given. Changing the font of the type does not release the objects still projected from the old source: we add
    // the sources of every non-tombstone object. Who reads the precise type of markings of each font that still feeds some living object.
    const live = await liveSourcesByType(s, ws, types);
    for (const r of live) { const src = typeSources.get(r.type_id) ?? []; if (!src.includes(r.source_dataset_id)) src.push(r.source_dataset_id); typeSources.set(r.type_id, src); datasets.add(r.source_dataset_id); }
  }
  if (!datasets.size) return out;
  const marks = (await s.query<{ resource_id: string; marking_id: string }>("SELECT resource_id,marking_id FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=ANY($3::text[])", [s.tenantId, ws, [...datasets]])).rows;
  const byDataset = new Map<string, Set<string>>();
  for (const m of marks) { if (!byDataset.has(m.resource_id)) byDataset.set(m.resource_id, new Set()); byDataset.get(m.resource_id)!.add(m.marking_id); }
  for (const id of wanted) if (byDataset.has(id)) out.set(markingKey('dataset', id), [...byDataset.get(id)!]);
  for (const t of types) {
    const all = new Set<string>();
    for (const d of typeSources.get(t) ?? []) byDataset.get(d)?.forEach(m => all.add(m));
    if (all.size) out.set(markingKey('object-type', t), [...all]);
  }
  return out;
}

/** Does the subject have all the appeal markings? Resource of another type or without marking: yes. */
export async function markingsAllow(s: TenantSession, i: ResolvedIdentity, ws: string, kind: string, id: string): Promise<boolean> {
  if(ws!==i.principal.workspaceId&&(i.delegate||i.principal.delegatedSubjectId))return false;
  if (!markedKinds.includes(kind)) return true;
  const need = (await requiredMarkings(s, ws, [{ kind, id }])).get(markingKey(kind, id));
  if (!need?.length) return true;
  const held = await heldMarkings(s, i, ws);
  return need.every(m => held.has(m));
}

export interface MarkingSearchItem { kind: string; id: string; workspaceId: string; searchKey: string }
/** For the search: of the index items (table, dataset, object, object-type), the `searchKey` that the subject can NOT see due to lack of marking. */
export async function hiddenByMarkings(s: TenantSession, i: ResolvedIdentity, items: ReadonlyArray<MarkingSearchItem>): Promise<Set<string>> {
  const hidden = new Set<string>();
  const byWs = new Map<string, MarkingSearchItem[]>();
  for (const item of items) { if (!byWs.has(item.workspaceId)) byWs.set(item.workspaceId, []); byWs.get(item.workspaceId)!.push(item); }
  for (const [ws, list] of byWs) {
    const tableIds = list.filter(x => x.kind === 'table').map(x => x.id);
    const tables = new Map<string, string>();
    if (tableIds.length) for (const r of (await s.query<{ n: string; dataset_id: string }>("SELECT catalog_name||'.'||schema_name||'.'||table_name AS n,dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name||'.'||schema_name||'.'||table_name=ANY($3::text[])", [s.tenantId, ws, tableIds])).rows) tables.set(r.n, r.dataset_id);
    const objIds = list.filter(x => x.kind === 'object').map(x => x.id);
    const objects = new Map<string, string>();
    if (objIds.length) for (const r of (await s.query<{ object_id: string; type_id: string }>('SELECT object_id,type_id FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=ANY($3::text[])', [s.tenantId, ws, objIds])).rows) objects.set(r.object_id, r.type_id);
    const resolved = list.map(x => {
      let res: { kind: string; id: string } | null = null;
      if (x.kind === 'table') { const d = tables.get(x.id); if (d) res = { kind: 'dataset', id: d }; }
      else if (x.kind === 'object') { const t = objects.get(x.id); if (t) res = { kind: 'object-type', id: t }; }
      else if (markedKinds.includes(x.kind)) res = { kind: x.kind, id: x.id };
      return { x, res };
    });
    const needs = await requiredMarkings(s, ws, resolved.flatMap(r => (r.res ? [r.res] : [])));
    if (!needs.size) continue;
    const held = await heldMarkings(s, i, ws);
    for (const r of resolved) { const need = r.res ? needs.get(markingKey(r.res.kind, r.res.id)) : undefined; if (need?.some(m => !held.has(m))) hidden.add(r.x.searchKey); }
  }
  return hidden;
}
