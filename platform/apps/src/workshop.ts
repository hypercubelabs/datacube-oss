import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { AppWidgetReadRequest, ObjectQuery, ParameterValues, WorkshopProposalRequest, WorkshopWidget, WorkshopWidgetPage } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { get as getApp } from './documents.ts';
import { invalid, requireRevision } from './model.ts';
import { access, audit } from './runtime.ts';
import type { Context, Runtime } from './runtime.ts';
import { selected } from './widgets.ts';
import { validateState } from './workshop-model.ts';
import { readFunctionWidget } from './workshop-functions.ts';
const valueOf = (state: ParameterValues, name: string) => Object.hasOwn(state, name) ? state[name] : undefined;

function boundFilters(widget: WorkshopWidget, state: ParameterValues): ObjectQuery['filters'] {
  const filters = 'query' in widget && 'filters' in widget.query ? [...widget.query.filters] : [];
  if ('filterBindings' in widget) for (const binding of widget.filterBindings ?? []) {
    const value = valueOf(state, binding.variable);
    if (value && value.type !== 'null') filters.push({ property: binding.property, operator: binding.operator, value });
  }
  return filters;
}
/** Filters that the object selected in another widget imposes (DAT-128): property = sourceProperty of the object, handles the identity of the one who sees. */
async function followed(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, widget: WorkshopWidget, state: ParameterValues, ctx: Context): Promise<ObjectQuery['filters'] | Denied> {
  const out: ObjectQuery['filters'] = [];
  if (!('selectionBindings' in widget)) return out;
  for (const binding of widget.selectionBindings ?? []) {
    const value = valueOf(state, binding.variable);
    if (!value || value.type === 'null') continue;
    if (value.type !== 'string') throw invalid('state');
    if (!rt.workshopOntology) throw new Refusal(503, 'dependency_unavailable');
    const record = await rt.workshopOntology.getObject(s, identity, value.value, ctx);
    if (record instanceof Denied) return record;
    if (!Object.hasOwn(record.properties, binding.sourceProperty)) return hidden();
    out.push({ property: binding.property, operator: 'eq', value: record.properties[binding.sourceProperty]! });
  }
  return out;
}
async function selection(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, widget: Extract<WorkshopWidget, { kind: 'property' | 'action_button' }>, state: ParameterValues, ctx: Context) {
  if (!rt.workshopOntology) throw new Refusal(503, 'dependency_unavailable');
  const value = valueOf(state, widget.selectionVariable);
  if (!value || value.type === 'null') return null;
  if (value.type !== 'string') throw invalid('state');
  const record = await rt.workshopOntology.getObject(s, identity, value.value, ctx);
  if (record instanceof Denied) return record;
  if (record.object.typeId !== widget.query.type.id) return hidden();
  return record;
}

