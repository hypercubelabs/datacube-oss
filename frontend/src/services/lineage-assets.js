// Lineage lines of an asset tab (table in Catalog, active in Workspace panel), taken from the same graph as the Data
// Lineage and Workflow Lineage screens draw (GET /v1/lineage-graph). An asset per line, with direction relative to the asset
// open: above, where it comes from; below, what depends on it, directly or indirectly (types of object, apps, panels...).
// Executions have not seen lines (the graph already summarizes them in the dataset state) and the graph does not bring assets that the person cannot read.
import {finishGraph, reach} from './dx-lineage.js';

const DAYS = {week: 7, month: 30, year: 365};
// Reference bar type filter -> node type in graph ("Tables" are datasets).
const KIND_OF = {table: 'dataset'};
const assetKey = n => `${n.kind}:${n.workspaceId}:${n.resourceId}`;
const pinned = n => n.id.includes('@');

/** Id of the asset node opened in the graph (the current version, not a fixed version). */
export function rootOf(graph, kind, id) {
  const k = KIND_OF[kind] || kind;
  return (graph?.nodes ?? []).find(n => n.kind === k && n.resourceId === id && !pinned(n))?.id || null;
}

/**
 * The server supplies the graph nodes and edges. Select the active asset, direction (both, upstream or downstream),
 * type, period (week, month, year or all) and depth. Undated types and apps always appear. Default to all levels.
 * the lineage section of the job uses 1, tables directly linked to the job, as the graph draws them). Returns
 * {found, rows: [{node, direction}}}; found=false when the asset is not in the graph.
 */
export function lineageRows(graph, {kind, id, direction = 'both', type = '', period = 'year', levels = 99} = {}, now = Date.now()) {
  const root = rootOf(graph, kind, id);
  if (!root) return {found: false, rows: []};
  const g = finishGraph(graph.nodes, graph.edges.filter(e => e.relation !== 'relation'));
  const since = DAYS[period] ? now - DAYS[period] * 86400000 : null, want = type ? KIND_OF[type] || type : '';
  const best = new Map();
  for (const [dir, skip] of [['upstream', direction === 'downstream'], ['downstream', direction === 'upstream']]) {
    if (skip) continue;
    for (const nid of reach(g, root, dir === 'upstream' ? 'up' : 'down', levels).ids) {
      const n = g.byId[nid], key = assetKey(n), seen = best.get(key);
      if (n.kind === 'run' || want && n.kind !== want) continue;
      const at = Date.parse(n.lastActivityAt ?? '');
      if (since && Number.isFinite(at) && at < since) continue;
      // An asset appears once: the current version instead of a fixed one, and the first direction in which it was found.
      if (!seen) best.set(key, {node: n, direction: dir});
      else if (pinned(seen.node) && !pinned(n)) seen.node = n;
    }
  }
  return {found: true, rows: [...best.values()]};
}
