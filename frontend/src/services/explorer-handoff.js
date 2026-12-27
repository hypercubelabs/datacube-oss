// Pass from Object Explorer to Quiver and Automate (such as "Open in Quiver" and Foundry's "Create automation"):
// the filters of the exploration have become server filters (eq, lt, gt, containers) on the real object type.
// What the server does not filter (is not, between, in month, text search, the set coming from a search around) is
// not taken and returned in `left`, to the screen tell the person what was left out. Pure, for testing.
import {OPERATORS} from './automate-bodies.js';

// Operation operator -> server operator. Date operators are valid for date; in timestamp, before/after use meia-noite UTC.
const SERVER_OP = {is: 'eq', contains: 'contains', '=': 'eq', '>': 'gt', '<': 'lt', on: 'eq', before: 'lt', after: 'gt'};

// One day meia-noite UTC in the text that each destination reads: Automate reads "AAAA-MM-DD HH:MM" in UTC; Quiver, ISO with Z.
const MIDNIGHT = {automate: day => `${day} 00:00`, quiver: day => `${day}T00:00:00Z`};

function serverFilter(prop, f, target) {
  const operator = SERVER_OP[f.op];
  if (!prop || !operator || !(OPERATORS[prop.type] || []).includes(operator)) return null;
  const value = String(f.value ?? '');
  if (prop.type === 'timestamp') {
    if (f.op === 'on' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    return {property: prop.name, operator, value: MIDNIGHT[target](value)};
  }
  return {property: prop.name, operator, value};
}

/**
 * * serverType: type as the ontology API returns it ({properties: [{name, type}}}}).
 * st: status of the exploration ({q, filters: [{prop, op, value}], base}). target: 'automate' or 'quiver'.
 * Returns {filters: [{property, operator, value}], left: [text of each condition that was not taken]}.
 */
export function handoffFilters(serverType, st, {target = 'automate', max = 8, label = f => `${f.prop} ${f.op} ${f.value}`} = {}) {
  const filters = [], left = [];
  for (const f of st?.filters ?? []) {
    const mapped = filters.length < max ? serverFilter(serverType?.properties?.find(p => p.name === f.prop), f, target) : null;
    if (mapped) filters.push(mapped); else left.push(label(f));
  }
  return {filters, left, search: String(st?.q ?? '').trim(), around: !!st?.base};
}
