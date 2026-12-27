import { Refusal } from '@datacube/contracts-ts';
import type { AppDraftRequest, ApplicationVersion, ParameterValues, ResourceRef, WorkshopWidget } from '@datacube/contracts-ts';
import { invalid } from './model.ts';

export function isWorkshop(widget: AppDraftRequest['widgets'][number]): widget is WorkshopWidget {
  return ['object_table', 'property', 'filter', 'chart', 'action_button', 'metric', 'timeline', 'map', 'form', 'agent_chat', 'quiver_dashboard', 'function'].includes(widget.kind);
}
export function validateWorkshop(draft: AppDraftRequest, tenant: string, workspace: string): void {
  const extended = draft.pages !== undefined || draft.variables !== undefined || draft.widgets.some(isWorkshop);
  if (!extended) return;
  if (draft.kind !== 'operational') throw invalid('kind');
  if (Buffer.byteLength(JSON.stringify(draft), 'utf8') > 65536) throw invalid('body');
  const scope = (ref: ResourceRef) => { if (ref.tenantId !== tenant || ref.workspaceId !== workspace) throw new Refusal(403, 'forbidden'); };
  const variables = new Map((draft.variables ?? []).map(v => [v.name, v]));
  if (variables.size !== (draft.variables ?? []).length) throw invalid('variables');
  for (const v of variables.values()) if (v.kind === 'selection') scope(v.objectType);
  for (const w of draft.widgets) {
    if (!isWorkshop(w)) continue;
    if (w.kind === 'agent_chat') continue;
    // DAT-270 (ANL-01): The Quiver panel only points to an analysis of the same workspace; type and reading are checked for each reading.
    if (w.kind === 'quiver_dashboard') { scope(w.analysis); continue; }
    // DAT-266 (ONT-18): The Function signature is checked on admission (workshop-functions.ts); here, only declared variables and a value per parameter.
    if (w.kind === 'function') {
      const parameters = new Set(Object.keys(w.input ?? {}));
      for (const b of w.inputBindings ?? []) {
        if (!variables.has(b.variable) || parameters.has(b.parameter)) throw invalid('inputBindings');
        parameters.add(b.parameter);
      }
      continue;
    }
    if ('selectionVariable' in w && w.selectionVariable !== undefined) {
      const v = variables.get(w.selectionVariable);
      if (v?.kind !== 'selection' || v.objectType.id !== w.query.type.id) throw invalid('selectionVariable');
    }
    if ('filterBindings' in w) {
      if ((w.filterBindings?.length ?? 0) + ('selectionBindings' in w ? w.selectionBindings?.length ?? 0 : 0) + w.query.filters.length > 8) throw invalid('filterBindings');
      for (const b of w.filterBindings ?? []) if (variables.get(b.variable)?.kind !== 'filter') throw invalid('filterBindings');
    }
    if ('selectionBindings' in w) for (const b of w.selectionBindings ?? []) {
      const v = variables.get(b.variable);
      if (v?.kind !== 'selection') throw invalid('selectionBindings');
      scope(v.objectType);
    }
    if (w.kind === 'metric' && w.op !== 'count' && !w.property) throw invalid('property');
    if (w.kind === 'form') {
      scope(w.definition);
      const parameters = new Set<string>();
      for (const b of w.inputBindings ?? []) {
        if (!variables.has(b.variable) || parameters.has(b.parameter)) throw invalid('inputBindings');
        parameters.add(b.parameter);
      }
    }
    if (w.kind === 'filter' && variables.get(w.variable)?.kind !== 'filter') throw invalid('variable');
    if (w.kind === 'action_button') {
      scope(w.definition);
      const parameters = new Set(Object.keys(w.input));
      for (const b of w.inputBindings) {
        if (!variables.has(b.variable) || parameters.has(b.parameter)) throw invalid('inputBindings');
        parameters.add(b.parameter);
      }
    }
  }
  if (draft.pages) {
    const pageIds = new Set<string>(), sectionIds = new Set<string>(), included = new Set<string>();
    const widgets = new Set(draft.widgets.map(w => w.id));
    for (const p of draft.pages) {
      if (pageIds.has(p.id)) throw invalid('pages');
      pageIds.add(p.id);
      for (const section of p.sections) {
        if (sectionIds.has(section.id)) throw invalid('sections');
        sectionIds.add(section.id);
        for (const id of section.widgets) {
          if (!widgets.has(id) || included.has(id)) throw invalid('sections');
          included.add(id);
        }
      }
    }
    if (included.size !== widgets.size) throw invalid('pages');
  }
}

/** Ephemeral status: only declared names and values of the declared type; it is never recorded in the document. */
export function validateState(doc: ApplicationVersion, state: ParameterValues = {}): ParameterValues {
  if (Buffer.byteLength(JSON.stringify(state), 'utf8') > 16384) throw invalid('state');
  const variables = new Map((doc.variables ?? []).map(v => [v.name, v]));
  for (const [name, value] of Object.entries(state)) {
    const variable = variables.get(name);
    if (!variable) throw invalid('state');
    if (value.type === 'null') continue;
    if (variable.kind === 'selection') {
      if (value.type !== 'string' || !value.value.startsWith(`${variable.objectType.id}:`) || value.value.length > 128) throw invalid('state');
    } else if (variable.valueType !== value.type) throw invalid('state');
  }
  return state;
}
