import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { AppWidgetPage, AppWidgetReadRequest, AppWidgetRun, AppWidgetRunRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { document } from './documents.ts';
import { invalid, load, requireRevision } from './model.ts';
import { access, audit } from './runtime.ts';
import type { Context, Runtime } from './runtime.ts';
import { isWorkshop, validateState } from './workshop-model.ts';
import { readWorkshopWidget } from './workshop.ts';

export async function selected(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, widgetId: string, selector: string, ctx: Context, lock = false) {
  const decision = await access(rt, s, identity, id, 'read', ctx);
  if (decision instanceof Denied) return decision;
  if (lock && !await load(s, identity.principal.workspaceId, id, true)) return hidden();
  const doc = await document(s, identity.principal.workspaceId, id, selector);
  if (doc instanceof Denied) return doc;
  const widget = doc.widgets.find(w => w.id === widgetId);
  return widget ? { doc, widget, decision } : hidden();
}

/** Only public doors of the owners, always with the VIGENTE identity of the one who is seeing. */
export async function readWidget(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, widgetId: string, body: unknown, ctx: Context): Promise<AppWidgetPage | Denied> {
  if (!isValid('AppWidgetReadRequest', body)) throw invalid('body');
  const request = body as AppWidgetReadRequest;
  const found = await selected(rt, s, identity, id, widgetId, request.version, ctx);
  if (found instanceof Denied) return found;
  const { doc, widget } = found;
  validateState(doc, request.state);
  if (isWorkshop(widget)) return readWorkshopWidget(rt, s, identity, widget, request, ctx);
  if (widget.kind !== 'saved_query_result') {
    if (request.resultId !== null) throw invalid('resultId');
    const query = { ...widget.query, cursor: request.cursor, limit: request.limit };
    const page = await rt.ontology.queryObjects(s, identity, query, ctx);
    if (page instanceof Denied) return page;
    const count = await rt.ontology.countObjects(s, identity, { type: query.type, filters: query.filters }, ctx);
    if (count instanceof Denied) return count;
    // Does not use typeStatus: it is an operating port without policy. Owner calculates the freshness of each authorized object.
    return assertValid<AppWidgetPage>('AppWidgetPage', { kind: widget.kind, widgetId, items: page.items, nextCursor: page.page.nextCursor, count: count.count, policyVersion: page.policyVersion });
  }
  if (request.resultId === null) throw invalid('resultId');
  const query = await rt.queries.get(s, identity, widget.query.id, widget.query.version, ctx);
  if (query instanceof Denied) return query;
  const { rows } = await s.query<{ query_ref: typeof widget.query }>(`SELECT query_ref FROM aplicacoes.widget_runs WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND version=$4 AND document_digest=$5 AND widget_id=$6 AND subject_id=$7 AND run_id=$8`,
    [s.tenantId, identity.principal.workspaceId, id, doc.application.ref.version, doc.application.documentDigest, widgetId, identity.principal.subjectId, request.resultId]);
  if (!rows[0] || digest(rows[0].query_ref) !== digest(widget.query)) return hidden();
  const page = await rt.catalog.readResult(s, identity, request.resultId, { cursor: request.cursor ?? undefined, limit: request.limit }, ctx);
  if (page instanceof Denied) return page;
  return assertValid<AppWidgetPage>('AppWidgetPage', { kind: widget.kind, widgetId, items: page.rows, nextCursor: page.page.nextCursor, schema: page.schema, snapshot: page.snapshot, expiresAt: page.expiresAt, policyVersion: page.policyVersion });
}

export async function runWidget(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, widgetId: string, body: unknown, expected: number, key: string, ctx: Context): Promise<AppWidgetRun | Denied> {
  if (!isValid('AppWidgetRunRequest', body)) throw invalid('body');
  const request = body as AppWidgetRunRequest;
  const currentAccess = await access(rt, s, identity, id, 'read', ctx);
  if (currentAccess instanceof Denied) return currentAccess;
  // The receipt fixes document and query. Hash depends only on the original request, including whether the alias published has changed.
  const operation = 'apps.widget.run';
  const payload = digest({ ws: identity.principal.workspaceId, id, widgetId, request, expected });
  const replay = await beginIdempotent<AppWidgetRun>(s, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) {
    const prior = await rt.queries.get(s, identity, replay.replay.query.id, replay.replay.query.version, ctx);
    if (prior instanceof Denied) return prior;
    // The widget receipt is not a durable authorization. Resends through Queries port
    // with the original derivative key: it revalidates metric views, fonts and
    // the run receipt without creating duplicate execution.
    const submitted = await rt.queries.run(s, identity, {
      query: replay.replay.query,
      parameters: request.parameters,
      ...(request.inputs?.length ? { inputs: request.inputs } : {}),
      budget: request.budget,
    }, digest({ operation, key, payload }), ctx);
    if (!submitted.ok) return new Denied(submitted.refusal.status, submitted.refusal.code, submitted.refusal.details);
    return replay.replay;
  }
  // The same line locks editing/publication and admission: If-Match is not checked against an already expired copy.
  const found = await selected(rt, s, identity, id, widgetId, request.version, ctx, true);
  if (found instanceof Denied) return found;
  const { doc, widget, decision } = found;
  if (widget.kind !== 'saved_query_result') throw invalid('widgetId');
  const query = await rt.queries.get(s, identity, widget.query.id, widget.query.version, ctx);
  if (query instanceof Denied) return query;
  requireRevision(doc.application.revision, expected);
  const submitted = await rt.queries.run(s, identity, { query: widget.query, parameters: request.parameters, ...(request.inputs?.length ? { inputs: request.inputs } : {}), budget: request.budget }, digest({ operation, key, payload }), ctx);
  if (!submitted.ok) return new Denied(submitted.refusal.status, submitted.refusal.code, submitted.refusal.details);
  const result = assertValid<AppWidgetRun>('AppWidgetRun', { application: doc.application.ref, widgetId, query: widget.query, run: submitted.value.run });
  await s.query(`INSERT INTO aplicacoes.widget_runs (tenant_id,workspace_id,app_id,version,document_digest,widget_id,subject_id,run_id,query_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [s.tenantId, identity.principal.workspaceId, id, doc.application.ref.version, doc.application.documentDigest, widgetId, identity.principal.subjectId, result.run.ref.id, JSON.stringify(widget.query)]);
  await audit(s, identity, id, operation, decision.policyVersion, ctx, { widgetId, runId: result.run.ref.id, document: doc.application.documentDigest });
  await finishIdempotent(s, identity.principal.subjectId, operation, key, payload, result);
  return result;
}
