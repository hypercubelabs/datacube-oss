// Document functions of the Workshop widgets added in DAT-128: Metric, Timeline, Map, Form and Agent chat, the Function widget (DAT-266, ONT-18)
// and the link between widgets (a widget follows the object selected in another one). Pure, like workshop-model.js; the bodies are validated against the v1 contract in the tests.
import {phrase} from '../core/i18n.js';
import {typeRef, typedValue} from './apps-bodies.js';
import {WW} from '../core/workshop-strings.js';
import {selectionName, nextWidgetId} from './workshop-model.js';

export const NEW_KINDS = Object.freeze(['metric', 'timeline', 'map', 'form', 'agent_chat', 'function']);
export const FOLLOWING_KINDS = Object.freeze(['metric', 'timeline', 'map']);
export const NUMERIC = Object.freeze(['integer', 'decimal', 'double']);
export const TIMED = Object.freeze(['date', 'timestamp']);
const LAT = /^(lat|latitude|latitude_deg)$/i, LON = /^(lon|lng|long|longitude|longitude_deg)$/i;
export const geoOf = type => {
  const nums = (type?.properties ?? []).filter(p => NUMERIC.includes(p.type)), lat = nums.find(p => LAT.test(p.name)), lon = nums.find(p => LON.test(p.name));
  return lat && lon ? {latitudeProperty: lat.name, longitudeProperty: lon.name} : null;
};
export const datedOf = type => (type?.properties ?? []).filter(p => TIMED.includes(p.type));

const withVariable = (doc, variable) => doc.variables.some(v => v.name === variable.name) ? doc.variables : [...doc.variables, variable];
// Put a widget in the document: replaces the one with the same id (editing) or appends (adding).
function put(doc, widget, variables = doc.variables) {
  const at = doc.widgets.findIndex(w => w.id === widget.id);
  return {...doc, widgets: at < 0 ? [...doc.widgets, widget] : doc.widgets.map((w, i) => i === at ? widget : w), variables};
}
const idOf = (doc, id) => id || nextWidgetId(doc.widgets);
const prior = (doc, id) => doc.widgets.find(w => w.id === id);
// Filter widgets of the same type already in the page: a new widget starts to follow them, like the chart does.
const filterBindingsFor = (doc, type) => doc.variables.filter(v => v.kind === 'filter').map(v => ({v, w: doc.widgets.find(w => w.kind === 'filter' && w.variable === v.name && w.query.type.id === type.id)})).filter(x => x.w).map(x => ({property: x.w.property, operator: 'eq', variable: x.v.name})).slice(0, 4);
const keepLinks = (doc, id, type) => {
  const old = prior(doc, id), out = {}, fb = old ? old.filterBindings : filterBindingsFor(doc, type);
  if (fb?.length) out.filterBindings = fb;
  if (old?.selectionBindings?.length) out.selectionBindings = old.selectionBindings;
  return out;
};
const known = (type, name, label) => { if (!type.properties.some(p => p.name === name)) throw new Error(label); };

