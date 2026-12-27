// Permissions of one object (job, pipeline...) for the classic "Permission Settings for" dialog: one row per person or group, owner first.
// Reads and writes GET/PUT /v1/permissions/{kind}/{id}; the server answers 404 or 501 for a kind it does not serve yet.
import {permissionsApi, levelsFor, levelLabel, changeFor} from './permissions-api.js';
import {personLabel, loadPeople} from './people.js';

const RANK = {manage: 3, edit: 2, run: 2, view: 1};
const keyOf = row => row.kind + ':' + row.principalId;
export const OWNER_LEVEL = 'owner';
export function rowOf(grant, kind) {
  const p = grant.principal, manage = grant.level === 'manage' || (grant.level === null && grant.operations?.includes('write'));
  return {
    kind: p.kind, principalId: p.id, label: p.displayName || (p.kind === 'human' ? personLabel(p.id) : p.id),
    level: grant.owner ? OWNER_LEVEL : manage ? 'manage' : levelsFor(kind).includes(grant.level) ? grant.level : grant.level === 'edit' ? 'run' : 'view',
    policyId: grant.policyId, owner: !!grant.owner, inherited: !!grant.inheritedFrom, locked: grant.editable === false || !!grant.owner || !!grant.inheritedFrom,
  };
}
// The owner row wins, then a direct row that can be edited, then the strongest one.
export function onePerPrincipal(rows) {
  const best = new Map(), score = r => (r.owner ? 100 : 0) + (r.locked ? 0 : 10) + (RANK[r.level] || 0);
  for (const row of rows) { const old = best.get(keyOf(row)); if (!old || score(row) > score(old)) best.set(keyOf(row), row); }
  return [...best.values()].sort((a, b) => (b.owner - a.owner) || a.label.localeCompare(b.label));
}
// The PUT changes that turn the rows read into the rows wanted; locked rows are never sent.
export function changesFor(kind, before, after) {
  const changes = [], wanted = new Map(after.map(row => [keyOf(row), row]));
  for (const old of before) {
    if (old.locked) continue;
    const row = wanted.get(keyOf(old));
    if (!row) changes.push({principal: {kind: old.kind, id: old.principalId}, level: null, policyId: old.policyId});
    else if (row.level !== old.level) changes.push({principal: {kind: old.kind, id: old.principalId}, level: row.level, policyId: old.policyId});
  }
  const had = new Set(before.map(keyOf));
  for (const row of after) if (!had.has(keyOf(row))) changes.push({principal: {kind: row.kind, id: row.principalId}, level: row.level});
  return changes.map(change => changeFor(kind, change));
}
export const objectPermissions = {
  levels: kind => levelsFor(kind).map(level => [level, levelLabel(level, kind)]),
  async get(kind, id, signal) {
    await loadPeople(signal);
    const result = await permissionsApi.get(kind, id, signal);
    const rows = onePerPrincipal(result.grants.map(grant => rowOf(grant, kind)));
    if (result.ownerSubjectId && !rows.some(row => row.owner)) rows.unshift({kind: 'human', principalId: result.ownerSubjectId, label: personLabel(result.ownerSubjectId), level: OWNER_LEVEL, owner: true, locked: true, inherited: false});
    return {etag: result.etag, rows};
  },
  async save(kind, id, before, after, etag) {
    const changes = changesFor(kind, before, after);
    if (changes.length) await permissionsApi.put(kind, id, changes, etag);
  },
  async principals(query, signal) { return (await permissionsApi.principals(query, signal)).items; },
};
