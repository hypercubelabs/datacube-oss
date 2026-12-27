import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { AppDraftRequest, ApplicationVersion, DashboardDraftRequest, DashboardVersion, DashboardWidget, DashboardWidgetPage, AppWidgetPage, ParameterValues } from '@datacube/contracts-ts';

export const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
export const conflict = () => new Refusal(409, 'revision_conflict');
export const permission = () => new Refusal(403, 'forbidden', [{ field: 'widget.query', reason: 'denied' }]);
type QueryWidget = Exclude<DashboardWidget, { kind: 'text' }>;
type TextWidget = Extract<DashboardWidget, { kind: 'text' }>;
/** Query widgets save only position/map (query and title come from the binding of the app); text is whole guarded, because it has no binding. */
export type LayoutPage = { id: string; title: string; widgets: Array<Omit<QueryWidget, 'query' | 'title'> | TextWidget> };
export type Layout = { pages: LayoutPage[]; filters: NonNullable<DashboardDraftRequest['filters']>; datasets?: NonNullable<DashboardDraftRequest['datasets']> };

/** Reading compatible with DAT-60 documents, whose layout was the array of pages. */
export function normalizedLayout(value: Layout | LayoutPage[]): Layout {
  return Array.isArray(value) ? { pages: value, filters: [] } : { pages: value.pages, filters: value.filters ?? [], ...(value.datasets?.length ? { datasets: value.datasets } : {}) };
}

export function validateDraft(body: unknown, tenant: string, workspace: string, allowParent = false): DashboardDraftRequest {
  if (!isValid('DashboardDraftRequest', body) || JSON.stringify(body).includes('\\u0000')) throw invalid('body');
  const draft = body as DashboardDraftRequest;
  if (draft.parentId !== undefined && !allowParent) throw invalid('parentId');
  const pages = new Set<string>(); const widgets = new Set<string>();
  const filters = new Set<string>();
  for (const filter of draft.filters ?? []) {
    if (filters.has(filter.column) || filter.default.type !== filter.type) throw invalid('filters');
    filters.add(filter.column);
  }
  // Datasets from the Data tab: queries from the same workspace, once each (the fixed version is the one that the dashboard uses).
  const datasets = new Set<string>();
  for (const dataset of draft.datasets ?? []) {
    if (dataset.tenantId !== tenant || dataset.workspaceId !== workspace) throw new Refusal(403, 'forbidden');
    if (datasets.has(dataset.id)) throw invalid('datasets');
    datasets.add(dataset.id);
  }
  for (const page of draft.pages) {
    if (pages.has(page.id)) throw invalid('pages.id');
    pages.add(page.id);
    for (const widget of page.widgets) {
      if (widgets.has(widget.id)) throw invalid('widgets.id');
      widgets.add(widget.id);
      if (widget.kind === 'text') continue;
      if (widget.query.tenantId !== tenant || widget.query.workspaceId !== workspace) throw new Refusal(403, 'forbidden');
      const names = widget.kind === 'table' ? widget.mapping.columns : widget.kind==='counter'||widget.kind==='histogram' ? [widget.mapping.value] : [widget.mapping.x, ...widget.mapping.y];
      if (new Set(names).size !== names.length) throw invalid('widget.mapping');
      if('crossFilter'in widget&&widget.crossFilter){if(!['table','bar'].includes(widget.kind)||!filters.has(widget.crossFilter.filter)||!(widget.kind==='table'?widget.mapping.columns:[widget.mapping.x]).includes(widget.crossFilter.column))throw invalid('widget.crossFilter');}
    }
  }
  if (widgets.size > 20) throw invalid('widgets');
  return draft;
}
export function applicationDraft(draft: DashboardDraftRequest): AppDraftRequest {
  return { kind: 'dashboard', title: draft.title, widgets: draft.pages.flatMap(p => p.widgets.flatMap(w => w.kind === 'text' ? [] : [{ id: w.id, title: w.title, kind: 'saved_query_result' as const, query: w.query }])) };
}
export function layoutOf(draft: DashboardDraftRequest): Layout {
  return { filters: draft.filters ?? [], ...(draft.datasets?.length ? { datasets: draft.datasets } : {}), pages: draft.pages.map(p => ({ id: p.id, title: p.title, widgets: p.widgets.map(w => { if (w.kind === 'text') return w; const { query, title, ...rest } = w; return rest; }) })) };
}
export function document(app: ApplicationVersion, layout: Layout): DashboardVersion {
  if (app.application.kind !== 'dashboard') throw conflict();
  const found = new Set<string>(), texts = new Set<string>();
  const pages = layout.pages.map(p => ({ ...p, widgets: p.widgets.map(w => {
    if (w.kind === 'text') {
      if (texts.has(w.id) || app.widgets.some(a => a.id === w.id)) throw conflict();
      texts.add(w.id);
      return w as DashboardWidget;
    }
    const binding = app.widgets.find(a => a.id === w.id);
    if (!binding || binding.kind !== 'saved_query_result' || found.has(w.id)) throw conflict();
    found.add(w.id);
    return { ...w, title: binding.title, query: binding.query } as DashboardWidget;
  }) }));
  if (found.size !== app.widgets.length) throw conflict();
  // Without datasets, the content (and digest) is the same as before the Data tab.
  const datasets = layout.datasets?.length ? { datasets: layout.datasets } : {};
  const content = layout.filters.length ? { application: app.application.documentDigest, pages, filters: layout.filters, ...datasets } : { application: app.application.documentDigest, pages, ...datasets };
  return assertValid<DashboardVersion>('DashboardVersion', { application: app.application, pages, filters: layout.filters, ...datasets, documentDigest: digest(content) });
}

