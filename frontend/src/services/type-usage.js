// Use of an object type in Ontology Manager (aba Usage and overview framework): the applied Action executions that have changed objects
// of the type in the last 6 months, counted per month from the server executions record (GET /v1/action-invocations?type=&since=).
// Nothing is stored outside the server: the count is only alive while the screen is open.
import {actionsApi, allActionPages} from './actions-api.js';
// Who uses the type: Dependents come from the server lineage graph (GET /v1/lineage-graph), the same as Data Lineage and Workflow
// Lineage screens draw; automations of the type come from the Automate API, which guards the status (active or paused) and revision.

const state = new Map();
export const typeUsage = id => state.get(id) || null;
/** The 6 months shown (the current and the previous 5 months, in the spindle of the one who sees) and the moment of beginning. */
export function usageWindow(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  return {start, since: start.toISOString(), months: Array.from({length: 6}, (_, i) => (start.getMonth() + i) % 12)};
}
/** Executions per month from the window, by the date they were applied. */
export function monthlyCounts(items, window) {
  const bars = window.months.map(() => 0);
  for (const item of items) {
    const at = new Date(item.appliedAt), index = (at.getFullYear() - window.start.getFullYear()) * 12 + at.getMonth() - window.start.getMonth();
    if (index >= 0 && index < bars.length) bars[index]++;
  }
  return bars;
}
export async function loadTypeUsage(id, signal) {
  const window = usageWindow(), entry = {status: 'loading', months: window.months, bars: null};
  state.set(id, entry);
  try {
    const items = await allActionPages(args => actionsApi.executions({...args, type: id, since: window.since}), signal);
    if (signal?.aborted || state.get(id) !== entry) return;
    Object.assign(entry, {status: 'ready', bars: monthlyCounts(items, window)});
  } catch {
    if (!signal?.aborted && state.get(id) === entry) entry.status = 'error';
  }
}

const CONSUMERS = ['action', 'function', 'app', 'dashboard', 'analysis', 'automation'];

/** Resources that depend directly on type (actions, functions, applications, panels, analysis and automations), without repeating. */
export function typeConsumers(graph, typeId) {
  const byId = new Map((graph?.nodes ?? []).map(n => [n.id, n])), seen = new Set(), out = [];
  for (const e of graph?.edges ?? []) {
    if (e.relation !== 'dependency') continue;
    const from = byId.get(e.from), to = byId.get(e.to);
    if (from?.kind !== 'type' || from.resourceId !== typeId || !to || !CONSUMERS.includes(to.kind)) continue;
    const key = `${to.kind}:${to.resourceId}`;
    if (seen.has(key)) continue;
    seen.add(key); out.push(to);
  }
  return out.sort((a, b) => CONSUMERS.indexOf(a.kind) - CONSUMERS.indexOf(b.kind) || a.name.localeCompare(b.name));
}

/** Automations that observe objects of the type (passed included; archived are left out, as in the Automate list). */
export const typeAutomations = (items, typeId) => (items ?? []).filter(a => !a.archived && a.condition?.kind === 'objects' && a.condition.typeId === typeId);
