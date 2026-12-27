// DAT-131: pure helpers of ontology branches (paths, state rules, preview cells). No network and no DOM, so they are tested in Node.
import {phrase} from '../core/i18n.js';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const KINDS = ['object-type', 'interface', 'action-type'];
export const STATES = ['open', 'in_review', 'changes_requested', 'approved', 'merged', 'discarded'];
const need = (value, pattern = ID) => { if (typeof value !== 'string' || !pattern.test(value)) throw new Error(phrase('Invalid identifier.')); return encodeURIComponent(value); };
export const listPath = ({state = '', cursor = '', limit = 50} = {}) => {
  if (state && !STATES.includes(state)) throw new Error(phrase('Invalid filter.'));
  const params = new URLSearchParams({limit: String(limit)});
  if (state) params.set('state', state);
  if (cursor) params.set('cursor', cursor);
  return `/v1/ontology-branches?${params}`;
};
export const branchPath = (id, suffix = '') => `/v1/ontology-branches/${need(id)}${suffix}`;
export const resourcePath = (id, kind, resourceId) => {
  if (!KINDS.includes(kind)) throw new Error(phrase('Invalid resource kind.'));
  return branchPath(id, `/resources/${kind}/${need(resourceId)}`);
};
/** A branch accepts edits until it is merged or discarded. */
export const isLive = state => state !== 'merged' && state !== 'discarded';
export const tone = state => ({open: 'gray', in_review: 'info', changes_requested: 'warn', approved: 'ok', merged: 'ok', discarded: 'gray'}[state] || 'gray');
/** The trimmed name when it is acceptable, otherwise an empty string. */
export const cleanName = name => { const v = String(name ?? '').trim(); return v && v.length <= 80 && v.toLowerCase() !== 'main' ? v : ''; };
/** What the server must receive to create a branch. */
export const createBody = (name, description = '') => { const v = cleanName(name); if (!v) throw new Error(phrase('Enter a name for the branch.')); const d = String(description || '').trim().slice(0, 500); return d ? {name: v, description: d} : {name: v}; };
/** Whether the open branch is behind Main for at least one resource. */
export const isStale = branch => (branch?.conflictCount ?? 0) > 0;
/** Pairs of old and new text for the diff, shortened and without quotes around plain strings. */
export const showValue = value => {
  if (value === null || value === undefined) return '—';
  try { const v = JSON.parse(value); return typeof v === 'string' ? v : value; } catch { return String(value); }
};
export const groupFields = (fields, limit = 40) => ({shown: fields.slice(0, limit), hidden: Math.max(0, fields.length - limit)});
/** A readable cell for one typed value of the preview. */
export const cellText = value => {
  if (!value || value.type === 'null' || value.value === null || value.value === undefined) return '';
  return typeof value.value === 'object' ? JSON.stringify(value.value) : String(value.value);
};
export const previewRows = preview => (preview?.rows ?? []).map(row => ({key: row.key, cells: (preview.columns ?? []).map(col => cellText(row.properties?.[col.name]))}));
/** The request body of a review decision. */
export const reviewBody = (decision, message = '') => {
  if (!['approve', 'request-changes'].includes(decision)) throw new Error(phrase('Invalid decision.'));
  const text = String(message || '').trim().slice(0, 2000);
  return text ? {decision, message: text} : {decision};
};
/** Rebase request that takes the chosen action for every conflicting resource. */
export const rebaseBody = (diff, choices = {}) => ({resolutions: (diff?.resources ?? []).filter(r => r.conflict).map(r => ({resourceKind: r.resourceKind, resourceId: r.resourceId, choice: choices[`${r.resourceKind}/${r.resourceId}`] === 'take-main' ? 'take-main' : 'keep-branch'}))});
/** The draft to send for a type edit: the same body the normal editor would publish. */
export const resourceKey = (kind, id) => `${kind}/${id}`;
