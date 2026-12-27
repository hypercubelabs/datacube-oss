// Optional metadata for customer compatibility and previous versions (DAT-66).
import { arr, bool, en, id, literal, nullable, obj, ref, resource, str, time } from './common.mjs';

export const typeMetadata = {
  displayName: str(256),
  pluralName: str(256),
  description: { type: 'string', maxLength: 2000 },
  icon: en('cube', 'box', 'database', 'table', 'user', 'users', 'building', 'briefcase', 'shopping-cart', 'package', 'truck', 'map-pin', 'globe', 'file', 'folder', 'calendar', 'clock', 'tag', 'link', 'star', 'heart', 'bolt', 'chart', 'layers'),
  color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$' },
  groups: { ...arr(id, 0, 100), uniqueItems: true },
  // DAT-111: other names of the type, contact point and title property (the one that names the object on the screens; without it, the screens choose).
  aliases: { ...arr(str(256), 0, 20), uniqueItems: true },
  contact: { type: 'string', maxLength: 256 },
  titleProperty: id,
  // Capabilities tab (Palantir: type "Edits" key). editsEnabled = Actions can change objects of this type (properties, creation,
  // deletion, links that leave it); actionsEnabled = objects of this type can enter an Action (parameter or bond target). Absent = on.
  editsEnabled: bool,
  actionsEnabled: bool,
  // DAT-248: Other keys to the Capabilities tab (Palantir: Search and indexing, Object views, Time series, Geospatial). Absent = connected.
  // searchEnabled Off takes the objects from the search type (/v1/search); objectViewsEnabled Off makes the object page use the default view
  // and refuses to save configured view; timeSeriesEnabled Off refuses to read series; geoEnabled Off takes the type from Map and refuses
  // objects:geo. geoProperties chooses the numerical properties of latitude and longitude (without it, they are worth the names lat/latitude and lon/longitude).
  searchEnabled: bool,
  objectViewsEnabled: bool,
  timeSeriesEnabled: bool,
  geoEnabled: bool,
  geoProperties: obj({ latitude: id, longitude: id }),
  // Data sources tab (Palantir: the type follows each new font snapshot). manual = the new snapshot waits for "Sync now"; missing = automatic.
  sourceSync: en('automatic', 'manual'),
};
// DAT-111: display name and description of each property and of each relation (the technical name remains the key). `inverseDisplayName` is the name seen from tipo-alvo.
// Pilot validation: formatting the value of a numerical property (Palantir: Value formatting in the property, basis "Currency").
// ISO 4217 code chosen by the modeler (never an invented pattern) and standard notation (R$ 15.000.00) or compact (R$ 15 thousand). The saved value does not change.
// DAT-248 (ONT-06): The "Render as" of the property also shows number as percentage (0.25 turns 25%) and text as link (http and https only).
export const valueFormatting = { oneOf: [
  obj({ kind: en('currency'), currencyCode: { type: 'string', pattern: '^[A-Z]{3}$' }, notation: en('standard', 'compact') }),
  obj({ kind: literal('percent') }),
  obj({ kind: literal('link') }),
] };
// DAT-248 (ONT-06 to ONT-10): what the Palantir Guard Properties tab by property. Absent = default.
// visibility: normal, prominent (comes first on screens) or hidden (does not appear in tables and views; API continues to return).
// editable=false: no Action changes the value (definition refuses the rule and application refuses the editing). searchable=false: the text does not enter the search.
// required=true: Action does not leave empty and font synchronization refuses valueless line. sensitive=true: only those who edit the type read the value.
export const propertySettings = { visibility: en('normal', 'prominent', 'hidden'), editable: bool, searchable: bool, required: bool, sensitive: bool };
export const propertyDisplay = { displayName: str(256), description: { type: 'string', maxLength: 2000 }, valueFormatting, ...propertySettings };
export const propertyDisplayFields = Object.keys(propertyDisplay);
export const relationDisplay = { displayName: str(256), inverseDisplayName: str(256) };
export const relationDisplayFields = Object.keys(relationDisplay);
export const metadataFields = Object.keys(typeMetadata);
// DAT-248 (ONT-01, ONT-02): Health issues and Cleanup of Ontology Manager, calculated on the server at each reading about the types that the person reads.
const healthCode = en('projection_failed', 'source_deleted', 'source_column_missing', 'source_column_changed', 'link_target_missing', 'required_values_missing', 'sync_waiting', 'no_title', 'no_description', 'no_objects');
const cleanupReason = en('type_unused', 'property_empty');
export const ontologyMetadata = {
  OntologyHealthIssue: obj({ severity: en('error', 'warning', 'info'), code: healthCode, typeId: id, property: id, relation: id, count: { type: 'integer', minimum: 0 } }, ['property', 'relation', 'count']),
  OntologyHealthReport: obj({ items: arr(ref('OntologyHealthIssue'), 0, 2000), checkedAt: time }),
  OntologyCleanupCandidate: obj({ kind: en('object-type', 'property'), typeId: id, property: id, reason: cleanupReason, version: id }, ['property']),
  OntologyCleanupList: obj({ items: arr(ref('OntologyCleanupCandidate'), 0, 2000), checkedAt: time }),
  ObjectTypeGroupRequest: obj({ name: str(256), description: { type: 'string', maxLength: 2000 } }, ['description']),
  ObjectTypeGroup: resource({ name: str(256), description: { type: 'string', maxLength: 2000 } }),
  ObjectTypeGroupList: obj({ items: arr(ref('ObjectTypeGroup'), 0, 100), nextCursor: nullable(str(2048)) }),
};