export function addMetric(doc, type, {id, title, op = 'count', property} = {}) {
  if (!type) throw new Error(WW.errors.pickType);
  if (op !== 'count' || property) {
    known(type, property, WW.errors.pickProperty);
    if (['sum', 'avg'].includes(op) && !NUMERIC.includes(type.properties.find(x => x.name === property).type)) throw new Error(WW.errors.needNumber);
  }
  const wid = idOf(doc, id);
  const widget = {id: wid, title: title || `${WW.ops.find(o => o[0] === op)?.[1] ?? op} · ${type.displayName || type.id}`, kind: 'metric', query: {type: typeRef(type), filters: []}, op, ...(op === 'count' && !property ? {} : {property}), ...keepLinks(doc, wid, type)};
  return put(doc, widget);
}
function selecting(doc, type, publish, id) {
  if (!publish) return {variables: doc.variables, extra: {}};
  const name = prior(doc, id)?.selectionVariable ?? selectionName(type);
  return {variables: withVariable(doc, {name, kind: 'selection', objectType: typeRef(type)}), extra: {selectionVariable: name}};
}
export function addTimeline(doc, type, {id, title, property, labelProperty, direction = 'asc', publish = true} = {}) {
  if (!type) throw new Error(WW.errors.pickType);
  if (!property || !TIMED.includes(type.properties.find(p => p.name === property)?.type)) throw new Error(WW.errors.needDate);
  known(type, labelProperty || type.identifier, WW.errors.pickProperty);
  const wid = idOf(doc, id), {variables, extra} = selecting(doc, type, publish, id);
  const widget = {id: wid, title: title || phrase`${type.displayName || type.id} by ${property}`, kind: 'timeline', query: {type: typeRef(type), filters: []}, property, labelProperty: labelProperty || type.identifier, direction, ...keepLinks(doc, wid, type), ...extra};
  return put(doc, widget, variables);
}
export function addMap(doc, type, {id, title, labelProperty, publish = true} = {}) {
  if (!type) throw new Error(WW.errors.pickType);
  const geo = geoOf(type); if (!geo) throw new Error(WW.errors.needGeo);
  if (doc.widgets.some(w => w.kind === 'map' && w.id !== id)) throw new Error(WW.map.one);
  if (labelProperty) known(type, labelProperty, WW.errors.pickProperty);
  const wid = idOf(doc, id), {variables, extra} = selecting(doc, type, publish, id);
  const widget = {id: wid, title: title || phrase`${type.displayName || type.id} map`, kind: 'map', query: {type: typeRef(type), filters: []}, ...geo, ...(labelProperty ? {labelProperty} : {}), ...keepLinks(doc, wid, type), ...extra};
  return put(doc, widget, variables);
}
// definition: ResourceRef of the action type. selectionVariable (optional) fills the object parameter from the selection.
export function addForm(doc, type, {id, title, definition, selectionVariable = '', fields} = {}) {
  if (!definition) throw new Error(WW.errors.pickAction);
  if (!type) throw new Error(WW.errors.pickType);
  if (selectionVariable && !doc.variables.some(v => v.name === selectionVariable && v.kind === 'selection' && v.objectType.id === type.id)) throw new Error(WW.form.needSelection);
  const widget = {id: idOf(doc, id), title: title || phrase('Action form'), kind: 'form', query: {type: typeRef(type)}, definition, ...(fields?.length ? {fields: fields.slice(0, 50)} : {}), ...(selectionVariable ? {selectionVariable} : {})};
  return put(doc, widget);
}
export function addAgentChat(doc, {id, title, agentId} = {}) {
  if (!agentId) throw new Error(WW.errors.pickAgent);
  return put(doc, {id: idOf(doc, id), title: title || phrase('Agent chat'), kind: 'agent_chat', agentId});
}
// Function widget (DAT-266, ONT-18), like "Use this function" in Foundry: pins a published version; each input comes from a selection (object or object
// list of the same type), from a variable asked in the widget or another filter variable of the same type, or is fixed.
// sources[name]: {kind: 'selection', variable} | {kind: 'ask'} | {kind: 'variable', variable} | {kind: 'fixed', text}.
export const OBJECT_INPUTS = Object.freeze(['object', 'objectList']);
export const isObjectInput = p => OBJECT_INPUTS.includes(p.type);
const askName = (doc, p) => {
  const base = 'fn_' + (String(p.name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'x');
  for (let n = 0; ; n++) {
    const name = n ? `${base}_${n}` : base, found = doc.variables.find(v => v.name === name);
    if (!found || (found.kind === 'filter' && found.valueType === p.type)) return name;
  }
};
export function fixedFunctionValue(p, text) {
  if (String(text ?? '').trim() === '') throw new Error(WW.fn.needValue(p.name));
  try { return typedValue(p.type, text); } catch { throw new Error(WW.fn.badValue(p.name)); }
}
export function addFunction(doc, {id, title, fn, version, sources = {}} = {}) {
  if (!fn || !version) throw new Error(WW.errors.pickFunction);
  if (version.output?.type === 'ontologyEdits') throw new Error(WW.fn.edits);
  let variables = doc.variables;
  const input = {}, inputBindings = [];
  for (const p of version.parameters ?? []) {
    const src = sources[p.name] ?? {kind: isObjectInput(p) ? 'selection' : 'ask'};
    if (isObjectInput(p)) {
      const v = variables.find(x => x.kind === 'selection' && x.objectType.id === p.objectType && (!src.variable || x.name === src.variable));
      if (!v) throw new Error(WW.fn.needSelection(p.objectType));
      inputBindings.push({parameter: p.name, variable: v.name});
    } else if (src.kind === 'fixed') input[p.name] = fixedFunctionValue(p, src.text);
    else if (src.kind === 'variable') {
      const v = variables.find(x => x.kind === 'filter' && x.name === src.variable && x.valueType === p.type);
      if (!v) throw new Error(WW.fn.needValue(p.name));
      inputBindings.push({parameter: p.name, variable: v.name});
    } else {
      const name = askName({variables}, p);
      variables = withVariable({variables}, {name, kind: 'filter', valueType: p.type});
      inputBindings.push({parameter: p.name, variable: name});
    }
  }
  const widget = {id: idOf(doc, id), title: title || fn.displayName || fn.apiName, kind: 'function', functionId: fn.id, version: version.version, ...(Object.keys(input).length ? {input} : {}), ...(inputBindings.length ? {inputBindings} : {})};
  return put(doc, widget, variables);
}
// Where each input of a Function widget comes from, for the settings panel and the widget body.
export function functionInputs(doc, w) {
  return [...Object.entries(w.input ?? {}).map(([parameter, value]) => ({parameter, fixed: value})), ...(w.inputBindings ?? []).map(b => ({parameter: b.parameter, variable: doc.variables.find(v => v.name === b.variable) ?? {name: b.variable, kind: 'filter'}}))];
}
// Inputs whose variable has no value yet (the server answers the same list in `missing`).
export const functionMissing = (doc, w, values) => (w.inputBindings ?? []).filter(b => values?.[b.variable] === undefined || values[b.variable] === '' || values[b.variable] === null).map(b => b.parameter);
// The values a run used, to tell the viewer when the result no longer matches the inputs.
export const functionInputsKey = (w, values) => JSON.stringify((w.inputBindings ?? []).map(b => [b.parameter, values?.[b.variable] ?? null]));

// A widget follows the object selected elsewhere: its property must equal sourceProperty of that object. One link per property.
export function followSelection(doc, widgetId, {variable, property, sourceProperty}) {
  const w = prior(doc, widgetId);
  if (!w || !FOLLOWING_KINDS.includes(w.kind)) throw new Error(WW.follow.none);
  if (!doc.variables.some(x => x.name === variable && x.kind === 'selection')) throw new Error(WW.follow.missing);
  if (!property || !sourceProperty) throw new Error(WW.errors.pickProperty);
  const links = [...(w.selectionBindings ?? []).filter(b => b.property !== property), {property, variable, sourceProperty}].slice(-4);
  return put(doc, {...w, selectionBindings: links});
}
export function unfollow(doc, widgetId, property) {
  const w = prior(doc, widgetId); if (!w) return doc;
  const links = (w.selectionBindings ?? []).filter(b => b.property !== property), {selectionBindings, ...rest} = w;
  void selectionBindings;
  return put(doc, links.length ? {...rest, selectionBindings: links} : rest);
}
export const selectionsOf = doc => doc.variables.filter(v => v.kind === 'selection');
// What a widget publishes and follows, for the settings panel.
export const linksOf = w => ({publishes: w.selectionVariable ?? '', follows: (w.selectionBindings ?? []).map(b => `${b.property} = ${b.variable}.${b.sourceProperty}`), filters: (w.filterBindings ?? []).map(b => b.variable)});

// Number shown by a Metric: the exact text from the server, grouped in thousands, or a dash.
export function metricText(value) {
  if (value === null || value === undefined || value === '') return WW.metric.empty;
  const m = /^(-?)(\d+)(\.\d+)?$/.exec(String(value));
  if (!m) return String(value);
  const frac = m[3] ? m[3].replace(/0+$/, '').replace(/\.$/, '') : '';
  return `${m[1]}${m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac.slice(0, 5)}`;
}
