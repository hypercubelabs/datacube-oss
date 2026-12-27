// Propagate mandatory markings along lineage (DAT-117). Materialize effective markings in dados.resource_markings.
// Combine direct markings with those inherited from the latest lineage inputs, then subtract explicit removals.
// Recompute children when a node changes. An explicit removal applies to the node and all descendants.
// Access decisions belong to decide in policy/markings.ts.
import type { TenantSession } from '@datacube/db';

const maxSteps = 5000;

/** Parent datasets in the same workspace from the latest lineage record. */
async function parentsOf(s: TenantSession, ws: string, datasetId: string): Promise<string[]> {
  const row = (await s.query<{ inputs: Array<{ resource?: { id?: string; workspaceId?: string; kind?: string } }> }>(
    'SELECT inputs FROM dados.lineage WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC, observed_at DESC LIMIT 1', [s.tenantId, ws, datasetId])).rows[0];
  const ids = new Set<string>();
  for (const input of row?.inputs ?? []) if (input.resource?.id && input.resource.kind === 'dataset' && input.resource.workspaceId === ws && input.resource.id !== datasetId) ids.add(input.resource.id);
  return [...ids];
}

/** Datasets whose most recent lineage has `datasetId` as input. */
async function childrenOf(s: TenantSession, ws: string, datasetId: string): Promise<string[]> {
  const candidates = (await s.query<{ dataset_id: string }>(
    "SELECT DISTINCT dataset_id FROM dados.lineage WHERE tenant_id=$1 AND workspace_id=$2 AND inputs @> jsonb_build_array(jsonb_build_object('resource', jsonb_build_object('id', $3::text)))", [s.tenantId, ws, datasetId])).rows.map(r => r.dataset_id);
  const out: string[] = [];
  for (const id of candidates) if (id !== datasetId && (await parentsOf(s, ws, id)).includes(datasetId)) out.push(id);
  return out;
}

async function settle(s: TenantSession, ws: string, node: string, actor: string): Promise<boolean> {
  const parents = await parentsOf(s, ws, node);
  const inherited = new Map<string, string>(); // marking -> source dataset
  if (parents.length) for (const r of (await s.query<{ resource_id: string; marking_id: string }>("SELECT resource_id,marking_id FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=ANY($3::text[]) ORDER BY resource_id", [s.tenantId, ws, parents])).rows) if (!inherited.has(r.marking_id)) inherited.set(r.marking_id, r.resource_id);
  const removed = new Set((await s.query<{ marking_id: string }>("SELECT marking_id FROM dados.resource_marking_removals WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3", [s.tenantId, ws, node])).rows.map(r => r.marking_id));
  const own = (await s.query<{ marking_id: string; origin: string }>("SELECT marking_id,origin FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3", [s.tenantId, ws, node])).rows;
  const direct = new Set(own.filter(r => r.origin === 'direct').map(r => r.marking_id));
  const current = new Set(own.filter(r => r.origin === 'inherited').map(r => r.marking_id));
  let changed = false;
  for (const [marking, from] of inherited) {
    if (removed.has(marking) || direct.has(marking) || current.has(marking)) continue;
    await s.query("INSERT INTO dados.resource_markings(tenant_id,workspace_id,resource_kind,resource_id,marking_id,origin,inherited_from,applied_by) VALUES($1,$2,'dataset',$3,$4,'inherited',$5,$6) ON CONFLICT DO NOTHING", [s.tenantId, ws, node, marking, from, actor]);
    changed = true;
  }
  for (const marking of current) {
    if (inherited.has(marking) && !removed.has(marking)) continue;
    await s.query("DELETE FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3 AND marking_id=$4 AND origin='inherited'", [s.tenantId, ws, node, marking]);
    changed = true;
  }
  return changed;
}

/** Recalculate the initial datasets and, as long as the effect changes, the descendants. Returns how many datasets had the effect changed. */
export async function recomputeMarkings(s: TenantSession, ws: string, starts: readonly string[], actor: string): Promise<number> {
  const queue = [...new Set(starts)];
  let changedCount = 0, steps = 0;
  while (queue.length && steps < maxSteps) {
    const node = queue.shift()!;
    steps++;
    const changed = await settle(s, ws, node, actor);
    if (changed) changedCount++;
    // Always propagate from the starting node. Its direct addition or removal was recorded before recalculation.
    if (changed || starts.includes(node)) for (const child of await childrenOf(s, ws, node)) if (!queue.includes(child)) queue.push(child);
  }
  return changedCount;
}

/** Called when the lineage of a derived dataset is registered. */
export async function inheritMarkings(s: TenantSession, ws: string, derivedId: string, actor: string): Promise<number> {
  return recomputeMarkings(s, ws, [derivedId], actor);
}
