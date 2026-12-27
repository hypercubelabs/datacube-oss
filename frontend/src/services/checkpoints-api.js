// Checkpoints through the real API (brief contracts/v1/openapi.json): a justification is asked before sensitive data is shown or exported.
// The server is the gate (it refuses without a valid justification); this module only asks for it and records it. Errors are friendly sentences.
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {markingsApi} from './markings-api.js';

export const CHECKPOINT_TEXT = {
  title: {view: phrase('Justification needed to view this data'), export: phrase('Justification needed to export this data')},
  intro: {view: phrase('This data is protected by a checkpoint. Say why you need it; your answer is recorded with your name and the time.'), export: phrase('Exporting this data is protected by a checkpoint. Say why you need it; your answer is recorded with your name and the time.')},
  reasonLabel: phrase('Reason'), noteLabel: phrase('Details (optional)'), textLabel: phrase('Why do you need this data?'), textHint: phrase('At least 10 characters.'),
  submit: phrase('Confirm and continue'), cancel: phrase('Cancel'), validity: minutes => minutes % 60 === 0 && minutes >= 60 ? phrase`Valid for ${minutes / 60} hour${minutes === 60 ? '' : 's'} for this data.` : phrase`Valid for ${minutes} minute${minutes === 1 ? '' : 's'} for this data.`,
  cancelled: phrase('A justification is needed to open this data.'), exportCancelled: phrase('The export was cancelled.'),
};
export const ACTIONS = [['view', phrase('View##verb')], ['export', phrase('Export / download')]];
export const SCOPES = [['marking', phrase('Marking')], ['dataset', phrase('Dataset or table')], ['object-type', phrase('Object type')]];
export const actionLabel = action => ACTIONS.find(a => a[0] === action)?.[1] || action;
const ERRORS = {
  400: phrase('Check the fields: the reason is too short, not on the list, or the value is out of range.'),
  403: phrase('Only workspace admins can do this, or the justification is still missing.'),
  404: phrase('This data is not available to you, or it does not exist.'),
  409: phrase('This data does not need a justification.'),
};
export const checkpointError = error => ERRORS[error?.status] || error?.message || phrase('Something went wrong. Try again.');

/** What the Settings page loads: rules, the first page of the record and the markings to pick from. */
export async function loadCheckpoints(signal) {
  const [rules, log, marks, dir] = await Promise.all([checkpointsApi.rules(signal), checkpointsApi.log({}, undefined, signal), markingsApi.list(signal).catch(() => ({items: []})), markingsApi.principals(signal).catch(() => ({items: []}))]);
  const markings = marks.items.flatMap(c => c.markings.map(m => ({id: m.id, label: `${c.name}: ${m.name}`})));
  return {rules: rules.items, log, filters: {}, markings, people: dir.items};
}
export const checkpointsApi = {
  async rules(signal) { const body = (await request('/v1/checkpoints/rules', {signal})).body; if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible Checkpoints response.')); return body; },
  async saveRule(rule) { return (await change('/v1/checkpoints/rules', {method: 'POST', body: rule, fresh: true})).body; },
  async deleteRule(id) { return (await change(`/v1/checkpoints/rules/${segment(id)}`, {method: 'DELETE', fresh: true})).body; },
  async requirement(kind, id, action, signal) { return (await request(`/v1/checkpoints/requirements/${kind === 'object-type' ? 'object-type' : 'dataset'}/${encodeURIComponent(id)}?action=${action}`, {signal})).body; },
  async justify(body) { return (await change('/v1/checkpoints/justifications', {method: 'POST', body, fresh: true})).body; },
  async access(body) { return (await change('/v1/checkpoints/access', {method: 'POST', body, fresh: true})).body; },
  async log(filters = {}, cursor, signal) {
    const q = new URLSearchParams({limit: '50'});
    for (const key of ['kind', 'id', 'subject', 'action']) if (filters[key]) q.set(key, filters[key]);
    if (cursor) q.set('cursor', cursor);
    const body = (await request(`/v1/checkpoints/justifications?${q}`, {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible Checkpoints response.'));
    return body;
  },
};
