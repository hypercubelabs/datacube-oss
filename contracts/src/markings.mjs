// DAT-117: Markings (mandatory controls that propagate through the lineage). Owner: Data (governance).
import { arr, bool, en, id, int, nullable, obj, ref, str } from './common.mjs';
const role = en('member', 'applier', 'remover', 'manager');
const principalKind = en('human', 'service', 'group');
const member = obj({ principalKind, principalId: str(256), role });
export const schemas = {
  MarkingCategoryRequest: obj({ name: str(128), description: nullable(str(1000)) }, ['description']),
  MarkingRequest: obj({ categoryId: id, name: str(128), description: nullable(str(1000)) }, ['description']),
  MarkingMemberRequest: member,
  MarkingRemoveRequest: obj({ reason: str(500) }),
  Marking: obj({ id, name: str(128), description: nullable(str(1000)), categoryId: id, categoryName: str(128), roles: arr(role, 0, 4), canManage: bool, members: nullable(arr(member, 0, 5000)), resources: int() }),
  MarkingCategory: obj({ id, name: str(128), description: nullable(str(1000)), markings: arr(ref('Marking'), 0, 1000) }),
  MarkingCategoryPage: obj({ items: arr(ref('MarkingCategory'), 0, 1000), canCreate: bool }),
  ResourceMarking: obj({ markingId: id, name: str(128), categoryName: str(128), origin: en('direct', 'inherited', 'object-type'), inheritedFrom: nullable(str(256)), canRemove: bool }),
  ResourceMarkingPage: obj({ items: arr(ref('ResourceMarking'), 0, 1000) }),
  MarkingApplied: obj({ affected: int() }),
  MarkingOk: obj({ ok: { const: true } }),
};
const marking = { id: 'mk-1', name: 'Restricted', description: null, categoryId: 'cat-1', categoryName: 'Access', roles: ['member'], canManage: true, members: [{ principalKind: 'group', principalId: 'legal', role: 'member' }], resources: 1 };
const resourceMarking = { markingId: 'mk-1', name: 'Restricted', categoryName: 'Access', origin: 'inherited', inheritedFrom: 'lake.raw.contracts', canRemove: false };
export const examples = {
  MarkingCategoryRequest: { name: 'Access' }, MarkingRequest: { categoryId: 'cat-1', name: 'Restricted' }, MarkingMemberRequest: { principalKind: 'group', principalId: 'legal', role: 'member' },
  MarkingRemoveRequest: { reason: 'Aggregated, no personal data left.' }, Marking: marking, MarkingCategory: { id: 'cat-1', name: 'Access', description: null, markings: [marking] },
  MarkingCategoryPage: { items: [{ id: 'cat-1', name: 'Access', description: null, markings: [marking] }], canCreate: true }, ResourceMarking: resourceMarking,
  ResourceMarkingPage: { items: [resourceMarking] }, MarkingApplied: { affected: 1 }, MarkingOk: { ok: true },
};
export const rejected = [...Object.keys(schemas).filter(k => schemas[k].required.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })), { schema: 'MarkingMemberRequest', name: 'papel inválido', data: { principalKind: 'group', principalId: 'a', role: 'owner' } }];
const g = 'dados';
export const endpoints = [
  ['get', '/v1/markings', g, 'MarkingCategoryPage'],
  ['post', '/v1/marking-categories', g, 'MarkingCategory', 'MarkingCategoryRequest'],
  ['delete', '/v1/marking-categories/{id}', g, 'MarkingOk'],
  ['post', '/v1/markings', g, 'Marking', 'MarkingRequest'],
  ['delete', '/v1/markings/{id}', g, 'MarkingOk'],
  ['put', '/v1/markings/{id}/members', g, 'MarkingOk', 'MarkingMemberRequest'],
  ['delete', '/v1/markings/{id}/members/{kind}/{principalId}/{role}', g, 'MarkingOk'],
  ['get', '/v1/markings/resources/{kind}/{id}', g, 'ResourceMarkingPage'],
  ['put', '/v1/markings/resources/dataset/{id}/{markingId}', g, 'MarkingApplied'],
  ['post', '/v1/markings/resources/dataset/{id}/{markingId}/remove', g, 'MarkingApplied', 'MarkingRemoveRequest'],
];
