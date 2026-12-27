// DAT-270 (front ANL, ANL-03): Actions process over objects of a type (Vertex Process tab). Process mining as in Palantir
// Foundry: each object of the type is a case; each Action applied to it is an event, at the moment it was applied. Read the executions
// by the same port GET /v1/action-invocations?type= (item authorization: who does not read the proposal or object does not see the event), without new
// table and without copy: the model is calculated at each request.
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, assertValid } from '@datacube/contracts-ts';
import type { ActionExecution, ActionProcess } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadAction } from './definitions.ts';
import { listExecutions } from './lists.ts';
import { trail } from './runtime.ts';
import type { ActionsContext, Runtime } from './runtime.ts';

export interface ProcessQuery { type?: string; since?: string }
/** Limit of counted executions (the latest); above it the model comes out with truncated=true. */
export const PROCESS_EXECUTION_LIMIT = 500;
const VARIANT_LIMIT = 50;
const typeIdPattern = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const instant = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/;
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

interface ProcessEvent { action: string; at: number; invocation: string }

/** Pure model: events per object, in order of application (match by invocation), and process counts. */
export function processModel(type: string, since: string | null, executions: readonly ActionExecution[], truncated: boolean, names: ReadonlyMap<string, string>): ActionProcess {
  const cases = new Map<string, ProcessEvent[]>();
  for (const execution of executions) {
    const objects = new Set(execution.changes.filter(change => change.typeId === type).map(change => change.objectId));
    for (const objectId of objects) {
      const list = cases.get(objectId) ?? [];
      list.push({ action: execution.definition.id, at: Date.parse(execution.appliedAt), invocation: execution.invocation.id });
      cases.set(objectId, list);
    }
  }
  const steps = new Map<string, { events: number; cases: Set<string>; starts: number; ends: number; gap: number; gaps: number }>();
  const transitions = new Map<string, { from: string; to: string; count: number; cases: Set<string>; total: number }>();
  const variants = new Map<string, { path: string[]; cases: number; total: number }>();
  let first = Infinity, last = -Infinity, events = 0;
  for (const [objectId, list] of cases) {
    list.sort((a, b) => a.at - b.at || (a.invocation < b.invocation ? -1 : a.invocation > b.invocation ? 1 : 0));
    list.forEach((event, i) => {
      const step = steps.get(event.action) ?? { events: 0, cases: new Set<string>(), starts: 0, ends: 0, gap: 0, gaps: 0 };
      step.events++; step.cases.add(objectId); events++;
      if (i === 0) step.starts++;
      if (i === list.length - 1) step.ends++;
      const previous = list[i - 1];
      if (previous) {
        const seconds = Math.max(0, Math.round((event.at - previous.at) / 1000));
        step.gap += seconds; step.gaps++;
        const key = `${previous.action}\u0000${event.action}`;
        const t = transitions.get(key) ?? { from: previous.action, to: event.action, count: 0, cases: new Set<string>(), total: 0 };
        t.count++; t.cases.add(objectId); t.total += seconds;
        transitions.set(key, t);
      }
      steps.set(event.action, step);
      first = Math.min(first, event.at); last = Math.max(last, event.at);
    });
    const path = list.map(event => event.action), key = path.join('\u0000');
    const v = variants.get(key) ?? { path, cases: 0, total: 0 };
    v.cases++; v.total += Math.max(0, Math.round((list[list.length - 1]!.at - list[0]!.at) / 1000));
    variants.set(key, v);
  }
  const allVariants = [...variants.values()].sort((a, b) => b.cases - a.cases || a.path.length - b.path.length || a.path.join(',').localeCompare(b.path.join(',')));
  return {
    type, since, executions: executions.length, events, cases: cases.size, truncated,
    firstAt: Number.isFinite(first) ? new Date(first).toISOString() : null, lastAt: Number.isFinite(last) ? new Date(last).toISOString() : null,
    steps: [...steps.entries()].sort((a, b) => b[1].events - a[1].events || a[0].localeCompare(b[0])).map(([action, s]) => ({ action, name: names.get(action) ?? action, events: s.events, cases: s.cases.size, starts: s.starts, ends: s.ends, avgSecondsFromPrevious: s.gaps ? Math.round(s.gap / s.gaps) : null })),
    transitions: [...transitions.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)).map(t => ({ from: t.from, to: t.to, count: t.count, cases: t.cases.size, avgSeconds: Math.round(t.total / t.count) })),
    variants: allVariants.slice(0, VARIANT_LIMIT).map(v => ({ path: v.path, cases: v.cases, avgSeconds: Math.round(v.total / v.cases) })),
    variantCount: allVariants.length,
  };
}

/** GET /v1/action-process?type=&since=: requires reading the type (if not 404); then only the executions that the reader can see enter. */
export async function actionProcess(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: ProcessQuery, context: ActionsContext): Promise<ActionProcess | Denied> {
  if (typeof query.type !== 'string' || !typeIdPattern.test(query.type)) throw invalid('type');
  if (query.since !== undefined && (!instant.test(query.since) || !Number.isFinite(Date.parse(query.since)))) throw invalid('since');
  const type = await rt.ontology.getTypeVersion(session, identity, query.type, 'current', trail(context));
  if (type instanceof Denied) return hidden();
  const executions: ActionExecution[] = [];
  let cursor: string | undefined, truncated = false;
  for (;;) {
    const page = await listExecutions(rt, session, identity, { type: query.type, ...(query.since ? { since: query.since } : {}), limit: 100, ...(cursor ? { cursor } : {}) }, context);
    if (page instanceof Denied) return page;
    executions.push(...page.items);
    if (!page.nextCursor) break;
    if (executions.length >= PROCESS_EXECUTION_LIMIT) { truncated = true; break; }
    cursor = page.nextCursor;
  }
  const names = new Map<string, string>();
  for (const id of new Set(executions.map(e => e.definition.id))) {
    const row = await loadAction(session, identity.principal.workspaceId, id);
    const spec = row?.spec as { displayName?: unknown } | undefined;
    if (typeof spec?.displayName === 'string' && spec.displayName.trim()) names.set(id, spec.displayName.trim().slice(0, 256));
  }
  return assertValid<ActionProcess>('ActionProcess', processModel(query.type, query.since ?? null, executions.slice(0, PROCESS_EXECUTION_LIMIT), truncated, names));
}
