// DAT-136: pure helpers of the Approvals inbox. The inbox only reads; a decision goes to the route of the owner of each origin
// (Actions: /v1/action-proposals/{id}/approval, Tess: /v1/memories/{id}/approve|reject), so nothing is decided twice.
import {phrase} from '../core/i18n.js';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const text = v => { const x = v?.value; return x === null || x === undefined ? 'empty' : typeof x === 'object' ? JSON.stringify(x) : String(x); };
export const STATES = ['pending', 'approved', 'rejected'];
export const ORIGINS = ['', 'action', 'memory'];
export function inboxPath({origin = '', state = 'pending', cursor = '', limit = 20} = {}) {
  if (!STATES.includes(state) || !ORIGINS.includes(origin)) throw new Error(phrase('Invalid filter.'));
  const params = new URLSearchParams({state, limit: String(limit)});
  if (origin) params.set('origin', origin);
  if (cursor) params.set('cursor', cursor);
  return `/v1/approval-inbox?${params}`;
}
/** The request that decides one item at its owner. Throws when the item cannot be decided. */
export function decisionRequest(item, decision, reason = '') {
  if (!item || item.state !== 'pending' || item.canDecide !== true) throw new Error(phrase('This item can no longer be decided.'));
  if (!['approve', 'reject'].includes(decision)) throw new Error(phrase('Invalid decision.'));
  if (!ID.test(item.ref?.id ?? '')) throw new Error(phrase('Invalid identifier.'));
  const why = String(reason || '').trim().slice(0, 500);
  const etag = `"${item.revision}"`;
  if (item.origin === 'action') {
    if (!item.previewDigest || !item.inputDigest) throw new Error(phrase('The preview is missing. Refresh the list.'));
    return {path: `/v1/action-proposals/${encodeURIComponent(item.ref.id)}/approval`, body: {previewDigest: item.previewDigest, inputDigest: item.inputDigest, decision, ...(decision === 'approve' ? {apply: true} : {}), ...(why ? {reason: why} : {})}, etag};
  }
  if (item.origin === 'memory') return {path: `/v1/memories/${encodeURIComponent(item.ref.id)}/${decision}`, body: why ? {reason: why} : {}, etag};
  throw new Error(phrase('Unknown origin.'));
}
/** One line per change, ready to show: the property and its new value for objects, the text for memories. */
export function changeLines(item) {
  return (item.changes || []).map(c => c.text ? {kind: 'text', text: c.text} : {kind: 'property', typeId: c.typeId, objectId: c.objectId, property: c.property, value: text(c.proposed)});
}
export const requesterText = (item, personLabel, strings) => {
  const r = item.requestedBy;
  if (r.kind === 'automation') return `${strings.viaAutomation(r.automation?.name || phrase('An automation'))} · ${personLabel(r.subjectId)}`;
  return r.kind === 'tess' ? `Tess · ${personLabel(r.subjectId)}` : personLabel(r.subjectId);
};
