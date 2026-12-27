// Request bodies of the object analyses (Quiver, Vertex, Map) and of the Workshop applications. Pure, so tests validate them against the v1 contract.
import {phrase} from '../core/i18n.js';
const OPS = ['eq', 'lt', 'gt', 'contains'];
export const OPERATORS = Object.freeze(OPS);
export const MEASURES = Object.freeze(['count', 'sum', 'avg', 'min', 'max']);
export const INTERVALS = Object.freeze(['day', 'week', 'month', 'year']);
export const typeRef = type => {
  const r = type?.ref;
  if (!r?.id) throw new Error(phrase('Choose an object type.'));
  return {tenantId: r.tenantId, workspaceId: r.workspaceId, kind: r.kind, id: r.id, version: r.version};
};
// A value typed as the property is: the screens keep text, the server wants the type with it.
export function typedValue(propType, text) {
  const value = String(text ?? '').trim();
  switch (propType) {
    case 'integer': if (!/^-?\d{1,18}$/.test(value)) throw new Error(phrase('Enter a whole number.')); return {type: 'integer', value};
    case 'decimal': if (!/^-?\d{1,30}(\.\d{1,30})?$/.test(value)) throw new Error(phrase('Enter a number such as 12.50.')); return {type: 'decimal', value};
    case 'double': if (!/^-?\d{1,30}(\.\d{1,30})?([eE][-+]?\d{1,3})?$/.test(value)) throw new Error(phrase('Enter a number such as 12.5.')); return {type: 'double', value};
    case 'boolean': if (!/^(true|false)$/i.test(value)) throw new Error(phrase('Enter true or false.')); return {type: 'boolean', value: value.toLowerCase() === 'true'};
    case 'date': if (!/^\d{4}-\d\d-\d\d$/.test(value)) throw new Error(phrase('Enter a date as 2026-10-24.')); return {type: 'date', value};
    case 'timestamp': if (!Number.isFinite(Date.parse(value))) throw new Error(phrase('Enter a date and time.')); return {type: 'timestamp', value: new Date(value).toISOString(), timezone: 'UTC'};
    default: return {type: 'string', value};
  }
}
const propType = (type, name) => type.properties.find(p => p.name === name)?.type;
export function filterOf(type, {property, operator = 'eq', value}) {
  if (!OPS.includes(operator)) throw new Error(phrase('Choose a valid operator.'));
  if (!type.properties.some(p => p.name === property)) throw new Error(phrase('Choose a property of the type.'));
  return {property, operator, value: typedValue(operator === 'contains' ? 'string' : propType(type, property), value)};
}
const filtersOf = (type, filters, max) => (filters ?? []).filter(f => f.property).slice(0, max).map(f => filterOf(type, f));
// The server wants at least one ordering; the identifier is the stable default.
const orderOf = (type, orderBy) => (orderBy?.length ? orderBy : [{property: type.identifier, direction: 'asc'}]);
export function objectsQuery(type, {filters = [], select, orderBy, limit = 50, cursor = null} = {}) {
  return {type: typeRef(type), filters: filtersOf(type, filters, 1000), select: select?.length ? select : type.properties.map(p => p.name), orderBy: orderOf(type, orderBy), cursor, limit};
}
// The same query inside a saved card: no cursor, up to 100 rows, 8 filters at most in the other types.
export const objectsCardQuery = (type, options = {}) => ({...objectsQuery(type, options), cursor: null, limit: Math.min(100, options.limit ?? 50)});
export function aggregateQuery(type, {filters = [], measures, groupBy = [], timeSeries = null, limit} = {}) {
  const list = (measures?.length ? measures : [{op: 'count'}]).map(m => {
    if (m.op === 'count') return m.property ? {op: 'count', property: m.property} : {op: 'count'};
    if (!['sum', 'avg', 'min', 'max'].includes(m.op) || !type.properties.some(p => p.name === m.property)) throw new Error(phrase('Choose a measure and a property.'));
    return {op: m.op, property: m.property};
  });
  const body = {type: typeRef(type), filters: filtersOf(type, filters, 8), measures: list};
  const groups = (groupBy ?? []).filter(Boolean).slice(0, 2);
  if (groups.length) body.groupBy = groups;
  if (timeSeries) {
    if (!INTERVALS.includes(timeSeries.interval) || !type.properties.some(p => p.name === timeSeries.property)) throw new Error(phrase('Choose a date property and an interval.'));
    body.timeSeries = {property: timeSeries.property, interval: timeSeries.interval};
  }
  if (limit) body.limit = Math.min(1000, Math.max(1, limit));
  return body;
}
export function graphQuery({startObjectId, maxHops = 2, maxNodes = 50, relationTypes} = {}) {
  if (!startObjectId) throw new Error(phrase('Choose an object to start from.'));
  const body = {startObjectId, maxHops: Math.min(5, Math.max(1, maxHops)), maxNodes: Math.min(500, Math.max(1, maxNodes))};
  if (relationTypes?.length) body.relationTypes = relationTypes.slice(0, 20);
  return body;
}
export function pathQuery({fromObjectId, toObjectId, maxHops = 3, maxNodes = 100, relationTypes} = {}) {
  if (!fromObjectId || !toObjectId) throw new Error(phrase('Choose the two objects.'));
  const body = {fromObjectId, toObjectId, maxHops: Math.min(5, Math.max(1, maxHops)), maxNodes: Math.min(500, Math.max(1, maxNodes))};
  if (relationTypes?.length) body.relationTypes = relationTypes.slice(0, 20);
  return body;
}
export function geoQuery(type, {latitude, longitude, bounds = {west: -180, south: -90, east: 180, north: 90}, filters = [], grid, limit = 500} = {}) {
  if (!latitude || !longitude) throw new Error('Choose the latitude and longitude properties.');
  const body = {type: typeRef(type), filters: filtersOf(type, filters, 8), latitudeProperty: latitude, longitudeProperty: longitude, bounds, limit: Math.min(1000, limit)};
  if (grid) body.grid = grid;
  return body;
}
export const analysisBody = (title, cards) => ({title: String(title ?? '').trim().slice(0, 256), cards});
export const card = (id, title, kind, query) => ({id, title: String(title).slice(0, 120), kind, query});

// ----- Workshop -----
export const WIDGET_KINDS = Object.freeze(['object_table', 'property', 'filter', 'chart', 'action_button']);
export const appBody = ({title, widgets, pages, variables, kind = 'operational'}) => {
  const body = {kind, title: String(title ?? '').trim().slice(0, 256), widgets};
  if (pages?.length) body.pages = pages;
  if (variables?.length) body.variables = variables;
  return body;
};
export const widgetReadBody = (version, {state = {}, cursor = null, limit = 50, resultId = null} = {}) => ({version, cursor, limit, resultId, state});
// DAT-266 (ONT-18): run the Function of a Function widget with the viewer state (POST /v1/apps/{id}/widgets/{widgetId}/executions).
export const functionRunBody = (version, state = {}) => ({version, state});
export const proposalBody = (version, state = {}) => ({version, state});
