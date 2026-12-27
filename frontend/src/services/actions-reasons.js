// What the server refused, in words a person can act on. The server decides (expiry, revoked access, changed object, who approved);
// the screens only show the reason as a state band, never as a bare status code.
import {phrase} from '../core/i18n.js';
const detail = (error, reason) => (error?.details ?? []).some(d => d.reason === reason);
export function refusalText(error, step = 'do this') {
  const code = error?.code, status = error?.status;
  if (code === 'approval_required') {
    if (detail(error, 'expired')) return phrase('The approval expired before the action was invoked. Nothing was changed. Propose the action again to start over.');
    if (detail(error, 'invalid')) return phrase('This approval no longer matches the proposal. Nothing was changed.');
    return phrase('Only the person who approved this proposal can invoke it, and only with an approval that is still valid. Nothing was changed.');
  }
  if (code === 'policy_revoked') return phrase('Access changed after the approval: you or the action no longer have the permission this needs. Nothing was changed.');
  if (code === 'revision_conflict') return phrase('The object changed after the proposal was made, so the preview you approved is out of date. Nothing was changed. Propose the action again on the new version.');
  if (code === 'invalid_transition') return phrase`This proposal is no longer in a state that allows you to ${phrase(step)}. Reload to see its current state.`;
  if (status === 403) return phrase`The server did not allow you to ${phrase(step)}. You may lack the permission, or the proposal is not in your approval queue.`;
  if (status === 404) return phrase('This proposal was not found or is not available to you.');
  if (status === 412) return phrase('The proposal changed in the meantime. Reload it and try again.');
  return null;
}
// Final state of an invocation, as a sentence.
export const invocationText = state => ({
  committed: phrase('The action was applied.'),
  rejected: phrase('The server rejected the invocation. Nothing was changed.'),
  conflict: phrase('The object changed after the proposal was made, so nothing was applied. Propose the action again on the new version.'),
  failed: phrase('The action failed and nothing was applied.'),
})[state] || phrase`Invocation ${state}.`;
