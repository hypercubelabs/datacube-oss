// Object Explorer (DAT-248, front EXP): explorations and lists saved on the server, personal folders and Search around a set of objects.
// As in Palantir Foundry: exploration guard the type, search, filters, graphics and set of departure (from a Search around);
// the list saves objects (server ids). the owner is the one who created it; the share is by the permission service (kind `exploration`).
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

const text = maxLength => ({ type: 'string', maxLength });
const objectIds = max => ({ ...arr(id, 0, max), uniqueItems: true });
const filterOps = ['is', 'is not', 'contains', '=', '>', '<', 'between', 'on', 'before', 'after', 'in month'];
const fields = { kind: en('exploration', 'list'), name: str(120), typeId: id, folderId: nullable(id), state: ref('ObjectExplorationState'), objectIds: objectIds(10000) };
export const schemas = {
  ObjectExplorationState: obj({
    q: text(256),
    mode: en('explore', 'results'),
    filters: arr(obj({ id: str(64), prop: id, op: en(...filterOps), value: text(512) }), 0, 50),
    charts: arr(obj({ prop: id, metric: { type: 'string', pattern: '^(count|sum:[A-Za-z0-9][A-Za-z0-9_.:-]{0,127})$' } }), 0, 8),
    base: nullable(obj({ ids: arr(str(256), 0, 10000), label: text(512), from: nullable(id) })),
  }),
  ObjectExplorationRequest: obj(fields),
  ObjectExploration: obj({ id, ...fields, ownerSubjectId: id, owned: bool, access: en('view', 'edit', 'manage'), revision: int(1), createdAt: time, updatedAt: time }),
  ObjectExplorationPage: obj({ items: arr(ref('ObjectExploration'), 0, 100), nextCursor: nullable(str(2048)) }),
  ObjectExplorationFolderRequest: obj({ name: str(120) }),
  ObjectExplorationFolder: obj({ id, name: str(120), revision: int(1), createdAt: time, updatedAt: time }),
  ObjectExplorationFolderPage: obj({ items: arr(ref('ObjectExplorationFolder'), 0, 100), nextCursor: nullable(str(2048)) }),
  // Search around: from the objects given (all of the type), objects on the other side of each type of link that the person reads.
  ObjectAroundRequest: obj({ type: ref('ResourceRef'), objectIds: { ...arr(id, 1, 10000), uniqueItems: true } }),
  ObjectAroundResult: obj({ links: arr(obj({ relationType: id, direction: en('outgoing', 'incoming'), typeId: id, objectIds: objectIds(10000), truncated: bool }), 0, 200), policyVersion: id }),
};
const state = { q: '', mode: 'explore', filters: [{ id: 'f1', prop: 'situacao', op: 'is', value: 'Emprestado' }], charts: [{ prop: 'acervo', metric: 'count' }], base: null };
export const examples = {
  ObjectExplorationState: state,
  ObjectExplorationRequest: { kind: 'exploration', name: 'Fotografias emprestadas', typeId: 'Fotografia', folderId: null, state, objectIds: [] },
  ObjectExploration: { id: 'exploration-1', kind: 'list', name: 'Para restauro', typeId: 'Fotografia', folderId: 'folder-1', state: { ...state, filters: [] }, objectIds: ['Fotografia:FES-FOT-0001'], ownerSubjectId: 'alice', owned: true, access: 'manage', revision: 1, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' },
  ObjectExplorationPage: { items: [], nextCursor: null },
  ObjectExplorationFolderRequest: { name: 'Empréstimos' },
  ObjectExplorationFolder: { id: 'folder-1', name: 'Empréstimos', revision: 1, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' },
  ObjectExplorationFolderPage: { items: [], nextCursor: null },
  ObjectAroundRequest: { type: { tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'Fotografia', version: 'current' }, objectIds: ['Fotografia:FES-FOT-0001'] },
  ObjectAroundResult: { links: [{ relationType: 'unidade', direction: 'outgoing', typeId: 'Unidade', objectIds: ['Unidade:U1'], truncated: false }], policyVersion: 'pv1' },
};
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ schema, name: schema + '-extra', data: { ...examples[schema], extra: true } })),
  { schema: 'ObjectExplorationRequest', name: 'ObjectExplorationRequest-kind', data: { ...examples.ObjectExplorationRequest, kind: 'dashboard' } },
  { schema: 'ObjectExplorationState', name: 'ObjectExplorationState-op', data: { ...state, filters: [{ id: 'f1', prop: 'a', op: 'like', value: 'x' }] } },
  { schema: 'ObjectExplorationState', name: 'ObjectExplorationState-charts', data: { ...state, charts: Array.from({ length: 9 }, () => ({ prop: 'a', metric: 'count' })) } },
  { schema: 'ObjectExplorationRequest', name: 'ObjectExplorationRequest-duplicate-ids', data: { ...examples.ObjectExplorationRequest, objectIds: ['T:1', 'T:1'] } },
  { schema: 'ObjectAroundRequest', name: 'ObjectAroundRequest-empty', data: { ...examples.ObjectAroundRequest, objectIds: [] } },
];
export const endpoints = [
  ['get', '/v1/object-explorations', 'ontologia', 'ObjectExplorationPage'],
  ['post', '/v1/object-explorations', 'ontologia', 'ObjectExploration', 'ObjectExplorationRequest'],
  ['get', '/v1/object-explorations/{id}', 'ontologia', 'ObjectExploration'],
  ['put', '/v1/object-explorations/{id}', 'ontologia', 'ObjectExploration', 'ObjectExplorationRequest'],
  ['delete', '/v1/object-explorations/{id}', 'ontologia', 'ObjectExploration'],
  ['get', '/v1/object-exploration-folders', 'ontologia', 'ObjectExplorationFolderPage'],
  ['post', '/v1/object-exploration-folders', 'ontologia', 'ObjectExplorationFolder', 'ObjectExplorationFolderRequest'],
  ['put', '/v1/object-exploration-folders/{id}', 'ontologia', 'ObjectExplorationFolder', 'ObjectExplorationFolderRequest'],
  ['delete', '/v1/object-exploration-folders/{id}', 'ontologia', 'ObjectExplorationFolder'],
  ['post', '/v1/objects:around', 'ontologia', 'ObjectAroundResult', 'ObjectAroundRequest'],
];
export function decorateOperation(method, path, op) {
  if (path === '/v1/objects:around') {
    if (op.responses['201']) { op.responses['200'] = op.responses['201']; delete op.responses['201']; }
    op.parameters = op.parameters.filter(p => !p.$ref?.endsWith('/IdempotencyKey'));
    op['x-implementation-status'] = 'implemented';
    op.description = 'Object Explorer search around: from the objects given (all of the requested and readable type), objects connected by type of link and meaning. Only links that the person reads (the two ends, the key and the merge dataset) and objects on the other side of which he reads; up to 10000 per link (truncated).';
    return;
  }
  if (!path.startsWith('/v1/object-exploration')) return;
  op['x-implementation-status'] = 'implemented';
  const folders = path.startsWith('/v1/object-exploration-folders');
  if (method === 'get' && !path.includes('{id}')) op.parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } });
  if (method === 'put' || method === 'delete') {
    if (!op.parameters.some(p => p.$ref?.endsWith('/IdempotencyKey'))) op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    if (!op.parameters.some(p => p.$ref?.endsWith('/IfMatch'))) op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
  }
  if (method === 'delete') op.responses['204'] = { description: folders ? 'Personal folder removed; her holdings return to the root. If-Match with revision; someone else\'s or missing folder is 404.' : 'Exploitation or list removed (only the owner or who has Can manage). If-Match with revision; without reading or missing is 404.' };
  op.description = folders
    ? 'Object Explorer personal folders: each person only sees and changes their own (RLS per subject). Name only per person, without differentiating capitals.'
    : 'Object Explorer Explorations and lists. The list brings the own and shared with the person (GET/PUT /v1/permissions/exploration/{id}), only of types that she reads. Writing: owner, or Can edit (Can manage to delete). ETag = revision.';
}