export async function readWorkshopWidget(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, widget: WorkshopWidget, request: AppWidgetReadRequest, ctx: Context): Promise<WorkshopWidgetPage | Denied> {
  // DAT-266 (ONT-18): In the Function widget, resultId is the execution requested by those who see it.
  if (widget.kind === 'function') return readFunctionWidget(rt, s, identity, widget, request, ctx);
  if (request.resultId !== null) throw invalid('resultId');
  const state = request.state ?? {};
  const widgetId = widget.id;
  if (widget.kind === 'object_table') {
    const query = { ...widget.query, filters: boundFilters(widget, state), cursor: request.cursor, limit: request.limit };
    const page = await rt.ontology.queryObjects(s, identity, query, ctx);
    if (page instanceof Denied) return page;
    const count = await rt.ontology.countObjects(s, identity, { type: query.type, filters: query.filters }, ctx);
    if (count instanceof Denied) return count;
    return assertValid('WorkshopWidgetPage', { kind: widget.kind, widgetId, items: page.items, nextCursor: page.page.nextCursor, count: count.count, policyVersion: page.policyVersion });
  }
  if (request.cursor !== null) throw invalid('cursor');
  if (widget.kind === 'agent_chat') return assertValid('WorkshopWidgetPage', { kind: 'agent_chat', widgetId, agentId: widget.agentId });
  if (widget.kind === 'quiver_dashboard') {
    // DAT-270 (ANL-01): Anyone who sees needs to read the analysis (the same GET /v1/analyses/{id} rule); reading the module does not grant the analysis.
    // Returns only the configuration of the published cards: each card is then calculated by the routes of ontology, with the identity of the one who sees.
    const analysis = await getApp(rt, s, identity, widget.analysis.id, widget.analysis.version, ctx);
    if (analysis instanceof Denied) return analysis;
    if (analysis.application.kind !== 'analysis') return hidden();
    return assertValid('WorkshopWidgetPage', { kind: 'quiver_dashboard', widgetId, analysis: analysis.application.ref, title: analysis.application.title, cards: analysis.cards ?? [] });
  }
  if (widget.kind === 'metric' || widget.kind === 'timeline' || widget.kind === 'map') {
    const extra = await followed(rt, s, identity, widget, state, ctx);
    if (extra instanceof Denied) return extra;
    const filters = [...boundFilters(widget, state), ...extra];
    if (filters.length > 8) throw invalid('filterBindings');
    if (widget.kind === 'timeline') {
      const query = { type: widget.query.type, filters, select: [widget.property, widget.labelProperty], orderBy: [{ property: widget.property, direction: widget.direction }], cursor: null, limit: Math.min(request.limit, 100) };
      const page = await rt.ontology.queryObjects(s, identity, query, ctx);
      if (page instanceof Denied) return page;
      const count = await rt.ontology.countObjects(s, identity, { type: query.type, filters }, ctx);
      if (count instanceof Denied) return count;
      return assertValid('WorkshopWidgetPage', { kind: 'timeline', widgetId, items: page.items, count: count.count, policyVersion: page.policyVersion });
    }
    if (!rt.workshopOntology) throw new Refusal(503, 'dependency_unavailable');
    if (widget.kind === 'metric') {
      const measure = widget.op === 'count' && !widget.property ? { op: 'count' } : { op: widget.op, property: widget.property };
      const result = await rt.workshopOntology.aggregateObjects(s, identity, { type: widget.query.type, filters, measures: [measure], groupBy: [], limit: 1 }, ctx);
      if (result instanceof Denied) return result;
      return assertValid('WorkshopWidgetPage', { kind: 'metric', widgetId, op: widget.op, property: widget.property ?? null, value: result.groups[0]?.values[0] ?? null, exact: true });
    }
    const select = [...new Set([widget.labelProperty ?? widget.latitudeProperty, widget.latitudeProperty, widget.longitudeProperty])];
    const geo = await rt.workshopOntology.geoObjects(s, identity, { type: widget.query.type, filters, latitudeProperty: widget.latitudeProperty, longitudeProperty: widget.longitudeProperty, bounds: { west: -180, south: -90, east: 180, north: 90 }, limit: Math.min(request.limit * 5, 500), cursor: null, select }, ctx);
    if (geo instanceof Denied) return geo;
    return assertValid('WorkshopWidgetPage', { kind: 'map', widgetId, features: geo.features, matchedCount: geo.matchedCount, partial: geo.nextCursor != null });
  }
  if (widget.kind === 'filter' || widget.kind === 'chart') {
    if (!rt.workshopOntology) throw new Refusal(503, 'dependency_unavailable');
    const values = await rt.workshopOntology.facetObjects(s, identity, { type: widget.query.type, filters: boundFilters(widget, state), property: widget.property, limit: request.limit }, ctx);
    if (values instanceof Denied) return values;
    return assertValid('WorkshopWidgetPage', { kind: widget.kind, widgetId, ...values });
  }
  if (widget.kind === 'property') {
    const record = await selection(rt, s, identity, widget, state, ctx);
    if (record instanceof Denied) return record;
    if (record && !Object.hasOwn(record.properties, widget.property)) return hidden();
    return assertValid('WorkshopWidgetPage', { kind: widget.kind, widgetId, object: record?.object ?? null, value: record?.properties[widget.property] ?? null });
  }
  if (!rt.actions) throw new Refusal(503, 'dependency_unavailable');
  const definition = await rt.actions.getDefinition(s, identity, widget.definition.id, ctx);
  if (definition instanceof Denied) return definition;
  if (widget.kind === 'form') return assertValid('WorkshopWidgetPage', { kind: 'form', widgetId, definition: widget.definition, proposalOnly: true });
  return assertValid('WorkshopWidgetPage', { kind: 'action_button', widgetId, definition: widget.definition, proposalOnly: true });
}

/** The only change allowed by a button is the public bid door. */
export async function proposeWidget(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, widgetId: string, body: unknown, expected: number, key: string, ctx: Context) {
  if (!isValid('WorkshopProposalRequest', body)) throw invalid('body');
  if (!rt.actions) throw new Refusal(503, 'dependency_unavailable');
  const request = body as WorkshopProposalRequest;
  const allowed = await access(rt, s, identity, id, 'read', ctx);
  if (allowed instanceof Denied) return allowed;
  const operation = 'apps.widget.propose';
  const payload = digest({ ws: identity.principal.workspaceId, id, widgetId, request, expected });
  // The Apps ledger only saves the reference; in the replay Actions reviles reading and returns the current state.
  const replay = await beginIdempotent<{ proposalId: string }>(s, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) return rt.actions.getProposal(s, identity, replay.replay.proposalId, ctx);
  const found = await selected(rt, s, identity, id, widgetId, request.version, ctx, true);
  if (found instanceof Denied) return found;
  const { doc, widget, decision } = found;
  if (widget.kind !== 'action_button') throw invalid('widgetId');
  requireRevision(doc.application.revision, expected);
  const state = validateState(doc, request.state);
  const record = await selection(rt, s, identity, widget, state, ctx);
  if (record instanceof Denied) return record;
  if (!record) throw invalid('state');
  const input = { ...widget.input };
  for (const binding of widget.inputBindings) {
    const value = valueOf(state, binding.variable);
    if (!value || value.type === 'null') throw invalid('state');
    input[binding.parameter] = value;
  }
  const proposal = await rt.actions.createProposal(s, identity, { definition: widget.definition, input, readSet: [record.object] }, digest({ operation, key, payload }), ctx);
  if (proposal instanceof Denied) return proposal;
  await audit(s, identity, id, operation, decision.policyVersion, ctx, { widgetId, proposalId: proposal.value.ref.id, document: doc.application.documentDigest });
  await finishIdempotent(s, identity.principal.subjectId, operation, key, payload, { proposalId: proposal.value.ref.id });
  return proposal;
}
