// Who a subject id is, in words. Yourself shows the e-mail of the session; others are looked up once in GET /v1/principals
// (kept for a short while, never persisted). A subject that cannot be found shows "Unknown user", never the opaque id.
import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';
const TTL = 30000;
let names = new Map(), at = 0, loading = null, scope = '', generation = 0;
const identity=()=>{const s=sessionInfo.get();return JSON.stringify([s.tenantId,s.workspaceId,s.subjectId]);};
function scoped(){const next=identity();if(scope!==next){scope=next;names=new Map();at=0;loading=null;generation++;}}
export const UNKNOWN_USER = phrase('Unknown user');
export function personLabel(id) {
 scoped();
  if (!id) return UNKNOWN_USER;
  const me = sessionInfo.get();
  if (id === me.subjectId) return me.email || names.get(id) || UNKNOWN_USER;
  return names.get(id) || UNKNOWN_USER;
}
export function loadPeople(signal) {
 scoped();const expected=scope,version=generation;
  if (loading) return loading;
  if (Date.now() - at < TTL) return Promise.resolve();
  loading = request('/v1/principals', {signal:AbortSignal.timeout(5000)}).then(result => {
    const next = new Map();
    for (const item of Array.isArray(result.body?.items) ? result.body.items : []) if (item?.id && item.displayName && item.displayName!==item.id) next.set(item.id, String(item.displayName));
    if(identity()===expected&&generation===version){names=next;at=Date.now();}
  }).catch(() => {}).finally(() => { if(generation===version)loading = null; });
  return loading;
}
// Everyone known by name, for the @ suggestions (yourself first).
export function peopleOptions() {
 scoped();
  const me = sessionInfo.get(), list = [];
  if (me.subjectId) list.push({id: me.subjectId, label: me.email || names.get(me.subjectId) || UNKNOWN_USER});
  for (const [id, label] of names) if (id !== me.subjectId) list.push({id, label});
  return list;
}
export function forgetPeople() { names=new Map();at=0;loading=null;generation++; }
// A system principal (system-installer...) is shown as "System user", as the About of a catalog already does.
export const SYSTEM_USER = phrase('System user');
export const principalName = p => /^system(-|$)/i.test(String(p?.displayName || p?.id || '')) ? SYSTEM_USER : (p?.displayName || '');
// Who proposed an Action, as the Approvals box shows: the person (e-mail of the session or directory name); Tess
// proposal or automation leads to the origin and the person by whom it acted. kind: human.person.
const ORIGIN = {human: phrase('Person'), person: phrase('Person'), tess: phrase('Tess'), automation: phrase('Automation')};
export function proposerLabel(kind, subjectId) {
  if (!subjectId) return ORIGIN[kind] || kind || UNKNOWN_USER;
  const who = personLabel(subjectId);
  return kind === 'tess' || kind === 'automation' ? `${ORIGIN[kind]} · ${who}` : who;
}
