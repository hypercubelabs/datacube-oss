import {parameterTypes, actionWriteBlock} from './action-rules.js';
import {ruleLabel} from './action-labels.js';
import {richLabel} from './ontology-rich-fields.js';
import {phrase, intlLocale} from '../core/i18n.js';
// The Ontology, Object Explorer and Actions screens are the approved ones; they read their data through services/dx-data.js.
// This module is the real source behind them: the loaders (actions/ontology.js, actions/action-queue.js) fill it from the
// API and dx-data's D() returns it in the shape the screens already know. Nothing here is a seed or a demonstration.
const DX_TYPE = {string: 'String', integer: 'Integer', decimal: 'Decimal', boolean: 'Boolean', date: 'Date', timestamp: 'Timestamp'};
// DAT-248: Visibility and Render the property as the Properties tab shows.
const VISIBILITY = {normal: 'Normal', prominent: 'Prominent', hidden: 'Hidden'}, HINT = {currency: 'Currency', percent: 'Percent', link: 'Link'};
export const titleOf = s => String(s || '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const R = {types: [], typesStatus: 'idle', typesError: null, objects: {}, definitions: [], definitionsStatus: 'idle', definitionsError: null, groups: [], groupsStatus: 'idle', tables: [], datasets: {}, tablesStatus: 'idle', relationsByObject: {}, favorites: new Set(), explorations: [], expFolders: [], explorationsStatus: 'idle', explorationsError: null, version: 0};
let doc = null;
const listeners = new Set();
export const realState = R;
export const onRealChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const changed = () => { R.version++; doc = null; for (const fn of listeners) fn(); };

// Object type (ontology-api row) -> the shape of a type on the approved screens. What the server does not hold
// (groups, aliases, contact, security policy, views, capabilities beyond search) is empty or off, never invented.
// "Users can edit through actions" of each property, by the same rule as the server (ontology/src/user-edits.ts and type-metadata.ts): with
// "Actions" or "User edits" disconnected in the type (Capabilities), none; except the operating and the original which is not the key, nor the FK of
// projected link, nor media. It is not a choice per property (in Foundry either): editNote tells why.
const editability = t => {
  const off = t.raw?.actionsEnabled === false ? 'actions' : t.raw?.editsEnabled === false ? 'edits' : '';
  // DAT-248 (ONT-07): "Users can edit through actions" shut down on the property also blocks (the choice of who models, saves in version).
  return p => { const block = off || actionWriteBlock(t, p); return {editable: !block, editNote: block || p.owner, canChooseEdit: !actionWriteBlock(t, {...p, editableByActions: true})}; };
};
export function typeToDx(t) {
  // Only the version states the title; the object presentation fallback does not become editable metadata.
  const title = t.titleProperty || '';
  // Without a watermark the projection has not yet rotated: the server says 0 objects, but the count does not yet exist.
  const indexing = !!t.projection && !t.projection.watermark && !t.projection.failure, edits = editability(t);
  return {
    id: t.id, name: t.displayName || t.id, plural: t.pluralName || t.id, groups: (t.groups || []).map(g => R.groups.find(x => x.id === g)?.name || g), groupIds: t.groups || [], desc: t.description || '', icon: t.icon, color: t.color, raw: t.raw, source: R.datasets[t.projection?.dataset] || t.projection?.dataset || '', count: indexing ? null : t.objectCount ?? null, indexing, fav: R.favorites.has(t.id), aliases: t.aliases || [], contact: t.contact || '', status: t.projection?.failure?'Error':'Active', visibility: phrase('Normal'),
    version: t.version, identifier: t.identifier, titleProperty: title, projection: t.projection, relations: t.relations, interfaces: t.interfaces, real: true,
    props: t.properties.map(p => ({id: `${t.id}.${p.name}`, key: p.name, name: p.displayName || p.name, desc: p.description || '', type: DX_TYPE[p.type] || richLabel(p.type), column: p.column, valueType: p.valueType, sharedProperty: p.sharedProperty, pk: p.name === t.identifier, title: p.name === title, vis: VISIBILITY[p.visibility] || 'Normal', hint: HINT[p.valueFormatting?.kind] || phrase('Default'), ...edits(p), searchable: p.type === 'string' && p.searchableText !== false, sensitive: p.sensitive === true, required: p.requiredValue === true || p.nullable === false, visibility: p.visibility || 'normal', editableByActions: p.editableByActions !== false, owner: p.owner, sourceEncoding: p.sourceEncoding || null, valueFormatting: p.valueFormatting || null})),
    security: {policy: '—', groups: []}, timeSeries: t.timeSeries ?? [],
    ds: t.projection ? (t.projection.sources??[{resource:{id:t.projection.dataset},snapshotId:t.projection.snapshot}]).map(s=>({id:s.resource.id,table:R.datasets[s.resource.id]||s.resource.id, snapshot:s.snapshotId, mode:t.projection.strategy==='virtual'?'Virtual':'Synced',status:t.projection.failure?'Error':'Active',synced:t.projection.watermark&&Number.isFinite(Date.parse(t.projection.watermark))?'on '+new Date(t.projection.watermark).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'}):''})) : [],
    // Capabilities tab: "User edits" and "Actions" are switches of the type version (absent = on); the others describe the type.
    caps: {search: t.raw?.searchEnabled !== false, edits: t.raw?.editsEnabled !== false, actions: t.raw?.actionsEnabled !== false, views: t.raw?.objectViewsEnabled !== false, agents: false, series: t.raw?.timeSeriesEnabled !== false, geo: t.raw?.geoEnabled !== false},
    geoProperties: t.raw?.geoProperties || null, sourceSync: t.raw?.sourceSync || 'automatic',
    views: [],
  };
}
// A relation with the name of a property of the "from" type is a link by key (the projection keeps it); any other is linked by hand.
const linksOf = types => types.flatMap(t => (t.relations || []).map(r => {
  const sourceProperty=r.sourceProperty||(t.props.some(p=>p.key===r.name)?r.name:null),byKey=!r.backing&&!!sourceProperty,target=types.find(x=>x.id===r.target);
  return {id: `${t.id}.${r.name}`, key: r.name, name: r.displayName || titleOf(r.name), inverse: r.inverseDisplayName || '', from: t.id, to: r.target, card: r.cardinality === 'one' ? 'N:1' : 'N:N', backing:r.backing,sourceProperty,byKey,fk:r.backing?[r.backing.sourceColumn,r.backing.targetColumn]:byKey?[sourceProperty,target?.identifier||'']:['—','—'],onDelete:r.onDelete,real:true};
}));
/** Types whose objects an action changes (property, create, delete, link from them): the "User edits" switch of each one applies. A Function rule may change any type it reads. */
export function writtenTypes(parameters, rules, affectedTypes = [], writable = []) {
  if (!rules) return [...new Set(writable.map(w => w.typeId))];
  if (rules.some(r => r.kind === 'function')) return [...affectedTypes];
  // Interface parameter: write on each type that implements it (the definition list).
  const paramTypes = name => parameterTypes(parameters?.find(p => p.name === name), {affectedTypes}, R.types);
  return [...new Set(rules.flatMap(r => r.kind === 'createObject' ? [r.typeId] : ['modifyObject', 'deleteObject'].includes(r.kind) ? paramTypes(r.target) : ['createLink', 'deleteLink'].includes(r.kind) ? paramTypes(r.source) : []).filter(Boolean))];
}
// Action definition (actions-api row) -> action type of the approved list and editor, read only.
export function definitionToDx(d) {
  const params = d.parameters ? d.parameters.map(p => ({id: p.name, name: p.displayName || p.name, type: p.kind === 'value' ? p.column.type : p.kind === 'objectList' ? 'objectList' : 'object', objType: p.typeId || p.interfaceId, req: p.required})) : d.inputs.map(c => ({id: c.name, name: c.name, type: c.type === 'integer' || c.type === 'decimal' ? 'number' : c.type === 'boolean' ? 'boolean' : c.type === 'date' ? 'date' : 'text', req: c.nullable === false}));
  const selectionTypes = d.parameters ? [...new Set(d.parameters.flatMap(p => parameterTypes(p, d, R.types)))] : d.affectedTypes, selectionType = selectionTypes[0];
  return {
    id: d.id, name: d.displayName || d.id, type: selectionType || d.affectedTypes[0] || '', selectionTypes, rule: d.rules ? d.rules.map(r => ruleLabel(r, d.parameters)).join(' + ') : d.writable.map(w => `${w.typeId}.${w.property} (${w.effect})`).join(', '), status: 'Published', params, rules: [], criteria: [], failMsg: '', sections: [],
    archived:d.archived,lifecycleRevision:d.lifecycleRevision,canArchive:d.canArchive,used: 0, owner: '—', usedBy: [], groups: [], writeback: false, approval: d.approval, externalEffects: d.externalEffects, timeoutSeconds: d.timeoutSeconds, version: d.version, affectedTypes: d.affectedTypes, writes: writtenTypes(d.parameters, d.rules, d.affectedTypes, d.writable), writable: d.writable, real: true,
  };
}
// Link keys (the origin property and destination of each link) are codes, such as the primary key and the title:
// the screens do not format them as number or add them.
function markLinkKeys(types, links) {
  for (const l of links) for (const [typeId, key] of [[l.from, l.fk[0]], [l.to, l.fk[1]]]) {
    const p = types.find(t => t.id === typeId)?.props.find(q => q.key === key);
    if (p) p.linkKey = true;
  }
  return links;
}
// Exploitation or list saved on the server (GET /v1/object-explorations) -> the item that the home page and menus already show.
// The folder only comes to the owner (it's personal); for those who received by sharing the exploration is at the root.
export function explorationToDx(e) {
  const folder = e.folderId ? R.expFolders.find(f => f.id === e.folderId) : null, list = e.kind === 'list';
  return {id: e.id, kind: list ? 'List' : 'Exploration', name: e.name, type: e.typeId, n: e.objectIds.length, ...(list ? {ids: e.objectIds} : {}), f: e.state, folder: folder?.name || '', folderId: folder?.id || null, owned: e.owned, access: e.access, revision: e.revision, raw: e};
}
function build() {
  const types = R.types.map(typeToDx), objects = {};
  for (const [id, entry] of Object.entries(R.objects)) objects[id] = entry.rows;
  return {
    v: 1, real: true, model: {types, links: markLinkKeys(types, linksOf(types)), actions: R.definitions.map(definitionToDx)}, branch: 'main', branches: {}, proposals: [], log: [], objects, orders: [],
    history: [], runs: [], automations: [], modules: [], analyses: [], functions: [], agents: [], explorations: R.explorations.map(explorationToDx), lanes: [], layouts: {}, comments: {}, expFolders: R.expFolders.map(f => f.name), actionRuns: [],
  };
}
export const realDocument = () => doc || (doc = build());

// ----- setters used by the loaders -----
export const setRealExplorations = (items, folders) => { R.explorations = items; R.expFolders = folders; R.explorationsStatus = 'ready'; R.explorationsError = null; changed(); };
export const setRealExplorationsStatus = (status, error = null) => { R.explorationsStatus = status; R.explorationsError = error; changed(); };
/** A saved exploration now (created or changed): enters the old one, at the top, without waiting for the server list. */
export const upsertRealExploration = item => { R.explorations = [item, ...R.explorations.filter(e => e.id !== item.id)]; changed(); };
export const dropRealExploration = id => { R.explorations = R.explorations.filter(e => e.id !== id); changed(); };
export const setRealTypes = rows => { R.types = rows; R.relationsByObject = {}; R.typesStatus = 'ready'; R.typesError = null; changed(); };
/** A fresh authorized type replaces all old metadata; cached records must not retain revoked fields. */
export function replaceAuthorizedType(id,latest){
  delete R.objects[id];
  R.relationsByObject={};
  R.types=latest?R.types.map(t=>t.id===id?latest:t):R.types.filter(t=>t.id!==id);
  changed();
}
// DAT-248 (ONT-03): favorite types of the person, GET /v1/favorites (kind object_type).
export const setRealFavorites = ids => { R.favorites = new Set(ids); changed(); };
export const setRealFavorite = (id, on) => { const next = new Set(R.favorites); if (on) next.add(id); else next.delete(id); R.favorites = next; changed(); };
export const setRealGroups = rows => { R.groups = rows; R.groupsStatus = 'ready'; changed(); };
export const addRealGroup = group => { R.groups = [...R.groups.filter(g => g.id !== group.id), group]; changed(); };
export const setRealTypesStatus = (status, error = null) => { R.typesStatus = status; R.typesError = error; changed(); };
export const setRealDefinitions = rows => { R.definitions = rows; R.definitionsStatus = 'ready'; R.definitionsError = null; changed(); };
export const setRealDefinitionsStatus = (status, error = null) => { R.definitionsStatus = status; R.definitionsError = error; changed(); };
export const setRealTables = (rows, status = 'ready', datasets = R.datasets) => { R.tables = rows; R.datasets = datasets; R.tablesStatus = status; changed(); };
const viewRow = r => ({...r.properties, __oid: r.id, __state: r.state, __revision: r.revision, __ref: r.ref});
// Objects the server found for open exploration of a larger type than the loaded set (explorer-found.js): {key, rows, nextCursor, status, error}.
const found = {};
export const realFound = typeId => found[typeId] || null;
export const setRealFound = (typeId, entry) => { found[typeId] = {error: null, ...entry, rows: entry.rows.map(viewRow)}; changed(); };
// Objects of one type: rows keep the property values by name and the server id in __oid (the pk value is not always the id).
// nextCursor is filled while the rest of the type is still coming (or when it passed from the limit of objects that the screen loads).
export const setRealObjects = (typeId, {rows, nextCursor = null, status = 'ready', error = null}) => {
  // The load has resumed: what the search for the server had found may have changed.
  if (status === 'loading') delete found[typeId];
  R.relationsByObject = {}; R.objects[typeId] = {rows: rows.map(viewRow), nextCursor, status, error};
  changed();
};
// Status of one object lookup (the object page) without touching the rows already loaded.
export const setRealObject = (typeId, {status, error = null}) => { const entry = R.objects[typeId] || {rows: [], nextCursor: null}; R.objects[typeId] = {...entry, status, error}; changed(); };
export const upsertRealObject = (typeId, record) => {
  const entry = R.objects[typeId] || {rows: [], nextCursor: null}, row = viewRow(record);
  const at = entry.rows.findIndex(r => r.__oid === record.id);
  const rows = at < 0 ? [...entry.rows, row] : entry.rows.map((r, i) => i === at ? row : r);
  if (found[typeId]) found[typeId] = {...found[typeId], rows: found[typeId].rows.map(r => r.__oid === record.id ? row : r)};
  R.objects[typeId] = {...entry, rows, status: 'ready', error: null}; changed();
};
export const realObjects = typeId => R.objects[typeId] || {rows: [], nextCursor: null, status: 'idle', error: null};
/** The lines that the screen knows of a type: the loaded ones and the ones that the search for the server found. */
export const knownObjects = typeId => found[typeId] ? [...realObjects(typeId).rows, ...found[typeId].rows] : realObjects(typeId).rows;
// Load of the rest of the objects of a background type: who needs the whole set (export, compare, save list, Search around) waits for it.
const objectSets = new Map();
export const trackObjectSet = (typeId, promise) => { const tracked = promise.finally(() => { if (objectSets.get(typeId) === tracked) objectSets.delete(typeId); }); objectSets.set(typeId, tracked); };
export const objectSetLoading = typeId => objectSets.has(typeId);
export const whenObjectSet = typeId => objectSets.get(typeId) || Promise.resolve();
// New version of the source table: objects and links already read get old (DAT-140).
export const invalidateRealObjects = () => { for (const id of Object.keys(found)) delete found[id]; R.objects = {}; R.relationsByObject = {}; changed(); };
export const setRealRelations = (oid, entry) => { R.relationsByObject[oid] = entry; changed(); };
export const realRelations = oid => R.relationsByObject[oid] || {status: 'idle', items: [], error: null};
// Objects on the other side of a link for one object, from GET /v1/objects/{id}/relations. Rows carry only the key of the related object.
export function realRelated(link, typeId, rec) {
  const entry = R.relationsByObject[rec.__oid];
  if (!entry || entry.status !== 'ready') return [];
  const name = link.key ?? link.fk?.[0], otherType = typeId === link.from ? link.to : link.from;
  const rows = [];
  for (const rel of entry.items) {
    if (rel.type !== name || rel.source.typeId!==link.from || rel.target.typeId!==link.to) continue;
    const other = typeId === link.from ? rel.target : rel.source;
    if (other.typeId !== otherType) continue;
    const record=entry.objects?.get(other.id);if(!record)continue;
    rows.push({...record.properties,__oid:record.id,__relationProperties:rel.properties||{}});
  }
  return rows;
}
// The document behind the screens is always the real one; dx-data asks this instead of reading a flag from the document.
export const isRealDoc = () => true;
