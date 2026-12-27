import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { AppWidgetReadRequest, AppWidgetRunRequest, AppWidgetRun, DashboardWidgetPage } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { get, load } from './documents.ts';
import { invalid, parametersForFilters, project } from './model.ts';
import type { Runtime, Context } from './runtime.ts';

const deniedQuery = () => new Denied(403, 'forbidden', [{ field: 'widget.query', reason: 'denied' }]);
// Recycle Bin widget query or deleted for good: the owner and the person who deleted it receive the reason (the rule of execution of the query); the others follow with the 403 always.
async function unreadableQuery(rt: Runtime, s: TenantSession, i: ResolvedIdentity, queryId: string): Promise<Denied> {
  const removed = await rt.queries.removedFor(s, i.principal.workspaceId, queryId, i.principal.subjectId);
  if (removed === 'trash') return new Denied(409, 'query_in_trash', [{ field: 'widget.query', reason: 'conflict' }]);
  if (removed === 'gone') return new Denied(404, 'not_found', [{ field: 'widget.query', reason: 'invalid' }]);
  return deniedQuery();
}
async function selected(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, widgetId: string, version: string, ctx: Context) {
  const doc = await get(rt, s, i, id, version, ctx);
  if (doc instanceof Denied) return doc;
  const widget = doc.pages.flatMap(p => p.widgets).find(w => w.id === widgetId);
  if (!widget) return hidden();
  // Textpad has no query, no result, no run.
  if (widget.kind === 'text') throw invalid('widgetId');
  const query = await rt.queries.get(s, i, widget.query.id, widget.query.version, ctx);
  if (query instanceof Denied) return unreadableQuery(rt, s, i, widget.query.id);
  // Only semantic query needs to preserve the 404 opaque metric view
  // guard. The other widgets keep historical mapping to 403.
  const metricQuery = /\bMEASURE\s*\(/iu.test(query.sql);
  // Each global filter needs to match a bind declared in the fixed version of
  // the query; there is never SQL interpolation or silently ignored parameter.
  // Global filter only applies to widgets whose query declares the bind; the others explicitly ignore it (DAT-55 revision).
  const applicable = new Set<string>();
  for (const filter of doc.filters ?? []) {
    const column = query.parameters.schema.columns.find(item => item.name === filter.column);
    if (!column) continue;
    if (column.type !== filter.type) throw new Refusal(422, 'capability_unsupported', [{ field: 'filters', reason: 'unsupported' }]);
    applicable.add(filter.column);
  }
  return { doc, widget, applicable, metricQuery };
}
export async function read(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, widgetId: string, body: unknown, ctx: Context): Promise<DashboardWidgetPage | Denied> {
  if (!isValid('AppWidgetReadRequest', body)) throw invalid('body');
  const request = body as AppWidgetReadRequest;
  const found = await selected(rt, s, i, id, widgetId, request.version, ctx);
  if (found instanceof Denied) return found;
  if (request.resultId === null) throw invalid('resultId');
  if (found.widget.kind === 'counter' && request.cursor !== null) throw invalid('cursor');
  // Fix aliases before requesting the page; the owner checks reader, digest, widget and receipt query.
  const page = await rt.apps.readWidget(s, i, id, widgetId, { ...request, version: found.doc.application.ref.version, ...(found.widget.kind === 'counter' ? { limit: 2, cursor: null } : {}) }, ctx);
  if (page instanceof Denied) return page.refusal.status === 404 && found.metricQuery ? page : deniedQuery();
  const projected=project(found.widget,page),cross='crossFilter'in found.widget?found.widget.crossFilter:undefined;if(cross){const filter=found.doc.filters?.find(f=>f.column===cross.filter);const column='columns'in projected?projected.columns.find(c=>c.name===cross.column):undefined;if(!filter||!column||column.type!==filter.type)throw new Refusal(422,'capability_unsupported',[{field:'widget.crossFilter',reason:'unsupported'}]);}
  return projected;
}
export async function run(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, widgetId: string, body: unknown, expected: number, key: string, ctx: Context): Promise<AppWidgetRun | Denied> {
  if (!isValid('AppWidgetRunRequest', body)) throw invalid('body');
  const request = body as AppWidgetRunRequest;
  if (!await load(s, i.principal.workspaceId, id, true)) return hidden();
  const access = await rt.apps.get(s, i, id, 'draft', ctx);
  if (access instanceof Denied) return access;
  const operation = 'dashboards.widget.run';
  const payload = digest({ ws: i.principal.workspaceId, id, widgetId, request, expected });
  const replay = await beginIdempotent<AppWidgetRun>(s, i.principal.subjectId, operation, key, payload);
  // The external receipt also passes through the widget execution owner: check
  // only the query not revalidate the metric of a run already completed.
  // In the replay the widget is solved in the version that the receipt fixed:
  // alias published can already point to a version without this widget.
  const found = await selected(rt, s, i, id, widgetId, replay.replay ? replay.replay.application.version : request.version, ctx);
  if (found instanceof Denied) return found;
  const bound = { ...request, parameters: parametersForFilters(found.doc, request.parameters, request.filterValues ?? {}, found.applicable) };
  const result = await rt.apps.runWidget(s, i, id, widgetId, bound, expected, digest({ operation, key, payload }), ctx);
  if (result instanceof Denied) {
    if (result.refusal.status === 404 && found.metricQuery) return result;
    return [403, 404].includes(result.refusal.status) ? deniedQuery() : result;
  }
  if (replay.replay) return replay.replay;
  await finishIdempotent(s, i.principal.subjectId, operation, key, payload, result);
  return result;
}
