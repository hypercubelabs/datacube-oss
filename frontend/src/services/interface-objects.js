// Objects from an interface, as Foundry shows an interface in Object Explorer: each line is an object of a type that implements the interface, with
// the title of the object (by title rule of its type), the concrete type and the interface properties by the name that the person reads.
// The interface query (POST /v1/object-interfaces/{id}/query) returns the properties by interface names; here they return to the type names.
import {objectLabel} from './object-label.js';
import {objectKeyOf} from './object-links.js';

const plain = value => value && typeof value === 'object' && 'type' in value && 'value' in value ? (value.type === 'null' ? null : value.value) : value;

/** Implementation of the interface (in the fixed version) by type, or null. Accepts the API line of ontology (with raw) or raw version. */
export function implementationOf(type, ref) {
  const list = [...(type?.interfaceImplementations || []), ...(type?.raw?.interfaceImplementations || [])];
  return list.find(x => x.interface?.id === ref.id && x.interface?.version === ref.version) || null;
}

/** Types that read and implement the interface. */
export const implementersOf = (item, types) => types.filter(type => implementationOf(type, item.ref));

/**
 * * Display name of each interface property. The guard interface only the technical name (the API name); the name that the person reads is the name of the property
 * connected to each type that implements it. It is the most common among the types (in the tie, the one of the first); No display name on any of them, the coach.
 */
export function interfaceColumnNames(item, types) {
  const names = {};
  for (const {column} of item.properties) {
    const votes = new Map();
    for (const type of types) {
      const local = implementationOf(type, item.ref)?.properties?.[column.name];
      const shown = local ? type.properties?.find(p => p.name === local)?.displayName : '';
      if (shown) votes.set(shown, (votes.get(shown) || 0) + 1);
    }
    let best = '', most = 0;
    for (const [name, count] of votes) if (count > most) { best = name; most = count; }
    names[column.name] = best || column.name;
  }
  return names;
}

/** Property of the concrete type connected to the interface `alias` property (to format the value as on the type screen), or null. */
export function localProperty(type, item, alias) {
  const local = implementationOf(type, item.ref)?.properties?.[alias];
  return local ? type.properties?.find(p => p.name === local) || null : null;
}

/** Line properties by concrete type names, in simple value. */
export function localProperties(row, item, type) {
  const map = implementationOf(type, item.ref)?.properties || {}, values = row.properties || {};
  return Object.fromEntries(Object.entries(map).filter(([alias]) => alias in values).map(([alias, local]) => [local, plain(values[alias])]));
}

// Title property that objectLabel uses: the declared in type or, without it, the first text that is not the key.
const titleProperty = type => type.titleProperty || type.properties?.find(p => p.type === 'string' && p.name !== type.identifier)?.name || '';

/**
 * * Line object title. With `record` (the object read by the ontology API), the title rule of the type; without it, only when the interface brought title
 * property of the type (null: you need to read the object). Without readable type, the key.
 */
export function rowTitle(row, item, type, record) {
  const key = objectKeyOf(row.object.typeId, row.object.objectId);
  if (!type) return key;
  if (record) return objectLabel(type, record.properties, key);
  const props = localProperties(row, item, type), title = titleProperty(type);
  return title && title in props ? objectLabel(type, props, key) : null;
}

/**
 * * Puts the title on each line (row.title). When the interface does not bring the title property of the type, reads the object (read), few readings at
 * a time, as the search does with the objects it finds. What cannot be read gets the object key.
 */
export async function labelInterfaceRows(rows, item, types, read, signal) {
  const missing = [];
  for (const row of rows) {
    const type = types.find(t => t.id === row.object.typeId);
    row.title = rowTitle(row, item, type);
    if (row.title === null) missing.push([row, type]);
  }
  for (let at = 0; at < missing.length; at += 6) await Promise.all(missing.slice(at, at + 6).map(async ([row, type]) => {
    let record = null;
    try { record = await read(row.object.objectId, signal); } catch (error) { if (signal?.aborted) throw error; }
    row.title = (record && rowTitle(row, item, type, record)) || objectKeyOf(row.object.typeId, row.object.objectId);
  }));
  return rows;
}
