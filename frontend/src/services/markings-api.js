// Markings through the real API (brief contracts/v1/openapi.json). Mandatory controls: whoever lacks the marking does not see the data.
// Errors are friendly sentences; the server never reveals a hidden resource, so "not found" covers "not allowed".
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';

export const ROLES = [['member', phrase('Member'), phrase('Can open data that has this marking')], ['applier', 'Applier', phrase('Can put this marking on a dataset')], ['remover', 'Remover', phrase('Can remove this marking in a transformation')], ['manager', phrase('Manager'), phrase('Can manage the members of this marking')]];
export const roleLabel = role => ROLES.find(r => r[0] === role)?.[1] || role;
export const PRINCIPAL_KINDS = [['human', phrase('User')], ['group', phrase('Group')], ['service', phrase('Service principal')]];
export const originText = origin => origin === 'direct' ? phrase('Applied here') : origin === 'inherited' ? phrase('Inherited from upstream data') : phrase('Inherited from the source dataset');
const ERRORS = {403: phrase('You do not have the role needed for this marking.'), 404: phrase('This marking or data is not available to you.'), 409: phrase('That name is already used, or the marking is still applied to data.')};
export const markingError = error => error?.details?.some(d=>d.field==='category.markings')?lt.categoryUsed:ERRORS[error?.status] || error?.message || phrase('Something went wrong. Try again.');

const cache = new Map();
const kindOf = kind => kind === 'object-type' ? 'object-type' : 'dataset';
export const markingsApi = {
  // People, groups and service principals of this workspace, by the internal id the server stores (the name shown is the e-mail or group name).
  async principals(signal) { const body = (await request('/v1/principals', {signal})).body; return {items: Array.isArray(body?.items) ? body.items.filter(p => PRINCIPAL_KINDS.some(k => k[0] === p.kind)) : [], truncated: !!body?.truncated}; },
  async list(signal) { const body = (await request('/v1/markings', {signal})).body; if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible Markings response.')); return body; },
  async createCategory(name, description) { return (await change('/v1/marking-categories', {method: 'POST', body: {name, ...(description ? {description} : {})}, fresh: true})).body; },
  async createMarking(categoryId, name, description) { return (await change('/v1/markings', {method: 'POST', body: {categoryId, name, ...(description ? {description} : {})}, fresh: true})).body; },
  async deleteMarking(id) { return (await change(`/v1/markings/${segment(id)}`, {method: 'DELETE', fresh: true})).body; },
  async deleteCategory(id) { return (await change(`/v1/marking-categories/${segment(id)}`, {method: 'DELETE', fresh: true})).body; },
  async addMember(id, member) { return (await change(`/v1/markings/${segment(id)}/members`, {method: 'PUT', body: member, fresh: true})).body; },
  async removeMember(id, m) { return (await change(`/v1/markings/${segment(id)}/members/${segment(m.principalKind)}/${segment(m.principalId)}/${segment(m.role)}`, {method: 'DELETE', fresh: true})).body; },
  async ofResource(kind, id, signal) { return (await request(`/v1/markings/resources/${kindOf(kind)}/${segment(id)}`, {signal})).body.items; },
  async apply(datasetId, markingId) { cache.clear(); return (await change(`/v1/markings/resources/dataset/${segment(datasetId)}/${segment(markingId)}`, {method: 'PUT', fresh: true})).body; },
  async remove(datasetId, markingId, reason) { cache.clear(); return (await change(`/v1/markings/resources/dataset/${segment(datasetId)}/${segment(markingId)}/remove`, {method: 'POST', body: {reason}, fresh: true})).body; },
};
// Cache of the marks shown in dataset and object headers: one request per resource until something changes.
export function cachedMarkings(kind, id, onReady) {
  const key = kindOf(kind) + '\u0000' + id, hit = cache.get(key);
  if (hit) return hit.items;
  cache.set(key, {items: null});
  markingsApi.ofResource(kind, id).then(items => { cache.set(key, {items}); onReady?.(); }).catch(() => { cache.set(key, {items: []}); });
  return null;
}
export const forgetMarkings = () => { cache.clear(); appliers = null; };

// Markings this person may put on a dataset (role Applier). Loaded once; reset after a change.
let appliers = null;
export function cachedAppliers(onReady) {
  if (appliers) return appliers.items;
  if (!appliers?.loading) {
    appliers = {items: null, loading: true};
    markingsApi.list().then(page => { appliers = {items: page.items.flatMap(c => c.markings.filter(m => m.roles.includes('applier')).map(m => ({id: m.id, name: m.name, categoryName: c.name})))}; onReady?.(); }).catch(() => { appliers = {items: []}; });
  }
  return null;
}
