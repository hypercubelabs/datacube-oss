// Ontology through the real API: object types (published version, properties, relations, projection, history) and
// objects (properties, freshness state, relations). Reading object data needs explicit columns: without them the
// server answers 403 and the screens show that, never an empty list.
import {phrase} from '../core/i18n.js';
import {request, mutate, change, pagePath, segment} from '../real/api.js';
import {activeBranch} from './ontology-branches-api.js';
import {branchApi} from './ontology-branches-api.js';
import {BR} from '../core/ontology-branch-strings.js';

const cell = value => value && typeof value === 'object' && 'type' in value && 'value' in value ? (value.type === 'null' ? null : value.value) : value;
const pageOf = (body, map) => {
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return {items: body.items.map(map), nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
};
export const ICONS = Object.freeze(['cube', 'box', 'database', 'table', 'user', 'users', 'building', 'briefcase', 'shopping-cart', 'package', 'truck', 'map-pin', 'globe', 'file', 'folder', 'calendar', 'clock', 'tag', 'link', 'star', 'heart', 'bolt', 'chart', 'layers']);
export const DEFAULT_COLOR = '#6366F1';
export const typeVersion = version => {
  if (!version?.ref?.id || !Array.isArray(version.properties)) throw new Error(phrase('The server returned an incompatible object type.'));
  return {
    id: version.ref.id, version: version.ref.version, ref: version.ref, identifier: version.identifierProperty, interfaces: version.interfaces ?? [], interfaceImplementations:version.interfaceImplementations??[],
    properties: version.properties.map(p => ({...p.column, column: p.column, name: p.column.name, type: p.column.type, precision: p.column.precision, scale: p.column.scale, nullable: p.column.nullable, owner: p.owner, source: p.source ?? null, sourceEncoding: p.sourceEncoding ?? null, valueType: p.valueType ?? null, sharedProperty: p.sharedProperty ?? null, derived: p.owner === 'derived', displayName: p.displayName ?? '', description: p.description ?? '', valueFormatting: p.valueFormatting ?? null, visibility: p.visibility ?? 'normal', editableByActions: p.editable !== false, searchableText: p.searchable !== false, requiredValue: p.required === true, sensitive: p.sensitive === true})),
    relations: (version.relations ?? []).map(r => ({name: r.name, target: r.targetType?.id ?? '', cardinality: r.cardinality, onDelete: r.onDelete, displayName: r.displayName ?? '', inverseDisplayName: r.inverseDisplayName ?? '', backing:r.backing??null,sourceProperty:r.sourceProperty})),
    projection: version.projection ? {strategy: version.projection.strategy, watermark: version.projection.watermark ?? null, snapshot: version.projection.source?.snapshotId ?? null, dataset: version.projection.source?.resource?.id ?? null, sources:version.projection.sources??[version.projection.source], writeback:version.projection.writeback??null, failure:version.projection.failure??null} : null,
    policyVersion: version.policyVersion, timeSeries: version.timeSeries ?? [],
    displayName: version.displayName ?? version.ref.id, pluralName: version.pluralName ?? version.ref.id, description: version.description ?? '', icon: version.icon ?? 'cube', color: version.color ?? DEFAULT_COLOR, groups: version.groups ?? [],
    aliases: version.aliases ?? [], contact: version.contact ?? '', titleProperty: version.titleProperty ?? '', createdBy: version.createdBy ?? null, createdAt: version.createdAt ?? null,
    raw: version,
  };
};
export const groupRow = group => {
  if (!group?.ref?.id || typeof group.name !== 'string') throw new Error(phrase('The server returned an incompatible group.'));
  return {id: group.ref.id, name: group.name, description: group.description ?? ''};
};
const branchDraft = resource => typeVersion(resource.view);
const summary = item => ({...typeVersion(item.publishedVersion), objectCount: item.objectCount});
export const objectRow = record => {
  if (!record?.object?.objectId) throw new Error(phrase('The server returned an incompatible object.'));
  return {id: record.object.objectId, typeId: record.object.typeId, revision: record.object.revision, ref: record.object, state: record.state, policyVersion: record.policyVersion, properties: Object.fromEntries(Object.entries(record.properties ?? {}).map(([k, v]) => [k, cell(v)]))};
};
const relationRow = item => ({id: item.ref.id, type: item.relationType, source: {typeId: item.source.typeId, id: item.source.objectId}, target: {typeId: item.target.typeId, id: item.target.objectId}, onDelete: item.onDelete, tombstone: item.tombstone, properties:item.properties??{}, backingSnapshot:item.backingSnapshot??null});

export const ontologyApi = {
  async types({cursor, limit = 100, q = '', group = '', signal} = {}) {
    // Inside a branch the list is Main with the branch drafts on top (one page, the server caps it).
    if (activeBranch()) return pageOf(await branchApi.types(activeBranch(), signal), summary);
    let path = pagePath('/v1/object-types', cursor, limit);
    if (q.trim()) path += '&q=' + encodeURIComponent(q.trim().slice(0, 256));
    if (group) path += '&group=' + encodeURIComponent(group);
    return pageOf((await request(path, {signal})).body, summary);
  },
  async groups({cursor, limit = 100, signal} = {}) { return pageOf((await request(pagePath('/v1/object-type-groups', cursor, limit), {signal})).body, groupRow); },
  async createGroup(body) { return groupRow((await mutate('/v1/object-type-groups', body)).body); },
  async type(id, {cursor, limit = 50, signal} = {}) {
    if (activeBranch()) {
      const inBranch = await branchApi.type(activeBranch(), id, signal);
      if (!inBranch?.publishedVersion || !inBranch.versions) throw new Error(phrase('The server returned an incompatible object type.'));
      return {...summary(inBranch), versions: pageOf(inBranch.versions, typeVersion)};
    }
    const body = (await request(pagePath(`/v1/object-types/${segment(id)}`, cursor, limit), {signal})).body;
    if (!body?.publishedVersion || !body.versions) throw new Error(phrase('The server returned an incompatible object type.'));
    return {...summary(body), versions: pageOf(body.versions, typeVersion)};
  },
  async createType(body) {
    if (activeBranch()) return branchDraft(await branchApi.put(activeBranch(), 'object-type', body.typeId, body));
    return typeVersion((await mutate('/v1/object-types', body)).body); },
  // The server wants If-Match with the current version number of the type.
  async createVersion(id, body, version) {
    if (activeBranch()) return branchDraft(await branchApi.put(activeBranch(), 'object-type', id, body));
    return typeVersion((await mutate(`/v1/object-types/${segment(id)}/versions`, body, {etag: `"${String(version).replace(/^v/, '')}"`})).body); },
  // DAT-111: the type goes to the deletion ledger. If-Match is the current version; 409 when an action or a link type still uses it.
  async deleteType(id, version) {
    if (activeBranch()) throw new Error(BR.deleteBlocked);
    await change(`/v1/object-types/${segment(id)}`, {method: 'DELETE', etag: `"${String(version).replace(/^v/, '')}"`}); },
  // The type is required by the server; q is a literal substring over the readable text properties.
  async objects({type, q = '', cursor, limit = 50, signal} = {}) {
    let path = pagePath('/v1/objects', cursor, limit) + '&type=' + encodeURIComponent(type);
    if (q.trim()) path += '&q=' + encodeURIComponent(q.trim().slice(0, 256));
    return pageOf((await request(path, {signal})).body, objectRow);
  },
  // DAT-248 (ONT-11): "Sync now" tab from Data sources; If-Match = read version. Returns current version (does not create version).
  async syncType(id, version) { return typeVersion((await mutate(`/v1/object-types/${segment(id)}/sync`, undefined, {etag: `"${String(version).replace(/^v/, '')}"`})).body); },
  // DAT-248 (ONT-01, ONT-02): Health issues and Cleanup, calculated by the server at each reading.
  async health(signal) { const body = (await request('/v1/ontology-health', {signal})).body; if (!Array.isArray(body?.items)) throw new Error(phrase('The server returned an incompatible health report.')); return body; },
  async cleanup(signal) { const body = (await request('/v1/ontology-cleanup', {signal})).body; if (!Array.isArray(body?.items)) throw new Error(phrase('The server returned an incompatible cleanup list.')); return body; },
  async object(id, signal) { return objectRow((await request(`/v1/objects/${segment(id)}`, {signal})).body); },
  async relations(id, {cursor, signal} = {}) { return pageOf((await request(pagePath(`/v1/objects/${segment(id)}/relations`, cursor, 50), {signal})).body, relationRow); },
};
