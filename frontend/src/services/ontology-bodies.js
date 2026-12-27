// Request body of a new object type, kept pure so a test can validate it against the v1 schema (ObjectTypeRequest).
// Metadata (display name, plural, description, icon, color, groups, aliases, contact, title) is optional and left out when empty.
export const metadataRequest = ({displayName, pluralName, description, icon, color, groups, aliases, contact, titleProperty, editsEnabled, actionsEnabled, searchEnabled, objectViewsEnabled, timeSeriesEnabled, geoEnabled, geoProperties, sourceSync} = {}) => {
  const out = {};
  if (displayName?.trim()) out.displayName = displayName.trim();
  if (pluralName?.trim()) out.pluralName = pluralName.trim();
  if (description?.trim()) out.description = description.trim();
  if (icon) out.icon = icon;
  if (color) out.color = color;
  if (Array.isArray(groups) && groups.length) out.groups = [...new Set(groups)];
  if (Array.isArray(aliases)) { const list = [...new Set(aliases.map(a => String(a).trim()).filter(Boolean))]; if (list.length) out.aliases = list; }
  if (contact?.trim()) out.contact = contact.trim();
  if (titleProperty === null || titleProperty) out.titleProperty = titleProperty;
  // Capabilities tab: the switch travels once someone set it; absent means on (the server keeps the current value).
  if (typeof editsEnabled === 'boolean') out.editsEnabled = editsEnabled;
  if (typeof actionsEnabled === 'boolean') out.actionsEnabled = actionsEnabled;
  // DAT-248: The other Capabilities keys, the latitude/longitude of the map and the source synchronization, also when someone moved.
  for (const [key, value] of Object.entries({searchEnabled, objectViewsEnabled, timeSeriesEnabled, geoEnabled})) if (typeof value === 'boolean') out[key] = value;
  if (geoProperties?.latitude && geoProperties?.longitude) out.geoProperties = {latitude: geoProperties.latitude, longitude: geoProperties.longitude};
  if (sourceSync === 'automatic' || sourceSync === 'manual') out.sourceSync = sourceSync;
  return out;
};
// DAT-248: what the Property guard tab by property (Visibility, Users can edit through actions, Searchable, Value required, Sensive).
// Only travels which differs from the server pattern (normal, editable, searchable, optional, non-sensitive); the missing pattern keeps the version lean.
export const PROPERTY_SETTINGS = Object.freeze({visibility: 'normal', editable: true, searchable: true, required: false, sensitive: false});
const settingsOf = p => Object.fromEntries(Object.entries(PROPERTY_SETTINGS).filter(([key, standard]) => p[key] !== undefined && p[key] !== null && p[key] !== standard).map(([key]) => [key, p[key]]));
// Display name and description of a property, and the names of both sides of a link, travel only when set.
const shown = (displayName, technical) => displayName?.trim() && displayName.trim() !== technical ? {displayName: displayName.trim()} : {};
const propertyOf = p => ({column: p.column, owner: p.owner, derivation: null, ...shown(p.displayName, p.column.name), ...(p.description?.trim() ? {description: p.description.trim()} : {}), ...(p.valueType ? {valueType: p.valueType} : {}), ...(p.sharedProperty ? {sharedProperty: p.sharedProperty} : {}), ...(p.sourceEncoding ? {sourceEncoding: p.sourceEncoding} : {}), ...(p.valueFormatting ? {valueFormatting: p.valueFormatting} : {}), ...settingsOf(p)});
const relationOf = r => ({name: r.name, targetType: r.targetType, cardinality: r.cardinality, onDelete: r.onDelete, ...(r.sourceProperty?{sourceProperty:r.sourceProperty}:{}), ...(r.backing ? {backing:r.backing} : {}), ...(r.displayName?.trim() ? {displayName: r.displayName.trim()} : {}), ...(r.inverseDisplayName?.trim() ? {inverseDisplayName: r.inverseDisplayName.trim()} : {})});
// columns: LogicalColumn of the table; names: display name by column; title: the title property.
export const typeRequest = ({typeId, identifier, columns, names = {}, title, dataset, strategy, ...meta}) => ({
  typeId: typeId.trim(), identifierProperty: identifier,
  properties: columns.map(column => propertyOf({column, owner: 'source', displayName: names[column.name]})),
  interfaces: [], relations: [], projection: {dataset, strategy},
  ...metadataRequest({...meta,...(title?{titleProperty:title}:{})}),
});
export const wizardTypeRequest=(w,raw,group)=>typeRequest({
  typeId:w.apiName,displayName:w.name,pluralName:w.plural?.trim()||w.name,description:w.desc,
  identifier:w.pk,title:w.title,names:w.names||{},dataset:raw.dataset,strategy:'materialized',groups:group?[group]:[],
  columns:raw.columns.filter(c=>w.cols.includes(c.name)&&(c.name===w.pk||c.name===w.title||(w.include?.[c.name]??true))),
});
// New version of an existing type with other metadata: everything else is carried over from the current version (raw).
// Types with derived properties cannot be rebuilt here (the version does not return the derivation), so it answers null.
export const versionRequest = (raw, meta) => {
  if (raw.properties.some(p => p.owner === 'derived')) return null;
  return {
    typeId: raw.ref.id, identifierProperty: raw.identifierProperty,
    properties: raw.properties.map(propertyOf),
    interfaces: raw.interfaces ?? [],
    ...(Array.isArray(raw.timeSeries)?{timeSeries:raw.timeSeries}:{}),
    ...(Array.isArray(raw.interfaceImplementations)?{interfaceImplementations:raw.interfaceImplementations}:{}),
    relations: (raw.relations ?? []).map(relationOf),
    projection: {dataset: raw.projection.source.resource, strategy: raw.projection.strategy,
      ...(Array.isArray(raw.projection.sources)?{sources:raw.projection.sources.map(s=>s.resource)}:{}),
      ...(raw.projection.writeback?{writeback:{dataset:raw.projection.writeback,mode:'latest-overlay'}}:{}),
    },
    ...metadataRequest(meta),
  };
};
// Request body of a type group.
export const groupRequest = ({name, description}) => ({name: name.trim(), ...(description?.trim() ? {description: description.trim()} : {})});

