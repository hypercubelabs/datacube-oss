// Is Tess turned on? One answer for the whole app, so every Tess button is enabled or disabled the same way.
// 'on' (a model is set up and ready), 'off' (no model, turned off, or no key) or 'unknown' (not read
// yet). everyone else ask the server what the policy would decide (a call that never reaches a model).
// When neither answer can be read the state stays 'on': the server has the last word and its refusal is shown in friendly words.
import {change} from '../real/api.js';
import {servingApi, pinnedModel, stateOf, TESS_POLICY_ID} from './serving-api.js';
import {accountFeatures} from './account-features-api.js';

let state = 'unknown', checkedAt = 0, inflight = null;
const listeners = new Set();
const TTL = 60000;
export const tessStatus = {
  get: () => state,
  isOff: () => state === 'off',
  onChange: fn => { listeners.add(fn); return () => listeners.delete(fn); },
  set(next) { if (next !== state) { state = next; listeners.forEach(fn => fn(state)); } checkedAt = Date.now(); },
  // Reads the state again (at most once a minute unless `force`). Never throws.
  async refresh({force = false, signal} = {}) {
    if (!force && state !== 'unknown' && Date.now() - checkedAt < TTL) return state;
    // The screen that was already open does not fall to Home for a bad reading (checker provider, busy API): 'off' after 'on' only goes on second reading.
    inflight ||= probe(signal).then(async next => { if (next === 'off' && state === 'on') { await new Promise(resolve => setTimeout(resolve, 2000)); next = await probe(signal); } this.set(next); return next; }).catch(() => state).finally(() => { inflight = null; });
    return inflight;
  },
};
async function probe(signal) {
  // The account may have turned off Tess on Account console › Feature enablement: it goes for everyone before looking at the model.
  await accountFeatures.refresh({signal});
  if (accountFeatures.isOff('tess')) return 'off';
  try {
    const policy = await servingApi.policy(signal, TESS_POLICY_ID);
    if (!policy || !(policy.allowedModels?.length > 0)) return 'off';
    const pinned = pinnedModel(policy);
    if (!pinned) return 'on';
    const model = await servingApi.model(pinned, signal), provider = await servingApi.provider(model.provider.id, signal);
    return stateOf(provider, model) === 'Ready' ? 'on' : 'off';
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  // Not an admin: the simulated decision tells whether any model would take a Tess question.
  try {
    await change('/v1/routing-decisions', {body: {policy: TESS_POLICY_ID, mode: 'ask', classification: 'internal', inputTokens: 64, outputTokens: 64, hasContext: false}, signal});
    return 'on';
  } catch (error) {
    return error?.status === 403 && error.details?.some(item => item.field === 'routing') ? 'off' : 'on';
  }
}
