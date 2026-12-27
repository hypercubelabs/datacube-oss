// SQL warehouse permissions on the real API: GET/PUT /v1/permissions/compute_pool/{id}.
// the reference product levels map onto the server's: Can use = run, Can manage = manage, Can view = view (read only).
import {phrase} from '../core/i18n.js';
import {permissionsApi} from './permissions-api.js';
import {computeWarehouses} from './compute-warehouses.js';
import {capabilitiesFrom, computePools} from './compute-pools-api.js';
import {personLabel, principalName} from './people.js';
import {sessionInfo} from '../core/session-info.js';
import {request} from '../real/api.js';

const KIND = 'compute_pool';
const ROLE_OF = {view: 'CAN_VIEW', run: 'CAN_USE', edit: 'CAN_USE', manage: 'CAN_MANAGE'};
export const LEVEL_OF = {CAN_VIEW: 'view', CAN_USE: 'run', CAN_MANAGE: 'manage'};
const nameOf = principal => principalName(principal) || (principal.kind === 'human' ? personLabel(principal.id) : principal.id);

// One row of the dialog from one grant of the server.
export function rowOf(grant) {
  const manage = grant.level === 'manage' || (grant.level === null && grant.operations?.includes('write'));
  return {
    principal: nameOf(grant.principal), kind: grant.principal.kind, principalId: grant.principal.id,
    permission: grant.owner ? 'IS_OWNER' : manage ? 'CAN_MANAGE' : ROLE_OF[grant.level] || 'CAN_VIEW',
    policyId: grant.policyId, ...(grant.editable === false || grant.owner ? {canEdit: false} : {}),
  };
}

// The server may hold several policies for one person (owner, manager, read of the owner). The dialog shows one row per
// person: the owner row wins, then the row that can be edited, then the strongest one.
const RANK = {IS_OWNER: 4, CAN_MANAGE: 3, CAN_USE: 2, CAN_VIEW: 1};
export function onePerPrincipal(rows) {
  const best = new Map();
  for (const row of rows) {
    const key = row.kind + ':' + row.principalId, old = best.get(key);
    const score = r => (r.permission === 'IS_OWNER' ? 100 : 0) + (r.canEdit === false ? 0 : 10) + (RANK[r.permission] || 0);
    if (!old || score(row) > score(old)) best.set(key, row);
  }
  return [...best.values()];
}

// The PUT body that turns the grants read into the grants wanted. Only rows that changed are sent.
export function changesFor(before, after) {
  const changes = [];
  const wanted = new Map(after.map(row => [row.kind + ':' + row.principalId, row]));
  for (const old of before) {
    if (old.canEdit === false || old.permission === 'IS_OWNER') continue;
    const row = wanted.get(old.kind + ':' + old.principalId);
    if (!row) changes.push({principal: {kind: old.kind, id: old.principalId}, level: null, policyId: old.policyId});
    else if (row.permission !== old.permission) changes.push({principal: {kind: old.kind, id: old.principalId}, level: LEVEL_OF[row.permission], policyId: old.policyId});
  }
  const had = new Set(before.map(row => row.kind + ':' + row.principalId));
  for (const row of after) if (!had.has(row.kind + ':' + row.principalId)) changes.push({principal: {kind: row.kind, id: row.principalId}, level: LEVEL_OF[row.permission]});
  return changes;
}

export const warehousePermissionService = {
  // serverless: the row is a pool of the Serverless tab, not a SQL warehouse, so it is not looked up among the warehouses.
  async get(id, {signal, serverless = false, name = ''} = {}) {
    const warehouse = serverless ? {name: name || id, capabilities: {}} : await computeWarehouses.get(id, {signal});
    signal?.throwIfAborted();
    if (!warehouse) throw new Error(phrase('SQL warehouse not found'));
    const result = await permissionsApi.get(KIND, id, signal);
    const rows = onePerPrincipal(result.grants.map(rowOf));
    if (result.ownerSubjectId && !rows.some(row => row.permission === 'IS_OWNER')) rows.unshift({principal: personLabel(result.ownerSubjectId), kind: 'human', principalId: result.ownerSubjectId, permission: 'IS_OWNER', canEdit: false});
    // Assign new owner (Permission settings): only the owner or a workspace admin; the server checks it again.
    const owner = warehouse.owner || (result.ownerSubjectId ? {kind: 'human', id: result.ownerSubjectId} : null), me = sessionInfo.get();
    const canAssignOwner = !serverless && (sessionInfo.isAdmin() || (!!owner && owner.kind === 'human' && owner.id === me.subjectId));
    return {id, name: warehouse.name, etag: result.etag, owner, ownerPrincipal: personLabel(result.ownerSubjectId), canAssignOwner, grants: rows.sort((a, b) => (b.permission === 'IS_OWNER') - (a.permission === 'IS_OWNER')), canEdit: capabilitiesFrom(result.grants).canManagePermissions || warehouse.capabilities.canManagePermissions};
  },
  // Who can be the owner: the people and service principals of the workspace (GET /v1/principals), never a group.
  async owners(signal) {
    const body = (await request('/v1/principals', {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible principal page.'));
    return body.items.filter(item => ['human', 'service'].includes(item.kind)).map(item => ({kind: item.kind, id: item.id, displayName: principalName(item) || item.displayName || item.id}));
  },
  async assignOwner(id, owner, options) { return computePools.assignOwner(id, owner, options); },
  async save(id, before, after, etag) {
    const changes = changesFor(before, after);
    if (changes.length) await permissionsApi.put(KIND, id, changes, etag);
  },
  async principals(query, signal) { return (await permissionsApi.principals(query, signal)).items; },
};