// Properties added on screen are operational: they start empty (so nullable), belong to people and never to the source.
export const OPERATIONAL_TYPES = Object.freeze({String: {type: 'string'}, Integer: {type: 'integer'}, Decimal: {type: 'decimal', precision: 18, scale: 2}, Boolean: {type: 'boolean'}, Date: {type: 'date'}, Timestamp: {type: 'timestamp', timezone: 'UTC'}});
export const PROPERTY_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
// DAT-248 (ONT-04): Base types that the source column can turn; the server converts into the projection (the same platform/ontology/src/source-conversion.ts rule).
const CONVERSIONS = Object.freeze({string: ['string'], integer: ['integer', 'string', 'decimal', 'double'], decimal: ['decimal', 'string', 'double'], double: ['double', 'string'], boolean: ['boolean', 'string'], date: ['date', 'string', 'timestamp'], timestamp: ['timestamp', 'string', 'date']});
export const SOURCE_TYPES = Object.freeze({...OPERATIONAL_TYPES, Double: {type: 'double'}});
export const sourceBaseTypes = columnType => Object.keys(SOURCE_TYPES).filter(label => (CONVERSIONS[columnType] ?? []).includes(SOURCE_TYPES[label].type));
// Column that the property of the font uses to be the key to a link (link by key): its base type follows the column, such as the primary key.
export const linkKeyOf = (raw, name) => (raw.relations ?? []).some(r => !r.backing && (r.sourceProperty ?? (raw.properties.some(p => p.column.name === r.name) ? r.name : null)) === name);
export const metaOf = raw => ({displayName: raw.displayName, pluralName: raw.pluralName, description: raw.description, icon: raw.icon, color: raw.color, groups: raw.groups, aliases: raw.aliases, contact: raw.contact, titleProperty: raw.titleProperty, editsEnabled: raw.editsEnabled, actionsEnabled: raw.actionsEnabled, searchEnabled: raw.searchEnabled, objectViewsEnabled: raw.objectViewsEnabled, timeSeriesEnabled: raw.timeSeriesEnabled, geoEnabled: raw.geoEnabled, geoProperties: raw.geoProperties, sourceSync: raw.sourceSync});
// New version of a type with another list of properties; relations, projection and metadata are carried over.
const withProperties = (raw, properties) => {
  const base = versionRequest(raw, metaOf(raw));
  return base && {...base, properties};
};
const keep = raw => raw.properties.map(propertyOf);
export const addPropertyRequest = (raw, {name, base}) => withProperties(raw, [...keep(raw), {column: {name: name.trim(), ...OPERATIONAL_TYPES[base], nullable: true}, owner: 'operational', derivation: null}]);
export const addRichPropertyRequest = (raw, property) => withProperties(raw, [...keep(raw), propertyOf({...property, derivation: null})]);
export const removePropertyRequest = (raw, name) => withProperties(raw, keep(raw).filter(p => p.column.name !== name));

