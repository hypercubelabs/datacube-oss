import { joinAccess } from './join-access.ts';
import { Denied, hidden } from '@datacube/catalog';
import { assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import type { AnalysisGraphQuery, AnalysisPathQuery, ObjectGraphResult, ObjectPathResult } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { Binder, policySql, scopeSql, typeAccess } from './query.ts';
import type { TypeAccess } from './query.ts';
import { relationsOf } from './model.ts';
import { typeOfObjectId } from './ids.ts';
import type { Runtime, OntologyContext } from './runtime.ts';
import { analysisBudget, exceeded, invalid } from './analysis-budget.ts';

type Node = ObjectGraphResult['nodes'][number];
type Edge = ObjectGraphResult['edges'][number];
type EdgeRow = { id: string; relation_type: string; source_object_id: string; target_object_id: string; source_type_id: string; target_type_id: string; source_revision: number; target_revision: number };

async function traverse(rt: Runtime, original: TenantSession, identity: ResolvedIdentity, q: AnalysisGraphQuery, ctx: OntologyContext, target?: string, started?: number): Promise<ObjectGraphResult | Denied> {
  const budget = analysisBudget(original, started); const s = budget.session; const ws = identity.principal.workspaceId;
  // Access by type memo only in this request. Heads are listed once, not by
  // node; neighbors are searched by border in up to five SQL instructions.
  const accesses = new Map<string, TypeAccess>(); const unavailable = new Set<string>();
  const access = async (type: string) => {
    if (unavailable.has(type)) return null;
    const cached = accesses.get(type); if (cached) return cached;
    const found = await typeAccess(rt, s, identity, type, undefined, 'read', ctx);
    if (found instanceof Denied) { unavailable.add(type); return null; }
    accesses.set(type, found); return found;
  };
  const visible = async (id: string): Promise<Node | null> => {
    const type = typeOfObjectId(id); if (!type) return null;
    const a = await access(type); if (!a) return null;
    const b = new Binder(s, ws, type);
    const { rows } = await s.query<{ object_id: string; type_id: string; revision: number }>(`SELECT o.object_id, o.type_id, o.revision FROM ontologia.objects o WHERE ${scopeSql()} AND ${policySql(b, a.rowFilter)} AND o.object_id = ${b.bind(id)}`, b.values);
    const row = rows[0]; return row ? { objectId: row.object_id, typeId: row.type_id, revision: row.revision } : null;
  };
  const root = await visible(q.startObjectId); if (!root) return hidden();
  if (target === root.objectId) return { nodes: [root], edges: [], maxHops: q.maxHops, exact: true };
  if (target && !(await visible(target))) return hidden();
  const { rows: heads } = await s.query<{ type_id: string }>('SELECT DISTINCT type_id FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY type_id LIMIT 1001', [s.tenantId, ws]);
  if (heads.length > 1000) throw exceeded();
  for (const head of heads) await access(head.type_id);
  const permitted = new Map<string,string[]>();
  for (const a of accesses.values()) { const names:string[]=[]; for (const relation of relationsOf(a.row)) if ((!relation.byKey || a.visible.some(p=>p.name===relation.sourceProperty)) && await joinAccess(rt,s,identity,relation,ctx)) names.push(relation.name); permitted.set(a.row.type_id,names); }
  const nodes = new Map<string, Node>([[root.objectId, root]]); const edges = new Map<string, Edge>();
  let frontier = [root.objectId];
  for (let hop = 0; hop < q.maxHops && frontier.length; hop++) {
    const b = new Binder(s, ws, root.typeId);
    const side = (side: 'source' | 'target') => [...accesses.values()].map(a => {
      const type = a.row.type_id === root.typeId ? '$3' : b.bind(a.row.type_id);
      const scope = scopeSql().replace('o.type_id = $3', `o.type_id = ${type}`);
      const allowedRelations = permitted.get(a.row.type_id) ?? [];
      const key = side === 'source' ? `AND r.relation_type = ANY(${b.bind(allowedRelations)}::text[])` : '';
      return `(r.${side}_type_id = ${type} ${key} AND EXISTS (SELECT 1 FROM ontologia.objects o WHERE ${scope} AND o.object_id=r.${side}_object_id AND ${policySql(b, a.rowFilter)}))`;
    }).join(' OR ') || 'FALSE';
    const source = side('source'), dest = side('target');
    const front = b.bind(frontier); const seen = b.bind([...edges.keys()]);
    const relationFilter = q.relationTypes?.length ? `AND r.relation_type = ANY(${b.bind(q.relationTypes)}::text[])` : '';
    const { rows } = await s.query<EdgeRow>(`SELECT r.relation_id AS id, r.relation_type, r.source_object_id, r.target_object_id, r.source_type_id, r.target_type_id, so.revision AS source_revision, ta.revision AS target_revision
      FROM ontologia.relations r
      JOIN ontologia.objects so ON so.tenant_id=r.tenant_id AND so.workspace_id=r.workspace_id AND so.object_id=r.source_object_id
      JOIN ontologia.objects ta ON ta.tenant_id=r.tenant_id AND ta.workspace_id=r.workspace_id AND ta.object_id=r.target_object_id
      WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND NOT r.tombstone
        AND (r.source_object_id=ANY(${front}::text[]) OR r.target_object_id=ANY(${front}::text[]))
        AND NOT (r.relation_id=ANY(${seen}::text[])) AND (${source}) AND (${dest}) ${relationFilter}
      ORDER BY r.relation_id COLLATE "C" LIMIT ${b.bind(2001 - edges.size)}`, b.values);
    if (edges.size + rows.length > 2000) throw exceeded();
    const next = new Set<string>();
    for (const row of rows) {
      for (const [id, type, revision] of [[row.source_object_id, row.source_type_id, row.source_revision], [row.target_object_id, row.target_type_id, row.target_revision]] as const) {
        if (!nodes.has(id)) { nodes.set(id, { objectId: id, typeId: type, revision }); next.add(id); }
      }
      if (nodes.size > q.maxNodes) throw exceeded();
      edges.set(row.id, { id: row.id, relationType: row.relation_type, sourceObjectId: row.source_object_id, targetObjectId: row.target_object_id });
    }
    frontier = [...next]; budget.check();
  }
  return assertValid<ObjectGraphResult>('ObjectGraphResult', { nodes: [...nodes.values()], edges: [...edges.values()], maxHops: q.maxHops, exact: true });
}

export async function graphObjects(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, body: unknown, ctx: OntologyContext, started?: number) {
  if (!isValid('AnalysisGraphQuery', body)) {
    if (isValid('GraphQuery', body)) throw new Refusal(422, 'capability_unsupported');
    throw invalid('body');
  }
  return traverse(rt, s, identity, body as AnalysisGraphQuery, ctx, undefined, started);
}

export async function pathObjects(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, body: unknown, ctx: OntologyContext, started?: number): Promise<ObjectPathResult | Denied> {
  const deadline = analysisBudget(s, started);
  if (!isValid('AnalysisPathQuery', body)) throw invalid('body');
  const q = body as AnalysisPathQuery;
  const graph = await traverse(rt, s, identity, { startObjectId: q.fromObjectId, maxHops: q.maxHops, maxNodes: q.maxNodes, ...(q.relationTypes ? { relationTypes: q.relationTypes } : {}) }, ctx, q.toObjectId, started);
  if (graph instanceof Denied) return graph;
  const byId = new Map(graph.nodes.map(n => [n.objectId, n]));
  const adjacency = new Map<string, Edge[]>();
  for (const edge of graph.edges) for (const id of [edge.sourceObjectId, edge.targetObjectId]) adjacency.set(id, [...(adjacency.get(id) ?? []), edge]);
  const queue = [{ id: q.fromObjectId, nodes: [byId.get(q.fromObjectId)!], edges: [] as Edge[] }]; const seen = new Set([q.fromObjectId]);
  for (const item of queue) {
    deadline.check();
    if (item.id === q.toObjectId) return assertValid<ObjectPathResult>('ObjectPathResult', { found: true, nodes: item.nodes, edges: item.edges, exact: true });
    if (item.edges.length === q.maxHops) continue;
    for (const edge of adjacency.get(item.id) ?? []) {
      const next = edge.sourceObjectId === item.id ? edge.targetObjectId : edge.sourceObjectId;
      if (!seen.has(next)) { seen.add(next); queue.push({ id: next, nodes: [...item.nodes, byId.get(next)!], edges: [...item.edges, edge] }); }
    }
  }
  return { found: false, nodes: [], edges: [], exact: true };
}
