// The document of a Workshop application (widgets, variables, one page) and the ephemeral state a viewer sends with each read.
// Pure functions: the editor changes a copy, the body goes to POST /v1/apps (or .../draft) and is validated against AppDraftRequest in the tests.
import {phrase} from '../core/i18n.js';
import {appBody, typedValue, typeRef} from './apps-bodies.js';

import {WW} from '../core/workshop-strings.js';
export const KIND_LABEL = Object.freeze({object_table: phrase('Object table'), property: phrase('Property'), filter: phrase('Filter'), chart: phrase('Chart'), action_button: phrase('Action button'), quiver_dashboard: phrase('Quiver dashboard'), ...WW.kinds});
export const FILTER_TYPES = Object.freeze(['string', 'integer', 'decimal', 'boolean', 'timestamp', 'date']);
const safe = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'x';
export const selectionName = type => 'selected_' + safe(type.id);
export const filterName = property => 'filter_' + safe(property);
export const nextWidgetId = widgets => { for (let n = 1; ; n++) if (!widgets.some(w => w.id === 'w' + n)) return 'w' + n; };

export const emptyDoc = title => ({title, widgets: [], variables: []});
const withVariable = (doc, variable) => doc.variables.some(v => v.name === variable.name) ? doc.variables : [...doc.variables, variable];
const baseQuery = (type, filters = []) => ({type: typeRef(type), filters});
const orderBy = type => [{property: type.identifier, direction: 'asc'}];

export function addObjectTable(doc, type, {title, select} = {}) {
  const name = selectionName(type), id = nextWidgetId(doc.widgets);
  const widget = {id, title: title || type.displayName || type.id, kind: 'object_table', query: {type: typeRef(type), filters: [], select: select?.length ? select : type.properties.map(p => p.name), orderBy: orderBy(type), cursor: null, limit: 50}, selectionVariable: name};
  return {...doc, widgets: [...doc.widgets, widget], variables: withVariable(doc, {name, kind: 'selection', objectType: typeRef(type)})};
}
// A filter widget over one property; tables and charts of the same type start to follow it.
export function addFilter(doc, type, property, title) {
  const prop = type.properties.find(p => p.name === property);
  if (!prop || !FILTER_TYPES.includes(prop.type)) throw new Error(phrase('This property cannot be used as a filter.'));
  const name = filterName(property), id = nextWidgetId(doc.widgets);
  const binding = {property, operator: 'eq', variable: name};
  const follow = w => ['object_table', 'chart', 'metric', 'timeline', 'map'].includes(w.kind) && w.query.type.id === type.id && !(w.filterBindings ?? []).some(b => b.variable === name) && (w.filterBindings ?? []).length < 8 ? {...w, filterBindings: [...(w.filterBindings ?? []), binding]} : w;
  const widget = {id, title: title || property, kind: 'filter', query: baseQuery(type), property, variable: name};
  return {...doc, widgets: [...doc.widgets.map(follow), widget], variables: withVariable(doc, {name, kind: 'filter', valueType: prop.type})};
}
export function addChart(doc, type, property, {title, chartType = 'bar'} = {}) {
  if (!type.properties.some(p => p.name === property)) throw new Error(phrase('Choose a property.'));
  const id = nextWidgetId(doc.widgets), bindings = doc.variables.filter(v => v.kind === 'filter').map(v => ({v, w: doc.widgets.find(w => w.kind === 'filter' && w.variable === v.name && w.query.type.id === type.id)})).filter(x => x.w).map(x => ({property: x.w.property, operator: 'eq', variable: x.v.name})).slice(0, 8);
  const widget = {id, title: title || phrase`${type.displayName || type.id} by ${property}`, kind: 'chart', query: baseQuery(type), property, chartType, ...(bindings.length ? {filterBindings: bindings} : {})};
  return {...doc, widgets: [...doc.widgets, widget]};
}
export function addProperty(doc, selectionVariable, property, title) {
  const variable = doc.variables.find(v => v.name === selectionVariable && v.kind === 'selection');
  if (!variable) throw new Error(phrase('Choose a selection to read from.'));
  const id = nextWidgetId(doc.widgets);
  return {...doc, widgets: [...doc.widgets, {id, title: title || property, kind: 'property', query: {type: variable.objectType}, property, selectionVariable}]};
}
// definition: ResourceRef of the action type; bindings: [{parameter, variable}] from the selection; input: ParameterValues fixed by the builder.
export function addActionButton(doc, {title, definition, selectionVariable, bindings = [], input = {}}) {
  const variable = doc.variables.find(v => v.name === selectionVariable && v.kind === 'selection');
  if (!variable || !definition) throw new Error(phrase('Choose an action type and a selection.'));
  const id = nextWidgetId(doc.widgets);
  return {...doc, widgets: [...doc.widgets, {id, title: title || phrase('Action'), kind: 'action_button', query: {type: variable.objectType}, definition, selectionVariable, input, inputBindings: bindings}]};
}
export function removeWidget(doc, id) {
  const widgets = doc.widgets.filter(w => w.id !== id);
  const kept = widgets.map(w => w.filterBindings ? {...w, filterBindings: w.filterBindings.filter(b => widgets.some(f => f.kind === 'filter' && f.variable === b.variable))} : w);
  // A variable nobody uses any more goes away with its last widget.
  const used = name => kept.some(w => w.variable === name || w.selectionVariable === name || (w.selectionBindings ?? []).some(b => b.variable === name) || (w.inputBindings ?? []).some(b => b.variable === name));
  return {...doc, widgets: kept, variables: doc.variables.filter(v => used(v.name))};
}
export const renameWidget = (doc, id, title) => ({...doc, widgets: doc.widgets.map(w => w.id === id ? {...w, title: String(title).trim().slice(0, 120) || w.title} : w)});

// One page, one section with every widget in order (the approved Workshop editor has a single "Page 1").
export const pagesOf = (doc, title = phrase('Page 1')) => doc.widgets.length ? [{id: 'p1', title, sections: [{id: 's1', title: phrase('Main##section'), widgets: doc.widgets.map(w => w.id).slice(0, 20)}]}] : [];
export const docBody = doc => appBody({title: doc.title, widgets: doc.widgets, pages: pagesOf(doc), variables: doc.variables});
export const docOf = version => ({title: version.application.title, widgets: structuredClone(version.widgets ?? []), variables: structuredClone(version.variables ?? [])});

// Ephemeral state of a viewer: variable name -> TypedValue. Selections hold the object id; filters hold text typed as the variable says.
export function stateOf(variables, values) {
  const state = {};
  for (const v of variables) {
    const raw = values?.[v.name];
    if (raw === undefined || raw === '' || raw === null) continue;
    state[v.name] = v.kind === 'selection' ? {type: 'string', value: String(raw)} : typedValue(v.valueType, raw);
  }
  return state;
}