/** Only values explicitly declared by the dashboard can replace the patterns. */
export function parametersForFilters(dashboard: DashboardVersion, supplied: ParameterValues, filterValues: ParameterValues = {}, applicable?: ReadonlySet<string>): ParameterValues {
  const allowed = new Map((dashboard.filters ?? []).map(filter => [filter.column, filter]));
  const result: ParameterValues = {};
  const put = (name: string, value: ParameterValues[string]) => Object.defineProperty(result, name, {value, enumerable:true, configurable:true, writable:true});
  for (const [column, filter] of allowed) if (!applicable || applicable.has(column)) put(column, filter.default);
  for (const [column, value] of Object.entries(filterValues)) {
    const filter = allowed.get(column);
    if (!filter || value.type !== filter.type) throw invalid('parameters');
    if (!applicable || applicable.has(column)) put(column, value);
  }
  for (const [column, value] of Object.entries(supplied)) {
    if (allowed.has(column)) throw invalid('parameters');
    put(column, value);
  }
  return result;
}

/** Only projects columns that the output owner has already authorized; it does not aggregate or convert numerical values into double. */
export function project(widget: QueryWidget, result: AppWidgetPage): DashboardWidgetPage {
  if (result.kind !== 'saved_query_result') throw conflict();
  const badMapping = () => new Refusal(422, 'invalid_schema', [{ field: 'widget.mapping', reason: 'invalid' }]);
  const names = widget.kind === 'table' ? widget.mapping.columns : widget.kind==='counter'||widget.kind==='histogram' ? [widget.mapping.value] : [widget.mapping.x, ...widget.mapping.y];
  const indices = names.map(name => result.schema.columns.findIndex(c => c.name === name));
  if (indices.some(n => n < 0)) throw badMapping();
  const numeric = widget.kind === 'counter'||widget.kind==='histogram' ? indices : widget.kind === 'table' ? [] : widget.kind==='scatter'?indices:indices.slice(1);
  if (numeric.some(n => !['integer', 'decimal','double'].includes(result.schema.columns[n]!.type))) throw badMapping();
  const common = { widgetId: widget.id, expiresAt: result.expiresAt, policyVersion: result.policyVersion };
  if (widget.kind === 'counter') {
    if (result.items.length !== 1 || result.nextCursor !== null) throw badMapping();
    const value = result.items[0]![indices[0]!]!;
    if (!['integer', 'decimal','double'].includes(value.type)) throw badMapping();
    return assertValid<DashboardWidgetPage>('DashboardWidgetPage', { ...common, kind: 'counter', value, nextCursor: null });
  }
  return assertValid<DashboardWidgetPage>('DashboardWidgetPage', { ...common, kind: widget.kind, columns: indices.map(n => result.schema.columns[n]!), items: result.items.map(row => indices.map(n => row[n]!)), nextCursor: result.nextCursor });
}