// DAT-111: edit a property (display name, description) and choose the title; a new version of the type.
// valueFormatting: undefined keeps the current one, null removes it (Foundry: Value formatting of the property).
// settings: the keys to the Properties (PROPERTY_SETTINGS) tab; the missing one keeps the current value.
// column: new base type of property (DAT-248, ONT-04; empty or converted source operation); missing keeps the column.
// primaryKey changes the key; only the explicit choice of title changes the title, including to clear the choice.
export const editPropertyRequest = (raw, name, {displayName, description, title, valueType, sharedProperty, valueFormatting, settings = {}, column, primaryKey = false}) => {
  const titleProperty = title ? name : title === false && raw.titleProperty === name ? null : raw.titleProperty;
  const base = versionRequest(raw, {...metaOf(raw), titleProperty});
  const chosen = Object.fromEntries(Object.keys(PROPERTY_SETTINGS).filter(key => settings[key] !== undefined).map(key => [key, settings[key]]));
  return base && {...base, ...(primaryKey ? {identifierProperty: name} : {}), properties: raw.properties.map(p => propertyOf(p.column.name === name ? {...p, displayName, description, ...(valueType !== undefined ? {valueType} : {}), ...(sharedProperty !== undefined ? {sharedProperty} : {}), ...(valueFormatting !== undefined ? {valueFormatting} : {}), ...(column ? {column} : {}), ...chosen} : p))};
};
// Columns of the source table that are not properties yet become source properties (LogicalColumn of the table).
export const mapColumnsRequest = (raw, columns) => withProperties(raw, [...keep(raw), ...columns.map(column => ({column, owner: 'source', derivation: null}))]);
// Link types live on the "from" type: a link by key has the name of the key property (the projection keeps it), a link by hand any other name.
export const addLinkRequest = (raw, relation) => {
  const base = versionRequest(raw, metaOf(raw));
  return base && {...base, relations: [...base.relations, relationOf(relation)]};
};
export const renameLinkRequest = (raw, name, {displayName, inverseDisplayName}) => {
  const base = versionRequest(raw, metaOf(raw));
  return base && {...base, relations: (raw.relations ?? []).map(r => relationOf(r.name === name ? {...r, displayName, inverseDisplayName} : r))};
};
export const removeLinkRequest = (raw, name) => {
  const base = versionRequest(raw, metaOf(raw));
  return base && {...base, relations: base.relations.filter(r => r.name !== name)};
};
// Technical name of a link made by hand, from its display name; never the name of a property (that would make it a link by key).
export const linkName = (label, taken) => {
  let base = String(label || 'link').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^[^A-Za-z]+|_+$/g, '').slice(0, 56) || 'link';
  base = base.charAt(0).toLowerCase() + base.slice(1);
  let name = base, n = 2;
  while (taken.has(name.toLowerCase())) name = base + '_' + n++;
  return name;
};
