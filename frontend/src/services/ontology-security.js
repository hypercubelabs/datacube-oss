// Security tab of an object type, on the real permissions of the type (GET/PUT /v1/permissions/object-type/{id}).
// Roles as in Palantir Foundry: Viewer (sees the type and its objects), Editor (also proposes, approves and applies the
// actions of the type) and Owner (also manages access). The access policy is the role of the group "users", which holds
// every member of the workspace. Pure helpers are exported for the tests; the state lives only while the tab is open.
import {phrase} from '../core/i18n.js';
import {permissionsApi} from './permissions-api.js';
import {sessionInfo} from '../core/session-info.js';

export const KIND = 'object-type';
export const ROLES = ['view', 'edit', 'manage'];
export const EVERYONE = 'users';
// Access policy of the approved screen -> role of the group "users" (null = no role).
export const POLICY_LEVEL = {Restricted: null, Organization: 'view', Open: 'edit'};
const states = new Map();

export const securityOf = typeId => states.get(typeId) || null;
const direct = g => g.editable && !g.inheritedFrom && !g.owner;
const keyOf = p => `${p.kind}:${p.id}`;

/** Access policy shown by the radios: the role of the group "users". */
export function policyOf(data) {
  const grant = (data?.grants || []).find(g => direct(g) && g.principal.kind === 'group' && g.principal.id === EVERYONE);
  return !grant ? 'Restricted' : grant.level === 'view' ? 'Organization' : 'Open';
}
/** Rows of the table: the owner first, then the roles given on this type (the group "users" is the access policy, not a row). */
export function rowsOf(data) {
  if (!data) return [];
  const owner = data.grants.filter(g => g.owner);
  const roles = data.grants.filter(g => direct(g) && ROLES.includes(g.level) && !(g.principal.kind === 'group' && g.principal.id === EVERYONE));
  return [...owner, ...roles];
}
/** Who can change the roles: the owner of the type, a workspace admin or someone with the Owner role (the server decides again). */
export function canManage(data, me = sessionInfo.get(), admin = sessionInfo.isAdmin()) {
  if (!data) return false;
  if (admin || data.ownerSubjectId === me.subjectId) return true;
  return data.grants.some(g => g.level === 'manage' && (g.principal.kind === 'human' && g.principal.id === me.subjectId || g.principal.kind === 'group' && me.groups.includes(g.principal.id)));
}
/** People and groups that can still be added: not the owner, not already in the table, not the group "users". */
export function candidatesOf(data, principals) {
  const taken = new Set(rowsOf(data).map(g => keyOf(g.principal)));
  return (principals || []).filter(p => ['human', 'group'].includes(p.kind) && !taken.has(keyOf(p)) && !(p.kind === 'group' && p.id === EVERYONE));
}
/** Change of the PUT for the access policy (the role of the group "users"), or null when nothing changes. */
export function policyChange(data, policy) {
  if (!(policy in POLICY_LEVEL)) throw new Error(phrase('Unknown access policy.'));
  const level = POLICY_LEVEL[policy], grant = (data?.grants || []).find(g => direct(g) && g.principal.kind === 'group' && g.principal.id === EVERYONE);
  if (!grant && level === null || grant && grant.level === level) return null;
  return {principal: {kind: 'group', id: EVERYONE}, level, ...(grant ? {policyId: grant.policyId} : {})};
}
/** Change of the PUT for one row: a role (view, edit, manage) or null to remove it. */
export function roleChange(data, principal, level) {
  if (level !== null && !ROLES.includes(level)) throw new Error(phrase('Unknown role.'));
  const grant = (data?.grants || []).find(g => direct(g) && keyOf(g.principal) === keyOf(principal));
  if (!grant && level === null) return null;
  return {principal: {kind: principal.kind, id: principal.id}, level, ...(grant ? {policyId: grant.policyId} : {})};
}

export async function loadSecurity(typeId, {force = false} = {}) {
  const old = states.get(typeId);
  if (old && !force && old.status !== 'error') return old;
  old?.controller?.abort();
  const s = {status: 'loading', data: null, error: null, saving: false, principals: [], pick: old?.pick || '', addRole: old?.addRole || 'view', controller: new AbortController()};
  states.set(typeId, s);
  try {
    s.data = await permissionsApi.get(KIND, typeId, s.controller.signal);
    s.status = 'ready';
    if (canManage(s.data)) s.principals = (await permissionsApi.principals('', s.controller.signal)).items;
  } catch (error) {
    if (s.controller.signal.aborted) return s;
    s.status = 'error'; s.error = error;
  }
  return s;
}
/** Sends one change; on a conflict the list is read again and the error goes back to the screen. */
export async function applyChange(typeId, change) {
  const s = states.get(typeId);
  if (!s || s.status !== 'ready' || s.saving || !change) return s;
  s.saving = true; s.error = null;
  try { s.data = await permissionsApi.put(KIND, typeId, [change], s.data.etag); }
  catch (error) {
    s.error = error;
    if (error.status === 409 || error.status === 412) { try { s.data = await permissionsApi.get(KIND, typeId); } catch { /* keeps the list it had */ } }
  }
  s.saving = false;
  return s;
}
export function forgetSecurity(typeId) { states.get(typeId)?.controller?.abort(); states.delete(typeId); }
