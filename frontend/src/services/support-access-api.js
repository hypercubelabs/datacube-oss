// Settings › Workspace admin › Advanced › "Workspace access for Datacube personnel" (SET-12), on the real API:
// GET/POST/DELETE /v1/workspace-support-access. The sign-up link comes back only when the access is turned on.
import {phrase} from '../core/i18n.js';
import {request, change} from '../real/api.js';
import {identityError} from './identity-api.js';

const EMAIL = /^[^\s@]{1,100}@[^\s@]{1,150}$/;
export const SUPPORT_DAYS = [1, 2, 3, 4, 5, 6, 7];
export const SUPPORT_LEVELS = [{value: 'read', label: phrase('Read only')}, {value: 'admin', label: phrase('Workspace admin')}];

// The POST body. Read only is the default; admin only when it is chosen explicitly.
export function supportAccessBody({email, durationDays = 3, level = 'read'}) {
  const value = String(email ?? '').trim();
  if (!EMAIL.test(value) || value.length > 254) throw new Error(phrase('Enter the e-mail address of the support person.'));
  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 7) throw new Error(phrase('Access can last from 1 to 7 days.'));
  if (!['read', 'admin'].includes(level)) throw new Error(phrase('Choose the access level.'));
  return {email: value, durationDays, workspaceAdmin: level === 'admin'};
}
const OFF = {enabled: false, email: null, workspaceAdmin: false, registered: false, grantedBy: null, grantedAt: null, expiresAt: null};
const check = body => { if (!body || typeof body.enabled !== 'boolean') throw new Error(phrase('The server returned incompatible access data.')); return body; };
export const supportAccessApi = {
  off: OFF,
  async get({signal} = {}) { return check((await request('/v1/workspace-support-access', {signal})).body); },
  async enable(fields, {signal} = {}) {
    try { return check((await change('/v1/workspace-support-access', {method: 'POST', body: supportAccessBody(fields), signal})).body); }
    catch (error) { throw identityError(error); }
  },
  async disable({signal} = {}) {
    try { return check((await change('/v1/workspace-support-access', {method: 'DELETE', fresh: true, signal})).body); }
    catch (error) { throw identityError(error); }
  },
};
