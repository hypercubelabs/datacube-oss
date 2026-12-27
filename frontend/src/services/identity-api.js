// Users, groups and invitations of the workspace through the real API (Settings › Identity and access):
// GET/PATCH /v1/workspace-users, GET/POST /v1/workspace-groups, GET/DELETE /v1/workspace-groups/{id},
// PUT/DELETE /v1/workspace-groups/{id}/members/{subjectId}, GET/POST /v1/workspace-invitations (GET: invitations not yet used).
// Every write carries an Idempotency-Key and If-Match with the etag read with the item; the server decides who may write.
import {request, change, pagePath, segment} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';
import {phrase, t} from '../core/i18n.js';

const PAGE = 100, MAX_PAGES = 30;
const EMAIL = /^[^\s@]{1,100}@[^\s@]{1,150}$/;

// The PATCH body of a user: only the fields that change.
export function userChange({active, workspaceAdmin}) {
  const body = {};
  if (typeof active === 'boolean') body.active = active;
  if (typeof workspaceAdmin === 'boolean') body.workspaceAdmin = workspaceAdmin;
  if (!Object.keys(body).length) throw new Error(phrase('Choose what to change.'));
  return body;
}
export function groupCreate(name) {
  const value = String(name ?? '').trim();
  if (!value || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(phrase('Enter a group name of up to 128 characters.'));
  return {name: value};
}
export function invitationCreate({email, workspaceAdmin = false, expiresInHours = 72}) {
  const value = String(email ?? '').trim();
  if (!EMAIL.test(value) || value.length > 254) throw new Error(phrase('Enter a valid e-mail address.'));
  if (!Number.isInteger(expiresInHours) || expiresInHours < 1 || expiresInHours > 168) throw new Error(phrase('The link can last from 1 to 168 hours.'));
  return {email: value, expiresInHours, ...(workspaceAdmin ? {workspaceAdmin: true} : {})};
}

// The words of a refused identity write.
export function identityError(error) {
  if (!error || typeof error.status !== 'number') return error instanceof Error ? error : new Error(phrase('The server did not confirm the action.'));
  const text = {
    403: phrase('Only workspace admins can change users and groups.'),
    404: phrase('This user or group was not found or is not available to you.'),
    409: error.code === 'invalid_transition' ? phrase('This change is not allowed: the last workspace admin and reserved groups cannot be removed or changed.') : phrase('This item changed in the meantime. Refresh and try again.'),
    412: phrase('This item changed in the meantime. Refresh and try again.'),
    422: phrase('The server cannot do this with the given values.'),
  }[error.status];
  return Object.assign(new Error(text || error.message), {status: error.status, code: error.code});
}

async function pages(path, {signal, q} = {}) {
  const items = [];
  let cursor = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    const url = pagePath(path, cursor, PAGE) + (q ? '&q=' + encodeURIComponent(q) : '');
    const body = (await request(url, {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
    items.push(...body.items);
    cursor = typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null;
    if (!cursor) break;
  }
  return items;
}
const check = (item, fields) => { for (const field of fields) if (!(field in (item || {}))) throw new Error(phrase('The server returned incompatible identity data.')); return item; };

export const identityApi = {
  isAdmin: () => sessionInfo.isAdmin(),
  async users({signal, q} = {}) { return (await pages('/v1/workspace-users', {signal, q})).map(user => check(user, ['id', 'displayName', 'active', 'workspaceAdmin', 'etag'])); },
  async invitations({signal, q} = {}) { return (await pages('/v1/workspace-invitations', {signal, q})).map(item => check(item, ['id', 'email', 'expiresAt', 'workspaceAdmin'])); },
  async groups({signal, q} = {}) { return (await pages('/v1/workspace-groups', {signal, q})).map(group => check(group, ['id', 'name', 'etag'])); },
  async group(id, {signal} = {}) {
    const members = [];
    let cursor = null, detail = null;
    for (let n = 0; n < MAX_PAGES; n++) {
      const body = (await request(pagePath('/v1/workspace-groups/' + segment(id), cursor, PAGE), {signal})).body;
      if (!body?.group || !Array.isArray(body.members)) throw new Error(phrase('The server returned an incompatible group.'));
      detail = body.group;
      members.push(...body.members);
      cursor = typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null;
      if (!cursor) break;
    }
    return {group: detail, members};
  },
  async setUser(user, fields, {signal} = {}) {
    try { return (await change('/v1/workspace-users/' + segment(user.id), {method: 'PATCH', body: userChange(fields), etag: user.etag, signal})).body; }
    catch (error) { throw identityError(error); }
  },
  // DAT-272: the administrator resets another person's MFA (DELETE /v1/workspace-users/{id}/mfa, with the etag read); the answer is the new user.
  async resetMfa(user, {signal} = {}) {
    try { return (await change('/v1/workspace-users/' + segment(user.id) + '/mfa', {method: 'DELETE', etag: user.etag, signal})).body; }
    catch (error) {
      if (error?.status === 403) throw Object.assign(new Error(t('identity.mfaResetSelf')), {status: 403, code: error.code});
      if (error?.status === 409 && error.code === 'invalid_transition') throw Object.assign(new Error(t('identity.mfaResetNone')), {status: 409, code: error.code});
      throw identityError(error);
    }
  },
  async createGroup(name, {signal} = {}) {
    try { return (await change('/v1/workspace-groups', {method: 'POST', body: groupCreate(name), signal})).body; }
    catch (error) { throw identityError(error); }
  },
  async deleteGroup(group, {signal} = {}) {
    try { await change('/v1/workspace-groups/' + segment(group.id), {method: 'DELETE', etag: group.etag, signal}); }
    catch (error) { throw identityError(error); }
  },
  async addMember(group, subjectId, {signal} = {}) {
    try { return (await change(`/v1/workspace-groups/${segment(group.id)}/members/${segment(subjectId)}`, {method: 'PUT', etag: group.etag, signal})).body; }
    catch (error) { throw identityError(error); }
  },
  async removeMember(group, subjectId, {signal} = {}) {
    try { await change(`/v1/workspace-groups/${segment(group.id)}/members/${segment(subjectId)}`, {method: 'DELETE', etag: group.etag, signal}); }
    catch (error) { throw identityError(error); }
  },
  async invite(fields, {signal} = {}) {
    try { return (await change('/v1/workspace-invitations', {method: 'POST', body: invitationCreate(fields), signal})).body; }
    catch (error) { throw identityError(error); }
  },
};
